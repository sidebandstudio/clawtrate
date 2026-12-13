// The install attempt's lock (docs/design/setup.md §10). Every command an
// install starts is watched by a keeper: a small shell loop, detached, that
// holds a shared lock on one file for as long as any process of the command's
// process group is left. The lock belongs to the open file, so the system
// drops it when its last holder ends, whether the app quit, was force-quit or
// the computer lost power. A later app process tries the lock: if it gets it,
// nothing an attempt started is alive. Nothing is remembered by process number
// and nothing is signalled. The command itself never gets the descriptor, so
// a gateway the service manager starts never holds it.
//
// macOS takes the lock with open(2)'s O_SHLOCK and O_EXLOCK (<sys/fcntl.h>),
// which Node passes through though it doesn't name them; Linux uses util-linux
// flock(1), since its open(2) has no lock flags and Node has no flock.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  statfsSync,
  unlinkSync,
} from "node:fs";
import { dirname, sep } from "node:path";

const O_SHLOCK = 0x10;
const O_EXLOCK = 0x20;
const FLOCK = "/usr/bin/flock";
/**
 * The keeper: holds what it was given while the group `$1` has a member, and sends nothing.
 * It lets go only when `kill` says "No such process" (the keeper has no locale, so the words are
 * the C locale's in dash and bash alike); any other answer keeps it holding, among them "Operation
 * not permitted" for a group whose members left are another account's (a `sudo` a script ran),
 * which `kill` gives the same status: one that can't ask fails closed. A group id that isn't a
 * number is never asked about, and holds. No `--`: dash, `/bin/sh` on Debian and Ubuntu,
 * refuses it. Either way it lets go after `$2` asks a tenth of a second apart (`KEEPER_ASKS`,
 * two hours), a time no install reaches: past it, as on `main`, nothing holds.
 */
export const KEEPER_LOOP =
  'n=0; e=$2; case $e in ""|*[!0-9]*) e=72000 ;; esac; ' +
  'case $1 in ""|*[!0-9]*) while [ "$n" -lt "$e" ]; do sleep 0.1; n=$((n + 1)); done; exit 0 ;; esac; ' +
  'while [ "$n" -lt "$e" ]; do m=$(kill -0 "-$1" 2>&1) || case $m in *"No such process"*) exit 0 ;; esac; ' +
  "sleep 0.1; n=$((n + 1)); done";
/** How many asks, a tenth of a second apart, a keeper makes before it lets go: two hours. */
export const KEEPER_ASKS = 72_000;
/**
 * How long a taker of the whole lock waits for a keeper whose group has just ended to let go:
 * past its next ask, a tenth of a second, with room for a busy computer.
 */
export const KEEPER_LET_GO_MS = 1_000;
/**
 * How many times, 20 ms apart (`KEEPER_GONE_CHECK_MS`), this app checks that its own keepers
 * whose groups have ended are gone: ten seconds of waiting, counted rather than timed against the
 * clock, so a Mac that sleeps through the wait checks again once it wakes, after the dying
 * keeper has had its turn. The first check comes at once.
 */
export const KEEPER_GONE_CHECKS = 500;
export const KEEPER_GONE_CHECK_MS = 20;
const LOOKUP_MS = 5_000;

/** `free`: nothing holds it. `held`: a keeper (a program of an attempt) or a clean-up does. `unknown`: it couldn't be tried. */
export type LockState = "free" | "held" | "unknown";

/** The open flags for a lock: `make` creates the file (a keeper's, or a clean-up's whole lock). */
const flags = (lock: number, make = false) =>
  constants.O_RDWR |
  (make ? constants.O_CREAT : 0) |
  constants.O_NONBLOCK |
  constants.O_NOFOLLOW |
  lock;

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Whether the open file `fd` is still the one the path `file` names. A clean-up that holds the
 * lock whole removes the file once nothing of the attempt is left; a lock on a file removed
 * since it was opened holds nothing anyone else can see, so every taker checks this after it
 * has the lock and starts over when it doesn't hold.
 */
export function heldAtPath(fd: number, file: string): boolean {
  try {
    const open = fstatSync(fd);
    const named = lstatSync(file);
    return open.dev === named.dev && open.ino === named.ino;
  } catch {
    return false;
  }
}

/** The lock taken on the file the path names, starting over if it was removed meanwhile. */
function openLocked(file: string, lock: number, make: boolean): number {
  for (let tries = 1; ; tries += 1) {
    const fd = openSync(file, flags(lock, make), 0o600);
    if (heldAtPath(fd, file)) return fd;
    closeSync(fd);
    if (!make && !existsSync(file)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
    if (tries === 3) throw Object.assign(new Error("the lock file kept changing"), { code: "EIO" });
  }
}

const busy = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EAGAIN" || code === "EWOULDBLOCK";
};

/**
 * Tries the lock without keeping it or making its file: free, held, or not known. No file is
 * free: no keeper or clean-up ever held it here. On Linux, without `flock` nothing is known.
 */
export function testLock(file: string, platform: NodeJS.Platform): Promise<LockState> {
  if (platform === "darwin") {
    try {
      closeSync(openLocked(file, O_EXLOCK, false));
      return Promise.resolve("free");
    } catch (error) {
      if (missing(error)) return Promise.resolve("free");
      return Promise.resolve(busy(error) ? "held" : "unknown");
    }
  }
  if (platform !== "linux" || !existsSync(FLOCK)) return Promise.resolve("unknown");
  // The file opened here, without making it, and `flock` given that descriptor: a try that
  // finds no file makes none, and one whose file was removed meanwhile starts over.
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return Promise.resolve(missing(error) ? "free" : "unknown");
  }
  return new Promise<LockState | "moved">((done) => {
    let child: ChildProcess;
    try {
      child = spawn(FLOCK, ["-n", "-x", "3"], {
        env: { PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "ignore", "ignore", fd],
        timeout: LOOKUP_MS,
      });
    } catch {
      done("unknown");
      return;
    }
    child.once("error", () => done("unknown"));
    // The lock `flock` took is on this descriptor's open file, shared with it: still held
    // here until it is closed below.
    child.once("exit", (code) =>
      done(
        code === 0 ? (heldAtPath(fd, file) ? "free" : "moved") : code === 1 ? "held" : "unknown",
      ),
    );
  })
    .finally(() => closeSync(fd))
    .then((state) => (state === "moved" ? testLock(file, platform) : state));
}

/**
 * The lock taken whole, for a clean-up's moves; released once they are done. `remove` takes the
 * lock file away while it is held, once nothing of the attempt it guarded is left.
 */
export type HeldLock = { release: () => Promise<void>; remove?: () => void };

/**
 * Takes the lock whole without waiting: the lock, or why not. A missing file is made and
 * locked in the same step (macOS: one `open(2)` with `O_CREAT` and `O_EXLOCK`; Linux: `flock`
 * makes and locks it), so a command can't take it shared while a clean-up moves.
 */
export async function takeLock(
  file: string,
  platform: NodeJS.Platform,
  /** How long a held lock is tried again: a keeper whose group has just ended lets go at its next ask. */
  waitMs = KEEPER_LET_GO_MS,
): Promise<HeldLock | LockState> {
  const until = Date.now() + waitMs;
  for (;;) {
    const got = await takeLockOnce(file, platform);
    if (got !== "held" || Date.now() >= until) return got;
    await new Promise((done) => setTimeout(done, 50));
  }
}

function takeLockOnce(file: string, platform: NodeJS.Platform): Promise<HeldLock | LockState> {
  if (platform === "darwin") {
    try {
      const fd = openLocked(file, O_EXLOCK, true);
      return Promise.resolve({
        release: async () => closeSync(fd),
        remove: () => {
          if (heldAtPath(fd, file)) unlinkSync(file);
        },
      });
    } catch (error) {
      return Promise.resolve(busy(error) ? "held" : "unknown");
    }
  }
  if (platform !== "linux" || !existsSync(FLOCK)) return Promise.resolve("unknown");
  return flockHolder(file, "-x");
}

/**
 * Linux: the shared lock held, from before a command starts, by a small `flock` of the app's
 * until `release`; `held` when a clean-up has it whole, and the command doesn't start.
 */
export function holdShared(file: string, platform: NodeJS.Platform): Promise<HeldLock | LockState> {
  if (platform !== "linux" || !existsSync(FLOCK)) return Promise.resolve("unknown");
  return flockHolder(file, "-s");
}

/**
 * A `flock` that takes the lock without waiting, checks that the file it locked (its
 * descriptor 3) is still the one the path names, says so, and keeps it until its input ends.
 * Status 75: the file was removed meanwhile, and it starts over.
 */
const FLOCK_HOLD =
  '[ "$(stat -c %d:%i "$1" 2>/dev/null)" = "$(stat -L -c %d:%i /proc/self/fd/3 2>/dev/null)" ] ' +
  "|| exit 75; echo held; exec cat >/dev/null";

async function flockHolder(file: string, mode: "-s" | "-x"): Promise<HeldLock | LockState> {
  for (let tries = 1; ; tries += 1) {
    const got = await flockOnce(file, mode);
    if (got !== "moved") return got;
    if (tries === 3) return "unknown";
  }
}

function flockOnce(file: string, mode: "-s" | "-x"): Promise<HeldLock | LockState | "moved"> {
  return new Promise((done) => {
    let holder: ChildProcess;
    try {
      holder = spawn(
        FLOCK,
        ["-n", mode, file, "/bin/sh", "-c", FLOCK_HOLD, "clawtrate-lock", file],
        {
          env: { PATH: "/usr/bin:/bin" },
          stdio: ["pipe", "pipe", "ignore"],
        },
      );
    } catch {
      done("unknown");
      return;
    }
    const gone = new Promise<void>((exit) => holder.once("close", () => exit()));
    holder.once("error", () => done("unknown"));
    holder.stdout!.once("data", () =>
      done({
        release: async () => {
          holder.stdin!.end();
          await gone;
        },
        // The holder has it on the file the path names, and holds it whole: nothing else can.
        remove: () => unlinkSync(file),
      }),
    );
    holder.once("exit", (code) => done(code === 1 ? "held" : code === 75 ? "moved" : "unknown"));
  });
}

/**
 * Before a command starts (macOS): the shared lock, kept by the app until the keeper has it.
 * `held` when a clean-up has the lock whole: the command doesn't start. Null on Linux, where
 * the keeper takes it itself.
 */
export function openShared(file: string, platform: NodeJS.Platform): number | LockState | null {
  if (platform !== "darwin") return null;
  try {
    return openLocked(file, O_SHLOCK, true);
  } catch (error) {
    return busy(error) ? "held" : "unknown";
  }
}

/** Starts the keeper of the group `pgid`, given the shared lock `fd` on macOS. */
export function startKeeper(
  file: string,
  pgid: number,
  fd: number | null,
  platform: NodeJS.Platform,
  /** For the host's tests: fewer asks before the keeper lets go. */
  asks = KEEPER_ASKS,
): ChildProcess {
  const options = { env: { PATH: "/usr/bin:/bin" }, detached: true } as const;
  const keeper =
    platform === "darwin" && fd !== null
      ? spawn("/bin/sh", ["-c", KEEPER_LOOP, "clawtrate-keeper", String(pgid), String(asks)], {
          ...options,
          stdio: ["ignore", "ignore", "ignore", fd],
        })
      : spawn(
          FLOCK,
          [
            "-s",
            file,
            "/bin/sh",
            "-c",
            KEEPER_LOOP,
            "clawtrate-keeper",
            String(pgid),
            String(asks),
          ],
          {
            ...options,
            stdio: "ignore",
          },
        );
  keeper.unref();
  return keeper;
}

/** Linux file systems whose locks aren't this computer's alone (statfs f_type). */
const NOT_LOCAL = new Set([
  0x6969, // NFS
  0x517b, // SMB
  0xfe534d42, // SMB2
  0xff534d42, // CIFS
  0x65735546, // FUSE
  0x5346414f, // AFS
  0x00c36400, // Ceph
  0x01021997, // 9P
]);

/**
 * Whether the folder `path` is on a file system of this computer's own, where the lock is
 * what it says. macOS: the mount that holds it is marked `local`. A share or a file system
 * that can't be told is not.
 */
export async function onLocalDisk(path: string, platform: NodeJS.Platform): Promise<boolean> {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    try {
      real = realpathSync(dirname(path));
    } catch {
      return false;
    }
  }
  if (platform === "linux") {
    try {
      return !NOT_LOCAL.has(statfsSync(real).type);
    } catch {
      return false;
    }
  }
  if (platform !== "darwin") return false;
  const table = await new Promise<string | null>((done) =>
    execFile(
      "/sbin/mount",
      [],
      { env: { PATH: "/usr/bin:/bin" }, timeout: LOOKUP_MS, maxBuffer: 256 * 1024 },
      (error, stdout) => done(error ? null : stdout),
    ),
  );
  return table !== null && mountIsLocal(table, real);
}

/** From `mount`'s table: whether the mount whose point is the longest prefix of `real` is `local`. */
export function mountIsLocal(table: string, real: string): boolean {
  let best: { point: string; local: boolean } | null = null;
  for (const line of table.split("\n")) {
    const match = / on (.+) \(([^()]*)\)$/.exec(line);
    if (!match) continue;
    const [, point, options] = match as unknown as [string, string, string];
    const inside = point === "/" || real === point || real.startsWith(point + sep);
    if (!inside || (best && best.point.length >= point.length)) continue;
    best = { point, local: options.split(", ").includes("local") };
  }
  return best?.local === true;
}
