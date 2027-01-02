// What the iPhone says of a task that runs or waits, from what a real engine says of it.
import type { ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { rowTime } from "../../../packages/ui/src/format.ts";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { botRow } from "../src/lists.ts";
import { chatRows } from "../src/transcript.ts";

const say = { type: "sendMessage" as const, mode: "auto" as const, attachmentIds: [] };

async function open() {
  const go = Promise.withResolvers<void>();
  const { address, clock } = await engine(
    [
      [{ type: "say", pieces: ["First."] }],
      [
        { type: "say", pieces: ["On it."] },
        { type: "pause", ms: 77 },
      ],
    ],
    { agent: { clock: { sleep: (ms: number) => (ms === 77 ? go.promise : Promise.resolve()) } } },
  );
  const phone = await peer(address, { cacheClosedTasks: 16, holdsQueued: true });
  const botId = await bot(phone, "Otto");
  const { key } = await phone.apply({ type: "newTask", botId, label: "Disks" });
  await phone.apply({ type: "openSession", key });
  await until(phone.client, (s) => s.transcripts[key]?.status === "ready");
  await phone.apply({ ...say, key, text: "One" });
  await until(phone.client, (s) => s.transcripts[key]!.runs.some((r) => r.state === "completed"));
  const mac = await peer(address);
  await until(mac.client, (s) => s.tasksByBot[botId]?.length);
  await mac.apply({ type: "openSession", key });
  await until(mac.client, (s) => s.transcripts[key]?.status === "ready");
  const words: string[] = [];
  const look = (state: ClawtrateState) => {
    const task = state.tasksByBot[botId]?.find((t) => t.key === key);
    const transcript = state.transcripts[key];
    if (!task || !transcript) return;
    const connected = state.connection.status === "connected";
    const row = chatRows(task, transcript, "Otto", 0, {
      connected,
      closed: false,
      engine: true,
    }).find((each) => each.kind === "running");
    if (row?.kind === "running" && words.at(-1) !== row.text) words.push(row.text);
  };
  clock.step(60_000);
  return { go, clock, phone, mac, botId, key, words, look };
}

it("#9378: an iPhone back in the app says Working while the bot answers what another device sent", async () => {
  const { go, phone, mac, botId, key, words, look } = await open();
  const socket = phone.sockets.at(-1)!;
  socket.socket.terminate();
  await until(phone.client, (s) => s.connection.status !== "connected");
  await mac.apply({ ...say, key, text: "Two" });
  await until(mac.client, (s) =>
    s.tasksByBot[botId]!.some((t) => t.key === key && t.status === "running"),
  );
  phone.client.store.subscribe(look);
  phone.clock.advance(60_000);
  await until(phone.client, (s) => s.transcripts[key]!.runs.some((r) => r.state === "running"));
  go.resolve();
  expect(words[0]).toBe("Working");
  expect(words.join(" ")).not.toMatch(/gateway/i);
});

it("#9378: Home names the request of a bot that has waited longest", async () => {
  const MIN = 60_000;
  const { address, clock } = await engine([
    [
      {
        type: "ask",
        id: "q",
        kind: "question",
        prompt: "Which disk?",
        options: [{ id: "a", label: "A" }],
      },
      { type: "ask", id: "p", kind: "approval", prompt: "Edit notes.md" },
    ],
  ]);
  const phone = await peer(address);
  const botId = await bot(phone, "Otto");
  const ask = async (label: string) => {
    const { key } = await phone.apply({ type: "newTask", botId, label });
    await phone.apply({ type: "openSession", key });
    await until(phone.client, (s) => s.transcripts[key]?.status === "ready");
    await phone.apply({ ...say, key, text: label });
    return until(phone.client, (s) =>
      s.tasksByBot[botId]?.find((t) => t.key === key && t.status === "waiting" && t.asking),
    );
  };
  const first = await ask("Question");
  clock.step(30 * MIN);
  await ask("Approval");
  const { key } = phone.client.state.tasksByBot[botId]!.find((t) => t.title === "Approval")!;
  const question = phone.client.state.transcripts[key]!.questions[0]!;
  await phone.apply({
    type: "answerQuestion",
    key,
    questionId: question.id,
    answers: { [question.questions[0]!.id]: ["A"] },
  } as never);
  const second = await until(phone.client, (s) =>
    s.tasksByBot[botId]?.find((t) => t.key === key && t.asking?.kind === "approval"),
  );
  // The question has waited 30 minutes longer than the approval.
  expect(second.asking!.createdAt - first.asking!.createdAt).toBeGreaterThanOrEqual(30 * MIN);
  const state = phone.client.state;
  const now = second.asking!.createdAt + 5 * MIN;
  const row = botRow(
    state,
    state.bots.find((b) => b.id === botId)!,
    {},
    now,
    {},
  );
  expect(row.preview).toBe("Waiting for you: a question");
});

it("#9378: Home says since when a bot waits, not when its work began", async () => {
  const MIN = 60_000;
  const go = Promise.withResolvers<void>();
  const { address, clock } = await engine(
    [
      [
        { type: "pause", ms: 77 },
        { type: "ask", id: "q", kind: "question", prompt: "Which disk?" },
      ],
    ],
    { agent: { clock: { sleep: () => go.promise } } },
  );
  const phone = await peer(address);
  const botId = await bot(phone, "Otto");
  const { key } = await phone.apply({ type: "newTask", botId, label: "Disks" });
  await phone.apply({ type: "openSession", key });
  await until(phone.client, (s) => s.transcripts[key]?.status === "ready");
  await phone.apply({ ...say, key, text: "Tidy the disks" });
  await until(phone.client, (s) => s.tasksByBot[botId]!.some((t) => t.status === "running"));
  clock.step(40 * MIN);
  go.resolve();
  const task = await until(phone.client, (s) => s.tasksByBot[botId]!.find((t) => t.asking));
  const state = phone.client.state;
  // Five minutes after it asked.
  const now = task.asking!.createdAt + 5 * MIN;
  const row = botRow(
    state,
    state.bots.find((b) => b.id === botId)!,
    {},
    now,
    {},
  );
  expect(row.time).toBe(rowTime(task.asking!.createdAt, now));
});
