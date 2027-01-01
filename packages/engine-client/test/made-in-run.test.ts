// The run a bot changed something of itself in, from the engine's record to what the app draws, and
// the ask to set up that says it is one.
import { botMainConversation } from "@clawtrate/core";
import type { Message, TaskLine } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import type { TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const message = (id: string, fields: Partial<Message>): Message => ({
  id,
  role: "system",
  text: "Ada changed something.",
  taskId: "t1",
  status: "whole",
  turnId: null,
  fromBot: null,
  commandId: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  createdAt: 1,
  ordinal: 1,
  ...fields,
});

const drawn = (messages: Message[]) => {
  const record: TaskRecord = {
    sequence: 1,
    task: null,
    messages,
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
  };
  return transcriptOf("t1", record, 5).items.map((item) => item.engineLine ?? item.limitLowered);
};

const change = { botId: "ada", changeId: "c1", undone: false } as const;
const LINES: TaskLine[] = [
  { kind: "bot-setting-changed", ...change, setting: "instructions" },
  { kind: "bot-setting-changed", ...change, setting: "job", job: "Plans.", jobCut: false },
  {
    kind: "run-setting-changed",
    ...change,
    setting: "effort",
    from: null,
    fromShown: "medium",
    to: "high",
  },
  { kind: "run-setting-changed", ...change, setting: "fast", from: true, to: false },
  { kind: "mac-view-only", ...change },
];
const LIMIT = { ...change, from: 10, to: 5 };

it("#9035: each change keeps the run the engine names and that it set the bot up", () => {
  const made = { turnId: "turn-1", setup: true } as const;
  const items = drawn([
    ...LINES.map((line, index) => message(`m${index}`, { line: { ...line, ...made } })),
    message("skill", {
      line: { kind: "skill-learned", ...change, ...made, name: "water", change: "made" },
    }),
    message("runs", { limitLowered: { kind: "run-limit-lowered", ...LIMIT, ...made } }),
    message("week", {
      weekLowered: { kind: "week-limit-lowered", ...LIMIT, from: null, ...made },
    }),
  ]);
  expect(items).toHaveLength(LINES.length + 3);
  for (const item of items) expect(item).toMatchObject(made);
});

it("#9035: a change from an engine before that says no run", () => {
  const items = drawn([
    ...LINES.map((line, index) => message(`m${index}`, { line })),
    message("runs", { limitLowered: { kind: "run-limit-lowered", ...LIMIT } }),
  ]);
  expect(items).toHaveLength(LINES.length + 1);
  for (const item of items) {
    expect(item).not.toHaveProperty("turnId");
    expect(item).not.toHaveProperty("setup");
  }
});

it("#9035: the ask to set up says it is one to the engine, and a first request doesn't", async () => {
  const { address } = await engine([
    [{ type: "say", pieces: ["Ready."] }],
    [{ type: "say", pieces: ["Watered."] }],
  ]);
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = botMainConversation(botId, me.client.state.tasksByBot[botId] ?? []);
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  const ask = { type: "sendSetupMessage", key, stamp: stamp(me.client) } as const;
  await me.apply({ ...ask, text: "Set yourself up.", setup: true });
  await until(me.client, (state) => (state.transcripts[key]?.items.length ?? 0) === 2);
  await me.apply({ ...ask, text: "Water the beds." });
  const sent = me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "message.send")
    .map((frame) => (frame.payload as { setup?: unknown }).setup);
  expect(sent).toEqual([true, undefined]);
});
