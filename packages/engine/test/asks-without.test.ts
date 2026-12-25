// Where a bot's chats say what it works without while it asks first: once, in the first chat a
// person writes in, and once more when that changes. The program is scripted.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AskPart, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live, type CheckIn } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0);

/** A turn before which the program says the bot works without `parts`. */
const without = (...parts: string[]): ScriptStep[] => [
  { type: "notice", notice: { kind: "asks_without", parts: parts as unknown as AskPart[] } },
  { type: "say", pieces: ["Done."] },
];

/** A record with the bot Ada, whose turns are `turns` in the order they run. */
function engine(...turns: ScriptStep[][]) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, subscription, model, model_subscription, permissions, created_at, status)
     VALUES ('ada', 'Ada', 'null', 'opencode', 'opencode', 'one', 'opencode', 'ask', 0, 'ready')`,
  ).run();
  onTestFinished(() => db.close());
  const runner = createTurnRunner({
    record,
    agents: new Map([["opencode", new ScriptedAgent({ turns })]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "opencode", instructions: "" }),
    live: new Live(),
    clock: { now: () => T0, after: () => () => {} },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: () => T0 });
  const command = async (kind: string, payload: Record<string, unknown>) => {
    const { receipt, events } = record.commit({ id: randomUUID(), kind, payload, at: T0 });
    expect(receipt.error).toBeNull();
    await worker.drain();
    return events;
  };
  const chat = async (kind = "task.create", more: Record<string, unknown> = {}) => {
    const events = await command(kind, { botId: "ada", title: "Harbour", ...more });
    return String(events.find((event) => event.kind === "task.created")!.taskId);
  };
  /** One that ran once. */
  const routine = async (target = "new-task") => {
    const [made] = await command("checkin.create", {
      ...{ botId: "ada", name: "Morning", text: "Plan the day.", target },
      schedule: { kind: "every", ms: 3_600_000, anchor: T0 + 3_600_000 },
    });
    const { id } = made!.payload.checkIn as CheckIn;
    await command("checkin.run", { checkInId: id });
    return id;
  };
  return {
    db,
    command,
    routine,
    chat,
    write: (taskId: string) => command("message.send", { taskId, text: "Hello" }),
    lastRun: (checkInId: string) =>
      String(record.view((state) => state.lastSentRun(checkInId))?.taskId),
    /** What the chat says of it. */
    said: (taskId: string) =>
      record
        .snapshot(taskId)
        .messages.filter(({ role }) => role === "system")
        .map(({ text }) => text),
  };
}

const HELPERS = "While Ada asks before changes, it works without helpers on OpenCode.";

it("#5080: says what a bot works without once, in the first chat a person writes in", async () => {
  const e = engine(without("helpers"), without("helpers"), without("helpers"));
  const [first, second] = [await e.chat(), await e.chat()];
  await e.write(second);
  await e.write(first);
  await e.write(second);
  expect(e.said(second)).toEqual([HELPERS]);
  expect(e.said(first)).toEqual([]);
});

it("#5080: never says it in a chat that a routine or another bot began, also once a person writes there", async () => {
  const e = engine(...Array.from({ length: 7 }, () => without("helpers")));
  const id = await e.routine();
  const theirs = await e.chat();
  const started = (botId: string) =>
    e.chat("task.start", { text: "Help me.", startedBy: { botId, taskId: theirs } });
  for (const taskId of [e.lastRun(id), await started("bob"), await started("ada")]) {
    await e.write(taskId);
    expect(e.said(taskId)).toEqual([]);
  }
  await e.write(theirs);
  expect(e.said(theirs)).toEqual([HELPERS]);
});

it("#5080: says it in a bot's main chat as a person writes there, not as a routine runs there", async () => {
  const e = engine(...Array.from({ length: 3 }, () => without("helpers")));
  const id = await e.routine("one-task");
  const main = e.lastRun(id);
  e.db.prepare("UPDATE tasks SET main = 1 WHERE id = ?").run(main);
  await e.command("checkin.run", { checkInId: id });
  expect(e.lastRun(id)).toBe(main);
  expect(e.said(main)).toEqual([]);
  await e.write(main);
  expect(e.said(main)).toEqual([HELPERS]);
});

it("#5080: says it once more when what the bot works without changes", async () => {
  const e = engine(without("helpers"), without("helpers", "tools"), without("helpers", "tools"));
  const taskId = await e.chat();
  for (const lines of [1, 2, 2]) {
    await e.write(taskId);
    expect(e.said(taskId)).toHaveLength(lines);
  }
});

it("#5080: says it once more after asking first was off", async () => {
  const e = engine(...Array.from({ length: 3 }, () => without("helpers")));
  const taskId = await e.chat();
  await e.write(taskId);
  for (const permissions of ["full", "ask"])
    await e.command("bot.update", { botId: "ada", permissions });
  await e.write(taskId);
  await e.write(taskId);
  expect(e.said(taskId)).toEqual([HELPERS, HELPERS]);
});
