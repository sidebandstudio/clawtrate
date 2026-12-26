// The lock a run of `clawtrate-engine update` holds in its program's folder, as it is looked at: who
// made it, and whether that run is still there. It loads nothing else of the engine, so the app's
// main process can tell that an update goes on without loading one.
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { join } from "node:path";

/** The lock a run holds in `<root>`: a file made only if none is there, holding the run's pid. */
export const UPDATE_LOCK = ".update.lock";
/**
 * A lock older than this is taken over whatever pid it holds: a run that waits long marks its own as
 * new meanwhile (`renewLock` in `update.ts`), so a pid the system has given to another program since
 * keeps an update out for this long at most.
 */
export const LOCK_STALE_MS = 60 * 60_000;

/**
 * Whether the process `pid` is there, asked of the system with signal 0, which sends nothing: one
 * of another user's is there too.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * When the process `pid` started, to the second, as the system's `ps` says; undefined when it
 * can't say, or there is no such process. A pid the system has given to another program since
 * has another start, so a lock names its run by both. Write the same local mark an older engine
 * checks on a rollback. For the actual instant, read and parse in UTC.
 */
export function processStartedAt(pid: number, zone?: "UTC"): number | undefined {
  try {
    const said = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin", TZ: zone },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    }).trim();
    const at = Date.parse(zone ? `${said} UTC` : said);
    return Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the lock at `lock` is, and whether the run that made it is gone: its pid not there, not a
 * pid, a pid that is another process's now (it started after the lock), or older than
 * `LOCK_STALE_MS`. `startedAt`: when the process started, from the system or the lock.
 * Undefined for none, or one that is not a file of ours.
 */
export function lookAtLock(
  lock: string,
): { found: Stats; gone: boolean; startedAt: number | undefined } | undefined {
  let fd: number;
  try {
    fd = openSync(lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  let found: Stats;
  let said = "";
  try {
    found = fstatSync(fd);
    if (found.size <= 48) said = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const named = /^(\d{1,10})(?: (\d{1,16}))?\n$/.exec(said);
  const pid = named === null ? 0 : Number(named[1]);
  const startedAt = named?.[2] === undefined ? undefined : Number(named[2]);
  const now = startedAt === undefined || pid < 2 ? undefined : processStartedAt(pid, "UTC");
  // The lock's time can be in another zone. A new holder of this pid started after the lock.
  const reused = now !== undefined && now > found.mtimeMs + 2_000;
  const gone = Date.now() - found.mtimeMs > LOCK_STALE_MS || pid < 2 || !alive(pid) || reused;
  return { found, gone, startedAt: now ?? startedAt };
}

/**
 * The live run that holds the update lock of `root`, with when its program started if known,
 * to about two seconds; undefined for none. Only looked at: it is never taken or moved.
 */
export function updateRunning(root: string): { startedAt: number | undefined } | undefined {
  try {
    const looked = lookAtLock(join(root, UPDATE_LOCK));
    return looked?.gone === false ? { startedAt: looked.startedAt } : undefined;
  } catch {
    return undefined;
  }
}
