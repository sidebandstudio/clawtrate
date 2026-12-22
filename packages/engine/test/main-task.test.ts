import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  checkMainTasks,
  COMMAND_SCOPES,
  MAIN_TASK_STAYS,
  openRecord,
  startEngine,
  type EngineRecord,
  type Shell,
  type ShellTask,
} from "../src/index.ts";
import { BEFORE_SUBSCRIPTIONS, testRecord } from "./helpers.ts";
import { owner, SECRET, serve, type Frame } from "./socket.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });

const mains = (tasks: ShellTask[], botId: string) =>
  tasks.filter((task) => task.botId === botId && task.isMain);

/** The bot's one main task; fails when it has none or more. */
function mainOf(record: EngineRecord, botId: string): ShellTask {
  const found = mains(record.shell().tasks, botId);
  expect(found).toHaveLength(1);
  return found[0] as ShellTask;
}

/** As the file work reports it: the bot is removed, restored or purged. */
function settle(record: EngineRecord, botId: string, work: string, entry?: string) {
  run(record, `bot.${work}`, { botId });
  run(record, "bot.settle", { botId, work, ok: true, ...(entry ? { entry } : {}) });
}

describe("a bot's main task", () => {
  it("is made with the bot, untitled, and named by its first message", () => {
    const record = testRecord();
    const created = run(record, "bot.create", { name: "Notes", job: "Notes.", agent: "codex" });
    const [botId, taskId] = created.receipt.made;
    expect(created.events.map((event) => event.kind)).toEqual(["bot.reserved", "task.created"]);
    expect(mainOf(record, "notes")).toMatchObject({ id: taskId, title: "", titleSource: null });
    expect(record.shell().tasks.filter((task) => task.botId === botId)).toHaveLength(1);

    const bot = created.events[0]?.payload.bot;
    run(record, "bot.settle", { botId, work: "create", ok: true, bot });
    run(record, "message.send", { taskId, text: "Plan the garden" });
    expect(mainOf(record, "notes")).toMatchObject({ id: taskId, title: "Plan the garden" });
  });

  it("is given at start to each bot without one, once; a purged bot gets none", async () => {
    const home = join(tempDir("engine-main-"), "home");
    const start = () => startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: {} });
    await (await start()).close();
    // The record as it was before the mark: a ready bot and a removed one, each with a task.
    const path = join(home, "record.sqlite");
    const raw = new DatabaseSync(path);
    raw.exec(`
      ${BEFORE_SUBSCRIPTIONS}
      DROP INDEX tasks_one_main;
      ALTER TABLE tasks DROP COLUMN main;
      UPDATE meta SET value = '8' WHERE key = 'schema_version';
      INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
        VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready'),
               ('bob', 'Bob', 'null', 'codex', 'full', 0, 'removed');
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('old-ada', 'ada', 'Old', 'idle', 1, 1, 0), ('old-bob', 'bob', 'Old', 'idle', 1, 1, 0);
    `);
    raw.close();
    const shellAfter = (open: (record: EngineRecord) => void = () => {}): Shell => {
      const record = openRecord(path);
      try {
        open(record);
        return record.shell();
      } finally {
        record.close();
      }
    };
    expect(shellAfter().tasks.filter((task) => task.isMain)).toEqual([]);

    await (await start()).close();
    const first = shellAfter().tasks;
    expect(mains(first, "ada")).toHaveLength(1);
    expect(mains(first, "bob")).toHaveLength(1);
    expect(first.filter((task) => !task.isMain).map((task) => task.id)).toEqual(
      expect.arrayContaining(["old-ada", "old-bob"]),
    );
    await (await start()).close();
    expect(shellAfter().tasks).toEqual(first);
  });

  it("stays with a removed bot that is restored and goes with a purged one", () => {
    const record = testRecord();
    checkMainTasks(record, 1000);
    const kept = mainOf(record, "bot-1").id;
    settle(record, "bot-1", "remove", "bot-1");
    checkMainTasks(record, 1000);
    settle(record, "bot-1", "restore");
    expect(mainOf(record, "bot-1").id).toBe(kept);

    settle(record, "bot-1", "remove", "bot-1");
    settle(record, "bot-1", "purge");
    checkMainTasks(record, 1000);
    expect(record.shell().tasks).toEqual([]);
  });

  it("is not archived or deleted until a new main conversation replaces it", () => {
    const record = testRecord();
    checkMainTasks(record, 1000);
    const old = mainOf(record, "bot-1").id;
    for (const kind of ["task.archive", "task.delete"]) {
      expect(run(record, kind, { taskId: old }).receipt).toMatchObject({
        error: MAIN_TASK_STAYS,
        refusedKind: null,
      });
    }
    expect(run(record, "task.pin", { taskId: old, pinned: true }).receipt.status).toBe("accepted");

    run(record, "task.main.new", { botId: "bot-1" });
    expect(run(record, "task.archive", { taskId: old }).receipt.status).toBe("accepted");
    expect(run(record, "task.delete", { taskId: old }).receipt.status).toBe("accepted");
    expect(record.snapshot(old).task).toBeUndefined();
  });
});

describe("a new main conversation", () => {
  it("leaves the old one as it was, running turn and all, and starts an empty one", () => {
    const record = testRecord();
    checkMainTasks(record, 1000);
    const old = mainOf(record, "bot-1").id;
    const sent = run(record, "message.send", { taskId: old, text: "Hello" });
    const turnId = String(sent.events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId });

    const made = run(record, "task.main.new", { botId: "bot-1" }).receipt.made;
    expect(made).toHaveLength(1);
    expect(mainOf(record, "bot-1")).toMatchObject({ id: made[0], title: "" });
    expect(record.snapshot(made[0] as string).messages).toEqual([]);
    const before = record.snapshot(old);
    expect(before.task).toMatchObject({ isMain: false, title: "Hello" });
    expect(before.messages.map((message) => message.text)).toEqual(["Hello"]);
    expect(before.turns).toMatchObject([{ id: turnId, status: "running" }]);
  });

  it("is refused for a bot that is missing or removed", () => {
    const record = testRecord();
    expect(run(record, "task.main.new", { botId: "nobody" }).receipt.error).toBe(
      "That bot does not exist.",
    );
    settle(record, "bot-1", "remove", "bot-1");
    expect(run(record, "task.main.new", { botId: "bot-1" }).receipt.error).toBe(
      "That bot is removed.",
    );
  });

  it("reaches a follower as one shell frame each, one main per bot, even two at once", async () => {
    expect(COMMAND_SCOPES["task.main.new"]).toBe("operate");
    const record = testRecord();
    checkMainTasks(record, 1000);
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "command", id: "sock-check", kind: "task.main.check", payload: {} });
    expect(await peer.next()).toMatchObject({ ok: false, reason: "unknown command" });
    peer.send({ t: "follow", stream: "shell" });
    expect(mains((await peer.next()).tasks as ShellTask[], "bot-1")).toHaveLength(1);

    for (const kind of ["task.main.new", "task.main.new"]) {
      peer.send({ t: "command", id: `sock-${++commands}`, kind, payload: { botId: "bot-1" } });
      expect(await peer.next()).toMatchObject({ t: "result", ok: true, committed: true });
      const shell = await peer.next();
      expect(shell.t).toBe("shell");
      expect(mains(shell.tasks as ShellTask[], "bot-1")).toHaveLength(1);
    }

    peer.send({ t: "command", id: "both-1", kind: "task.main.new", payload: { botId: "bot-1" } });
    peer.send({ t: "command", id: "both-2", kind: "task.main.new", payload: { botId: "bot-1" } });
    // A result comes at once and the shell that shows it a moment later: read on until the shell
    // has reached the later result's sequence.
    const frames: Frame[] = [];
    const results = (): Frame[] => frames.filter((frame) => frame.t === "result");
    const shells = (): Frame[] => frames.filter((frame) => frame.t === "shell");
    const reached = (): boolean => {
      const last = Math.max(...results().map((result) => Number(result.sequence)));
      return results().length === 2 && shells().some((shell) => Number(shell.sequence) >= last);
    };
    while (!reached()) frames.push(await peer.next());
    for (const result of results()) expect(result).toMatchObject({ ok: true, committed: true });
    expect(shells().length).toBeGreaterThan(0);
    for (const shell of shells()) {
      expect(mains(shell.tasks as ShellTask[], "bot-1")).toHaveLength(1);
    }
    expect(record.shell().tasks).toHaveLength(5);
    mainOf(record, "bot-1");
  });
});
