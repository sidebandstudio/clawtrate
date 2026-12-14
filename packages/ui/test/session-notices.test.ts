// #1061: on a read-only connection, the gateway's notice that a task changed, run in a bot's main
// task, doesn't make that task unread; on one that writes, unread stays the gateway's. Rows as a
// development gateway of OpenClaw 2026.10.6 returned them, with made-up ids.

import {
  emptyActivity,
  mapHistory,
  plainPreview,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { summarize, unreadSeenOf } from "../src/selection.ts";

const KEY = "agent:marlow:main";
const T = 1_796_499_960_000;
const NOTICE =
  'Session "agent:marlow:newsletter-intro" changed (other actor). Reconcile before acting: session_status sessionKey "agent:marlow:newsletter-intro" changesSince 7.';
const reply = {
  role: "assistant",
  content: [{ type: "text", text: "The plan looks sound." }],
  api: "openai-completions",
  provider: "scripted",
  model: "dev-1",
  timestamp: T + 4_000,
  __openclaw: { id: "a1", runId: "r1" },
};
const notice = (content = NOTICE) => ({
  role: "user",
  content,
  timestamp: T + 24_000,
  provenance: { kind: "internal_system", sourceTool: "session" },
  idempotencyKey: "r2:user",
  __openclaw: {
    senderIsOwner: false,
    transport: { channel: "webchat", messageId: "occurrence-1" },
    id: "u2",
    idempotencyKey: "r2:user",
  },
});
const listed: Task = {
  key: KEY,
  botId: "marlow",
  sessionId: "s1",
  title: "Main",
  preview: plainPreview(NOTICE),
  updatedAt: T + 24_100,
  status: "done",
  unread: true,
};
const stateWith = (rows: unknown[]) =>
  ({
    bots: [],
    tasksByBot: { marlow: [listed] },
    transcripts: {
      [KEY]: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: KEY,
        status: "ready",
        items: mapHistory(rows),
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 3_200,
        // Read after the list held the task's row (`historyHoldsRow`).
        listedAs: { updatedAt: listed.updatedAt, preview: listed.preview },
      } satisfies Transcript,
    },
    connection: { gatewayId: "gw-a" },
    openclawUpdating: null,
  }) as unknown as Parameters<typeof unreadSeenOf>[2];

describe("#1061: the notice that a task changed in the rail", () => {
  it("on a read-only connection the viewer's own memory goes past the notice; on one that writes, unread is the gateway's", () => {
    const seen = { [KEY]: T + 4_000 };
    const readOnly = unreadSeenOf(seen, false, stateWith([reply, notice()]));
    expect(readOnly).toEqual({ [KEY]: T + 24_100 });
    expect(summarize([listed], readOnly, null, readOnly).unread).toBe(false);
    // A viewer that read before the reply still has it to read.
    const early = { [KEY]: T + 1_000 };
    expect(unreadSeenOf(early, false, stateWith([reply, notice()]))).toBe(early);
    // A person's message in the same words is news.
    const person = { ...notice(), provenance: undefined, __openclaw: { id: "u3" } };
    expect(unreadSeenOf(seen, false, stateWith([reply, person]))).toBe(seen);
    // A connection that writes reads none of it.
    expect(unreadSeenOf(seen, true, stateWith([reply, notice()]))).toEqual({});
  });
});
