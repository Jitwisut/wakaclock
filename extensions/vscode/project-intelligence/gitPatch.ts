import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { codeExtensions } from "./codeMap";
import { GitReadError, GitSources, isSourcePath } from "./gitReader";

const patchLimit = 1024 * 1024;
const fileLimit = 256 * 1024;
const reject = (message: string): never => { throw new GitReadError("incomplete", message); };

export async function readSelectedPatch(path: string): Promise<string> {
  if (extname(path).toLowerCase() !== ".patch") reject("Choose a local .patch file.");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > patchLimit) reject("Choose a regular patch file up to 1 MiB.");
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== stat.size) reject("The selected patch changed while reading.");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
  } finally {
    await file.close();
  }
}

function checkedPath(path: string): string {
  if (!/^[A-Za-z0-9_.@+ -]+(?:\/[A-Za-z0-9_.@+ -]+)*$/.test(path) ||
      path.split("/").some(part => [".", "..", ".git"].includes(part.toLowerCase()) || /[. ]$/.test(part)) ||
      !isSourcePath(path, codeExtensions)) reject("Unsupported or unsafe patch path.");
  return path;
}

function headerPath(line: string, prefix: string, gitPrefix: string): string | undefined {
  if (!line.startsWith(prefix)) reject("Expected paired unified patch file headers.");
  const path = line.slice(prefix.length);
  if (path === "/dev/null") return undefined;
  return checkedPath(path.startsWith(gitPrefix) ? path.slice(2) : path);
}

export function applySourcePatch(base: GitSources, patch: string) {
  if (Buffer.byteLength(patch) > patchLimit || patch.includes("\0") || !patch.endsWith("\n"))
    reject("Expected a complete UTF-8 unified text patch up to 1 MiB.");
  const lines = patch.slice(0, -1).split("\n");
  if (lines.length > 50_000) reject("Patch exceeds the line limit.");
  const occupied = base.occupied ?? reject("The base tree is unavailable.");
  const files = new Map(base.files);
  const paths = new Set(base.paths);
  const seen = new Set<string>();
  const changed: { basePath?: string; headPath?: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    let diff: string | undefined;
    let mode: string | undefined;
    let index: RegExpExecArray | null = null;
    if (lines[i].startsWith("diff --git ")) {
      diff = lines[i++].slice(11);
      if (/^(new file|deleted file) mode 100(644|755)$/.test(lines[i])) mode = lines[i++];
      index = /^index ([a-f0-9]{4,64})\.\.([a-f0-9]{4,64})(?: 100(?:644|755))?$/.exec(lines[i]);
      if (index) i++;
    }
    const oldPath = headerPath(lines[i++] ?? "", "--- ", "a/");
    const newPath = headerPath(lines[i++] ?? "", "+++ ", "b/");
    const path = oldPath ?? newPath ?? reject("Missing patch source path.");
    if ((diff !== undefined && diff !== "a/" + path + " b/" + path) ||
        (mode && (mode.startsWith("new") ? oldPath !== undefined : newPath !== undefined)) ||
        (oldPath && newPath && oldPath !== newPath) || seen.has(path) || seen.size >= 100)
      reject("Conflicting or unsupported patch file headers.");
    let prefix = "";
    for (const part of path.split("/").slice(0, -1)) {
      prefix += part;
      if (occupied.has(prefix) || seen.has(prefix)) reject("Patch path conflicts with a base entry.");
      prefix += "/";
    }
    if ([...seen].some(other => other.startsWith(path + "/"))) reject("Conflicting patch paths.");
    seen.add(path);
    if (!oldPath && (occupied.has(path) || occupied.has(path + "/"))) reject("Added path already exists in the base.");
    const original = oldPath ? base.files.get(oldPath) ?? reject("Base source is missing or unavailable.") : "";
    const source = original.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const output: string[] = [];
    let position = 0;
    let hunks = 0;
    while (i < lines.length && lines[i].startsWith("@@ ")) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]);
      if (!match) throw new GitReadError("incomplete", "Unsupported hunk header.");
      const oldCount = Number(match[2] ?? 1);
      const newCount = Number(match[4] ?? 1);
      const start = Number(match[1]) - (oldCount ? 1 : 0);
      const target = Number(match[3]) - (newCount ? 1 : 0);
      if (start < position || start + oldCount > source.length || newCount > lines.length ||
          target !== output.length + start - position) reject("Patch hunk coordinates do not match the base.");
      while (position < start) output.push(source[position++]);
      let consumed = 0, produced = 0, edits = 0;
      while (consumed < oldCount || produced < newCount) {
        const line = lines[i++];
        if (!line || !" +-".includes(line[0])) reject("Incomplete patch hunk.");
        let content = line.slice(1) + "\n";
        if (lines[i] === "\\ No newline at end of file") {
          content = line.slice(1);
          i++;
          if (!content) reject("Invalid final line marker.");
        }
        if (line[0] !== "+") {
          if (++consumed > oldCount || source[position++] !== content) reject("Patch context differs from the selected base.");
        }
        if (line[0] !== "-") {
          if (++produced > newCount) reject("Invalid patch line count.");
          output.push(content);
        }
        if (line[0] !== " ") edits++;
      }
      if (!oldCount && original && !index) reject("A context-free insertion needs a matching base blob identifier.");
      if (!edits) reject("Expected at least one changed line in the hunk.");
      hunks++;
    }
    while (position < source.length) output.push(source[position++]);
    if (!hunks || output.some((line, n) => n < output.length - 1 && !line.endsWith("\n")))
      reject("Incomplete or inconsistent patch.");
    const updated = output.join("");
    if (Buffer.byteLength(updated) > fileLimit || /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n/.test(updated))
      reject("Patched source is outside the text scan limits.");
    if (index) {
      const matches = (algorithm: string, id: string, exists: boolean, text: string) => exists
        ? createHash(algorithm).update("blob " + Buffer.byteLength(text) + "\0").update(text).digest("hex").startsWith(id)
        : /^0+$/.test(id);
      const [, beforeId, afterId] = index;
      if (!["sha1", "sha256"].some(algorithm =>
        matches(algorithm, beforeId, !!oldPath, original) && matches(algorithm, afterId, !!newPath, updated)))
        reject("Patch object identifiers differ from the selected base or patched content.");
    }
    if (newPath) {
      files.set(path, updated);
      paths.add(path);
    } else {
      if (updated !== "") reject("Deletion does not cover the complete base file.");
      files.delete(path);
      paths.delete(path);
    }
    changed.push({ basePath: oldPath, headPath: newPath });
  }
  if (!changed.length || files.size > 1000 ||
      [...files.values()].reduce((size, source) => size + Buffer.byteLength(source), 0) > 8 * 1024 * 1024)
    reject("Patched source exceeds the static graph limits.");
  return { sources: { files, paths, skipped: base.skipped }, changed };
}
