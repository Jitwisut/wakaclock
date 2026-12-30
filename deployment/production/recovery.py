"""Seal offline component exports, verify against an external digest, stage to a new directory."""
import argparse
from contextlib import contextmanager, nullcontext
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

PARTS = ("postgres", "clickhouse", "kafka", "rabbitmq", "redis", "objects", "ai-pricing", "monitor-state")
MANIFEST = "manifest.json"


def require(condition):
    if not condition:
        raise ValueError("invalid recovery set")


def regular(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = os.fdopen(fd, "rb")
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        stream.close()
        raise ValueError("regular files only")
    return stream


@contextmanager
def new_set(source, path):
    # Never reuse, overwrite or recursively delete a previous restore.
    require(not path.resolve().is_relative_to(source.resolve()))
    path.mkdir(mode=0o700)
    try:
        yield
        for folder in (path, path.parent):
            fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
    except BaseException:
        for name in (*PARTS, MANIFEST):
            (path / name).unlink(missing_ok=True)
        path.rmdir()
        raise


def transfer(source, target=None, expected=None):
    files = {}
    for name in PARTS:
        digest = hashlib.sha256()
        with regular(source / name) as src, (
                (target / name).open("xb") if target else nullcontext()) as dst:
            before = os.fstat(src.fileno())
            if expected is not None:
                require(before.st_size == expected[name]["size"])
            while block := src.read(1024 * 1024):
                digest.update(block)
                if dst:
                    dst.write(block)
            after = os.fstat(src.fileno())
            require(before.st_size > 0 and before.st_size == after.st_size == src.tell()
                    and before.st_mtime_ns == after.st_mtime_ns)
            if dst:
                dst.flush()
                os.fsync(dst.fileno())
        files[name] = {"size": after.st_size, "sha256": digest.hexdigest()}
        if expected is not None:
            require(files[name] == expected[name])
    return files


def inventory(source, manifest):
    require(stat.S_ISDIR(source.lstat().st_mode))
    require({p.name for p in source.iterdir()} == set(PARTS) | ({MANIFEST} if manifest else set()))


def seal(source, target, checkpoint):
    inventory(source, False)
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", checkpoint))
    with new_set(source, target):
        files = transfer(source, target)
        inventory(source, False)
        require(transfer(source) == files)
        manifest = dict(version=1, checkpoint=checkpoint, sealed_at=int(time.time()), files=files)
        data = json.dumps(manifest, sort_keys=True).encode()
        with (target / MANIFEST).open("xb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        digest = hashlib.sha256(data).hexdigest()
        verify(target, digest, checkpoint)
    return digest


def verify(source, digest, checkpoint, target=None):
    inventory(source, True)
    with regular(source / MANIFEST) as handle:
        data = handle.read(65537)
    require(len(data) <= 65536 and hashlib.sha256(data).hexdigest() == digest)
    manifest = json.loads(data)
    require(manifest["version"] == 1 and manifest["checkpoint"] == checkpoint)
    sealed_at = manifest["sealed_at"]
    require(isinstance(sealed_at, int) and sealed_at > 0 and set(manifest["files"]) == set(PARTS))
    with new_set(source, target) if target else nullcontext():
        transfer(source, target, manifest["files"])
        inventory(source, True)
        if target:
            inventory(target, False)
            require(transfer(target) == manifest["files"])
    return sealed_at


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("seal", "verify", "stage"):
        cmd = commands.add_parser(name)
        cmd.add_argument("source", type=Path)
        cmd.add_argument("--checkpoint", required=True)
        if name != "verify":
            cmd.add_argument("target", type=Path)
        if name != "seal":
            cmd.add_argument("--digest", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.action == "seal":
            print(seal(args.source, args.target, args.checkpoint))
        else:
            timestamp = verify(args.source, args.digest, args.checkpoint, getattr(args, "target", None))
            print(json.dumps({"verified": True, "components": len(PARTS), "sealed_at": timestamp}))
    except (OSError, KeyError, TypeError, ValueError):
        print("BLOCKED: check the checkpoint, digest, offline exports and fresh destination", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
