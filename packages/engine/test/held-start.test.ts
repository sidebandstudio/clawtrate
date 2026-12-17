// An engine that finds its record to migrate (record-switch.ts): it copies it under the home's
// lock, migrates it, stays closed to every app with only its status answered, and opens once it
// has stayed up five seconds on one start, writing the mark first. A failure it catches before
// then puts the record back; three in a row hold it closed. The version an update came from puts
// the copy back only while the record has never been opened to apps.
import { spawn } from "node:child_process";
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
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askControl, type ControlAnswer, type ControlRequest } from "../src/control.ts";
import { askWindowsControl } from "../src/control-windows.ts";
import { HomeInUseError } from "../src/home.ts";
import {
  isOwnCopy,
  removeCopies,
  restoreSeam,
  schemaOf,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  backFromNewer,
  CLOSED_MS,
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
  writeSwitch,
  type Attempt,
  type StartOpen,
} from "../src/record-switch.ts";
import { openDatabase, RecordTooNewError, SCHEMA_VERSION } from "../src/schema.ts";
import { runStatus } from "../src/serve.ts";
import { PortTakenError, startEngine, type StartEngineOptions } from "../src/start.ts";
import { sendBack } from "../src/update.ts";
import { BEFORE_ENGINE_CALLS } from "./helpers.ts";
import { manualClock, owner, SECRET } from "./socket.ts";

const CHILD = fileURLToPath(new URL("./held-start-child.ts", import.meta.url));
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
  db.exec(`${BEFORE_ENGINE_CALLS} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
    INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');`);
  db.close();
  return { home, record, before: rowsAt(record) };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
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

/** Asks the home's control channel: `control.json` on Windows, the control socket elsewhere. */
const ask = (home: string, request: ControlRequest): Promise<ControlAnswer> =>
  platform === "win32" ? askWindowsControl(home, request) : askControl(home, request, platform);

const status = (home: string): Promise<ControlAnswer> =>
  ask(home, { request: "status" }).catch(() => ({ ok: false, reason: "none" }));

/**
 * Asks the home's control channel until its status has `reason`, which comes after IO, not time.
 * It stops asking once the test has ended, so one that timed out leaves nothing asking.
 */
async function until(home: string, reason: string): Promise<ControlAnswer> {
  let ended = false;
  onTestFinished(() => void (ended = true));
  let said: ControlAnswer = { ok: false, reason: "none" };
  while (!ended) {
    said = await status(home);
    if (!said.ok && said.reason === reason) return said;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`The engine never said ${reason}; it last said ${JSON.stringify(said)}.`);
}

/**
 * A clock of the test's, and a wait until a start is waiting out its closed time on it. On Windows
 * the channel answers once Windows PowerShell has put the control file in place, which can be
 * before the start goes on to wait on the clock, and a clock moved on before then leaves the start
 * waiting past the test. A connection's deadline on the channel is as long; its request cancels it.
 */
function closedClock() {
  const clock = manualClock();
  const { after } = clock;
  const pending = new Set<object>();
  clock.after = (ms, fn) => {
    if (ms !== CLOSED_MS) return after(ms, fn);
    const wait = {};
    pending.add(wait);
    const cancel = after(ms, () => {
      pending.delete(wait);
      fn();
    });
    return () => {
      pending.delete(wait);
      cancel();
    };
  };
  const waiting = async (): Promise<void> => {
    let ended = false;
    onTestFinished(() => void (ended = true));
    while (pending.size === 0) {
      if (ended) throw new Error("The start never began to wait out its closed time.");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { clock, waiting };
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

/** Starts the child on `home` and kills it, by its handle, once it is where `mode` sends it. */
async function killedAt(home: string, mode: "settling" | "marked"): Promise<void> {
  const child = spawn(process.execPath, [CHILD, home, mode], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  // A test that ends first, failed or timed out, ends the child too, which would stay ten minutes.
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    return ended.then(() => {});
  });
  if (mode === "marked") {
    await new Promise<void>((resolve) => {
      let said = "";
      child.stdout.on("data", (chunk: Buffer) => {
        said += chunk.toString("utf8");
        if (said.includes("marked\n")) resolve();
      });
    });
  } else {
    await until(home, "settling");
  }
  child.kill("SIGKILL");
  await ended;
}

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
    const { clock, waiting } = closedClock();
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
    await waiting();
    // Nothing but its status: no code is made, sharing and the tunnel are left alone.
    for (const request of [
      { request: "code", host: null },
      { request: "sharing-off" },
      { request: "tunnel-on" },
      { request: "lan-on" },
    ] as const) {
      expect(await ask(home, request)).toEqual({ ok: false, reason: "starting" });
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
    const port = await freePort();
    await new Promise<void>((resolve) => taken.listen(port, "127.0.0.1", resolve));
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
    expect(await ask(home, { request: "code", host: null })).toEqual({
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
    });
    await held.close();
    expect(rowsAt(record)).toEqual(before);
    // Its service restarting it, as `service install` does, tries again: the port free now, it
    // migrates, stays closed, and opens.
    const { clock, waiting } = closedClock();
    const again = startEngine(options(home, { clock, ...heldTo(port), runsOnItsOwn: true }));
    await until(home, "settling");
    await waiting();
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
    const port = await freePort();
    await new Promise<void>((resolve) => taken.listen(port, "127.0.0.1", resolve));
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
    const port = await freePort();
    await new Promise<void>((resolve) => taken.listen(port, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    const { clock, waiting } = closedClock();
    const starting = startEngine(options(home, { clock, port }));
    await until(home, "settling");
    await waiting();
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
    const { clock, waiting } = closedClock();
    const starting = startEngine(options(home, { clock }));
    await until(home, "settling");
    await waiting();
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
