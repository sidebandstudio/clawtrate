// An engine that finds its record to migrate (record-switch.ts): it copies it under the home's
// lock, migrates it, stays closed to every app with only its status answered, and opens once it
// has stayed up five seconds on one start, writing the mark first. A failure it catches before
// then puts the record back; three in a row hold it closed. The version an update came from puts
// the copy back only while the record has never been opened to apps.
import fs, {
  chmodSync,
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
import { spawn } from "node:child_process";
import { createServer, connect as connectTcp } from "node:net";
import { basename, join } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as folderHelper from "../src/bots/hold-windows.ts";
import { askControl, controlPath, type ControlAnswer } from "../src/control.ts";
import { HomeInUseError } from "../src/home.ts";
import {
  copyRecord,
  copyWith,
  EXPIRED_LOOK_MS,
  isOwnCopy,
  KEPT_MS,
  keptUntil,
  NO_SPACE_LINE,
  removeCopies,
  removeExpired,
  restoreSeam,
  schemaOf,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  BACK_FILE,
  backFromNewer,
  CLOSED_MS,
  EARLIER_ANSWERS_FOUND,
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
  RETURN_LOCK,
  takeHomeLock,
  writeAttempt,
  writeBack,
  writeSwitch,
  type Attempt,
  type Opened,
  type StartOpen,
  type StartStep,
} from "../src/record-switch.ts";
import {
  EARLIER_ANSWERS_MIGRATION,
  openDatabase,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/schema.ts";
import { closedLine, portFree, runStatus } from "../src/serve.ts";
import {
  EngineHeldError,
  PortTakenError,
  startEngine,
  type StartEngineOptions,
} from "../src/start.ts";
import { sendBack } from "../src/update.ts";
import { killedAt, WAIT_MS } from "./held-start-kill.ts";
import { BEFORE_LAST_MIGRATION, noRoomToMigrate, othersKept } from "./helpers.ts";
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
function oldHome(from = BEFORE): {
  home: string;
  record: string;
  before: Record<string, string[]>;
} {
  const home = join(tempDir("held-"), "h");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const record = join(home, "record.sqlite");
  writeFileSync(record, "", { mode: 0o600 });
  openDatabase(record).close();
  const db = new DatabaseSync(record);
  db.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${from}' WHERE key = 'schema_version';
    INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${from}');`);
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
  it("stays closed with only its status answered, and opens a second on with the mark", async () => {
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

  it("#6411: an engine held closed on Windows has ended the folder helper it started, once", async () => {
    const { home } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const { port } = taken.address() as { port: number };
    for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1)
      await expect(
        startEngine(options(home, { clock: manualClock(), ...heldTo(port) })),
      ).rejects.toThrow(PortTakenError);
    await new Promise<void>((resolve) => taken.close(() => resolve()));
    let ended = 0;
    const prepare = vi.spyOn(folderHelper, "prepareFolderReads").mockReturnValue(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      ended += 1;
    });
    onTestFinished(() => prepare.mockRestore());
    const own = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...own, value: "win32" });
    const held = await startEngine(
      options(home, { clock: manualClock(), ...heldTo(port) }),
    ).finally(() => Object.defineProperty(process, "platform", own));
    expect(held.held).toEqual({ why: "failing" });
    expect(prepare).toHaveBeenCalledOnce();
    expect(ended).toBe(1);
    await held.close();
    expect(ended).toBe(1);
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
      `The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed. Its record was put back. The last failure: ${reason} To go back to the version before, run \`clawtrate-engine update --back\`.\n`,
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
      `The engine 2.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed. Its record was put back. The last failure: ${reason} To try again once the cause is fixed, run \`clawtrate-engine service install\`. To go back to the version before, run \`clawtrate-engine update --back\`.\n`,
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

describe("the changed record, checked before it opens to apps", () => {
  /** What a start on `home` says it does, and what became of it, on a clock moved past its wait. */
  async function started(home: string) {
    const steps: (StartStep | null)[] = [];
    const clock = manualClock();
    const starting = startEngine(options(home, { clock, step: (step) => steps.push(step) }));
    let over = false;
    const ended = starting.then(
      async (engine) => {
        await engine.close();
        return undefined;
      },
      (error: Error) => error.message,
    );
    void ended.then(() => (over = true));
    while (!over) {
      clock.advance(CLOSED_MS);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return { failure: await ended, steps };
  }
  /** `sql` on the record as the version before left it, and its rows then. */
  function changed(record: string, sql: string) {
    const db = new DatabaseSync(record);
    db.exec(sql);
    db.close();
    return rowsAt(record);
  }
  /**
   * The rows of a record put back, but for how many events were given out: that count alone goes on
   * from the changed record, whose start check gives each bot here a main task.
   */
  const rowsBack = (record: string) => ({ ...rowsAt(record), sqlite_sequence: [] });
  const bot = (id: string) => `
    INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('${id}', '${id}', 'null', 'codex', 'full', 0, 'ready');`;
  /** A chat of `botId`'s with nothing in it. */
  const chat = (botId: string, id: string) => `
    INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
      VALUES ('${id}', '${botId}', 'Plan', 'idle', 1, 1, 0);`;
  /** What was said in it at `at`; `bad`: with a step no version can read. */
  const said = (id: string, at: number, bad: boolean) => `
    INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, turn_id)
      VALUES ('${id}-said', '${id}', 'person', 'a word of theirs', 'finished', ${at}, 1, '${id}-turn');
    INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, ended_at)
      VALUES ('${id}-turn', '${id}', '${id}-said', 'finished', ${at}, ${at}, ${at + 1});
    INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
      VALUES ('${id}-turn', 'item', '${id}', 'command', 'completed', 'ls',
        '${bad ? "a word of theirs" : "null"}', 1);`;
  /** Two bots with a chat each. `bad` names those whose chat holds what no version can read. */
  const chats = (...bad: string[]) =>
    ["ada", "bo"]
      .map((id) => bot(id) + chat(id, `${id}-chat`) + said(`${id}-chat`, 1, bad.includes(id)))
      .join("\n");

  it("#7265: a start says the copy, the change and the check as it does each, and one that does none says none", async () => {
    const { home, record } = oldHome();
    changed(record, chats());
    expect(await started(home)).toEqual({
      failure: undefined,
      steps: ["copying", "updating", "checking", null],
    });
    expect(markAt(record)).toBe(SCHEMA_VERSION);
    // Nothing of the check's own stays.
    expect(rowsAt(record).meta!.join()).not.toContain("start_check");
    expect(await started(home)).toEqual({ failure: undefined, steps: [] });
  });

  it("#7265: a start that goes on from a killed one's change only checks it", async () => {
    const { home } = oldHome();
    await killedAt(home, "settling");
    expect((await started(home)).steps).toEqual(["checking", null]);
  });

  it("#7265: a table that can't be read as this version reads it puts the record back", async () => {
    const { home, record } = oldHome();
    // One neither opening the record nor the list of chats looks at.
    const before = changed(record, "ALTER TABLE skill_changes RENAME TO skill_changes_lost;");
    const { failure, steps } = await started(home);
    expect(failure).toBe("The changed record can't be read: skill_changes.");
    expect(steps).toEqual(["copying", "updating", "checking", null]);
    expect(rowsAt(record)).toEqual(before);
    expect(readAttempt(home)).toMatchObject({ failures: 1, reason: failure });
  });

  it("#7265: a write the record doesn't keep puts it back", async () => {
    const { home, record } = oldHome();
    const before = changed(
      record,
      `CREATE TRIGGER lost AFTER INSERT ON meta WHEN NEW.key = 'start_check'
       BEGIN DELETE FROM meta WHERE key = NEW.key; END;`,
    );
    expect((await started(home)).failure).toBe(
      "The changed record doesn't keep what is written to it.",
    );
    expect(rowsAt(record)).toEqual(before);
  });

  it("#7265: with no chat that opens the record goes back, with none of its words said; one that opens is enough", async () => {
    const none = oldHome();
    const before = changed(none.record, chats("ada", "bo"));
    expect((await started(none.home)).failure).toBe(
      "The changed record can't be read: no chat opens.",
    );
    expect(rowsBack(none.record)).toEqual(before);
    expect(JSON.stringify(readAttempt(none.home))).not.toContain("a word of theirs");

    const one = oldHome();
    changed(one.record, chats("ada"));
    expect((await started(one.home)).failure).toBeUndefined();
    expect(markAt(one.record)).toBe(SCHEMA_VERSION);
  });

  it("#7265: a bot's newest chat that was broken before stops no update while an older one of its opens", async () => {
    const { home, record } = oldHome();
    changed(
      record,
      bot("ada") +
        chat("ada", "old") +
        said("old", 1, false) +
        chat("ada", "new") +
        said("new", 9, true),
    );
    expect((await started(home)).failure).toBeUndefined();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
  });

  it("#7265: an empty chat never stands in for the one with messages that doesn't open, and is enough where all are empty", async () => {
    const { home, record } = oldHome();
    const before = changed(
      record,
      bot("ada") + chat("ada", "said") + said("said", 1, true) + bot("bo") + chat("bo", "empty"),
    );
    expect((await started(home)).failure).toBe("The changed record can't be read: no chat opens.");
    expect(rowsBack(record)).toEqual(before);

    const empty = oldHome();
    changed(empty.record, bot("bo") + chat("bo", "empty"));
    expect((await started(empty.home)).failure).toBeUndefined();
  });

  it("#7265: with all that was said in archived chats, one of them has to open, whatever empty chat is listed", async () => {
    const archived = (...bad: string[]) =>
      `${chats(...bad)} UPDATE tasks SET archived_at = 5; ${chat("ada", "empty")}`;
    const none = oldHome();
    const before = changed(none.record, archived("ada", "bo"));
    expect((await started(none.home)).failure).toBe(
      "The changed record can't be read: no chat opens.",
    );
    expect(rowsBack(none.record)).toEqual(before);
    expect(markAt(none.record)).toBe(BEFORE);

    const one = oldHome();
    changed(one.record, archived("ada"));
    expect((await started(one.home)).failure).toBeUndefined();
    expect(markAt(one.record)).toBe(SCHEMA_VERSION);
  });

  it("#7265: an archived chat that opens never stands in for the listed ones that don't", async () => {
    const { home, record } = oldHome();
    changed(
      record,
      `${chats("ada", "bo")} ${chat("ada", "old")} ${said("old", 9, false)}
       UPDATE tasks SET archived_at = 5 WHERE id = 'old';`,
    );
    expect((await started(home)).failure).toBe("The changed record can't be read: no chat opens.");
  });
});

describe("a port the service keeps", () => {
  it("#7265: taken at the other loopback address, it fails the start before the mark, and the record goes back", async () => {
    const { home, record, before } = oldHome();
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, "::1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));
    const { port } = other.address() as { port: number };
    const committed = vi.fn();
    const fixedPort = { fallback: port, free: portFree };
    await expect(
      startEngine(options(home, { clock: manualClock(), fixedPort, committed })),
    ).rejects.toThrow(PortTakenError);
    expect(committed).not.toHaveBeenCalled();
    expect(markAt(record)).toBe(BEFORE);
    expect(rowsAt(record)).toEqual(before);
    expect(readAttempt(home)).toMatchObject({
      failures: 1,
      reason: expect.stringContaining(`${port}`),
    });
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

type HeldSaid = Pick<Extract<Opened, { mode: "held" }>, "why" | "detail">;

/** A start of `home`, its record and its lock let go of at once. */
function heldAt(home: string, options: StartOpen): Pick<Opened, "mode"> & Partial<HeldSaid> {
  const { db, lock, ...opened } = openForStart(home, options);
  db.close();
  lock.release();
  return opened;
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
      return { why: "blocked", copy: [name, link] };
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

describe("a disk that is full while a start changes the record", () => {
  const full = { code: "NO_SPACE", message: NO_SPACE_LINE };
  /** No room for the file a restore makes from its copy, until what it gives is called. */
  function noRoomToPutBack(): () => void {
    const copy = fs.copyFileSync;
    const free = () => {
      fs.copyFileSync = copy;
      syncBuiltinESMExports();
    };
    fs.copyFileSync = () => {
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    };
    syncBuiltinESMExports();
    onTestFinished(free);
    return free;
  }

  it("#5907: says there is not enough space, leaves the record as it was, and opens once there is", async () => {
    const { home, record, before } = oldHome(EARLIER_ANSWERS_MIGRATION - 1);
    const free = noRoomToMigrate();
    for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1) {
      await expect(startEngine(options(home, { clock: manualClock() }))).rejects.toMatchObject(
        full,
      );
      expect(readAttempt(home)).toMatchObject({ failures: failure, reason: NO_SPACE_LINE });
    }
    // The one that holds says it too.
    const held = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => held.close());
    expect(await status(home)).toMatchObject({
      reason: "held",
      why: "failing",
      detail: NO_SPACE_LINE,
    });
    await held.close();
    free();
    // With the note of what the start found, which it writes before it migrates.
    const found = JSON.stringify({ key: EARLIER_ANSWERS_FOUND, value: "0" });
    expect(rowsAt(record)).toEqual({ ...before, meta: [...before.meta!, found].sort() });
    const clock = manualClock();
    const again = startEngine(options(home, { clock }));
    await until(home, "settling");
    clock.advance(CLOSED_MS);
    await (await again).close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
    expect(readAttempt(home)).toBeUndefined();
  });

  it("#5907: says so when it can't put the record back, over what failed first, and keeps the copy", async () => {
    const { home, record, before } = oldHome();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => taken.close(() => resolve())));
    const { port } = taken.address() as { port: number };
    const free = noRoomToPutBack();
    const start = () => startEngine(options(home, { clock: manualClock(), ...heldTo(port) }));
    // Three that fail on the port and can't put it back, then those that have to before they hold.
    for (let press = 1; press <= MAX_FAILED_STARTS + 2; press += 1) {
      await expect(start()).rejects.toMatchObject(full);
      expect(readAttempt(home)).toMatchObject({
        failures: Math.min(press, MAX_FAILED_STARTS),
        reason: NO_SPACE_LINE,
      });
      expect(schemaAt(record)).toBe(SCHEMA_VERSION);
      expect(markAt(record)).toBe(BEFORE);
      expect(isOwnCopy(home, readAttempt(home)!.copy)).toBe(true);
    }
    free();
    const held = await start();
    onTestFinished(() => held.close());
    expect(await status(home)).toMatchObject({ reason: "held", why: "failing", schema: BEFORE });
    await held.close();
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5907: says so at a start of the version before that has no room to put it back", () => {
    const { home, record, before } = oldHome();
    endedStarts(home, 1);
    const free = noRoomToPutBack();
    const older = { version: "1.0.0", reads: BEFORE, now: 2 };
    expect(() => openForStart(home, older)).toThrow(expect.objectContaining(full));
    expect(schemaAt(record)).toBe(SCHEMA_VERSION);
    free();
    expect(backAt(home, older)).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5907: leaves a start that changes nothing its own error on a full disk", () => {
    const { home, record } = oldHome();
    openDatabase(record).close();
    const db = new DatabaseSync(record);
    markOpened(db, SCHEMA_VERSION);
    db.close();
    const error = Object.assign(new Error("database or disk is full"), { errcode: 13 });
    const { exec } = DatabaseSync.prototype;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql.startsWith("CREATE TABLE IF NOT EXISTS meta")) throw error;
      exec.call(this, sql);
    });
    onTestFinished(() => void vi.restoreAllMocks());
    expect(() => openForStart(home, { version: "2.0.0", now: 1 })).toThrow(error);
    expect(readAttempt(home)).toBeUndefined();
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

describe("a restore while the record's write-ahead file can't be folded in", () => {
  /** SQLite answers that it was busy, and throws nothing, until what it gives is called. */
  function busy(): () => void {
    const { prepare } = DatabaseSync.prototype;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (!sql.includes("wal_checkpoint")) return prepare.call(this, sql);
      return { get: () => ({ busy: 1, log: 4, checkpointed: 0 }) } as never;
    });
    onTestFinished(() => void spy.mockRestore());
    return () => void spy.mockRestore();
  }

  it("#7351: is put off by the version before, with nothing moved, and done at its next start", () => {
    const { home, record, before } = oldHome();
    endedStarts(home, 1);
    const attempt = readAttempt(home)!;
    const free = busy();
    const older = { version: "1.0.0", reads: BEFORE, now: 2 };
    expect(heldAt(home, older)).toMatchObject({ mode: "held", why: "blocked" });
    expect(readdirSync(home).filter((name) => name.startsWith("record.after"))).toEqual([]);
    expect([schemaAt(record), isOwnCopy(home, attempt.copy)]).toEqual([SCHEMA_VERSION, true]);
    expect(readAttempt(home)).toEqual(attempt);
    free();
    expect(backAt(home, older)).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#7351: is put off by a version that failed three times, and done at a later start, which holds", () => {
    const { home, record, before } = oldHome();
    endedStarts(home);
    const free = busy();
    const again = { version: "2.0.0", now: 9 };
    expect(heldAt(home, again)).toMatchObject({ mode: "held", why: "blocked" });
    expect(schemaAt(record)).toBe(SCHEMA_VERSION);
    free();
    const held = openForStart(home, again);
    held.db.close();
    held.lock.release();
    expect(held.mode).toBe("held");
    expect(rowsAt(record)).toEqual(before);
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

const OLDER = { version: "1.0.0", reads: BEFORE, now: 20 };

/** What a start met on a file: the call, the name it was for, and the code the system gave. */
type Held = [call: "read" | "rename" | "remove" | "copy" | "link", name: RegExp, code?: string];

/** Has the system refuse `held`, as while another program has the file, until what it gives is called. */
function holdFile(...helds: Held[]): () => void {
  const { readFileSync, renameSync, rmSync, copyFileSync, linkSync } = fs;
  const real = { readFileSync, renameSync, rmSync, copyFileSync, linkSync };
  const refuse = (call: Held[0], syscall: string, path: unknown, dest?: unknown) => {
    const name = basename(String(call === "rename" || call === "link" ? dest : path));
    const found = helds.find((each) => each[0] === call && each[1].test(name));
    if (found === undefined) return;
    const code = found[2] ?? "EBUSY";
    throw Object.assign(new Error(`${code}: ${syscall}`), { code, syscall, path, dest });
  };
  Object.assign(fs, {
    readFileSync: (...args: Parameters<typeof readFileSync>) => {
      refuse("read", "open", args[0]);
      return readFileSync(...args);
    },
    renameSync: (from: string, to: string) => {
      refuse("rename", "rename", from, to);
      renameSync(from, to);
    },
    rmSync: (...args: Parameters<typeof rmSync>) => {
      refuse("remove", "unlink", args[0]);
      rmSync(...args);
    },
    copyFileSync: (...args: Parameters<typeof copyFileSync>) => {
      refuse("copy", "copyfile", args[0], args[1]);
      copyFileSync(...args);
    },
    linkSync: (from: string, to: string) => {
      refuse("link", "link", from, to);
      linkSync(from, to);
    },
  });
  syncBuiltinESMExports();
  const free = () => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  };
  onTestFinished(free);
  return free;
}

/**
 * Has the system refuse one single look at a file: the `nth` at one named `name`, of its content or of
 * what it is; whether it is there is then answered with no, as the system does. Gives whether it
 * came to that.
 */
function failOnce(name: RegExp, nth: number): () => boolean {
  const { existsSync, readFileSync, lstatSync } = fs;
  let looks = 0;
  const look = (path: unknown) => {
    if (!name.test(basename(String(path))) || (looks += 1) !== nth) return;
    throw Object.assign(new Error("EBUSY: open"), { code: "EBUSY", syscall: "open", path });
  };
  const free = () => {
    Object.assign(fs, { existsSync, readFileSync, lstatSync });
    syncBuiltinESMExports();
  };
  Object.assign(fs, {
    existsSync: (path: string) => {
      try {
        look(path);
      } catch {
        return false;
      }
      return existsSync(path);
    },
    readFileSync: (...args: Parameters<typeof readFileSync>) => {
      look(args[0]);
      return readFileSync(...args);
    },
    lstatSync: (...args: Parameters<typeof lstatSync>) => {
      look(args[0]);
      return lstatSync(...args);
    },
  });
  syncBuiltinESMExports();
  onTestFinished(free);
  return () => {
    free();
    return looks >= nth;
  };
}

const NOTE = /^engine-start\.json$/;
const COPY = /^record\.before-schema-/;
const LIST = /^record-copies\.json$/;

describe("a start after an update while another program holds a file it needs", () => {
  /** What the app is told by its own engine's start. */
  const appsOwn = (home: string) => {
    const { control: _, ...own } = options(home, { clock: manualClock() });
    return startEngine(own).catch((error: unknown) => error);
  };
  /** The record is as the update left it: migrated, whole, and never opened to apps. */
  const undecided = (record: string) => [schemaAt(record), markAt(record)];
  const inUse = (home: string, name: string) => `Another program is using ${join(home, name)}.`;

  for (const [when, times, held, name] of [
    ["the note it counts its starts in", 1, ["rename", NOTE], ATTEMPT_FILE],
    ["the note it reads first", 1, ["read", NOTE], ATTEMPT_FILE],
    ["the list of copies, as it puts its copy back", 3, ["read", LIST], WRITTEN_FILE],
  ] as const) {
    it(`#5672: names ${when}, keeps the record closed, and goes on once it is let go`, async () => {
      const { home, record } = oldHome();
      const made = endedStarts(home, times);
      const free = holdFile([...held]);
      for (let press = 1; press <= 2; press += 1) {
        const said = await appsOwn(home);
        expect(said).toBeInstanceOf(EngineHeldError);
        expect(said).toMatchObject({ why: "blocked", detail: inUse(home, name), copyGone: false });
      }
      const engine = await startEngine(options(home, { clock: manualClock(), runsOnItsOwn: true }));
      onTestFinished(() => engine.close());
      expect(engine.held).toEqual({ why: "blocked" });
      const { words, json } = await statusSaid(home);
      expect(words).toBe(
        `The engine 2.0.0 is not open to apps. ${inUse(home, name)} Your record is safe, and the engine is staying closed until it can go on. It tries again by itself every five minutes.\n`,
      );
      expect(json.held).toMatchObject({ why: "blocked", service: true });
      await engine.close();
      expect(undecided(record)).toEqual([SCHEMA_VERSION, BEFORE]);
      free();
      expect(readAttempt(home)).toEqual(made);
      const next = heldAt(home, { version: "2.0.0", now: 9 });
      expect(next.mode).toBe(times === 1 ? "closed" : "held");
      expect(next.why).toBe(times === 1 ? undefined : "failing");
    });
  }

  for (const [what, file] of [
    ["start", ATTEMPT_FILE],
    ["switch", SWITCH_FILE],
    ["way back", BACK_FILE],
  ] as const) {
    it(`#5672: a finished update opens although the note of its ${what} can't be read, and one not finished waits`, () => {
      const { home, record } = oldHome();
      const made = endedStarts(home, 1);
      const pending = { from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE };
      if (file === SWITCH_FILE) writeSwitch(pending);
      if (file === BACK_FILE) writeBack(pending);
      const only = new RegExp(`^${file.replaceAll(".", "\\.")}$`);
      const free = holdFile(["read", only], ["remove", only]);
      for (const now of [2, 3])
        expect(heldAt(home, { version: "2.0.0", now })).toMatchObject({
          why: "blocked",
          detail: inUse(home, file),
        });
      expect(undecided(record)).toEqual([SCHEMA_VERSION, BEFORE]);
      const db = new DatabaseSync(record);
      markOpened(db, SCHEMA_VERSION);
      db.close();
      for (const now of [4, 5]) expect(heldAt(home, { version: "2.0.0", now }).mode).toBe("open");
      free();
      if (file === ATTEMPT_FILE) expect(readAttempt(home)).toEqual(made);
      expect(heldAt(home, { version: "2.0.0", now: 6 }).mode).toBe("open");
      expect(readAttempt(home)).toBeUndefined();
    });
  }

  for (const [who, times, start] of [
    ["a first start", 0, { version: "2.0.0", now: 9 }],
    ["the same version again", 1, { version: "2.0.0", now: 9 }],
    ["the version that failed three times", 3, { version: "2.0.0", now: 9 }],
    ["another version", 1, { version: "2.0.1", now: 9 }],
    ["the version before", 1, OLDER],
  ] as const) {
    it(`#5672: one look that fails, whichever it is, never opens an unfinished update or loses its way back: ${who}`, () => {
      const looks: Record<string, number> = {};
      const { record: older, before } = oldHome();
      for (const [what, name] of [
        ["note", NOTE],
        ["switch", /^update-switch\.json$/],
        ["back", /^update-back\.json$/],
        ["list", LIST],
        ["copy", COPY],
        ["link", /^\.record-copy-id-/],
        ["temporary file", /^\.record-copy-[0-9a-f]{12}$/],
      ] as const) {
        for (let nth = 1; ; nth += 1) {
          const home = join(tempDir("held-"), "h");
          mkdirSync(home, { mode: 0o700 });
          const record = join(home, "record.sqlite");
          copyFileSync(older, record);
          if (times > 0) endedStarts(home, times);
          const switched = (to: string) =>
            writeSwitch({ from: "1.0.0", to, kept: undefined, home, schema: BEFORE });
          switched(start === OLDER ? "2.0.0" : start.version);
          const free = failOnce(name, nth);
          let at = `${what}, look ${nth}`;
          if (start === OLDER) {
            // Its own part alone: this build's schema would migrate what it put back once more.
            let refused: unknown;
            try {
              backAt(home, OLDER);
            } catch (error) {
              refused = error;
            }
            if (!free()) break;
            // What stops it is that look, never a record it takes for one too new for it.
            if (refused !== undefined) expect(refused, at).toMatchObject({ code: "EBUSY" });
            else expect(schemaAt(record), at).toBe(BEFORE);
            // Its one read decides: it looks at either note again only once the record is back.
            if ((what === "note" || what === "switch") && nth > 1) {
              expect([schemaAt(record), markAt(record)], at).toEqual([BEFORE, BEFORE]);
              expect(rowsAt(record), at).toEqual(before);
            }
          } else {
            const said = heldAt(home, start);
            if (!free()) break;
            at += `: ${said.mode} ${said.why ?? ""}`;
            expect(said, at).not.toHaveProperty("copyGone");
            // Open only as it was before the update, and never as the update left it.
            if (said.mode === "open") expect(schemaAt(record), at).toBe(BEFORE);
            switched(readAttempt(home)?.version ?? "2.0.0");
          }
          looks[what] = nth;
          expect(markAt(record), at).toBe(BEFORE);
          // The version before still has every row, or puts it back now.
          if (schemaAt(record) === SCHEMA_VERSION) expect(backAt(home, OLDER), at).toBe("restored");
          expect([schemaAt(record), markAt(record)], at).toEqual([BEFORE, BEFORE]);
          expect(rowsAt(record), at).toEqual(before);
        }
      }
      // Each note is read once for one decision. The version before then removes two of them, the
      // record back: `rmSync` looks at a file before it removes it, and the switch is read once more
      // before that, as only the one decided on is retired. One left there by a look that failed
      // goes at a later start of it, as "each later start of the version before" below has it.
      expect([looks.note, looks.switch, looks.back]).toEqual(
        start === OLDER ? [2, 3, 1] : [1, 1, 1],
      );
      // The same version goes on from the changed record, and looks at no copy.
      const again = times === 1 && start.version === "2.0.0";
      for (const what of ["list", "copy", "link"])
        if (again) expect(looks[what], what).toBeUndefined();
        else expect(looks[what], what).toBeGreaterThan(1);
    }, 120_000);
  }

  it("#5672: doesn't write over a list of copies it couldn't read", () => {
    const { home } = oldHome();
    const made = endedStarts(home, 1);
    const list = readFileSync(join(home, WRITTEN_FILE), "utf8");
    // Read by nobody, and free to be written over.
    const free = holdFile(["read", LIST]);
    const db = new DatabaseSync(join(home, "record.sqlite"));
    expect(() => copyWith(db, home, 5)).toThrow("EBUSY");
    db.close();
    free();
    expect(readFileSync(join(home, WRITTEN_FILE), "utf8")).toBe(list);
    expect(isOwnCopy(home, made.copy)).toBe(true);
  });

  it("#5672: the app and `status` of a version before are told it is busy, not that the data was put back", async () => {
    const { home } = oldHome();
    endedStarts(home, 1);
    const raw = () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const socket = connectTcp(controlPath(home));
        let said = "";
        socket.on("data", (chunk: Buffer) => void (said += chunk.toString("utf8")));
        socket.on("error", reject);
        socket.on("end", () => resolve(JSON.parse(said) as Record<string, unknown>));
        socket.write('{"request":"status"}\n');
      });
    // As 0.2.99 reads it: `closedAs` in the app's host, and in the engine `closedLine` and `ask`.
    const olderApp = (said: Record<string, unknown>) => {
      switch (said.reason) {
        case "starting":
        case "settling":
          return "starting";
        case "held":
          return "held, and offers Go back";
        case "malformed":
        case "unknown request":
          return "too-old";
        default:
          return "no-answer";
      }
    };
    const olderStatus = (said: Record<string, unknown>) =>
      said.reason === "settling" || said.reason === "held"
        ? "It says what it takes this for, and how to go back."
        : said.reason === "busy"
          ? "The engine is busy; try again in a moment."
          : `The engine refused: ${String(said.reason)}.`;
    const free = holdFile(["read", NOTE]);
    const engine = await startEngine(options(home, { clock: manualClock(), runsOnItsOwn: true }));
    onTestFinished(() => engine.close());
    const said = await raw();
    expect(said).toMatchObject({ ok: false, version: "2.0.0", why: "blocked", service: true });
    expect(olderApp(said)).toBe("no-answer");
    expect(olderStatus(said)).toBe("The engine is busy; try again in a moment.");
    // This version's own readers get all of it.
    expect(await status(home)).toMatchObject({
      reason: "held",
      why: "blocked",
      detail: inUse(home, ATTEMPT_FILE),
    });
    await engine.close();
    free();
    // A reason they know is sent as it always was.
    for (let now = 2; now <= MAX_FAILED_STARTS; now += 1) heldAt(home, { version: "2.0.0", now });
    const failing = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => failing.close());
    const known = await raw();
    expect(known).toMatchObject({ reason: "held", why: "failing" });
    expect(olderApp(known)).toBe("held, and offers Go back");
  });

  it("#5672: says in whole sentences what an error without a code kept it from, and tells a note from a copy", async () => {
    const plain = (call: "renameSync" | "linkSync") => {
      const real = fs[call];
      const free = () => {
        Object.assign(fs, { [call]: real });
        syncBuiltinESMExports();
      };
      Object.assign(fs, {
        [call]: (from: string, to: string) => {
          if (NOTE.test(basename(to)) || COPY.test(basename(to))) throw new Error("No.");
          real(from, to);
        },
      });
      syncBuiltinESMExports();
      onTestFinished(free);
      return free;
    };
    for (const [call, why, detail, words] of [
      [
        "renameSync",
        "blocked",
        "The engine's note of this start couldn't be written.",
        "The engine 2.0.0 is not open to apps. The engine's note of this start couldn't be written. Your record is safe, and the engine is staying closed until it can go on. Once that is fixed, start it again.\n",
      ],
      [
        "linkSync",
        "no-copy",
        "The copy couldn't be written.",
        "The engine 2.0.0 is not open to apps. It could not keep a copy of its record before changing it, so it is staying closed and the update wasn't installed. The copy couldn't be written. To go back to the version before, run `clawtrate-engine update --back`.\n",
      ],
    ] as const) {
      const { home, record } = oldHome();
      const free = plain(call);
      const held = await startEngine(options(home, { clock: manualClock() }));
      onTestFinished(() => held.close());
      expect(await status(home)).toMatchObject({ why, detail });
      expect((await statusSaid(home)).words).toBe(words);
      await held.close();
      free();
      expect(schemaAt(record)).toBe(BEFORE);
    }
    // An engine from before says a code, or a part of a sentence: it stands in brackets, as it did.
    const older = { ok: false, reason: "held", why: "no-copy", version: "1.9.0" } as const;
    for (const detail of ["EACCES", "the copy could not be written"])
      expect(closedLine({ ...older, detail })).toContain(
        `before changing it (${detail}), so it is staying closed and the update wasn't installed. To go`,
      );
  });

  it("#5672: tells a file it isn't allowed to use from one another program has", () => {
    const { home } = oldHome();
    endedStarts(home, 1);
    const path = join(home, ATTEMPT_FILE);
    for (const [system, words] of [
      ["linux", `Clawtrate isn't allowed to open or change ${path}.`],
      ["win32", `Another program is using ${path}, or Clawtrate isn't allowed to change it.`],
    ] as const) {
      vi.spyOn(process, "platform", "get").mockReturnValue(system);
      const free = holdFile(["rename", NOTE, "EPERM"]);
      const said = heldAt(home, { version: "2.0.0", now: 5 });
      free();
      vi.restoreAllMocks();
      expect(said).toMatchObject({ why: "blocked", detail: words });
    }
  });

  it("#5672: says so when it can't note that it stays closed, with the record put back", () => {
    const { home, record, before } = oldHome();
    endedStarts(home);
    const free = holdFile(["rename", NOTE]);
    for (const now of [8, 9])
      expect(heldAt(home, { version: "2.0.0", now })).toMatchObject({
        why: "blocked",
        detail: inUse(home, ATTEMPT_FILE),
      });
    expect(rowsAt(record)).toEqual(before);
    free();
    expect(heldAt(home, { version: "2.0.0", now: 10 })).toMatchObject({ why: "failing" });
    expect(readAttempt(home)).toMatchObject({ held: true });
  });

  it("#5672: says the disk is full when it can't write its note", () => {
    const { home, record } = oldHome();
    const made = endedStarts(home, 1);
    const free = holdFile(["rename", NOTE, "ENOSPC"]);
    expect(() => openForStart(home, { version: "2.0.0", now: 5 })).toThrow(NO_SPACE_LINE);
    free();
    expect(undecided(record)).toEqual([SCHEMA_VERSION, BEFORE]);
    expect(readAttempt(home)).toEqual(made);
    expect(heldAt(home, { version: "2.0.0", now: 6 }).mode).toBe("closed");
  });

  it("#5672: says the disk is full, and not that the copy failed, when it can't write its first note", async () => {
    const { home, record, before } = oldHome();
    const free = holdFile(["rename", NOTE, "ENOSPC"]);
    const said = await appsOwn(home);
    expect(said).toBeInstanceOf(EngineHeldError);
    expect(said).toMatchObject({ why: "blocked", detail: "The disk is full." });
    // Later than the first, as each copy is named by its time.
    const clock = manualClock();
    clock.jump(5);
    const engine = await startEngine(options(home, { clock, runsOnItsOwn: true }));
    onTestFinished(() => engine.close());
    expect(await status(home)).toMatchObject({ why: "blocked", detail: "The disk is full." });
    expect((await statusSaid(home)).words).toBe(
      "The engine 2.0.0 is not open to apps. The disk is full. Your record is safe, and the engine is staying closed until it can go on. It tries again by itself every five minutes.\n",
    );
    await engine.close();
    // As it was, with nothing migrated and one copy.
    expect(undecided(record)).toEqual([BEFORE, BEFORE]);
    expect(rowsAt(record)).toEqual(before);
    expect(readAttempt(home)).toBeUndefined();
    const copies = readdirSync(home).filter((name) => COPY.test(name));
    expect(copies).toHaveLength(1);
    expect(isOwnCopy(home, copies[0]!)).toBe(true);
    free();
    expect(heldAt(home, { version: "2.0.0", now: 9 }).mode).toBe("closed");
  });

  it("#5672: opens although the note of its finished update can't be removed, and removes it at a later start", async () => {
    const { home, record } = oldHome();
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    const free = holdFile(["remove", NOTE], ["remove", /^update-switch\.json$/]);
    const clock = manualClock();
    const starting = startEngine(options(home, { clock }));
    await until(home, "settling");
    clock.advance(CLOSED_MS);
    const engine = await starting;
    onTestFinished(() => engine.close());
    expect(engine.held).toBeUndefined();
    await engine.close();
    expect(markAt(record)).toBe(SCHEMA_VERSION);
    // The next start finds both, still held.
    expect(heldAt(home, { version: "2.0.0", now: 5 }).mode).toBe("open");
    expect([readAttempt(home), readSwitch(home)]).not.toContain(undefined);
    free();
    expect(heldAt(home, { version: "2.0.0", now: 6 }).mode).toBe("open");
    expect([readAttempt(home), readSwitch(home)]).toEqual([undefined, undefined]);
  });

  it("#5672: the version before stays closed while the failed update's note can't be removed, so it can't stop the next one", () => {
    const { home, record, before } = oldHome();
    endedStarts(home);
    const free = holdFile(["remove", NOTE]);
    expect(heldAt(home, OLDER)).toMatchObject({
      why: "blocked",
      detail: inUse(home, ATTEMPT_FILE),
      schema: BEFORE,
    });
    expect(rowsAt(record)).toEqual(before);
    free();
  });

  it("#5672: each later start of the version before waits for that note too, and removes it once it can", () => {
    const { home, record } = oldHome();
    openDatabase(record).close();
    const db = new DatabaseSync(record);
    markOpened(db, SCHEMA_VERSION);
    db.close();
    // 3.0.0 failed on it and its copy is back already; this is the version before it.
    const [from, to] = [SCHEMA_VERSION, SCHEMA_VERSION + 1];
    writeAttempt(home, { version: "3.0.0", from, to, failures: MAX_FAILED_STARTS, copy: "gone" });
    const switched = { from: "2.0.0", to: "3.0.0", kept: undefined, home, schema: from };
    writeSwitch(switched);
    const free = holdFile(["remove", NOTE]);
    for (const now of [1, 2])
      expect(heldAt(home, { version: "2.0.0", now })).toMatchObject({
        why: "blocked",
        detail: inUse(home, ATTEMPT_FILE),
      });
    free();
    expect(heldAt(home, { version: "2.0.0", now: 3 }).mode).toBe("open");
    expect([readAttempt(home), readSwitch(home)]).toEqual([undefined, undefined]);
    // The switch alone left there is no more in the way.
    writeSwitch(switched);
    expect(heldAt(home, { version: "2.0.0", now: 4 }).mode).toBe("open");
    expect(readSwitch(home)).toBeUndefined();
  });

  it("#5672: names the file also while the record itself is held", async () => {
    const { home, record } = oldHome();
    endedStarts(home, 1);
    const other = new DatabaseSync(record);
    onTestFinished(() => void (other.isOpen && other.close()));
    other.exec("BEGIN IMMEDIATE");
    holdFile(["read", NOTE]);
    const said = await appsOwn(home);
    expect(said).toBeInstanceOf(EngineHeldError);
    expect(said).toMatchObject({ why: "blocked", detail: inUse(home, ATTEMPT_FILE) });
  });

  for (const [who, times, start] of [
    ["the version that failed three times", 3, { version: "2.0.0", now: 9 }],
    ["the version before", 1, OLDER],
  ] as const) {
    for (const [what, held, words] of [
      ["the copy can't be read", ["copy", COPY, "EACCES"], undefined],
      ["the list of copies is held", ["read", LIST], WRITTEN_FILE],
      ["the record is held", ["rename", /^record\.sqlite$/], "record.sqlite"],
      ["the copy's name can't be given again", ["link", COPY], undefined],
    ] as const) {
      it(`#5672: ${who} says what blocks putting the record back, and does it once that is gone: ${what}`, () => {
        const { home, record, before } = oldHome();
        const made = endedStarts(home, times);
        if (what.includes("name")) rmSync(join(home, made.copy));
        const files = copyFiles(home);
        const free = holdFile([...held] as Held);
        for (let press = 1; press <= 2; press += 1) {
          const said = heldAt(home, start);
          expect(said).toMatchObject({ mode: "held", why: "blocked", schema: SCHEMA_VERSION });
          expect(said).not.toHaveProperty("copyGone");
          const name = held[0] === "link" ? made.copyLink! : (words ?? made.copy);
          expect(said.detail).toContain(join(home, name));
        }
        free();
        expect(copyFiles(home)).toEqual(files);
        expect(undecided(record)).toEqual([SCHEMA_VERSION, BEFORE]);
        expect(readAttempt(home)).toEqual(made);
        if (start === OLDER) expect(backAt(home, start)).toBe("restored");
        else expect(heldAt(home, start)).toMatchObject({ why: "failing", schema: BEFORE });
        expect(rowsAt(record)).toEqual(before);
      });
    }
  }
});

/**
 * Has SQLite refuse the record with `errcode`, and the system refuse to open `file` with `code`, as on
 * Windows while another program has the file, or for another cause: a stand-in, as no file is held
 * like that elsewhere. From the `nth` opening on, `times` times, or until what it gives is called.
 */
function refuseRecord(
  record: string,
  { errcode = 14, file = record, code = "EBUSY" as string | null, nth = 1, times = Infinity },
): { free: () => void; met: () => boolean } {
  const { openSync } = fs;
  const { exec } = DatabaseSync.prototype;
  const opened = new WeakSet<DatabaseSync>();
  let openings = 0;
  const refuses = () => openings >= nth && openings < nth + times;
  // At a connection's first words, as SQLite reads no byte of the file before.
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (basename(this.location() ?? "") === basename(record) && !opened.has(this)) {
      opened.add(this);
      openings += 1;
      if (refuses())
        throw Object.assign(new Error("unable to open"), { code: "ERR_SQLITE_ERROR", errcode });
    }
    exec.call(this, sql);
  });
  fs.openSync = ((...args: Parameters<typeof openSync>) => {
    if (args[0] !== file || code === null || !refuses()) return openSync(...args);
    throw Object.assign(new Error(`${code}: open`), { code, syscall: "open", path: file });
  }) as typeof openSync;
  syncBuiltinESMExports();
  const free = () => {
    spy.mockRestore();
    fs.openSync = openSync;
    syncBuiltinESMExports();
  };
  onTestFinished(free);
  return { free, met: () => openings >= nth };
}

describe("a start while another program has the record", () => {
  /** A record this version opened to apps before, with nothing left to decide. */
  function openHome() {
    const { home, record } = oldHome();
    openDatabase(record).close();
    const db = new DatabaseSync(record);
    markOpened(db, SCHEMA_VERSION);
    db.close();
    return { home, record };
  }
  const appsOwn = (home: string) => {
    const { control: _, ...own } = options(home, { clock: manualClock() });
    return startEngine(own).catch((error: unknown) => error);
  };
  /** Every file of the record in `home`, by its name, as it is on the disk. */
  const files = (home: string) =>
    Object.fromEntries(
      readdirSync(home)
        .filter((name) => name.startsWith("record") || name === ATTEMPT_FILE)
        .map((name) => [
          name,
          `${lstatSync(join(home, name)).ino} ${readFileSync(join(home, name), "base64")}`,
        ]),
    );
  const named = (file: string) => ({
    ...{ why: "blocked", detail: `Another program is using ${file}.` },
    ...{ record: true, failures: 0, copyGone: false },
  });
  const openedAgain = async (home: string, record: string, rows: Record<string, string[]>) => {
    const again = heldAt(home, { version: "2.0.0", now: 9 });
    expect(again.mode).toBe("open");
    expect(rowsAt(record)).toEqual(rows);
  };

  it("#8820: says that another program is using the record it has locked, leaves it as it is, and opens once it is let go", async () => {
    const { home, record } = openHome();
    const rows = rowsAt(record);
    // A lock as SQLite takes it, from another connection: here on every system.
    const other = new DatabaseSync(record);
    onTestFinished(() => void (other.isOpen && other.close()));
    other.exec("BEGIN EXCLUSIVE");
    const before = files(home);
    for (let press = 1; press <= 2; press += 1) {
      const said = await appsOwn(home);
      expect(said).toBeInstanceOf(EngineHeldError);
      expect(said).toMatchObject(named(record));
      expect(files(home)).toEqual(before);
    }
    other.exec("ROLLBACK");
    other.close();
    await openedAgain(home, record, rows);
  });

  it.each(["record.sqlite", "record.sqlite-wal"])(
    "#8820: says so where the system refuses the file, and names it: %s",
    async (name) => {
      const { home, record } = openHome();
      const rows = rowsAt(record);
      const before = files(home);
      const { free } = refuseRecord(record, { file: join(home, name) });
      for (let press = 1; press <= 2; press += 1)
        expect(await appsOwn(home)).toMatchObject(named(join(home, name)));
      free();
      expect(files(home)).toEqual(before);
      await openedAgain(home, record, rows);
    },
  );

  it.each([
    ["this user may not open it, on Windows", { code: "EPERM" }],
    ["this user may not open it", { code: "EACCES" }],
    ["SQLite can't open it and the system can", { code: null }],
    ["the disk is full", { errcode: 13, code: null }],
    ["it is damaged", { errcode: 11, code: null }],
  ])("#8820: names no other program when that isn't why: %s", async (_why, how) => {
    const { home, record } = openHome();
    const before = files(home);
    const { free } = refuseRecord(record, how);
    const said = await appsOwn(home);
    expect(said).toMatchObject({ code: "ERR_SQLITE_ERROR", message: "unable to open" });
    free();
    expect(files(home)).toEqual(before);
  });

  it("#8820: refuses a damaged record and one from a newer version as before, and changes neither", async () => {
    const damaged = openHome();
    writeFileSync(damaged.record, "No record. ".repeat(1000));
    const newer = openHome();
    const db = new DatabaseSync(newer.record);
    db.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'schema_version'`);
    db.close();
    for (const [{ home }, said] of [
      [damaged, { errcode: 26 }],
      [newer, { name: "RecordTooNewError" }],
    ] as const) {
      const before = files(home);
      expect(await appsOwn(home)).toMatchObject(said);
      expect(files(home)).toEqual(before);
    }
  });

  const held = { why: "blocked", record: true };
  const unread = { errcode: 3850 };
  const short = { errcode: 3850, code: null };
  // What a start says when its first look is refused, and when its second is.
  it.each([
    ["another program has it", {}, [held, held]],
    ["it is locked", { errcode: 5, code: null }, [held, held]],
    ["a part of it is locked", { errcode: 6, code: null }, [held, held]],
    ["Windows lets go of it before it is asked for", short, [{ mode: "closed" }, unread]],
    ["it can't be read a second time either", { ...short, times: 2 }, [unread, unread]],
  ])(
    "#8820: whichever look at the record is refused, never opens an unfinished update or starts a record of its own: %s",
    (_why, how, says) => {
      let looks = 0;
      for (let nth = 1; ; nth += 1) {
        const { home, record, before } = oldHome();
        endedStarts(home, 1);
        const refused = refuseRecord(record, { times: 1, ...how, nth });
        let said: unknown;
        try {
          said = heldAt(home, { version: "2.0.1", now: 9 });
        } catch (error) {
          said = error;
        }
        refused.free();
        if (!refused.met()) break;
        looks = nth;
        expect(said, `look ${nth}`).toMatchObject(says[nth - 1]!);
        expect([schemaAt(record), markAt(record)], `look ${nth}`).toEqual([SCHEMA_VERSION, BEFORE]);
        expect(backAt(home, OLDER), `look ${nth}`).toBe("restored");
        expect(rowsAt(record), `look ${nth}`).toEqual(before);
      }
      expect(looks).toBe(2);
    },
  );

  it("#8820: goes on with an unfinished update for what it is when its record is read-only", () => {
    const { home, record, before } = oldHome();
    endedStarts(home, 1);
    chmodSync(record, 0o444);
    expect(heldAt(home, { version: "2.0.1", now: 9 }).mode).toBe("closed");
    expect(markAt(record)).toBe(BEFORE);
    expect(backAt(home, OLDER)).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#8820: makes no record in the place of one that went away while it was looked at", () => {
    const { home, record } = oldHome();
    endedStarts(home, 1);
    const { exec } = DatabaseSync.prototype;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      // Only at the first look at the record: `engine.lock` is opened before it.
      if (basename(this.location() ?? "") !== "record.sqlite" || existsSync(`${record}.away`))
        return exec.call(this, sql);
      renameSync(record, `${record}.away`);
      throw Object.assign(new Error("unable to open"), { errcode: 14 });
    });
    onTestFinished(() => spy.mockRestore());
    expect(() => heldAt(home, { version: "2.0.1", now: 9 })).toThrow("unable to open");
    expect(existsSync(`${record}.away`)).toBe(true);
    expect(existsSync(record)).toBe(false);
  });
});

describe("a start that can't read a file it decides by", () => {
  /** The version before put its copy back over a failed update's record, and was killed right after. */
  function killedAsItWasPutBack() {
    const { home, record } = oldHome();
    const made = endedStarts(home, 1);
    restoreSeam.afterReplace = () => {
      throw new Error("Killed.");
    };
    onTestFinished(() => (restoreSeam.afterReplace = undefined));
    expect(() => backAt(home, OLDER)).toThrow("Killed.");
    restoreSeam.afterReplace = undefined;
    // Both are left, as nothing came after the record was replaced.
    expect(readAttempt(home)).toEqual(made);
    expect(isOwnCopy(home, made.copy)).toBe(true);
    expect([schemaAt(record), markAt(record)]).toEqual([BEFORE, BEFORE]);
    return { home, record, made };
  }

  it.each([
    ["the schema the copy has", BEFORE],
    ["a later one", BEFORE - 1],
  ])(
    "#8670: what was written since a copy was put back is in the next update's own copy, at %s",
    (_where, from) => {
      const { home, record, made } = killedAsItWasPutBack();
      writeAttempt(home, { ...made, from });
      // The version before opens it, unable to read that note, and the person writes on.
      const db = new DatabaseSync(record);
      db.exec("INSERT INTO meta (key, value) VALUES ('written-since', 'A new message')");
      db.close();
      const since = rowsAt(record);
      const again = heldAt(home, { version: "2.0.0", now: 30 });
      expect(again.mode).toBe("closed");
      const { copy } = readAttempt(home)!;
      expect(copy).not.toBe(made.copy);
      // That start is interrupted too, and the version before puts the copy back.
      expect(backAt(home, { ...OLDER, now: 40 })).toBe("restored");
      expect(rowsAt(record)).toEqual(since);
    },
  );

  it("#8670: a start with no room keeps to one copy, until the record is used again", () => {
    const { home, record } = oldHome();
    const free = noRoomToMigrate();
    const start = (now: number) => () => heldAt(home, { version: "2.0.0", now });
    const copies = () => readdirSync(home).filter((name) => COPY.test(name));
    expect(start(5)).toThrow(NO_SPACE_LINE);
    const first = readAttempt(home)!.copy;
    expect(start(6)).toThrow(NO_SPACE_LINE);
    expect(readAttempt(home)!.copy).toBe(first);
    expect(copies()).toEqual([first]);
    // The version before runs in between, and the person writes on.
    const db = new DatabaseSync(record);
    db.exec("INSERT INTO meta (key, value) VALUES ('written-since', 'A new message')");
    db.close();
    const since = rowsAt(record);
    free();
    expect(start(8)().mode).toBe("closed");
    expect(readAttempt(home)!.copy).not.toBe(first);
    expect(backAt(home, OLDER)).toBe("restored");
    expect(rowsAt(record)).toEqual(since);
  });

  it("#8670: a message only in the write-ahead file, after a start with no room, is in the next update's own copy", async () => {
    const { home, record } = oldHome();
    const free = noRoomToMigrate();
    expect(() => heldAt(home, { version: "2.0.0", now: 5 })).toThrow(NO_SPACE_LINE);
    free();
    const first = readAttempt(home)!.copy;
    const as = () => lstatSync(record, { bigint: true });
    const { ino, mtimeNs, size } = as();
    // The version before takes a message, and is killed before the record's own file has it.
    const child = spawn(
      process.execPath,
      [
        ...["--input-type=module", "--eval"],
        `import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1]);
db.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO meta (key, value) VALUES ('written-since', 'A new message')");
process.kill(process.pid, "SIGKILL");`,
        record,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    await new Promise((resolve) => child.once("close", resolve));
    expect(as()).toMatchObject({ ino, mtimeNs, size });
    expect(lstatSync(`${record}-wal`).size).toBeGreaterThan(0);
    expect(heldAt(home, { version: "2.0.0", now: 8 }).mode).toBe("closed");
    expect(readAttempt(home)!.copy).not.toBe(first);
    expect(backAt(home, OLDER)).toBe("restored");
    expect(rowsAt(record).meta).toContain('{"key":"written-since","value":"A new message"}');
  });

  it("#8670: a start that can't tell whether an updater holds new starts off changes nothing", () => {
    const { home, record, before } = oldHome();
    const updater = takeHomeLock(home, RETURN_LOCK);
    onTestFinished(() => updater.release());
    const free = failOnce(/^engine-return\.lock$/, 1);
    expect(() => heldAt(home, { version: "2.0.0", now: 9 })).toThrow("engine-return.lock");
    expect(free()).toBe(true);
    expect(schemaAt(record)).toBe(BEFORE);
    expect(rowsAt(record)).toEqual(before);
    expect(readAttempt(home)).toBeUndefined();
  });

  it("#8670: a record that can't be looked at for a moment is never taken for none", () => {
    let stopped = 0;
    for (let nth = 1; ; nth += 1) {
      const { home, record, before } = oldHome();
      endedStarts(home, 1);
      const free = failOnce(/^record\.sqlite$/, nth);
      let said: unknown;
      try {
        said = heldAt(home, { version: "2.0.1", now: 9 }).mode;
      } catch (error) {
        said = (error as NodeJS.ErrnoException).code;
      }
      if (!free()) break;
      // It stops, or goes on with the unfinished update for what it is.
      expect(["EBUSY", "held", "closed"], `look ${nth}`).toContain(said);
      if (said !== "closed") stopped += 1;
      expect([schemaAt(record), markAt(record)], `look ${nth}`).toEqual([SCHEMA_VERSION, BEFORE]);
      expect(backAt(home, OLDER), `look ${nth}`).toBe("restored");
      expect(rowsAt(record), `look ${nth}`).toEqual(before);
    }
    expect(stopped).toBeGreaterThanOrEqual(2);
  });

  it("#8670: opens a record whose permissions keep it from being written, as before", () => {
    const { home, record } = oldHome();
    chmodSync(record, 0o400);
    expect(heldAt(home, { version: "2.0.0", now: 9 }).mode).toBe("closed");
  });

  it("#8670: names the engine's lock when another program has its file, and an engine when one runs", async () => {
    const { home, record } = oldHome();
    const lock = join(home, "engine.lock");
    takeHomeLock(home).release();
    const { free } = refuseRecord(lock, {});
    const { control: _, ...own } = options(home, { clock: manualClock() });
    for (let press = 1; press <= 2; press += 1)
      await expect(startEngine(own)).rejects.toMatchObject({
        ...{ why: "blocked", record: true, detail: `Another program is using ${lock}.` },
      });
    free();
    const running = takeHomeLock(home);
    await expect(startEngine(own)).rejects.toThrow(HomeInUseError);
    running.release();
    expect([schemaAt(record), markAt(record)]).toEqual([BEFORE, BEFORE]);
    expect(heldAt(home, { version: "2.0.0", now: 9 }).mode).toBe("closed");
  });
});

describe("a copy whose own name alone was removed", () => {
  it("#5673: is still the way back once another version goes on with the update", () => {
    const { home, record, before } = oldHome();
    const made = endedStarts(home);
    rmSync(join(home, made.copy));
    expect(heldAt(home, { version: "2.0.1", now: 8 })).toMatchObject({
      mode: "closed",
      attempt: { version: "2.0.1", copy: made.copy, copyLink: made.copyLink, failures: 1 },
    });
    expect(markAt(record)).toBe(BEFORE);
    expect(backAt(home, OLDER)).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5673: is put back by the version before", () => {
    const { home, record, before } = oldHome();
    const made = endedStarts(home, 1);
    writeSwitch({ from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: BEFORE });
    rmSync(join(home, made.copy));
    expect(backAt(home, OLDER)).toBe("restored");
    expect(rowsAt(record)).toEqual(before);
  });

  it("#5673: another version stays closed while that name can't be given again", () => {
    const { home, record } = oldHome();
    const made = endedStarts(home);
    rmSync(join(home, made.copy));
    const free = holdFile(["link", COPY]);
    expect(heldAt(home, { version: "2.0.1", now: 8 })).toMatchObject({ why: "blocked" });
    expect(markAt(record)).toBe(BEFORE);
    expect(readAttempt(home)).toEqual(made);
    free();
    expect(heldAt(home, { version: "2.0.1", now: 9 }).mode).toBe("closed");
  });

  it("#5673: a start no service runs still names a newer version when the copy is gone", async () => {
    const { home } = oldHome();
    const made = endedStarts(home);
    for (const name of [made.copy, made.copyLink!]) rmSync(join(home, name));
    const held = await startEngine(options(home, { clock: manualClock() }));
    onTestFinished(() => held.close());
    const { words } = await statusSaid(home);
    expect(words).toContain("install a newer version once there is one");
    expect(words).not.toMatch(/service install|update --back/);
  });

  /** Runs one start in a process of its own, killed after its `step`th change of a file. */
  const KILLED_START = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
const [opening, home, version, reads, step] = process.argv.slice(1);
let steps = 0;
const did = () => {
  if ((steps += 1) !== Number(step)) return;
  fs.writeSync(1, "killed\\n");
  process.kill(process.pid, "SIGKILL");
};
for (const [on, calls] of [
  [fs, ["linkSync", "renameSync", "rmSync", "copyFileSync"]],
  [DatabaseSync.prototype, ["exec", "close"]],
])
  for (const call of calls) {
    const real = on[call];
    on[call] = function (...args) {
      const said = real.apply(this, args);
      did();
      return said;
    };
  }
syncBuiltinESMExports();
const { openForStart } = await import(opening);
openForStart(home, { version, reads: Number(reads), now: 30 });
fs.writeSync(1, "done\\n");
process.kill(process.pid, "SIGKILL");
`;
  it.each([
    ["another version", "2.0.1"],
    ["the version that made it", "2.0.0"],
  ])(
    "#5673: leaves the way back to every chat wherever a start ends: %s",
    async (_who, version) => {
      const killedAt = async (step: number): Promise<boolean> => {
        const { home, record, before } = oldHome();
        const made = endedStarts(home);
        rmSync(join(home, made.copy));
        const opening = new URL("../src/record-switch.ts", import.meta.url).href;
        const child = spawn(
          process.execPath,
          [
            ...["--input-type=module", "--eval", KILLED_START],
            ...[opening, home, version, String(SCHEMA_VERSION), String(step)],
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        let said = "";
        child.stdout.on("data", (chunk: Buffer) => void (said += chunk.toString("utf8")));
        await new Promise((resolve) => child.once("close", resolve));
        expect(["killed", "done"], `step ${step}`).toContain(said.trim());
        // Never opened to apps by a start that ended, and back whole at the version before.
        expect(markAt(record), `step ${step}`).toBe(BEFORE);
        if (schemaAt(record) === SCHEMA_VERSION) expect(backAt(home, OLDER)).toBe("restored");
        expect(rowsAt(record), `step ${step}`).toEqual(before);
        return said.trim() === "killed";
      };
      let last = 0;
      let tried = 0;
      const lanes = Array.from({ length: 4 }, async () => {
        while (await killedAt((last += 1))) tried += 1;
      });
      await Promise.allSettled(lanes);
      await Promise.all(lanes);
      expect(tried).toBeGreaterThanOrEqual(10);
    },
    120_000,
  );
});
