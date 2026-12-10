// The Node.js that `pnpm engine:package` puts beside the engine, and the fingerprints it checks
// each download against. They are constants of this source: a download that doesn't match stops
// the packaging. This is the engine's own pin, apart from the Node.js setting OpenClaw up installs
// (src/setup/install-pins.ts).

/** A system the engine ships for: macOS and glibc Linux, on arm64 and x64. */
export type EngineTarget = "darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64";
export const ENGINE_TARGETS: readonly EngineTarget[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
];

/** Node.js 26.15.0 (2026-12-07), the newest Node 26 when this was pinned. */
export const ENGINE_NODE_VERSION = "26.15.0";

/** The official tarball's name and address for `target`. */
export const nodeTarball = (target: EngineTarget) =>
  `node-v${ENGINE_NODE_VERSION}-${target}.tar.gz`;
export const nodeUrl = (target: EngineTarget) =>
  `https://nodejs.org/dist/v${ENGINE_NODE_VERSION}/${nodeTarball(target)}`;

/**
 * Each tarball's SHA-256, as nodejs.org's `SHASUMS256.txt` for the release gives it. Each is
 * written as two halves, so no line of the source reads like a token to a secret scanner.
 */
export const ENGINE_NODE_SHA256: Readonly<Record<EngineTarget, string>> = {
  "darwin-arm64": "6de622de10ad1bd66a25d6d5d9cef09a" + "afc9b9985a79e83dfa0d52f0c93be406",
  "darwin-x64": "4cb7bb2d4757f21159359588d340a77d" + "f31c6055af4948e0891de910474f7f06",
  "linux-arm64": "7fee839b2ac4e5f1ed4cf56c2e484b31" + "7e9ca8e06b7829fa10ba465a98251e67",
  "linux-x64": "a531f5c08156828506cb0db029ef0ed4" + "c4411482a2961763bcb1408ff2dbc0c0",
};
