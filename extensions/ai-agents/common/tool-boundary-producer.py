#!/usr/bin/env python3
"""Freeze allowlisted tool evidence locally. No CLI or network before fsync.

This projection mirrors tool_snapshot.rs; replay only consumes these fingerprints
and numstat counters, never current source, Git state, command text or output.
"""
import argparse
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time
import uuid
sys.dont_write_bytecode = True
from datetime import datetime, timezone

STARTED = time.monotonic()

# Installed helpers are immutable, installer-owned artifacts. Runtime bytecode
# would invalidate their ownership inventory and block safe upgrades/uninstall.
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("boundary_common", Path(__file__).with_name("activity-producer.py"))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)
MAX_FILES = 20_000
MAX_METADATA = 8 * 1024 * 1024
EXCLUDED = {".git", ".hg", ".svn", "node_modules", "target", ".next", "dist", "build", "coverage", "vendor", ".cache", ".turbo"}
FIELDS = {"tool_event_id", "agent", "provider", "model", "session_id", "tool", "transport", "workspace_root", "cwd"}
# Claude Code and Gemini CLI kill a tool hook after 10 s. For those hosts the
# measurement must end early enough for the durable spool write; a workspace that
# cannot be measured in time is recorded as an explicit measurement error, never
# killed silently. Hosts with longer hook timeouts (Codex, Kimi, Cursor) keep the
# original unbounded measurement.
BUDGET_SECONDS = 7.0
TEN_SECOND_HOOK_AGENTS = {"claude-code", "gemini-cli"}
# Git's racy-index rule: a file modified this close to the scan is never served
# from the stat cache and is re-read after hashing, as the original scan did.
RACY_NS = 2_000_000_000
STAT_CACHE_VERSION = 1
MAX_STAT_CACHE = 16 * 1024 * 1024
HASH_BATCH_FILES = 256
HASH_BATCH_BYTES = 64 * 1024 * 1024
FILE_CHANGED_DURING_SCAN = "tool_boundary_file_changed_during_scan"
CLAUDE_MEASUREMENT_CODES = {
    FILE_CHANGED_DURING_SCAN,
    "producer_symlink_refused",
    "tool_boundary_file_invalid",
    "tool_boundary_file_limit",
    "tool_boundary_git_failed",
    "tool_boundary_git_hash_invalid",
    "tool_boundary_path_invalid",
    "tool_boundary_scan_failed",
    "tool_boundary_workspace_missing",
}


class BudgetExceeded(ValueError):
    def __init__(self):
        super().__init__("tool_boundary_budget_exceeded")


class FileChangedDuringScan(ValueError):
    def __init__(self):
        super().__init__(FILE_CHANGED_DURING_SCAN)


def measurement_error_code(error, adapter):
    if isinstance(error, BudgetExceeded):
        return "tool_boundary_budget_exceeded"
    if adapter == "claude-code" and isinstance(error, ValueError) and len(error.args) == 1:
        code = error.args[0]
        if isinstance(code, str) and code in CLAUDE_MEASUREMENT_CODES:
            return code
    return "tool_boundary_measurement_unavailable"


def hook_deadline(input):
    agent = input.get("agent") if isinstance(input, dict) else None
    return STARTED + BUDGET_SECONDS if agent in TEN_SECOND_HOOK_AGENTS else None


def remaining(deadline, cap=15):
    if deadline is None:
        return cap
    left = deadline - time.monotonic()
    if left <= 0:
        raise BudgetExceeded()
    return min(cap, left)


def git(root, *args, optional=False, deadline=None, stdin=None):
    timeout = remaining(deadline)
    try:
        result = subprocess.run(["git", "-C", str(root), *args], input=stdin, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=timeout, check=False)
        if result.returncode == 0:
            return result.stdout
    except subprocess.TimeoutExpired:
        if timeout < 15:
            raise BudgetExceeded()
    except OSError:
        pass
    if optional:
        return None
    raise ValueError("tool_boundary_git_failed")


def relative(raw):
    value = raw.decode("utf-8", errors="strict").replace("\\", "/")
    if not value or Path(value).is_absolute() or ".." in Path(value).parts:
        raise ValueError("tool_boundary_path_invalid")
    return value


def fingerprint(path, racy_after=None, stats=None, deadline=None):
    # O_NOFOLLOW closes the final-component race; ancestors must also be safe.
    # With racy_after set, Git supplies the content hash: only a file modified
    # after that instant (which is read again after hashing) keeps the SHA-256
    # comparison, and any other file stops reading at its first NUL byte.
    common.safe_path(path)
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        first = os.fstat(fd)
        if not stat.S_ISREG(first.st_mode):
            raise ValueError("tool_boundary_file_invalid")
        if stats is not None:
            stats.append(first)
        digest = racy_after is None or first.st_mtime_ns > racy_after
        sha, newlines, last, binary = hashlib.sha256() if digest else None, 0, b"", False
        with os.fdopen(fd, "rb", closefd=False) as stream:
            while chunk := stream.read(65536):
                if deadline is not None:
                    remaining(deadline)
                if sha is not None:
                    sha.update(chunk)
                newlines = min(4294967295, newlines + chunk.count(b"\n"))
                binary |= b"\0" in chunk
                last = chunk[-1:]
                if binary and sha is None:
                    break
        final = os.fstat(fd)
        if (first.st_size, first.st_mtime_ns, first.st_ino) != (final.st_size, final.st_mtime_ns, final.st_ino):
            raise FileChangedDuringScan()
        return {"size": first.st_size, "modified_ns": max(0, first.st_mtime_ns),
                "content_hash": sha.hexdigest() if sha is not None else None,
                "line_count": None if binary else min(4294967295, newlines + int(bool(last) and last != b"\n")),
                "tracked": False, "dirty_before": False}
    finally:
        os.close(fd)


def stat_key(info):
    return [info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino, info.st_dev, info.st_mode]


def attributes_context(root):
    # Git's content hash depends on clean/EOL filters chosen by attributes; a
    # change to the workspace-level attribute files drops every cached hash.
    context = []
    for path in (root / ".gitattributes", root / ".git" / "info" / "attributes"):
        try:
            info = os.stat(path)
            context.append([info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino])
        except OSError:
            context.append(None)
    return context


class StatCache:
    """Per-workspace content hashes keyed by the full stat identity of a file.

    Only files whose modification time is at least RACY_NS older than the scan
    are stored, so a later write always changes the key. Any unreadable or
    foreign cache is ignored; the cache can never fail a measurement.
    """

    def __init__(self, directory, mode, root, context):
        self.path, self.entries, self.fresh = None, {}, {}
        self.header = {"version": STAT_CACHE_VERSION, "mode": mode, "root": str(root), "context": context}
        if directory is None:
            return
        try:
            name = hashlib.sha256(json.dumps([mode, str(root)], ensure_ascii=False).encode()).hexdigest()
            self.path = common.safe_path(directory / (name + ".json"))
            if self.path.is_file() and self.path.stat().st_size <= MAX_STAT_CACHE:
                stored = json.loads(self.path.read_text())
                if isinstance(stored, dict) and all(stored.get(k) == v for k, v in self.header.items()) and isinstance(stored.get("entries"), dict):
                    self.entries = stored["entries"]
        except (OSError, ValueError, UnicodeError):
            self.entries = {}

    def get(self, name, key):
        entry = self.entries.get(name)
        if not (isinstance(entry, list) and len(entry) == 3 and entry[0] == key):
            return None
        content_hash, line_count = entry[1], entry[2]
        if not (isinstance(content_hash, str) and 40 <= len(content_hash) <= 64 and all(c in "0123456789abcdef" for c in content_hash)):
            return None
        if line_count is not None and not (isinstance(line_count, int) and not isinstance(line_count, bool) and 0 <= line_count <= 4294967295):
            return None
        self.fresh[name] = entry
        return content_hash, line_count

    def put(self, name, key, content_hash, line_count, scan_ns):
        if key[1] <= scan_ns - RACY_NS:
            self.fresh[name] = [key, content_hash, line_count]

    def save(self, complete=True):
        # A complete scan keeps only the files it saw; a stopped scan keeps the
        # older entries it did not reach (stale keys never match anyway).
        entries = self.fresh if complete else {**self.entries, **self.fresh}
        if self.path is None or entries == self.entries:
            return
        stage = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            common.safe_path(self.path)
            stage = self.path.with_name(self.path.name + "." + uuid.uuid4().hex + ".stage")
            fd = os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as output:
                json.dump({**self.header, "entries": entries}, output, separators=(",", ":"), ensure_ascii=False)
            os.replace(stage, self.path)
            stage = None
        except (OSError, ValueError, UnicodeError):
            pass
        finally:
            if stage is not None:
                try:
                    stage.unlink()
                except OSError:
                    pass


def git_hashes(root, names, deadline):
    # One Git process per batch replaces one per file. --stdin-paths applies the
    # same path-based attributes/filters as `git hash-object -- <path>`; names it
    # cannot carry on one line keep the original per-path call.
    hashes, batch = {}, []
    for name in names:
        if "\n" in name or "\r" in name or name.startswith('"'):
            out = git(root, "hash-object", "--", name, deadline=deadline).decode("ascii").splitlines()
            if len(out) != 1:
                raise ValueError("tool_boundary_git_hash_invalid")
            hashes[name] = out[0]
        else:
            batch.append(name)
    if batch:
        raw = git(root, "hash-object", "--stdin-paths", deadline=deadline,
                  stdin=("\n".join(batch) + "\n").encode("utf-8"))
        out = raw.decode("ascii").splitlines()
        if len(out) != len(batch):
            raise ValueError("tool_boundary_git_hash_invalid")
        hashes.update(zip(batch, out))
    return hashes


def lstat_or_none(path):
    # pathlib's is_symlink()/is_file() treat these as "not there"; keep that.
    try:
        return os.lstat(path)
    except OSError as error:
        if isinstance(error, (FileNotFoundError, NotADirectoryError)) or error.errno in (errno.ELOOP, errno.EBADF):
            return None
        raise


def safe_ancestors(path, verified):
    # common.safe_path(path) for a path whose last component is not a symlink,
    # sharing the directory checks between files: `verified` starts with the
    # workspace root, which (with its own ancestors) the caller already checked.
    unchecked, parent = [], path.parent
    while parent not in verified and parent != parent.parent:
        unchecked.append(parent)
        parent = parent.parent
    for directory in unchecked:
        if directory.is_symlink():
            raise ValueError("producer_symlink_refused")
    verified.update(unchecked)


def measure_batch(root, batch, files, cache, scan_ns, deadline, file_deadline):
    remaining(deadline)
    measured = []
    for name, tracked, changed in batch:
        stats = []
        value = fingerprint(root / name, racy_after=scan_ns - RACY_NS, stats=stats, deadline=file_deadline)
        measured.append((name, tracked, changed, value, stats[0]))
    hashes = git_hashes(root, [row[0] for row in measured], deadline)
    for name, tracked, changed, value, first in measured:
        # Reject a file changing between byte counting and Git hashing. A racy
        # file is re-read byte for byte; any other write changes its stat.
        if value["content_hash"] is not None:
            if fingerprint(root / name, deadline=file_deadline) != value:
                raise FileChangedDuringScan()
        else:
            now = lstat_or_none(root / name)
            if now is None or stat_key(now) != stat_key(first):
                if now is not None and stat.S_ISLNK(now.st_mode):
                    raise ValueError("producer_symlink_refused")
                if now is not None and not stat.S_ISREG(now.st_mode):
                    raise ValueError("tool_boundary_file_invalid")
                raise FileChangedDuringScan()
        value["content_hash"] = hashes[name]
        value["tracked"], value["dirty_before"] = tracked, changed
        files[name] = value
        cache.put(name, stat_key(first), value["content_hash"], value["line_count"], scan_ns)


def capture(input, observed, previous=None, deadline=None, cache_dir=None, *, retry=False):
    observed_root = input.get("workspace_root") or input.get("cwd")
    if not observed_root:
        raise ValueError("tool_boundary_workspace_missing")
    requested = Path(observed_root)
    if not requested.is_absolute():
        requested = Path.cwd() / requested
    common.safe_path(requested)
    if not requested.is_dir():
        raise ValueError("tool_boundary_workspace_missing")
    if previous is not None:
        root = Path(previous["workspace_root"])
        discovered = b"existing-git" if previous["git_backed"] else None
    else:
        discovered = git(requested, "rev-parse", "--show-toplevel", optional=True, deadline=deadline)
        root = Path(discovered.decode().strip()) if discovered else requested
    common.safe_path(root)
    index, dirty = {}, set()
    if discovered:
        for record in git(root, "ls-files", "-s", "-z", deadline=deadline).split(b"\0"):
            if record:
                header, name = record.split(b"\t", 1)
                index[relative(name)] = header.split()[1].decode("ascii")
        records = [r for r in git(root, "status", "--porcelain=v1", "-z", "--untracked-files=normal", deadline=deadline).split(b"\0") if r]
        i = 0
        while i < len(records):
            record = records[i]
            if len(record) >= 4:
                dirty.add(relative(record[3:]))
                if b"R" in record[:2] or b"C" in record[:2]:
                    i += 1
                    if i < len(records):
                        dirty.add(relative(records[i]))
            i += 1
        candidates = sorted({relative(r) for r in git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", deadline=deadline).split(b"\0") if r})
    else:
        candidates = []
        for directory, dirs, files in os.walk(root, followlinks=False, onerror=lambda _: (_ for _ in ()).throw(ValueError("tool_boundary_scan_failed"))):
            remaining(deadline)
            dirs[:] = [d for d in dirs if d not in EXCLUDED and not (Path(directory) / d).is_symlink()]
            for name in files:
                path = Path(directory) / name
                if not path.is_symlink() and path.is_file():
                    candidates.append(str(path.relative_to(root)).replace("\\", "/"))
                    if len(candidates) > MAX_FILES:
                        raise ValueError("tool_boundary_file_limit")
        candidates.sort()
    if len(candidates) > MAX_FILES:
        raise ValueError("tool_boundary_file_limit")
    # The scan instant for the racy rule is taken before any file is examined.
    scan_ns = time.time_ns()
    cache = StatCache(cache_dir, "git" if discovered else "sha256", root,
                      attributes_context(root) if discovered else None)
    is_claude = input["agent"] == "claude-code"
    file_deadline = deadline if is_claude else None
    save_partial = not is_claude
    files, pending, verified, complete = {}, [], {root}, False
    try:
        for count, name in enumerate(candidates):
            if count % 512 == 0:
                remaining(deadline)
            path = root / name
            # Skip symlinks just as the legacy Rust projection does, but never read
            # through a symlinked ancestor discovered in a tracked Git path.
            info = lstat_or_none(path)
            if info is not None and stat.S_ISLNK(info.st_mode):
                continue
            safe_ancestors(path, verified)
            if info is None or not stat.S_ISREG(info.st_mode):
                continue
            tracked, changed = name in index, name in dirty
            if discovered and tracked and not changed:
                files[name] = {"size": 0, "modified_ns": 0, "content_hash": index[name], "line_count": None, "tracked": True, "dirty_before": False}
                continue
            hit = None if info.st_mtime_ns > scan_ns - RACY_NS else cache.get(name, stat_key(info))
            if hit is not None:
                files[name] = {"size": info.st_size, "modified_ns": max(0, info.st_mtime_ns),
                               "content_hash": hit[0], "line_count": hit[1],
                               "tracked": tracked, "dirty_before": changed}
            elif discovered:
                files[name] = None  # Filled by its hash batch; keeps the sorted order.
                pending.append((name, tracked, changed, info.st_size))
            else:
                stats = []
                value = fingerprint(path, stats=stats, deadline=file_deadline)
                value["tracked"], value["dirty_before"] = tracked, changed
                files[name] = value
                cache.put(name, stat_key(stats[0]), value["content_hash"], value["line_count"], scan_ns)
        batch, size = [], 0
        for name, tracked, changed, length in pending:
            batch.append((name, tracked, changed))
            size += length
            if len(batch) >= HASH_BATCH_FILES or size >= HASH_BATCH_BYTES:
                measure_batch(root, batch, files, cache, scan_ns, deadline, file_deadline)
                batch, size = [], 0
        if batch:
            measure_batch(root, batch, files, cache, scan_ns, deadline, file_deadline)
        if is_claude:
            remaining(deadline)
        complete = True
    except BudgetExceeded:
        # A first-attempt budget stop can keep its completed batches as before.
        save_partial = not retry
        raise
    finally:
        if complete or save_partial:
            cache.save(complete)
    return {"tool_event_id": input["tool_event_id"], "agent": input["agent"],
            "provider": input.get("provider"), "model": input.get("model"),
            "session_id": input.get("session_id"), "tool": input.get("tool"),
            "transport": input.get("transport"), "workspace_root": str(root),
            "started_at": observed, "files": files, "git_backed": bool(discovered)}


def freeze_numstat(snapshot, deadline=None):
    if not snapshot["git_backed"]:
        return {}
    # Match the legacy per-path numstat semantics (including deleted/renamed
    # paths), but run only at the real after boundary. Invalid/failed counters
    # remain unavailable; no source/diff is ever stored.
    root = Path(snapshot["workspace_root"])
    names = git(root, "diff", "--name-only", "-z", "HEAD", optional=True, deadline=deadline)
    if names is None:
        return {}
    paths = {relative(row) for row in names.split(b"\0") if row}
    if len(paths) > MAX_FILES:
        raise ValueError("tool_boundary_file_limit")
    counters = {}
    for name in sorted(paths):
        raw = git(root, "diff", "--numstat", "HEAD", "--", name, optional=True, deadline=deadline)
        if not raw:
            continue
        parts = raw.splitlines()[0].split(b"\t")
        if len(parts) < 2:
            continue
        def number(value):
            return int(value) if value.isdigit() and int(value) <= 4294967295 else None
        counters[name] = {"added": number(parts[0]), "deleted": number(parts[1])}
    return counters


def absence_inventory(snapshot, observation_id, capture_started_ns):
    """Commit complete immediate directory listings, including ignored and nonregular names."""
    # Hash path names with the observation UUID so unrelated ignored names never
    # enter storage in plaintext. Incomplete or unstable listings certify nothing.
    if not os.supports_dir_fd or os.scandir not in os.supports_fd:
        return None
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root = Path(snapshot["workspace_root"])
    parents = {""}
    for name in snapshot["files"]:
        if "/" in name and len(parents) < 64:
            parents.add(name.rsplit("/", 1)[0])
    def digest(path):
        return hashlib.sha256((observation_id + "\0" + path).encode("ascii")).hexdigest()
    deadline = time.monotonic() + 0.15
    remaining = 1024
    directories, occupied = [], []
    for parent in sorted(parents):
        if remaining <= 0 or time.monotonic() >= deadline:
            break
        if not parent.isascii() and parent:
            continue
        fd = None
        try:
            fd = os.open(root, flags)
            if os.fstat(fd).st_ctime_ns >= capture_started_ns:
                continue
            for component in parent.split("/") if parent else ():
                child = os.open(component, flags, dir_fd=fd)
                os.close(fd)
                fd = child
                if os.fstat(fd).st_ctime_ns >= capture_started_ns:
                    raise ValueError("replay_directory_changed")
            prior = os.fstat(fd)
            entries = []
            with os.scandir(fd) as names:
                for item in names:
                    remaining -= 1
                    if remaining < 0 or time.monotonic() >= deadline or not item.name.isascii():
                        break
                    entries.append(digest((parent + "/" + item.name if parent else item.name).lower()))
                else:
                    final = os.fstat(fd)
                    current = (root / parent).lstat()
                    def identity(st):
                        return (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns)
                    if (prior.st_ctime_ns < capture_started_ns
                            and identity(prior) == identity(final) == identity(current)):
                        directories.append(digest(parent))
                        occupied.extend(entries)
        except (OSError, ValueError):
            continue
        finally:
            if fd is not None:
                os.close(fd)
    return {"version": 1, "directories": sorted(set(directories)), "occupied": sorted(set(occupied))}


def retain(phase, input, surface, home, activity_id=None, deadline=None):
    if phase not in ("before", "after", "abort") or not isinstance(input, dict) or set(input) - FIELDS:
        raise ValueError("tool_boundary_contract_invalid")
    if any(v is not None and (not isinstance(v, str) or len(v) > 4096 or v.startswith(("{", "[")) or any(ord(c) < 32 for c in v)) for v in input.values()):
        raise ValueError("tool_boundary_metadata_invalid")
    if not input.get("tool_event_id") or not input.get("agent") or surface not in ("cli", "ide", "desktop", "inline", "unknown"):
        raise ValueError("tool_boundary_identity_invalid")
    adapter = input["agent"]
    if any(c not in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in adapter):
        raise ValueError("tool_boundary_identity_invalid")
    base = common.safe_path(home / ".wakaclock")
    runtime = common.safe_path(base / "runtime-desired.json")
    if runtime.exists():
        state = json.loads(runtime.read_text())
        if state.get("schema_version") != 1 or not isinstance(state.get("desired"), dict):
            raise ValueError("producer_runtime_unconfirmed")
        if state["desired"].get("capture") is False:
            return None
    # Read the installer/cached proof only. An unavailable or different CLI must
    # not attach an observation to whichever account is online at replay time.
    binding = common.safe_path(base / "native-producer-bindings" / (adapter + "-" + surface + ".json"))
    scope = "unconfirmed"
    if binding.exists():
        value = json.loads(binding.read_text()).get("scope_id", "")
        if len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
            raise ValueError("producer_scope_unconfirmed")
        scope = value
    identity = json.dumps([scope, adapter, surface, input.get("session_id") or None, input["tool_event_id"]], separators=(",", ":"), ensure_ascii=False).encode()
    cache_dir = common.safe_path(base / "tool-boundary-evidence" / scope)
    cache = common.safe_path(cache_dir / (hashlib.sha256(identity).hexdigest() + ".before.json"))
    previous = None
    if phase == "after" and cache.exists():
        if cache.stat().st_size > MAX_METADATA + 65536:
            raise ValueError("tool_boundary_cached_evidence_conflict")
        stored = json.loads(cache.read_text())
        encoded = json.dumps(stored["metadata"], sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()
        if stored.get("scope_id") != scope or stored.get("adapter_id") != adapter or stored.get("execution_surface") != surface or hashlib.sha256(encoded).hexdigest() != stored.get("payload_hash") or stored["metadata"].get("phase") != "before" or stored["metadata"]["input"].get("tool_event_id") != input["tool_event_id"] or stored["metadata"]["input"].get("session_id") != input.get("session_id"):
            raise ValueError("tool_boundary_cached_evidence_conflict")
        previous = stored["metadata"].get("snapshot")
    observed = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    capture_started_ns = time.time_ns()
    snapshot, counters, error = None, {}, None
    try:
        if phase != "abort":
            if adapter == "claude-code" and deadline is None:
                deadline = hook_deadline(input)
            stat_cache = cache_dir / "stat-cache"
            try:
                snapshot = capture(input, observed, previous, deadline, stat_cache)
            except FileChangedDuringScan:
                if adapter != "claude-code":
                    raise
                # Rebuild the full snapshot using the original evidence and budget.
                remaining(deadline)
                snapshot = capture(input, observed, previous, deadline, stat_cache, retry=True)
            if phase == "after":
                counters = freeze_numstat(snapshot, deadline)
                if adapter == "claude-code":
                    remaining(deadline)
    except (OSError, ValueError) as failure:
        snapshot, counters, error = None, {}, measurement_error_code(failure, adapter)
    metadata = {"boundary_version": 1, "phase": phase, "input": input,
                "snapshot": snapshot, "numstat": counters, "measurement_error": error}
    encoded = json.dumps(metadata, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()
    if len(encoded) > MAX_METADATA:
        # Keep the observation with explicit failed measurement, never truncate
        # a successful file map (which would manufacture deleted files).
        metadata.update(snapshot=None, numstat={}, measurement_error="tool_boundary_metadata_limit")
        encoded = json.dumps(metadata, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    record = {"schema_version": 2, "scope_id": scope, "adapter_id": adapter,
              "execution_surface": surface, "observation_id": str(uuid.uuid4()),
              "observed_at": observed, "kind": "tool_boundary",
              "payload_hash": hashlib.sha256(encoded).hexdigest(), "metadata": metadata}
    directory = common.safe_path(base / "native-producer-spool" / scope)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    for parent in (directory.parent, base, home):
        common.sync_dir(parent)
    file = directory / (record["observation_id"] + ".json")
    # Atomic visibility: the worker never sees the file until its bytes have
    # reached disk. A failed rename/fsync is capture failure, not acceptance.
    context_spec = importlib.util.spec_from_file_location('context_producer', Path(__file__).with_name('context-producer.py'))
    context = importlib.util.module_from_spec(context_spec); context_spec.loader.exec_module(context)
    context.retain(record, input, home, common)
    if activity_id and scope != "unconfirmed" and snapshot and snapshot.get("git_backed"):
        # This independent local pointer is published before the primary inbox
        # record becomes visible. Existing CLI versions still see the same v1
        # boundary and can acknowledge it without understanding replay.
        try:
            proof = absence_inventory(snapshot, record["observation_id"], capture_started_ns)
            # Legacy CLI readers discard unrecognized JSON in the original inbox.
            # A separate inbox parks the new contract safely during rollback.
            inbox = "replay-boundary-bindings-v2" if proof is not None else "replay-boundary-bindings"
            replay_dir = common.safe_path(base / inbox / scope)
            replay_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            common.sync_dir(replay_dir.parent)
            common.sync_dir(base)
            reference = {key: record[key] for key in ("scope_id", "observation_id", "payload_hash")}
            reference["activity_id"] = activity_id
            if proof is not None:
                reference["absence"] = proof
            staged_ref = replay_dir / (record["observation_id"] + ".stage")
            try:
                common.durable_file(staged_ref, json.dumps(reference, separators=(",", ":")).encode())
                os.replace(staged_ref, staged_ref.with_suffix(".json"))
                common.sync_dir(replay_dir)
            finally:
                staged_ref.unlink(missing_ok=True)
        except (OSError, ValueError):
            pass
    stage = directory / (record["observation_id"] + ".boundary-stage")
    common.durable_file(stage, json.dumps(record, separators=(",", ":"), ensure_ascii=False).encode())
    os.replace(stage, file)
    common.sync_dir(directory)
    if phase in ("after", "abort"):
        # The after/abort record is durable in the spool and carries everything the
        # pair needs; the cached before copy has no later reader.
        try:
            cache.unlink(missing_ok=True)
        except OSError:
            pass
    if phase == "before":
        cache_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        common.sync_dir(cache_dir.parent)
        common.sync_dir(base)
        # Before evidence is retained independently of spool ACK/removal; the
        # real after-hook needs its original root/mode, never a replay lookup.
        if not cache.exists():
            stage = cache_dir / (str(uuid.uuid4()) + ".before-stage")
            common.durable_file(stage, json.dumps(record, separators=(",", ":"), ensure_ascii=False).encode())
            # Hard-link is an atomic no-replace publish on both supported OSes.
            # A concurrent before/reused ID cannot silently replace the winner.
            try:
                os.link(stage, cache)
                common.sync_dir(cache_dir)
            except FileExistsError:
                pass
            finally:
                stage.unlink()
                common.sync_dir(cache_dir)
        # Only after this call's own before copy is published, so a host kill
        # during the sweep can never cost the after-hook its evidence.
        sweep_stale_before_evidence(cache_dir, cache)
    return file, record


BEFORE_EVIDENCE_MAX_AGE_SECONDS = 7 * 86400
BEFORE_EVIDENCE_SWEEP_LIMIT = 500


def sweep_stale_before_evidence(cache_dir, keep):
    """Drop cached before copies whose after/abort never arrived within a week."""
    cutoff = time.time() - BEFORE_EVIDENCE_MAX_AGE_SECONDS
    try:
        entries = list(os.scandir(cache_dir))
    except OSError:
        return
    removed = 0
    for entry in entries:
        if removed >= BEFORE_EVIDENCE_SWEEP_LIMIT:
            return
        try:
            if (entry.name.endswith(".before.json") and entry.path != str(keep)
                    and entry.is_file(follow_symlinks=False)
                    and entry.stat(follow_symlinks=False).st_mtime < cutoff):
                os.unlink(entry.path)
                removed += 1
        except OSError:
            pass


def replay_activity_id(input, call_id):
    session = input.get("session_id")
    agent = input.get("agent")
    if agent not in ("codex", "claude-code") or not all(
        isinstance(value, str) and 0 < len(value) <= 256
        and value.isascii() and value.isprintable() and not any(c.isspace() or c == "|" for c in value)
        for value in (session, call_id)
    ) or call_id == input.get("tool"):
        return None
    if agent == "claude-code":
        operation = hashlib.sha256(f"{session}\0{call_id}".encode()).hexdigest()
        material = f"activity-v3\0claude-code\0{session}\0{operation}\0ToolEnd"
    else:
        material = f"codex-activity-v2\0{session}\0ToolEnd\0{call_id}"
    return hashlib.sha256(material.encode()).hexdigest()


def run(phase, input, cli, surface, home, deadline=None):
    call_id = input.pop("_replay_call_id", None) if isinstance(input, dict) else None
    activity_id = replay_activity_id(input, call_id) if isinstance(input, dict) and phase in ("before", "after") else None
    retained = retain(phase, input, surface, home, activity_id, deadline)
    if retained is None:
        return "paused_by_user"
    _, record = retained
    if record["scope_id"] == "unconfirmed":
        return "producer_owner_unconfirmed"
    try:
        # Legacy CLI stays parked; exit 0 alone is never an acknowledgement.
        proof = subprocess.run([cli, "journal-scope"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8, check=False)
        capabilities = json.loads(proof.stdout).get("capabilities", []) if proof.returncode == 0 and len(proof.stdout) < 16384 else []
        if "tool_boundary_durable_v1" not in capabilities:
            return "producer_cli_upgrade_required"
        result = subprocess.run([cli, "ai", "producer-batch", "--json"], input=json.dumps({"schema_version": 2, "records": [record]}, separators=(",", ":"), ensure_ascii=False).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8, check=False)
        ack = json.loads(result.stdout) if result.returncode == 0 and len(result.stdout) < 16384 else {}
        result = next(iter(ack.get("results", [])), {})
        if result.get("status") in ("accepted", "duplicate") and result.get("durable") is True and result.get("id") == record["observation_id"] and result.get("payload_hash") == record["payload_hash"]:
            return "cli_durable_observed"
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return "handoff_pending"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--phase", choices=("before", "after", "abort"), required=True)
    parser.add_argument("--cli", required=True)
    parser.add_argument("--surface", default="cli")
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(65537)
        if len(raw) > 65536:
            raise ValueError("producer_payload_too_large")
        input = json.loads(raw)
        status = run(args.phase, input, args.cli, args.surface, Path(os.environ.get("ATOAXIS_PRODUCER_HOME", str(Path.home()))),
                     hook_deadline(input))
        if status not in ("cli_durable_observed", "paused_by_user"):
            print("AtoAxis: " + status, file=sys.stderr)
    except Exception:
        print("AtoAxis: producer_capture_failure", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
