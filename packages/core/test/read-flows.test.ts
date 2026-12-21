// Parity rows that the core decides for a read-only connection: what a task
// row carries, how live changes land, and what a transcript shows.
import { describe, expect, it } from "vitest";
import { mapHistory, mapSessionRow } from "../src/mapping.ts";

/** A session row trimmed from what OpenClaw 2026.10.6's `sessions.list` returns. */
const row = {
  key: "agent:otto:disk-space",
  agentId: "otto",
  label: "Disk almost full on the media box",
  lastMessagePreview: "Done. The disk is now at **61%**.",
  updatedAt: 1_794_893_561_735,
  lastActivityAt: 1_794_893_561_700,
  status: "done",
  unread: true,
  totalTokens: 18_432,
  totalTokensFresh: true,
  contextTokens: 128_000,
};

describe("task rows", () => {
  it("F-059: carry context use as tokens used out of the context window, or nothing when either is missing", () => {
    expect(mapSessionRow(row)?.context).toEqual({ used: 18_432, window: 128_000, fresh: true });
    expect(mapSessionRow({ ...row, totalTokensFresh: false })?.context?.fresh).toBe(false);
    expect(mapSessionRow({ ...row, totalTokens: undefined })?.context).toBeUndefined();
    expect(mapSessionRow({ ...row, contextTokens: undefined })?.context).toBeUndefined();
    expect(mapSessionRow({ ...row, contextTokens: 0 })?.context).toBeUndefined();
  });

  it("F-017 F-425: carry the latest activity time from the row's updatedAt, then lastActivityAt", () => {
    expect(mapSessionRow(row)?.updatedAt).toBe(row.updatedAt);
    expect(mapSessionRow({ ...row, updatedAt: null })?.updatedAt).toBe(row.lastActivityAt);
    expect(mapSessionRow({ ...row, startedAt: row.updatedAt - 100 })?.runStartedAt).toBe(
      row.updatedAt - 100,
    );
  });
});

describe("transcripts", () => {
  it("F-088: a bot that narrates between tool calls gets one bubble for each thing it says", () => {
    // One run, as chat.history returns it: text and a tool call in one
    // message, the tool's result, then the next round.
    const items = mapHistory([
      { role: "user", content: "Plan my week.", timestamp: 1, __openclaw: { id: "u" } },
      {
        role: "assistant",
        content: [
          { type: "text", text: "On it. Checking your calendar first." },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "calendar.md" } },
        ],
        timestamp: 2,
        __openclaw: { id: "a1", runId: "r" },
      },
      { role: "toolResult", toolCallId: "c1", content: "Mon: dentist", __openclaw: { runId: "r" } },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Reading Thursday now, the table is next." },
          { type: "toolCall", id: "c2", name: "read", arguments: { path: "thursday.md" } },
        ],
        timestamp: 3,
        __openclaw: { id: "a2", runId: "r" },
      },
      { role: "toolResult", toolCallId: "c2", content: "free", __openclaw: { runId: "r" } },
      {
        role: "assistant",
        content: [{ type: "text", text: "Here is the week." }],
        timestamp: 4,
        __openclaw: { id: "a3", runId: "r" },
      },
    ]);
    expect(items).toHaveLength(2);
    expect(items[1]!.blocks.map((block) => block.kind)).toEqual([
      "text",
      "tool-call",
      "text",
      "tool-call",
      "text",
    ]);
    expect(items[1]!.blocks.filter((b) => b.kind === "text").map((b) => b.text)).toEqual([
      "On it. Checking your calendar first.",
      "Reading Thursday now, the table is next.",
      "Here is the week.",
    ]);
  });

  it("F-063: each message keeps its own time, from the message or else its record", () => {
    const items = mapHistory([
      { role: "user", content: "a", timestamp: 1_000, __openclaw: { id: "1" } },
      { role: "assistant", content: "b", __openclaw: { id: "2", recordTimestampMs: 2_000 } },
    ]);
    expect(items.map((item) => item.timestamp)).toEqual([1_000, 2_000]);
  });
});
