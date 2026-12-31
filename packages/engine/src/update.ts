// `clawtrate-engine update [--json]`: a packaged engine brings itself to the newest release, from
// the signed feed at `UPDATE_FEED`; `update --back` goes back to the one version kept before it, and
// `update --check` only says whether the feed offers a newer one.
// Each step takes nothing from what has not passed the step before it: the feed's signature is
// checked over the bytes fetched before they are read, the package is checked against the signed
// feed before it is unpacked, and the unpacked folder is checked before anything in it runs.
// The feed's address and the keys are the build's own: `runUpdate` takes them, the fetch and the
// programs it runs from its caller, and the command (`bin.ts`) gives only the constants.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  futimesSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createGunzip } from "node:zlib";
import { NoEngineError, type ControlAnswer } from "./control.ts";
import {
  freeBytes,
  isFull,
  latestAside,
  latestCopy,
  RECORD,
  recordSchema,
  removeCopies,
  roomFor,
  unlessGone,
  type FreeBytes,
} from "./record-copy.ts";
import {
  backFromNewer,
  cleanUp,
  isNeeded,
  readBack,
  readSwitch,
  RETURN_LOCK,
  retireBack,
  retireSwitch,
  switchedAt,
  takeHomeLock,
  type HomeLock,
  unfinishedIn,
  writeBack,
  writeSwitch,
  type PendingSwitch,
} from "./record-switch.ts";
import { updateNote, type UpdateNote } from "./last-update.ts";
import {
  CURRENT_LINK,
  identityNow,
  PREVIOUS_LINK,
  sameFolder,
  versionInUse,
  versionKept,
} from "./program-folder.ts";
import { Refusal, type RefusalReason } from "./refusal.ts";
import {
  packagedService,
  PROGRAM_NAME,
  rootRefused,
  stableProgram,
  type PackagedService,
  type ServiceOptions,
  type ServiceProcess,
  type ServiceRun,
} from "./service.ts";
import {
  compareVersions,
  DEFAULT_FEED,
  ENGINE_FEED,
  TEAM_ID_PATTERN,
  VERSION_PATTERN,
} from "./version.ts";
import { UPDATE_BEGUN } from "./update-calls.ts";
import { lookAtLock, processStartedAt, UPDATE_LOCK } from "./update-lock.ts";
import { UPDATE_BOT_WAIT_MINUTES } from "./update-words.ts";

export { LOCK_STALE_MS, processStartedAt, UPDATE_LOCK, updateRunning } from "./update-lock.ts";

/**
 * The feed `update` reads, as the build set it (`ENGINE_FEED`): from the one file beside it that also
 * holds its signature (`signedFeedAddress`), else with its signature at the same address with `.sig`.
 */
export const UPDATE_FEED = ENGINE_FEED;

/** `feed.json` is refused past this size. */
export const MAX_FEED_BYTES = 16 * 1024;
/** `feed.json.sig` is refused past this size: 88 characters of base64 and a line break. */
export const MAX_SIGNATURE_BYTES = 256;
/** A feed's `size` must be at most this. */
export const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
/** The archive inside a package is refused past this size, unpacked. */
export const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
/** An archive with more entries than this is refused. */
export const MAX_ARCHIVE_ENTRIES = 10_000;
/** An archive's long name or extended header is refused past this size. */
const MAX_HEADER_DATA = 64 * 1024;
/** Redirects followed for one fetch, each to https only. */
export const MAX_REDIRECTS = 5;

/** How long each step may take, in milliseconds. */
export const UPDATE_WAITS = {
  /** Each file read for the feed and its signature, redirects included. */
  feed: 30_000,
  /** The package. */
  download: 10 * 60_000,
  /** `tar` unpacking it. */
  unpack: 2 * 60_000,
  /** `codesign` checking its Node program. */
  codesign: 30_000,
  /** The new version answering `--version --json`. */
  version: 15_000,
  /**
   * Before the service's restart, its engine's running and queued turns ending: the restart then
   * stops the ones still at work, and the engine that starts records what it did to each
   * (`Turn.recovery`).
   */
  turns: UPDATE_BOT_WAIT_MINUTES * 60_000,
  /** The service's engine answering on the new version after its restart, its start finished. */
  up: 60_000,
  /**
   * The same for an engine whose start may copy or change its record first, while the one process
   * of that start goes on and has yet to answer (`committed`): it can't answer before that is done,
   * and a long history takes long. Past it, that process is taken to stand still.
   */
  start: 20 * 60_000,
  /**
   * Then how long it must go on answering from that same start before it is called running: an
   * engine that answers and then ends, or that the system starts again, within it has not come up.
   */
  settle: 15_000,
};
/** How often the service's engine is asked for its version while it comes up. */
const UP_POLL_MS = 500;
/** How often, past `UPDATE_WAITS.up`, it is also looked whether its process goes on. */
const START_POLL_MS = 2_000;
/** How many of those looks in a row may find no word of it before the wait gives up. */
const START_MISSED = 3;
/** How often a long wait marks this run's locks as new: well within the age that makes one stale. */
const RENEW_MS = 60_000;
/** Said in the service's log where the service manager doesn't tell which process it runs. */
const PROCESS_UNREAD_LINE =
  "The update could not read the engine's process from the service manager, so each start has 60 seconds to come up.";
/** How often it is asked whether turns still run, before its restart. */
const TURNS_POLL_MS = 2_000;
/** How many of those asks in a row may go unanswered before the wait gives up. */
const TURNS_MISSED = 3;

/** The system's own programs, `tar` and `codesign`, are looked for here alone. */
const SYSTEM_ENV: Readonly<Record<string, string>> = { PATH: "/usr/bin:/bin" };

/** Fetches one address, never following a redirect itself; the real one is Node's `fetch`. */
export type UpdateFetch = (
  url: string,
  init: { redirect: "manual"; signal: AbortSignal },
) => Promise<Response>;

/** Runs a program, never through a shell, with this environment alone; the real one is `runBounded`. */
export type UpdateRun = (
  command: readonly string[],
  options: { deadline: number; env: Readonly<Record<string, string>>; cwd?: string },
) => Promise<ServiceRun>;

export interface UpdateOptions {
  /** The arguments after `update`. */
  argv: readonly string[];
  platform: NodeJS.Platform;
  arch: string;
  euid: number;
  /** This program as its lines tell the person to type it (`typedProgram`); else its name alone. */
  program?: string;
  /** The running engine: its Node program, its entry file and its version. */
  node: string;
  entry: string;
  version: string;
  /**
   * The record schema the running engine reads and writes (`SCHEMA_VERSION`): a package that says a
   * higher one migrates the record when it starts.
   */
  schema: number;
  /** The room on the volume of a folder; the real one asks the system. */
  free?: FreeBytes;
  /** The team a package's Node program must be signed by on macOS; none skips that check. */
  team: string | undefined;
  /** The feed's address and the keys its signature is checked against: the build's own. */
  feed: string;
  keys: readonly string[];
  fetch: UpdateFetch;
  run: UpdateRun;
  /** Where the service's unit is, and how its programs are run (`service.ts`). */
  service: Pick<ServiceOptions, "unitFolder" | "uid" | "starter" | "stopWaitMs">;
  /**
   * Asks the engine on `home` for its status; rejects when none answers. `waiting`, while it waits
   * for the engine's turns before its restart.
   */
  ask: (home: string, waiting?: true) => Promise<ControlAnswer>;
  stdout: Writable;
  /** Shorter waits, for tests. */
  waits?: Partial<typeof UPDATE_WAITS>;
  /** The time, and a wait, while an engine comes up; the system's own when none is given. */
  clock?: UpdateClock;
  /**
   * Told true as a switch begins and false once it has ended either way: the command ignores a
   * closed terminal (SIGHUP) and Ctrl-C (SIGINT) in between, so it ends running on one version.
   */
  critical?: (on: boolean) => void;
}

export interface UpdateClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const SYSTEM_CLOCK: UpdateClock = { now: () => Date.now(), sleep: (ms) => sleep(ms) };

type UpdateRefusal = Extract<
  RefusalReason,
  | "not-packaged"
  | "no-feed"
  | "bad-signature"
  | "bad-feed"
  | "no-file"
  | "not-newer"
  | "bad-download"
  | "bad-package"
  | "busy"
  | "no-previous"
  | "no-room"
  | "no-copy"
  | "record-newer"
  | "usage"
  | "disk-full"
  | "unexpected"
  | "failed"
>;

/** One fixed sentence a refusal: none carries anything the feed or a package said. */
const LINES: Readonly<Record<UpdateRefusal, string>> = {
  "not-packaged":
    "This engine was not run from a release package, so it can't update itself; update it the way it was installed.",
  "no-feed": "The update feed could not be fetched; nothing is changed.",
  "bad-signature": "The update feed is not signed by a key this engine holds; nothing is changed.",
  "bad-feed": "The update feed can't be read as a release; nothing is changed.",
  "no-file": "The release has no package for this system; nothing is changed.",
  "not-newer": "The update feed offers an older version than this one; nothing is changed.",
  "bad-download": "The package did not download whole and as signed; nothing is changed.",
  "bad-package": "The package did not pass its checks; nothing is changed.",
  busy: "The folder of the version offered is the one in use; nothing is changed.",
  "no-previous": "No version from before is kept to go back to.",
  "no-room":
    "The new version changes the engine's record, and there is not room to keep a copy of it first; nothing is changed.",
  "no-copy":
    "The new version changes the engine's record, and a copy of it could not be made first; nothing is changed.",
  "record-newer":
    "The version kept from before can't open the engine's record as the update left it; nothing is changed.",
  usage: "Use: clawtrate-engine update [--now | --back | --check] [--json]",
  "disk-full":
    "There is not enough free space on this computer for the update. Make some room, then run this again.",
  unexpected: "Something went wrong, and the update was not finished. Run this again in a minute.",
  failed:
    "The update could not be finished: a file or folder of the engine's could not be changed.",
};

const refuse = (reason: UpdateRefusal, line = LINES[reason]): Refusal => new Refusal(line, reason);

/** What an error of the computer's own says: a full disk, a file or folder, or something else. */
const refusalFor = (error: unknown): Refusal => {
  if (error instanceof Refusal) return error;
  if (isFull(error)) return refuse("disk-full");
  const { syscall } = (error ?? {}) as { syscall?: unknown };
  const ofAFile = typeof syscall === "string" && !syscall.startsWith("spawn");
  return refuse(ofAFile ? "failed" : "unexpected");
};

const lockBusy = (): Refusal =>
  refuse("busy", "Another update of this engine is running; nothing is changed.");

/** Moves aside the lock at `lock` when its run is gone. Gives whether a new lock may be tried. */
function takeOver(root: string, lock: string): boolean {
  const looked = lookAtLock(lock);
  // Gone already, or not a file of ours: a new lock is tried, and refused if it is still there.
  if (looked === undefined) return true;
  const { found, gone } = looked;
  if (!gone) return false;
  const aside = join(root, `.update-lock-${randomBytes(6).toString("hex")}`);
  try {
    renameSync(lock, aside);
  } catch {
    return true;
  }
  // Another run took it over first and made its own: put back.
  if (lstatSync(aside).ino !== found.ino) {
    try {
      linkSync(aside, lock);
    } catch {
      // A third run holds it now.
    }
    rmSync(aside, { force: true });
    return false;
  }
  rmSync(aside, { force: true });
  return true;
}

/**
 * Takes the root's lock for this run, or refuses `busy` while another run holds it. Gives what lets
 * it go. The lock is written whole beside it, then linked into place, so it is never seen empty.
 */
function takeLock(root: string): () => void {
  const lock = join(root, UPDATE_LOCK);
  const fresh = join(root, `.update-lock-${randomBytes(6).toString("hex")}`);
  const startedAt = processStartedAt(process.pid);
  writeFileSync(fresh, `${process.pid}${startedAt === undefined ? "" : ` ${startedAt}`}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(fresh, lock);
        const { ino } = lstatSync(lock);
        return () => {
          if (lstatSync(lock).ino === ino) rmSync(lock, { force: true });
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw lockBusy();
      }
      if (!takeOver(root, lock)) throw lockBusy();
    }
    throw lockBusy();
  } finally {
    rmSync(fresh, { force: true });
  }
}

/**
 * Takes the update lock of `root` for this process, as an update run does, taking over one left by
 * a process that ended; undefined while a live run holds it. Gives the way to let it go.
 */
export function tryUpdateLock(root: string): (() => void) | undefined {
  try {
    return takeLock(root);
  } catch (error) {
    if (error instanceof Refusal) return undefined;
    throw error;
  }
}

/**
 * The folder an install that adds this computer makes in `<root>` while it runs (`INSTALL_SCRIPT`
 * in `@clawtrate/machines`), which only one run can make. A switch makes it too, so an install and
 * an update never both move `current`: installs from older apps know this lock alone.
 */
const INSTALL_LOCK = ".install-lock";
/** One older than this is a gone run's, taken over as an install takes it over: past an install's time limit. */
const INSTALL_LOCK_STALE_MS = 30 * 60_000;
/**
 * The mode an update gives the install lock, which an install's never has: it makes its own under
 * `umask 077`, 0700. So a run that holds `UPDATE_LOCK`, which no other update then holds, knows one
 * in this mode is a killed update's.
 */
const UPDATE_MADE = 0o500;

const installBusy = (): Refusal =>
  refuse("busy", "An install of this engine is running; nothing is changed.");

/** Removes an install lock a killed update left (`UPDATE_MADE`). Run while holding `UPDATE_LOCK`. */
function dropKilledInstallLock(root: string): void {
  const lock = join(root, INSTALL_LOCK);
  try {
    if ((lstatSync(lock).mode & 0o7777) === UPDATE_MADE) rmdirSync(lock);
  } catch {
    // None there, or gone meanwhile.
  }
}

/**
 * Takes the install lock of `root`, or refuses `busy` while an install holds it. Gives what lets it
 * go. It stays an empty folder, so an install can take it over as stale with `rmdir`.
 */
function takeInstallLock(root: string): () => void {
  const lock = join(root, INSTALL_LOCK);
  const take = (): number => {
    mkdirSync(lock, { mode: UPDATE_MADE });
    // The mode given is masked by the umask.
    chmodSync(lock, UPDATE_MADE);
    return lstatSync(lock).ino;
  };
  let ino: number;
  try {
    ino = take();
  } catch {
    try {
      if (Date.now() - lstatSync(lock).mtimeMs <= INSTALL_LOCK_STALE_MS) throw installBusy();
      rmdirSync(lock);
      ino = take();
    } catch {
      throw installBusy();
    }
  }
  return () => {
    try {
      const found = lstatSync(lock);
      if (found.ino === ino && (found.mode & 0o7777) === UPDATE_MADE) rmdirSync(lock);
    } catch {
      // Gone, or taken over as stale by an install.
    }
  };
}

/** Marks the install lock this run holds as made now, so no install takes it over as stale. */
function renewInstallLock(root: string): void {
  const lock = join(root, INSTALL_LOCK);
  try {
    const at = new Date();
    if ((lstatSync(lock).mode & 0o7777) === UPDATE_MADE) utimesSync(lock, at, at);
  } catch {
    // Not there: nothing to keep.
  }
}

/** Whether an update run of `root` goes on: a live process holds its lock. */
export function updateRuns(root: string): boolean {
  try {
    const letGo = tryUpdateLock(root);
    letGo?.();
    return letGo === undefined;
  } catch {
    // A folder that takes no lock lets no update run either.
    return false;
  }
}

/**
 * The packaged layout the engine runs from: `<root>/<version>/lib/{node,engine.mjs}`, with
 * `<root>/current` the version's own folder, or `inUse`, another version's beside it, as an update
 * or an install leaves it until the engine restarts. Anything else is refused `not-packaged`.
 */
export function packagedRoot(
  node: string,
  entry: string,
  version: string,
): { root: string; inUse?: string } {
  const folder = dirname(dirname(entry));
  const root = dirname(folder);
  if (!VERSION_PATTERN.test(version) || !sameFolder(folder, join(root, version))) {
    throw refuse("not-packaged");
  }
  if (stableProgram(node, entry).current) return { root };
  const inUse = versionInUse(root);
  // Its own files are a package's too: `current` is all that names another.
  const packaged = [version, inUse ?? version].every((each) =>
    ["node", "engine.mjs"].every((file) => existsSync(join(root, each, "lib", file))),
  );
  if (inUse === undefined || inUse === version || !packaged) throw refuse("not-packaged");
  return { root, inUse };
}

/**
 * Points the link `name` in `root` at `target` with no moment without it: a new link beside it,
 * renamed over it.
 */
export function swapLink(root: string, name: string, target: string): void {
  const fresh = join(root, `.${name}-${randomBytes(6).toString("hex")}`);
  symlinkSync(target, fresh);
  try {
    renameSync(fresh, join(root, name));
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The server says there is no such file: 404 and nothing else. */
class NotThere extends Error {}

/**
 * Fetches `url` over https, following at most `MAX_REDIRECTS` redirects, each to https, and hands
 * each piece of the body to `take`. Past `limit` bytes it stops before taking the piece that went
 * over; past `deadline` milliseconds, all of it included, it stops. Gives the bytes taken.
 */
async function fetchBounded(
  fetch: UpdateFetch,
  url: string,
  limit: number,
  deadline: number,
  take: (piece: Uint8Array) => void,
): Promise<number> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), deadline);
  try {
    let at = new URL(url);
    for (let hops = 0; ; hops += 1) {
      if (at.protocol !== "https:") throw new Error("Not https.");
      const response = await fetch(at.href, { redirect: "manual", signal: stop.signal });
      if (REDIRECTS.has(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (location === null || hops === MAX_REDIRECTS) throw new Error("A redirect too many.");
        at = new URL(location, at);
        continue;
      }
      if (response.status !== 200 || response.body === null) {
        await response.body?.cancel();
        throw response.status === 404 ? new NotThere() : new Error("Not found.");
      }
      const length = response.headers.get("content-length");
      if (length !== null && Number(length) > limit) {
        await response.body.cancel();
        throw new Error("Too long.");
      }
      const reader = response.body.getReader();
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return size;
          size += value.byteLength;
          if (size > limit) throw new Error("Too long.");
          take(value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

/** The file at `url`, or undefined when the server has none there. */
async function fetchIfThere(
  fetch: UpdateFetch,
  url: string,
  limit: number,
  deadline: number,
): Promise<Buffer | undefined> {
  const pieces: Uint8Array[] = [];
  try {
    await fetchBounded(fetch, url, limit, deadline, (piece) => pieces.push(piece));
  } catch (error) {
    if (error instanceof NotThere) return undefined;
    throw refuse("no-feed");
  }
  return Buffer.concat(pieces);
}

async function fetchSmall(
  fetch: UpdateFetch,
  url: string,
  limit: number,
  deadline: number,
): Promise<Buffer> {
  const file = await fetchIfThere(fetch, url, limit, deadline);
  if (file === undefined) throw refuse("no-feed");
  return file;
}

/** Whether `signature`, the signature file's bytes, is a key's in `keys` over exactly `feed`. */
export function signedBy(
  keys: readonly string[],
  feed: Uint8Array,
  signature: Uint8Array,
): boolean {
  let text = Buffer.from(signature).toString("latin1");
  if (text.endsWith("\n")) text = text.slice(0, -1);
  // 64 bytes in base64, and nothing else.
  if (!/^[A-Za-z0-9+/]{86}==$/.test(text)) return false;
  const bytes = Buffer.from(text, "base64");
  return keys.some((pem) => {
    try {
      const key = createPublicKey(pem);
      return key.asymmetricKeyType === "ed25519" && verify(null, feed, key, bytes);
    } catch {
      return false;
    }
  });
}

/**
 * The one file that holds a feed and its signature, beside a feed at `…/feed.json`; undefined for a
 * feed at any other address. Two files can come from two releases for some minutes after one was
 * published, as the site's cache keeps each for itself; this one can't.
 */
const signedFeedAddress = (feed: string): string | undefined =>
  feed.endsWith("/feed.json") ? `${feed.slice(0, -".json".length)}.signed` : undefined;

/**
 * The exact bytes of the feed at `address`, signed by one of `keys`. The one file holds the
 * signature, one line break and the feed. Only where the server has no such file are the feed and
 * its signature read as two.
 */
export async function signedFeed(
  { fetch, feed: address, keys }: Pick<UpdateOptions, "fetch" | "feed" | "keys">,
  deadline: number,
): Promise<Buffer> {
  const beside = signedFeedAddress(address);
  const both =
    beside === undefined
      ? undefined
      : await fetchIfThere(fetch, beside, MAX_SIGNATURE_BYTES + MAX_FEED_BYTES, deadline);
  let feed: Buffer;
  let signature: Buffer;
  if (both === undefined) {
    feed = await fetchSmall(fetch, address, MAX_FEED_BYTES, deadline);
    signature = await fetchSmall(fetch, `${address}.sig`, MAX_SIGNATURE_BYTES, deadline);
  } else {
    const end = both.subarray(0, MAX_SIGNATURE_BYTES).indexOf("\n");
    if (end === -1) throw refuse("bad-signature");
    signature = both.subarray(0, end);
    feed = both.subarray(end + 1);
    if (feed.length > MAX_FEED_BYTES) throw refuse("no-feed");
  }
  if (!signedBy(keys, feed, signature)) throw refuse("bad-signature");
  return feed;
}

interface Release {
  version: string;
  url: string;
  size: number;
  sha256: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The release for `system` in a feed whose signature has been checked. */
function readFeed(bytes: Buffer, system: string): Release {
  let feed: unknown;
  try {
    feed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw refuse("bad-feed");
  }
  if (!isObject(feed) || feed.format !== 1 || !isObject(feed.files)) throw refuse("bad-feed");
  const { version, files } = feed;
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) throw refuse("bad-feed");
  if (!Object.hasOwn(files, system)) throw refuse("no-file");
  const file = files[system];
  if (!isObject(file)) throw refuse("bad-feed");
  const { url, size, sha256 } = file;
  let https = false;
  try {
    https = typeof url === "string" && new URL(url).protocol === "https:";
  } catch {
    // Not an address.
  }
  if (
    !https ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_PACKAGE_BYTES ||
    typeof sha256 !== "string" ||
    !/^[0-9a-fA-F]{64}$/.test(sha256)
  ) {
    throw refuse("bad-feed");
  }
  return { version, url: url as string, size, sha256: sha256.toLowerCase() };
}

/** Downloads the release's package to `file`: exactly its size, and its SHA-256. */
async function download(
  fetch: UpdateFetch,
  release: Release,
  file: string,
  deadline: number,
): Promise<void> {
  const hash = createHash("sha256");
  const fd = openSync(file, "wx", 0o600);
  let size: number;
  try {
    size = await fetchBounded(fetch, release.url, release.size, deadline, (piece) => {
      hash.update(piece);
      switchSeam.beforeWrite?.(file);
      for (let at = 0; at < piece.byteLength;) at += writeSync(fd, piece, at);
    });
  } catch (error) {
    throw refuse(isFull(error) ? "disk-full" : "bad-download");
  } finally {
    closeSync(fd);
  }
  if (size !== release.size || hash.digest("hex") !== release.sha256) throw refuse("bad-download");
}

/** One entry of a tar archive, as `tar` reads it. */
export interface TarEntry {
  name: string;
  /** The type flag: `0` a file, `5` a folder, `2` a link, and the others. */
  type: string;
  /** A link's target. */
  link: string;
  /** Its permission bits. */
  mode: number;
}

/** The two headers `tar` and this listing read alike: POSIX ustar's magic and version, and GNU's. */
const POSIX_MAGIC = "ustar\u000000";
const GNU_MAGIC = "ustar  \u0000";

const text = (bytes: Buffer): string => {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
};

const octal = (bytes: Buffer): number => {
  // A number in base 256 is never needed under the bounds here.
  if ((bytes[0]! & 0x80) !== 0) throw new Error("A number in base 256.");
  const digits = text(bytes).trim();
  if (!/^[0-7]*$/.test(digits)) throw new Error("Not a number.");
  return digits === "" ? 0 : Number.parseInt(digits, 8);
};

/** The records of a pax extended header: `<length> <key>=<value>\n`. */
function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    const length = Number(data.subarray(at, space).toString("latin1"));
    if (space === -1 || !Number.isSafeInteger(length) || length <= 0 || at + length > data.length) {
      throw new Error("A broken pax record.");
    }
    const record = data.subarray(space + 1, at + length).toString("utf8");
    const equals = record.indexOf("=");
    if (equals === -1 || !record.endsWith("\n")) throw new Error("A broken pax record.");
    records.set(record.slice(0, equals), record.slice(equals + 1, -1));
    at += length;
  }
  return records;
}

/**
 * The entries of the tar archive in `file`, read here before `tar` sees it: ustar names with their
 * prefix, pax `path` and `linkpath`, GNU long names. Whatever `tar` could read otherwise is
 * refused: a header of another magic; GNU's fields where POSIX keeps its prefix; a GNU long name
 * and a pax header for one entry, in either order, or two of a kind; and anything that would change
 * where an entry's data lies or what it is named in another way (a pax `size`, a GNU sparse name).
 */
export function listTar(file: string): TarEntry[] {
  const fd = openSync(file, "r");
  try {
    const total = fstatSync(fd).size;
    const read = (at: number, length: number): Buffer => {
      const bytes = Buffer.alloc(length);
      if (at + length > total || readSync(fd, bytes, 0, length, at) !== length) {
        throw new Error("The archive ends early.");
      }
      return bytes;
    };
    const entries: TarEntry[] = [];
    let pax = new Map<string, string>();
    let longName: string | undefined;
    let longLink: string | undefined;
    for (let at = 0; ;) {
      const header = read(at, 512);
      if (header.every((byte) => byte === 0)) return entries;
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
      if (sum !== octal(header.subarray(148, 156))) throw new Error("A broken header.");
      const magic = header.subarray(257, 265).toString("latin1");
      if (magic !== POSIX_MAGIC && magic !== GNU_MAGIC)
        throw new Error("A header of another kind.");
      // GNU keeps times and sparse maps there, which `tar` would read: none is taken.
      if (magic === GNU_MAGIC && header.subarray(345, 500).some((byte) => byte !== 0)) {
        throw new Error("A GNU header with fields that are not taken.");
      }
      const pending = pax.size > 0 || longName !== undefined || longLink !== undefined;
      const size = octal(header.subarray(124, 136));
      const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]!);
      const dataAt = at + 512;
      at = dataAt + Math.ceil(size / 512) * 512;
      if (at > total) throw new Error("The archive ends early.");
      const data = (): Buffer => {
        if (size > MAX_HEADER_DATA) throw new Error("A header too long.");
        return read(dataAt, size);
      };
      if (type === "x" && pending) throw new Error("Two headers name one entry.");
      if (
        (type === "L" && (pax.size > 0 || longName !== undefined)) ||
        (type === "K" && (pax.size > 0 || longLink !== undefined))
      ) {
        throw new Error("Two headers name one entry.");
      }
      if (type === "x" || type === "g") {
        const records = paxRecords(data());
        for (const key of records.keys()) {
          const named = key === "path" || key === "linkpath";
          if (key === "size" || key.startsWith("GNU.sparse") || (type === "g" && named)) {
            throw new Error("A pax record that is not taken.");
          }
        }
        if (type === "x") pax = records;
        continue;
      }
      if (type === "L") longName = text(data());
      else if (type === "K") longLink = text(data());
      if (type === "L" || type === "K") continue;
      const prefix = magic === POSIX_MAGIC ? text(header.subarray(345, 500)) : "";
      const own = text(header.subarray(0, 100));
      entries.push({
        name: pax.get("path") ?? longName ?? (prefix === "" ? own : `${prefix}/${own}`),
        type,
        link: pax.get("linkpath") ?? longLink ?? text(header.subarray(157, 257)),
        mode: octal(header.subarray(100, 108)),
      });
      pax = new Map();
      longName = longLink = undefined;
      if (entries.length > MAX_ARCHIVE_ENTRIES) throw new Error("Too many entries.");
    }
  } finally {
    closeSync(fd);
  }
}

const hasControlCharacter = (value: string): boolean =>
  [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/** An entry's name as `tar` writes it: its parts, without empty ones and `.`. */
const partsOf = (name: string): string[] =>
  name.split("/").filter((part) => part !== "" && part !== ".");

/**
 * One name for each spelling a file system may take for the same: one Unicode form and one case, as
 * macOS's file system tells neither apart.
 */
const keyOf = (parts: readonly string[]): string => parts.join("/").normalize("NFC").toLowerCase();

/** A set-user-id, set-group-id or writable-by-others bit. */
const LOOSE_MODE = 0o6002;

/**
 * Whether every entry stays inside the one folder `top`: files, folders and links only, no
 * absolute path, no `..`, no name twice, no set-user-id or set-group-id bit and nothing writable by
 * others, and links that point only down, never out or up; and the engine's two files are there as
 * files.
 */
export function entriesStayIn(entries: readonly TarEntry[], top: string): boolean {
  const seen = new Set<string>();
  const files = new Set<string>();
  for (const { name, type, link, mode } of entries) {
    if (!["0", "5", "2"].includes(type) || name.startsWith("/") || hasControlCharacter(name)) {
      return false;
    }
    if (type !== "2" && (mode & LOOSE_MODE) !== 0) return false;
    const parts = partsOf(name);
    if (parts.includes("..")) return false;
    // `./`, the archive's own folder.
    if (parts.length === 0 && type === "5") continue;
    if (parts[0] !== top || (parts.length === 1 && type !== "5")) return false;
    const key = keyOf(parts);
    if (seen.has(key)) return false;
    seen.add(key);
    if (type === "2") {
      const to = link.split("/");
      if (link === "" || link.startsWith("/") || to.includes("..") || hasControlCharacter(link)) {
        return false;
      }
    }
    if (type === "0") files.add(parts.slice(1).join("/"));
  }
  return files.has("lib/node") && files.has("lib/engine.mjs");
}

/**
 * Whether the tree `tar` wrote in `into` is the listing's and nothing else, looked at without
 * following a link: every entry there is listed, as the same kind (a folder `tar` made for a listed
 * entry inside it counts as listed), every link names the listed target, every listed entry is
 * there, and nothing has a set-user-id or set-group-id bit or is writable by others.
 */
export function unpackedMatches(into: string, entries: readonly TarEntry[]): boolean {
  const listed = new Map<string, TarEntry>();
  const folders = new Set<string>();
  for (const entry of entries) {
    const parts = partsOf(entry.name);
    if (parts.length === 0) continue;
    listed.set(keyOf(parts), entry);
    for (let at = 1; at < parts.length; at += 1) folders.add(keyOf(parts.slice(0, at)));
  }
  const seen = new Set<string>();
  const walk = (parts: readonly string[]): boolean => {
    for (const name of readdirSync(join(into, ...parts))) {
      const own = [...parts, name];
      const key = keyOf(own);
      const path = join(into, ...own);
      const found = lstatSync(path);
      const kind = found.isSymbolicLink()
        ? "2"
        : found.isDirectory()
          ? "5"
          : found.isFile()
            ? "0"
            : undefined;
      const want = listed.get(key)?.type ?? (folders.has(key) ? "5" : undefined);
      if (kind === undefined || kind !== want) return false;
      if (kind === "2" && readlinkSync(path) !== listed.get(key)!.link) return false;
      if (kind !== "2" && (found.mode & LOOSE_MODE) !== 0) return false;
      seen.add(key);
      if (kind === "5" && !walk(own)) return false;
    }
    return true;
  };
  return walk([]) && [...listed.keys()].every((key) => seen.has(key));
}

/**
 * Unpacks `archive` into `temp` and gives the package's folder there, or refuses `bad-package`, or
 * `disk-full`. `tar` says only that it failed: that is a full disk when less was free before it than
 * the archive holds, and the package's fault otherwise. The folder it unpacks into and the package's
 * folder, which becomes the version's, are closed (0700), as an install over SSH makes them.
 */
async function unpack(
  run: UpdateRun,
  archive: string,
  temp: string,
  top: string,
  deadline: number,
  free: FreeBytes,
): Promise<string> {
  const tar = join(temp, "package.tar");
  let size = 0;
  const bounded = new Transform({
    transform(piece: Buffer, _encoding, done) {
      size += piece.length;
      try {
        switchSeam.beforeWrite?.(tar);
      } catch (error) {
        return done(error as Error);
      }
      done(size > MAX_UNPACKED_BYTES ? new Error("Too large.") : null, piece);
    },
  });
  let entries: TarEntry[];
  try {
    await pipeline(
      createReadStream(archive),
      createGunzip(),
      bounded,
      createWriteStream(tar, { flags: "wx", mode: 0o600 }),
    );
    entries = listTar(tar);
  } catch (error) {
    throw refuse(isFull(error) ? "disk-full" : "bad-package");
  }
  if (!entriesStayIn(entries, top)) throw refuse("bad-package");
  const into = join(temp, "unpacked");
  mkdirSync(into, { mode: 0o700 });
  let fits = true;
  try {
    fits = free(temp) >= size;
  } catch {
    // The system does not say.
  }
  const ran = await run(["tar", "-x", "-f", tar, "-C", into], { deadline, env: SYSTEM_ENV });
  let matches = false;
  try {
    matches = ran.code === 0 && unpackedMatches(into, entries);
  } catch {
    // A folder in it that can't be read.
  }
  if (!matches) throw refuse(fits ? "bad-package" : "disk-full");
  const folder = join(into, top);
  chmodSync(folder, 0o700);
  return folder;
}

/** Where the system maker's certificate markers are, as an object identifier. */
export const APPLE_MARKS = "1.2.840.113635.100.6";

/**
 * What macOS's code signing requires of a package's Node program, before its team: software given
 * out outside the store with a Developer ID. Each part, in the system's requirement language:
 * - `anchor apple generic`: its certificates lead up to the system maker's own root;
 * - `certificate 1[field.<marks>.2.6]`: the one above its own is the maker's Developer ID
 *   authority (the marker that authority's certificate carries);
 * - `certificate leaf[field.<marks>.1.13]`: its own is a Developer ID Application certificate
 *   (the marker only that kind carries), not a development or store one.
 * Each marker is written from `APPLE_MARKS`: whole, its last four parts read as an address.
 */
const DEVELOPER_ID = [
  "anchor apple generic",
  `certificate 1[field.${APPLE_MARKS}.2.6]`,
  `certificate leaf[field.${APPLE_MARKS}.1.13]`,
].join(" and ");

/** The requirement that a program be signed with a Developer ID Application certificate of `team`. */
export const teamRequirement = (team: string): string =>
  `=${DEVELOPER_ID} and certificate leaf[subject.OU] = "${team}"`;

/** Refuses `bad-package` unless `node` is signed by `team`, as the system's `codesign` checks. */
async function checkTeam(run: UpdateRun, node: string, team: string, deadline: number) {
  if (!TEAM_ID_PATTERN.test(team)) throw refuse("bad-package");
  const command = ["codesign", "--verify", "--strict", "-R", teamRequirement(team), node];
  if ((await run(command, { deadline, env: SYSTEM_ENV })).code !== 0) throw refuse("bad-package");
}

/** What the engine in a version's `folder` answers to `--version --json`; undefined for nothing. */
async function versionAnswer(
  run: UpdateRun,
  folder: string,
  deadline: number,
): Promise<Record<string, unknown> | undefined> {
  const lib = join(folder, "lib");
  const command = [join(lib, "node"), join(lib, "engine.mjs"), "--version", "--json"];
  const ran = await run(command, { deadline, env: {}, cwd: folder });
  let said: unknown;
  try {
    said = JSON.parse(ran.stdout);
  } catch {
    // Said nothing a program reads.
  }
  return ran.code === 0 && isObject(said) ? said : undefined;
}

/** The record schema in a `--version --json` answer; undefined when it says none. */
const schemaIn = (said: Record<string, unknown>): number | undefined =>
  Number.isSafeInteger(said.schema) ? (said.schema as number) : undefined;

/**
 * Refuses `bad-package` unless the package's own engine says it is `version`. Gives the record
 * schema it says it reads, undefined when it says none.
 */
async function checkVersion(
  run: UpdateRun,
  folder: string,
  version: string,
  deadline: number,
): Promise<number | undefined> {
  const said = await versionAnswer(run, folder, deadline);
  if (said?.version !== version) throw refuse("bad-package");
  return schemaIn(said);
}

/**
 * Moves the checked folder to `<root>/<version>`. A folder of that name already there is not
 * trusted: it is removed, unless it is the one `current` names.
 */
function place(root: string, version: string, folder: string): void {
  const target = join(root, version);
  let there = false;
  try {
    lstatSync(target);
    there = true;
  } catch {
    // Nothing there.
  }
  if (there) {
    if (sameFolder(join(root, CURRENT_LINK), target)) throw refuse("busy");
    removeTree(target);
  }
  renameSync(folder, target);
}

/**
 * Removes `path` and everything in it, never following a link: a folder in it that its owner can't
 * write in, as a package may carry, is made writable to its owner first.
 */
export function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
    return;
  } catch {
    // A folder that can't be written in: opened below, then removed.
  }
  const open = (folder: string): void => {
    if (!lstatSync(folder).isDirectory()) return;
    chmodSync(folder, 0o700);
    for (const name of readdirSync(folder)) open(join(folder, name));
  };
  open(path);
  rmSync(path, { recursive: true, force: true });
}

/** What an earlier run left directly in `<root>`: its folder, and a link it made and did not rename. */
const LEFTOVER = /^\.(?:update|current|previous)-/;

/**
 * Tidies `<root>`, as far as it can: removes what earlier runs left, and every version's folder but
 * the ones `current` and `previous` name. What it can't remove is tried again at the next run.
 */
function tidy(root: string): void {
  let current: ReturnType<typeof identityNow>;
  let kept: (typeof current)[];
  let names: string[];
  try {
    // Which versions they name has to be known: a look that fails would have a kept one removed.
    current = identityNow(join(root, CURRENT_LINK));
    kept = [current, identityNow(join(root, PREVIOUS_LINK))];
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(root, name);
    try {
      if (LEFTOVER.test(name)) removeTree(path);
      if (current === undefined || !VERSION_PATTERN.test(name)) continue;
      const found = lstatSync(path);
      if (!found.isDirectory()) continue;
      if (kept.some((each) => each?.dev === found.dev && each.ino === found.ino)) continue;
      removeTree(path);
    } catch {
      // Left for the next run.
    }
  }
}

/**
 * Points where a test acts in a run: between the two link changes that send an engine back, where
 * it stops the run; just before the run takes the install lock at its start; and before each write
 * of the package to `file`, where it stands in for a full disk.
 */
export const switchSeam: {
  betweenLinks?: (() => void) | undefined;
  beforeInstallLock?: (() => void) | undefined;
  beforeWrite?: ((file: string) => void) | undefined;
} = {};

/** What the link `previous` names, or undefined when there is none. */
function previousOf(root: string): string | undefined {
  try {
    return readlinkSync(join(root, PREVIOUS_LINK));
  } catch (error) {
    // None there, or no link. Any other failure doesn't say that no version is kept.
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "EINVAL") return undefined;
    throw error;
  }
}

/**
 * Restarts the service and waits for its engine on `version` to be running: within `waits.up`, an
 * answer on `version` that says its start has finished, then answers from that same start, each
 * saying so, for `waits.settle`. An answer that does not come, or comes from another start, within
 * the settling ends the wait: the engine ended, or the system started it again. An engine from
 * before starts said whether they had finished is running from its first answer on `version`.
 */
async function cameUp(
  service: PackagedService,
  version: string,
  options: UpdateOptions,
  waits: Pick<typeof UPDATE_WAITS, "up" | "settle">,
): Promise<boolean> {
  const { ask } = options;
  const clock = options.clock ?? SYSTEM_CLOCK;
  try {
    await service.restart();
  } catch {
    return false;
  }
  const until = clock.now() + waits.up;
  let start: unknown;
  for (;;) {
    const answer = await ask(service.home).catch(() => undefined);
    if (answer?.ok === true && answer.version === version) {
      if (answer.running === undefined) return true;
      if (answer.running === true && typeof answer.start === "string") {
        start = answer.start;
        break;
      }
    }
    if (clock.now() >= until) return false;
    await clock.sleep(UP_POLL_MS);
  }
  const settled = clock.now() + waits.settle;
  while (clock.now() < settled) {
    await clock.sleep(UP_POLL_MS);
    const answer = await ask(service.home).catch(() => undefined);
    const same =
      answer?.ok === true &&
      answer.version === version &&
      answer.running === true &&
      answer.start === start;
    if (!same) return false;
  }
  return true;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A time as a person reads it, in this computer's own time: `Wednesday 23 December 2026 at 09:15`. */
export function readableDate(ms: number): string {
  const at = new Date(ms);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${WEEKDAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()} at ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** How `switchTo` switches. */
interface Switch {
  /** `update --back`, whose `to` is the version kept from before. */
  back?: boolean;
  /** With it, a service that runs another home is left running: its turns were never asked about. */
  home?: string | undefined;
  /** `to` migrates the record: it copies it itself, and stays closed until it commits. */
  migrates?: boolean;
  /** Lets starts in again, once `current` is at `to` and before the restart (`goBack`). */
  letStart?: (() => void) | undefined;
}

/** The service of this layout that runs `home`, or any home with none given; undefined for none. */
function serviceFor(
  options: UpdateOptions,
  root: string,
  home: string | undefined,
): PackagedService | undefined {
  const service = packagedService({ platform: options.platform, ...options.service }, root);
  if (service === undefined || (home !== undefined && !sameFolder(service.home, home))) {
    return undefined;
  }
  return service;
}

/** Points `current` back at `from` and `previous` at what it named before (`kept`). */
function pointBack(root: string, from: string, kept: string | undefined): void {
  swapLink(root, CURRENT_LINK, from);
  if (kept === undefined) rmSync(join(root, PREVIOUS_LINK), { force: true });
  else swapLink(root, PREVIOUS_LINK, kept);
}

const installedMeanwhile = (): Refusal =>
  refuse(
    "busy",
    "Another version of this engine was installed while this update ran; it stays in use, and nothing more is changed.",
  );

/**
 * Keeps `from` as `previous` and points `current` at `to`, then, with a service of this layout,
 * restarts it and waits for its engine to run on `to`. When `to` migrates the record, the switch
 * is written in the home first: `to` copies the record itself at its start, migrates it, and
 * stays closed until it commits; one that has not committed in time, or holds the record closed,
 * is sent back (`goBackFrom`). Then tidies. Gives whether a service runs `to` now, or false when
 * there is none. Once it has given, the switch has happened: nothing after it changes the answer.
 * All of it holds the install lock: an install that put another version in use since this run
 * began is refused here, before anything is switched, and none can start until it ends.
 */
async function switchTo(
  options: UpdateOptions,
  root: string,
  from: string,
  to: string,
  waits: typeof UPDATE_WAITS,
  { back = false, home, migrates = false, letStart }: Switch = {},
): Promise<{ running: boolean }> {
  const service = serviceFor(options, root, home);
  const kept = previousOf(root);
  // Written for every switch of a service, migrating or not, so a run stopped anywhere after it
  // is finished or undone by the next.
  const pending: PendingSwitch | undefined =
    service === undefined
      ? undefined
      : {
          from,
          to,
          kept,
          home: service.home,
          schema: options.schema,
          ...(!migrates && { migrates: false }),
        };
  // From here to the end, a closed terminal or Ctrl-C does not stop it part-way (`critical`).
  options.critical?.(true);
  let letInstallsIn: (() => void) | undefined;
  try {
    letInstallsIn = takeInstallLock(root);
    if (!sameFolder(join(root, CURRENT_LINK), join(root, from))) throw installedMeanwhile();
    const switched = await switchWith(
      options,
      root,
      from,
      to,
      waits,
      { back, migrates, letStart },
      service,
      kept,
      pending,
    );
    tidy(root);
    return switched;
  } finally {
    letInstallsIn?.();
    options.critical?.(false);
  }
}

async function switchWith(
  options: UpdateOptions,
  root: string,
  from: string,
  to: string,
  waits: typeof UPDATE_WAITS,
  { back, migrates, letStart }: Switch & { back: boolean },
  service: PackagedService | undefined,
  kept: string | undefined,
  pending: PendingSwitch | undefined,
): Promise<{ running: boolean }> {
  if (pending !== undefined) writeSwitch(pending);
  // `previous` first: once `current` moves, the version it leaves is already kept.
  try {
    swapLink(root, PREVIOUS_LINK, from);
    swapLink(root, CURRENT_LINK, to);
  } catch (error) {
    // A link that could not be swapped. While `current` still names `from`, nothing was switched
    // and nothing stopped: `previous` goes back to what it named, and the switch is retired.
    // Otherwise the switch stays, for the next run and the next start.
    if (!sameFolder(join(root, CURRENT_LINK), join(root, from))) throw error;
    try {
      if (kept === undefined) rmSync(join(root, PREVIOUS_LINK), { force: true });
      else swapLink(root, PREVIOUS_LINK, kept);
    } catch {
      // Left as it is: `current` is what decides.
    }
    if (pending !== undefined) endSwitch(pending);
    throw refusalFor(error);
  }
  letStart?.();
  if (service === undefined || pending === undefined) return { running: false };
  if (!migrates) {
    return {
      running: await switchLive(options, root, service, waits, { from, to, kept, back, pending }),
    };
  }
  const outcome = await committed(service, root, to, options, waits, true);
  if (outcome === "committed") {
    endSwitch(pending);
    return { running: true };
  }
  return goBackFrom(options, root, service, waits, pending);
}

/**
 * An update that does not migrate: restarted on `to`, it must run from one finished start for
 * `waits.settle` (`cameUp`); one that does not is sent back to `from`, with `previous` as it was,
 * and waited for the same way. Its record was never changed, so nothing is put back.
 */
async function switchLive(
  options: UpdateOptions,
  root: string,
  service: PackagedService,
  waits: typeof UPDATE_WAITS,
  {
    from,
    to,
    kept,
    back,
    pending,
  }: { from: string; to: string; kept: string | undefined; back: boolean; pending: PendingSwitch },
): Promise<boolean> {
  if (await cameUp(service, to, options, waits)) {
    endSwitch(pending);
    // A copy kept from an update that migrated goes once one that doesn't has come up.
    removeCopies(service.home);
    return true;
  }
  pointBack(root, from, kept);
  const upAgain = await cameUp(service, from, options, waits);
  // Until `from` runs again, `to` is kept, and so is the switch, for the next run.
  if (upAgain) endSwitch(pending);
  else swapLink(root, PREVIOUS_LINK, to);
  tidy(root);
  const first = back
    ? `${to}, the version kept from before, did not come up`
    : "The new version did not come up";
  if (upAgain) {
    throw new Refusal(
      `${first}, so the engine is back on ${from}, the version it ran before.`,
      "rolled-back",
    );
  }
  throw new Refusal(
    `${first}, and neither did ${from} when the engine went back to it: the engine is not running. To start it: ${options.program ?? PROGRAM_NAME} service install`,
    "not-running",
  );
}

/**
 * Restarts the service, unless `restart` is false, and waits until its engine on `version` has
 * committed: open to apps, its mark written (`running` true). An engine closed to apps answers
 * never `ok` (`ClosedControl`), so an updater from before the mark never takes it for one that
 * came up either. Gives `held` at once for an engine that holds the record closed.
 *
 * `none` at the end of `waits.up`, unless the first process the service manager named after the
 * restart still runs then: a start that ended and was begun again is another process. That one is
 * waited for while it goes on: `waits.up` from its first answer on, as what kept it from answering
 * is done by then, and `waits.start` with none. Both are counted in this run's own waits, not by
 * the clock, so a computer asleep meanwhile has not waited.
 */
async function committed(
  service: PackagedService,
  root: string,
  version: string,
  options: UpdateOptions,
  waits: Pick<typeof UPDATE_WAITS, "up" | "start">,
  restart: boolean,
): Promise<"committed" | "held" | "none"> {
  const clock = options.clock ?? SYSTEM_CLOCK;
  let before: ServiceProcess = "none";
  if (restart) {
    before = await service.process();
    try {
      await service.restart();
    } catch {
      return "none";
    }
  }
  const until = clock.now() + waits.up;
  let first: number | undefined;
  let unread = false;
  let missed = 0;
  let waited = 0;
  let longest = waits.start;
  let answered = false;
  let renewed = clock.now();
  const outcome = async (): Promise<"committed" | "held" | "none"> => {
    for (;;) {
      const answer = await options.ask(service.home).catch(() => undefined);
      if (answer?.ok === true && answer.version === version && answer.running !== false) {
        return "committed";
      }
      if (answer?.ok === false && answer.reason === "held") return "held";
      if (!answered && answer?.version === version) {
        answered = true;
        longest = Math.min(longest, waited + waits.up);
      }
      const past = clock.now() >= until;
      if (past && (first === undefined || waited >= longest)) return "none";
      if (past || first === undefined) {
        const runs = await service.process();
        if (runs === "unread") {
          unread = true;
          missed += 1;
        } else {
          missed = 0;
          if (first === undefined && runs !== "none" && runs !== before) first = runs;
        }
        if (past && (runs === "unread" ? missed >= START_MISSED : runs !== first)) return "none";
      }
      if (clock.now() - renewed >= RENEW_MS) {
        renewed = clock.now();
        renewLock(root);
        renewInstallLock(root);
      }
      const rest = past ? START_POLL_MS : UP_POLL_MS;
      await clock.sleep(rest);
      waited += rest;
    }
  };
  const ended = await outcome();
  if (unread && first === undefined) service.log(PROCESS_UNREAD_LINE);
  return ended;
}

/**
 * Points the links of `root` back to `pending.from`, its note of doing so written first
 * (`BACK_FILE`), and the switch with it, since `to` may have committed, and retired it, just before
 * this run gave up on it. Whatever stops this run, or retires the switch meanwhile, `from`, finding
 * the record opened, points `current` at `to` again by that note. `previous` names `to`, and
 * before `current` moves, so the one version that reads the record stays linked throughout.
 */
export function sendBack(root: string, pending: PendingSwitch): void {
  writeBack(pending);
  writeSwitch(pending);
  swapLink(root, PREVIOUS_LINK, pending.to);
  switchSeam.betweenLinks?.();
  swapLink(root, CURRENT_LINK, pending.from);
}

/** Ends a switch whose outcome is durable: the switch and this update's note of sending it back. */
function endSwitch(pending: PendingSwitch): void {
  retireSwitch(pending.home, pending);
  retireBack(pending.home, pending);
}

/** Finish the restore here. The version we are about to start may predate safe replacement. */
async function returnAfterInterruption(
  root: string,
  pending: PendingSwitch,
  options: UpdateOptions,
  held: boolean,
): Promise<void> {
  const { home, from, to, schema: reads } = pending;
  try {
    // A held service owns the home lock. Prevent another start before asking it again,
    // so even if it dies after answering, no migration can begin while the links move.
    const lock = takeHomeLock(home, held ? RETURN_LOCK : undefined);
    try {
      let schema: number | undefined;
      if (held) {
        const answer = await options.ask(home);
        if (
          answer.ok ||
          answer.reason !== "held" ||
          answer.service !== true ||
          answer.version !== to ||
          typeof answer.schema !== "number" ||
          answer.schema > reads
        )
          throw new Error("The service no longer holds the previous record.");
        schema = answer.schema;
      } else schema = recordSchema(home);
      // The new engine could have committed while we waited for it.
      if (
        !isDeepStrictEqual(readSwitch(home) ?? readBack(home), pending) ||
        !sameFolder(join(root, CURRENT_LINK), join(root, to)) ||
        !existsSync(join(root, from))
      )
        throw installedMeanwhile();
      if (schema === undefined || !Number.isSafeInteger(schema))
        throw new Error("The record's version could not be read.");
      if (schema > reads) {
        const now = (options.clock ?? SYSTEM_CLOCK).now();
        backFromNewer(home, { version: from, reads, now }, lock, pending);
      }
      sendBack(root, pending);
    } finally {
      lock.release();
    }
  } catch (error) {
    if (error instanceof Refusal || isFull(error)) throw refusalFor(error);
    throw new Refusal(
      `The interrupted update could not safely return to ${from}. Both versions are kept. Check the engine with ${options.program ?? PROGRAM_NAME} status and try again.`,
      "not-running",
    );
  }
}

/**
 * Sends a service whose engine did not commit on `to` back to `from`: `current` back, `previous`
 * as it was, one restart. Unless the updater already did so, `from` puts back the copy when `to` never
 * opened to apps, and retires the switch; when `to` did open, `from` points `current` at it again,
 * and `to` runs. Until `from` is known to run on a record it reads, `to` and the switch are kept.
 * Always throws, but for the one case where `to` turns out to have committed.
 */
async function goBackFrom(
  options: UpdateOptions,
  root: string,
  service: PackagedService,
  waits: typeof UPDATE_WAITS,
  pending: PendingSwitch,
  held = false,
): Promise<{ running: boolean }> {
  const { from, to, kept } = pending;
  if (options.version === to && pending.migrates !== false)
    await returnAfterInterruption(root, pending, options, held);
  else sendBack(root, pending);
  const upAgain = await committed(service, root, from, options, waits, true);
  if (upAgain === "committed" && sameFolder(join(root, CURRENT_LINK), join(root, from))) {
    endSwitch(pending);
    if (kept === undefined) rmSync(join(root, PREVIOUS_LINK), { force: true });
    else swapLink(root, PREVIOUS_LINK, kept);
    tidy(root);
    const aside = latestAside(pending.home);
    const record =
      aside === undefined
        ? ""
        : ` The record ${to} changed is kept in ${pending.home} as ${aside.name} until ${readableDate(aside.until)}.`;
    throw new Refusal(
      `${to} could not start, so the engine is back on ${from}, the version it ran before. Its record was put back.${record}`,
      "rolled-back",
    );
  }
  // `from` found the record opened by `to` and pointed `current` at it: `to` runs it.
  if (sameFolder(join(root, CURRENT_LINK), join(root, to))) {
    if ((await committed(service, root, to, options, waits, false)) === "committed") {
      endSwitch(pending);
      return { running: true };
    }
  }
  // `from` did not come back: `current` goes to `to` again, which reads the record and, failing,
  // holds it closed and says why; both versions and the switch are kept.
  pointBack(root, to, from);
  // `to` may have committed just as it was sent back: then it runs, and nothing was put back.
  if ((await committed(service, root, to, options, waits, true)) === "committed") {
    endSwitch(pending);
    return { running: true };
  }
  throw new Refusal(
    `The new version did not come up, and neither did ${from} when the engine went back to it, so the engine is on ${to} again, the version that reads the record; it is not running yet. Both versions are kept. To see why: ${options.program ?? PROGRAM_NAME} status`,
    "not-running",
  );
}

/**
 * Finishes a switch a run killed part-way left (`SWITCH_FILE`), before this run does anything
 * else. On `to`, an engine that has committed is left running, and the switch retired; one still
 * closed is waited for. On a migration, the updater running on `to` must be able to put the
 * record back itself before returning to `from`. On `from`, an engine that runs means
 * `to` never started and the switch is retired; one that does not is started again, and `from`
 * puts back what it may at its own start. On neither, the version put in use since ends it once
 * it has committed. Never clears a different switch.
 */
async function finishSwitch(
  options: UpdateOptions,
  root: string,
  waits: typeof UPDATE_WAITS,
  say: Say,
  note: UpdateNote,
  backTo?: string,
): Promise<string | undefined> {
  const service = serviceFor(options, root, undefined);
  if (service === undefined) return;
  // The switch, or, retired by `to` at its commit, this update's note of sending it back.
  const pending = unfinishedIn(service.home);
  if (pending === undefined || !sameFolder(pending.home, service.home)) return;
  note.finishes(pending);
  const on = (version: string) => sameFolder(join(root, CURRENT_LINK), join(root, version));
  if (on(pending.to)) {
    // Killed before its restart: the engine still answering is the one it came from.
    const answer = await options.ask(service.home).catch(() => undefined);
    const outcome = await committed(
      service,
      root,
      pending.to,
      options,
      waits,
      answer?.version === pending.from,
    );
    if (outcome === "committed") {
      // A run stopped while sending it back may have left `previous` at `to` too.
      if (identityNow(join(root, pending.from))) swapLink(root, PREVIOUS_LINK, pending.from);
      endSwitch(pending);
      note.ended("updated");
      say(`An update to ${pending.to} that did not finish is finished: ${pending.to} is running.`);
      return;
    }
    try {
      const { running } = await goBackFrom(
        options,
        root,
        service,
        waits,
        pending,
        outcome === "held",
      );
      if (running) {
        note.ended("updated");
        say(
          `An update to ${pending.to} that did not finish is finished: ${pending.to} is running.`,
        );
      }
    } catch (error) {
      if (!(error instanceof Refusal) || error.reason !== "rolled-back") throw error;
      // Go back already reached the version the person chose.
      if (pending.from === backTo && pending.to === options.version) return backTo;
      throw new Refusal(
        `An update to ${pending.to} that did not finish was undone. ${error.message}`,
        error.reason,
      );
    }
    return;
  }
  if (on(pending.from)) {
    const answer = await options.ask(service.home).catch(() => undefined);
    const running = answer?.ok === true && answer.version === pending.from;
    if (
      running ||
      (await committed(service, root, pending.from, options, waits, true)) === "committed"
    ) {
      endSwitch(pending);
      say(`An update to ${pending.to} that did not finish was undone: ${pending.from} is running.`);
      return;
    }
    // `from` found the record opened by `to` and pointed `current` at it: `to` runs it.
    if (
      on(pending.to) &&
      (await committed(service, root, pending.to, options, waits, false)) === "committed"
    ) {
      endSwitch(pending);
      note.ended("updated");
      say(`An update to ${pending.to} that did not finish is finished: ${pending.to} is running.`);
      return;
    }
    // Not resolved: the switch and both versions stay, and this run does nothing more.
    throw new Refusal(
      `An update to ${pending.to} that did not finish could not be undone yet: ${pending.from} did not come up. Both versions are kept. To see why: ${options.program ?? PROGRAM_NAME} status`,
      "not-running",
    );
  }
  // `current` names neither: another version was put in use since, as an install does, and no
  // update run ever points it there with a switch pending. That update is over once this version,
  // the one `current` names, has opened the record to apps: its engine answers open, on this
  // version, its start finished, and `current` still names it after. Anything else keeps the
  // switch and its note, and the run refuses.
  const { version } = options;
  if (version === pending.from || version === pending.to || !on(version)) return;
  const answer = await options.ask(service.home).catch(() => undefined);
  if (answer?.ok !== true || answer.version !== version || answer.running !== true) return;
  if (!on(version)) return;
  endSwitch(pending);
  say(
    `An update to ${pending.to} that did not finish is over: ${version} was put in use since, and is running.`,
  );
}

const movedOn = (options: UpdateOptions): Refusal =>
  refuse(
    "busy",
    `Another version of this engine is in use now than the one this update started from; nothing more is changed. To look for a newer version: ${options.program ?? PROGRAM_NAME} update`,
  );

const usedAtNextStart = (to: string, from: string): string =>
  `${to} is now in use; an engine running now stays on ${from} until it starts again.`;

/**
 * `update` or `update --check` by the version that still runs, `to` in use already. An update from
 * it to `to` that was ended before its restart is offered by the check, and finished here: once
 * the bots' turns have ended, unless `now`, and with nothing fetched. With none to finish, as after
 * an install, `to` runs at the engine's next start, and that is the answer. `lock` takes the run's
 * lock, which the caller lets go.
 */
async function finishFrom(
  options: UpdateOptions,
  root: string,
  to: string,
  waits: typeof UPDATE_WAITS,
  say: Say,
  answer: Answer,
  values: { check?: boolean; home?: string; now?: boolean },
  lock: () => UpdateNote,
): Promise<void> {
  const { version: from } = options;
  const service = serviceFor(options, root, values.home);
  const pending = service && unfinishedIn(service.home);
  // One of `update --back` is left to the engine's next start: it is no update to offer.
  const endedEarly =
    pending?.from === from &&
    pending.to === to &&
    sameFolder(pending.home, service!.home) &&
    compareVersions(to, from) > 0;
  if (endedEarly && values.check === true) {
    say(`Version ${to} is installed, and its update is not finished; this engine runs ${from}.`);
    return answer({ available: to, current: from });
  }
  if (endedEarly) {
    const note = lock();
    note.finishes(pending);
    note.at("place");
    // The one that ended may have left its own: installs may go on during the wait.
    dropKilledInstallLock(root);
    if (values.now !== true) {
      await turnsEnded(service!, options, waits.turns, say);
      renewLock(root);
    }
    const letInstallsIn = takeInstallLock(root);
    try {
      if (!sameFolder(join(root, CURRENT_LINK), join(root, to))) throw installedMeanwhile();
      await finishSwitch(options, root, waits, say, note);
    } finally {
      letInstallsIn();
    }
  } else say(usedAtNextStart(to, from));
  answer({ updated: true, from, to });
}

/** `update`, `update --back` or `update --check`, as `argv` says. */
export async function runUpdate(options: UpdateOptions): Promise<void> {
  // `--home` is what `engine.update` adds: the update restarts a service only when it runs that home.
  let values: { back?: boolean; check?: boolean; json?: boolean; home?: string; now?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...options.argv],
      options: {
        back: { type: "boolean" },
        check: { type: "boolean" },
        json: { type: "boolean" },
        home: { type: "string" },
        now: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw refuse("usage");
  }
  // Only `engine.update` names a home.
  if (values.json === true && values.home !== undefined) options.stdout.write(UPDATE_BEGUN);
  if (values.back === true && values.check === true) throw refuse("usage");
  if (options.euid === 0) throw rootRefused();
  const { root, inUse } = packagedRoot(options.node, options.entry, options.version);
  const json = values.json === true;
  const say = (line: string): void => void (json || options.stdout.write(`${line}\n`));
  const answer = (value: object): void =>
    void (json && options.stdout.write(`${JSON.stringify(value)}\n`));
  const waits = { ...UPDATE_WAITS, ...options.waits };
  let letGo: (() => void) | undefined;
  let note: UpdateNote | undefined;
  /** Takes the run's lock, and with it the note of how the run ends (`last-update.ts`). */
  const lock = (): UpdateNote => {
    letGo = takeLock(root);
    const home = () => serviceFor(options, root, values.home)?.home ?? values.home;
    return (note = updateNote(root, options.version, () => versionInUse(root), home, switchedAt));
  };
  try {
    if (inUse !== undefined) {
      if (values.back === true) throw movedOn(options);
      return await finishFrom(options, root, inUse, waits, say, answer, values, lock);
    }
    // A check changes nothing: it takes no lock, and tidies nothing a running update has made.
    if (values.check === true) return await check(options, waits, say, answer);
    const noted = lock();
    dropKilledInstallLock(root);
    switchSeam.beforeInstallLock?.();
    // Finishing and tidying move links and remove folders too: no install may run meanwhile.
    const letInstallsIn = takeInstallLock(root);
    try {
      // A switch a killed run left is finished first, before tidying removes what it needs.
      const backTo = values.back ? versionKept(root) : undefined;
      const restored = await finishSwitch(options, root, waits, say, noted, backTo);
      if (restored !== undefined) {
        noted.goesBack(restored);
        noted.ended("updated");
        say(`Now running ${restored}, the version kept from before.`);
        answer({ back: true, from: options.version, to: restored });
        return;
      }
      noted.starts();
      // A switch still unresolved keeps every version and lets no other start: nothing is tidied.
      const unresolved = serviceFor(options, root, undefined);
      if (unresolved !== undefined && unfinishedIn(unresolved.home) !== undefined) {
        throw new Refusal(
          `An earlier update of this engine is not finished; nothing is changed. To see why: ${options.program ?? PROGRAM_NAME} status`,
          "not-running",
        );
      }
      // Finishing may have put the version it finished in use, or an install another just before
      // this run took the lock: this run's version is then not the one to update from.
      if (!sameFolder(join(root, CURRENT_LINK), join(root, options.version))) {
        throw movedOn(options);
      }
      tidy(root);
    } finally {
      letInstallsIn();
    }
    const home = serviceFor(options, root, undefined)?.home;
    if (home !== undefined) cleanUp(home, (options.clock ?? SYSTEM_CLOCK).now());
    if (values.back === true) await goBack(options, root, waits, say, answer, noted);
    else await update(options, root, waits, say, answer, noted, values.home, values.now === true);
  } catch (error) {
    // An error of the computer's own may name a path the feed gave: only a fixed sentence is said.
    const refusal = refusalFor(error);
    note?.refused(refusal);
    throw refusal;
  } finally {
    try {
      letGo?.();
    } catch {
      // Taken over as stale by the next run.
    }
  }
}

type Say = (line: string) => void;

/** The host of the build's feed address, which the build checked. */
const hostOf = (feed: string): string => {
  try {
    return new URL(feed).host;
  } catch {
    return "another address";
  }
};
type Answer = (value: object) => void;

/**
 * Steps 1 to 4: the signed feed's release for this system when it is newer than the running
 * version. When the running version is the feed's, says so and gives undefined.
 */
async function newerRelease(
  options: UpdateOptions,
  waits: typeof UPDATE_WAITS,
  say: Say,
  answer: Answer,
): Promise<Release | undefined> {
  const { version: from } = options;
  // A build given another feed says so first, by its host.
  if (options.feed !== DEFAULT_FEED)
    say(`This engine takes its updates from ${hostOf(options.feed)}.`);
  // 1 and 2: the feed and its signature, checked over the exact bytes before they are read.
  const feed = await signedFeed(options, waits.feed);
  // 3: the release for this system.
  const release = readFeed(feed, `${options.platform}-${options.arch}`);
  // 4: newer only.
  if (release.version === from) {
    say(`This engine is on ${from}, the newest version.`);
    answer({ updated: false, current: from });
    return undefined;
  }
  if (compareVersions(release.version, from) <= 0) throw refuse("not-newer");
  return release;
}

/** `update --check`: steps 1 to 4, then it stops, having downloaded and changed nothing. */
async function check(
  options: UpdateOptions,
  waits: typeof UPDATE_WAITS,
  say: Say,
  answer: Answer,
): Promise<void> {
  const release = await newerRelease(options, waits, say, answer);
  if (release === undefined) return;
  const { version: from } = options;
  say(`Version ${release.version} is available; this engine runs ${from}.`);
  answer({ available: release.version, current: from });
}

async function update(
  options: UpdateOptions,
  root: string,
  waits: typeof UPDATE_WAITS,
  say: Say,
  answer: Answer,
  note: UpdateNote,
  home: string | undefined,
  now: boolean,
): Promise<void> {
  const { fetch, version: from } = options;
  const release = await newerRelease(options, waits, say, answer);
  if (release === undefined) return note.newest();
  const system = `${options.platform}-${options.arch}`;
  const mac = options.platform === "darwin";
  const to = release.version;
  note.begins(to);
  note.at("download");
  say(`Found version ${to}; this engine runs ${from}.`);
  // 5 to 9 in a folder of its own inside the root, so the last move is a rename.
  const temp = mkdtempSync(join(root, ".update-"));
  let migrates: boolean;
  try {
    const archive = join(temp, "package.tar.gz");
    await download(fetch, release, archive, waits.download);
    note.at("check");
    say(`Downloaded ${to}.`);
    const top = `clawtrate-engine-${to}-${system}`;
    const free = options.free ?? freeBytes;
    const folder = await unpack(options.run, archive, temp, top, waits.unpack, free);
    if (mac && options.team !== undefined) {
      await checkTeam(options.run, join(folder, "lib", "node"), options.team, waits.codesign);
    }
    const schema = await checkVersion(options.run, folder, to, waits.version);
    say(`Checked ${to}: its package is the signed one, and it says it is ${to}.`);
    // A package that does not say what it reads is taken to migrate.
    migrates = schema === undefined || schema > options.schema;
    const service = serviceFor(options, root, home);
    if (migrates && service !== undefined) {
      // Before anything stops: the engine still runs, and answers the app that asked.
      const room = roomFor(service.home, free);
      if (room.free < room.needed) {
        const mb = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;
        throw new Refusal(
          `${to} changes the engine's record, and there is not room to keep a copy of it first: ${mb(room.needed)} needed, ${mb(room.free)} free. Nothing is changed.`,
          "no-room",
          { missing: room.needed - room.free },
        );
      }
    }
    if (mac && options.team === undefined) {
      say("This build has no signing team, so the package's own signature was not checked.");
    }
    note.at("place");
    place(root, to, folder);
  } finally {
    try {
      removeTree(temp);
    } catch {
      // Removed at the next run.
    }
  }
  const service = serviceFor(options, root, home);
  if (service !== undefined && !now) {
    await turnsEnded(service, options, waits.turns, say);
    // A computer asleep during the wait can leave the lock older than `LOCK_STALE_MS`.
    renewLock(root);
  }
  // 10 and 11.
  const { running } = await switchTo(options, root, from, to, waits, { home, migrates });
  note.ended(running ? "updated" : "installed");
  say(running ? `Now running ${to}.` : usedAtNextStart(to, from));
  // The copy the new version made before it migrated, as the list of files written names it.
  const where = running && migrates ? serviceFor(options, root, home)?.home : undefined;
  const copy = where === undefined ? undefined : latestCopy(where);
  if (where !== undefined && copy !== undefined) {
    say(
      `A copy of the record from before the update is kept in ${where} as ${copy.name} until ${readableDate(copy.until)}.`,
    );
  }
  // On macOS, whether the Node program's team was checked: a build with no team skips it.
  answer({ updated: true, from, to, ...(mac && { teamChecked: options.team !== undefined }) });
}

/**
 * Waits up to `wait` while the service's engine says a turn is running or queued that the restart
 * would stop, so it does not cut a bot off in the middle of its turn. The wait is counted in asks,
 * not by the clock, so a computer asleep meanwhile has not waited. An engine that does not say, as
 * one from before `turnsRunning`, is not waited for, nor one that misses `TURNS_MISSED` in a row.
 * Each ask says it is waiting: the engine tells its apps, and ends the wait when one asks for now.
 */
async function turnsEnded(
  service: PackagedService,
  options: UpdateOptions,
  wait: number,
  say: Say,
): Promise<void> {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const asks = Math.ceil(wait / TURNS_POLL_MS);
  const minutes = Math.round(wait / 60_000);
  let missed = 0;
  let told = false;
  for (let asked = 0; ; asked += 1) {
    let answer = await options.ask(service.home, true).catch(() => undefined);
    // An engine from before the mark refuses it, and is asked as before.
    if (answer?.ok === false && answer.reason === "unknown request")
      answer = await options.ask(service.home).catch(() => undefined);
    if (answer?.ok !== true) {
      missed += 1;
      if (missed >= TURNS_MISSED) return;
    } else if (answer.turnsRunning !== true) {
      return;
    } else {
      missed = 0;
      if (!told) {
        say(
          `Bots are working, so the restart waits up to ${minutes} minutes for them to finish. To restart at once, press Ctrl-C and run ${options.program ?? PROGRAM_NAME} update --now.`,
        );
        told = true;
      }
    }
    if (asked >= asks) {
      say(`Bots are still working after ${minutes} minutes, so the restart stops their turns.`);
      return;
    }
    await clock.sleep(TURNS_POLL_MS);
  }
}

/** Marks this run's lock as made now, so no other run takes it over as stale. */
function renewLock(root: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(join(root, UPDATE_LOCK), constants.O_RDONLY | constants.O_NOFOLLOW);
    if (/^\d+/.exec(readFileSync(fd, "utf8"))?.[0] !== String(process.pid)) return;
    const at = new Date();
    futimesSync(fd, at, at);
  } catch {
    // Not there, or not ours: a run that took it over holds it now.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * What `update --back` says of the copy kept in `home`, with a space before it. An `open` engine
 * needs none. Mention a retained copy only until its date. A closed start still needs its copy
 * until the update finishes.
 */
function copyKept(home: string, open: boolean, now: number): string {
  const copy = latestCopy(home);
  if (copy === undefined) return "";
  const { name, until } = copy;
  const kept = ` A copy of the record from before the update is kept in ${home} as ${name}`;
  const date = until > now ? readableDate(until) : undefined;
  if (open || !isNeeded(home, name)) return date === undefined ? "" : `${kept} until ${date}.`;
  const least = date === undefined ? "" : `, and at least until ${date}`;
  return `${kept}. It stays until this update finishes${least}.`;
}

const RECORD_UNKNOWN =
  "The engine's record couldn't be checked, so nothing is changed. Try again in a minute.";

/** Whether nothing is at `path`. Throws when that can't be told now. */
const gone = (path: string): boolean => unlessGone(() => lstatSync(path)) === undefined;

/**
 * The schema of the record in `home`, where no engine runs: 0 with no record, which any version
 * starts on; undefined when that can't be told now. The home's lock, taken for it, goes to `locks`.
 */
function stoppedSchema(home: string, locks: HomeLock[]): number | undefined {
  try {
    if (gone(home)) return 0;
    locks.push(takeHomeLock(home));
    if (gone(join(home, RECORD))) return 0;
    // One that says no schema, or none there can be, can't be told either.
    const schema = recordSchema(home);
    return Number.isSafeInteger(schema) && schema! >= 0 ? schema : undefined;
  } catch {
    return undefined;
  }
}

/** `update --back`: `current` to the version `previous` names, and `previous` to this one. */
async function goBack(
  options: UpdateOptions,
  root: string,
  waits: typeof UPDATE_WAITS,
  say: Say,
  answer: Answer,
  note: UpdateNote,
): Promise<void> {
  const from = options.version;
  const to = versionKept(root);
  if (to === undefined) throw refuse("no-previous");
  // A version that reads only an older record than this one's can't open it: going back to it
  // would leave no engine running, and putting a copy from before back would lose everything
  // since. Neither is done.
  const said = await versionAnswer(options.run, join(root, to), waits.version);
  const reads = said?.version === to ? schemaIn(said) : undefined;
  if (reads === undefined) throw refuse("no-previous");
  // The record's schema: this version's, but for an engine holding the record closed, which says
  // the schema it holds it at, and for one that isn't running, whose record says it. One that
  // gave no answer says neither. Asked only where it decides: a version that reads this one's
  // schema opens the record either way.
  const service = serviceFor(options, root, undefined);
  let held: ControlAnswer | undefined;
  let schema = options.schema;
  // Then no start may change the record from before the look that decides until `current` is at
  // `to`: each takes the home's lock first, then looks at `RETURN_LOCK`. Both are the system's, so
  // they end with this process however that ends.
  const locks: HomeLock[] = [];
  const letStart = (): void => {
    for (const lock of locks.splice(0)) lock.release();
  };
  try {
    if (service !== undefined) {
      const decides = reads < schema;
      try {
        held = await options.ask(service.home);
        // One that holds the record closed has the home's lock: with the other taken, asked again.
        if (decides && !held.ok) {
          locks.push(takeHomeLock(service.home, RETURN_LOCK));
          held = await options.ask(service.home);
          // Any other word, as from one too busy to answer, says nothing of the record.
          if (!held.ok && held.reason !== "held" && held.reason !== "settling")
            throw refuse("failed", RECORD_UNKNOWN);
        }
      } catch (error) {
        // What it said before it ended no longer counts.
        held = undefined;
        if (decides) {
          const none = error instanceof NoEngineError;
          const stopped = none ? stoppedSchema(service.home, locks) : undefined;
          if (stopped === undefined) throw refuse("failed", RECORD_UNKNOWN);
          schema = stopped;
        }
      }
      if (held?.ok === false && held.reason === "held" && Number.isSafeInteger(held.schema))
        schema = held.schema as number;
    }
    if (reads < schema) {
      const kept =
        service === undefined
          ? ""
          : copyKept(service.home, held?.ok === true, (options.clock ?? SYSTEM_CLOCK).now());
      throw refuse(
        "record-newer",
        `Can't go back to ${to}: the update changed the engine's record, and ${to} can't read it now. Nothing is changed; the engine stays on ${from}. To move off ${from}, update when a newer version is out.${kept}`,
      );
    }
    note.goesBack(to);
    const { running } = await switchTo(options, root, from, to, waits, { back: true, letStart });
    note.ended(running ? "updated" : "installed");
    say(
      running
        ? `Now running ${to}, the version kept from before.`
        : `${to}, the version kept from before, is now in use; an engine running now stays on ${from} until it starts again.`,
    );
    answer({ back: true, from, to });
  } finally {
    letStart();
  }
}
