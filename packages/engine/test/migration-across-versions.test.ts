// #312: a start of one version on a migration another version made and never committed, as when a
// person installs a newer app while the last one's start was killed while it was closed
// (`record-switch.ts`). No update switch is in the home: the app's engine is replaced whole. The
// record in place was migrated and never opened to apps, so it still has its way back: the copy
// the other version made before it migrated. Its next start carries that migration on as a start
// of its own, closed until it commits, and puts that copy back when it fails, so the record goes
// back to what the person last opened. Its starts count from none: it may be the version that
// fixes the other's. The home is one a real engine ran with scripted agents (`waitedHandoff`),
// its record made again at an older schema (`recordAt`), with a turn limit set.
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:net";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { openRecord } from "../src/record.ts";
import { copyRecord, latestAside, latestCopy } from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  markOpened,
  MAX_FAILED_STARTS,
  openedFor,
  readAttempt,
  writeAttempt,
} from "../src/record-switch.ts";
import { MIGRATIONS, SCHEMA_VERSION, transaction, writeMeta } from "../src/schema.ts";
import { PortTakenError, startEngine } from "../src/start.ts";
import { recordAt } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";
import { waitedHandoff } from "./waited-handoff.ts";

const TURN_LIMIT = 45;
/** The migration that began keeping when a waited reply was given (`handoffs.given_at`). */
const GIVEN_AT_MIGRATION = 99;

/** What a person sees again: bots, tasks, messages, runs and what each used, and the settings. */
function kept(path: string) {
  const db = new DatabaseSync(path);
  try {
    const all = (sql: string) => db.prepare(sql).all();
    return {
      bots: all("SELECT id, name, agent, permissions, status FROM bots ORDER BY id"),
      tasks: all("SELECT id, bot_id, title, status, last_sequence FROM tasks ORDER BY id"),
      messages: all("SELECT id, task_id, role, text, status FROM messages ORDER BY id"),
      turns: all("SELECT id, task_id, status, ended_at FROM turns ORDER BY id"),
      used: all(
        "SELECT turn_id, reported, tokens_read, tokens_written FROM run_use ORDER BY turn_id",
      ),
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

/** A home a release whose last migration is `schema` ran and left, opened to apps at it. */
async function olderHome(schema: number) {
  const home = join(tempDir("across-versions-"), "home");
  const record = await waitedHandoff(startEngine, ScriptedAgent, home);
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
    // A release from before migration 99 kept no time a waited reply was given.
    if (schema < GIVEN_AT_MIGRATION) db.exec("UPDATE handoffs SET given_at = NULL");
    recordAt(db, schema);
    markOpened(db, schema);
  } finally {
    db.close();
  }
  const before = kept(record);
  expect(before.bots.map((bot) => bot.name)).toEqual(["Ada", "Bo"]);
  expect(before.messages.map((message) => message.text)).toEqual(
    expect.arrayContaining(["Hello", "Help", "Here you go."]),
  );
  expect(before.settings).toEqual([{ turn_limit_minutes: TURN_LIMIT }]);
  expect(schemaOf(record)).toEqual({ schema, opened: schema });
  return { home, record, before };
}

/** A port another program holds, and lets go of with `close`. */
async function heldPort(): Promise<{ port: number; close(): Promise<void> }> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { port, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/**
 * The app's engine of `version` on `home`, with no control socket. With `port`, the port it keeps,
 * as `serve` does: one another program holds fails its start.
 */
const start = (home: string, version: string, at: number, port?: number) => {
  const clock = manualClock();
  clock.jump(at);
  return startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    version,
    clock,
    closedMs: 0,
    ...(port !== undefined && {
      fixedPort: { fallback: port, free: () => Promise.resolve(true) },
    }),
  });
};

/** What the owner's app is shown on connecting: each bot's name, the tasks and the turn limit. */
async function launch(home: string, version: string, at: number) {
  const engine = await start(home, version, at);
  try {
    const peer = await owner(engine.port);
    try {
      peer.send({ t: "follow", stream: "shell" });
      for (;;) {
        const frame = await peer.next();
        if (frame.t !== "shell") continue;
        return {
          bots: (frame.bots as Frame[]).map((bot) => bot.name).sort(),
          tasks: (frame.tasks as Frame[]).length,
          turnLimit: (frame.settings as { turnLimitMinutes: number }).turnLimitMinutes,
        };
      }
    } finally {
      peer.socket.close();
    }
  } finally {
    await engine.close();
  }
}

/** How long the engine's process stays closed after it migrates: far past any wait here. */
const SETTLE_MS = 600_000;
/** The app's engine of 2.0.0 in a process of its own, saying "settling" once it is closed. */
const CHILD = `
const [start, home] = process.argv.slice(1);
const { startEngine } = await import(start);
setInterval(() => {}, 60_000);
await startEngine({
  home,
  ownerSecret: "child-secret-5e1b-4c7a-9d20-8b3f",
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

/** Starts 2.0.0's engine process on `home` and kills it, by its handle, once it is closed. */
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

describe("#312: a start of one version on a migration another version left uncommitted", () => {
  it(`of the same schema, killed while closed ${MAX_FAILED_STARTS} times, stays closed, counts its own starts from none, puts the copy back when its start fails, and a restart opens twice`, async () => {
    const before = SCHEMA_VERSION - 1;
    const { home, record, before: was } = await olderHome(before);
    for (let killed = 1; killed <= MAX_FAILED_STARTS; killed += 1) await killedWhileClosed(home);
    const left = readAttempt(home)!;
    expect(left).toMatchObject({
      version: "2.0.0",
      from: before,
      to: SCHEMA_VERSION,
      failures: MAX_FAILED_STARTS,
    });
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: before });
    // 2.0.1, a fix with no migration of its own, on a port another program holds: its start fails
    // on its own, not held for 2.0.0's failures, and the record is as the person last opened it.
    const taken = await heldPort();
    try {
      const failed = await start(home, "2.0.1", 1, taken.port).catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(PortTakenError);
    } finally {
      await taken.close();
    }
    expect(schemaOf(record)).toEqual({ schema: before, opened: before });
    expect(kept(record)).toEqual(was);
    expect(readAttempt(home)).toMatchObject({
      version: "2.0.1",
      from: before,
      to: SCHEMA_VERSION,
      failures: 1,
      reason: expect.stringContaining(`${taken.port}`),
    });
    expect(latestAside(home)?.name).toMatch(
      new RegExp(String.raw`^record\.after-schema-${SCHEMA_VERSION}\.`),
    );
    expect(readdirSync(home)).not.toContain(left.copy);
    // A restart with the port free migrates again, commits and opens, and opens again the same.
    const shown = { bots: ["Ada", "Bo"], tasks: was.tasks.length, turnLimit: TURN_LIMIT };
    expect(await launch(home, "2.0.1", 2)).toEqual(shown);
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(kept(record)).toEqual(was);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    expect(kept(join(home, latestCopy(home)!.name))).toEqual(was);
    expect(await launch(home, "2.0.1", 3)).toEqual(shown);
    expect(kept(record)).toEqual(was);
  }, 60_000);

  it("of a newer schema, keeps the copy from before the first migration, puts it back when its start fails, and a restart opens twice", async () => {
    const [from, middle] = [SCHEMA_VERSION - 2, SCHEMA_VERSION - 1];
    const { home, record, before: was } = await olderHome(from);
    // 1.5.0 copied the record, wrote its note and migrated it to its own schema, and was killed
    // while closed: as its start leaves the home.
    const made = copyRecord(home, 0);
    writeAttempt(home, {
      version: "1.5.0",
      from,
      to: middle,
      failures: 1,
      copy: made.name,
      copyLink: made.link,
    });
    const db = new DatabaseSync(record);
    try {
      transaction(db, () => {
        for (const migration of MIGRATIONS.filter(({ version }) => version > from)) {
          if (migration.version > middle) break;
          db.exec(migration.sql);
          writeMeta(db, "schema_version", migration.version);
        }
      });
    } finally {
      db.close();
    }
    expect(schemaOf(record)).toEqual({ schema: middle, opened: from });
    // 2.0.0 on a port another program holds: its start fails, and the record goes back to the
    // one the person last opened, at `from`, not to 1.5.0's migration, which nothing opened.
    const taken = await heldPort();
    try {
      const failed = await start(home, "2.0.0", 1, taken.port).catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(PortTakenError);
    } finally {
      await taken.close();
    }
    expect(schemaOf(record)).toEqual({ schema: from, opened: from });
    expect(kept(record)).toEqual(was);
    expect(readAttempt(home)).toMatchObject({
      version: "2.0.0",
      from,
      to: SCHEMA_VERSION,
      failures: 1,
    });
    expect(latestAside(home)?.name).toMatch(
      new RegExp(String.raw`^record\.after-schema-${SCHEMA_VERSION}\.`),
    );
    // A restart with the port free migrates from `from` again, commits and opens, twice the same.
    const shown = { bots: ["Ada", "Bo"], tasks: was.tasks.length, turnLimit: TURN_LIMIT };
    expect(await launch(home, "2.0.0", 2)).toEqual(shown);
    expect(schemaOf(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
    expect(kept(record)).toEqual(was);
    const copy = latestCopy(home)!;
    expect(copy.name).toMatch(new RegExp(String.raw`^record\.before-schema-${from}\.`));
    expect(kept(join(home, copy.name))).toEqual(was);
    expect(await launch(home, "2.0.0", 3)).toEqual(shown);
    expect(kept(record)).toEqual(was);
  }, 60_000);
});
