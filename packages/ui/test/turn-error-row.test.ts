// A turn that started and failed, after a reload, is said once: by its card, not also as a reply
// whose text is the error (#723).
import {
  emptyActivity,
  mapHistory,
  RawTable,
  runsFromHistory,
  type Bot,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { buildLive } from "../src/Conversation.tsx";
import { withoutSaidErrors } from "../src/live.ts";
import { messageOf } from "../src/Messages.tsx";
import { indexLinks } from "../src/search/match.ts";

const KEY = "agent:otto:disk-space";
const T0 = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto" } as Bot;
const task = { key: KEY, botId: "otto" } as Task;

function reloaded(rows: unknown[]): Transcript {
  const ctx = { raw: new RawTable(), sessionKey: KEY, now: T0 + 10_000 };
  return {
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    items: mapHistory(rows),
    runs: runsFromHistory(rows, null, ctx),
    error: null,
    hasMore: false,
  } as Transcript;
}

/** The history items drawn as a reply: the bot's items that don't only repeat a run's error. */
function replies(transcript: Transcript): string[] {
  const live = buildLive(bot, task, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });
  return transcript.items
    .filter((item) => item.role === "assistant" && !live.echoes.has(item.id))
    .map((item) => item.id);
}

const user = (id: string, seq: number, key?: string) => ({
  role: "user",
  content: `message ${id}`,
  timestamp: T0 + seq,
  __openclaw: { id, seq, ...(key ? { idempotencyKey: key } : {}) },
});
const errorRow = (id: string, runId: string, seq: number, text = "provider down") => ({
  role: "assistant",
  content: text,
  stopReason: "error",
  errorMessage: text,
  timestamp: T0 + seq,
  __openclaw: { id, seq, runId },
});

describe("#723: a failed turn's stored error, once", () => {
  it("F-102: no message known to have started the run: its card at the end, and its error row no reply", () => {
    const transcript = reloaded([
      user("u-1", 1),
      errorRow("a-2", "run-a", 2),
      user("u-3", 3, "run-b:user"),
      {
        role: "assistant",
        content: "Done.",
        stopReason: "stop",
        timestamp: T0 + 4,
        __openclaw: { id: "a-4", seq: 4, runId: "run-b" },
      },
    ]);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    expect(replies(transcript)).toEqual(["a-4:3"]);
  });

  it("F-102: a run whose card sits under its message: its error row is no reply either", () => {
    const transcript = reloaded([user("u-1", 1, "run-a:user"), errorRow("a-2", "run-a", 2)]);
    expect(transcript.runs[0]!.anchorItemId).toBe("u-1:0");
    expect(replies(transcript)).toEqual([]);
  });

  it("F-102: a partial reply on an error row with no message of the gateway's own stays a reply", () => {
    const transcript = reloaded([
      user("u-1", 1),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking the disk." },
          { type: "text", text: "The largest folder is" },
        ],
        stopReason: "error",
        timestamp: T0 + 2,
        __openclaw: { id: "a-2", seq: 2, runId: "run-a" },
      },
    ]);
    expect(transcript.runs[0]).toMatchObject({ state: "failed", anchorItemId: null });
    expect(replies(transcript)).toEqual(["a-2:1"]);
  });

  it("F-102: a stored terminal error keeps the previous text and call out of the card", () => {
    const transcript = reloaded([
      user("u-1", 1, "run-a:user"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking the disk." },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "notes.md" } },
        ],
        stopReason: "toolUse",
        __openclaw: { id: "a-2", seq: 2, runId: "run-a" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "LLM request rejected: Format invalid\\." }],
        stopReason: "error",
        idempotencyKey: "run-a:terminal-error",
        __openclaw: { id: "a-3", seq: 3, runId: "run-a" },
      },
    ]);
    expect(transcript.runs[0]?.error?.message).toBe("LLM request rejected: Format invalid.");
    expect(replies(transcript)).toEqual(["a-2:1"]);
    expect(withoutSaidErrors(transcript).items.at(-1)?.blocks).toMatchObject([
      { kind: "text", text: "Checking the disk." },
      { kind: "tool-call", callId: "c1" },
    ]);
  });

  it("F-102: the gateway's time limit card has words of its own, so the error row stays", () => {
    const transcript = reloaded([user("u-1", 1), errorRow("a-2", "run-a", 2)]);
    expect(replies(transcript)).toEqual([]);
    const timedOut = {
      ...transcript,
      runs: transcript.runs.map((run) => ({
        ...run,
        ending: { stopReason: "error", timeoutPhase: "model", providerStarted: true, status: null },
      })),
    };
    expect(replies(timedOut)).toEqual(["a-2:1"]);
  });

  it("F-033 F-102: a row followed by another run's reply is left out of the conversation and of search alike", () => {
    const transcript = reloaded([
      user("u-1", 1, "run-a:user"),
      errorRow("a-2", "run-a", 2, "provider down, see https://status.example.com"),
      {
        role: "assistant",
        content: "Done.",
        stopReason: "stop",
        timestamp: T0 + 3,
        __openclaw: { id: "a-3", seq: 3, runId: "run-b" },
      },
    ]);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBe("u-1:0");
    expect(replies(transcript)).toEqual(["a-3:2"]);
    expect(messageOf(withoutSaidErrors(transcript), "a-2")).toBeNull();
    expect(messageOf(withoutSaidErrors(transcript), "a-3")).not.toBeNull();
  });

  it("F-033 F-102: search finds no link or message in a row the card stands in for", () => {
    const transcript = reloaded([
      user("u-1", 1),
      errorRow("a-2", "run-a", 2, "provider down, see https://status.example.com"),
    ]);
    expect(replies(transcript)).toEqual([]);
    expect(messageOf(transcript, "a-2")).not.toBeNull();
    expect(messageOf(withoutSaidErrors(transcript), "a-2")).toBeNull();
    expect(indexLinks({ [KEY]: transcript })).toEqual([]);
  });
});
