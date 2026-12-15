// The iPhone chat as a turn ends on the engine, at each update of the store (#952, #1284), against
// a real engine in this process with its scripted agent: from the update that draws the reply's
// first words on, it is drawn once, in the same place, and never leaves the screen; what is around
// it keeps its place as the turn ends. On the engine the reply's message comes in the update that
// ends its live text, so no read is awaited. Every name and text is invented.

import { isTerminal, type ClawtrateState, type Task, type Transcript } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { describe, expect, it } from "vitest";
import {
  bot,
  engine,
  peer,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { withQuestions } from "../src/presentation/questions.ts";
import { chatRows } from "../src/transcript.ts";

type ScriptStep = Parameters<typeof engine>[0][number][number];
type Session = ReturnType<typeof createEngineSession>;
type AgentOptions = NonNullable<Parameters<typeof engine>[1]>["agent"];

const ASK = "How much room is left?";
const ANSWER = ["Both disks have room: ", "40 GB free on the first, 12 GB on the second."];
const STEER = "Only the first disk.";
const PARTIAL = ["The first disk has 40 GB free, ", "and the second"];
const WHICH: ScriptStep = {
  type: "ask",
  id: "which",
  kind: "question",
  prompt: "Which disk first?",
  options: [{ id: "first", label: "The first" }],
};

/** The chat's rows as the screen puts them together (`Chat.tsx`). */
function shown(task: Task, transcript: Transcript, state: ClawtrateState) {
  const link = { connected: state.connection.status === "connected", closed: false };
  return withQuestions(
    withOutgoing(chatRows(task, transcript, "Ada", 0, link), transcript, true, "Ada"),
    transcript,
    state.connection,
  );
}
type Update = { transcript: Transcript; rows: ReturnType<typeof shown> };

/**
 * A task on an engine whose agent plays `turn` for the message sent, and the chat at every update
 * of the task the store makes from the send on. `during` acts while the turn goes on; `agent` gives
 * the scripted agent more of its options.
 */
async function sent(
  turn: ScriptStep[],
  during: (task: { me: Peer; session: Session; key: string }) => Promise<void> = noop,
  agent?: AgentOptions,
) {
  const { address } = await engine([turn], agent === undefined ? {} : { agent });
  const me = await peer(address);
  const botId = await bot(me);
  const session = createEngineSession(me.client);
  const { key } = await session.apply({ type: "newTask", botId, label: "Disks" });
  await session.apply({ type: "openSession", key });
  const updates: Update[] = [];
  let last: Transcript | undefined;
  const stop = me.client.store.subscribe((state) => {
    const transcript = state.transcripts[key];
    const task = state.tasksByBot[botId]?.find((each) => each.key === key);
    if (!transcript || !task || transcript === last) return;
    last = transcript;
    updates.push({ transcript, rows: shown(task, transcript, state) });
  });
  await session.apply({ type: "sendMessage", key, text: ASK, mode: "auto", attachmentIds: [] });
  await during({ me, session, key });
  await until(me.client, (state) => {
    const run = state.transcripts[key]?.runs[0];
    return run !== undefined && ["completed", "stopped", "failed"].includes(run.state);
  });
  stop();
  return updates;
}
const noop = async () => {};

/**
 * Each update from the one that draws the reply's first words: how many bubbles say it, and where
 * the one that does is. The reply is whole while the turn still goes on, and at the end.
 */
function replyAt(updates: Update[], pieces: string[]) {
  const saying = (update: Update) =>
    update.rows.flatMap((row) =>
      row.kind === "bot" && row.text.startsWith(pieces[0]!) ? [row] : [],
    );
  const from = updates.findIndex((update) => saying(update).length > 0);
  expect(from).toBeGreaterThanOrEqual(0);
  const seen = updates.slice(from);
  const whole = (update: Update) => saying(update)[0]?.text === pieces.join("");
  expect(
    seen.some((update) => !isTerminal(update.transcript.runs[0]!.state) && whole(update)),
  ).toBe(true);
  expect(whole(seen.at(-1)!)).toBe(true);
  return seen.map((update) => ({
    copies: saying(update).length,
    at: update.rows.findIndex((row) => row.kind === "bot" && row.text.startsWith(pieces[0]!)),
  }));
}

/** The text of a message in the task. */
const said = (item: Transcript["items"][number]) =>
  item.blocks[0]?.kind === "text" ? item.blocks[0].text : null;
/** The steer's row, as the chat draws a message of yours. */
const isSteer = (row: Update["rows"][number]) =>
  (row.kind === "user" || row.kind === "outgoing") && "text" in row && row.text === STEER;
const kinds = (update: Update) => update.rows.map((row) => row.kind);
const ended = (updates: Update[], state: string) =>
  updates.filter((update) => update.transcript.runs[0]?.state === state);

describe("one copy of a turn's reply at every update on the engine, from its first words to the end", () => {
  it("a finished turn of this device's message: once, after your message, and nothing that says it runs at the end", async () => {
    const updates = await sent([{ type: "say", pieces: ANSWER }]);
    const seen = replyAt(updates, ANSWER);
    expect(seen).toEqual(seen.map(() => ({ copies: 1, at: 2 })));
    expect(kinds(ended(updates, "completed").at(-1)!)).toEqual(["stamp", "user", "bot"]);
  });

  it("a turn this device stopped: its words as they were, and its own line once, from the stop on", async () => {
    const updates = await sent(
      [{ type: "say", pieces: PARTIAL }, WHICH],
      async ({ me, session, key }) => {
        const asked = await until(me.client, (state) => {
          const run = state.transcripts[key]?.runs[0];
          return run?.state === "waiting" && run;
        });
        await session.apply({ type: "stopRun", key, runId: asked.id });
      },
    );
    const seen = replyAt(updates, PARTIAL);
    expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
    const stopped = ended(updates, "stopped");
    expect(stopped.length).toBeGreaterThanOrEqual(1);
    for (const update of stopped) {
      // Its stop's note alone says the reply was cut off (#2430). The question, still open to a
      // late answer, waits at the end, after what was said before it.
      expect(kinds(update)).toEqual(["stamp", "user", "bot", "question", "ending"]);
      expect(update.rows[4]).toMatchObject({ text: expect.stringMatching(/^Stopped after /) });
    }
  });

  it("a failed turn's reply after its action: once, with its card and line, and nothing that says it runs", async () => {
    const updates = await sent([
      { type: "work", id: "df", kind: "command", title: "df -h", status: "completed" },
      { type: "say", pieces: PARTIAL },
      { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
    ]);
    const seen = replyAt(updates, PARTIAL);
    expect(seen).toEqual(seen.map(() => ({ copies: 1, at: 2 })));
    const failed = ended(updates, "failed");
    expect(failed.length).toBeGreaterThanOrEqual(1);
    for (const update of failed) {
      expect(kinds(update)).toEqual(["stamp", "user", "bot", "note", "turn-error", "run-line"]);
    }
  });
});

describe("what is around a reply keeps its place as the turn ends on the engine", () => {
  it("a question the turn asked stays before the reply, as while the turn went on", async () => {
    const updates = await sent(
      [WHICH, { type: "say", pieces: ANSWER }],
      async ({ me, session, key }) => {
        const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
        await session.apply({
          type: "answerQuestion",
          key,
          questionId: question.id,
          answers: { answer: [{ option: 0 }] },
        });
      },
    );
    const seen = replyAt(updates, ANSWER);
    // After the person's answer, their own message where it was given.
    expect(seen).toEqual(seen.map(() => ({ copies: 1, at: 3 })));
    const from = updates.findIndex((update) => kinds(update).includes("question"));
    expect(from).toBeGreaterThanOrEqual(0);
    // The card while it is open, then the answer in its place.
    for (const update of updates.slice(from)) {
      const open = kinds(update).includes("question");
      expect(kinds(update).slice(0, 3)).toEqual(["stamp", "user", open ? "question" : "user"]);
    }
    const last = ended(updates, "completed").at(-1)!;
    expect(kinds(last)).toEqual(["stamp", "user", "user", "bot"]);
    expect(last.rows[2]).toMatchObject({ text: "The first", question: "Which disk first?" });
  });
  it("a steer sent while the turn works, before its reply: the steer stays before the reply, which is drawn once in one place", async () => {
    // The turn waits at its pause until the steer is in; the agent takes a steer into the turn.
    let resume = () => {};
    const held = new Promise<void>((resolve) => (resume = resolve));
    const updates = await sent(
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ANSWER },
      ],
      async ({ me, session, key }) => {
        await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "running");
        await session.apply({
          type: "sendMessage",
          key,
          text: STEER,
          mode: "auto",
          attachmentIds: [],
        });
        await until(me.client, (state) =>
          state.transcripts[key]?.items.some(
            (item) => item.role === "user" && said(item) === STEER,
          ),
        );
        resume();
      },
      { clock: { sleep: () => held } as never, capabilities: { canSteer: true } },
    );
    // The steer joined the turn: one run, no turn of its own.
    expect(updates.at(-1)!.transcript.runs).toHaveLength(1);
    const seen = replyAt(updates, ANSWER);
    expect(seen).toEqual(seen.map(() => ({ copies: 1, at: 3 })));
    const from = updates.findIndex((update) => update.rows.some(isSteer));
    expect(from).toBeGreaterThanOrEqual(0);
    for (const update of updates.slice(from)) {
      expect(update.rows.findIndex(isSteer)).toBe(2);
      expect(update.rows.filter(isSteer)).toHaveLength(1);
    }
    expect(kinds(ended(updates, "completed").at(-1)!)).toEqual(["stamp", "user", "user", "bot"]);
  });

  it("a steer sent after the reply's words began: the steer stays after the reply, which is drawn once in one place (#2485)", async () => {
    // The turn says its reply, then waits at its pause until the steer is in.
    let resume = () => {};
    const held = new Promise<void>((resolve) => (resume = resolve));
    const updates = await sent(
      [
        { type: "say", pieces: PARTIAL },
        { type: "pause", ms: 1 },
      ],
      async ({ me, session, key }) => {
        await until(me.client, (state) =>
          state.transcripts[key]?.runs[0]?.text.startsWith(PARTIAL.join("")),
        );
        await session.apply({
          type: "sendMessage",
          key,
          text: STEER,
          mode: "auto",
          attachmentIds: [],
        });
        await until(me.client, (state) =>
          state.transcripts[key]?.items.some(
            (item) => item.role === "user" && said(item) === STEER,
          ),
        );
        resume();
      },
      { clock: { sleep: () => held } as never, capabilities: { canSteer: true } },
    );
    expect(updates.at(-1)!.transcript.runs).toHaveLength(1);
    const seen = replyAt(updates, PARTIAL);
    expect(seen.every((each) => each.copies === 1)).toBe(true);
    expect(new Set(seen.map((each) => each.at)).size).toBe(1);
    const reply = seen[0]!.at;
    const from = updates.findIndex((update) => update.rows.some(isSteer));
    expect(from).toBeGreaterThanOrEqual(0);
    for (const update of updates.slice(from)) {
      expect(update.rows.filter(isSteer)).toHaveLength(1);
      expect(update.rows.findIndex(isSteer)).toBeGreaterThan(reply);
    }
  });
});
