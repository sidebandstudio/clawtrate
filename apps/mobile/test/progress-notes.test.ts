// A bot's progress notes in an iPhone chat (#3742), against a real engine in this process with its
// scripted agent: the engine marks the words before each action as notes, and the chat folds them
// into the run's work beside its actions, with the answer as the reply. A card waiting on the person
// stays out of the fold, also on a second device's first read, and a reply with no note is drawn
// whole. The phone's own client asks for no mark, so there every note stays a message in the chat
// (#4730). Every name and text is invented.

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

const ASKING = "I need your answer before I water.";
const LONG =
  "Both beds need water tonight.\n\nThe north bed is driest.\n\n- Water it first\n- Then the south";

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

  for (const [kind, options, card, waiting] of [
    ["question", [{ id: "tonight", label: "Tonight" }], "question", "Waiting for you"],
    [
      "approval",
      [
        { id: "accept", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      "approval-card",
      "Waiting for an answer",
    ],
  ] as const)
    it(`#3742: an open ${kind} stays in view below the folded note, also on another device's first read`, async () => {
      const { address, me, botId, key, task } = await sent([
        { type: "say", pieces: [FIRST] },
        { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "completed" },
        { type: "say", pieces: [ASKING] },
        { type: "ask", id: "water", kind, prompt: "Water the beds?", options },
        { type: "say", pieces: [ANSWER] },
      ]);
      const asked = (state: ClawtrateState) => {
        const found = state.transcripts[key];
        const cards = kind === "question" ? found?.questions : found?.approvals;
        return cards?.some((card) => card.status === "pending") &&
          found?.items.some((item) => item.progress)
          ? found
          : undefined;
      };
      const live = await until(me.client, asked);
      // The run's work closed: the note is in it, the words before the card and the card are not.
      expect(rows(task(), live, false, me.client.state.connection).slice(-3)).toEqual([
        ["activity", waiting],
        ["bot", ASKING],
        [card, ""],
      ]);
      const other = await peer(address);
      await until(other.client, (state) =>
        state.tasksByBot[botId]?.some((each) => each.key === key),
      );
      await createEngineSession(other.client).apply({ type: "openSession", key });
      const read = await until(other.client, asked);
      const theirs = other.client.state.tasksByBot[botId]!.find((each) => each.key === key)!;
      expect(rows(theirs, read, false, other.client.state.connection).slice(-3)).toEqual([
        ["activity", waiting],
        ["bot", ASKING],
        [card, ""],
      ]);
    });

  for (const [named, turn] of [
    ["with no note", [{ type: "say", pieces: LONG.split(/(?<=\n\n)/) }]],
    [
      "that ends on an action",
      [
        { type: "say", pieces: [LONG] },
        { type: "work", id: "read", kind: "command", title: "cat beds.md", status: "completed" },
      ],
    ],
  ] satisfies [string, Turn][])
    it(`#3742: a reply ${named} is drawn whole as the reply`, async () => {
      const { me, key, task } = await sent(turn);
      const ended = await until(me.client, (state) => {
        const found = state.transcripts[key];
        return found?.runs[0]?.state === "completed" &&
          found.items.some((item) => item.blocks.some((b) => b.kind === "text" && b.text === LONG))
          ? found
          : undefined;
      });
      for (const open of [false, true]) {
        const shown = rows(task(), ended, open);
        expect(shown.some(([kind]) => kind === "progress")).toBe(false);
        expect(shown.filter(([kind]) => kind === "bot")).toEqual([["bot", LONG]]);
      }
    });
});
