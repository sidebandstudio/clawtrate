// The iPhone chat as a run ends, at each update of the store (#1284): the run's reply never leaves
// the screen between the run's end and the history read that holds its row, and is never drawn
// twice. The phone draws a run that ended from the engine while core says its reply's row is
// awaited (`replyAwaited`, #912), as the desktop does. Every name and text is invented.

import {
  isTerminal,
  type ClawtrateClient,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
  questionRecord,
} from "../../../packages/core/test/client-harness.ts";
import { deferred, until, type FakeGateway } from "../../../packages/core/test/fake-gateway.ts";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { withQuestions } from "../src/presentation/questions.ts";
import { chatRows } from "../src/transcript.ts";

// The task's row says nothing runs: what the chat says of a run is the engine's alone.
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "done",
  unread: false,
};

/** The chat's rows as the screen puts them together (`Chat.tsx`). */
function shown(transcript: Transcript, state: ClawtrateState) {
  const link = { connected: state.connection.status === "connected", closed: false };
  return withQuestions(
    withOutgoing(chatRows(TASK, transcript, "Otto", 0, link), transcript, true, "Otto"),
    transcript,
    state.connection,
  );
}
type Shown = ReturnType<typeof shown>;
type Update = { transcript: Transcript; rows: Shown };

/** The chat at every update of the task the store makes from now on. */
function record(client: ClawtrateClient) {
  const updates: Update[] = [];
  let last = client.state.transcripts[KEY];
  const stop = client.store.subscribe((state) => {
    const transcript = state.transcripts[KEY];
    if (!transcript || transcript === last) return;
    last = transcript;
    updates.push({ transcript, rows: shown(transcript, state) });
  });
  return { updates, stop };
}

/** The run ended, and core still awaits its reply's row. */
const awaiting = (update: Update) =>
  update.transcript.runs.some((run) => isTerminal(run.state) && run.endUnread === true);

/**
 * Each update from the one that holds the run's last words: how many bubbles say them, which row
 * draws them and where, and whether the run ended with its reply's row awaited. At least one
 * update is between the end and the read, so the read never lands with the end.
 */
function replyAt(updates: Update[], text: string) {
  const from = updates.findIndex((update) =>
    update.transcript.runs.some((run) => run.text === text),
  );
  expect(from).toBeGreaterThanOrEqual(0);
  const seen = updates.slice(from);
  expect(seen.some(awaiting)).toBe(true);
  return seen.map((update) => {
    const at = update.rows.findIndex((row) => row.kind === "bot" && row.text === text);
    return {
      copies: update.rows.filter((row) => row.kind === "bot" && row.text === text).length,
      id: update.rows[at]?.id ?? null,
      at,
      awaited: awaiting(update),
    };
  });
}

/** What each update says, row by row. */
const kinds = (update: Update) => update.rows.map((row) => row.kind);

const send = (gateway: FakeGateway, runId: string, frames: Array<[string, unknown]>, seq = 1) =>
  frames.forEach(([stream, data], i) =>
    gateway.emit("agent", agentEvent(runId, seq + i, stream, data as Record<string, unknown>)),
  );
const start: Array<[string, unknown]> = [["lifecycle", { phase: "start", startedAt: 1_001 }]];
const said = (itemId: string, text: string): Array<[string, unknown]> => [
  ["assistant", { text, delta: text, itemId }],
];
const call = (id: string): Array<[string, unknown]> => [
  ["item", { itemId: `tool:${id}`, toolCallId: id, name: "df", kind: "tool", phase: "start" }],
  ["tool", { toolCallId: id, name: "df", phase: "start", args: { path: "/" } }],
  ["tool", { toolCallId: id, name: "df", phase: "result", result: { content: [] } }],
  ["item", { itemId: `tool:${id}`, toolCallId: id, name: "df", kind: "tool", phase: "end" }],
];
const end: Array<[string, unknown]> = [["lifecycle", { phase: "end", endedAt: 1_100 }]];

const ASK = "How much room is left?";
const ANSWER = "Both disks have room: 40 GB free on the first, 12 GB on the second.";
const PARTIAL = "The first disk has 40 GB free, and the second";

const person = (key?: string) => ({
  role: "user",
  content: ASK,
  __openclaw: { id: "u-1", seq: 1, ...(key ? { idempotencyKey: key } : {}) },
});
const row = (id: string, seq: number, runId: string, content: unknown[], stopReason = "stop") => ({
  role: "assistant",
  content,
  stopReason,
  __openclaw: { id, seq, runId },
});
const words = (text: string) => ({ type: "text", text });
const toolCall = (id: string) => ({ type: "toolCall", id, name: "df", arguments: { path: "/" } });

/** A task whose history holds these rows when it opens. */
async function opened(history: unknown[] = []) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history });
  return openTask({ gateway });
}

/** History's next read answers when the test says, with these rows, and what more it says. */
function readLater(gateway: FakeGateway) {
  const read = deferred<unknown>();
  gateway.handlers["chat.history"] = () => read.promise;
  return (messages: unknown[], more: Record<string, unknown> = {}) =>
    read.resolve({ messages, ...more });
}

/** A read while the run goes on, answered at once with these rows, as after a row is written. */
async function readNow(
  gateway: FakeGateway,
  transcript: () => Transcript,
  messages: unknown[],
): Promise<void> {
  gateway.handlers["chat.history"] = () => ({ messages, inFlightRun: { runId: "run-9" } });
  gateway.emit("session.message", { sessionKey: KEY });
  await until(() => transcript().items.length === messages.length);
}

/** This device's message, run under its own key, as the gateway names a run of a message. */
async function sentOwn(
  client: ClawtrateClient,
  gateway: FakeGateway,
  transcript: () => Transcript,
) {
  gateway.handlers["chat.send"] = (params) => ({
    runId: (params as { idempotencyKey: string }).idempotencyKey,
    status: "started",
  });
  const id = client.sendMessage(KEY, ASK);
  await until(() => transcript().outbox[0]?.status === "sent");
  return id;
}

describe("#1284: one copy of a run's reply at every update, from its last words to the read that holds its row", () => {
  it("a completed run of this device's message: drawn live, then awaited in the same row, then history's row in its place", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const id = await sentOwn(client, gateway, transcript);
      const { updates, stop } = record(client);
      send(gateway, id, [...start, ...said("s:0", ANSWER)]);
      await until(() => transcript().runs[0]?.text === ANSWER);
      const land = readLater(gateway);
      send(gateway, id, end, 3);
      await until(() => transcript().runs[0]?.state === "completed");
      land([person(`${id}:user`), row("a-2", 2, id, [words(ANSWER)])]);
      await until(() => transcript().items.length === 2);
      stop();
      // The row keeps its id from live to awaited, so it doesn't move; history's row takes its
      // place when the read lands. Your message stays before it.
      expect(replyAt(updates, ANSWER)).toEqual([
        { copies: 1, id: `live:${id}`, at: 1, awaited: false },
        { copies: 1, id: `live:${id}`, at: 1, awaited: true },
        { copies: 1, id: "a-2:1:t0", at: 1, awaited: false },
      ]);
      // An awaited run is not running: no status line once it ended.
      expect(updates.slice(-3).map(kinds)).toEqual([
        ["outgoing", "bot", "running"],
        ["outgoing", "bot"],
        ["user", "bot"],
      ]);
    } finally {
      client.stop();
    }
  });

  it("a run this device stopped: its words as they were, and its own line once, from the stop to the read", async () => {
    const { client, gateway, transcript } = await opened([person()]);
    try {
      const { updates, stop } = record(client);
      send(gateway, "run-9", [...start, ...said("s:0", PARTIAL)]);
      await until(() => transcript().runs[0]?.text === PARTIAL);
      const land = readLater(gateway);
      await client.stopRun(KEY, "run-9");
      gateway.emit("chat", { runId: "run-9", sessionKey: KEY, seq: 3, state: "aborted" });
      await until(() => transcript().runs[0]?.state === "stopped");
      land([person(), row("a-2", 2, "run-9", [words(PARTIAL)], "aborted")]);
      await until(() => transcript().items.length === 2);
      stop();
      const seen = replyAt(updates, PARTIAL);
      expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
      expect(seen.map((each) => each.at)).toEqual(seen.map(() => 1));
      expect(seen.at(-1)!.id).toBe("a-2:1:t0");
      // From the stop on: the reply, said to be cut off, then how it ended, once, and nothing
      // that says it runs.
      const stopped = updates.filter((update) => update.transcript.runs[0]!.state === "stopped");
      expect(stopped.length).toBeGreaterThanOrEqual(2);
      for (const update of stopped) {
        expect(kinds(update)).toEqual(["user", "bot", "note", "ending"]);
        expect(update.rows[2]).toMatchObject({ text: "Incomplete" });
        expect(update.rows[3]!.id).toBe("ending:run-9");
        expect(update.rows[3]).toMatchObject({ text: expect.stringMatching(/^Stopped after /) });
      }
    } finally {
      client.stop();
    }
  });

  it("a failed run's reply after its call, the call's row read before the end: once, and nothing that says it runs", async () => {
    const callRow = row("a-2", 2, "run-9", [toolCall("c1")]);
    const { client, gateway, transcript } = await opened([person()]);
    try {
      const { updates, stop } = record(client);
      send(gateway, "run-9", [...start, ...call("c1"), ...said("s:1", PARTIAL)]);
      await until(() => transcript().runs[0]?.text === PARTIAL);
      await readNow(gateway, transcript, [person(), callRow]);
      const land = readLater(gateway);
      gateway.emit("chat", {
        runId: "run-9",
        sessionKey: KEY,
        seq: 7,
        state: "error",
        errorMessage: "The model stopped answering.",
      });
      await until(() => transcript().runs[0]?.state === "failed");
      // The gateway keeps a run's rows as one item: the reply's text is after the call in it.
      land([person(), callRow, row("a-3", 3, "run-9", [words(PARTIAL)], "error")]);
      await until(() => transcript().items[1]?.blocks.length === 2);
      stop();
      const seen = replyAt(updates, PARTIAL);
      expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
      // The call's line comes in above the reply with the read while the run goes on.
      expect(seen.map((each) => each.at)).toEqual([1, ...seen.slice(1).map(() => 2)]);
      expect(seen.map((each) => each.id)).toEqual([
        ...seen.slice(0, -1).map(() => "live:run-9"),
        "a-2:1:t1",
      ]);
      // Its card and its line at every update; the reply says it was cut off while the engine
      // draws it. History keys the failure to no message, so its row isn't placed under a turn.
      const failed = updates.filter((update) => update.transcript.runs[0]!.state === "failed");
      for (const update of failed) {
        const live = update.rows.some((each) => each.id === "live:run-9");
        expect(kinds(update)).toEqual([
          "user",
          "action",
          "bot",
          ...(live ? ["note"] : []),
          "turn-error",
          "run-line",
        ]);
      }
    } finally {
      client.stop();
    }
  });

  it("a reply after a tool call whose row comes only with the reply's: once at every update", async () => {
    const { client, gateway, transcript } = await opened([person()]);
    try {
      const { updates, stop } = record(client);
      send(gateway, "run-9", [...start, ...call("c1"), ...said("s:1", ANSWER)]);
      await until(() => transcript().runs[0]?.text === ANSWER);
      const land = readLater(gateway);
      send(gateway, "run-9", end, 7);
      await until(() => transcript().runs[0]?.state === "completed");
      land([
        person(),
        row("a-2", 2, "run-9", [toolCall("c1")]),
        row("a-3", 3, "run-9", [words(ANSWER)]),
      ]);
      await until(() => transcript().items[1]?.blocks.length === 2);
      stop();
      const seen = replyAt(updates, ANSWER);
      expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
      // The phone draws a call from history: its line comes in above the reply with the read.
      expect(seen.at(-2)).toEqual({ copies: 1, id: "live:run-9", at: 1, awaited: true });
      expect(seen.at(-1)).toEqual({ copies: 1, id: "a-2:1:t1", at: 2, awaited: false });
    } finally {
      client.stop();
    }
  });

  it("after a reconnect: a read asked before the end holds no reply, and the reply stays until the next one lands", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const { updates, stop } = record(client);
      send(gateway, "run-9", [...start, ...said("s:0", PARTIAL)]);
      await until(() => transcript().runs[0]?.text === PARTIAL);
      // The reconnect's read is asked while the run goes on, and answered after it stopped.
      const before = readLater(gateway);
      gateway.dropAll();
      await until(() => client.state.connection.status === "connected");
      await until(() => gateway.calls("chat.history").length === 2);
      const after = readLater(gateway);
      gateway.emit("chat", { runId: "run-9", sessionKey: KEY, seq: 3, state: "aborted" });
      await until(() => transcript().runs[0]?.state === "stopped");
      before([person()]);
      await until(() => transcript().items.length === 1);
      expect(transcript().runs[0]!.endUnread).toBe(true);
      after([person(), row("a-2", 2, "run-9", [words(PARTIAL)], "aborted")]);
      await until(() => transcript().items.length === 2);
      stop();
      const seen = replyAt(updates, PARTIAL);
      expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
      // The read before the end put the person's row above the reply, which stays the live row.
      expect(seen.filter((each) => each.awaited).at(-1)).toEqual({
        copies: 1,
        id: "live:run-9",
        at: 1,
        awaited: true,
      });
      expect(seen.at(-1)).toEqual({ copies: 1, id: "a-2:1:t0", at: 1, awaited: false });
    } finally {
      client.stop();
    }
  });

  it("a steer's row read before the reply's, with a call or without: once at every update", async () => {
    const steer = {
      role: "user",
      content: "Only the first disk.",
      __openclaw: { id: "u-2", seq: 3 },
    };
    for (const withCall of [false, true]) {
      const callRow = row("a-2", 2, "run-9", [toolCall("c1")]);
      const before = withCall ? [person(), callRow, steer] : [person(), steer];
      const { client, gateway, transcript } = await opened();
      try {
        const { updates, stop } = record(client);
        send(gateway, "run-9", [...start, ...(withCall ? call("c1") : [])]);
        await readNow(gateway, transcript, before);
        send(gateway, "run-9", said("s:1", ANSWER), 6);
        await until(() => transcript().runs[0]?.text === ANSWER);
        const land = readLater(gateway);
        send(gateway, "run-9", end, 7);
        await until(() => transcript().runs[0]?.state === "completed");
        land([...before, row("a-4", 4, "run-9", [words(ANSWER)])]);
        await until(() => transcript().items.length === before.length + 1);
        stop();
        const seen = replyAt(updates, ANSWER);
        expect(seen.map((each) => each.copies)).toEqual(seen.map(() => 1));
        expect(seen.map((each) => each.at)).toEqual(seen.map(() => (withCall ? 3 : 2)));
        expect(seen.at(-1)!.id).toBe(`a-4:${before.length}:t0`);
      } finally {
        client.stop();
      }
    }
  });
});

describe("#1284: what is around an awaited reply keeps its place as the run ends", () => {
  it("your steer still in the outbox stays after the reply it joined", async () => {
    const { client, gateway, transcript } = await opened([person()]);
    try {
      send(gateway, "run-9", [...start, ...said("s:0", ANSWER)]);
      await until(() => transcript().runs[0]?.text === ANSWER);
      client.sendMessage(KEY, "Only the first disk.");
      await until(() => transcript().outbox[0]?.status === "sent");
      const steer = transcript().outbox[0]!;
      expect(steer).toMatchObject({ mode: "steer", runId: "run-9" });
      const ids = (rows: Shown) => rows.map((each) => each.id);
      expect(ids(shown(transcript(), client.state))).toEqual([
        "u-1:0",
        "live:run-9",
        steer.id,
        "running",
      ]);
      const { updates, stop } = record(client);
      const land = readLater(gateway);
      send(gateway, "run-9", end, 3);
      await until(() => transcript().runs[0]?.state === "completed");
      stop();
      land([]);
      const ended = updates.filter(awaiting);
      expect(ended.length).toBeGreaterThan(0);
      for (const update of ended)
        expect(ids(update.rows)).toEqual(["u-1:0", "live:run-9", steer.id]);
    } finally {
      client.stop();
    }
  });

  it("a message sent after the end, before the read lands, comes after the reply; the run's own message stays before it", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const id = await sentOwn(client, gateway, transcript);
      send(gateway, id, [...start, ...said("s:0", ANSWER)]);
      await until(() => transcript().runs[0]?.text === ANSWER);
      const land = readLater(gateway);
      send(gateway, id, end, 3);
      await until(() => transcript().runs[0]?.state === "completed");
      const { updates, stop } = record(client);
      const next = client.sendMessage(KEY, "And the third disk?");
      await until(() => transcript().outbox.find((m) => m.id === next)?.status === "sent");
      // The gateway has the new message's run in flight, as it does once it took it.
      land([person(`${id}:user`), row("a-2", 2, id, [words(ANSWER)])], {
        inFlightRun: { runId: next },
      });
      await until(() => transcript().items.length === 2);
      stop();
      // The new message's run says it runs, last.
      const ids = updates.map((update) =>
        update.rows.map((each) => each.id).filter((each) => each !== "running"),
      );
      expect(ids.filter((each) => each.includes(`live:${id}`)).length).toBeGreaterThan(0);
      for (const each of ids)
        expect(each).toEqual(
          each.includes(`live:${id}`) ? [id, `live:${id}`, next] : ["u-1:0", "a-2:1:t0", next],
        );
    } finally {
      client.stop();
    }
  });

  it("a question the run asked stays before the reply, as while the run went on", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const id = await sentOwn(client, gateway, transcript);
      send(gateway, id, [...start, ...said("s:0", ANSWER)]);
      gateway.emit("question.requested", questionRecord("ask-1", id));
      await until(() => transcript().questions.length === 1 && transcript().runs[0]!.text !== "");
      const rowKinds = (rows: Shown) => rows.map((each) => each.kind);
      expect(rowKinds(shown(transcript(), client.state))).toEqual([
        "outgoing",
        "question",
        "bot",
        "running",
      ]);
      const { updates, stop } = record(client);
      const land = readLater(gateway);
      send(gateway, id, end, 3);
      await until(() => transcript().runs[0]?.state === "completed");
      stop();
      land([]);
      const ended = updates.filter(awaiting);
      expect(ended.length).toBeGreaterThan(0);
      for (const update of ended)
        expect(rowKinds(update.rows)).toEqual(["outgoing", "question", "bot"]);
    } finally {
      client.stop();
    }
  });
});
