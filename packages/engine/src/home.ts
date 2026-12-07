// The engine's home: its record, its bots' folders and the lock that keeps one engine in it.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { TurnClock } from "./turns/runner.ts";

export const LOCK_FILE = "engine.lock";
/** The running engine writes the time into its lock this often. */
export const LOCK_HEARTBEAT_MS = 5000;
/**
 * A lock whose last heartbeat is older than this is stale: its engine is gone, and the lock is
 * taken over. Six heartbeats missed in a row, so a busy engine that is a little late keeps its home.
 * No process is signalled to find out.
 */
export const LOCK_STALE_MS = 6 * LOCK_HEARTBEAT_MS;

export class HomeInUseError extends Error {
  constructor(home: string) {
    super(`Another engine is running in ${home}.`);
    this.name = "HomeInUseError";
  }
}

export interface EngineHome {
  readonly recordPath: string;
  readonly botsRoot: string;
  /** Stops the heartbeat and removes the lock, if it is still this engine's. */
  release(): void;
}

interface Lock {
  pid: number;
  startedAt: number;
  /** When the engine last said it was alive. */
  beat: number;
  /** Tells this engine's lock from one that took it over. */
  token: string;
}

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/** When the lock's engine last said it was alive; a lock cut short is as old as its file. */
function lastBeat(path: string, text: string): number {
  try {
    const { beat } = JSON.parse(text) as Partial<Lock>;
    if (typeof beat === "number" && Number.isFinite(beat)) return beat;
  } catch {
    // Written only in part: the file's own time stands in.
  }
  return statSync(path).mtimeMs;
}

/** Writes a new lock, or answers false when there is one already. */
function createLock(path: string, lock: Lock): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify(lock));
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Moves a stale lock out of the way; false when what it moved had changed since it was read. */
function removeStale(path: string, seen: string): boolean {
  const aside = `${path}.${randomUUID()}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
  if (readText(aside) === seen) {
    unlinkSync(aside);
    return true;
  }
  // Another engine took the home over in between: its lock goes back, unless a third came.
  try {
    linkSync(aside, path);
  } catch {
    // The home has a lock again either way.
  }
  unlinkSync(aside);
  return false;
}

/** Makes the home when it is missing and takes its lock, or refuses while another engine holds it. */
export function openHome(home: string, clock: TurnClock): EngineHome {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true, mode: 0o700 });
  const path = join(home, LOCK_FILE);
  const lock: Lock = {
    pid: process.pid,
    startedAt: clock.now(),
    beat: clock.now(),
    token: randomUUID(),
  };
  for (;;) {
    if (createLock(path, lock)) break;
    const seen = readText(path);
    if (seen === undefined) continue;
    if (clock.now() - lastBeat(path, seen) <= LOCK_STALE_MS) throw new HomeInUseError(home);
    if (!removeStale(path, seen)) throw new HomeInUseError(home);
  }

  const ours = (): boolean => {
    try {
      return (JSON.parse(readText(path) ?? "null") as Lock | null)?.token === lock.token;
    } catch {
      return false;
    }
  };
  let cancel: (() => void) | undefined;
  const heartbeat = (): void => {
    // A lock taken over is left to the engine that took it.
    if (!ours()) return;
    try {
      writeFileSync(path, JSON.stringify({ ...lock, beat: clock.now() }), { mode: 0o600 });
    } catch {
      // Tried again at the next beat.
    }
    cancel = clock.after(LOCK_HEARTBEAT_MS, heartbeat);
  };
  cancel = clock.after(LOCK_HEARTBEAT_MS, heartbeat);

  let released = false;
  return {
    recordPath: join(home, "record.sqlite"),
    botsRoot,
    release() {
      if (released) return;
      released = true;
      cancel?.();
      if (ours()) unlinkSync(path);
    },
  };
}
