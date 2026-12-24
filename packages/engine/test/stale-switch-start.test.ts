// A home whose update from 1.0.0 to 2.0.0 was cut short, with 3.0.0 put in use since, as an app
// adding the computer again does. The notes that update left would send 1.0.0, added back later, on
// to 2.0.0, which can't read the record 3.0.0 opened, or is no longer there. A start of 3.0.0 that
// opened the record to apps ends them, under the update lock (activation.ts), and nothing else does.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { SWITCH_NOT_ENDED_LINE } from "../src/activation.ts";
import { askControl, type ControlAnswer } from "../src/control.ts";
import { SWITCH_FILE } from "../src/record-copy.ts";
import {
  BACK_FILE,
  MAX_FAILED_STARTS,
  OPENED_KEY,
  openedFor,
  openForStart,
  writeAttempt,
  writeBack,
  writeSwitch,
  type PendingSwitch,
} from "../src/record-switch.ts";
import { openDatabase, RecordTooNewError, SCHEMA_VERSION } from "../src/schema.ts";
import { startEngine, type Engine, type StartEngineOptions } from "../src/start.ts";
import { UPDATE_LOCK } from "../src/update.ts";
import type * as Update from "../src/update.ts";
import { BEFORE_LAST_MIGRATION } from "./helpers.ts";
import { owner, SECRET } from "./socket.ts";

/** Called with the update lock just taken, before anything is looked at again under it. */
const lock: { taken?: (() => void) | undefined } = {};
vi.mock("../src/update.ts", async (actual) => {
  const real = await actual<typeof Update>();
  return {
    ...real,
    tryUpdateLock: (root: string) => {
      const letGo = real.tryUpdateLock(root);
      if (letGo !== undefined) {
        try {
          lock.taken?.();
        } catch (error) {
          letGo();
          throw error;
        }
      }
      return letGo;
    },
  };
});
afterEach(() => (lock.taken = undefined));

const CHILD = fileURLToPath(new URL("./held-start-child.ts", import.meta.url));
const UPDATE = new URL("../src/update.ts", import.meta.url).href;
const BEFORE = SCHEMA_VERSION - 1;

interface Place {
  home: string;
  root: string;
  record: string;
}

/** 1.0.0's home, its record opened to apps at the schema before the last, and its program folders. */
function place(): Place {
  const top = tempDir("stale-switch-");
  const [home, root] = [join(top, "h"), join(top, "program")];
  mkdirSync(home, { mode: 0o700 });
  const record = join(home, "record.sqlite");
  writeFileSync(record, "", { mode: 0o600 });
  openDatabase(record).close();
  const db = new DatabaseSync(record);
  db.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
    INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');`);
  db.close();
  for (const version of ["1.0.0", "2.0.0", "3.0.0"]) {
    mkdirSync(join(root, version), { recursive: true });
  }
  symlinkSync("3.0.0", join(root, "current"));
  return { home, root, record };
}

/** Points `current` at `version`, its folder there, as an install does. */
function putInUse(root: string, version: string): void {
  mkdirSync(join(root, version), { recursive: true });
  symlinkSync(version, join(root, ".current-next"));
  renameSync(join(root, ".current-next"), join(root, "current"));
}

const pair = (home: string, from: string, to: string): PendingSwitch => ({
  from,
  to,
  kept: undefined,
  home,
  schema: BEFORE,
});

/** The bytes of both notes, undefined for one not there. */
const notes = (home: string) =>
  [SWITCH_FILE, BACK_FILE].map((name) =>
    existsSync(join(home, name)) ? readFileSync(join(home, name), "utf8") : undefined,
  );
const NONE = [undefined, undefined];

/** The record's schema, and the one it was last opened to apps at. */
function schemas(record: string): [number, number] {
  const db = new DatabaseSync(record);
  try {
    const said = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    return [Number(said?.value), openedFor(db)];
  } finally {
    db.close();
  }
}

const status = (home: string): Promise<ControlAnswer> =>
  askControl(home, { request: "status" }, process.platform).catch(() => ({
    ok: false,
    reason: "none",
  }));

/** 2.0.0's start in a process of its own, killed while still closed, or with its mark just written. */
async function killed(home: string, at: "settling" | "marked"): Promise<void> {
  const child = spawn(process.execPath, [CHILD, home, at], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
  try {
    if (at === "marked") await expect.poll(() => said, { timeout: 20_000 }).toContain("marked\n");
    else await expect.poll(async () => (await status(home)).reason, { timeout: 20_000 }).toBe(at);
  } finally {
    // Also when the poll fails, which is then what the test reports.
    child.kill("SIGKILL");
    await ended;
  }
}

/** A start of `version`, which opens as soon as its checks are done. */
async function start(
  { home, root }: Place,
  more: Partial<StartEngineOptions> = {},
): Promise<Engine> {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    version: "3.0.0",
    programRoot: root,
    control: { platform: process.platform },
    closedMs: 0,
    ...more,
  });
  onTestFinished(() => engine.close());
  return engine;
}

/** The turn limit, set by the owner over the engine's own socket: a change only its record has. */
async function setLimit(engine: Engine, minutes: number): Promise<void> {
  const me = await owner(engine.port);
  me.send({
    t: "command",
    id: `limit-${minutes}`,
    kind: "settings.set",
    payload: { turnLimitMinutes: minutes },
  });
  for (;;) {
    const frame = await me.next();
    if (frame.t !== "result") continue;
    expect(frame).toMatchObject({ ok: true });
    break;
  }
  me.socket.close();
}

function limitAt(record: string): number {
  const db = new DatabaseSync(record);
  try {
    return Number(db.prepare("SELECT turn_limit_minutes AS n FROM settings").get()?.n);
  } finally {
    db.close();
  }
}

/** What a start of 1.0.0, which reads the schema before the last, is refused with. */
function refusalOf1({ home, root }: Place): unknown {
  try {
    const { db, lock: held } = openForStart(home, {
      version: "1.0.0",
      now: Date.now(),
      reads: BEFORE,
      root,
    });
    db.close();
    held.release();
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Each way an update to 2.0.0 is cut short, and the notes it leaves. */
const CUT_SHORT: [string, (home: string) => Promise<void>][] = [
  [
    "SWITCH, 2.0.0 not committed",
    async (home) => {
      writeSwitch(pair(home, "1.0.0", "2.0.0"));
      await killed(home, "settling");
    },
  ],
  [
    "SWITCH and BACK, 2.0.0 committed",
    async (home) => {
      await killed(home, "marked");
      writeBack(pair(home, "1.0.0", "2.0.0"));
      writeSwitch(pair(home, "1.0.0", "2.0.0"));
    },
  ],
  [
    "BACK alone, 2.0.0 committed",
    async (home) => {
      await killed(home, "marked");
      writeBack(pair(home, "1.0.0", "2.0.0"));
    },
  ],
];

describe("the notes of an update cut short, with a third version in use since", () => {
  for (const [state, cut] of CUT_SHORT) {
    for (const folders of ["kept", "removed"] as const) {
      it(`#312: ${state}, program folders ${folders}: 1.0.0 added back stays in use and refuses the newer record, and 3.0.0 runs again with everything`, async () => {
        const at = place();
        await cut(at.home);
        if (folders === "removed") {
          for (const version of ["1.0.0", "2.0.0"])
            rmSync(join(at.root, version), { recursive: true });
        }
        const third = await start(at);
        expect(await status(at.home)).toMatchObject({ ok: true, version: "3.0.0", running: true });
        expect(notes(at.home)).toEqual(NONE);
        expect(existsSync(join(at.root, UPDATE_LOCK))).toBe(false);
        await setLimit(third, 47);
        await third.close();
        expect(schemas(at.record)).toEqual([SCHEMA_VERSION, SCHEMA_VERSION]);

        putInUse(at.root, "1.0.0");
        expect(refusalOf1(at)).toBeInstanceOf(RecordTooNewError);
        expect(readlinkSync(join(at.root, "current"))).toBe("1.0.0");
        expect(limitAt(at.record)).toBe(47);

        putInUse(at.root, "3.0.0");
        await (await start(at)).close();
        expect(limitAt(at.record)).toBe(47);
      }, 60_000);
    }
  }

  it("#312: they stay while 3.0.0 migrates and has not committed, and after it is stopped, so 1.0.0 opens its own record", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    const before = notes(at.home);
    const stop = new AbortController();
    const starting = start(at, { closedMs: 10 * 60_000, stop: stop.signal });
    await expect
      .poll(async () => (await status(at.home)).reason, { timeout: 20_000 })
      .toBe("settling");
    expect(schemas(join(at.home, copies(at.home)[0]!))).toEqual([BEFORE, BEFORE]);
    expect(notes(at.home)).toEqual(before);
    stop.abort();
    await expect(starting).rejects.toThrow();
    expect(notes(at.home)).toEqual(before);
    expect(schemas(at.record)).toEqual([BEFORE, BEFORE]);
    putInUse(at.root, "1.0.0");
    expect(refusalOf1(at)).toBeUndefined();
    expect(readlinkSync(join(at.root, "current"))).toBe("1.0.0");
  }, 60_000);

  it("#312: they stay while 3.0.0 holds the record closed", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    writeAttempt(at.home, {
      version: "3.0.0",
      from: BEFORE,
      to: SCHEMA_VERSION,
      failures: MAX_FAILED_STARTS,
      copy: "record.before-schema-1.sqlite",
    });
    const before = notes(at.home);
    const third = await start(at);
    expect(third.held).toEqual({ why: "failing" });
    expect(notes(at.home)).toEqual(before);
    await third.close();
    expect(schemas(at.record)).toEqual([BEFORE, BEFORE]);
  });

  it("#312: they stay while a live update holds its lock, 3.0.0 open all the same, and go at the next start once it has ended", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    writeBack(pair(at.home, "1.0.0", "2.0.0"));
    const before = notes(at.home);
    const updater = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { tryUpdateLock } = await import(${JSON.stringify(UPDATE)});
         if (tryUpdateLock(process.argv[1]) === undefined) process.exit(1);
         process.stdout.write("held\\n");
         setInterval(() => {}, 1000);`,
        at.root,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const ended = new Promise((resolve) => updater.once("exit", resolve));
    onTestFinished(() => void updater.kill("SIGKILL"));
    let said = "";
    updater.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await expect.poll(() => said, { timeout: 20_000 }).toBe("held\n");
    const held = readFileSync(join(at.root, UPDATE_LOCK), "utf8");
    const third = await start(at);
    expect(await status(at.home)).toMatchObject({ ok: true, version: "3.0.0", running: true });
    expect(notes(at.home)).toEqual(before);
    expect(readFileSync(join(at.root, UPDATE_LOCK), "utf8")).toBe(held);
    await third.close();
    updater.kill("SIGKILL");
    await ended;
    // Its lock is still there, of a process that ended: taken over.
    expect(readFileSync(join(at.root, UPDATE_LOCK), "utf8")).toBe(held);
    await start(at);
    expect(notes(at.home)).toEqual(NONE);
    expect(existsSync(join(at.root, UPDATE_LOCK))).toBe(false);
  }, 60_000);

  /** Notes, or a `current`, that a start of 3.0.0 leaves as they are. */
  const LEFT: [string, (at: Place) => void][] = [
    ["a note of going back from 3.0.0", ({ home }) => writeBack(pair(home, "2.0.0", "3.0.0"))],
    ["a note of going back to 3.0.0", ({ home }) => writeBack(pair(home, "3.0.0", "4.0.0"))],
    [
      "SWITCH and BACK of different updates",
      ({ home }) => {
        writeSwitch(pair(home, "1.0.0", "2.0.0"));
        writeBack(pair(home, "2.0.0", "2.5.0"));
      },
    ],
    [
      "a SWITCH that can't be read beside a BACK",
      ({ home }) => {
        writeFileSync(join(home, SWITCH_FILE), '{"from":"1.0.0"');
        writeBack(pair(home, "1.0.0", "2.0.0"));
      },
    ],
    [
      "a BACK that names no version beside a SWITCH",
      ({ home }) => {
        writeSwitch(pair(home, "1.0.0", "2.0.0"));
        writeFileSync(join(home, BACK_FILE), '{"from":"1.0.0","to":7}');
      },
    ],
    [
      "current at another version",
      ({ home, root }) => {
        writeSwitch(pair(home, "1.0.0", "2.0.0"));
        putInUse(root, "1.0.0");
      },
    ],
  ];
  for (const [what, make] of LEFT) {
    it(`#312: a start of 3.0.0 leaves ${what} alone`, async () => {
      const at = place();
      make(at);
      const before = notes(at.home);
      let taken = 0;
      lock.taken = () => (taken += 1);
      await start(at);
      expect(await status(at.home)).toMatchObject({ ok: true, version: "3.0.0" });
      expect(notes(at.home)).toEqual(before);
      expect(taken).toBe(0);
    });
  }

  it("#312: what changed as the lock was taken is looked at again: another update's notes, or another version in use, are left", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    let taken = 0;
    lock.taken = () => {
      taken += 1;
      writeBack(pair(at.home, "3.0.0", "4.0.0"));
      writeSwitch(pair(at.home, "3.0.0", "4.0.0"));
    };
    await (await start(at)).close();
    expect(taken).toBe(1);
    expect(notes(at.home).map((note) => note && JSON.parse(note).to)).toEqual(["4.0.0", "4.0.0"]);

    rmSync(join(at.home, BACK_FILE));
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    const before = notes(at.home);
    lock.taken = () => {
      taken += 1;
      putInUse(at.root, "1.0.0");
    };
    await (await start(at)).close();
    expect(taken).toBe(2);
    expect(notes(at.home)).toEqual(before);
    expect(readlinkSync(join(at.root, "current"))).toBe("1.0.0");
    expect(existsSync(join(at.root, UPDATE_LOCK))).toBe(false);
  });

  it("#312: a failure to end them never stops 3.0.0: it says so, stays open, and the next start tries again", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    const before = notes(at.home);
    lock.taken = () => {
      throw Object.assign(new Error("EACCES: /private/place"), { code: "EACCES" });
    };
    const lines: string[] = [];
    const third = await start(at, { log: (line) => lines.push(line) });
    expect(await status(at.home)).toMatchObject({ ok: true, version: "3.0.0", running: true });
    await setLimit(third, 47);
    expect(lines).toEqual([SWITCH_NOT_ENDED_LINE]);
    expect(notes(at.home)).toEqual(before);
    await third.close();
    lock.taken = undefined;
    await start(at, { log: (line) => lines.push(line) });
    expect(notes(at.home)).toEqual(NONE);
    expect(lines).toEqual([SWITCH_NOT_ENDED_LINE]);
  });

  it("#312: a log that fails as it says so leaves 3.0.0 open all the same", async () => {
    const at = place();
    writeSwitch(pair(at.home, "1.0.0", "2.0.0"));
    const before = notes(at.home);
    lock.taken = () => {
      throw Object.assign(new Error("EACCES: /private/place"), { code: "EACCES" });
    };
    const lines: string[] = [];
    const third = await start(at, {
      log: (line) => {
        lines.push(line);
        throw new Error("The log failed.");
      },
    });
    expect(await status(at.home)).toMatchObject({ ok: true, version: "3.0.0", running: true });
    await setLimit(third, 47);
    expect(lines).toEqual([SWITCH_NOT_ENDED_LINE]);
    expect(notes(at.home)).toEqual(before);
  });
});

/** The copies of the record made before a migration. */
function copies(home: string): string[] {
  return readdirSync(home).filter((name) => name.startsWith("record.before-schema-"));
}
