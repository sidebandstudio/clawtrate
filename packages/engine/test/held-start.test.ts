// An engine that finds its record to migrate (record-switch.ts): it copies it under the home's
// lock, migrates it, stays closed to every app with only its status answered, and opens once it
// has stayed up five seconds on one start, writing the mark first. A failure it catches before
// then puts the record back; three in a row hold it closed. The version an update came from puts
// the copy back only while the record has never been opened to apps.
import fs, {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  rmSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer, connect as connectTcp } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askControl, type ControlAnswer } from "../src/control.ts";
import { HomeInUseError } from "../src/home.ts";
import {
  copyRecord,
  EXPIRED_LOOK_MS,
  isOwnCopy,
  KEPT_MS,
  keptUntil,
  removeCopies,
  removeExpired,
  restoreSeam,
  schemaOf,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  backFromNewer,
  CLOSED_MS,
  HOME_LOCK,
  markOpened,
  MAX_FAILED_STARTS,
  NewerVersionError,
  OPENED_KEY,
  openedFor,
  readAttempt,
  openForStart,
  readSwitch,
  restoreOwn,
  retireAtCommit,
  takeHomeLock,
  writeAttempt,
  writeSwitch,
  type Attempt,
  type StartOpen,
} from "../src/record-switch.ts";
import { openDatabase, RecordTooNewError, SCHEMA_VERSION } from "../src/schema.ts";
import { runStatus } from "../src/serve.ts";
import {
  EngineHeldError,
  PortTakenError,
  startEngine,
  type StartEngineOptions,
} from "../src/start.ts";
import { sendBack } from "../src/update.ts";
import { killedAt, WAIT_MS } from "./held-start-kill.ts";
import { BEFORE_LAST_MIGRATION, othersKept } from "./helpers.ts";
import { freePort, manualClock, owner, SECRET } from "./socket.ts";

const BEFORE = SCHEMA_VERSION - 1;
const platform = process.platform;

/** Every row of every table, each table's sorted. */
function rowsAt(path: string): Record<string, string[]> {
  const db = new DatabaseSync(path);
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row.name));
    return Object.fromEntries(
      tables.map((table) => [
        table,
        db
          .prepare(`SELECT * FROM "${table}"`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    );
  } finally {
    db.close();
  }
}

const schemaAt = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value);
  } finally {
    db.close();
  }
};

const markAt = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return openedFor(db);
  } finally {
    db.close();
  }
};

/** A home whose record is from the release before the last migration, opened to apps there. */
function oldHome(): { home: string; record: string; before: Record<string, string[]> } {
  const home = join(tempDir("held-"), "h");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const record = join(home, "record.sqlite");
  writeFileSync(record, "", { mode: 0o600 });
  openDatabase(record).close();
  const db = new DatabaseSync(record);
  db.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
    INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');`);
  db.close();
  return { home, record, before: rowsAt(record) };
}

const options = (home: string, more: Partial<StartEngineOptions> = {}): StartEngineOptions => ({
  home,
  ownerSecret: SECRET,
  agents: new Map(),
  env: {},
  version: "2.0.0",
  control: { platform },
  ...more,
});

/** A port held to, as `serve` holds to its own: another program on it fails the start. */
const heldTo = (port: number) => ({
  fixedPort: { fallback: port, free: () => Promise.resolve(true) },
});

const status = (home: string): Promise<ControlAnswer> =>
  askControl(home, { request: "status" }, platform).catch(() => ({ ok: false, reason: "none" }));

/** Asks the home's control socket until its status has `reason`, which comes after IO, not time. */
async function until(home: string, reason: string): Promise<ControlAnswer> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const said = await status(home);
    if (!said.ok && said.reason === reason) return said;
    if (Date.now() > end)
      throw new Error(`No status of ${reason} in ${WAIT_MS} ms: ${JSON.stringify(said)}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Whether a connection to `port` is ended by the other side with nothing said. */
const refused = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connectTcp(port, "127.0.0.1");
    let said = false;
    socket.on("data", () => (said = true));
    socket.on("error", () => resolve(true));
    socket.on("close", () => resolve(!said));
  });

/** The start of an older version, under the home's lock as every start holds it. */
function backAt(home: string, options: StartOpen): "restored" {
  const lock = takeHomeLock(home);
  try {
    return backFromNewer(home, options, lock);
  } finally {
    lock.release();
  }
}

describe("a start that migrates", () => {
  it("stays closed with only its status answered, and opens five seconds on with the mark", async () => {
    const { home, record } = oldHome();
    const clock = manualClock();
    const port = await freePort();
    let opened = false;
    const starting = startEngine(options(home, { clock, port })).then((engine) => {
      opened = true;
      onTestFinished(() => engine.close());
      return engine;
    });
    expect(await until(home, "settling")).toMatchObject({
      ok: false,
      reason: "settling",
      version: "2.0.0",
      schema: SCHEMA_VERSION,
    });
    // Nothing but its status: no code is made, sharing and the tunnel are left alone.
    for (const request of [
      { request: "code", host: null },
      { request: "sharing-off" },
      { request: "tunnel-on" },
      { request: "lan-on" },
    ] as const) {
      expect(await askControl(home, request, platform)).toEqual({ ok: false, reason: "starting" });
    }
    // Its port is bound, and every app is turned away.
    expect(await refused(port)).toBe(true);
    const attempt = readAttempt(home)!;
    expect(attempt).toMatchObject({
      version: "2.0.0",
      from: BEFORE,
      to: SCHEMA_VERSION,
      failures: 1,
    });
    expect(isOwnCopy(home, attempt.copy)).toBe(true);
    clock.advance(CLOSED_MS - 1);
    expect((await status(home)).reason).toBe("settling");
    expect(opened).toBe(false);
    clock.advance(1);
    const engine = await starting;
    const me = await owner(engine.port);
    me.socket.close();
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    await engine.close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
    expect(schemaAt(record)).toBe(SCHEMA_VERSION);
  });

  it("puts the record back when its start fails in a way it catches, and three in a row hold it", async () => {
    const { home, record, before } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as { port: number };
    for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1) {
      await expect(
        startEngine(options(home, { clock: manualClock(), ...heldTo(port) })),
      ).rejects.toThrow(PortTakenError);
      expect(rowsAt(record)).toEqual(before);
      expect(readAttempt(home)).toMatchObject({
        failures: failure,
        reason: expect.stringContaining(`${port}`),
      });
    }
    await new Promise<void>((resolve) => taken.close(() => resolve()));
    // The fourth start migrates nothing and stays closed, saying why.
    const held = await startEngine(options(home, { clock: manualClock(), ...heldTo(port) }));
    onTestFinished(() => held.close());
    expect(held.port).toBe(0);
    expect(await status(home)).toMatchObject({
      ok: false,
      reason: "held",
      why: "failing",
      version: "2.0.0",
      failures: MAX_FAILED_STARTS,
      schema: BEFORE,
      reads: SCHEMA_VERSION,
      detail: expect.stringContaining(`${port}`),
    });
    expect(await askControl(home, { request: "code", host: null }, platform)).toEqual({
      ok: false,
      reason: "starting",
    });
    expect(await refused(port)).toBe(true);
    // `status` says why, to a person and as JSON.
    const out: string[] = [];
    const stdout = new Writable({
      write: (chunk: Buffer, _encoding, done) => (out.push(chunk.toString("utf8")), done()),
    });
    const asked = { argv: ["--home", home], personHome: home, platform, stdout };
    expect(await runStatus(asked)).toBe(1);
    const reason = (await status(home)).detail as string;
    expect(out.join("")).toBe(
      // Started by hand, not by its service: no command restarts it, so none is said.
      `The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed and has left its record as it was before the update. The last failure: ${reason} To go back to the version before, run \`clawtrate-engine update --back\`.\n`,
    );
    out.length = 0;
    expect(await runStatus({ ...asked, argv: [...asked.argv, "--json"] })).toBe(1);
    expect(JSON.parse(out.join(""))).toEqual({
      running: false,
      home,
      held: {
        why: "failing",
        version: "2.0.0",
        failures: MAX_FAILED_STARTS,
        schema: BEFORE,
        reads: SCHEMA_VERSION,
        detail: reason,
        service: false,
      },
      lastUpdate: null,
    });
    await held.close();
    expect(rowsAt(record)).toEqual(before);
    // Its service restarting it, as `service install` does, tries again: the port free now, it
    // migrates, stays closed, and opens.
    const clock = manualClock();
    const again = startEngine(options(home, { clock, ...heldTo(port), runsOnItsOwn: true }));
    await until(home, "settling");
    expect((await status(home)).reason).toBe("settling");
    out.length = 0;
    expect(await runStatus(asked)).toBe(1);
    expect(out.join("")).toBe(
      "The engine 2.0.0 is starting. It has changed its record for the new version and opens to apps in a few seconds.\n",
    );
    clock.advance(CLOSED_MS);
    const opened = await again;
    await opened.close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
  });

  it("held when run by its service, says the command that makes it try again", async () => {
    const { home } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1) {
      await expect(
        startEngine(options(home, { clock: manualClock(), ...heldTo(port), runsOnItsOwn: true })),
      ).rejects.toThrow(PortTakenError);
    }
    const held = await startEngine(
      options(home, { clock: manualClock(), ...heldTo(port), runsOnItsOwn: true }),
    );
    onTestFinished(() => held.close());
    const out: string[] = [];
    const stdout = new Writable({
      write: (chunk: Buffer, _encoding, done) => (out.push(chunk.toString("utf8")), done()),
    });
    expect(await runStatus({ argv: ["--home", home], personHome: home, platform, stdout })).toBe(1);
    const reason = (await status(home)).detail as string;
    expect(out.join("")).toBe(
      `The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed and has left its record as it was before the update. The last failure: ${reason} To try again once the cause is fixed, run \`clawtrate-engine service install\`. To go back to the version before, run \`clawtrate-engine update --back\`.\n`,
    );
  });

  it("puts the record back when it is stopped while closed", async () => {
    const { home, record, before } = oldHome();
    const stop = new AbortController();
    const starting = startEngine(options(home, { clock: manualClock(), stop: stop.signal }));
    await until(home, "settling");
    stop.abort();
    await expect(starting).rejects.toThrow("stopped before it opened");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#4850: copies the record and notes its attempt on Windows too", () => {
    const { home } = oldHome();
    const opened = openForStart(home, { version: "2.0.0", now: 1 });
    opened.db.close();
    opened.lock.release();
    expect(opened.mode).toBe("closed");
    expect(readAttempt(home)).toMatchObject({ from: BEFORE, to: SCHEMA_VERSION, failures: 1 });
  });

  it("opens a record with nothing to migrate at once, and marks it", async () => {
    const home = join(tempDir("held-"), "h");
    const engine = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => engine.close());
    await engine.close();
    expect(markAt(join(home, "record.sqlite"))).toBe(SCHEMA_VERSION);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
  });
});

describe("a port only suggested", () => {
  it("gives way to a free one when it is taken, and counts no failure", async () => {
    const { home, record } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    const clock = manualClock();
    const starting = startEngine(options(home, { clock, port }));
    await until(home, "settling");
    expect(readAttempt(home)?.failures).toBe(1);
    clock.advance(CLOSED_MS);
    const engine = await starting;
    onTestFinished(() => engine.close());
    expect(engine.port).not.toBe(port);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    await engine.close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
  });
});

describe("a start killed before it opened", () => {
  it("is started again on the copy from before its first migration, and only that start's record may be put back", async () => {
    const { home, record, before } = oldHome();
    await killedAt(home, "settling");
    const first = readAttempt(home)!;
    expect(schemaAt(record)).toBe(SCHEMA_VERSION);
    expect(markAt(record)).toBe(BEFORE);
    // The version it came from puts the copy back: the record was never opened to apps.
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    expect(backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
    expect(readSwitch(home)).toBeUndefined();
    expect(first.failures).toBe(1);
  });

  it("starts again closed on the same copy, never one of the migrated record", async () => {
    const { home, record } = oldHome();
    await killedAt(home, "settling");
    const first = readAttempt(home)!;
    const clock = manualClock();
    const starting = startEngine(options(home, { clock }));
    await until(home, "settling");
    expect(readAttempt(home)).toEqual({ ...first, failures: 2 });
    clock.advance(CLOSED_MS);
    const engine = await starting;
    await engine.close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
  });
});

describe("a start killed just after its mark", () => {
  it("is never put back: the version it came from refuses, or points current at it", async () => {
    const { home, record } = oldHome();
    await killedAt(home, "marked");
    expect(markAt(record)).toBe(SCHEMA_VERSION);
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    const rows = rowsAt(record);
    expect(() => backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toThrow(
      RecordTooNewError,
    );
    // With the program's folders, `current` goes to the version that reads it, and both stay.
    const root = join(tempDir("held-root-"), "program");
    mkdirSync(join(root, "1.0.0"), { recursive: true });
    mkdirSync(join(root, "2.0.0"));
    symlinkSync("1.0.0", join(root, "current"));
    expect(() => backAt(home, { version: "1.0.0", now: 1, reads: BEFORE, root })).toThrow(
      NewerVersionError,
    );
    expect(readlinkSync(join(root, "current"))).toBe("2.0.0");
    expect(readlinkSync(join(root, "previous"))).toBe("1.0.0");
    expect(readdirSync(root).sort()).toEqual(["1.0.0", "2.0.0", "current", "previous"]);
    expect(readSwitch(home)).toMatchObject({ from: "1.0.0", to: "2.0.0" });
    expect(rowsAt(record)).toEqual(rows);
    // The newer version, started next, opens it and retires its switch.
    const engine = await startEngine(options(home, { clock: manualClock() }));
    await engine.close();
    expect(readSwitch(home)).toBeUndefined();
  });
});

describe("the switch file", () => {
  it("is retired by the version it came from when nothing changed, and another switch never", async () => {
    for (const [from, to, retired] of [
      ["2.0.0", "3.0.0", true],
      ["8.0.0", "9.0.0", false],
    ] as const) {
      const home = join(tempDir("held-"), "h");
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeSwitch({ from, to, kept: undefined, home, schema: SCHEMA_VERSION });
      const engine = await startEngine(options(home, { clock: manualClock() }));
      await engine.close();
      expect(readSwitch(home) === undefined).toBe(retired);
    }
  });
});

describe("the mark", () => {
  it("is meta.opened_for_schema, read as it is from a record of any later schema", () => {
    expect(OPENED_KEY).toBe("opened_for_schema");
    const path = join(tempDir("held-mark-"), "record.sqlite");
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta VALUES ('schema_version', '${SCHEMA_VERSION + 9}');`);
    expect(openedFor(db)).toBe(0);
    db.exec(`INSERT INTO meta VALUES ('opened_for_schema', '${SCHEMA_VERSION + 9}');`);
    expect(openedFor(db)).toBe(SCHEMA_VERSION + 9);
    db.close();
    expect(JSON.parse(readFileSync(path).length > 0 ? "{}" : "{}")).toEqual({});
    expect(WRITTEN_FILE).toBe("record-copies.json");
  });
});

describe("putting a copy back, against everything else in the home", () => {
  it("holds the home's lock through the record's replacement: a start in between is refused, and the record comes back whole", async () => {
    const { home, record, before } = oldHome();
    await killedAt(home, "settling");
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    let between: unknown;
    restoreSeam.beforeReplace = () => {
      try {
        // A start of the newer version, just before the record is replaced.
        const opened = openForStart(home, { version: "2.0.0", now: 1 });
        opened.db.close();
        opened.lock.release();
      } catch (error) {
        between = error;
      }
    };
    onTestFinished(() => (restoreSeam.beforeReplace = undefined));
    expect(backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toBe("restored");
    expect(between).toBeInstanceOf(HomeInUseError);
    expect(rowsAt(record)).toEqual(before);
  });

  it("refuses to put back a copy once the record is marked, from any path, even a start's own", async () => {
    const { home, record } = oldHome();
    await killedAt(home, "settling");
    const made = readAttempt(home)!;
    const db = new DatabaseSync(record);
    db.exec(
      `INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${SCHEMA_VERSION}')`,
    );
    db.close();
    const rows = rowsAt(record);
    const lock = takeHomeLock(home);
    try {
      expect(() => restoreOwn(home, made, SCHEMA_VERSION, 1)).toThrow("never put back");
    } finally {
      lock.release();
    }
    expect(rowsAt(record)).toEqual(rows);
  });

  it("never touches a write-ahead or shared-memory file someone put beside the copy", async () => {
    const { home, record, before } = oldHome();
    await killedAt(home, "settling");
    const made = readAttempt(home)!;
    for (const suffix of ["-wal", "-shm"])
      writeFileSync(join(home, `${made.copy}${suffix}`), "theirs");
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    expect(backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
    for (const suffix of ["-wal", "-shm"]) {
      expect(readFileSync(join(home, `${made.copy}${suffix}`), "utf8")).toBe("theirs");
    }
  });

  it("refuses a copy put in place of the one made, the same bytes or another record of its length, and keeps the one made for a retry", async () => {
    for (const replacement of ["the same bytes", "another record of the same length"] as const) {
      const { home, record, before } = oldHome();
      await killedAt(home, "settling");
      const made = readAttempt(home)!;
      expect(made.copyLink).toMatch(/^\.record-copy-id-[0-9a-f]{12}$/);
      const copy = join(home, made.copy);
      const bytes = readFileSync(copy);
      const original = lstatSync(copy).ino;
      // Another file under the copy's name, made just after the name was freed. The copy's file
      // lives on under its private name, so the system can't give the new file its inode.
      let other = bytes;
      if (replacement !== "the same bytes") {
        const scratch = join(tempDir("held-other-"), "other.sqlite");
        writeFileSync(scratch, bytes, { mode: 0o600 });
        const db = new DatabaseSync(scratch);
        db.exec(
          "UPDATE meta SET value = 'ffffffff-ffff-4fff-bfff-ffffffffffff' WHERE key = 'engine_id'",
        );
        db.close();
        other = readFileSync(scratch);
        expect(other.length).toBe(bytes.length);
        expect(other.equals(bytes)).toBe(false);
      }
      rmSync(copy);
      writeFileSync(copy, other, { mode: 0o600 });
      expect(lstatSync(copy).ino).not.toBe(original);
      writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
      const rows = rowsAt(record);
      expect(() => backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toThrow(
        RecordTooNewError,
      );
      expect(rowsAt(record)).toEqual(rows);
      // The file made is untouched under its private name: put back under its own, the next
      // restore finds it and uses it.
      expect(lstatSync(join(home, made.copyLink!)).ino).toBe(original);
      rmSync(copy);
      linkSync(join(home, made.copyLink!), copy);
      expect(backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toBe("restored");
      expect(rowsAt(record)).toEqual(before);
      // Both of its names go with it: nothing of it is left in the home.
      expect(readdirSync(home).filter((name) => name.startsWith(".record-copy-id-"))).toEqual([]);
      expect(existsSync(copy)).toBe(false);
    }
  });

  it("is done by a protected older version with no switch, when the newer one never opened", async () => {
    // As after an update by a release before the switch file: only the newer version's own note.
    const { home, record, before } = oldHome();
    await killedAt(home, "settling");
    expect(readSwitch(home)).toBeUndefined();
    expect(backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
    expect(readAttempt(home)).toBeUndefined();
  });
});

describe("an update sending the engine back while the new version retires its switch", () => {
  for (const at of ["after it looked at the links", "just before it removes the switch"] as const) {
    it(`leaves the old version its way to the new one, paused ${at}`, () => {
      const base = tempDir("held-race-");
      const root = join(base, "program");
      const home = join(base, "home");
      mkdirSync(join(root, "1.0.0"), { recursive: true });
      mkdirSync(join(root, "2.0.0"));
      mkdirSync(home, { mode: 0o700 });
      symlinkSync("2.0.0", join(root, "current"));
      symlinkSync("1.0.0", join(root, "previous"));
      // 2.0.0 committed: the record is marked.
      const db = openDatabase(join(home, "record.sqlite"));
      markOpened(db, SCHEMA_VERSION);
      db.close();
      const pending = { from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE };
      writeSwitch(pending);
      // Another process, the update, sends the engine back right there, once, and ends.
      let sent = false;
      const send = () => {
        if (!sent) {
          sent = true;
          sendBack(root, pending);
        }
      };
      const { statSync, rmSync: remove } = fs;
      if (at === "after it looked at the links") {
        fs.statSync = ((path: string, ...rest: []) => {
          const found = statSync(path, ...rest);
          if (path === join(root, "2.0.0")) send();
          return found;
        }) as typeof fs.statSync;
      } else {
        fs.rmSync = (path, ...rest) => {
          if (path === join(home, SWITCH_FILE)) send();
          remove(path, ...rest);
        };
      }
      syncBuiltinESMExports();
      try {
        retireAtCommit(home, "2.0.0", root);
      } finally {
        fs.statSync = statSync;
        fs.rmSync = remove;
        syncBuiltinESMExports();
      }
      expect(sent).toBe(true);
      expect(readlinkSync(join(root, "current"))).toBe("1.0.0");
      // Its service starts 1.0.0, again and again: each start points current at 2.0.0 again.
      for (const now of [1, 2]) {
        expect(() => openForStart(home, { version: "1.0.0", reads: BEFORE, root, now })).toThrow(
          NewerVersionError,
        );
        expect(readlinkSync(join(root, "current"))).toBe("2.0.0");
        expect(readlinkSync(join(root, "previous"))).toBe("1.0.0");
      }
      const opened = openForStart(home, { version: "2.0.0", root, now: 3 });
      expect(opened.mode).toBe("open");
      expect(openedFor(opened.db)).toBe(SCHEMA_VERSION);
      opened.db.close();
      opened.lock.release();
    });
  }
});

describe("a restore that ended just after it replaced the record", () => {
  it("leaves the copy as it was made, never the record, and later starts and restores put it back", async () => {
    const { home, record, before } = oldHome();
    await killedAt(home, "settling");
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    const first = readAttempt(home)!;
    // The old version's restore ends right after its rename, before the copy's names go.
    restoreSeam.afterReplace = () => {
      throw new Error("ended");
    };
    onTestFinished(() => (restoreSeam.afterReplace = undefined));
    expect(() => backAt(home, { version: "1.0.0", now: 1, reads: BEFORE })).toThrow("ended");
    restoreSeam.afterReplace = undefined;
    expect(lstatSync(join(home, first.copy)).ino).not.toBe(lstatSync(record).ino);
    expect(schemaAt(record)).toBe(BEFORE);
    // 2.0.0 starts again, on a copy that is not the record.
    const again = openForStart(home, { version: "2.0.0", now: 2 });
    expect(again.mode).toBe("closed");
    const copy = (again as { attempt: Attempt }).attempt.copy;
    expect(lstatSync(join(home, copy)).ino).not.toBe(lstatSync(record).ino);
    const kept = new DatabaseSync(join(home, copy), { readOnly: true });
    expect(schemaOf(kept)).toBe(BEFORE);
    kept.close();
    // It ends before it commits; the old version puts its copy back.
    again.db.close();
    again.lock.release();
    expect(backAt(home, { version: "1.0.0", now: 3, reads: BEFORE })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
    // Starts of 2.0.0 that keep ending before they commit: the last holds it, put back as it was.
    let mode: string | undefined;
    for (let now = 4; now < 4 + MAX_FAILED_STARTS + 1; now += 1) {
      const opened = openForStart(home, { version: "2.0.0", now });
      mode = opened.mode;
      opened.db.close();
      opened.lock.release();
    }
    expect(mode).toBe("held");
    expect(rowsAt(record)).toEqual(before);
  });
});

/** 2.0.0 started `times` on `home`, each start ended before it committed, as one killed is. */
function endedStarts(home: string, times = MAX_FAILED_STARTS): Attempt {
  for (let now = 1; now <= times; now += 1) {
    const opened = openForStart(home, { version: "2.0.0", now });
    opened.db.close();
    opened.lock.release();
    expect(opened.mode).toBe("closed");
  }
  return readAttempt(home)!;
}

/** What `status` prints for `home`, and its JSON. */
async function statusSaid(home: string): Promise<{ words: string; json: { held?: object } }> {
  const said = async (...more: string[]) => {
    const out: string[] = [];
    const stdout = new Writable({
      write: (chunk: Buffer, _encoding, done) => (out.push(chunk.toString("utf8")), done()),
    });
    const argv = ["--home", home, ...more];
    expect(await runStatus({ argv, personHome: home, platform, stdout })).toBe(1);
    return out.join("");
  };
  return { words: await said(), json: JSON.parse(await said("--json")) as { held?: object } };
}

/** The files a copy and the list of them are, each with its bytes. */
const copyFiles = (home: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(home)
      .filter((name) => /^record\.(before|after)-|^\.record-cop|^record-copies/.test(name))
      .sort()
      .map((name) => [name, readFileSync(join(home, name)).toString("base64")]),
  );

describe("a start blocked during recovery", () => {
  function block(home: string, step: "read" | "write" | "remove" | "restore", code: string) {
    const { readFileSync, renameSync, rmSync, copyFileSync } = fs;
    const fail = () => {
      throw Object.assign(new Error("blocked"), { code });
    };
    fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => {
      if (step === "read" && args[0] === join(home, ATTEMPT_FILE)) fail();
      return readFileSync(...args);
    }) as typeof readFileSync;
    fs.renameSync = (from, to) => {
      if (step === "write" && to === join(home, ATTEMPT_FILE)) fail();
      renameSync(from, to);
    };
    fs.rmSync = (path, options) => {
      if (step === "remove" && path === join(home, ATTEMPT_FILE)) fail();
      rmSync(path, options);
    };
    fs.copyFileSync = (from, to, mode) => {
      if (step === "restore" && from === join(home, readAttempt(home)!.copy)) fail();
      copyFileSync(from, to, mode);
    };
    syncBuiltinESMExports();
    const release = () => {
      Object.assign(fs, { readFileSync, renameSync, rmSync, copyFileSync });
      syncBuiltinESMExports();
    };
    onTestFinished(release);
    return release;
  }

  it("#5672: a locked note keeps an unfinished migration closed until the next start can read it", () => {
    const { home, record } = oldHome();
    const made = endedStarts(home, 1);
    const release = block(home, "read", "EBUSY");
    expect(readAttempt(home)).toBeUndefined();
    const held = openForStart(home, { version: "2.0.0", now: 2 });
    held.db.close();
    held.lock.release();
    expect(markAt(record)).toBe(BEFORE);
    expect(held.mode).toBe("held");
    expect(held).toMatchObject({ why: "no-copy", detail: "note:EBUSY" });
    release();
    expect(readAttempt(home)).toEqual(made);
    expect(isOwnCopy(home, made.copy)).toBe(true);
    const next = openForStart(home, { version: "2.0.0", now: 3 });
    next.db.close();
    next.lock.release();
    expect(next).toMatchObject({ mode: "closed", attempt: { ...made, failures: 2 } });
  });

  for (const [times, code, cause] of [
    [1, "EBUSY", "another program"],
    [MAX_FAILED_STARTS, "ENOSPC", "free space"],
  ] as const) {
    it(`#5672: can't write the note after ${times} starts, says why and counts no new start`, async () => {
      const { home, record } = oldHome();
      const made = endedStarts(home, times);
      const release = block(home, "write", code);
      const held = await startEngine(options(home, { clock: manualClock() }));
      onTestFinished(() => held.close());
      const { words, json } = await statusSaid(home);
      expect(words.toLowerCase()).toContain(cause);
      expect(json.held).toMatchObject({
        why: "no-copy",
        detail: `note:${code}`,
        failures: times,
      });
      await held.close();
      expect(readAttempt(home)).toEqual(made);
      expect(markAt(record)).toBe(BEFORE);
      expect(schemaAt(record)).toBe(times === 1 ? SCHEMA_VERSION : BEFORE);
      release();
      const next = openForStart(home, { version: "2.0.0", now: 9 });
      next.db.close();
      next.lock.release();
      expect(next.mode).toBe(times === 1 ? "closed" : "held");
      if (times === 1) expect(readAttempt(home)?.copy).toBe(made.copy);
      else expect(readAttempt(home)?.held).toBe(true);
    });
  }

  for (const [code, cause] of [
    ["ENOSPC", "free space"],
    ["EACCES", "read the copy"],
  ] as const) {
    it(`#5672: a restore blocked by ${code} says why and tries the same copy again`, async () => {
      const { home, record, before } = oldHome();
      const made = endedStarts(home);
      const release = block(home, "restore", code);
      const held = await startEngine(options(home, { clock: manualClock() }));
      onTestFinished(() => held.close());
      const { words, json } = await statusSaid(home);
      expect(words).toContain(cause);
      expect(words).not.toContain("update --back");
      expect(json.held).toMatchObject({ why: "no-copy", detail: `restore:${code}` });
      await held.close();
      expect(readAttempt(home)).toEqual(made);
      expect(schemaAt(record)).toBe(SCHEMA_VERSION);
      expect(markAt(record)).toBe(BEFORE);
      release();
      const next = openForStart(home, { version: "2.0.0", now: 9 });
      next.db.close();
      next.lock.release();
      expect(next).toMatchObject({ mode: "held", why: "failing" });
      expect(rowsAt(record)).toEqual(before);
    });
  }

  it("#5672: a restore must clear the failed starts before the next update", () => {
    const { home, record } = oldHome();
    // This build is the previous version. Another changed the schema but never opened it.
    const db = openDatabase(record);
    markOpened(db, SCHEMA_VERSION);
    db.close();
    const { name, link } = copyRecord(home, 1);
    const to = SCHEMA_VERSION + 1;
    const newer = new DatabaseSync(record);
    newer.exec(`UPDATE meta SET value = '${to}' WHERE key = 'schema_version'`);
    newer.close();
    const made = {
      version: "2.0.0",
      from: SCHEMA_VERSION,
      to,
      failures: MAX_FAILED_STARTS,
      copy: name,
      copyLink: link,
    };
    writeAttempt(home, made);
    const previous = { version: "1.0.0", now: 9 };
    const unblock = block(home, "restore", "ENOSPC");
    const held = openForStart(home, previous);
    held.db.close();
    held.lock.release();
    expect(held).toMatchObject({ mode: "held", detail: "restore:ENOSPC", schema: to });
    expect(readAttempt(home)).toEqual(made);
    unblock();
    const release = block(home, "remove", "EBUSY");
    // First at the restore, then starting on the old, marked record with the note left behind.
    for (let start = 0; start < 2; start++) {
      expect(() => openForStart(home, previous)).toThrow("blocked");
      expect(readAttempt(home)).toEqual(made);
      expect(schemaAt(record)).toBe(SCHEMA_VERSION);
    }
    release();
    const next = openForStart(home, previous);
    next.db.close();
    next.lock.release();
    expect(next.mode).toBe("open");
    expect(readAttempt(home)).toBeUndefined();
  });
});

describe("three failed starts whose copy is gone", () => {
  const both = (home: string, { copy, copyLink }: Attempt) => {
    for (const name of [copy, copyLink!]) rmSync(join(home, name));
  };
  const ways: Record<string, (home: string, made: Attempt) => void> = {
    "removed by both its names": both,
    "removed at its date": (home) => removeExpired(home, KEPT_MS + 2),
    "removed after a restore that stopped half-way": (home, made) => {
      restoreSeam.beforeReplace = () => {
        throw new Error("ended");
      };
      onTestFinished(() => (restoreSeam.beforeReplace = undefined));
      expect(() => openForStart(home, { version: "2.0.0", now: 8 })).toThrow("ended");
      restoreSeam.beforeReplace = undefined;
      both(home, made);
    },
    "there without its private second name": (home, { copyLink }) => rmSync(join(home, copyLink!)),
    "another file in its place": (home, { copy }) => {
      rmSync(join(home, copy));
      writeFileSync(join(home, copy), "theirs");
    },
    "written over": (home, { copy }) => writeFileSync(join(home, copy), "theirs"),
    "there with the list of copies gone": (home) => rmSync(join(home, WRITTEN_FILE)),
  };
  for (const [way, take] of Object.entries(ways)) {
    it(`#5640: holds the record as it is and says so, and a restart tries again and opens: ${way}`, async () => {
      const { home, record } = oldHome();
      const made = endedStarts(home);
      take(home, made);
      const [rows, files] = [rowsAt(record), copyFiles(home)];
      const held = await startEngine(options(home, { clock: manualClock(), runsOnItsOwn: true }));
      onTestFinished(() => held.close());
      // The answer an app from before `copyGone` reads too: held, and `failing`.
      expect(await status(home)).toEqual({
        ok: false,
        reason: "held",
        why: "failing",
        version: "2.0.0",
        failures: MAX_FAILED_STARTS,
        schema: SCHEMA_VERSION,
        reads: SCHEMA_VERSION,
        detail: "",
        copyGone: true,
        service: true,
      });
      const { words, json } = await statusSaid(home);
      expect(words).toBe(
        "The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed. It could not put its record back as it was before the update, because the copy it made first is gone or can't be used. The record is still there, changed for 2.0.0, and the version before can't read it. The last failure: it ended before it said why. To try again once the cause is fixed, run `clawtrate-engine service install`.\n",
      );
      expect(json.held).toMatchObject({ why: "failing", copyGone: true });
      await held.close();
      // Nothing of the record or of what is in the copy's place is removed or changed, and the
      // record is still one no app was let in on.
      expect(rowsAt(record)).toEqual(rows);
      expect(markAt(record)).toBe(BEFORE);
      expect(copyFiles(home)).toEqual(files);
      expect(readAttempt(home)).toEqual({ ...made, held: true });
      // Tried again: closed until it commits, its starts counted from none.
      const clock = manualClock();
      const again = startEngine(options(home, { clock }));
      await until(home, "settling");
      expect(readAttempt(home)?.failures).toBe(1);
      clock.advance(CLOSED_MS);
      await (await again).close();
      expect(markAt(record)).toBe(SCHEMA_VERSION);
      expect(readAttempt(home)).toBeUndefined();
    });
  }

  it("#5673: a start outside the service can still suggest a newer version when the copy is gone", async () => {
    const { home } = oldHome();
    both(home, endedStarts(home));
    const held = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => held.close());
    const { words } = await statusSaid(home);
    expect(words).toContain("install a newer version once there is one");
    expect(words).not.toMatch(/service install|update --back/);
  });

  for (const [version, reads, code] of [
    ["2.0.1", SCHEMA_VERSION, "EBUSY"],
    ["2.0.0", SCHEMA_VERSION, "ENOSPC"],
    ["1.0.0", BEFORE, "EACCES"],
  ] as const) {
    it(`#5673: ${version} keeps the original copy for a retry when restoring its name hits ${code}`, () => {
      const { home, record, before } = oldHome();
      const made = endedStarts(home);
      const copy = join(home, made.copy);
      rmSync(copy);
      const files = copyFiles(home);
      const link = fs.linkSync;
      fs.linkSync = (from, to) => {
        if (to === copy) throw Object.assign(new Error("blocked"), { code });
        link(from, to);
      };
      syncBuiltinESMExports();
      try {
        const { db, lock, ...held } = openForStart(home, { version, reads, now: 8 });
        db.close();
        lock.release();
        expect(held).toMatchObject({ mode: "held", why: "no-copy", detail: `restore:${code}` });
        expect(held).not.toHaveProperty("copyGone");
        expect(readAttempt(home)).toEqual(made);
        expect(markAt(record)).toBe(BEFORE);
        expect(copyFiles(home)).toEqual(files);
      } finally {
        fs.linkSync = link;
        syncBuiltinESMExports();
      }
      const { db, lock, ...retry } = openForStart(home, { version: "2.0.1", now: 9 });
      db.close();
      lock.release();
      expect(retry).toMatchObject({ mode: "closed", attempt: { copy: made.copy, failures: 1 } });
      expect(backAt(home, { version: "1.0.0", reads: BEFORE, now: 10 })).toBe("restored");
      expect(rowsAt(record)).toEqual(before);
    });
  }

  it("#5673: another version keeps the way back when only the copy's visible name was removed", () => {
    const { home, record, before } = oldHome();
    const made = endedStarts(home);
    rmSync(join(home, made.copy));
    const later = openForStart(home, { version: "2.0.1", now: 8 });
    later.db.close();
    later.lock.release();
    expect(later.mode).toBe("closed");
    expect(readAttempt(home)).toEqual({ ...made, version: "2.0.1", failures: 1 });
    expect(markAt(record)).toBe(BEFORE);
    expect(lstatSync(join(home, made.copy)).ino).toBe(lstatSync(join(home, made.copyLink!)).ino);
    expect(backAt(home, { version: "1.0.0", reads: BEFORE, now: 9 })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5673: the previous version restores the record with only the copy's private name left", () => {
    const { home, record, before } = oldHome();
    const made = endedStarts(home);
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    rmSync(join(home, made.copy));
    expect(backAt(home, { version: "1.0.0", reads: BEFORE, now: 8 })).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
    expect(readSwitch(home)).toBeUndefined();
  });

  it("#5640: puts the record back from a copy only whose own name was removed", async () => {
    const { home, record, before } = oldHome();
    const made = endedStarts(home);
    rmSync(join(home, made.copy));
    const held = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => held.close());
    const said = await status(home);
    expect(said).toMatchObject({ reason: "held", why: "failing", schema: BEFORE });
    expect(said).not.toHaveProperty("copyGone");
    await held.close();
    expect(rowsAt(record)).toEqual(before);
    // Put back whole, so both of the copy's names go, as after any restore.
    expect(existsSync(join(home, made.copy)) || existsSync(join(home, made.copyLink!))).toBe(false);
  });

  it("#5640: says the last failure's reason, tries again on each restart, and holds again after three more", async () => {
    const { home, record } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    const start = () => startEngine(options(home, { clock: manualClock(), ...heldTo(port) }));
    const made = endedStarts(home, 1);
    for (const name of [made.copy, made.copyLink!]) rmSync(join(home, name));
    // All but the receipts of each start's own checks.
    const rows = () => ({ ...rowsAt(record), receipts: [] });
    const migrated = rows();
    for (const from of [2, 1]) {
      for (let failure = from; failure <= MAX_FAILED_STARTS; failure += 1) {
        await expect(start()).rejects.toThrow(PortTakenError);
        expect(readAttempt(home)).toMatchObject({
          failures: failure,
          reason: expect.stringContaining(`${port}`),
        });
        expect(markAt(record)).toBe(BEFORE);
      }
      const held = await start();
      onTestFinished(() => held.close());
      expect(await status(home)).toMatchObject({
        why: "failing",
        failures: MAX_FAILED_STARTS,
        copyGone: true,
        detail: expect.stringContaining(`${port}`),
      });
      await held.close();
    }
    expect(rows()).toEqual(migrated);
  });

  it("#5640: is refused by the version before, untouched, and opened by a later one", () => {
    const { home, record } = oldHome();
    const made = endedStarts(home);
    for (const name of [made.copy, made.copyLink!]) rmSync(join(home, name));
    const rows = rowsAt(record);
    const held = openForStart(home, { version: "2.0.0", now: 8 });
    held.db.close();
    held.lock.release();
    expect(held).toMatchObject({ mode: "held", copyGone: true });
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    expect(() => openForStart(home, { version: "1.0.0", reads: BEFORE, now: 9 })).toThrow(
      RecordTooNewError,
    );
    expect(rowsAt(record)).toEqual(rows);
    const later = openForStart(home, { version: "2.0.1", now: 10 });
    later.db.close();
    later.lock.release();
    expect(later.mode).toBe("open");
    expect(markAt(record)).toBe(SCHEMA_VERSION);
  });
});

/** What the record at `path` keeps under `sample_value` in its meta; undefined for nothing. */
const sampleAt = (path: string): unknown => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT value FROM meta WHERE key = 'sample_value'").get()?.value;
  } finally {
    db.close();
  }
};

/** A home whose 2.0.0 copied and migrated its record, then ended before it committed. */
function endedBeforeCommit(): { home: string; record: string; attempt: Attempt; lock: () => void } {
  const { home, record } = oldHome();
  writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
  const started = openForStart(home, { version: "2.0.0", now: 1 });
  expect(started.mode).toBe("closed");
  started.db.close();
  return {
    home,
    record,
    attempt: (started as { attempt: Attempt }).attempt,
    lock: () => started.lock.release(),
  };
}

describe("an engine held closed past its copy's date", () => {
  /** Each leaves 2.0.0 to be held at its next start, with a copy made at 0 that it still needs. */
  const ways: Record<string, (home: string, record: string) => { why: string; copy: string[] }> = {
    "three starts that ended before they migrated": (home) => {
      const { name, link } = copyRecord(home, 0);
      const [from, to] = [BEFORE, SCHEMA_VERSION];
      const failures = MAX_FAILED_STARTS;
      writeAttempt(home, { version: "2.0.0", from, to, failures, copy: name, copyLink: link });
      return { why: "failing", copy: [name, link] };
    },
    "another version's migration never opened, and a note that can't be written": (
      home,
      record,
    ) => {
      const { name, link } = copyRecord(home, 0);
      const [from, to] = [BEFORE - 1, BEFORE];
      writeAttempt(home, { version: "1.9.0", from, to, failures: 1, copy: name, copyLink: link });
      const db = new DatabaseSync(record);
      markOpened(db, from);
      db.close();
      const rename = fs.renameSync;
      const back = () => {
        fs.renameSync = rename;
        syncBuiltinESMExports();
      };
      fs.renameSync = (old, path) => {
        if (String(path) === join(home, ATTEMPT_FILE)) throw new Error("No.");
        rename(old, path);
      };
      syncBuiltinESMExports();
      onTestFinished(back);
      return { why: "no-copy", copy: [name, link] };
    },
  };
  for (const [way, make] of Object.entries(ways)) {
    it(`#5659: keeps that copy at its start and each day, and removes the others at their date: ${way}`, async () => {
      const { home, record } = oldHome();
      const { why, copy } = make(home, record);
      const [first, later] = [KEPT_MS, KEPT_MS + EXPIRED_LOOK_MS];
      const due = othersKept(home, first);
      const next = othersKept(home, later);
      const clock = manualClock();
      clock.jump(first);
      const held = await startEngine(options(home, { clock }));
      onTestFinished(() => held.close());
      expect(await status(home)).toMatchObject({ reason: "held", why });
      const there = (names: string[]) => names.filter((name) => existsSync(join(home, name)));
      expect([there(copy), there(due), there(next)]).toEqual([copy, [], next]);
      clock.advance(EXPIRED_LOOK_MS);
      expect([there(copy), there(next)]).toEqual([copy, []]);
      clock.advance(60 * KEPT_MS);
      expect(there(copy)).toEqual(copy);
      expect(isOwnCopy(home, copy[0]!)).toBe(true);
      await held.close();
      // Closed, it looks no more.
      const last = othersKept(home, later);
      clock.advance(60 * KEPT_MS);
      expect(there(last)).toEqual(last);
    });
  }

  /** The app's own engine, which nobody can ask why it is held: a start held ends with that. */
  const press = (home: string, at: number, more: Partial<StartEngineOptions> = {}) => {
    const clock = manualClock();
    clock.jump(at);
    const own = options(home, { clock, ...more });
    delete own.control;
    return startEngine(own);
  };
  const TEN_DAYS = 10 * EXPIRED_LOOK_MS;

  it("#5659: the app's own keeps no record its earlier tries set aside past its date", async () => {
    const { home, record, before } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    const { port } = taken.address() as { port: number };
    const aside = () => readdirSync(home).filter((name) => name.startsWith("record.after-"));
    // Each Try again: three starts that migrate, fail and put the record back, then one held.
    for (let again = 0; again < 4; again += 1) {
      const at = again * TEN_DAYS;
      for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1)
        await expect(press(home, at, heldTo(port))).rejects.toThrow(PortTakenError);
      await expect(press(home, at, heldTo(port))).rejects.toThrow(EngineHeldError);
      expect(aside()).toHaveLength(MAX_FAILED_STARTS);
      for (const name of aside()) expect(keptUntil(name)).toBeGreaterThan(at);
    }
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5659: the app's own keeps the copy it still needs through each try, and nothing else past its date", async () => {
    const { home, record } = oldHome();
    const make =
      ways["another version's migration never opened, and a note that can't be written"]!;
    const { copy } = make(home, record);
    const there = (names: string[]) => names.filter((name) => existsSync(join(home, name)));
    for (let again = 1; again <= 4; again += 1) {
      const at = again * TEN_DAYS;
      const due = othersKept(home, at);
      const next = othersKept(home, at + 1);
      await expect(press(home, at)).rejects.toThrow(EngineHeldError);
      expect([there(copy), there(due), there(next)]).toEqual([copy, [], next]);
    }
    expect(isOwnCopy(home, copy[0]!)).toBe(true);
  });
});

describe("a copy written over in its place, or put there with a second name of its own", () => {
  for (const how of ["written over in place", "replaced with a second name of its own"] as const) {
    it(`is never put back, and never removed: ${how}`, () => {
      for (const action of ["restore", "removal"] as const) {
        const { home, record, attempt, lock } = endedBeforeCommit();
        lock();
        const copy = join(home, attempt.copy);
        const link = join(home, attempt.copyLink!);
        // Another record of the copy's schema, with data of its own.
        const other = join(home, "other.sqlite");
        copyFileSync(copy, other);
        const db = new DatabaseSync(other);
        db.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('sample_value', 'theirs')");
        db.close();
        if (how === "written over in place") {
          writeFileSync(copy, readFileSync(other));
          rmSync(other);
        } else {
          renameSync(other, copy);
          rmSync(link);
          linkSync(copy, link);
        }
        const theirs = lstatSync(copy, { bigint: true }).ino;
        expect(sampleAt(copy)).toBe("theirs");
        if (action === "restore") {
          expect(() => backAt(home, { version: "1.0.0", now: 2, reads: BEFORE })).toThrow(
            RecordTooNewError,
          );
          expect(schemaAt(record)).toBe(SCHEMA_VERSION);
          expect(sampleAt(record)).toBeUndefined();
        } else {
          removeCopies(home);
          expect(lstatSync(copy, { bigint: true }).ino).toBe(theirs);
          expect(sampleAt(copy)).toBe("theirs");
        }
      }
    });
  }
});

describe("a restore stopped after it carried things over, before it replaced the record", () => {
  it("leaves the copy as it was made, and one tried again puts it back, with no file left that is the record", () => {
    const { home, record, attempt, lock } = endedBeforeCommit();
    const copy = join(home, attempt.copy);
    const made = lstatSync(copy, { bigint: true });
    // The migrated record gave out events: the restore carries its counter over.
    const db = new DatabaseSync(record);
    db.exec(
      "DELETE FROM sqlite_sequence WHERE name = 'events'; INSERT INTO sqlite_sequence (name, seq) VALUES ('events', 20)",
    );
    db.close();
    restoreSeam.beforeReplace = () => {
      throw new Error("stopped");
    };
    onTestFinished(() => (restoreSeam.beforeReplace = undefined));
    try {
      expect(() => restoreOwn(home, attempt, SCHEMA_VERSION, 2)).toThrow("stopped");
    } finally {
      restoreSeam.beforeReplace = undefined;
      lock();
    }
    const after = lstatSync(copy, { bigint: true });
    expect([after.ino, after.mtimeNs, after.size]).toEqual([made.ino, made.mtimeNs, made.size]);
    expect(backAt(home, { version: "1.0.0", now: 3, reads: BEFORE })).toBe("restored");
    expect(schemaAt(record)).toBe(BEFORE);
    const live = lstatSync(record).ino;
    for (const name of readdirSync(home)) {
      if (name !== "record.sqlite") expect(lstatSync(join(home, name)).ino).not.toBe(live);
    }
  });

  it("leaves a file put in the place of its file of its own when that is removed", () => {
    const { home, attempt, lock } = endedBeforeCommit();
    restoreSeam.beforeReplace = () => {
      throw new Error("stopped");
    };
    onTestFinished(() => (restoreSeam.beforeReplace = undefined));
    try {
      expect(() => restoreOwn(home, attempt, SCHEMA_VERSION, 2)).toThrow("stopped");
    } finally {
      restoreSeam.beforeReplace = undefined;
      lock();
    }
    const written = (
      JSON.parse(readFileSync(join(home, WRITTEN_FILE), "utf8")) as {
        written: { name: string; kind: string }[];
      }
    ).written;
    const temp = written.find((entry) => entry.kind === "temp")!;
    writeFileSync(join(home, "theirs"), "another file");
    renameSync(join(home, "theirs"), join(home, temp.name));
    removeCopies(home);
    expect(readFileSync(join(home, temp.name), "utf8")).toBe("another file");
  });
});

describe("the connections a start and a restore open on the record without migrating it", () => {
  it.each([
    ["on a Mac into the drive itself, checkpoints too (fullfsync)", "darwin", 1],
    ["elsewhere as before", "linux", 0],
  ] as const)(
    "#4368: flush what they write, and what their close folds in from the write-ahead file, %s",
    (_, platform, full) => {
      const { home, lock } = endedBeforeCommit();
      lock();
      // As the engine runs, without the unit tests' CLAWTRATE_TEST_NO_FULLFSYNC.
      vi.stubGlobal(
        "process",
        Object.create(process, { platform: { value: platform }, env: { value: {} } }),
      );
      const { close, prepare } = DatabaseSync.prototype;
      const closed: unknown[] = [];
      vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (this: DatabaseSync) {
        if (!this.location()!.endsWith(HOME_LOCK)) {
          closed.push({
            ...prepare.call(this, "PRAGMA fullfsync").get(),
            ...prepare.call(this, "PRAGMA checkpoint_fullfsync").get(),
          });
        }
        close.call(this);
      });
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      });
      // The version it came from looks at the record, then puts the copy back.
      expect(backAt(home, { version: "1.0.0", now: 2, reads: BEFORE })).toBe("restored");
      expect(closed).not.toEqual([]);
      expect(closed).toEqual(closed.map(() => ({ fullfsync: full, checkpoint_fullfsync: full })));
    },
  );
});
