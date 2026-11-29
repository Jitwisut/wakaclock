import { describe, expect, it } from "vitest";
import { resolveHost, VSCODE_FAMILY_EDITOR_IDS } from "../src/hostIdentity";

describe("resolveHost", () => {
  it.each([
    ["vscode", "vscode", "VS Code"],
    ["vscode-insiders", "vscode", "VS Code"],
    ["cursor", "cursor", "Cursor"],
    ["windsurf", "windsurf", "Windsurf"],
    ["kiro", "kiro", "Kiro"],
    ["qoder", "qoder", "Qoder"],
    ["azuredatastudio", "azuredatastudio", "Azure Data Studio"],
    ["vscodium", "vscodium", "VSCodium"],
    ["antigravity", "antigravity", "Antigravity"],
    ["trae", "trae", "Trae"],
  ])("maps the %s URI scheme", (uriScheme, editorId, displayName) => {
    expect(resolveHost({ uriScheme })).toEqual({ editorId, displayName });
  });

  it("ignores case and surrounding whitespace in the scheme", () => {
    expect(resolveHost({ uriScheme: "  Cursor " }).editorId).toBe("cursor");
  });

  it("falls back to the application name when the scheme is unknown", () => {
    expect(resolveHost({ uriScheme: "something-new", appName: "Kiro" }).editorId).toBe("kiro");
    expect(resolveHost({ appName: "Azure Data Studio" }).editorId).toBe("azuredatastudio");
    expect(resolveHost({ appName: "Visual Studio Code - Insiders" }).editorId).toBe("vscode");
  });

  it("prefers the scheme over a conflicting application name", () => {
    expect(resolveHost({ uriScheme: "cursor", appName: "Visual Studio Code" }).editorId).toBe("cursor");
  });

  it("keeps the historical vscode identity for unknown or missing hosts", () => {
    expect(resolveHost({})).toEqual({ editorId: "vscode", displayName: "VS Code" });
    expect(resolveHost({ uriScheme: "acme-ide", appName: "Acme IDE" }).editorId).toBe("vscode");
    expect(resolveHost({ uriScheme: "", appName: "  " }).editorId).toBe("vscode");
  });

  it("lists every editor ID it can produce exactly once", () => {
    expect(new Set(VSCODE_FAMILY_EDITOR_IDS).size).toBe(VSCODE_FAMILY_EDITOR_IDS.length);
    expect(VSCODE_FAMILY_EDITOR_IDS).toContain("vscode");
    expect(VSCODE_FAMILY_EDITOR_IDS).toHaveLength(9);
  });
});
