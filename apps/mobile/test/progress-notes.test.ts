// A bot's progress notes in an iPhone chat (#3742), against a real engine in this process with its
// scripted agent: the engine marks the words before each action as notes, and the chat folds them
// into the run's work beside its actions, with the answer as the reply. Every name and text is
// invented.

import { callFromStep, type Transcript } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { withRunActivity } from "../src/presentation/run-activity.ts";
import { chatRows, runningWords } from "../src/transcript.ts";

const FIRST = "I'm reading the bed notes first.\n\nThen I'll check the list.";
const SECOND = "Now the watering list.";
const ANSWER = "Both beds need water tonight.";
const link = { connected: true, closed: false };

/** A task whose turn says a note before each of two actions, then its answer. */
async function narrated() {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { address } = await engine(
    [
      [
        { type: "say", pieces: [FIRST] },
        { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "running" },
        { type: "pause", ms: 1 },
        { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "completed" },
        { type: "say", pieces: [SECOND] },
        { type: "work", id: "list", kind: "command", title: "ls", status: "completed" },
        { type: "say", pieces: [ANSWER] },
      ],
    ],
    { agent: { clock: { sleep: () => held } } },
  );
  const me = await peer(address);
  const botId = await bot(me);
  const session = createEngineSession(me.client);
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  await session.apply({
    type: "sendMessage",
    key,
    text: "Water?",
    mode: "auto",
    attachmentIds: [],
  });
  const task = () => me.client.state.tasksByBot[botId]!.find((each) => each.key === key)!;
  const live = await until(me.client, () => {
    const found = me.client.state.transcripts[key];
    return found?.items.some((item) => item.progress) && found.runs[0]?.steps.length
      ? found
      : undefined;
  });
  const running = runningWords(task(), live, "Ada", link);
  release();
  const ended = await until(me.client, () => {
    const found = me.client.state.transcripts[key];
    return found?.runs[0]?.state === "completed" &&
      found.items.some((item) => item.blocks.some((b) => b.kind === "text" && b.text === ANSWER))
      ? found
      : undefined;
  });
  return { running, ended, task: task() };
}

/** The chat's rows as the screen puts them together, the run's work open or closed. */
const rows = (task: Awaited<ReturnType<typeof narrated>>["task"], transcript: Transcript) =>
  withRunActivity(
    chatRows(task, transcript, "Ada", Date.now(), link),
    transcript,
    false,
    (step, run) => callFromStep(step, run),
    undefined,
    () => true,
  ).map((row) => [row.kind, "text" in row ? row.text : ""]);

describe("#3742: progress notes on iPhone", () => {
  it("#3742: the answer is the reply, the notes fold into the run's work beside its actions, and the live line says the latest note", async () => {
    const { running, ended, task } = await narrated();
    expect(running?.text).toBe("I'm reading the bed notes first.");
    const shown = rows(task, ended);
    expect(shown.filter(([kind]) => kind === "bot")).toEqual([["bot", ANSWER]]);
    // The run's work, open: each note before the action it led to, then the reply.
    const work = shown.slice(shown.findIndex(([kind]) => kind === "activity") + 1);
    expect(work.map(([kind, text]) => (kind === "progress" ? text : kind))).toEqual([
      FIRST,
      "action",
      SECOND,
      "action",
      "bot",
      "run-line",
    ]);
  });

  it("#3742: a turn recorded before notes were marked reads as before", async () => {
    const { ended, task } = await narrated();
    const old = { ...ended, items: ended.items.map(({ progress: _, ...item }) => item) };
    const shown = rows(task, old);
    expect(shown.some(([kind]) => kind === "progress")).toBe(false);
    expect(shown.filter(([kind]) => kind === "bot")).toEqual([
      ["bot", FIRST],
      ["bot", SECOND],
      ["bot", ANSWER],
    ]);
  });
});
