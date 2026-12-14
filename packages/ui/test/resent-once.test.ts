// A message sent again for one the gateway couldn't run is drawn once: its send again stands for
// it, live and from history, on any device. A message the person sent twice stays twice.
import {
  emptyActivity,
  mapHistory,
  newRun,
  notRunRetryKey,
  RawTable,
  runsFromHistory,
  type Bot,
  type OutgoingMessage,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { buildLive } from "../src/Conversation.tsx";
import { withoutSaidErrors } from "../src/live.ts";

const KEY = "agent:otto:disk-space";
const T0 = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto" } as Bot;
const task = { key: KEY, botId: "otto" } as Task;
const MISSING =
  "Your request couldn't be completed: This saved login isn't available. Choose another login under Models in the Control UI or run `openclaw configure`.";
const PASSING =
  "Embedded agent failed before reply: Cannot inspect Codex processes. Process identity is unavailable or invalid. Check /proc on Linux or native process inspection on macOS, then retry.";

/** The person's messages drawn, history's rows then the bubbles at the foot, and failed runs' cards. */
function drawn(transcript: Transcript): { messages: string[]; cards: string[] } {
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
  const keys = [...(live.foot as ReactElement[]), ...[...live.endingsBefore.values()].flat()].map(
    (node) => String((node as ReactElement).key),
  );
  return {
    messages: [
      ...transcript.items
        .filter((item) => item.role === "user" && !live.resent.has(item.id))
        .map((item) => item.id),
      ...keys.filter((key) => key.startsWith("out-")).map((key) => key.slice(4)),
    ],
    // Every run's ending is placed; a failed run's is its card.
    cards: keys
      .filter((key) => key.startsWith("end-"))
      .map((key) => key.slice(4))
      .filter((id) => transcript.runs.some((run) => run.id === id && run.state === "failed")),
  };
}

describe("a message sent again is drawn once", () => {
  const retry = notRunRetryKey(KEY, "run-1");
  const sent = (id: string, status: OutgoingMessage["status"]): OutgoingMessage => ({
    id,
    text: "Check the disk.",
    mode: "new",
    status,
    runId: id,
    messageSeq: null,
    leftAt: T0,
    createdAt: T0,
    error: null,
    attachments: [],
  });
  /** This device's message `run-1`, which the gateway couldn't run, and what else it holds. */
  const live = (said: string, outbox: OutgoingMessage[] = [], runs: Run[] = []): Transcript =>
    ({
      ...emptyActivity,
      sessionKey: KEY,
      status: "ready",
      runs: [
        {
          ...newRun("run-1", { state: "running", origin: "local", bound: true }, T0),
          state: "failed",
          outcomeKnown: true,
          endedAt: T0 + 300,
          messageId: "run-1",
          error: { message: said, kind: null },
        },
        ...runs,
      ],
      outbox: [sent("run-1", "sent"), ...outbox],
      items: [],
      error: null,
      hasMore: false,
    }) as unknown as Transcript;

  it("live: the send again stands for the message while on its way, by Try again or by itself", () => {
    for (const said of [MISSING, PASSING])
      for (const status of ["sending", "sent", "checking"] as const)
        expect(drawn(live(said, [sent(retry, status)]))).toEqual({ messages: [retry], cards: [] });
    // Accepted with nothing in history since: drawn as its own message, with its Retry and Delete.
    expect(drawn(live(MISSING, [sent(retry, "unconfirmed")]))).toEqual({
      messages: ["run-1", retry],
      cards: ["run-1"],
    });
  });

  it("live: a failed message with no send again keeps its bubble and card", () => {
    expect(drawn(live(MISSING))).toEqual({ messages: ["run-1"], cards: ["run-1"] });
  });

  it("live: a send again that didn't go out brings the message and its card back, once", () => {
    for (const status of ["failed", "unknown"] as const)
      expect(drawn(live(MISSING, [sent(retry, status)]))).toEqual({
        messages: ["run-1"],
        cards: ["run-1"],
      });
  });

  it("live: a send again speaks for the message only once its own message is here to draw", () => {
    const recorded = {
      ...newRun(retry, { state: "running", origin: "local", bound: true }, T0 + 1),
      state: "failed" as const,
      outcomeKnown: true,
      messageId: retry,
      error: { message: MISSING, kind: null },
    };
    // Another device learns of its run first: the message and its card stay until its row comes.
    const runOnly = live(MISSING, [], [recorded]);
    expect(drawn(runOnly)).toEqual({ messages: ["run-1"], cards: ["run-1", retry] });
    const row = {
      id: "u-again:0",
      role: "user",
      timestamp: T0 + 1,
      blocks: [{ kind: "text", text: "Check the disk." }],
      model: null,
      idempotencyKey: `${retry}:user`,
    } as Transcript["items"][number];
    expect(drawn({ ...runOnly, items: [row] })).toEqual({
      messages: [row.id],
      cards: [retry],
    });
  });

  const userRow = (key: string, seq: number) => ({
    role: "user",
    content: "Check the disk.",
    timestamp: T0 + seq,
    __openclaw: { id: `u-${seq}`, seq, idempotencyKey: `${key}:user` },
  });
  const failedRow = (runId: string, seq: number) => ({
    role: "custom",
    customType: "run-failed-before-reply",
    display: true,
    timestamp: T0 + seq,
    content: MISSING,
    __openclaw: { id: `c-${seq}`, seq, runId },
  });
  const replyRow = (runId: string, seq: number) => ({
    role: "assistant",
    content: [{ type: "text", text: "62 GB free." }],
    stopReason: "stop",
    timestamp: T0 + seq,
    __openclaw: { id: `a-${seq}`, seq, runId },
  });
  /** After a reload, or on another device: the task as history alone rebuilds it. */
  function fromHistory(rows: unknown[]): Transcript {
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
  const userItems = (transcript: Transcript) =>
    transcript.items.filter((item) => item.role === "user").map((item) => item.id);

  it("from history: the send again is the one message drawn, and the one search finds", () => {
    const transcript = fromHistory([
      userRow("run-1", 1),
      failedRow("run-1", 2),
      userRow(retry, 3),
      replyRow(retry, 4),
    ]);
    const [original, again] = userItems(transcript);
    expect(drawn(transcript)).toEqual({ messages: [again], cards: [] });
    expect(userItems(withoutSaidErrors(transcript))).toEqual([again]);
    expect(original).toBeDefined();
  });

  it("from history: until the send again is in history, the message's row stands for it, and search finds that row", () => {
    const original = fromHistory([userRow("run-1", 1), failedRow("run-1", 2)]);
    const going = { ...original, outbox: [sent(retry, "sending")] };
    expect(drawn(going)).toEqual({ messages: userItems(original), cards: [] });
    expect(userItems(withoutSaidErrors(going))).toEqual(userItems(original));
  });

  it("from history: a failed message with no send again keeps its row and card", () => {
    const transcript = fromHistory([userRow("run-1", 1), failedRow("run-1", 2)]);
    expect(drawn(transcript)).toEqual({ messages: userItems(transcript), cards: ["run-1"] });
  });

  it("the same words the person sent twice are drawn twice", () => {
    const transcript = fromHistory([
      userRow("run-1", 1),
      failedRow("run-1", 2),
      userRow("run-2", 3),
      replyRow("run-2", 4),
    ]);
    expect(drawn(transcript)).toEqual({ messages: userItems(transcript), cards: ["run-1"] });
    expect(userItems(withoutSaidErrors(transcript))).toHaveLength(2);
    expect(drawn(live(MISSING, [sent("run-2", "sending")])).messages).toEqual(["run-1", "run-2"]);
  });
});
