import { Language, Parser } from "@vscode/tree-sitter-wasm";
import { afterEach, expect, it, vi } from "vitest";
import { buildCodeMap } from "../project-intelligence/codeMap";

afterEach(() => vi.restoreAllMocks());

const files = new Map([["lib.rs", "mod child;"], ["child.rs", ""]]);
const sources = { files, paths: new Set(files.keys()), skipped: 0 };
const run = (signal = new AbortController().signal) => buildCodeMap("fixture", sources, signal);

it("retries the Rust grammar and shares it across concurrent and repeated maps", async () => {
  const load = vi.spyOn(Language, "load").mockRejectedValueOnce(new Error("temporary grammar error"));
  const js = new Map([["main.js", ""]]);
  await buildCodeMap("fixture", { files: js, paths: new Set(js.keys()), skipped: 0 }, new AbortController().signal);
  expect(load).not.toHaveBeenCalled();
  await expect(run()).rejects.toThrow("temporary grammar error");
  load.mockClear();

  const remove = vi.spyOn(Parser.prototype, "delete");
  const results = await Promise.all([run(), run()]);
  for (const result of results) expect(result.files.get("lib.rs")).toEqual([{ specifier: "mod child", target: "child.rs" }]);
  for (let index = 2; index < 100; index++) await run();
  expect(load).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(100);

  const controller = new AbortController();
  const original = Parser.prototype.parse;
  // Abort between the first file and the next event-loop yield.
  vi.spyOn(Parser.prototype, "parse").mockImplementationOnce(function (this: Parser, ...args) {
    const tree = original.apply(this, args);
    controller.abort();
    return tree;
  });
  await expect(run(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(remove).toHaveBeenCalledTimes(101);
});
