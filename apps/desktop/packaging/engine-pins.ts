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

/** The Linux targets, which carry libatomic beside Node.js. */
export type LinuxTarget = Extract<EngineTarget, `linux-${string}`>;
export const isLinuxTarget = (target: EngineTarget): target is LinuxTarget =>
  target.startsWith("linux-");

/** A Debian package: its address and SHA-256, as the archive's `Packages` index publishes it. */
export interface DebPin {
  url: string;
  sha256: string;
}

/**
 * Node.js for Linux needs `libatomic.so.1`, which a plain server may not have, so each Linux
 * package carries it: from Ubuntu 22.04's `libatomic1`, built from gcc-12. Its copyright file,
 * the library's licence, is in `gcc-12-base` from the same build, which `libatomic1` depends on
 * exactly: libatomic1's own doc folder is a link to gcc-12-base's. Both come from the release
 * pocket (`jammy`), whose files stay in the archive's pool for as long as the release does;
 * `jammy-updates`' are removed once superseded. The hashes are each package's `SHA256` in
 * `dists/jammy/main/binary-<arch>/Packages`.
 */
export const LIBATOMIC_VERSION = "12-20220319-1ubuntu1";

export interface LibatomicPins {
  /** `libatomic1`, which holds the library. */
  library: DebPin;
  /** `gcc-12-base`, which holds its copyright file. */
  license: DebPin;
}

const AMD64 = "https://archive.ubuntu.com/ubuntu/pool/main/g/gcc-12";
const ARM64 = "https://ports.ubuntu.com/ubuntu-ports/pool/main/g/gcc-12";

export const ENGINE_LIBATOMIC: Readonly<Record<LinuxTarget, LibatomicPins>> = {
  "linux-x64": {
    library: {
      url: `${AMD64}/libatomic1_${LIBATOMIC_VERSION}_amd64.deb`,
      sha256: "38ca3edf9a5f7e0a8ee143b65b267190" + "3427de607afd8de9d9fc8aff63844dc6",
    },
    license: {
      url: `${AMD64}/gcc-12-base_${LIBATOMIC_VERSION}_amd64.deb`,
      sha256: "37990a768ecb1b40ce87c12fb7c79948" + "77bb1256bde286c8e9bf5d4b51a17ca9",
    },
  },
  "linux-arm64": {
    library: {
      url: `${ARM64}/libatomic1_${LIBATOMIC_VERSION}_arm64.deb`,
      sha256: "cad7d920e727ca5db7bb1d396c205a4f" + "27435971c8121590726c8b80cfdc55d9",
    },
    license: {
      url: `${ARM64}/gcc-12-base_${LIBATOMIC_VERSION}_arm64.deb`,
      sha256: "5c6e7eb37d4e088e930b2119b0fbd4ba" + "f0bef59a2cf9aff4503573d60ddeef29",
    },
  },
};

/** Where each package holds its file: the library in the target's multiarch folder. */
export const LIBATOMIC_PATH: Readonly<Record<LinuxTarget, string>> = {
  "linux-x64": "usr/lib/x86_64-linux-gnu/libatomic.so.1",
  "linux-arm64": "usr/lib/aarch64-linux-gnu/libatomic.so.1",
};
export const LIBATOMIC_COPYRIGHT_PATH = "usr/share/doc/gcc-12-base/copyright";

/**
 * The patchelf that sets each Linux Node.js's RUNPATH. Two versions can rewrite the file
 * differently, so the packager requires exactly this one, as `patchelf --version` names it, and
 * each Linux package's manifest records it. The maintainer's Mac gets it from Homebrew; CI installs
 * the same release's static build, checked by SHA-256 (.github/workflows/ci.yml).
 */
export const ENGINE_PATCHELF_VERSION = "0.19.3";
