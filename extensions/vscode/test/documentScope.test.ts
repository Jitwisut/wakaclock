import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { getEditorEntity, isFileDocument } from "../src/utils";

function documentWithScheme(scheme: string, fsPath = "/workspace/a/main.ts") {
  return { uri: { scheme, fsPath, path: fsPath } } as never;
}

describe("tracked document scope in VS Code-family hosts", () => {
  it("tracks only local file documents", () => {
    expect(isFileDocument(documentWithScheme("file"))).toBe(true);
  });

  it.each(["untitled", "vscode-notebook-cell", "git", "vscode-vfs", "vscode-remote", "output"])(
    "ignores %s documents",
    (scheme) => {
      expect(isFileDocument(documentWithScheme(scheme))).toBe(false);
      expect(getEditorEntity({ document: documentWithScheme(scheme) })).toBeUndefined();
    },
  );
});
