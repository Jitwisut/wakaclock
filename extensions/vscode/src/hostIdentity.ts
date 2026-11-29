/**
 * Which VS Code-family application is running this extension.
 *
 * Forks such as Cursor or Kiro load the same VSIX. Heartbeats name the real host so the
 * dashboard can tell them apart; time counting never keys on this value. An unknown host
 * keeps the historical `vscode` identity. Editor observations sent to the broker keep
 * `vscode` regardless, because that contract accepts only that value.
 */
export interface HostIdentity {
    /** Value sent to the CLI as `WAKACLOCK_EDITOR`. */
    readonly editorId: string;
    readonly displayName: string;
}

export interface HostSignals {
    readonly uriScheme?: string;
    readonly appName?: string;
}

interface KnownHost extends HostIdentity {
    readonly schemes: readonly string[];
    /** Lower-case fragments matched against `appName` when the scheme is unknown. */
    readonly appNames: readonly string[];
}

const VSCODE: KnownHost = {
    editorId: "vscode",
    displayName: "VS Code",
    schemes: ["vscode", "vscode-insiders"],
    appNames: ["visual studio code"],
};

// Ordered so a more specific app name wins before a generic one.
const KNOWN_HOSTS: readonly KnownHost[] = [
    { editorId: "cursor", displayName: "Cursor", schemes: ["cursor"], appNames: ["cursor"] },
    { editorId: "windsurf", displayName: "Windsurf", schemes: ["windsurf"], appNames: ["windsurf"] },
    { editorId: "kiro", displayName: "Kiro", schemes: ["kiro"], appNames: ["kiro"] },
    { editorId: "qoder", displayName: "Qoder", schemes: ["qoder"], appNames: ["qoder"] },
    {
        editorId: "azuredatastudio",
        displayName: "Azure Data Studio",
        schemes: ["azuredatastudio"],
        appNames: ["azure data studio"],
    },
    { editorId: "vscodium", displayName: "VSCodium", schemes: ["vscodium"], appNames: ["vscodium"] },
    {
        editorId: "antigravity",
        displayName: "Antigravity",
        schemes: ["antigravity"],
        appNames: ["antigravity"],
    },
    { editorId: "trae", displayName: "Trae", schemes: ["trae"], appNames: ["trae"] },
    VSCODE,
];

/** Every editor ID this module can produce. */
export const VSCODE_FAMILY_EDITOR_IDS: readonly string[] = KNOWN_HOSTS.map((host) => host.editorId);

function identity(host: KnownHost): HostIdentity {
    return { editorId: host.editorId, displayName: host.displayName };
}

export function resolveHost(signals: HostSignals): HostIdentity {
    const scheme = signals.uriScheme?.trim().toLowerCase();
    if (scheme) {
        const byScheme = KNOWN_HOSTS.find((host) => host.schemes.includes(scheme));
        if (byScheme) return identity(byScheme);
    }
    const appName = signals.appName?.trim().toLowerCase();
    if (appName) {
        const byName = KNOWN_HOSTS.find((host) =>
            host.appNames.some((fragment) => appName.includes(fragment)),
        );
        if (byName) return identity(byName);
    }
    return identity(VSCODE);
}
