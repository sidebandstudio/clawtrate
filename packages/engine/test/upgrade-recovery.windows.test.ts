// #312: an update that migrates the record, as the desktop app's engine starts on it, with no
// control socket, on every system and in CI's Windows job. The home is a real one: two bots and a
// hand-off between them, run through the engine with scripted agents, and a turn limit set, its
// record then made again as the release at the schema before the last migration keeps it
// (`recordAt`). A start copies the record, writes its note of the start
// (`engine-start.json`), migrates it and stays closed until it commits (`record-switch.ts`).
// Windows refused every such start at that note, after the copy and before the migration, so
// each case here fails there until the note is written as Windows allows.
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { openRecord } from "../src/record.ts";
import { copyName, KEPT_MS, latestAside, latestCopy } from "../src/record-copy.ts";
import { ATTEMPT_FILE, MAX_FAILED_STARTS, openedFor, readAttempt } from "../src/record-switch.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { EngineHeldError, startEngine } from "../src/start.ts";
import { asReleaseWrote, recordAt } from "./helpers.ts";
import {
  keepFolderHelper,
  manualClock,
  owner,
  SECRET,
  waitedHandoff,
  type Frame,
} from "./socket.ts";

keepFolderHelper();

const BEFORE = SCHEMA_VERSION - 1;
const TURN_LIMIT = 45;

/** What a person sees again after the update: bots, tasks, messages and the engine's settings. */
function kept(path: string) {
  const db = new DatabaseSync(path);
  try {
    const all = (sql: string) => db.prepare(sql).all();
    return {
      bots: all("SELECT id, name, agent, permissions, status FROM bots ORDER BY id"),
      tasks: all("SELECT id, bot_id, title, status, last_sequence FROM tasks ORDER BY id"),
      messages: all("SELECT id, task_id, role, text, status FROM messages ORDER BY id"),
      settings: all("SELECT turn_limit_minutes FROM settings"),
    };
  } finally {
    db.close();
  }
}

/** The schema the record says, and the schema it was last opened to apps at. */
function schemaOf(path: string): { schema: number; opened: number } {
  const db = new DatabaseSync(path);
  try {
    const said = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    return { schema: Number(said?.value), opened: openedFor(db) };
  } finally {
    db.close();
  }
}

/** Each takes a second or two. One that took longer is named, so a slow run says which it was. */
async function timed<T>(what: string, run: () => Promise<T>): Promise<T> {
  const began = performance.now();
  try {
    return await run();
  } finally {
    const took = Math.round(performance.now() - began);
    if (took > 5000) console.warn(`${what} took ${took} ms`);
  }
}

const folder = tempDir("windows-upgrade-");
/** What the first engine left in its home, kept once for every case to start from its own copy. */
const LEFT = join(folder, "left");
let ran = false;

/** A home a release before the last migration ran and left, opened to apps at its schema. */
async function olderHome() {
  // At the same path for each case, as the record can name folders in its home. Nothing the case
  // before did is left in it.
  const home = join(folder, "home");
  rmSync(home, { recursive: true, force: true, maxRetries: 8 });
  if (!ran) {
    await timed("the first engine's run", () => waitedHandoff(startEngine, ScriptedAgent, home));
    rmSync(LEFT, { recursive: true, force: true });
    cpSync(home, LEFT, { recursive: true });
    ran = true;
  } else cpSync(LEFT, home, { recursive: true });
  const record = join(home, "record.sqlite");
  const open = openRecord(record);
  try {
    const set = { turnLimitMinutes: TURN_LIMIT };
    const { receipt } = open.commit({ id: "limit", kind: "settings.set", payload: set, at: 1 });
    expect(receipt.status).toBe("accepted");
  } finally {
    open.close();
  }
  const db = new DatabaseSync(record);
  try {
    asReleaseWrote(db, BEFORE);
    recordAt(db, BEFORE);
  } finally {
    db.close();
  }
  const before = kept(record);
  expect(before.bots.map((bot) => bot.name)).toEqual(["Ada", "Bo"]);
  expect(before.messages.map((message) => message.text)).toEqual(
    expect.arrayContaining(["Hello", "Help", "Here you go."]),
  );
  expect(schemaOf(record)).toEqual({ schema: BEFORE, opened: BEFORE });
  return { home, record, before };
}

/** The app's engine on `home`: no control socket, so a start that is held fails with why. */
const start = (home: string, clock = manualClock()) =>
  timed("a start", () =>
    startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      version: "2.0.0",
      clock,
      closedMs: 0,
    }),
  );

/** What the owner's app is shown on connecting: each bot's name and the turn limit. */
async function shown(port: number) {
  const peer = await owner(port);
  try {
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "shell") continue;
      const settings = frame.settings as { turnLimitMinutes: number };
      return {
        bots: (frame.bots as Frame[]).map((bot) => bot.name).sort(),
        tasks: (frame.tasks as Frame[]).length,
        turnLimit: settings.turnLimitMinutes,
      };
    }
  } finally {
    peer.socket.close();
  }
}

/** Starts the app's engine and closes it, checking what it opened with. */
async function launch(home: string, clock = manualClock()) {
  const engine = await start(home, clock);
  try {
    return await shown(engine.port);
  } finally {
    await timed("a close", () => engine.close());
  }
}

/** How long the engine's process stays closed after it migrates: far past any wait here. */
const SETTLE_MS = 600_000;
/**
 * The app's engine in a process of its own, told by its clock that it is closed after migrating:
 * the clock's wait for `SETTLE_MS` never ends, and it says "settling" as it starts.
 */
const CHILD = `
const [start, home] = process.argv.slice(1);
const { startEngine } = await import(start);
setInterval(() => {}, 60_000);
await startEngine({
  home,
  ownerSecret: "child-secret-9a4c-41e2-b7d0-3f6e",
  agents: new Map(),
  env: {},
  version: "2.0.0",
  closedMs: ${SETTLE_MS},
  clock: {
    now: () => 0,
    after(ms) {
      if (ms === ${SETTLE_MS}) process.stdout.write("settling\\n");
      return () => {};
    },
  },
});
`;

/** Starts the engine's process on `home` and kills it, by its handle, once it is closed. */
async function killedWhileClosed(home: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      CHILD,
      new URL("../src/start.ts", import.meta.url).href,
      home,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  // Also when the case times out: it never ends by itself.
  onTestFinished(() => void child.kill("SIGKILL"));
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  await new Promise<void>((resolve, reject) => {
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      if (said.includes("settling\n")) resolve();
    });
    void ended.then((code) => reject(new Error(`The engine's process ended with ${code}.`)));
  });
  child.kill("SIGKILL");
  await ended;
}

// A start goes on only once its files are safely on the disk, and that alone has taken a Windows runner
// 16 seconds, so each case gets 60.
describe("#312: a start of the app's engine that migrates an older record", () => {
  it("migrates it, opens, and shows the same bots, tasks, messages and settings on two launches", async () => {
    const { home, record, before } = await olderHome();
    const first = await launch(home);
    expect(first).toEqual({
      bots: ["Ada", "Bo"],
      tasks: before.tasks.length,
      turnLimit: TURN_LIMIT,
    });
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(kept(record)).toEqual(before);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    // The copy from before the migration is kept, and is the record as the release left it.
    const copy = latestCopy(home)!;
    expect(copy.name).toBe(copyName(BEFORE, KEPT_MS));
    expect(kept(join(home, copy.name))).toEqual(before);
    expect(schemaOf(join(home, copy.name)).schema).toBe(BEFORE);
    expect(await launch(home)).toEqual(first);
    expect(kept(record)).toEqual(before);
  }, 60_000);

  it("whose note of the start is refused, start after start, holds the record as it was, and once it can be written the next start finishes and opens twice", async () => {
    const { home, record, before } = await olderHome();
    // A folder in the note's place: the note can't be renamed into it, after the copy is made.
    mkdirSync(join(home, ATTEMPT_FILE));
    const notes = () => readdirSync(home).filter((name) => name.startsWith(ATTEMPT_FILE));
    for (const at of [1, 2]) {
      const clock = manualClock();
      clock.jump(at);
      // Held, as a start whose copy can't be made: never migrated, and nothing counted.
      const held = await start(home, clock).catch((error: unknown) => error);
      expect(held).toBeInstanceOf(EngineHeldError);
      expect(held).toMatchObject({
        why: "no-copy",
        detail: expect.stringContaining(join(home, ATTEMPT_FILE)),
      });
      expect(schemaOf(record)).toEqual({ schema: BEFORE, opened: BEFORE });
      expect(kept(record)).toEqual(before);
      expect(notes()).toEqual([ATTEMPT_FILE]);
    }
    // One copy is kept, the last held start's, and it is the record as the release left it.
    const refused = latestCopy(home)!;
    expect(refused.name).toBe(copyName(BEFORE, KEPT_MS + 2));
    expect(kept(join(home, refused.name))).toEqual(before);
    rmSync(join(home, ATTEMPT_FILE), { recursive: true });
    const later = manualClock();
    later.jump(3);
    const first = await launch(home, later);
    expect(first).toEqual({
      bots: ["Ada", "Bo"],
      tasks: before.tasks.length,
      turnLimit: TURN_LIMIT,
    });
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(kept(record)).toEqual(before);
    expect(notes()).toEqual([]);
    // One copy is kept, from this start: the one the held start made is gone.
    expect(latestCopy(home)?.name).toBe(copyName(BEFORE, KEPT_MS + 3));
    expect(existsSync(join(home, refused.name))).toBe(false);
    // Opened again: nothing to migrate, and the same.
    expect(await launch(home, later)).toEqual(first);
    expect(kept(record)).toEqual(before);
    expect(latestCopy(home)?.name).toBe(copyName(BEFORE, KEPT_MS + 3));
  }, 60_000);

  it(
    "killed while it is closed, starts again on the copy from before and opens",
    async () => {
      const { home, record, before } = await olderHome();
      await killedWhileClosed(home);
      const killed = readAttempt(home)!;
      expect(killed).toMatchObject({
        version: "2.0.0",
        from: BEFORE,
        to: SCHEMA_VERSION,
        failures: 1,
      });
      expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: BEFORE });
      const shown = { bots: ["Ada", "Bo"], tasks: before.tasks.length, turnLimit: TURN_LIMIT };
      expect(await launch(home)).toEqual(shown);
      expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
      expect(kept(record)).toEqual(before);
      expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
      expect(latestCopy(home)?.name).toBe(killed.copy);
      expect(kept(join(home, killed.copy))).toEqual(before);
      // Opened again: the same.
      expect(await launch(home)).toEqual(shown);
      expect(kept(record)).toEqual(before);
      expect(latestCopy(home)?.name).toBe(killed.copy);
    },
    // A process of its own starts slower on a loaded Windows runner.
    60_000,
  );

  it(`killed while closed ${MAX_FAILED_STARTS} times in a row, puts its own copy back and holds, and a restart opens`, async () => {
    const { home, record, before } = await olderHome();
    // A file named as a copy that is no copy of this engine's, holding another record.
    const decoy = join(home, copyName(BEFORE, KEPT_MS + 60_000));
    writeFileSync(decoy, readFileSync(record));
    const other = new DatabaseSync(decoy);
    other.exec("UPDATE bots SET name = 'Not Ada' WHERE name = 'Ada'");
    other.close();
    const decoyBytes = readFileSync(decoy);
    for (let killed = 1; killed <= MAX_FAILED_STARTS; killed += 1) {
      await killedWhileClosed(home);
      expect(readAttempt(home)?.failures).toBe(killed);
    }
    const copy = readAttempt(home)!.copy;
    expect(copy).toBe(copyName(BEFORE, KEPT_MS));
    const held = await start(home).catch((error: unknown) => error);
    expect(held).toBeInstanceOf(EngineHeldError);
    expect(held).toMatchObject({ why: "failing", failures: MAX_FAILED_STARTS });
    // The record is the copy from before the first migration, never the other file.
    expect(schemaOf(record)).toEqual({ schema: BEFORE, opened: BEFORE });
    expect(kept(record)).toEqual(before);
    expect(readFileSync(decoy)).toEqual(decoyBytes);
    expect(existsSync(join(home, copy))).toBe(false);
    // The migrated record is set aside, at the schema it was migrated to.
    expect(latestAside(home)?.name).toMatch(
      new RegExp(String.raw`^record\.after-schema-${SCHEMA_VERSION}\.`),
    );
    expect(readAttempt(home)).toMatchObject({ failures: MAX_FAILED_STARTS, held: true });
    // A restart, as the app's Try again, migrates it again and opens, and opens again the same.
    const shown = { bots: ["Ada", "Bo"], tasks: before.tasks.length, turnLimit: TURN_LIMIT };
    expect(await launch(home)).toEqual(shown);
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(kept(record)).toEqual(before);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    expect(readFileSync(decoy)).toEqual(decoyBytes);
    expect(await launch(home)).toEqual(shown);
    expect(kept(record)).toEqual(before);
    expect(readFileSync(decoy)).toEqual(decoyBytes);
  }, 60_000);

  it(`#5640: killed while closed ${MAX_FAILED_STARTS} times in a row with its copy gone since, is held with why, its record as it is, and a restart opens`, async () => {
    const { home, record, before } = await olderHome();
    for (let killed = 1; killed <= MAX_FAILED_STARTS; killed += 1) await killedWhileClosed(home);
    const { copy, copyLink } = readAttempt(home)!;
    for (const name of [copy, copyLink!]) rmSync(join(home, name));
    const held = await start(home).catch((error: unknown) => error);
    expect(held).toBeInstanceOf(EngineHeldError);
    expect(held).toMatchObject({ why: "failing", failures: MAX_FAILED_STARTS, copyGone: true });
    // Migrated, never opened to apps, and nothing of it gone.
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: BEFORE });
    expect(kept(record)).toEqual(before);
    // The app's Try again opens it, and the launch after it too.
    const shown = { bots: ["Ada", "Bo"], tasks: before.tasks.length, turnLimit: TURN_LIMIT };
    expect(await launch(home)).toEqual(shown);
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(await launch(home)).toEqual(shown);
    expect(kept(record)).toEqual(before);
  }, 60_000);

  it("#5640: whose copy only lost its own name, puts the record back as it was", async () => {
    const { home, record, before } = await olderHome();
    for (let killed = 1; killed <= MAX_FAILED_STARTS; killed += 1) await killedWhileClosed(home);
    rmSync(join(home, readAttempt(home)!.copy));
    const held = await start(home).catch((error: unknown) => error);
    expect(held).toMatchObject({ code: "ENGINE_HELD", why: "failing", copyGone: false });
    expect(schemaOf(record)).toEqual({ schema: BEFORE, opened: BEFORE });
    expect(kept(record)).toEqual(before);
  }, 60_000);
});
