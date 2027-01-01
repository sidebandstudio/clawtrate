// `pnpm engine:package --version <v>`: the engine as one tarball a system, for macOS and Linux.
//
//   --targets darwin-arm64,darwin-x64,linux-x64,linux-arm64   which ones (all four by default)
//   --out <dir>                                                where (.release/engine/<v>/)
//   --unsigned                                                 no signatures, on any system
//
// It builds the engine once (`pnpm engine:build`), takes `bin/node` and `LICENSE` from the
// official Node.js tarball of each system, checked against engine-pins.ts, and lays out
// `clawtrate-engine-<v>-<target>/`: a launcher in `bin/`, Node.js and the engine in `lib/`, a
// manifest and the licences. A macOS Node.js must run on the oldest macOS the desktop supports.
// A Linux one needs libatomic, which a plain server may lack: the package carries Ubuntu's in
// `lib/`, with its licence, and `patchelf`, at the version engine-pins.ts pins, points Node.js's
// RUNPATH at its own folder. A Mac build adds ClawtrateLink beside the Mac Node.js. A signed
// release signs and notarizes both Mac programs together (engine-sign.ts) and
// signs engine-feed.json with the vault's Ed25519 key. Each folder becomes a tarball with the same
// bytes on every run from the same commit, beside engine-feed.json and engine-SHA256SUMS.
// The files go on the same GitHub release as that version's Mac beta, tag `v<version>`, whose
// `feed.json` is the desktop's: hence the `engine-` names. Nothing here makes a tag or publishes.
//
// Everything is made in a work folder beside the output and moved into place at the end, so a
// run that stops, a signal included, leaves no partial tarball or feed.
import { requireOrdinaryBuild } from "../../../packages/engine/scripts/computer-build.ts";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import type { KeyObject } from "node:crypto";
import { MACOS_OLDEST } from "@clawtrate/machines";
import { REPOSITORY, TEAM_ID } from "./beta-files.ts";
import { buildConnections, connectionVariableProblem, takeConnections } from "./connections.ts";
import { buildEngineLink, LINK_FILE } from "./computer-link.ts";
import {
  MAC_TARGETS,
  readComputerProof,
  trialCommit,
  trialFolder,
  type ComputerProof,
} from "./computer-proof.ts";
import { appsAskedOff } from "../../../packages/engine/src/apps/on.ts";
import { SCHEMA_VERSION } from "../../../packages/engine/src/schema.ts";
import { MAX_FEED_BYTES, MAX_SIGNATURE_BYTES } from "../../../packages/engine/src/update.ts";
import { holdsLiteral } from "./literal.ts";
import { enginePackage } from "./update-defines.ts";
import { EM_AARCH64, EM_X86_64, machOMinos, readElf, type ElfDynamic } from "./engine-binary.ts";
import {
  ENGINE_LIBATOMIC,
  ENGINE_NODE_SHA256,
  ENGINE_NODE_VERSION,
  ENGINE_PATCHELF_VERSION,
  ENGINE_TARGETS,
  isLinuxTarget,
  LIBATOMIC_COPYRIGHT_PATH,
  LIBATOMIC_PATH,
  nodeUrl,
  nodeTarball,
  type DebPin,
  type EngineTarget,
  type LibatomicPins,
  type LinuxTarget,
} from "./engine-pins.ts";
import {
  checkedBytes,
  codesignPrograms,
  macProgram,
  type MacProgram,
  FEED_KEY_NAME,
  FEED_PUBLIC_KEYS,
  notarizePrograms,
  readFeedKey,
  signFeed,
  signMacPrograms,
} from "./engine-sign.ts";
import { Stopping } from "./engine-stop.ts";
import { gzipFixed, readAr, readTar, readTarGz, writeTar, type TarEntry } from "./engine-tar.ts";
import {
  privateFolder,
  readSecrets,
  releaseStateFolder,
  run,
  Stop,
  type Run,
  type RunResult,
  type Secrets,
  type Signing,
} from "./release-beta.ts";
import { INSTALL_SCRIPT, TEAM_PLACEHOLDER } from "./site-feed.ts";

const ROOT = join(import.meta.dirname, "../../..");

/** A refusal: the message is printed and the command exits 1. */
function stop(message: string): never {
  throw new Stop(message);
}

/** A version as `pnpm engine:build` takes it (packages/engine/scripts/build.ts). */
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/** The engine's built file, where `pnpm engine:build` writes it. */
export const ENGINE_BUILT = "packages/engine/dist/engine.mjs";
/** The engine's notices, which `pnpm credits:build` generates, shipped in LICENSES/. */
export const NOTICES = "packages/engine/third-party-notices.txt";
/** The GNU GPL version 3, whose terms libatomic's copyright file names; shipped beside it. */
export const GPL3 = "apps/desktop/packaging/licenses/GPL-3.0.txt";

/** The files beside the tarballs, named apart from the desktop beta's on the same release. */
export const FEED_FILE = "engine-feed.json";
export const SIGNATURE_FILE = "engine-feed.json.sig";
export const SUMS_FILE = "engine-SHA256SUMS";

/** The install script that pins the Mac releases' team (site-feed.ts checks it on deploy). */
export const TEAM_SCRIPT = join("site", INSTALL_SCRIPT);

/**
 * The team the Mac releases are signed by, as the install script pins it: exactly one
 * `CLAWTRATE_TEAM_ID="…"` of ten capital letters or digits, and not the placeholder.
 */
export function pinnedTeam(root: string): string {
  let text: string;
  try {
    text = readFileSync(join(root, TEAM_SCRIPT), "utf8");
  } catch {
    stop(`${TEAM_SCRIPT} is missing, so the team the engine checks is unknown.`);
  }
  const pins = [...text.matchAll(/^CLAWTRATE_TEAM_ID="([^"]*)"$/gm)];
  const team = pins.length === 1 ? pins[0]![1]! : "";
  if (team === TEAM_PLACEHOLDER || !TEAM_ID.test(team))
    stop(`${TEAM_SCRIPT} must pin CLAWTRATE_TEAM_ID once, as ten capital letters or digits.`);
  return team;
}

/**
 * This user's cache for the Node.js and Ubuntu package downloads: ~/Library/Caches on macOS, the
 * XDG cache folder elsewhere. Never a folder derived from --out.
 */
export function cacheFolder(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string) {
  const xdg = env.XDG_CACHE_HOME;
  const base =
    platform === "darwin"
      ? join(home, "Library", "Caches")
      : xdg && isAbsolute(xdg)
        ? xdg
        : join(home, ".cache");
  return join(base, "clawtrate-engine-package", "node");
}

export const packageName = (version: string, target: EngineTarget) =>
  `clawtrate-engine-${version}-${target}`;
export const tarballName = (version: string, target: EngineTarget) =>
  `${packageName(version, target)}.tar.gz`;
export const downloadUrl = (version: string, target: EngineTarget) =>
  `https://github.com/${REPOSITORY}/releases/download/v${version}/${tarballName(version, target)}`;

/**
 * bin/clawtrate-engine. It follows links to itself one at a time, so `~/.local/bin`'s link to
 * `program/current/bin/clawtrate-engine` works with `current` a link too, then runs the Node.js
 * and the engine beside its real folder. POSIX sh, with `readlink` for each link.
 */
export const LAUNCHER = `#!/bin/sh
# Clawtrate's engine: runs the Node.js beside this file on the engine beside it.
self=$0
hops=0
while [ -L "$self" ]; do
  hops=$((hops + 1))
  if [ "$hops" -gt 40 ]; then
    echo "clawtrate-engine: too many links to $0" >&2
    exit 1
  fi
  link=$(readlink "$self") || exit 1
  case $link in
    /*) self=$link ;;
    *) self=$(dirname -- "$self")/$link ;;
  esac
done
dir=$(CDPATH= cd -P -- "$(dirname -- "$self")" && pwd -P) || exit 1
exec "$dir/../lib/node" "$dir/../lib/engine.mjs" "$@"
`;

/** manifest.json: what a folder holds. */
export interface Manifest {
  version: string;
  commit: string;
  node: string;
  target: EngineTarget;
  /** On Linux: the patchelf version that set Node.js's RUNPATH. */
  patchelf?: string;
}

export const manifestText = (manifest: Manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

/** The files of one target's folder, by path inside it, with their modes. */
export interface Layout {
  launcher: string;
  node: Uint8Array;
  link?: Uint8Array;
  engine: Uint8Array;
  manifest: Manifest;
  connections?: Uint8Array;
  nodeLicense: Uint8Array;
  notices: Uint8Array;
  /** On Linux: Ubuntu's libatomic, its copyright file and the GPL version 3 that file names. */
  libatomic?: { library: Uint8Array; copyright: Uint8Array; gpl: Uint8Array };
}

const EXECUTABLES = new Set(["bin/clawtrate-engine", "lib/node", `lib/${LINK_FILE}`]);
/** Where a Linux package carries libatomic: beside Node.js, which finds it through `$ORIGIN`. */
export const LIBATOMIC_FILE = "lib/libatomic.so.1";

export function layoutFiles(layout: Layout): Array<{ path: string; data: Uint8Array }> {
  return [
    { path: "bin/clawtrate-engine", data: Buffer.from(layout.launcher) },
    { path: "lib/node", data: layout.node },
    ...(layout.connections ? [{ path: "lib/connections.node", data: layout.connections }] : []),
    ...(layout.link ? [{ path: `lib/${LINK_FILE}`, data: layout.link }] : []),
    { path: "lib/engine.mjs", data: layout.engine },
    { path: "manifest.json", data: Buffer.from(manifestText(layout.manifest)) },
    { path: "LICENSES/node-LICENSE", data: layout.nodeLicense },
    { path: "LICENSES/THIRD-PARTY-NOTICES.txt", data: layout.notices },
    ...(layout.libatomic
      ? [
          { path: LIBATOMIC_FILE, data: layout.libatomic.library },
          { path: "LICENSES/libatomic-copyright", data: layout.libatomic.copyright },
          { path: "LICENSES/GPL-3", data: layout.libatomic.gpl },
        ]
      : []),
  ];
}

/**
 * The tarball of `files` under `top/`: sorted, at `mtime`, owned by 0:0 with no names, the
 * programs and folders 0755, every other file 0644, gzipped with no time in its header.
 */
export function packTarball(
  top: string,
  files: ReadonlyArray<{ path: string; data: Uint8Array }>,
  mtime: number,
): Buffer {
  const folders = new Set<string>([`${top}/`]);
  const entries: TarEntry[] = [];
  for (const { path, data } of files) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(`${top}/${parts.slice(0, i).join("/")}/`);
    entries.push({ path: `${top}/${path}`, mode: EXECUTABLES.has(path) ? 0o755 : 0o644, data });
  }
  for (const folder of folders) entries.push({ path: folder, mode: 0o755 });
  return gzipFixed(writeTar(entries, mtime));
}

/** A tarball's line in feed.json. */
export interface FeedFile {
  url: string;
  size: number;
  sha256: string;
}
export interface EngineFeed {
  format: 1;
  version: string;
  releaseDate: string;
  files: Partial<Record<EngineTarget, FeedFile>>;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A written tarball, by its size and SHA-256. */
export interface Written {
  target: EngineTarget;
  size: number;
  sha256: string;
}

export function makeFeed(
  version: string,
  releaseDate: Date,
  tarballs: readonly Written[],
  proof?: ComputerProof,
): EngineFeed {
  if (
    proof &&
    (proof.kind !== "engine-darwin" ||
      proof.version !== version ||
      tarballs.length !== MAC_TARGETS.length ||
      !MAC_TARGETS.every((target) => tarballs.some((file) => file.target === target)))
  )
    throw new Error("The private Mac trial requires exactly its two Mac archives.");
  const files: Partial<Record<EngineTarget, FeedFile>> = {};
  for (const { target, size, sha256 } of [...tarballs].sort((a, b) =>
    a.target.localeCompare(b.target),
  ))
    files[target] = {
      url: proof
        ? proof.engine[target as keyof ComputerProof["engine"]]
        : downloadUrl(version, target),
      size,
      sha256,
    };
  const feed: EngineFeed = { format: 1, version, releaseDate: releaseDate.toISOString(), files };
  if (proof) enginePackage(FEED_FILE, feedText(feed), version, proof);
  return feed;
}

export const feedText = (feed: EngineFeed) => `${JSON.stringify(feed, null, 2)}\n`;

export function sumsText(version: string, tarballs: readonly Written[]): string {
  return tarballs
    .map(({ target, sha256 }) => ({ name: tarballName(version, target), sha256 }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, sha256 }) => `${sha256}  ${name}\n`)
    .join("");
}

/** Gets an address's bytes. The real one is `fetch`; the tests pass their own. */
export type Fetch = (url: string) => Promise<Uint8Array>;

const realFetch: Fetch = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * The file at `url`, from `cache` or the network, refused unless its SHA-256 is `pin`. A cached
 * copy that differs is dropped and downloaded again; only a matching download is kept in the cache.
 */
async function pinnedDownload(
  url: string,
  pin: string,
  cache: string,
  get: Fetch,
): Promise<Uint8Array> {
  const { host, pathname } = new URL(url);
  const name = basename(pathname);
  const cached = join(cache, name);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === pin) return bytes;
    rmSync(cached, { force: true });
  }
  let bytes: Uint8Array;
  try {
    bytes = await get(url);
  } catch (error) {
    stop(`Could not download ${url} (${(error as Error).message}).`);
  }
  if (sha256(bytes) !== pin)
    stop(`${name} from ${host} does not have the SHA-256 that engine-pins.ts pins.`);
  privateFolder(cache);
  // Created new, so a file or link already at the name makes the write fail, never followed.
  const partial = `${cached}.${process.pid}.partial`;
  try {
    writeFileSync(partial, bytes, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    stop(`${partial} is already there. Remove it and run again.`);
  }
  renameSync(partial, cached);
  return bytes;
}

/** The official Node.js tarball for `target`, as `pinnedDownload` gets it. */
export const nodeDownload = (
  target: EngineTarget,
  cache: string,
  get: Fetch,
  pins: Readonly<Record<EngineTarget, string>> = ENGINE_NODE_SHA256,
) => pinnedDownload(nodeUrl(target), pins[target], cache, get);

/** An Ubuntu package, as `pinnedDownload` gets it. */
export const debDownload = (pin: DebPin, cache: string, get: Fetch) =>
  pinnedDownload(pin.url, pin.sha256, cache, get);

/** `bin/node` and `LICENSE` from a Node.js tarball; refuses one that lacks either as a plain file. */
export function nodeFiles(
  tarball: Uint8Array,
  target: EngineTarget,
): { node: Buffer; license: Buffer } {
  const top = `node-v${ENGINE_NODE_VERSION}-${target}`;
  let node: Buffer | null = null;
  let license: Buffer | null = null;
  let entries: ReturnType<typeof readTarGz>;
  try {
    entries = readTarGz(tarball);
  } catch {
    stop(`${nodeTarball(target)} is not a gzipped tarball.`);
  }
  for (const entry of entries) {
    const plain = entry.type === "0" || entry.type === "\0";
    // Copied out, so the whole unpacked tarball is not kept alive for two of its files.
    if (entry.path === `${top}/bin/node` && plain) node = Buffer.from(entry.data);
    if (entry.path === `${top}/LICENSE` && plain) license = Buffer.from(entry.data);
  }
  if (!node || !license) stop(`${nodeTarball(target)} has no ${top}/bin/node or LICENSE.`);
  return { node, license };
}

/**
 * Stops unless `target`'s Node.js runs on the oldest macOS the desktop supports, `floor`: its
 * Mach-O `LC_BUILD_VERSION` minos must not be newer. Returns that minos, for the log.
 */
export function holdMacFloor(
  target: EngineTarget,
  node: Uint8Array,
  floor: { major: number; minor: number } = MACOS_OLDEST,
): string {
  let minos: { major: number; minor: number; patch: number };
  try {
    minos = machOMinos(node);
  } catch (error) {
    stop(`${target}: Node.js ${(error as Error).message}.`);
  }
  const found = `${minos.major}.${minos.minor}${minos.patch ? `.${minos.patch}` : ""}`;
  // The floor is a release's first build (13.5 is 13.5.0): a later patch is newer than it.
  const above =
    minos.major !== floor.major
      ? minos.major > floor.major
      : minos.minor !== floor.minor
        ? minos.minor > floor.minor
        : minos.patch > 0;
  if (above)
    stop(
      `${target}: Node.js ${ENGINE_NODE_VERSION} needs macOS ${found} (its minos), newer than the floor of macOS ${floor.major}.${floor.minor} that MACOS_OLDEST sets.`,
    );
  return found;
}

/** The most a package's data.tar.zst may unpack to; libatomic1's is under 100 KB. */
const DEB_DATA_LIMIT = 16 * 1024 * 1024;

/**
 * The regular file at `path` in a Debian package's data.tar.zst. A link is followed inside the
 * archive, as `libatomic.so.1` links to its versioned name; one that leaves the archive, or any
 * other kind of entry, is refused. `name` says which package, for the messages.
 */
export function debFile(deb: Uint8Array, path: string, name: string): Buffer {
  let data: Buffer | undefined;
  try {
    data = readAr(deb).find((member) => member.name === "data.tar.zst")?.data;
  } catch (error) {
    stop(`${name} is not a Debian package: ${(error as Error).message}.`);
  }
  if (!data) stop(`${name} has no data.tar.zst.`);
  let entries: ReturnType<typeof readTar>;
  try {
    entries = readTar(zstdDecompressSync(data, { maxOutputLength: DEB_DATA_LIMIT }));
  } catch {
    stop(`${name}'s data.tar.zst is not a zstd-compressed tarball.`);
  }
  // Debian's paths start with `./`, and its folders end with `/`.
  const clean = (entry: string) => posix.normalize(entry).replace(/^\.\//, "").replace(/\/$/, "");
  const byPath = new Map(entries.map((entry) => [clean(entry.path), entry]));
  let at = path;
  for (let hops = 0; hops < 8; hops++) {
    const entry = byPath.get(at);
    if (!entry) stop(`${name} has no ${at}.`);
    if (entry.type === "0" || entry.type === "\0") return Buffer.from(entry.data);
    if (entry.type !== "2") stop(`${name}'s ${at} is neither a file nor a link to one.`);
    const next = posix.normalize(posix.join(posix.dirname(at), entry.linkname));
    if (posix.isAbsolute(entry.linkname) || next === ".." || next.startsWith("../"))
      stop(`${name}'s ${at} links outside the package.`);
    at = next;
  }
  stop(`${name}'s ${path} goes through too many links.`);
}

/** The ELF machine of each Linux target. */
const ELF_MACHINE: Readonly<Record<LinuxTarget, number>> = {
  "linux-x64": EM_X86_64,
  "linux-arm64": EM_AARCH64,
};

const readElfOf = (target: EngineTarget, what: string, bytes: Uint8Array): ElfDynamic => {
  try {
    return readElf(bytes);
  } catch (error) {
    stop(`${target}: ${what} ${(error as Error).message}.`);
  }
};

/** `libatomic.so.1` and its copyright file from the pinned packages; refused unless for `target`. */
export function libatomicFiles(
  target: LinuxTarget,
  libraryDeb: Uint8Array,
  licenseDeb: Uint8Array,
  pins: LibatomicPins = ENGINE_LIBATOMIC[target],
): { library: Buffer; copyright: Buffer } {
  const library = debFile(libraryDeb, LIBATOMIC_PATH[target], basename(pins.library.url));
  const { machine } = readElfOf(target, "libatomic.so.1", library);
  if (machine !== ELF_MACHINE[target])
    stop(`${target}: libatomic.so.1 is for ELF machine ${machine}, not ${ELF_MACHINE[target]}.`);
  const copyright = debFile(licenseDeb, LIBATOMIC_COPYRIGHT_PATH, basename(pins.license.url));
  return { library, copyright };
}

export const PATCHELF_MISSING = `Install patchelf ${ENGINE_PATCHELF_VERSION} to package the Linux engine (brew install patchelf, or see docs/development/releases.md).`;

/** The sentence for a patchelf of another version than the pinned one. */
export const patchelfMismatch = (found: string) =>
  `patchelf ${found} is installed, but the Linux engine is packaged with patchelf ${ENGINE_PATCHELF_VERSION} exactly (see docs/development/releases.md).`;

/** Stops with one sentence unless `patchelf` runs and is the pinned version. */
function requirePatchelf(runner: Run): void {
  const said = runner("patchelf", ["--version"]);
  if (said.status !== 0) stop(PATCHELF_MISSING);
  const found = /^patchelf (\S+)$/.exec(said.stdout.trim())?.[1];
  if (found !== ENGINE_PATCHELF_VERSION) stop(patchelfMismatch(found ?? "of an unknown version"));
}

/**
 * Sets the Linux Node.js at `file` to look for libraries in its own folder first (RUNPATH
 * `$ORIGIN`), so it finds the libatomic beside it with no environment variable. Then reads the
 * dynamic section back: RUNPATH must be `$ORIGIN`, and libatomic still needed.
 */
export function setNodeRunpath(runner: Run, target: LinuxTarget, file: string): void {
  const set = runner("patchelf", ["--set-rpath", "$ORIGIN", file]);
  if (set.status !== 0)
    stop(
      `patchelf could not set ${target}'s Node.js RUNPATH: ${set.stderr.trim() || "no reason given"}.`,
    );
  const { runpath, needed } = readElfOf(target, "Node.js", readFileSync(file));
  if (runpath !== "$ORIGIN")
    stop(`${target}: Node.js's RUNPATH is ${runpath ?? "unset"} after patchelf, not $ORIGIN.`);
  if (!needed.includes("libatomic.so.1"))
    stop(`${target}: Node.js does not need libatomic.so.1 after patchelf.`);
}

export interface Options {
  version: string;
  targets: EngineTarget[];
  out: string;
  unsigned: boolean;
}

/** The command line as options; usage errors stop with one sentence. */
export function parseOptions(argv: string[], root = ROOT): Options {
  let values: { version?: string; targets?: string; out?: string; unsigned?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        version: { type: "string" },
        targets: { type: "string" },
        out: { type: "string" },
        unsigned: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    stop(`${(error as Error).message.replace(/\.$/, "")}.`);
  }
  const version = values.version;
  if (!version) stop("Name the release with --version <version>.");
  if (!VERSION.test(version)) stop(`${version} is not a version.`);
  const targets: EngineTarget[] = [];
  for (const name of (values.targets ?? ENGINE_TARGETS.join(",")).split(",")) {
    const target = name.trim() as EngineTarget;
    if (!ENGINE_TARGETS.includes(target))
      stop(`${name} is not one of the targets: ${ENGINE_TARGETS.join(", ")}.`);
    if (!targets.includes(target)) targets.push(target);
  }
  const out = resolve(values.out ?? join(root, ".release/engine", version));
  // Inside the repository, only under the ignored .release/: no download or tarball lands in
  // a tracked folder.
  const inRoot = relative(root, out);
  const inRelease = relative(join(root, ".release"), out);
  if (
    !inRoot.startsWith("..") &&
    !isAbsolute(inRoot) &&
    (inRelease.startsWith("..") || isAbsolute(inRelease) || inRelease === "")
  )
    stop(`Put --out under .release/ or outside the repository, not at ${out}.`);
  return { version: version, targets, out, unsigned: values.unsigned === true };
}

/** What a run reaches outside itself; the tests pass stand-ins. */
export interface Deps {
  buildConnections(file: string, env: NodeJS.ProcessEnv): Promise<void>;
  runner: Run;
  buildLink: typeof buildEngineLink;
  fetch: Fetch;
  platform: NodeJS.Platform;
  now: () => Date;
  /** What tools get, without the sign-in settings. */
  env: NodeJS.ProcessEnv;
  /** The sign-in settings, as `takeConnections` gives them: only for `buildConnections`. */
  connections: NodeJS.ProcessEnv;
  root: string;
  /** This user's release state folder, for the lock and the signing folder. */
  state: string;
  feedPublicKeys: readonly string[];
  /** Each Node.js tarball's SHA-256. */
  pins: Readonly<Record<EngineTarget, string>>;
  /** The Ubuntu packages each Linux target's libatomic comes from. */
  libatomic: Readonly<Record<LinuxTarget, LibatomicPins>>;
  /** This user's download cache (`cacheFolder`). */
  cache: string;
  /** How a signal ends the run: with exit code 130. */
  exit: (code: number) => void;
}

/**
 * The real tools and places: what `pnpm engine:package` runs with. Whoever took the sign-in
 * settings out of the environment already, as a release does, gives them.
 */
export const DEPS = (connections = takeConnections(process.env)): Deps => ({
  buildConnections,
  runner: run,
  buildLink: buildEngineLink,
  fetch: realFetch,
  platform: process.platform,
  now: () => new Date(),
  env: process.env,
  connections,
  root: ROOT,
  state: releaseStateFolder(),
  feedPublicKeys: FEED_PUBLIC_KEYS,
  pins: ENGINE_NODE_SHA256,
  libatomic: ENGINE_LIBATOMIC,
  cache: cacheFolder(process.platform, process.env, homedir()),
  exit: (code) => process.exit(code),
});

/** The tarballs' time: SOURCE_DATE_EPOCH when set, else the commit's. */
function sourceEpoch(deps: Deps): number {
  const given = deps.env.SOURCE_DATE_EPOCH?.trim();
  if (given) {
    if (!/^\d+$/.test(given)) stop(`SOURCE_DATE_EPOCH is not a number of seconds: ${given}.`);
    return Number(given);
  }
  const shown = deps.runner("git", ["show", "-s", "--format=%ct", "HEAD"], { cwd: deps.root });
  const epoch = shown.stdout.trim();
  if (shown.status !== 0 || !/^\d+$/.test(epoch))
    stop("Could not read the commit's time from git.");
  return Number(epoch);
}

/**
 * Builds the engine once, given the version and, signed, the team whose signature `update`
 * requires of the Node.js it unpacks; unsigned, no team. Then checks that the built file says
 * both: the team, or null exactly for an unsigned build.
 */
function ordinaryBundle(deps: Deps, version: string, team: string | null): string {
  const env: NodeJS.ProcessEnv = { ...deps.env, CLAWTRATE_ENGINE_VERSION: version };
  delete env.CLAWTRATE_ENGINE_TEAM_ID;
  if (team) env.CLAWTRATE_ENGINE_TEAM_ID = team;
  // Its own output reaches the terminal, so a failure says why above this one's sentence.
  const built = deps.runner("pnpm", ["engine:build"], { cwd: deps.root, env, inherit: true });
  const file = join(deps.root, ENGINE_BUILT);
  if (built.status !== 0 || !existsSync(file)) stop("pnpm engine:build failed.");
  return file;
}

async function buildEngine(
  deps: Deps,
  work: string,
  version: string,
  team: string | null,
  proof?: ComputerProof,
): Promise<Buffer> {
  // In a trial the one-use pipe ends in this process. Pass the checked choice
  // straight to the bundler and never pick up another build's dist file.
  const file = proof
    ? await (
        await import("../../../packages/engine/scripts/build.ts")
      ).buildEngine(
        join(work, "bundle"),
        version,
        proof.team,
        proof.origin + "/engine/feed.json",
        undefined,
        proof,
      )
    : ordinaryBundle(deps, version, team);
  // Another run can rebuild the checkout's file while this one checks its version.
  const engine = readFileSync(file);
  const copy = join(work, "engine.mjs");
  writeFileSync(copy, engine);
  const said = deps.runner(process.execPath, [copy, "--version", "--json"], { cwd: deps.root });
  let reported: {
    version?: unknown;
    schema?: unknown;
    team?: unknown;
    feed?: unknown;
    computerLink?: unknown;
    apps?: unknown;
  } = {};
  try {
    reported = JSON.parse(said.stdout) as typeof reported;
  } catch {
    // Checked below.
  }
  if (said.status !== 0 || reported.version !== version)
    stop(`The built engine does not say it is ${version}.`);
  // A release's feed tells installed Macs this number (release-beta.ts).
  if (reported.schema !== SCHEMA_VERSION)
    stop(`The built engine does not say its record schema is ${SCHEMA_VERSION}.`);
  if (reported.team !== team) stop(`The built engine does not say its team is ${team ?? "null"}.`);
  if ((reported.apps === "off") !== appsAskedOff(deps.env.CLAWTRATE_APPS))
    stop("The built engine does not have apps on or off as CLAWTRATE_APPS asks.");
  for (const name of ["CLAWTRATE_ENGINE_CHAT_URL", "CLAWTRATE_ENGINE_DISCORD_KEY"]) {
    const given = deps.env[name]?.trim();
    if (given && !holdsLiteral(engine.toString("utf8"), given))
      stop(`The built engine is not built with ${name}.`);
  }
  if (
    (proof && reported.feed !== proof.origin + "/engine/feed.json") ||
    reported.computerLink !== (team ? 1 : undefined)
  )
    stop("The engine has the wrong computer connection or feed.");
  return engine;
}

/** A work folder's name; each records the pid of the run that made it. */
const WORK_FOLDER = /^\.engine-package-[A-Za-z0-9]{6}$/;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Removes the work folders in `parent` that runs which have ended left. One whose pid is alive is
 * another run's; one with no readable pid may be a run just starting, so both are left alone.
 */
export function clearWorkLeftovers(parent: string): void {
  if (!existsSync(parent)) return;
  for (const name of readdirSync(parent).filter((entry) => WORK_FOLDER.test(entry))) {
    const folder = join(parent, name);
    let pid = Number.NaN;
    try {
      pid = Number(readFileSync(join(folder, "pid"), "utf8"));
    } catch {
      // No pid file.
    }
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue;
    rmSync(folder, { recursive: true, force: true });
    console.log(`Removed ${folder}, which an interrupted run (pid ${pid}) left.`);
  }
}

/** Moves the finished `staged` folder to `out`, which must not hold anything yet. */
function moveIntoPlace(staged: string, out: string): void {
  if (existsSync(out)) {
    if (!statSync(out).isDirectory() || readdirSync(out).length) stop(`${out} is not empty.`);
    rmdirSync(out);
  }
  renameSync(staged, out);
}

/**
 * What a signed run is given by a release that already holds this user's release lock and a
 * release keychain on the search list (release-beta.ts): that keychain, and a private folder of
 * the release's to notarize from. Given one, the run takes no lock and makes no keychain.
 */
export interface EngineSession {
  signing: Signing;
  folder: string;
  stopping: Stopping;
  submit: (args: string[], timeout: number) => Promise<RunResult>;
}

/** A thin Mac executable for this CPU, tied to this exact engine. Check again after signing. */
function linkBytes(program: MacProgram, engineDigest: string) {
  const data = checkedBytes(program);
  const cpu = program.target === "darwin-arm64" ? 0x0100000c : 0x01000007;
  if (
    data.length < 32 ||
    data.readUInt32LE(0) !== 0xfeedfacf ||
    data.readUInt32LE(4) !== cpu ||
    data.readUInt32LE(12) !== 2 ||
    !data.includes(engineDigest)
  )
    stop(`${LINK_FILE} does not match the ${program.target} engine.`);
  return data;
}

/** The whole run. Returns the files it wrote to `options.out`, by name. */
export async function packageEngine(
  options: Options,
  deps: Deps = DEPS(),
  session?: EngineSession,
): Promise<string[]> {
  requireOrdinaryBuild(deps.env);
  return writePackage(options, deps, session);
}

/** Called directly by the isolated Mac worker with its live signing session.
 * No CLI command or ordinary release can select this path. */
export async function packageComputerEngine(out: string, deps: Deps, session: EngineSession) {
  if (!session) stop("The private Mac trial needs its own output folder and signing session.");
  const folder = trialFolder(deps.root, out, "engine-darwin");
  const env = { ...deps.env };
  const proof = await readComputerProof(
    {
      kind: "engine-darwin",
      platform: deps.platform,
      commit: trialCommit(deps.runner, deps.root),
      team: pinnedTeam(deps.root),
      sessionTeam: session.signing.teamId,
    },
    env,
  );
  return writePackage(
    { out: folder.output, version: proof.version, targets: [...MAC_TARGETS], unsigned: false },
    { ...deps, env },
    session,
    { proof, folder },
  );
}

async function writePackage(
  options: Options,
  deps: Deps,
  session: EngineSession | undefined,
  trial?: { proof: ComputerProof; folder: ReturnType<typeof trialFolder> },
): Promise<string[]> {
  const proof = trial?.proof;
  const { version, targets, out, unsigned } = options;
  // An unsigned cross-build on a non-Mac keeps the CLI-only layout. A failed Mac build stops.
  const linkTargets = targets.filter(
    (target) => !isLinuxTarget(target) && (!unsigned || deps.platform === "darwin"),
  );
  const problem = linkTargets.length && !unsigned && connectionVariableProblem(deps.connections);
  if (problem) stop(problem);
  const stopping = session?.stopping ?? new Stopping(deps.exit);
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length))
    stop(`${out} already holds files. Remove it, or pass another --out.`);

  // Signed, every secret is read before anything is built or written.
  let secrets: Secrets | null = null;
  let feedKey: KeyObject | null = null;
  if (!unsigned) {
    if (deps.platform !== "darwin")
      stop("A signed engine release is made on macOS. Pass --unsigned to package it here.");
    if (!proof && ENGINE_TARGETS.some((target) => !targets.includes(target)))
      stop("A signed feed lists all four targets: leave out --targets, or pass --unsigned.");
    if (proof) trialCommit(deps.runner, deps.root, proof.commit);
    else if (deps.runner("git", ["status", "--porcelain"], { cwd: deps.root }).stdout.trim())
      stop("Commit or remove local changes first: a signed release is made from a clean checkout.");
    if (!session) {
      const read = readSecrets(deps.runner);
      if (!read.ok)
        stop(`The vault has no value for ${read.missing.join(", ")}. Nothing was written.`);
      secrets = read.secrets;
    }
    feedKey = readFeedKey(deps.runner);
    if (!feedKey) stop(`The vault has no value for ${FEED_KEY_NAME}. Nothing was written.`);
  }
  if (targets.some(isLinuxTarget)) requirePatchelf(deps.runner);

  const commitRead = deps.runner("git", ["rev-parse", "HEAD"], { cwd: deps.root });
  const commit = commitRead.stdout.trim();
  if (commitRead.status !== 0 || !/^[0-9a-f]{40}$/.test(commit))
    stop("Could not read the commit from git.");
  const mtime = sourceEpoch(deps);
  const notices = join(deps.root, NOTICES);
  if (!existsSync(notices)) stop(`${NOTICES} is missing; run pnpm credits:build.`);
  const gpl = join(deps.root, GPL3);
  if (targets.some(isLinuxTarget) && !existsSync(gpl)) stop(`${GPL3} is missing.`);
  const team = unsigned ? null : pinnedTeam(deps.root);
  if (proof && (team !== proof.team || commit !== proof.commit || session?.signing.teamId !== team))
    stop("The private Mac build changed before packaging.");

  const parent = dirname(out);
  if (trial) trial.folder.reserve();
  else {
    mkdirSync(parent, { recursive: true });
    clearWorkLeftovers(parent);
  }
  const work = mkdtempSync(join(parent, ".engine-package-"));
  // From here a signal, or an exit, removes the work folder and what signing holds.
  const removeWork = () => rmSync(work, { recursive: true, force: true });
  const forgetWork = stopping.onStop(removeWork);
  const uninstall = stopping.install();
  try {
    writeFileSync(join(work, "pid"), String(process.pid), { mode: 0o600, flag: "wx" });
    const engine = await buildEngine(deps, work, version, team, proof);
    await stopping.checkpoint();
    // One target at a time, through the work folder, so no more than one Node.js is in memory.
    const nodeFile = (target: EngineTarget, name: string) => join(work, "node", target, name);
    for (const target of targets) {
      const tarball = await nodeDownload(target, deps.cache, deps.fetch, deps.pins);
      await stopping.checkpoint();
      const { node, license } = nodeFiles(tarball, target);
      const macos = target.startsWith("darwin-") ? holdMacFloor(target, node) : null;
      mkdirSync(join(work, "node", target), { recursive: true });
      writeFileSync(nodeFile(target, "node"), node, { mode: 0o755 });
      writeFileSync(nodeFile(target, "LICENSE"), license);
      console.log(`${target}: Node.js ${ENGINE_NODE_VERSION} checked against its pin.`);
      if (macos)
        console.log(`${target}: Node.js runs on macOS ${macos}, within the desktop's floor.`);
      if (!isLinuxTarget(target)) continue;
      const pins = deps.libatomic[target];
      const libraryDeb = await debDownload(pins.library, deps.cache, deps.fetch);
      const licenseDeb = await debDownload(pins.license, deps.cache, deps.fetch);
      await stopping.checkpoint();
      const { library, copyright } = libatomicFiles(target, libraryDeb, licenseDeb, pins);
      writeFileSync(nodeFile(target, "libatomic.so.1"), library);
      writeFileSync(nodeFile(target, "libatomic-copyright"), copyright);
      setNodeRunpath(deps.runner, target, nodeFile(target, "node"));
      console.log(`${target}: libatomic checked against its pins; Node.js's RUNPATH is $ORIGIN.`);
    }

    const mac = new Map<EngineTarget, { node: MacProgram; link: MacProgram }>();
    const engineDigest = sha256(engine);
    for (const target of linkTargets) {
      const file = nodeFile(target, LINK_FILE);
      if (proof) deps.buildLink(file, target, team, engineDigest, proof);
      else deps.buildLink(file, target, team, engineDigest);
      const link = macProgram(target, LINK_FILE, file);
      linkBytes(link, engineDigest);
      mac.set(target, { node: macProgram(target, "node", nodeFile(target, "node")), link });
      await stopping.checkpoint();
    }
    // Both signing paths take the same inventory. Reuse the checked files in the archive.
    const programs = [...mac.values()].flatMap(({ node, link }) => [node, link]);
    // Sign and submit one universal module. Both Mac archives take the same checked bytes.
    let connections: MacProgram | undefined;
    const firstMac = linkTargets[0];
    if (team && firstMac) {
      const file = join(work, "connections.node");
      await deps.buildConnections(file, deps.connections);
      connections = macProgram(firstMac, "connections.node", file);
      programs.push(connections);
      await stopping.checkpoint();
    }
    if (proof) trialCommit(deps.runner, deps.root, proof.commit);
    if (team && session) {
      await codesignPrograms(deps.runner, session.signing, programs, team, stopping);
      await notarizePrograms(
        deps.runner,
        session.signing,
        session.folder,
        programs,
        team,
        stopping,
        session.submit,
      );
    } else if (team) {
      await signMacPrograms(deps.runner, secrets!, deps.state, programs, team, stopping);
    }

    const staged = join(work, "out");
    mkdirSync(staged);
    const tarballs: Written[] = [];
    for (const target of targets) {
      const pair = mac.get(target);
      if (linkTargets.includes(target) && !pair) stop(`Missing ${LINK_FILE} for ${target}.`);
      const layout: Layout = {
        launcher: LAUNCHER,
        node: pair ? checkedBytes(pair.node) : readFileSync(nodeFile(target, "node")),
        ...(pair && { link: linkBytes(pair.link, engineDigest) }),
        engine,
        ...(connections && !isLinuxTarget(target) && { connections: checkedBytes(connections) }),
        manifest: {
          version,
          commit,
          node: ENGINE_NODE_VERSION,
          target,
          ...(isLinuxTarget(target) ? { patchelf: ENGINE_PATCHELF_VERSION } : {}),
        },
        nodeLicense: readFileSync(nodeFile(target, "LICENSE")),
        notices: readFileSync(notices),
        ...(isLinuxTarget(target)
          ? {
              libatomic: {
                library: readFileSync(nodeFile(target, "libatomic.so.1")),
                copyright: readFileSync(nodeFile(target, "libatomic-copyright")),
                gpl: readFileSync(gpl),
              },
            }
          : {}),
      };
      const bytes = packTarball(packageName(version, target), layoutFiles(layout), mtime);
      writeFileSync(join(staged, tarballName(version, target)), bytes);
      tarballs.push({ target, size: bytes.length, sha256: sha256(bytes) });
    }
    const written = tarballs.map(({ target }) => tarballName(version, target));
    writeFileSync(join(staged, SUMS_FILE), sumsText(version, tarballs));
    const feed = Buffer.from(feedText(makeFeed(version, deps.now(), tarballs, proof)));
    if (proof && feed.length > MAX_FEED_BYTES) stop("The private engine feed is too large.");
    writeFileSync(join(staged, FEED_FILE), feed);
    written.push(SUMS_FILE, FEED_FILE);
    if (feedKey) {
      const signature = signFeed(feed, feedKey, deps.feedPublicKeys);
      if (proof && signature.length > MAX_SIGNATURE_BYTES)
        stop("The private feed signature is too large.");
      writeFileSync(join(staged, SIGNATURE_FILE), signature);
      written.push(SIGNATURE_FILE);
    }
    // The last chance for a queued signal before the output appears.
    await stopping.checkpoint();
    if (trial) {
      trialCommit(deps.runner, deps.root, trial.proof.commit);
      trial.folder.check();
      // Mac rename replaces the reserved empty directory in a single step.
      renameSync(staged, out);
    } else moveIntoPlace(staged, out);
    return written.sort();
  } finally {
    uninstall();
    forgetWork();
    removeWork();
  }
}

export async function main(argv: string[], deps: Deps = DEPS()): Promise<number> {
  try {
    const options = parseOptions(argv, deps.root);
    const written = await packageEngine(options, deps);
    console.log(`\nWrote ${options.out}${options.unsigned ? " (unsigned)" : ""}:`);
    for (const name of written) {
      const size = statSync(join(options.out, name)).size;
      console.log(`  ${name}  ${size} bytes`);
    }
    console.log("Nothing was published.");
    return 0;
  } catch (error) {
    console.error(error instanceof Stop ? error.message : error);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
