// On the phone's own client a bot's notes while it works stay messages in the chat (#4730): it
// asks the engine for no note mark, so nothing folds them away and the live line names the action.
// Against a real engine in this process with its scripted agent. Every name and text is invented.

import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  callFromStep,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createEngineSession, type EngineSocket } from "@clawtrate/engine-client";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { bot, engine, peer, SECRET, until } from "../../../packages/engine-client/test/engine.ts";
import { engineClient } from "../src/engine.ts";
import { withRunActivity } from "../src/presentation/run-activity.ts";
import { withQuestions } from "../src/presentation/questions.ts";
import { chatRows, runningWords } from "../src/transcript.ts";

const FIRST = "I'm reading the bed notes first.\n\nThen I'll check the list.";
const SECOND = "Now the watering list.";
const ANSWER = "Both beds need water tonight.";
const link = { connected: true, closed: false };
type Turn = Parameters<typeof engine>[0][number];

/** A task on a new engine whose agent plays `turn` for "Water?", sent. */
async function sent(turn: Turn, agent?: NonNullable<Parameters<typeof engine>[1]>["agent"]) {
  const { address } = await engine([turn], agent ? { agent } : {});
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
  return { address, me, botId, key, task };
}

/**
 * A task whose turn says a note before each of two actions, then its answer, read by the test's
 * client, which asks for the mark, or by the phone's own (`onPhone`).
 */
async function narrated(onPhone = false) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const sending = await sent(
    [
      { type: "say", pieces: [FIRST] },
      { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "running" },
      { type: "pause", ms: 1 },
      { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "completed" },
      { type: "say", pieces: [SECOND] },
      { type: "work", id: "list", kind: "command", title: "ls", status: "completed" },
      { type: "say", pieces: [ANSWER] },
    ],
    { clock: { sleep: () => held } },
  );
  const { address, key, botId } = sending;
  let reader = sending.me.client;
  if (onPhone) {
    const phone = engineClient(
      (url) => new WebSocket(url) as unknown as EngineSocket,
      address,
      { credential: SECRET },
      new AttachmentStore({ newId: randomUUID }),
    );
    onTestFinished(() => phone.engine.stop());
    await phone.client.connect({ url: address });
    await phone.session.apply({ type: "openSession", key });
    reader = phone.engine;
  }
  const task = () => reader.state.tasksByBot[botId]!.find((each) => each.key === key)!;
  const live = await until(reader, (state) => {
    const found = state.transcripts[key];
    return (onPhone || found?.items.some((item) => item.progress)) && found?.runs[0]?.steps.length
      ? found
      : undefined;
  });
  const running = runningWords(task(), live, "Ada", link);
  release();
  const ended = await until(reader, (state) => {
    const found = state.transcripts[key];
    return found?.runs[0]?.state === "completed" &&
      found.items.some((item) => item.blocks.some((b) => b.kind === "text" && b.text === ANSWER))
      ? found
      : undefined;
  });
  return { running, ended, task: task() };
}

/** The chat's rows as the screen puts them together, the run's work open or closed. */
const rows = (
  task: Task,
  transcript: Transcript,
  open = true,
  connection: Pick<ClawtrateState["connection"], "canAnswer" | "engine"> = {
    canAnswer: true,
    engine: true,
  },
) =>
  withRunActivity(
    withQuestions(chatRows(task, transcript, "Ada", Date.now(), link), transcript, connection),
    transcript,
    false,
    (step, run) => callFromStep(step, run),
    undefined,
    () => open,
  ).map((row) => [row.kind, "text" in row ? row.text : ""]);

describe("#4730: notes on the phone's own client", () => {
  it("#4730: on the phone's own client the live line names the action, and every note stays a message in the chat, the run's work open or closed", async () => {
    const { running, ended, task } = await narrated(true);
    expect(ended.items.some((item) => item.progress)).toBe(false);
    expect(running?.text).toBe("Running cat");
    for (const open of [false, true]) {
      const shown = rows(task, ended, open);
      expect(shown.some(([kind]) => kind === "progress")).toBe(false);
      expect(shown.filter(([kind]) => kind === "bot")).toEqual([
        ["bot", FIRST],
        ["bot", SECOND],
        ["bot", ANSWER],
      ]);
    }
  });
});
