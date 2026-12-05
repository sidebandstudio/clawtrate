// The iPhone chat while a run is live and a history read has brought in its reply's row (#952):
// the reply is drawn once, as the live row, where it was read. History's block of it is known by
// the run and the row's place (`replyRow`), never by its words, as on the desktop. Every name and
// text is invented.

import {
  applyAgentEvent,
  emptyActivity,
  enforceState,
  initialState,
  mapHistory,
  MAX_ITEM_TOOL_CHARS,
  MAX_TEXT_BLOCK_CHARS,
  RawTable,
  unfollowed,
  type Task,
  type TaskActivity,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import { until } from "../../../packages/core/test/fake-gateway.ts";
import { chatRows, type ChatRow } from "../src/transcript.ts";

const RUN = "run-1";
const LINK = { connected: true, closed: false };
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Old notes",
  preview: null,
  updatedAt: null,
  status: "running",
  unread: false,
};
const ANSWER = "That file does not exist, so the step failed. I will carry on without it.";
const BESIDE = "I thought it over first. This is the answer that follows the reasoning.";

type Frame = [string, Record<string, unknown>];

/** The task as the engine holds it after these `agent` frames of the run, with these rows, within the state's bounds. */
function transcriptOf(frames: Frame[], rows: unknown[], keyed = true): Transcript {
  const raw = new RawTable();
  let activity: TaskActivity = emptyActivity;
  frames.forEach(([stream, data], i) => {
    const payload = { runId: RUN, seq: i + 1, stream, ts: 1_000 + i, sessionKey: KEY, data };
    activity = applyAgentEvent(activity, payload, { sessionKey: KEY, now: 5_000, raw }).activity;
  });
  const items = mapHistory(rows);
  const transcript: Transcript = {
    ...activity,
    // The run keyed to the person's last row, as this client's own message is once history holds it.
    runs: activity.runs.map((run) =>
      keyed
        ? {
            ...run,
            anchorItemId: items.findLast((item) => item.role === "user")?.id ?? null,
            anchorKeyed: true as const,
          }
        : run,
    ),
    sessionKey: KEY,
    status: "ready",
    items,
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: 1,
  };
  return enforceState({ ...initialState, transcripts: { [KEY]: transcript } }).transcripts[KEY]!;
}

const rowsOf = (transcript: Transcript): ChatRow[] => chatRows(TASK, transcript, "Otto", 0, LINK);
/** How many bubbles say this. */
const said = (rows: ChatRow[], text: string) =>
  rows.filter((row) => row.kind === "bot" && row.text === text).length;
const bubbles = (rows: ChatRow[]) => rows.filter((row) => row.kind === "bot").map((row) => row.id);

const start: Frame[] = [["lifecycle", { phase: "start" }]];
const model: Frame[] = [["lifecycle", { phase: "model", provider: "scripted", model: "dev-1" }]];
const text = (itemId: string, value: string): Frame[] => [
  ["assistant", { text: value, delta: value, itemId }],
];
/** A read that fails, as each version sends its frames. */
const failedRead = (id: string): Frame[] => [
  ["item", { itemId: `tool:${id}`, toolCallId: id, name: "read", kind: "tool", phase: "start" }],
  ["tool", { toolCallId: id, name: "read", phase: "start", args: { path: "missing/old.md" } }],
  ["tool", { toolCallId: id, name: "read", phase: "result", isError: true, result: {} }],
  ["item", { itemId: `tool:${id}`, toolCallId: id, name: "read", kind: "tool", phase: "end" }],
];

const user = {
  role: "user",
  content: "Look for my old notes.",
  __openclaw: { id: "u-1", seq: 1 },
};
const row = (id: string, seq: number, content: unknown[]) => ({
  role: "assistant",
  content,
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  __openclaw: { id, seq, runId: RUN },
});
const words = (value: string) => ({ type: "text", text: value });
const call = (id: string) => ({
  type: "toolCall",
  id,
  name: "read",
  arguments: { path: "missing/old.md" },
});
const failed = (id: string, seq: number) => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "read",
  content: [{ type: "text", text: '{"status":"error","tool":"read","error":"File not found."}' }],
  isError: true,
  __openclaw: { id: `r-${seq}`, seq, runId: RUN },
});

describe("#952: the reply history already holds is drawn once while its run goes on", () => {
  it("text only: the live reply alone, and the chat as it was before its row came in", () => {
    const frames = [...start, ...text("s:0", ANSWER)];
    // An earlier turn, its reply at the same place in its row: read already, and kept.
    const earlier = [
      { role: "user", content: "Anything new?", __openclaw: { id: "u-0", seq: 1 } },
      {
        ...row("a-0", 2, [words("Nothing new today.")]),
        __openclaw: { id: "a-0", seq: 2, runId: "run-0" },
      },
    ];
    const before = rowsOf(transcriptOf(frames, [...earlier, user]));
    const after = rowsOf(transcriptOf(frames, [...earlier, user, row("a-4", 4, [words(ANSWER)])]));
    expect(said(after, ANSWER)).toBe(1);
    expect(bubbles(after)).toEqual(["a-0:1:t0", `live:${RUN}`]);
    // The same rows with the same ids: nothing above the reply moves, and its row is the one
    // the reader was reading, never replaced.
    expect(after).toEqual(before);
  });

  it("2026.11.10, text after a call: one row holds the reasoning, the text beside the call and the call; the answer is drawn once", () => {
    const frames = [
      ...start,
      ...model,
      ...text("s:1", BESIDE),
      ...failedRead("c1"),
      ...model,
      ...text("s:2", ANSWER),
    ];
    const first = row("a-2", 2, [
      { type: "thinking", thinking: "The user wants to see reasoning first." },
      words(BESIDE),
      { type: "thinking", thinking: "I will read my old notes. They may not exist." },
      call("c1"),
    ]);
    const before = rowsOf(transcriptOf(frames, [user, first, failed("c1", 3)]));
    const after = rowsOf(
      transcriptOf(frames, [user, first, failed("c1", 3), row("a-4", 4, [words(ANSWER)])]),
    );
    expect(said(after, ANSWER)).toBe(1);
    expect(said(after, BESIDE)).toBe(1);
    expect(after.map((each) => each.kind)).toEqual(["user", "bot", "action", "bot", "running"]);
    expect(after).toEqual(before);
  });

  it("2026.10.6: the text beside the call is a row of its own and a preamble item; the answer is drawn once", () => {
    const preamble = (phase: string): Frame => [
      "item",
      {
        itemId: "commentary-0-a1",
        kind: "preamble",
        title: "Preamble",
        phase,
        progressText: BESIDE,
      },
    ];
    const frames = [
      ...start,
      ...model,
      ...text("s:1", BESIDE),
      preamble("update"),
      preamble("end"),
      ...failedRead("c1"),
      ...model,
      ...text("s:2", ANSWER),
    ];
    const held = [
      user,
      row("a-1", 2, [words(BESIDE)]),
      row("a-2", 3, [call("c1")]),
      failed("c1", 4),
    ];
    const before = rowsOf(transcriptOf(frames, held));
    const after = rowsOf(transcriptOf(frames, [...held, row("a-5", 5, [words(ANSWER)])]));
    expect(said(after, ANSWER)).toBe(1);
    expect(said(after, BESIDE)).toBe(1);
    expect(after).toEqual(before);
  });

  it("two messages in one run: the first drawn from history, the second live, each once", () => {
    const first = "First the logs: both are clean.";
    const second = "Then the cache: it is empty.";
    const frames = [...start, ...text("s:1", first), ...model, ...text("s:2", second)];
    const rows = rowsOf(transcriptOf(frames, [user, row("a-2", 2, [words(first)])]));
    // The first message's row is the first after the person's row, but the live text is a later
    // item's: that row is not taken for the reply's.
    expect(said(rows, first)).toBe(1);
    expect(said(rows, second)).toBe(1);
    expect(bubbles(rows)).toEqual(["a-2:1:t0", `live:${RUN}`]);
  });

  it("the rest of the reply's row is drawn once and in order: a file it carried, and a run's earlier text, actions and the running line", () => {
    const file = {
      type: "attachment",
      attachment: { artifactId: "f-1", label: "notes.pdf", mimeType: "application/pdf" },
    };
    const frames = [...start, ...text("s:1", BESIDE), ...failedRead("c1"), ...text("s:2", ANSWER)];
    const rows = rowsOf(
      transcriptOf(frames, [
        user,
        row("a-2", 2, [words(BESIDE), call("c1")]),
        failed("c1", 3),
        row("a-4", 4, [words(ANSWER), file]),
      ]),
    );
    expect(rows.map((each) => each.kind)).toEqual([
      "user",
      "bot",
      "action",
      // Under the turn, as the desktop places a file whose message's bubble the live reply draws.
      "files",
      "bot",
      "running",
    ]);
    expect(said(rows, ANSWER)).toBe(1);
    expect(rows.at(-2)).toEqual({ kind: "bot", id: `live:${RUN}`, text: ANSWER, streaming: true });
  });
});

describe("#952: a reply cut by this app's bounds", () => {
  it("cut live: the live reply keeps its cut mark when the history arrives", () => {
    // Past the live text's bound and the history block's.
    const long = `${"Line by line, every log. ".repeat(800)}The end.`;
    const frames = [...start, ...text("s:0", long)];
    const before = rowsOf(transcriptOf(frames, [user]));
    const after = rowsOf(transcriptOf(frames, [user, row("a-2", 2, [words(long)])]));
    expect(after.map((each) => [each.kind, each.id])).toEqual([
      ["user", "u-1:0"],
      ["bot", `live:${RUN}`],
      ["running", "running"],
    ]);
    expect(after.find((each) => each.kind === "bot")).toMatchObject({ cut: "local" });
    expect(after).toEqual(before);
  });

  it("whole live, cut in history: the whole live reply, and no note for words that are on screen", () => {
    const long = `${"Line by line, every log. ".repeat(120)}The end.`;
    const frames = [...start, ...text("s:0", long)];
    const before = rowsOf(transcriptOf(frames, [user]));
    // The gateway clipped history's row (an older OpenClaw, or a lower `maxChars`): its block
    // holds only the start of the words, and is marked cut, while the live reply came whole.
    const clipped = transcriptOf(frames, [user, row("a-2", 2, [words(long.slice(0, 2_000))])]);
    const held: Transcript = {
      ...clipped,
      items: clipped.items.map((item, index) =>
        index === 1 ? { ...item, cut: ["blocks[0].text"] } : item,
      ),
    };
    expect(held.items[1]!.cut).toEqual(["blocks[0].text"]);
    const after = rowsOf(held);
    expect(after.find((each) => each.kind === "bot")).toEqual({
      kind: "bot",
      id: `live:${RUN}`,
      text: long,
      streaming: true,
    });
    expect(after).toEqual(before);
  });

  it("F-665: a cut tool call and a clipped tool result leave the whole reply unmarked", () => {
    const tool = {
      ...call("c1"),
      arguments: { path: "a".repeat(MAX_ITEM_TOOL_CHARS + 1) },
    };
    const result = failed("c1", 3);
    const transcript = transcriptOf(
      [],
      [
        user,
        row("a-2", 2, [tool]),
        { ...result, __openclaw: { ...result.__openclaw, truncated: true } },
        row("a-4", 4, [words(ANSWER)]),
      ],
    );
    expect(transcript.items[1]).toMatchObject({
      truncated: true,
      cut: expect.arrayContaining(["blocks[0].argumentsText"]),
      blocks: [
        { kind: "tool-call", result: { clipped: true } },
        { kind: "text", text: ANSWER },
      ],
    });
    const rows = rowsOf(transcript);
    expect(rows.filter((each) => each.kind === "bot")).toEqual([
      { kind: "bot", id: "a-2:1:t1", text: ANSWER, messageId: "a-4" },
    ]);
    expect(rows.filter((each) => each.kind === "note")).toEqual([]);
  });

  it("another block of the row cut: only that bubble keeps its cut mark", () => {
    const long = `${"Line by line, every log. ".repeat(Math.ceil(MAX_TEXT_BLOCK_CHARS / 25) + 1)}The end.`;
    const frames = [...start, ...text("s:1", long), ...failedRead("c1"), ...text("s:2", ANSWER)];
    const first = row("a-2", 2, [words(long), call("c1")]);
    const before = rowsOf(transcriptOf(frames, [user, first, failed("c1", 3)]));
    const after = rowsOf(
      transcriptOf(frames, [user, first, failed("c1", 3), row("a-4", 4, [words(ANSWER)])]),
    );
    expect(after.filter((each) => each.kind === "bot" && each.cut)).toMatchObject([
      { id: "a-2:1:t0", cut: "local" },
    ]);
    expect(said(after, ANSWER)).toBe(1);
    expect(after).toEqual(before);
  });
});

describe("#952: where the reply's row can't be placed, it is drawn as before: twice until the run ends", () => {
  it("a run this connection did not follow whole (a reconnect, a reload): history's bubble in its place, the live one at the end", () => {
    const frames = [...start, ...failedRead("c1"), ...text("s:1", ANSWER)];
    const transcript = transcriptOf(frames, [
      user,
      row("a-2", 2, [call("c1")]),
      failed("c1", 3),
      row("a-4", 4, [words(ANSWER)]),
    ]);
    const rows = rowsOf({ ...transcript, runs: transcript.runs.map(unfollowed) });
    expect(rows.map((each) => [each.kind, each.id])).toEqual([
      ["user", "u-1:0"],
      ["action", "c1"],
      ["bot", "a-2:1:t1"],
      ["bot", `live:${RUN}`],
      ["running", "running"],
    ]);
  });

  it("a later message's live text after an earlier one with no call between: both rows held, the last drawn twice", () => {
    const first = "First the logs: both are clean.";
    const second = "Then the cache: it is empty.";
    const frames = [...start, ...text("s:1", first), ...model, ...text("s:2", second)];
    const rows = rowsOf(
      transcriptOf(frames, [user, row("a-2", 2, [words(first)]), row("a-3", 3, [words(second)])]),
    );
    expect(said(rows, first)).toBe(1);
    expect(said(rows, second)).toBe(2);
  });
});

describe("#952: through the client, as the chat reads it", () => {
  const userRow = (key: string) => ({
    role: "user",
    content: "Look for my old notes.",
    idempotencyKey: key,
    __openclaw: { id: "u-1", seq: 1, idempotencyKey: key },
  });
  const answerRow = (runId: string) => ({
    role: "assistant",
    content: [words(ANSWER)],
    __openclaw: { id: "a-2", seq: 2, runId },
  });
  const frames = (runId: string) => [
    agentEvent(runId, 1, "lifecycle", { phase: "start", startedAt: 1_001 }),
    agentEvent(runId, 2, "assistant", { text: ANSWER, delta: ANSWER, itemId: "s:0" }),
  ];

  it("a run of this client's own message: once, before and after a read that holds its row", async () => {
    const gateway = grantingGateway();
    // The gateway's run of a message is named by the message's key.
    gateway.handlers["chat.send"] = (params) => ({
      runId: (params as { idempotencyKey: string }).idempotencyKey,
      status: "started",
    });
    const { client, transcript } = await openTask({ gateway });
    try {
      const id = client.sendMessage(KEY, "Look for my old notes.");
      await until(() => transcript().outbox[0]?.status === "sent");
      for (const payload of frames(id)) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      expect(bubbles(rowsOf(transcript()))).toEqual([`live:${id}`]);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow(`${id}:user`), answerRow(id)],
        inFlightRun: { runId: id },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2);
      const rows = rowsOf(transcript());
      expect(said(rows, ANSWER)).toBe(1);
      expect(bubbles(rows)).toEqual([`live:${id}`]);
    } finally {
      client.stop();
    }
  });

  it("a run another device started: once, keyed by the row the gateway keyed to it", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      for (const payload of frames("run-7")) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow("run-7:user"), answerRow("run-7")],
        inFlightRun: { runId: "run-7" },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2);
      const rows = rowsOf(transcript());
      expect(said(rows, ANSWER)).toBe(1);
      expect(bubbles(rows)).toEqual(["live:run-7"]);
    } finally {
      client.stop();
    }
  });

  it("a reload in the middle: the run isn't followed whole any more, so its reply is drawn twice until it ends", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      for (const payload of frames("run-7")) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow("run-7:user"), answerRow("run-7")],
        inFlightRun: { runId: "run-7" },
      });
      // What the chat's Try again does.
      client.closeSession(KEY);
      client.openSession(KEY);
      await until(() => transcript()?.status === "ready" && transcript().items.length === 2);
      // The run read back from history has no text yet: its reply is history's alone.
      expect(bubbles(rowsOf(transcript()))).toEqual(["a-2:1:t0"]);
      gateway.emit(
        "agent",
        agentEvent("run-7", 3, "assistant", { text: ANSWER, delta: "", itemId: "s:0" }),
      );
      await until(() => transcript().runs.some((run) => run.text === ANSWER));
      const rows = rowsOf(transcript());
      expect(transcript().runs[0]!.textAfter).toBeUndefined();
      expect(bubbles(rows)).toEqual(["a-2:1:t0", "live:run-7"]);
    } finally {
      client.stop();
    }
  });
});
