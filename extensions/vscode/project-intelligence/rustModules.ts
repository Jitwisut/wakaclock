import { posix } from "node:path";
import type { Language, Node, Parser } from "@vscode/tree-sitter-wasm";
import type { Dependency } from "./codeMap";
import type { GitSources } from "./gitReader";

let rustGrammar: Promise<Language> | undefined;

type Declaration = Dependency | { module: string; directory: string };

export async function openRustParser(): Promise<Parser> {
  const { Language, Parser } = await import("@vscode/tree-sitter-wasm");
  rustGrammar ??= Parser.init()
    .then(() => Language.load(require.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-rust.wasm")))
    .catch(error => {
      rustGrammar = undefined;
      throw error;
    });
  const grammar = await rustGrammar;
  const parser = new Parser();
  try {
    parser.setLanguage(grammar);
    return parser;
  } catch (error) {
    parser.delete();
    throw error;
  }
}

export function parseRustModules(parser: Parser, source: string): Declaration[] {
  const tree = parser.parse(source);
  if (!tree) return [{ specifier: "Rust source", reason: "syntax" }];
  try {
    if (tree.rootNode.hasError) return [{ specifier: "Rust source", reason: "syntax" }];
    const declarations: Declaration[] = [];
    const bodies: { node: Node; directory: string }[] = [{ node: tree.rootNode, directory: "." }];
    for (const { node, directory } of bodies) {
      let hasAttribute = false;
      for (const child of node.namedChildren) {
        if (!child || child.type === "line_comment" || child.type === "block_comment") continue;
        if (child.type === "attribute_item") {
          hasAttribute = true;
          continue;
        }
        if (child.type === "mod_item") {
          const name = child.childForFieldName("name")?.text.replace(/^r#/, "");
          const body = child.childForFieldName("body");
          if (name && hasAttribute) {
            declarations.push({ specifier: "mod " + name, reason: "configuration" });
          } else if (name && body) {
            bodies.push({ node: body, directory: posix.join(directory, name) });
          } else if (name) {
            declarations.push({ module: name, directory });
          }
        } else if (child.type === "use_declaration" || child.type === "extern_crate_declaration") {
          const specifier = child.childForFieldName("argument")?.text ?? child.childForFieldName("name")?.text;
          if (specifier) declarations.push({ specifier, reason: "configuration" });
        }
        hasAttribute = false;
      }
    }
    return declarations;
  } finally {
    tree.delete();
  }
}

function declaredModuleDirectory(file: string): string {
  const name = posix.basename(file, ".rs");
  const parent = posix.dirname(file);
  return name === "mod" ? parent : posix.join(parent, name);
}

function isConventionalRoot(file: string): boolean {
  return /^(lib|main)\.rs$/.test(file) ||
    /(^|\/)src\/(lib|main)\.rs$/.test(file) ||
    /(^|\/)(src\/bin|examples|tests|benches)\/([^/]+\.rs|[^/]+\/main\.rs)$/.test(file);
}

function resolveModule(sources: GitSources, directory: string, declaration: Declaration): Dependency {
  if (!("module" in declaration)) return declaration;
  const specifier = "mod " + declaration.module;
  const stem = posix.join(directory, declaration.directory, declaration.module);
  const matches = [stem + ".rs", posix.join(stem, "mod.rs")].filter(candidate => sources.paths.has(candidate));
  if (matches.length > 1) return { specifier, reason: "ambiguous" };
  const target = matches[0];
  if (!target) return { specifier, reason: "missing" };
  return sources.files.has(target) ? { specifier, target } : { specifier, reason: "unavailable" };
}

export function resolveRustModules(
  modules: ReadonlyMap<string, readonly Declaration[]>, sources: GitSources
): ReadonlyMap<string, Dependency[]> {
  const contexts = new Map<string, Set<string>>();
  const queue: { file: string; directory: string }[] = [];
  const addContext = (file: string, directory: string) => {
    const previous = contexts.get(file);
    if (previous?.has(directory)) return;
    if (previous) previous.add(directory);
    else contexts.set(file, new Set([directory]));
    queue.push({ file, directory });
  };
  for (const file of modules.keys()) {
    if (isConventionalRoot(file)) addContext(file, posix.dirname(file));
  }
  for (const { file, directory } of queue) {
    for (const declaration of modules.get(file) ?? []) {
      const { target } = resolveModule(sources, directory, declaration);
      if (target) addContext(target, declaredModuleDirectory(target));
    }
  }
  const files = new Map<string, Dependency[]>();
  for (const [file, declarations] of modules) {
    const directories = contexts.get(file) ?? [declaredModuleDirectory(file)];
    files.set(file, declarations.map(declaration => {
      const [first, ...alternatives] = [...directories].map(directory => resolveModule(sources, directory, declaration));
      return alternatives.some(other => other.target !== first.target || other.reason !== first.reason)
        ? { specifier: first.specifier, reason: "ambiguous" }
        : first;
    }));
  }
  return files;
}
