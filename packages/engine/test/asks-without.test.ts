// Where a bot's chats say what it does by itself and when it asks, while it asks first: once, in the
// first chat a person writes in. What it works without for that stands in its settings alone. And
// that a file wasn't read. The program is scripted.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AskPart, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live, type CheckIn } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

const T0 = Date.UTC(2026, 11, 7, 9, 0);

/** A turn before which the program says the bot works without `parts`. */
const without = (...parts: AskPart[]): ScriptStep[] => [
  { type: "notice", notice: { kind: "asks_without", parts } },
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
    /** What the bot's settings say of it. */
    inSettings: () => record.shell().bots[0]!.asksWithout,
    /** Why its runs failed, in the engine's words. */
    failed: (taskId: string) =>
      record.snapshot(taskId).turns.map(({ failureMessage }) => failureMessage),
    /** What the chat says of it. */
    said: (taskId: string) =>
      record
        .snapshot(taskId)
        .messages.filter(({ role }) => role === "system")
        .map(({ text }) => text),
  };
}

const BY_ITSELF =
  "With Ask before changes on, Ada can answer by itself and read most files on the computer it " +
  "runs on, and asks before it changes files or runs a command.";
const HELPERS =
  "While Ada asks before changes, it can't hand parts of its work to helper agents on OpenCode.";

it("#6641: says what a bot does by itself and when it asks once, in the first chat a person writes in", async () => {
  const e = engine(without("helpers"), without("helpers"), without("helpers"));
  const [first, second] = [await e.chat(), await e.chat()];
  await e.write(second);
  await e.write(first);
  await e.write(second);
  expect(e.said(second)).toEqual([BY_ITSELF]);
  expect(e.said(first)).toEqual([]);
});

it("#6994: the line an older chat keeps promises asking only with the setting on, so it holds once that is off", async () => {
  const e = engine(without("helpers"), []);
  const taskId = await e.chat();
  await e.write(taskId);
  await e.command("bot.update", { botId: "ada", permissions: "full" });
  await e.write(taskId);
  const [line, ...more] = e.said(taskId);
  expect(more).toEqual([]);
  expect(line).toMatch(
    /^With Ask before changes on, Ada can .*, and asks before it changes files/u,
  );
  expect(line).not.toContain("It asks");
});

it("#6641: never says it in a chat that a routine or another bot began, also once a person writes there", async () => {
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
  expect(e.said(theirs)).toEqual([BY_ITSELF]);
});

it("#6641: says it in a bot's main chat as a person writes there, not as a routine runs there", async () => {
  const e = engine(...Array.from({ length: 3 }, () => without("helpers")));
  const id = await e.routine("one-task");
  const main = e.lastRun(id);
  e.db.prepare("UPDATE tasks SET main = 1 WHERE id = ?").run(main);
  await e.command("checkin.run", { checkInId: id });
  expect(e.lastRun(id)).toBe(main);
  expect(e.said(main)).toEqual([]);
  await e.write(main);
  expect(e.said(main)).toEqual([BY_ITSELF]);
});

it("#6641: the chat names nothing the bot works without, also when that changes; its settings do", async () => {
  const e = engine(without("helpers"), without("helpers", "tools"));
  const taskId = await e.chat();
  await e.write(taskId);
  expect(e.inSettings()).toBe(HELPERS);
  await e.write(taskId);
  expect(e.said(taskId)).toEqual([BY_ITSELF]);
  expect(e.inSettings()).toBe(`${HELPERS} It also works without the tools you added to OpenCode.`);
});

it("#6641: the chat's line says that the bot's rules hold too", async () => {
  const e = engine(without("helpers"));
  e.db.prepare("UPDATE bots SET ask_first_json = ?").run('["mcp__clawtrate__message_bot"]');
  const taskId = await e.chat();
  await e.write(taskId);
  expect(e.said(taskId)).toEqual([`${BY_ITSELF} Its rules can also stop it or make it ask.`]);
});

it.each<[AskPart[], string]>([
  [["helpers"], HELPERS],
  [
    ["helpers", "agent", "plugins"],
    `${HELPERS} It also works without the agent and the plugins you added to OpenCode.`,
  ],
  [
    ["helpers", "agent", "tools", "plugins"],
    `${HELPERS} It also works without the agent, the tools and the plugins you added to OpenCode.`,
  ],
  [["tools"], "While Ada asks before changes, it works without the tools you added to OpenCode."],
])("#6641: the bot's settings name %j, and nothing else", async (parts, line) => {
  const e = engine(without(...parts));
  await e.write(await e.chat());
  expect(e.inSettings()).toBe(line);
});

it.each<[string, { withoutPlugins?: true }, string]>([
  [
    "names plugins when the bot works without the person's",
    { withoutPlugins: true },
    "OpenCode has no sign-in Ada can use. Sign-ins that come from a plugin don't work while Ada " +
      "asks before changes. Let Ada run on something else.",
  ],
  [
    "says where to sign in otherwise",
    {},
    "OpenCode isn't signed in. Sign in to it in Settings, then try again.",
  ],
])("#5080: a run that needs a sign-in %s", async (_, more, line) => {
  const failure = { kind: "auth_required" as const, choice: "one", ...more };
  const e = engine([{ type: "end", outcome: "failed", failure }]);
  const taskId = await e.chat();
  await e.write(taskId);
  expect(e.failed(taskId)).toEqual([line]);
});

it("#5080: a bot's settings say it too, only while the bot asks first and on that program", async () => {
  const e = engine(without("helpers", "tools"), []);
  expect(e.inSettings()).toBe(HELPERS);
  await e.write(await e.chat());
  expect(e.inSettings()).toBe(`${HELPERS} It also works without the tools you added to OpenCode.`);
  await e.command("bot.update", { botId: "ada", permissions: "full" });
  expect(e.inSettings()).toBeUndefined();
  await e.command("bot.update", { botId: "ada", permissions: "ask" });
  expect(e.inSettings()).toBe(HELPERS);
  e.db.prepare("UPDATE bots SET agent = 'claude' WHERE id = 'ada'").run();
  expect(e.inSettings()).toBeUndefined();
});

it("#6641: says it once more after asking first was off", async () => {
  const e = engine(...Array.from({ length: 3 }, () => without("helpers")));
  const taskId = await e.chat();
  await e.write(taskId);
  for (const permissions of ["full", "ask"])
    await e.command("bot.update", { botId: "ada", permissions });
  await e.write(taskId);
  await e.write(taskId);
  expect(e.said(taskId)).toEqual([BY_ITSELF, BY_ITSELF]);
});

it("#5080: a chat says once a run that a file wasn't read, in words any app shows", async () => {
  const unsaid: ScriptStep = { type: "notice", notice: { kind: "file_unsaid" } };
  const say: ScriptStep = { type: "say", pieces: ["Which file do you mean?"] };
  const it = engine([unsaid, unsaid, say], [unsaid, say]);
  const taskId = await it.chat();
  await it.write(taskId);
  const line =
    "OpenCode didn't say which file Ada wanted to read, so it wasn't read. If Ada needs it, name the file or attach it.";
  expect(it.said(taskId)).toEqual([line]);
  await it.write(taskId);
  expect(it.said(taskId)).toEqual([line, line]);
});
