// `pnpm engine:package --version <v>`: the engine as one tarball a system, for macOS and Linux.
//
//   --targets darwin-arm64,darwin-x64,linux-x64,linux-arm64   which ones (all four by default)
//   --out <dir>                                                where (.release/engine/<v>/)
//   --unsigned                                                 no signatures, on any system
//
// It builds the engine once (`pnpm engine:build`), takes `bin/node` and `LICENSE` from the
// official Node.js tarball of each system, checked against engine-pins.ts, and lays out
// `clawtrate-engine-<v>-<target>/`: a launcher in `bin/`, Node.js and the engine in `lib/`, a
// manifest and the licences. Signed, it signs and notarizes the macOS Node.js (engine-sign.ts)
// and signs engine-feed.json with the vault's Ed25519 key. Each folder becomes a tarball with the
// same bytes on every run from the same commit, beside engine-feed.json and engine-SHA256SUMS.
// The files go on the same GitHub release as that version's Mac beta, tag `v<version>`, whose
// `feed.json` is the desktop's: hence the `engine-` names. Nothing here makes a tag or publishes.
//
// Everything is made in a work folder beside the output and moved into place at the end, so a
// run that stops, a signal included, leaves no partial tarball or feed.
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
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { KeyObject } from "node:crypto";
import { REPOSITORY, TEAM_ID } from "./beta-files.ts";
import {
  ENGINE_NODE_SHA256,
  ENGINE_NODE_VERSION,
  ENGINE_TARGETS,
  nodeTarball,
  nodeUrl,
  type EngineTarget,
} from "./engine-pins.ts";
import {
  codesignNodes,
  FEED_KEY_NAME,
  FEED_PUBLIC_KEYS,
  notarizeNodes,
  readFeedKey,
  signFeed,
  signMacNodes,
} from "./engine-sign.ts";
import { Stopping } from "./engine-stop.ts";
import { gzipFixed, readTarGz, writeTar, type TarEntry } from "./engine-tar.ts";
import {
  privateFolder,
  readSecrets,
  releaseStateFolder,
  run,
  Stop,
  type Run,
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
 * This user's cache for the Node.js downloads: ~/Library/Caches on macOS, the XDG cache folder
 * elsewhere. Never a folder derived from --out.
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
}

export const manifestText = (manifest: Manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

/** The files of one target's folder, by path inside it, with their modes. */
export interface Layout {
  launcher: string;
  node: Uint8Array;
  engine: Uint8Array;
  manifest: Manifest;
  nodeLicense: Uint8Array;
  notices: Uint8Array;
}

const EXECUTABLES = new Set(["bin/clawtrate-engine", "lib/node"]);

export function layoutFiles(layout: Layout): Array<{ path: string; data: Uint8Array }> {
  return [
    { path: "bin/clawtrate-engine", data: Buffer.from(layout.launcher) },
    { path: "lib/node", data: layout.node },
    { path: "lib/engine.mjs", data: layout.engine },
    { path: "manifest.json", data: Buffer.from(manifestText(layout.manifest)) },
    { path: "LICENSES/node-LICENSE", data: layout.nodeLicense },
    { path: "LICENSES/THIRD-PARTY-NOTICES.txt", data: layout.notices },
  ];
}

/**
 * The tarball of `files` under `top/`: sorted, at `mtime`, owned by 0:0 with no names, the
 * launcher and Node.js 0755, folders 0755, every other file 0644, gzipped with no time in its header.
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
): EngineFeed {
  const files: Partial<Record<EngineTarget, FeedFile>> = {};
  for (const { target, size, sha256 } of [...tarballs].sort((a, b) =>
    a.target.localeCompare(b.target),
  ))
    files[target] = { url: downloadUrl(version, target), size, sha256 };
  return { format: 1, version, releaseDate: releaseDate.toISOString(), files };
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
 * The official Node.js tarball for `target`, from `cache` or the network, refused unless its
 * SHA-256 is the pinned one. A cached copy that differs is dropped and downloaded again; only a
 * matching download is kept in the cache.
 */
export async function nodeDownload(
  target: EngineTarget,
  cache: string,
  get: Fetch,
  pins: Readonly<Record<EngineTarget, string>> = ENGINE_NODE_SHA256,
): Promise<Uint8Array> {
  const name = nodeTarball(target);
  const cached = join(cache, name);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === pins[target]) return bytes;
    rmSync(cached, { force: true });
  }
  let bytes: Uint8Array;
  try {
    bytes = await get(nodeUrl(target));
  } catch (error) {
    stop(`Could not download ${nodeUrl(target)} (${(error as Error).message}).`);
  }
  if (sha256(bytes) !== pins[target])
    stop(`${name} from nodejs.org does not have the SHA-256 that engine-pins.ts pins.`);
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
  runner: Run;
  fetch: Fetch;
  platform: NodeJS.Platform;
  now: () => Date;
  env: NodeJS.ProcessEnv;
  root: string;
  /** This user's release state folder, for the lock and the signing folder. */
  state: string;
  feedPublicKeys: readonly string[];
  /** Each Node.js tarball's SHA-256. */
  pins: Readonly<Record<EngineTarget, string>>;
  /** This user's download cache (`cacheFolder`). */
  cache: string;
  /** How a signal ends the run: with exit code 130. */
  exit: (code: number) => void;
}

/** The real tools and places: what `pnpm engine:package` runs with. */
export const DEPS = (): Deps => ({
  runner: run,
  fetch: realFetch,
  platform: process.platform,
  now: () => new Date(),
  env: process.env,
  root: ROOT,
  state: releaseStateFolder(),
  feedPublicKeys: FEED_PUBLIC_KEYS,
  pins: ENGINE_NODE_SHA256,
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
function buildEngine(deps: Deps, version: string, team: string | null): Buffer {
  const env: NodeJS.ProcessEnv = { ...deps.env, CLAWTRATE_ENGINE_VERSION: version };
  delete env.CLAWTRATE_ENGINE_TEAM_ID;
  if (team) env.CLAWTRATE_ENGINE_TEAM_ID = team;
  // Its own output reaches the terminal, so a failure says why above this one's sentence.
  const built = deps.runner("pnpm", ["engine:build"], { cwd: deps.root, env, inherit: true });
  const file = join(deps.root, ENGINE_BUILT);
  if (built.status !== 0 || !existsSync(file)) stop("pnpm engine:build failed.");
  const said = deps.runner(process.execPath, [file, "--version", "--json"], { cwd: deps.root });
  let reported: { version?: unknown; team?: unknown } = {};
  try {
    reported = JSON.parse(said.stdout) as typeof reported;
  } catch {
    // Checked below.
  }
  if (said.status !== 0 || reported.version !== version)
    stop(`The built engine does not say it is ${version}.`);
  if (reported.team !== team) stop(`The built engine does not say its team is ${team ?? "null"}.`);
  return readFileSync(file);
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
}

/** The whole run. Returns the files it wrote to `options.out`, by name. */
export async function packageEngine(
  options: Options,
  deps: Deps = DEPS(),
  session?: EngineSession,
): Promise<string[]> {
  const { version, targets, out, unsigned } = options;
  const macTargets = targets.filter((target) => target.startsWith("darwin-"));
  const stopping = new Stopping(deps.exit);
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length))
    stop(`${out} already holds files. Remove it, or pass another --out.`);

  // Signed, every secret is read before anything is built or written.
  let secrets: Secrets | null = null;
  let feedKey: KeyObject | null = null;
  if (!unsigned) {
    if (deps.platform !== "darwin")
      stop("A signed engine release is made on macOS. Pass --unsigned to package it here.");
    if (ENGINE_TARGETS.some((target) => !targets.includes(target)))
      stop("A signed feed lists all four targets: leave out --targets, or pass --unsigned.");
    if (deps.runner("git", ["status", "--porcelain"], { cwd: deps.root }).stdout.trim())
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

  const commitRead = deps.runner("git", ["rev-parse", "HEAD"], { cwd: deps.root });
  const commit = commitRead.stdout.trim();
  if (commitRead.status !== 0 || !/^[0-9a-f]{40}$/.test(commit))
    stop("Could not read the commit from git.");
  const mtime = sourceEpoch(deps);
  const notices = join(deps.root, NOTICES);
  if (!existsSync(notices)) stop(`${NOTICES} is missing; run pnpm credits:build.`);
  const team = unsigned ? null : pinnedTeam(deps.root);

  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  clearWorkLeftovers(parent);
  const work = mkdtempSync(join(parent, ".engine-package-"));
  // From here a signal, or an exit, removes the work folder and what signing holds.
  const removeWork = () => rmSync(work, { recursive: true, force: true });
  const forgetWork = stopping.onStop(removeWork);
  const uninstall = stopping.install();
  try {
    writeFileSync(join(work, "pid"), String(process.pid), { mode: 0o600, flag: "wx" });
    const engine = buildEngine(deps, version, team);
    await stopping.checkpoint();
    // One target at a time, through the work folder, so no more than one Node.js is in memory.
    const nodeFile = (target: EngineTarget, name: string) => join(work, "node", target, name);
    for (const target of targets) {
      const tarball = await nodeDownload(target, deps.cache, deps.fetch, deps.pins);
      await stopping.checkpoint();
      const { node, license } = nodeFiles(tarball, target);
      mkdirSync(join(work, "node", target), { recursive: true });
      writeFileSync(nodeFile(target, "node"), node, { mode: 0o755 });
      writeFileSync(nodeFile(target, "LICENSE"), license);
      console.log(`${target}: Node.js ${ENGINE_NODE_VERSION} checked against its pin.`);
    }

    // Signed in place: with the session's keychain when given one, else under a lock of its own.
    const macNodes = macTargets.map((target) => ({ target, file: nodeFile(target, "node") }));
    if (team && session) {
      await codesignNodes(deps.runner, session.signing, macNodes, team, stopping);
      await notarizeNodes(deps.runner, session.signing, session.folder, macNodes, team, stopping);
    } else if (team) {
      await signMacNodes(deps.runner, secrets!, deps.state, macNodes, team, stopping);
    }

    const staged = join(work, "out");
    mkdirSync(staged);
    const tarballs: Written[] = [];
    for (const target of targets) {
      const layout: Layout = {
        launcher: LAUNCHER,
        node: readFileSync(nodeFile(target, "node")),
        engine,
        manifest: { version, commit, node: ENGINE_NODE_VERSION, target },
        nodeLicense: readFileSync(nodeFile(target, "LICENSE")),
        notices: readFileSync(notices),
      };
      const bytes = packTarball(packageName(version, target), layoutFiles(layout), mtime);
      writeFileSync(join(staged, tarballName(version, target)), bytes);
      tarballs.push({ target, size: bytes.length, sha256: sha256(bytes) });
    }
    const written = tarballs.map(({ target }) => tarballName(version, target));
    writeFileSync(join(staged, SUMS_FILE), sumsText(version, tarballs));
    const feed = Buffer.from(feedText(makeFeed(version, deps.now(), tarballs)));
    writeFileSync(join(staged, FEED_FILE), feed);
    written.push(SUMS_FILE, FEED_FILE);
    if (feedKey) {
      writeFileSync(join(staged, SIGNATURE_FILE), signFeed(feed, feedKey, deps.feedPublicKeys));
      written.push(SIGNATURE_FILE);
    }
    // The last chance for a queued signal before the output appears.
    await stopping.checkpoint();
    moveIntoPlace(staged, out);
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
