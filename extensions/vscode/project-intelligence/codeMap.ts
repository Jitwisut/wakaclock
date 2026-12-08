import { posix } from "node:path";
import type { GitSources } from "./gitReader";
import { openRustParser, parseRustModules, resolveRustModules } from "./rustModules";

const javascriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
export const codeExtensions = [...javascriptExtensions, ".rs"];

export interface Dependency {
  readonly specifier: string;
  readonly target?: string;
  readonly reason?: "external" | "missing" | "unavailable" | "ambiguous" | "dynamic" | "configuration" | "syntax";
}

export interface DependencySnapshot {
  readonly revision: string;
  readonly parserVersion: string;
  readonly files: ReadonlyMap<string, readonly Dependency[]>;
  readonly skipped: number;
}

export async function buildCodeMap(
  revision: string, sources: GitSources, signal: AbortSignal
): Promise<DependencySnapshot> {
  const ts = await import("typescript");
  signal.throwIfAborted();
  const files = new Map<string, Dependency[]>();
  const modules = new Map<string, ReturnType<typeof parseRustModules>>();
  const rust = [...sources.files.keys()].some(file => file.endsWith(".rs")) ? await openRustParser() : undefined;
  try {
    for (const [file, text] of sources.files) {
      // Yield between files so cancellation and workspace changes can be handled.
      await new Promise<void>(resolve => setImmediate(resolve));
      signal.throwIfAborted();
      if (rust && file.endsWith(".rs")) modules.set(file, parseRustModules(rust, text));
      else files.set(file, javascriptModules(ts, file, text, sources));
    }
  } finally {
    rust?.delete();
  }
  signal.throwIfAborted();
  const rustFiles = resolveRustModules(modules, sources);
  for (const file of sources.files.keys()) {
    const dependencies = rustFiles.get(file);
    if (dependencies) files.set(file, dependencies);
  }
  return { revision, parserVersion: "TypeScript " + ts.version + (rust ? " · Tree-sitter Rust" : ""), files, skipped: sources.skipped };
}

function javascriptModules(ts: typeof import("typescript"), file: string, text: string, sources: GitSources): Dependency[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const imports = new Map<string, Dependency>();
  const add = (specifier: string, dynamic = false) => {
    const key = (dynamic ? "dynamic:" : "static:") + specifier;
    if (!imports.has(key)) {
      imports.set(key, dynamic ? { specifier, reason: "dynamic" } : resolveImport(ts, file, specifier, sources));
    }
  };
  // Traverse iteratively, since parser input comes from the selected repository.
  const nodes: import("typescript").Node[] = [source];
  while (nodes.length) {
    const node = nodes.pop()!;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) add(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const value = node.moduleReference.expression;
      if (value && ts.isStringLiteral(value)) add(value.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      add(node.argument.literal.text);
    } else if (ts.isCallExpression(node)) {
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (dynamicImport || requireCall) {
        const value = node.arguments[0];
        add(value && ts.isStringLiteral(value) ? value.text : "Computed import", true);
      }
    }
    ts.forEachChild(node, child => { nodes.push(child); });
  }
  return [...imports.values()];
}

function resolveImport(ts: typeof import("typescript"), file: string, specifier: string, sources: GitSources): Dependency {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return { specifier, reason: "external" };
  }
  const name = posix.normalize(posix.join(posix.dirname(file), specifier));
  if (name.startsWith("../") || name === "..") return { specifier, reason: "missing" };
  const dependency = (target: string): Dependency => sources.files.has(target)
    ? { specifier, target } : { specifier, reason: "unavailable" };

  // Git paths are case-sensitive. Unknown aliases and compiler config are boundaries.
  if (/\.(ts|tsx|mts|cts)$/.test(file) && /\.(js|jsx|mjs|cjs)$/.test(name)) {
    const root = "/git-revision/";
    const match = ts.resolveModuleName(specifier, root + file, {
      moduleResolution: ts.ModuleResolutionKind.NodeNext
    }, {
      fileExists: path => path.startsWith(root) && sources.paths.has(path.slice(root.length)),
      readFile: () => undefined,
      useCaseSensitiveFileNames: true
    }, undefined, undefined, ts.ModuleKind.ESNext).resolvedModule;
    return match ? dependency(match.resolvedFileName.slice(root.length)) : { specifier, reason: "missing" };
  }
  const candidates = [name];
  if (!posix.extname(name)) {
    for (const extension of javascriptExtensions) {
      candidates.push(name + extension, posix.join(name, "index" + extension));
    }
  }
  const matches = candidates.filter(candidate => sources.paths.has(candidate));
  if (matches.length > 1) return { specifier, reason: "ambiguous" };
  if (matches.length === 1) return dependency(matches[0]);
  return { specifier, reason: "missing" };
}

export function dependencyPaths(
  snapshot: DependencySnapshot, selected: string | readonly string[]
): ReadonlyMap<string, string | null> {
  const parents = new Map<string, string[]>();
  for (const [file, imports] of snapshot.files) {
    for (const dependency of imports) {
      if (!dependency.target) continue;
      const list = parents.get(dependency.target) ?? [];
      list.push(file);
      parents.set(dependency.target, list);
    }
  }
  // Keep one shortest path per candidate, even with cycles or repeated imports.
  const roots = typeof selected === "string" ? [selected] : selected;
  const previous = new Map<string, string | null>(roots.map(path => [path, null]));
  const queue = [...previous.keys()];
  for (const file of queue) {
    for (const dependent of parents.get(file) ?? []) {
      if (previous.has(dependent)) continue;
      previous.set(dependent, file);
      queue.push(dependent);
    }
  }
  for (const path of roots) previous.delete(path);
  return previous;
}
