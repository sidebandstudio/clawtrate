// A start that migrates its record, as the desktop app's engine starts it: no control socket, the
// copy made first (record-switch.ts). The note it keeps of the start is written beside its place,
// flushed, then renamed into it. Windows flushes only a file opened to write and refuses one opened
// to read alone (`EPERM`), so a flush through a read-only handle failed every such start there,
// after the copy and before the migration: the app said it couldn't start, every time. The calls
// are recorded as they happen, each still made, so the check fails on every system, and Windows'
// refusal is played on every system too. A flush that fails, of the copy or of the note, holds the
// record as it was before the migration (`no-copy`), and the next start that can write both finishes.
import { mkdirSync, readdirSync } from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { latestCopy } from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  markOpened,
  MAX_FAILED_STARTS,
  OPENED_KEY,
  openedFor,
  openForStart,
  readAttempt,
} from "../src/record-switch.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { BEFORE_LAST_MIGRATION } from "./helpers.ts";
import { manualClock, SECRET } from "./socket.ts";

const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;
const BEFORE = SCHEMA_VERSION - 1;
const UNREAD = (home: string) => `Clawtrate couldn't read or write a file in ${home}.`;

type Call =
  | { kind: "flush"; path: string; writable: boolean; ok: boolean }
  | { kind: "close"; path: string }
  | { kind: "rename"; from: string; to: string };

/** Whether `flags` open a file to write. */
function writes(flags: unknown): boolean {
  if (typeof flags === "number") {
    return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0;
  }
  return typeof flags === "string" && /[wa+]/.test(flags);
}

/**
 * Records each flush, with whether its handle was opened to write and whether it was done, each
 * close and each rename, for the rest of the test. Every call is still made as it was; a flush
 * `refuses` gives a code for is made, then throws it: `EIO` as a disk that can't write the file, or
 * `EPERM` as Windows refuses a handle opened only to read, a folder's included.
 */
function recordCalls(
  refuses: (name: string, readOnly: boolean) => string | undefined = () => undefined,
): Call[] {
  const calls: Call[] = [];
  const opened = new Map<number, { path: string; writable: boolean }>();
  const real = {
    openSync: fs.openSync,
    fsyncSync: fs.fsyncSync,
    closeSync: fs.closeSync,
    renameSync: fs.renameSync,
  };
  fs.openSync = (...args: Parameters<typeof fs.openSync>) => {
    const fd = real.openSync(...args);
    const [path, flags] = args;
    opened.set(fd, { path: String(path), writable: writes(flags ?? "r") });
    return fd;
  };
  fs.fsyncSync = (fd) => {
    const file = opened.get(fd) ?? { path: "", writable: false };
    try {
      real.fsyncSync(fd);
      const code = refuses(basename(file.path), !file.writable);
      if (code !== undefined) throw Object.assign(new Error(`${code}: fsync`), { code });
    } catch (error) {
      calls.push({ kind: "flush", ...file, ok: false });
      throw error;
    }
    calls.push({ kind: "flush", ...file, ok: true });
  };
  fs.closeSync = (fd) => {
    real.closeSync(fd);
    const file = opened.get(fd);
    opened.delete(fd);
    if (file !== undefined) calls.push({ kind: "close", path: file.path });
  };
  fs.renameSync = (from, to) => {
    real.renameSync(from, to);
    calls.push({ kind: "rename", from: String(from), to: String(to) });
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  });
  return calls;
}

/**
 * For each rename onto `target`: the last flush of the file renamed before it, and whether that
 * file was closed between the flush and the rename.
 */
function flushesBefore(calls: readonly Call[], target: string) {
  return calls.flatMap((call, at) => {
    if (call.kind !== "rename" || call.to !== target) return [];
    const before = calls.slice(0, at);
    const flushAt = before.findLastIndex(
      (each) => each.kind === "flush" && each.path === call.from,
    );
    const flush = before[flushAt] as Extract<Call, { kind: "flush" }> | undefined;
    const closed = before
      .slice(flushAt + 1)
      .some((each) => each.kind === "close" && each.path === call.from);
    return [{ writable: flush?.writable ?? false, ok: flush?.ok ?? false, closed }];
  });
}

/** A home whose record is from the release before the last migration, opened to apps there. */
function oldHome(): { home: string; record: string } {
  const home = join(tempDir("migrating-start-"), "h");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const record = join(home, "record.sqlite");
  openDatabase(record).close();
  const db = new DatabaseSync(record);
  db.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
    INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');
    INSERT OR REPLACE INTO settings (id, turn_limit_minutes) VALUES (1, 7);`);
  db.close();
  return { home, record };
}

/** The record's schema and the schema it was last opened to apps at. */
function readRecord(record: string): { schema: number; mark: number } {
  const db = new DatabaseSync(record, { readOnly: true });
  try {
    const said = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    return { schema: Number(said?.value), mark: openedFor(db) };
  } finally {
    db.close();
  }
}

/** Starts the engine as the app does, on the home's record, and lets it commit at once. */
async function startAndClose(home: string): Promise<void> {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    version: "2.0.0",
    clock: manualClock(),
    closedMs: 0,
  });
  await engine.close();
}

/** Files of the copies' own in `home`: copies, their private names and files being written. */
const ownFiles = (home: string) =>
  readdirSync(home)
    .filter((name) => /^(?:\.record-cop|record\.before-schema-)/.test(name))
    .sort();

describe("a start that migrates its record, as the app's engine starts", () => {
  it("writes its note of the start flushed through a handle that can write, and opens on the record migrated", async () => {
    const { home, record } = oldHome();
    const calls = recordCalls();
    await startAndClose(home);
    const notes = flushesBefore(calls, join(home, ATTEMPT_FILE));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toEqual({ writable: true, ok: true, closed: true });
    // Committed: the note is gone, the record migrated and marked, the copy from before kept.
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    expect(latestCopy(home)?.name).toMatch(
      new RegExp(String.raw`^record\.before-schema-${BEFORE}\.`),
    );
  });

  it("puts its copy back after three starts that ended, and a restart migrates and commits, where a flush through a handle opened only to read is refused, as on Windows", async () => {
    const { home, record } = oldHome();
    const calls = recordCalls((_, readOnly) => (readOnly ? "EPERM" : undefined));
    for (let now = 1; now <= MAX_FAILED_STARTS + 1; now += 1) {
      const opened = openForStart(home, { version: "2.0.0", now });
      opened.db.close();
      opened.lock.release();
      expect(opened.mode).toBe(now <= MAX_FAILED_STARTS ? "closed" : "held");
    }
    // The fourth put the copy back: the record as it was.
    expect(readRecord(record)).toEqual({ schema: BEFORE, mark: BEFORE });
    expect(readAttempt(home)).toMatchObject({ failures: MAX_FAILED_STARTS, held: true });
    await startAndClose(home);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    const db = new DatabaseSync(record, { readOnly: true });
    try {
      expect(db.prepare("SELECT turn_limit_minutes AS m FROM settings").get()?.m).toBe(7);
    } finally {
      db.close();
    }
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    // Only the home folder's flushes were refused, and passed over: every file's was made.
    const refused = calls.flatMap((call) => (call.kind === "flush" && !call.ok ? [call.path] : []));
    expect([...new Set(refused)]).toEqual([home]);
  });

  it("holds the record as it was when its copy can't be flushed, keeps no file of the copy's, and the next start migrates", async () => {
    const { home, record } = oldHome();
    let failing = true;
    recordCalls((name) =>
      failing && /^\.record-copy-[0-9a-f]{12}$/.test(name) ? "EIO" : undefined,
    );
    const first = openForStart(home, { version: "2.0.0", now: 1 });
    try {
      expect(first).toMatchObject({
        mode: "held",
        why: "no-copy",
        detail: UNREAD(home),
        schema: BEFORE,
      });
    } finally {
      first.db.close();
      first.lock.release();
    }
    expect(readRecord(record)).toEqual({ schema: BEFORE, mark: BEFORE });
    expect(ownFiles(home)).toEqual([]);
    expect(readAttempt(home)).toBeUndefined();
    failing = false;
    await startAndClose(home);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    expect(ownFiles(home)).toEqual([
      expect.stringMatching(/^\.record-copy-id-[0-9a-f]{12}$/),
      latestCopy(home)!.name,
    ]);
  });

  it("holds the record as it was, start after start, while its note can't be flushed, leaves no part of the note, and the next start migrates", async () => {
    const { home, record } = oldHome();
    let failing = true;
    recordCalls((name) => (failing && name.startsWith(`${ATTEMPT_FILE}.`) ? "EIO" : undefined));
    const notes = () => readdirSync(home).filter((name) => name.startsWith(ATTEMPT_FILE));
    // Each start, the note refused again: held, as one whose copy can't be made, never migrated.
    for (const now of [1, 2]) {
      const held = openForStart(home, { version: "2.0.0", now });
      try {
        expect(held).toMatchObject({
          mode: "held",
          why: "no-copy",
          detail: UNREAD(home),
          schema: BEFORE,
        });
      } finally {
        held.db.close();
        held.lock.release();
      }
      expect(readRecord(record)).toEqual({ schema: BEFORE, mark: BEFORE });
      expect(notes()).toEqual([]);
      expect(readAttempt(home)).toBeUndefined();
    }
    const first = latestCopy(home)!.name;
    failing = false;
    await startAndClose(home);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    // The copy the held start made gives way to the one the start that migrated made.
    expect(latestCopy(home)!.name).not.toBe(first);
    expect(ownFiles(home)).toEqual([
      expect.stringMatching(/^\.record-copy-id-[0-9a-f]{12}$/),
      latestCopy(home)!.name,
    ]);
    expect(notes()).toEqual([]);
  });

  it("#312: whose migration is not committed, and whose note can't be flushed, lets go of the record, and the next start in this process opens", async () => {
    const { home, record } = oldHome();
    const first = openForStart(home, { version: "2.0.0", now: 1 });
    first.db.close();
    first.lock.release();
    const left = readAttempt(home);
    let failing = true;
    recordCalls((name) => (failing && name.startsWith(`${ATTEMPT_FILE}.`) ? "EIO" : undefined));
    const held = openForStart(home, { version: "2.0.0", now: 2 });
    held.db.close();
    held.lock.release();
    expect(held).toMatchObject({ mode: "held", why: "blocked", detail: UNREAD(home) });
    // As it was: migrated and not committed, its note and its copy kept.
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: BEFORE });
    expect(readAttempt(home)).toEqual(left);
    expect(latestCopy(home)?.name).toBe(left?.copy);
    failing = false;
    await startAndClose(home);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
  });

  it("#312: whose record is open to apps already, and whose old note can't be removed, opens all the same, and the next start in this process removes it", () => {
    const { home, record } = oldHome();
    const first = openForStart(home, { version: "2.0.0", now: 1 });
    // Committed, and ended before it cleared its note.
    markOpened(first.db, SCHEMA_VERSION);
    first.db.close();
    first.lock.release();
    const { rmSync } = fs;
    onTestFinished(() => {
      fs.rmSync = rmSync;
      syncBuiltinESMExports();
    });
    // As on Windows while another program holds the note open.
    fs.rmSync = (path, options) => {
      if (basename(String(path)) === ATTEMPT_FILE)
        throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      rmSync(path, options);
    };
    syncBuiltinESMExports();
    const open = openForStart(home, { version: "2.0.0", now: 2 });
    open.db.close();
    open.lock.release();
    expect(open.mode).toBe("open");
    expect(readAttempt(home)).toBeDefined();
    fs.rmSync = rmSync;
    syncBuiltinESMExports();
    const next = openForStart(home, { version: "2.0.0", now: 3 });
    next.db.close();
    next.lock.release();
    expect(next.mode).toBe("open");
    expect(readAttempt(home)).toBeUndefined();
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
  });

  it("#312: again after a hold, and whose note can't be flushed, holds the record as it was, and the next start migrates", async () => {
    const { home, record } = oldHome();
    for (let now = 1; now <= MAX_FAILED_STARTS + 1; now += 1) {
      const opened = openForStart(home, { version: "2.0.0", now });
      opened.db.close();
      opened.lock.release();
    }
    const left = readAttempt(home);
    expect(left).toMatchObject({ failures: MAX_FAILED_STARTS, held: true });
    let failing = true;
    recordCalls((name) => (failing && name.startsWith(`${ATTEMPT_FILE}.`) ? "EIO" : undefined));
    for (const now of [5, 6]) {
      const held = openForStart(home, { version: "2.0.0", now });
      held.db.close();
      held.lock.release();
      expect(held).toMatchObject({
        mode: "held",
        why: "blocked",
        detail: UNREAD(home),
        schema: BEFORE,
      });
      expect(readRecord(record)).toEqual({ schema: BEFORE, mark: BEFORE });
      expect(readAttempt(home)).toEqual(left);
    }
    failing = false;
    await startAndClose(home);
    expect(readRecord(record)).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION });
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
  });
});
