// #312: the app's engine started on the record an older release left, as a person who updates
// opens the app and then opens it again. The first start copies the record, migrates it and opens
// (`record-switch.ts`); the second has nothing to migrate. `windows-upgrade-recovery.test.ts`
// covers a start that fails on the way, from the schema before the last migration. These cover
// longer upgrades, from the schemas older Windows profiles were at.
//
// From schema 96, v0.2.192's last migration, the update fills `run_use` from the runs the record
// kept (migration 98). The home is one this engine ran with scripted agents that said what each
// run used, made again as the release at 96 keeps it (`recordAt`). Its first run ended before the
// record began counting, as a run from before migration 83 did, and said nothing. Its turn limit
// was set by the engine's own command. Three starts migrate it and end before they commit, the
// fourth puts the copy back and holds it, and the app then opens it twice.
//
// From 74, 78 and 80, where Windows profiles failed to upgrade: the record main's own engine at 74
// wrote (`fixtures/waited-handoff-74.json`, see `record-at.test.ts`), made again as a file beside
// its bots' folders, and that record brought to 78 and to 80 by the real migrations, as those
// releases opened it. Its runs ended before the record counted anything, so none is in `run_use`.
// Its turn limit was set at 74, as that release's `settings.set` committed it.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { copyName, KEPT_MS, latestAside, RECORD } from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  markOpened,
  MAX_FAILED_STARTS,
  OPENED_KEY,
  openForStart,
  readAttempt,
} from "../src/record-switch.ts";
import {
  MIGRATIONS,
  readMeta,
  SCHEMA_VERSION,
  transaction,
  USAGE_COUNTED_FROM,
  writeMeta,
} from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { recordAt } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** v0.2.192's last migration. */
const V0_2_192 = 96;
/** The last migration of main's engine that wrote the fixture. */
const FIXTURE_SCHEMA = 74;
/** The turn limit each home's person set, in minutes: not the default. */
const TURN_LIMIT = 45;

function all(path: string, sql: string) {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** What the person had: bots, tasks, messages, runs, the engine's settings and the record's events. */
const kept = (path: string) => ({
  bots: all(path, "SELECT id, name, agent, permissions, status FROM bots ORDER BY id"),
  tasks: all(path, "SELECT id, bot_id, title, status, last_sequence FROM tasks ORDER BY id"),
  messages: all(
    path,
    "SELECT id, task_id, role, text, status, handed_at FROM messages ORDER BY id",
  ),
  turns: all(path, "SELECT id, task_id, message_id, status, ended_at FROM turns ORDER BY id"),
  settings: all(path, "SELECT id, turn_limit_minutes FROM settings"),
  events: all(path, "SELECT sequence, kind, payload_json FROM events ORDER BY sequence"),
});

/** The record's schema, the schema it was last opened to apps at, and when it began counting. */
function said(path: string) {
  const db = new DatabaseSync(path);
  try {
    const from = readMeta(db, USAGE_COUNTED_FROM);
    return {
      schema: Number(readMeta(db, "schema_version")),
      opened: Number(readMeta(db, OPENED_KEY)),
      countedFrom: from === undefined ? undefined : Number(from),
    };
  } finally {
    db.close();
  }
}

const runUse = (path: string) => all(path, "SELECT * FROM run_use ORDER BY turn_id");
const hasRunUse = (path: string) =>
  all(path, "SELECT 1 FROM sqlite_master WHERE name = 'run_use'").length > 0;

/** The copies of the record from before a migration, in its home. */
const copies = (home: string) =>
  readdirSync(home).filter((name) => name.startsWith("record.before-schema-"));

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/**
 * Starts the app's engine on `home` as an update does, with no control socket, and answers what
 * its owner is shown: each bot's name, the tasks, the turn limit, and what runs used in the 24
 * hours to `now`.
 */
async function launch(home: string, now: number) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    version: "2.0.0",
    clock: manualClock(),
    closedMs: 0,
  });
  try {
    const peer = await owner(engine.port);
    try {
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      const payload = { range: "24h", zone: "UTC", now };
      peer.send({ t: "read", id: "use", kind: "usage.buckets", payload });
      const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === "use");
      const { rows, countedFrom } = answer.value as { rows: Frame[]; countedFrom: number | null };
      return {
        bots: (shell.bots as Frame[]).map((bot) => bot.name).sort(),
        tasks: (shell.tasks as Frame[]).length,
        turnLimit: (shell.settings as { turnLimitMinutes: number }).turnLimitMinutes,
        used: rows,
        countedFrom,
      };
    } finally {
      peer.socket.close();
    }
  } finally {
    await engine.close();
  }
}

const tokens = (read: number, reread: number, written: number) => ({ read, reread, written });

/**
 * A home this engine ran with scripted agents. Ada's task: a run that ended before the record began
 * counting, then one that said what it used and one that said nothing. Bo's task: one that said
 * what it used and what it cost. Answers the record and the use the engine kept as each run ended.
 */
async function ranHome() {
  const home = join(tempDir("older-records-"), "home");
  const clock = manualClock();
  const ada = new ScriptedAgent({
    turns: [
      [{ type: "say", pieces: ["Before."] }],
      [
        { type: "usage", of: "turn", count: { tokens: tokens(100, 900, 12) } },
        { type: "say", pieces: ["One."] },
      ],
      [{ type: "say", pieces: ["Two."] }],
    ],
  });
  const cost = { amount: 0.25, unit: "USD" };
  const bo = new ScriptedAgent({
    turns: [
      [
        { type: "usage", of: "turn", count: { tokens: tokens(40, 0, 4), cost } },
        { type: "say", pieces: ["Three."] },
      ],
    ],
  });
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", ada],
      ["claude", bo],
    ]),
    env: {},
    clock,
  });
  try {
    const peer = await owner(engine.port);
    let ids = 0;
    const command = async (kind: string, payload: Frame) => {
      const id = `c-${++ids}`;
      peer.send({ t: "command", id, kind, payload });
      const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
      expect(result.ok, `${kind}: ${JSON.stringify(result.error)}`).toBe(true);
      return (result.made as string[])[0]!;
    };
    peer.send({ t: "follow", stream: "shell" });
    const bot = (name: string, agent: string) =>
      command("bot.create", { name, job: `${name}'s job.`, agent, permissions: "full" });
    const bots = [await bot("Ada", "codex"), await bot("Bo", "claude")];
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        bots.every((id) =>
          (frame.bots as Frame[]).some((each) => each.id === id && each.status === "ready"),
        ),
    );
    /** Sends `text` and waits until the task has `runs` runs, all finished. */
    const send = async (taskId: string, text: string, runs: number) => {
      await command("message.send", { taskId, text });
      for (;;) {
        peer.send({ t: "follow", stream: "task", taskId });
        const shown = await until(
          peer,
          (each) => each.t === "task.snapshot" && each.taskId === taskId,
        );
        peer.send({ t: "unfollow", stream: "task", taskId });
        const turns = shown.turns as Frame[];
        if (turns.length === runs && turns.every((turn) => turn.status === "finished")) return;
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    await command("settings.set", { turnLimitMinutes: TURN_LIMIT });
    const adaTask = await command("task.create", { botId: bots[0]! });
    await send(adaTask, "Before", 1);
    // The record began counting when it was made, by the system's clock. Each run below ends later.
    clock.jump(Date.now());
    await send(adaTask, "One", 2);
    await send(adaTask, "Two", 3);
    await send(await command("task.create", { botId: bots[1]! }), "Three", 1);
    peer.socket.close();
  } finally {
    await engine.close();
  }
  const record = join(home, RECORD);
  return { home, record, live: runUse(record), at: clock.now() };
}

/** Each run `run_use` keeps, by what it answered, with its bot's name. */
const useOf = (path: string) =>
  all(
    path,
    `SELECT messages.text AS asked, bots.name AS bot, run_use.agent, run_use.reported,
       run_use.part, run_use.tokens_read, run_use.tokens_reread, run_use.tokens_written,
       run_use.cost, run_use.cost_unit, run_use.ended_at = turns.ended_at AS at_its_end
     FROM run_use JOIN turns ON turns.id = run_use.turn_id
       JOIN messages ON messages.id = turns.message_id
       LEFT JOIN bots ON bots.id = run_use.bot_id
     ORDER BY turns.rowid`,
  );

/** The hash of an empty file, as the fixture names it. */
const NOTHING = createHash("sha256").update("").digest("hex");

/** The record main's own engine at 74 wrote, made again at `path` from its schema and rows. */
function fixtureRecord(path: string): void {
  const text = readFileSync(new URL("./fixtures/waited-handoff-74.json", import.meta.url), "utf8");
  const { schema, rows } = JSON.parse(text.replaceAll("<sha256 of nothing>", NOTHING)) as {
    schema: { type: string; sql: string }[];
    rows: Record<string, Record<string, string | number | null>[]>;
  };
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  try {
    transaction(db, () => {
      // Each table before the indexes on it.
      for (const { sql } of schema.filter(({ type }) => type === "table")) db.exec(sql);
      for (const { sql } of schema.filter(({ type }) => type !== "table")) db.exec(sql);
      for (const [table, list] of Object.entries(rows))
        for (const row of list) {
          const columns = Object.keys(row);
          db.prepare(
            `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")})
             VALUES (${columns.map(() => "?").join(", ")})`,
          ).run(...Object.values(row));
        }
    });
  } finally {
    db.close();
  }
}

/** The fixture's bots' folders in `home`, byte for byte as main's engine at 74 made them. */
function fixtureFolders(home: string): void {
  for (const [id, name, agent, job] of [
    ["ada", "Ada", "codex", "Ask"],
    ["bo", "Bo", "claude", "Answer"],
  ] as const) {
    const folder = join(home, "bots", id);
    mkdirSync(folder, { recursive: true });
    const bot = {
      id,
      name,
      picture: null,
      agent,
      model: null,
      effort: null,
      fast: false,
      permissions: "full",
      createdAt: 0,
    };
    writeFileSync(join(folder, "bot.json"), `${JSON.stringify(bot, null, 2)}\n`);
    writeFileSync(join(folder, "SOUL.md"), `${job}\n`);
    writeFileSync(join(folder, "AGENTS.md"), "");
    writeFileSync(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
    writeFileSync(join(folder, "MEMORY.md"), "");
  }
}

/**
 * Sets the turn limit in the fixture's record at `path` as its release's `settings.set` committed
 * it: the command's receipt, its event and the settings row, in one transaction.
 */
function setTurnLimit(path: string, minutes: number): void {
  const db = new DatabaseSync(path);
  try {
    transaction(db, () => {
      db.prepare(
        `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status)
         VALUES ('set-limit', 'settings.set', 0, 0, 'accepted')`,
      ).run();
      const event = db
        .prepare(
          `INSERT INTO events (event_id, command_id, task_id, kind, occurred_at, payload_json)
           VALUES ('id-set-limit', 'set-limit', NULL, 'settings.changed', 0, ?) RETURNING sequence`,
        )
        .get(JSON.stringify({ turnLimitMinutes: minutes })) as { sequence: number };
      db.prepare("UPDATE receipts SET result_sequence = ? WHERE command_id = 'set-limit'").run(
        event.sequence,
      );
      db.prepare("INSERT INTO settings (id, turn_limit_minutes) VALUES (1, ?)").run(minutes);
    });
  } finally {
    db.close();
  }
}

/** Brings the fixture's record to `schema` by the real migrations, as that release opened it. */
function broughtTo(path: string, schema: number): void {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    transaction(db, () => {
      for (const { version, sql } of MIGRATIONS) {
        if (version <= FIXTURE_SCHEMA || version > schema) continue;
        db.exec(sql);
        writeMeta(db, "schema_version", version);
      }
    });
    markOpened(db, schema);
  } finally {
    db.close();
  }
}

describe("#312: the app's engine started on the record an older release left", () => {
  it(`from v0.2.192's schema ${V0_2_192}, keeps what each run since counting began used, once, through starts that end, the copy put back, and two launches`, async () => {
    const { home, record, live, at } = await ranHome();
    const db = new DatabaseSync(record);
    try {
      // That release never kept who named a task, in its row or in the event that made it, as an
      // engine that keeps it writes both.
      const named = db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = ?");
      if (named.get("title_person") !== undefined) db.exec("UPDATE tasks SET title_person = NULL");
      db.exec(`
        UPDATE events SET payload_json = json_remove(payload_json, '$.titledBy')
          WHERE json_extract(payload_json, '$.titledBy') IS NOT NULL;
      `);
      recordAt(db, V0_2_192);
    } finally {
      db.close();
    }
    const before = kept(record);
    expect(before.settings).toEqual([{ id: 1, turn_limit_minutes: TURN_LIMIT }]);
    const { countedFrom } = said(record);
    expect(said(record)).toEqual({ schema: V0_2_192, opened: V0_2_192, countedFrom });
    expect(hasRunUse(record)).toBe(false);
    // Ada's first run ended before the record began counting, and the other three after.
    const ends = all(
      record,
      `SELECT messages.text AS asked, turns.ended_at >= ${countedFrom} AS counted
       FROM turns JOIN messages ON messages.id = turns.message_id ORDER BY turns.rowid`,
    );
    expect(ends).toEqual([
      { asked: "Before", counted: 0 },
      { asked: "One", counted: 1 },
      { asked: "Two", counted: 1 },
      { asked: "Three", counted: 1 },
    ]);
    const used = [
      {
        asked: "One",
        bot: "Ada",
        agent: "codex",
        reported: 1,
        part: 0,
        tokens_read: 100,
        tokens_reread: 900,
        tokens_written: 12,
        cost: null,
        cost_unit: null,
        at_its_end: 1,
      },
      {
        asked: "Two",
        bot: "Ada",
        agent: "codex",
        reported: 0,
        part: 0,
        tokens_read: null,
        tokens_reread: null,
        tokens_written: null,
        cost: null,
        cost_unit: null,
        at_its_end: 1,
      },
      {
        asked: "Three",
        bot: "Bo",
        agent: "claude",
        reported: 1,
        part: 0,
        tokens_read: 40,
        tokens_reread: 0,
        tokens_written: 4,
        cost: 0.25,
        cost_unit: "USD",
        at_its_end: 1,
      },
    ];
    // What the update fills is what this engine kept as each of those runs ended, and no more.
    const eligible = live.filter((row) => Number(row.ended_at) >= countedFrom!);
    expect(live).toHaveLength(4);
    expect(eligible).toHaveLength(3);

    // Three starts migrate it, each counting those runs once, and end before they commit. The
    // fourth puts the copy from before the first back and holds it.
    for (let now = 1; now <= MAX_FAILED_STARTS + 1; now += 1) {
      const opened = openForStart(home, { version: "2.0.0", now });
      opened.db.close();
      opened.lock.release();
      if (now > MAX_FAILED_STARTS) {
        expect(opened).toMatchObject({ mode: "held", why: "failing", schema: V0_2_192 });
        continue;
      }
      expect(opened.mode).toBe("closed");
      expect(said(record)).toEqual({ schema: SCHEMA_VERSION, opened: V0_2_192, countedFrom });
      expect(useOf(record)).toEqual(used);
      expect(runUse(record)).toEqual(eligible);
      expect(kept(record)).toEqual(before);
    }
    // As the release left it: nothing counted, and the copy, put back, is gone. The record the
    // starts migrated is set aside.
    expect(said(record)).toEqual({ schema: V0_2_192, opened: V0_2_192, countedFrom });
    expect(hasRunUse(record)).toBe(false);
    expect(kept(record)).toEqual(before);
    expect(copies(home)).toEqual([]);
    expect(latestAside(home)?.name).toMatch(
      new RegExp(String.raw`^record\.after-schema-${SCHEMA_VERSION}\.`),
    );
    expect(readAttempt(home)).toMatchObject({ failures: MAX_FAILED_STARTS, held: true });

    // A restart, as the app's Try again, migrates it again and opens. The hour the runs ended in:
    // Ada's two runs and Bo's one, each counted once.
    const first = await launch(home, at);
    const bucket = { bucket: 23, model: null, partly: 0 };
    expect(first).toEqual({
      bots: ["Ada", "Bo"],
      tasks: before.tasks.length,
      turnLimit: TURN_LIMIT,
      used: [
        {
          ...bucket,
          botId: "ada",
          agent: "codex",
          subscriptionId: "codex",
          runs: 2,
          counted: 1,
          unreported: 1,
          tokens: tokens(100, 900, 12),
        },
        {
          ...bucket,
          botId: "bo",
          agent: "claude",
          subscriptionId: "claude",
          runs: 1,
          counted: 1,
          unreported: 0,
          tokens: tokens(40, 0, 4),
          costed: { usd: 0.25, tokens: tokens(40, 0, 4) },
        },
      ],
      countedFrom,
    });
    expect(said(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION, countedFrom });
    expect(useOf(record)).toEqual(used);
    expect(runUse(record)).toEqual(eligible);
    expect(kept(record)).toEqual(before);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    // The copy from before, made by the restart, is the record as the release left it.
    const copy = join(home, copyName(V0_2_192, KEPT_MS));
    expect(copies(home)).toEqual([copyName(V0_2_192, KEPT_MS)]);
    expect(said(copy)).toEqual({ schema: V0_2_192, opened: V0_2_192, countedFrom });
    expect(hasRunUse(copy)).toBe(false);
    expect(kept(copy)).toEqual(before);

    // Opened again: nothing to migrate, and each run is still there once.
    expect(await launch(home, at)).toEqual(first);
    expect(said(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION, countedFrom });
    expect(useOf(record)).toEqual(used);
    expect(runUse(record)).toEqual(eligible);
    expect(kept(record)).toEqual(before);
    expect(copies(home)).toEqual([copyName(V0_2_192, KEPT_MS)]);
    expect(kept(copy)).toEqual(before);
    expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
  });

  it.each([74, 78, 80])(
    "from schema %i, keeps every bot, task, message, run and setting on two launches, and counts none of its runs",
    async (schema) => {
      const home = join(tempDir("older-records-"), "home");
      fixtureFolders(home);
      const record = join(home, RECORD);
      fixtureRecord(record);
      setTurnLimit(record, TURN_LIMIT);
      if (schema > FIXTURE_SCHEMA) broughtTo(record, schema);
      const before = kept(record);
      expect(before.settings).toEqual([{ id: 1, turn_limit_minutes: TURN_LIMIT }]);
      expect(before.bots.map((bot) => bot.name)).toEqual(["Ada", "Bo"]);
      expect(before.messages.map((message) => message.text)).toEqual(
        expect.arrayContaining(["Hello", "Help", "Here you go."]),
      );
      expect(before.turns.map((turn) => turn.status)).toEqual(["finished", "finished"]);
      expect(said(record)).toEqual({ schema, opened: schema, countedFrom: undefined });

      // Its runs ended at 0 on the release's clock: the 24 hours to then show none of them.
      const first = await launch(home, 0);
      const { countedFrom } = said(record);
      expect(first).toEqual({
        bots: ["Ada", "Bo"],
        tasks: before.tasks.length,
        turnLimit: TURN_LIMIT,
        used: [],
        countedFrom,
      });
      expect(said(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION, countedFrom });
      // Counting began with this update, after every run the record kept ended.
      expect(before.turns.every((turn) => Number(turn.ended_at) < countedFrom!)).toBe(true);
      expect(runUse(record)).toEqual([]);
      expect(kept(record)).toEqual(before);
      expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
      const copy = join(home, copyName(schema, KEPT_MS));
      expect(copies(home)).toEqual([copyName(schema, KEPT_MS)]);
      expect(said(copy)).toEqual({ schema, opened: schema, countedFrom: undefined });
      expect(kept(copy)).toEqual(before);

      // Opened again: the record still began counting at the update, and counts none of its runs.
      expect(await launch(home, 0)).toEqual(first);
      expect(said(record)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION, countedFrom });
      expect(runUse(record)).toEqual([]);
      expect(kept(record)).toEqual(before);
      expect(copies(home)).toEqual([copyName(schema, KEPT_MS)]);
      expect(readdirSync(home)).not.toContain(ATTEMPT_FILE);
    },
  );
});
