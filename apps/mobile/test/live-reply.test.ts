// The iPhone chat while a run is live and the task's record already holds its reply's row
// (#952): the reply is drawn once, as the live row, where it was read. The record's block of it is
// known by the run and the row's place (`replyRow`), never by its words, as on the desktop. The
// runs and rows are plain fixtures of core's run model; on the engine, the same is in
// engine-reply-stays.test.ts. Every name and text is invented.

import {
  enforceState,
  initialState,
  MAX_ITEM_TOOL_CHARS,
  MAX_TEXT_BLOCK_CHARS,
  unfollowed,
  type Run,
  type Transcript,
  type TranscriptBlock,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { chatRows, type ChatRow } from "../src/transcript.ts";
import {
  run,
  said as message,
  stepText,
  task,
  toolStep,
  transcript,
} from "./fixtures/run-model.ts";

const KEY = "agent:otto:disk-space";
const RUN = "run-1";
const LINK = { connected: true, closed: false };
const TASK = task({ key: KEY, botId: "otto", title: "Old notes", status: "running" });
const ANSWER = "That file does not exist, so the step failed. I will carry on without it.";
const BESIDE = "I thought it over first. This is the answer that follows the reasoning.";

/** The task with this live run and these rows, within the state's bounds. */
function transcriptOf(live: Run | null, items: TranscriptItem[]): Transcript {
  const held = transcript(KEY, items, { runs: live ? [live] : [], loadedAt: 1 });
  return enforceState({ ...initialState, transcripts: { [KEY]: held } }).transcripts[KEY]!;
}

const rowsOf = (transcript: Transcript): ChatRow[] => chatRows(TASK, transcript, "Otto", 0, LINK);
/** How many bubbles say this. */
const said = (rows: ChatRow[], text: string) =>
  rows.filter((row) => row.kind === "bot" && row.text === text).length;
const bubbles = (rows: ChatRow[]) => rows.filter((row) => row.kind === "bot").map((row) => row.id);

/** The person's message the run is keyed to. */
const user = message("user", "u-1:0", "Look for my old notes.", { messageId: "u-1" });
/** Text of the row `messageId`. */
const words = (text: string, messageId: string): TranscriptBlock => ({
  kind: "text",
  text,
  messageId,
});
const ARGS = { path: "missing/old.md" };
/** The run's call to read a file that isn't there, with its failed result. */
const READ: TranscriptBlock = {
  kind: "tool-call",
  callId: "c1",
  name: "read",
  argumentsText: JSON.stringify(ARGS, null, 2),
  result: {
    isError: true,
    text: '{"status":"error","tool":"read","error":"File not found."}',
  },
};
/** The run's rows, one item of the bot's turn, named by its last row with text. */
const turn = (id: string, blocks: TranscriptBlock[], fields: Partial<TranscriptItem> = {}) => {
  const last = blocks.findLast((block) => block.kind === "text");
  return message("assistant", id, blocks, {
    model: "dev-1",
    runId: RUN,
    ...(last?.messageId === undefined ? {} : { messageId: last.messageId }),
    ...fields,
  });
};

/**
 * The run as this connection follows it: its text, the item it streams in, and its read. Its text
 * began after the call `after`, or after its start, unless it is its `second` item.
 */
const live = (
  text: string,
  textItemId: string,
  fields: Partial<Run> & { after?: string | null; second?: true } = {},
): Run => {
  const { after = null, second, ...rest } = fields;
  return run(RUN, {
    text,
    textSource: "agent",
    textItemId,
    ...(second ? {} : { textAfter: { call: after } }),
    followed: { call: after, items: second ? 2 : 1 },
    anchorItemId: user.id,
    anchorKeyed: true,
    ...(after === null
      ? {}
      : {
          steps: [
            toolStep("c1", "read", {
              status: "failed",
              result: stepText(""),
              error: "The tool reported an error.",
              args: ARGS,
            }),
          ],
        }),
    ...rest,
  });
};

describe("#952: the reply history already holds is drawn once while its run goes on", () => {
  it("text only: the live reply alone, and the chat as it was before its row came in", () => {
    // An earlier turn, its reply at the same place in its row: read already, and kept.
    const earlier = [
      message("user", "u-0:0", "Anything new?", { messageId: "u-0" }),
      turn("a-0:1", [words("Nothing new today.", "a-0")], { runId: "run-0" }),
    ];
    const asked = { ...user, id: "u-1:2" };
    const running = live(ANSWER, "s:0", { anchorItemId: asked.id });
    const before = rowsOf(transcriptOf(running, [...earlier, asked]));
    const after = rowsOf(
      transcriptOf(running, [...earlier, asked, turn("a-4:3", [words(ANSWER, "a-4")])]),
    );
    expect(said(after, ANSWER)).toBe(1);
    expect(bubbles(after)).toEqual(["a-0:1:t0", `live:${RUN}`]);
    // The same rows with the same ids: nothing above the reply moves, and its row is the one
    // the reader was reading, never replaced.
    expect(after).toEqual(before);
  });

  it("2026.11.10, text after a call: one row holds the reasoning, the text beside the call and the call; the answer is drawn once", () => {
    const running = live(ANSWER, "s:2", { after: "c1", model: "dev-1" });
    const first: TranscriptBlock[] = [
      { kind: "reasoning", text: "The user wants to see reasoning first." },
      words(BESIDE, "a-2"),
      { kind: "reasoning", text: "I will read my old notes. They may not exist." },
      READ,
    ];
    const before = rowsOf(transcriptOf(running, [user, turn("a-2:1", first)]));
    const after = rowsOf(
      transcriptOf(running, [user, turn("a-2:1", [...first, words(ANSWER, "a-4")])]),
    );
    expect(said(after, ANSWER)).toBe(1);
    expect(said(after, BESIDE)).toBe(1);
    expect(after.map((each) => each.kind)).toEqual(["user", "bot", "action", "bot", "running"]);
    expect(after).toEqual(before);
  });

  it("2026.10.6: the text beside the call is a row of its own and a preamble item; the answer is drawn once", () => {
    const running = live(ANSWER, "s:2", { after: "c1", model: "dev-1" });
    // The text beside the call is a row of its own, before the call's; the run's rows are one turn.
    const held = [words(BESIDE, "a-1"), READ];
    const before = rowsOf(transcriptOf(running, [user, turn("a-1:1", held)]));
    const after = rowsOf(
      transcriptOf(running, [user, turn("a-1:1", [...held, words(ANSWER, "a-5")])]),
    );
    expect(said(after, ANSWER)).toBe(1);
    expect(said(after, BESIDE)).toBe(1);
    expect(after).toEqual(before);
  });

  it("two messages in one run: the first drawn from history, the second live, each once", () => {
    const first = "First the logs: both are clean.";
    const second = "Then the cache: it is empty.";
    // The live text is the run's second item: no call it began after, two items followed.
    const running = live(second, "s:2", { model: "dev-1", second: true });
    const rows = rowsOf(transcriptOf(running, [user, turn("a-2:1", [words(first, "a-2")])]));
    // The first message's row is the first after the person's row, but the live text is a later
    // item's: that row is not taken for the reply's.
    expect(said(rows, first)).toBe(1);
    expect(said(rows, second)).toBe(1);
    expect(bubbles(rows)).toEqual(["a-2:1:t0", `live:${RUN}`]);
  });

  it("the rest of the reply's row is drawn once and in order: a file it carried, and a run's earlier text, actions and the running line", () => {
    const file = {
      artifactId: "f-1",
      name: "notes.pdf",
      mimeType: "application/pdf",
      sizeBytes: null,
      messageId: "a-4",
    };
    const rows = rowsOf(
      transcriptOf(live(ANSWER, "s:2", { after: "c1" }), [
        user,
        turn("a-2:1", [words(BESIDE, "a-2"), READ, words(ANSWER, "a-4")], { files: [file] }),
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
    const running = live(long, "s:0");
    const before = rowsOf(transcriptOf(running, [user]));
    const after = rowsOf(transcriptOf(running, [user, turn("a-2:1", [words(long, "a-2")])]));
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
    const running = live(long, "s:0");
    const before = rowsOf(transcriptOf(running, [user]));
    // The record's row holds only the start of the words, and is marked cut, while the live reply
    // came whole.
    const clipped = transcriptOf(running, [
      user,
      turn("a-2:1", [words(long.slice(0, 2_000), "a-2")]),
    ]);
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
    // A call past this app's bound, and a result its row says was cut.
    const tool: TranscriptBlock = {
      ...READ,
      argumentsText: JSON.stringify({ path: "a".repeat(MAX_ITEM_TOOL_CHARS + 1) }, null, 2),
      result: { isError: true, text: "File not found.", clipped: true },
    };
    const transcript = transcriptOf(null, [
      user,
      turn("a-2:1", [tool, words(ANSWER, "a-4")], { truncated: true }),
    ]);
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
    const running = live(ANSWER, "s:2", { after: "c1" });
    const first = [words(long, "a-2"), READ];
    const before = rowsOf(transcriptOf(running, [user, turn("a-2:1", first)]));
    const after = rowsOf(
      transcriptOf(running, [user, turn("a-2:1", [...first, words(ANSWER, "a-4")])]),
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
    const transcript = transcriptOf(live(ANSWER, "s:1", { after: "c1" }), [
      user,
      turn("a-2:1", [READ, words(ANSWER, "a-4")]),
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
    const running = live(second, "s:2", { model: "dev-1", second: true });
    const rows = rowsOf(
      transcriptOf(running, [user, turn("a-2:1", [words(first, "a-2"), words(second, "a-3")])]),
    );
    expect(said(rows, first)).toBe(1);
    expect(said(rows, second)).toBe(2);
  });
});
