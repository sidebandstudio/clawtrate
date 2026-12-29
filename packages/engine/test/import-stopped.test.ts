// What an import that a restart or a Stop cut short says it brought over: read back from what it
// committed, never from its once-a-second counts alone, and finished by a later import.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHermesHome } from "../../import/test/hermes/make-hermes-home.ts";
import { makeHome, treeHash } from "../../import/test/make-home.ts";
import {
  botEffectHandlers,
  CHAT_BATCH_MESSAGES,
  checkBots,
  checkImports,
  importEffectHandlers,
  importReaders,
  type EngineRecord,
  type ImportFrom,
  type ImportRow,
  type StoredEvent,
} from "../src/index.ts";
import { CHAT_CHANGED } from "../src/wire/frames.ts";
import { openTestRecord } from "./helpers.ts";

const T0 = 1_764_500_000;

type Previewed = {
  source: string;
  name: string;
  before: boolean;
  botId?: string;
  unfinished?: boolean;
  new?: { files: number; skills: number; chats: number; schedules: number };
};

const SOURCES = {
  OpenClaw() {
    const { root, dir } = makeHome();
    return { root, dir, from: { home: root, env: { OPENCLAW_STATE_DIR: dir } } as ImportFrom };
  },
  Hermes() {
    const { root, dir } = makeHermesHome();
    return { root, dir, from: { home: root, env: {} } as ImportFrom };
  },
};
const products = ["OpenClaw", "Hermes"] as const;

/** The engine's record, bots and imports in `home`, opened as a start opens them. */
function open(from: ImportFrom, home = tempDir("engine-")) {
  const record = openTestRecord(join(home, "record.sqlite"), { newId: randomUUID });
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot, { recursive: true });
  checkBots({ record, botsRoot });
  checkImports({ record });
  // Hold the worker's progress clock still even on a slow machine.
  const now = Date.now();
  const options = { record, botsRoot, importFrom: from, engineHome: home, now: () => now };
  const work = () =>
    record.startWorker({
      handlers: { ...botEffectHandlers(record, botsRoot), ...importEffectHandlers(options) },
    });
  const readers = importReaders(options);
  const read = (kind: string, payload: object) => {
    const answer = readers[kind]!(payload as never) as { value?: unknown };
    expect(answer).toHaveProperty("value");
    return answer.value;
  };
  const homeId = () => (read("import.homes", {}) as { homes: { id: string }[] }).homes[0]!.id;
  const preview = () => (read("import.preview", { home: homeId() }) as { bots: Previewed[] }).bots;
  const result = (importId: string) => read("import.result", { importId }) as ImportRow;
  const start = (bots = preview().map((bot) => bot.source)) =>
    record.commit({
      id: `start-${randomUUID()}`,
      kind: "import.start",
      payload: { home: homeId(), bots, agent: "codex" },
      at: Date.now(),
    }).receipt.made[0]!;
  return { home, record, work, preview, result, start };
}
type Opened = ReturnType<typeof open>;

async function bringAll(e: Opened, worker = e.work(), bots?: string[]): Promise<ImportRow> {
  const importId = e.start(bots);
  await worker.drain();
  return e.result(importId);
}

/**
 * An import begun in `home` and cut by its process ending right after the commit whose event `at`
 * names, then the engine started again there.
 */
async function cut(from: ImportFrom, at: (event: StoredEvent) => boolean, home?: string) {
  const before = open(from, home);
  const closed = new Promise<void>((resolve) => {
    const stop = before.record.subscribe((event) => {
      if (!at(event)) return;
      stop();
      queueMicrotask(() => {
        before.record.close();
        resolve();
      });
    });
  });
  const importId = before.start();
  before.work();
  await closed;
  const e = open(from, before.home);
  return { e, importId, result: e.result(importId) };
}

/** `at` of the `n`th event of `kind`. */
const nth = (kind: string, n: number) => {
  let seen = 0;
  return (event: StoredEvent) => event.kind === kind && ++seen === n;
};

/** Every bot, chat, message, routine and copied file, without ids or times of this engine. */
function whole(record: EngineRecord) {
  const { bots, tasks } = record.shell();
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  return {
    bots: bots.map((bot) => [bot.name, bot.agent, bot.permissions]).sort(),
    files: bots
      .map((bot) => [bot.name, record.view((state) => state.importedFiles(bot.id))])
      .sort(),
    chats: tasks
      .map((task) => [
        names.get(task.botId),
        task.title,
        record.snapshot(task.id).messages.map((message) => message.text),
      ])
      .map((chat) => JSON.stringify(chat))
      .sort(),
  };
}
function routines(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT name, enabled, paused_reason FROM check_ins ORDER BY name")
      .all()
      .map((row) => [row.name, row.enabled, row.paused_reason]);
  } finally {
    db.close();
  }
}
/** A bot's result without this engine's own id of the bot. */
const brought = ({ botId, ...bot }: ImportRow["bots"][number]) => ({
  ...bot,
  here: botId !== null,
});

describe.each(products)("an import from %s cut short by a restart", (product) => {
  it("#6481: names what came over in its first second, the bot under way and those not reached, and finishes once", async () => {
    const { root, from } = SOURCES[product]();
    const source = treeHash(root);
    const full = open(from);
    const expected = await bringAll(full);
    expect(expected.status).toBe("done");

    // The second bot is made, and nothing of it is copied yet.
    const { e, result } = await cut(from, nth("import.bot", 2));
    expect(result.status).toBe("stopped");
    expect(result.bots.map((bot) => bot.source)).toEqual(expected.bots.map((bot) => bot.source));
    expect(result.progress.bots).toEqual({ done: 1, total: expected.bots.length });

    expect(brought(result.bots[0]!)).toEqual(brought(expected.bots[0]!));
    expect(brought(result.bots[1]!)).toEqual({
      source: expected.bots[1]!.source,
      here: true,
      made: true,
      came: {},
      left: {},
    });
    for (const bot of result.bots.slice(2)) expect(bot).toMatchObject({ botId: null, came: {} });
    const worker = e.work();
    await worker.drain();
    expect(e.record.shell().bots.map((bot) => bot.id)).toEqual(
      result.bots.flatMap((bot) => bot.botId ?? []),
    );
    // The same source, looked at again, tells the bot under way from the one that is whole.
    expect(e.preview().map((bot) => [bot.before, bot.unfinished === true])).toEqual(
      expected.bots.map((_, at) => [at < 2, at === 1]),
    );

    expect((await bringAll(e, worker)).status).toBe("done");
    expect(whole(e.record)).toEqual(whole(full.record));
    expect(routines(e.home)).toEqual(routines(full.home));
    expect(routines(e.home).every(([, on, why]) => on === 0 && why === "imported")).toBe(true);
    expect(e.preview().some((bot) => bot.unfinished)).toBe(false);
    // Once more brings nothing.
    const again = await bringAll(e, worker);
    expect(again.bots.map((bot) => [bot.made, bot.came])).toEqual(
      again.bots.map(() => [undefined, {}]),
    );
    expect(whole(e.record)).toEqual(whole(full.record));
    expect(treeHash(root)).toEqual(source);
  });

  it("#6481: Stop during the second bot keeps the first intact and resumes only the rest", async () => {
    const { root, from } = SOURCES[product]();
    const original = treeHash(root);
    const full = open(from);
    await bringAll(full);
    const e = open(from);
    const second = nth("import.bot", 2);
    const off = e.record.subscribe((event) => {
      if (!second(event)) return;
      off();
      e.record.commit({
        id: "stop",
        kind: "import.stop",
        payload: { importId: e.record.shell().import?.id },
        at: Date.now(),
      });
    });
    const worker = e.work();
    const stopped = await bringAll(e, worker);
    expect(stopped.status).toBe("stopped");
    expect(stopped.progress.bots.done).toBe(1);
    expect(stopped.bots[1]).toMatchObject({ made: true, botId: expect.any(String), came: {} });
    const first = stopped.bots[0]!;
    const chats = () =>
      e.record
        .shell()
        .tasks.filter((task) => task.botId === first.botId)
        .map((task) => [task.id, e.record.snapshot(task.id).messages]);
    const saved = chats();
    expect(first.came.chats).toBeGreaterThan(0);
    const [done, partial, ...rest] = e.preview();
    expect(done?.unfinished).toBeUndefined();
    expect(partial).toMatchObject({ unfinished: true, botId: stopped.bots[1]!.botId });
    const remaining = [partial!, ...rest].map((bot) => bot.source);
    expect((await bringAll(e, worker, remaining)).status).toBe("done");
    expect(chats()).toEqual(saved);
    expect(whole(e.record)).toEqual(whole(full.record));
    expect(routines(e.home)).toEqual(routines(full.home));
    expect(treeHash(root)).toEqual(original);
  });

  it("#6481: counts the chats, routines and skills a bot has when a chat of it was cut between pages", async () => {
    const { root, from } = SOURCES[product]();
    const original = treeHash(root);
    const { e, importId, result } = await cut(from, nth("import.messages", 1));
    const events = e.record.eventsAfter(0);
    expect(events.some((event) => event.kind === "import.counted")).toBe(false);
    const taskId = events.find((event) => event.kind === "import.messages")!.taskId!;
    const saved = e.record.snapshot(taskId).messages;
    expect(saved.length).toBeGreaterThan(0);
    const bot = result.bots[0]!;
    expect(result.progress.bots.done).toBe(0);
    expect(bot).toMatchObject({ made: true, came: { chats: 1 } });
    // As many as the record holds, by its own count.
    const db = new DatabaseSync(join(e.home, "record.sqlite"), { readOnly: true });
    const count = (sql: string) => Number(db.prepare(sql).get(bot.botId!)?.n);
    expect(bot.came.messages).toBe(
      count(
        `SELECT count(*) AS n FROM messages JOIN tasks ON tasks.id = task_id
         WHERE bot_id = ? AND messages.source IS NOT NULL AND messages.source NOT LIKE 'import-line:%'`,
      ),
    );
    expect(bot.came.schedules ?? 0).toBe(
      count("SELECT count(*) AS n FROM check_ins WHERE bot_id = ?"),
    );
    expect(bot.came.skills ?? 0).toBe(
      count("SELECT count(*) AS n FROM imported_files WHERE bot_id = ? AND name LIKE 'skills/%'"),
    );
    db.close();
    expect(e.result(importId)).toEqual(result);
    expect(e.preview()[0]).toMatchObject({ before: true, unfinished: true });
    const full = open(from);
    await bringAll(full);
    const worker = e.work();
    expect((await bringAll(e, worker)).status).toBe("done");
    expect(e.record.snapshot(taskId).messages.slice(0, saved.length)).toEqual(saved);
    expect(whole(e.record)).toEqual(whole(full.record));
    expect(routines(e.home).length).toBeGreaterThan(0);
    expect(routines(e.home)).toEqual(routines(full.home));
    expect(routines(e.home).every(([, on, why]) => on === 0 && why === "imported")).toBe(true);
    expect((await bringAll(e, worker)).bots.every((b) => !Object.keys(b.came).length)).toBe(true);
    expect(whole(e.record)).toEqual(whole(full.record));
    expect(treeHash(root)).toEqual(original);
  });

  it("#6481: says every bot is whole when only the end itself was lost", async () => {
    const { from } = SOURCES[product]();
    const total = open(from).preview().length;
    const { e, result } = await cut(from, nth("import.landed", total));
    expect(result.status).toBe("stopped");
    expect(result.progress.bots).toEqual({ done: total, total });
    expect(result.bots.every((bot) => bot.made && bot.botId !== null)).toBe(true);
    expect(e.preview().some((bot) => bot.unfinished)).toBe(false);
  });

  it("#6481: says none came, by name, when it ended before the first", async () => {
    const { from } = SOURCES[product]();
    const total = open(from).preview().length;
    const none = await cut(from, nth("import.started", 1));
    expect(none.result.progress.bots).toEqual({ done: 0, total });
    expect(none.result.bots).toHaveLength(total);
    expect(none.result.bots.every((bot) => bot.botId === null)).toBe(true);
    expect(none.e.record.shell().bots).toEqual([]);
  });
});

describe("an import cut short", () => {
  it.each(["import.messages", "import.landed"])(
    "#7357: a damaged %s entry leaves the saved progress and chats intact at restart",
    async (kind) => {
      const { from } = SOURCES.OpenClaw();
      const { e, importId, result } = await cut(from, nth(kind, 1));
      const saved = whole(e.record);
      expect(saved.chats.length).toBeGreaterThan(0);
      e.record.close();

      // As left running with an earlier report, before the last batch of messages.
      const { source, botId } = result.bots[0]!;
      const report = {
        bots: [{ source, botId, came: {}, left: {} }],
        progress: { ...result.progress, messages: { done: 0 } },
      };
      expect(result.progress.messages.done).toBeGreaterThan(0);
      const db = new DatabaseSync(join(e.home, "record.sqlite"));
      try {
        db.prepare(
          "UPDATE imports SET status = 'running', ended_at = NULL, counts_json = ? WHERE id = ?",
        ).run(JSON.stringify(report), importId);
        expect(
          db.prepare("UPDATE events SET payload_json = '{' WHERE kind = ?").run(kind).changes,
        ).toBe(1);
      } finally {
        db.close();
      }
      const after = open(from, e.home);
      expect(after.result(importId)).toEqual(
        expect.objectContaining({ status: "stopped", ...report }),
      );
      expect(whole(after.record)).toEqual(saved);
      after.record.close();
    },
  );

  it("#6481: writes one landing for each bot, however many files it has", async () => {
    const e = open(SOURCES.Hermes().from);
    const kinds: string[] = [];
    e.record.subscribe((event) => kinds.push(event.kind));
    const row = await bringAll(e);
    expect(kinds.filter((kind) => kind === "import.landed")).toHaveLength(row.bots.length);
  });

  it("#6481: never says none came for an import an earlier engine began, which kept no landings", async () => {
    const { from } = SOURCES.OpenClaw();
    const before = await cut(from, nth("import.bot", 2));
    before.e.record.close();
    // As that engine leaves it: still running, with no landing and no counts.
    const db = new DatabaseSync(join(before.e.home, "record.sqlite"));
    db.exec(`DELETE FROM events WHERE kind = 'import.landed';
      UPDATE imports SET status = 'running', ended_at = NULL, counts_json = '{}'`);
    db.close();
    const result = open(from, before.e.home).result(before.importId);
    expect(result.progress.bots.done).toBe(0);
    expect(result.bots.map((bot) => [bot.made, bot.botId !== null])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(result.bots[0]!.came.chats).toBeGreaterThan(0);
  });

  it("#6481: a restart keeps Undo of the chats it added to a bot already here, but for one changed since", async () => {
    const { from, dir } = SOURCES.Hermes();
    const first = open(from);
    const root = (await bringAll(first)).bots[0]!;
    first.record.close();
    const db = new DatabaseSync(join(dir, "state.db"));
    for (const id of ["s-one", "s-two", "s-three"]) {
      db.prepare(
        "INSERT INTO sessions (id, source, started_at, title, archived) VALUES (?, 'cli', ?, ?, 0)",
      ).run(id, T0 + 5000, `Later “${id}”\\ \n é`);
      db.prepare(
        "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', 'Hello again', ?)",
      ).run(id, T0 + 5001);
    }
    db.close();

    const { e, importId, result } = await cut(from, nth("import.messages", 2), first.home);
    const bot = result.bots[0]!;
    expect(bot).toMatchObject({ botId: root.botId, came: { chats: 2, messages: 2 } });
    expect(bot.made).toBeUndefined();
    const added = Object.keys(bot.added ?? {});
    expect(added).toHaveLength(2);
    // Kept as an import that isn't cut keeps it: up to the chat's line (#6695), under its message.
    for (const [taskId, was] of Object.entries(bot.added!))
      expect(was).toEqual({
        ordinal: 2,
        look: e.record.view((state) => state.taskLook(taskId)),
      });
    const send = (kind: string, payload: object) =>
      e.record.commit({ id: randomUUID(), kind, payload: payload as never, at: Date.now() })
        .receipt;
    expect(send("task.pin", { taskId: added[1], pinned: true }).error).toBeNull();
    expect(send("import.undo.task", { importId, taskId: added[0] }).error).toBeNull();
    expect(send("import.undo.task", { importId, taskId: added[1] }).status).toBe("refused");
    expect(e.record.view((state) => state.task(added[0]!))).toBeUndefined();
    expect(e.record.view((state) => state.bot(root.botId!))?.status).toBe("ready");
  });

  it("#6481: a Stop while skills are copied leaves a bot with no chats unfinished, never whole", async () => {
    const { from, dir } = SOURCES.Hermes();
    const db = new DatabaseSync(join(dir, "state.db"));
    db.exec("DELETE FROM messages; DELETE FROM sessions;");
    db.close();
    const e = open(from);
    const [only, ...others] = e.preview().map((bot) => bot.source);
    const stop = e.record.subscribe((event) => {
      if (event.kind !== "import.bot") return;
      stop();
      const importId = e.record.shell().import?.id;
      e.record.commit({ id: "stop", kind: "import.stop", payload: { importId }, at: Date.now() });
    });
    const worker = e.work();
    const result = await bringAll(e, worker, [only!]);
    expect(result.status).toBe("stopped");
    expect(result.progress.bots).toEqual({ done: 0, total: 1 });
    expect(result.bots[0]!.came.skills).toBeUndefined();
    expect(e.preview()[0]).toMatchObject({ before: true, unfinished: true });

    // The rest of it comes with the next one, and the bots not chosen then are not unfinished.
    expect((await bringAll(e, worker, [only!, ...others])).status).toBe("done");
    expect(e.preview().some((bot) => bot.unfinished)).toBe(false);
  });

  it("#6481: a Stop lists the bots it never reached, and doesn't mark one that was whole before", async () => {
    const { from } = SOURCES.Hermes();
    const e = open(from);
    const worker = e.work();
    const sources = e.preview().map((bot) => bot.source);
    await bringAll(e, worker, [sources[2]!]);
    const stop = e.record.subscribe((event) => {
      if (event.kind !== "import.messages") return;
      stop();
      const importId = e.record.shell().import?.id;
      e.record.commit({ id: "stop", kind: "import.stop", payload: { importId }, at: Date.now() });
    });
    const result = await bringAll(e, worker, sources);
    expect(result.status).toBe("stopped");
    expect(result.progress.bots).toEqual({ done: 0, total: 3 });
    expect(result.bots.map((bot) => [bot.source, bot.botId !== null])).toEqual([
      [sources[0], true],
      [sources[1], false],
      [sources[2], false],
    ]);
    expect(e.preview().map((bot) => [bot.before, bot.unfinished === true])).toEqual([
      [true, true],
      [false, false],
      [true, false],
    ]);
  });
});

it("#6690: cut short beside a bot with its name, one keeps the label that tells them apart and is finished, not made again", async () => {
  const { from } = SOURCES.OpenClaw();
  const first = open(from);
  const mine = first.record.commit({
    id: "mine",
    kind: "bot.create",
    payload: { name: "Scout", job: "", agent: "codex" },
    at: Date.now(),
  }).receipt.made[0]!;
  first.record.close();
  const { e } = await cut(from, nth("import.bot", 2), first.home);
  const scouts = () =>
    new Map(
      e.record
        .shell()
        .bots.filter((bot) => bot.name === "Scout")
        .map((bot) => [bot.id, bot.label]),
    );
  const under = e.preview()[1]!;
  expect(under).toMatchObject({ name: "Scout", unfinished: true });
  // It is here by now: the list doesn't offer it as another one to make.
  expect(under).not.toHaveProperty("namesakeLabel");
  const labels = new Map([
    [mine, null],
    [under.botId, "From OpenClaw"],
  ]);
  expect(scouts()).toEqual(labels);
  expect((await bringAll(e)).status).toBe("done");
  expect(scouts()).toEqual(labels);
  expect(e.preview()[1]).not.toHaveProperty("unfinished");
});

describe("Undo of the chats an import added to a bot already here, each with its line", () => {
  /** A bot here from a first import, and `chats` new in its source since, of so many messages. */
  async function later(chats: Record<string, number>) {
    const { from, dir } = SOURCES.Hermes();
    const first = open(from);
    await bringAll(first);
    first.record.close();
    const db = new DatabaseSync(join(dir, "state.db"));
    for (const [id, messages] of Object.entries(chats)) {
      db.prepare(
        "INSERT INTO sessions (id, source, started_at, title, archived) VALUES (?, 'cli', ?, ?, 0)",
      ).run(id, T0 + 5000, id);
      const add = db.prepare(
        "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', ?, ?)",
      );
      for (let n = 1; n <= messages; n++) add.run(id, `Line ${n}`, T0 + 5000 + n);
    }
    db.close();
    return { from, home: first.home };
  }

  /** The import of `home` ended by a Stop or a restart right after its `n`th page of messages. */
  const ENDS = {
    async Stop(from: ImportFrom, home: string, n: number) {
      const e = open(from, home);
      const page = nth("import.messages", n);
      const off = e.record.subscribe((event) => {
        if (!page(event)) return;
        off();
        const importId = e.record.shell().import?.id;
        e.record.commit({ id: "stop", kind: "import.stop", payload: { importId }, at: Date.now() });
      });
      const worker = e.work();
      const result = await bringAll(e, worker);
      return { e, worker, result };
    },
    async restart(from: ImportFrom, home: string, n: number) {
      const { e, result } = await cut(from, nth("import.messages", n), home);
      return { e, worker: e.work(), result };
    },
  };
  const addedBy = (row: ImportRow) => row.bots[0]!.added ?? {};
  const lineAt = (e: Opened, taskId: string) => {
    const last = e.record.snapshot(taskId).messages.at(-1)!;
    return last.line?.kind === "fresh-start" ? last.ordinal : undefined;
  };
  const titleOf = (e: Opened, taskId: string) =>
    e.record.view((state) => state.task(taskId))?.title;
  const send = (e: Opened, kind: string, payload: object) =>
    e.record.commit({ id: randomUUID(), kind, payload: payload as never, at: Date.now() }).receipt;
  /** Pins one of `row`'s chats: Undo keeps it, and removes every other. */
  const undoesTheRest = (e: Opened, row: ImportRow) => {
    const [first, ...rest] = Object.keys(addedBy(row));
    const touched = first!;
    expect(send(e, "task.pin", { taskId: touched, pinned: true }).error).toBeNull();
    const undo = (taskId: string) => send(e, "import.undo.task", { importId: row.id, taskId });
    expect(undo(touched)).toMatchObject({ status: "refused", error: CHAT_CHANGED });
    expect(rest.map((taskId) => undo(taskId).error)).toEqual(rest.map(() => null));
    expect([touched, ...rest].map((id) => titleOf(e, id) !== undefined)).toEqual([
      true,
      ...rest.map(() => false),
    ]);
  };

  describe.each(["Stop", "restart"] as const)("after a %s", (end) => {
    it("#6695: takes each chat nobody touched, also once the next import finished the rest", async () => {
      const { from, home } = await later({ "s-one": 1, "s-two": 1, "s-three": 1, "s-four": 1 });
      const { e, worker, result } = await ENDS[end](from, home, 2);
      expect(result.status).toBe("stopped");
      const added = addedBy(result);
      expect(Object.keys(added)).toHaveLength(2);
      // Kept with the line counted: it came in the commit of the chat's last message.
      for (const [taskId, was] of Object.entries(added))
        expect([lineAt(e, taskId), was.ordinal]).toEqual([2, 2]);
      const rest = await bringAll(e, worker);
      expect(Object.keys(addedBy(rest))).toHaveLength(2);
      undoesTheRest(e, result);
      undoesTheRest(e, rest);
    });

    it("#6695: takes a chat whose line only the next import wrote, after its last full page", async () => {
      const { from, home } = await later({ "s-full": CHAT_BATCH_MESSAGES });
      const { e, worker, result } = await ENDS[end](from, home, 1);
      const taskId = Object.keys(addedBy(result))[0]!;
      expect(addedBy(result)[taskId]?.ordinal).toBe(CHAT_BATCH_MESSAGES);
      expect(lineAt(e, taskId)).toBeUndefined();
      const rest = await bringAll(e, worker);
      expect(addedBy(rest)).toEqual({});
      expect(lineAt(e, taskId)).toBe(CHAT_BATCH_MESSAGES + 1);
      const undone = send(e, "import.undo.task", { importId: result.id, taskId });
      expect(undone.error).toBeNull();
      expect(titleOf(e, taskId)).toBeUndefined();
    });
  });

  it.each(["whole", "cut short"] as const)(
    "#6695: takes a chat an earlier engine brought, which kept no line, once a later import wrote it: an import %s",
    async (how) => {
      const { from, home } = await later({ "s-one": 1, "s-two": 1 });
      const before = open(from, home);
      const old = await bringAll(before);
      before.record.close();
      // As that engine leaves it: no line, and none counted in what Undo is held to.
      const db = new DatabaseSync(join(home, "record.sqlite"));
      db.exec("DELETE FROM messages WHERE source LIKE 'import-line:hermes:%'");
      if (how === "whole") {
        for (const taskId of Object.keys(addedBy(old)))
          db.prepare(
            "UPDATE imports SET counts_json = json_set(counts_json, ?, 1) WHERE id = ?",
          ).run(`$.bots[0].added."${taskId}".ordinal`, old.id);
      } else {
        db.exec("DELETE FROM events WHERE kind = 'import.landed'");
        db.prepare(
          "UPDATE imports SET status = 'running', ended_at = NULL, counts_json = '{}' WHERE id = ?",
        ).run(old.id);
      }
      db.close();
      const e = open(from, home);
      const row = e.result(old.id);
      expect(row.status).toBe(how === "whole" ? "done" : "stopped");
      expect(Object.values(addedBy(row)).map((was) => was.ordinal)).toEqual([1, 1]);
      expect(Object.keys(addedBy(row)).map((id) => lineAt(e, id))).toEqual([undefined, undefined]);
      expect(addedBy(await bringAll(e))).toEqual({});
      expect(Object.keys(addedBy(row)).map((id) => lineAt(e, id))).toEqual([2, 2]);
      undoesTheRest(e, row);
    },
  );

  it("#6695: takes a chat brought over twice, and the same chat when it is brought over again after that", async () => {
    const { from, home } = await later({ "s-one": 1, "s-two": 1 });
    const e = open(from, home);
    const worker = e.work();
    const first = await bringAll(e, worker);
    expect(addedBy(await bringAll(e, worker))).toEqual({});
    const undoAll = (row: ImportRow) =>
      Object.keys(addedBy(row)).map(
        (taskId) => send(e, "import.undo.task", { importId: row.id, taskId }).error,
      );
    expect(undoAll(first)).toEqual([null, null]);
    const again = await bringAll(e, worker);
    const back = Object.keys(addedBy(again));
    expect(back.map((id) => [titleOf(e, id), lineAt(e, id)]).sort()).toEqual([
      ["s-one", 2],
      ["s-two", 2],
    ]);
    // The first import's Undo is over: it names none of the chats that came since.
    for (const taskId of back)
      expect(send(e, "import.undo.task", { importId: first.id, taskId }).status).toBe("refused");
    undoesTheRest(e, again);
  });
});
