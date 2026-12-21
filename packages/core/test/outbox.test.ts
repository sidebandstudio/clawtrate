// A user's words are delivered once, in order, or stay visibly undelivered with
// retry and delete: across held messages, queues, closing a task, failed Stops
// and reconciliation with history.

import { describe, expect, it } from "vitest";
import {
  emptyActivity,
  reconcileOutbox,
  startLocalRun,
  type OutgoingMessage,
  type TaskActivity,
} from "../src/runs.ts";

describe("reconciling sent messages with history (F-075, F-107)", () => {
  const message = (id: string, extra: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
    id,
    text: "hi",
    mode: "new",
    status: "sent",
    runId: null,
    messageSeq: null,
    leftAt: null,
    createdAt: 3_000,
    error: null,
    attachments: [],
    ...extra,
  });

  it("never retires a message on a text match alone", () => {
    // Messages from before identifier-only matching carried a history watermark
    // (`afterSeq`) and were retired by text past it; the rows below are past it.
    const legacy = (each: OutgoingMessage) => ({ ...each, ...({ afterSeq: 1 } as object) });
    const activity: TaskActivity = startLocalRun(
      {
        ...emptyActivity,
        outbox: [
          legacy(message("m1", { status: "failed" })),
          legacy(message("m2")),
          legacy(message("m3", { text: "" })),
        ],
      },
      message("m1", { status: "failed" }),
      3_000,
    );
    const rows = [
      {
        role: "user",
        content: "something else hi there",
        timestamp: 2_000,
        __openclaw: { id: "u2", seq: 2, idempotencyKey: "other" },
      },
      { role: "user", content: "hi", timestamp: 3_100, __openclaw: { id: "u3", seq: 3 } },
    ];
    const next = reconcileOutbox(activity, rows);
    expect(next.outbox.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(next.runs[0]!.anchorItemId).toBeNull();
  });

  it("#686: a run anchored to its own sent message is keyed, so Try again may send it", () => {
    const activity: TaskActivity = startLocalRun(
      { ...emptyActivity, outbox: [message("m1", { status: "sent" })] },
      message("m1", { status: "sent" }),
      3_000,
    );
    const rows = [
      {
        role: "user",
        content: "hi",
        timestamp: 3_100,
        __openclaw: { id: "u1", seq: 1, idempotencyKey: "m1:user" },
      },
    ];
    const next = reconcileOutbox(activity, rows);
    expect(next.outbox).toEqual([]);
    expect(next.runs[0]).toMatchObject({ anchorItemId: "u1:0", anchorKeyed: true });
  });

  it("matches by the idempotency key, on the row or under its metadata, and by the returned seq", () => {
    const activity: TaskActivity = {
      ...emptyActivity,
      outbox: [
        message("m1"),
        message("m2"),
        message("m3", { messageSeq: 4 }),
        message("m4", { messageSeq: 5 }),
      ],
    };
    const rows = [
      { role: "user", content: "hi", __openclaw: { id: "u1", seq: 2, idempotencyKey: "m1" } },
      { role: "user", content: "hi", idempotencyKey: "m2", __openclaw: { id: "u2", seq: 3 } },
      { role: "user", content: "hi", __openclaw: { id: "u3", seq: 4 } },
      // A row whose own key contradicts the message never matches it, even at its seq.
      {
        role: "user",
        content: "hi",
        __openclaw: { id: "u4", seq: 5, idempotencyKey: "someone-else" },
      },
    ];
    expect(reconcileOutbox(activity, rows).outbox.map((m) => m.id)).toEqual(["m4"]);
  });

  it("matches the row the gateway keeps under the send's key with :user after it", () => {
    // chat.send and sessions.create: the run id is the idempotency key, and the user row is
    // recorded as `${runId}:user`, on the row and under its metadata (OpenClaw 2026.10.6).
    const activity: TaskActivity = {
      ...emptyActivity,
      outbox: [
        message("4600bfb2-0000-4000-8000-000000000001", { status: "unconfirmed" }),
        message("4600bfb2-0000-4000-8000-000000000002", { messageSeq: 7 }),
        message("4600bfb2-0000-4000-8000-000000000003"),
      ],
    };
    const rows = [
      {
        role: "user",
        content: "hi",
        idempotencyKey: "4600bfb2-0000-4000-8000-000000000001:user",
        __openclaw: {
          id: "u1",
          seq: 6,
          idempotencyKey: "4600bfb2-0000-4000-8000-000000000001:user",
        },
      },
      {
        role: "user",
        content: "hi",
        __openclaw: {
          id: "u2",
          seq: 7,
          idempotencyKey: "4600bfb2-0000-4000-8000-000000000002:user",
        },
      },
      // Another send's row, and a key that only starts like this one's, never match.
      {
        role: "user",
        content: "hi",
        __openclaw: {
          id: "u3",
          seq: 8,
          idempotencyKey: "4600bfb2-0000-4000-8000-000000000003:userx",
        },
      },
    ];
    expect(reconcileOutbox(activity, rows).outbox.map((m) => m.id)).toEqual([
      "4600bfb2-0000-4000-8000-000000000003",
    ]);
  });

  it("matches a created task's first message by its own key, never by a run id a send's answer named, nor a steer by the run it joined", () => {
    // The first message follows sessions.create by chat.send under the creation's own key (#747):
    // its row is keyed `${id}:user`. A run id another answer named is not its identity.
    const created = message("creation-1", { messageSeq: 1, runId: "00f9fc21-run" });
    const steer = message("steer-1", { mode: "steer", runId: "joined-run" });
    const activity: TaskActivity = { ...emptyActivity, outbox: [created, steer] };
    const rows = [
      {
        role: "user",
        content: "hi",
        __openclaw: { id: "u1", seq: 1, idempotencyKey: "00f9fc21-run:user" },
      },
      // The joined run's own row belongs to the message that started that run.
      {
        role: "user",
        content: "earlier",
        __openclaw: { id: "u2", seq: 2, idempotencyKey: "joined-run:user" },
      },
    ];
    expect(reconcileOutbox(activity, rows).outbox.map((m) => m.id)).toEqual([
      "creation-1",
      "steer-1",
    ]);
    const own = {
      role: "user",
      content: "hi",
      __openclaw: { id: "u3", seq: 3, idempotencyKey: "creation-1:user" },
    };
    expect(reconcileOutbox(activity, [...rows, own]).outbox.map((m) => m.id)).toEqual(["steer-1"]);
  });

  it("F-075 F-107: matches the user row the gateway keys as the send's key with :user appended", () => {
    const activity: TaskActivity = {
      ...emptyActivity,
      outbox: [message("m1"), message("m2", { messageSeq: 7 })],
    };
    const rows = [
      { role: "user", content: "hi", __openclaw: { id: "u1", seq: 6, idempotencyKey: "m1:user" } },
      { role: "user", content: "hi", idempotencyKey: "m2:user", __openclaw: { id: "u2", seq: 7 } },
      // Any other suffix is another key.
      { role: "user", content: "hi", __openclaw: { id: "u3", seq: 8, idempotencyKey: "m3:other" } },
    ];
    const next = reconcileOutbox(activity, rows);
    expect(next.outbox).toEqual([]);
    const third = reconcileOutbox({ ...emptyActivity, outbox: [message("m3")] }, rows);
    expect(third.outbox.map((m) => m.id)).toEqual(["m3"]);
  });
});
