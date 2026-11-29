// What a Retry does with OpenClaw 2026.11.12's answers to a send under an id it already holds
// (#1299): "stopped before it ran" (`details.reason: "chat-input-cancelled"`) and "still queued,
// send the same again" (`UNAVAILABLE`, retryable). 2026.10.6, 2026.11.10 and 2026.11.11 give
// neither, and a plain refusal of a resend is Failed, as before.

import { describe, expect, it } from "vitest";
import { STOPPED_BEFORE_IT_RAN, UNCONFIRMED_ERROR, type OutgoingMessage } from "../src/runs.ts";
import { READ_AGAIN_TRIES } from "../src/read-again.ts";
import { KEY, openTask } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

type Send = { message: string; idempotencyKey: string; attachments?: unknown[] };
type Answer = (send: Send) => unknown;

/** 2026.11.12's answer to a resend of an input stopped before it ran (`respondChatSendRetry`). */
const CANCELLED = {
  code: "INVALID_REQUEST",
  message: "Chat input was stopped before it ran. Use a new message ID to send again.",
  details: { reason: "chat-input-cancelled", endCause: "user-stop" },
};
/** 2026.11.12's answer to a resend of an input still queued whose delivery it can't confirm. */
const STILL_QUEUED = {
  code: "UNAVAILABLE",
  message:
    "Chat input is still queued, but its delivery cannot be confirmed. Retry the same request.",
  retryable: true,
};
const PLAIN = { code: "INVALID_REQUEST", message: "send blocked by session policy" };

const FILE = { type: "file", fileName: "a.txt", mimeType: "text/plain", content: "Zmlyc3Q=" };

const accepted: Answer = () => ({ status: "accepted" });
const started: Answer = (send) => ({ runId: send.idempotencyKey, status: "started" });
const refuse =
  (shape: object): Answer =>
  () => {
    throw new GatewayError(shape as ConstructorParameters<typeof GatewayError>[0]);
  };

/**
 * A task whose `chat.send` gives these answers in turn, then `started`; its first message is sent
 * and accepted with no run named, so history not holding it leaves it Unconfirmed.
 */
async function unconfirmed(answers: Answer[], files: (typeof FILE)[] = []) {
  const task = await openTask();
  const queue = [accepted, ...answers];
  task.gateway.handlers["chat.send"] = (params) => (queue.shift() ?? started)(params as Send);
  let rows: unknown[] = [];
  let reads = 0;
  task.gateway.handlers["chat.history"] = () => {
    reads += 1;
    return { messages: rows, hasMore: false };
  };
  const id = task.client.sendMessage(KEY, "Read this.", { attachments: files });
  await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
  // Every status the message passes through from here on.
  const seen: OutgoingMessage["status"][] = [];
  const unsubscribe = task.client.store.subscribe(() => {
    const status = task.transcript().outbox[0]?.status;
    if (status && seen.at(-1) !== status) seen.push(status);
  });
  return {
    ...task,
    id,
    seen,
    sends: () => task.gateway.calls("chat.send") as Send[],
    reads: () => reads,
    holds: (key: string) => {
      rows = [
        {
          role: "user",
          content: [{ type: "text", text: "Read this." }],
          idempotencyKey: `${key}:user`,
        },
      ];
    },
    done: () => {
      unsubscribe();
      task.client.stop();
    },
  };
}

describe("Retry on a message the gateway says was stopped before it ran (#1299)", () => {
  it("goes on under one new id, with its text, files and gateway, and ends sent", async () => {
    const task = await unconfirmed([refuse(CANCELLED)], [FILE]);
    const stamp = task.transcript().outbox[0]!.gatewayId;
    expect(stamp).toBe("gateway-test");
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "sent");
    const sends = task.sends();
    expect(sends).toHaveLength(3);
    expect(sends.slice(0, 2).map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    const again = sends[2]!;
    expect(again.idempotencyKey).not.toBe(task.id);
    expect(again.message).toBe("Read this.");
    expect(again.attachments).toEqual([FILE]);
    expect(task.transcript().outbox).toHaveLength(1);
    expect(task.transcript().outbox[0]).toMatchObject({
      id: again.idempotencyKey,
      status: "sent",
      error: null,
      gatewayId: stamp,
    });
    // Never shown as failed, and nothing goes again.
    expect(task.seen).not.toContain("failed");
    await sleep(50);
    expect(task.sends()).toHaveLength(3);
    // History holding the new id settles it.
    task.holds(again.idempotencyKey);
    task.gateway.emit("chat", { runId: again.idempotencyKey, sessionKey: KEY, state: "final" });
    await until(() => task.transcript().outbox.length === 0);
    task.done();
  });

  it("a second refusal under the new id is Failed in the ordinary way, and nothing more is sent", async () => {
    const task = await unconfirmed([refuse(CANCELLED), refuse(PLAIN)]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    expect(task.sends()).toHaveLength(3);
    expect(task.transcript().outbox[0]!.error).toBe("send blocked by session policy");
    await sleep(50);
    expect(task.sends()).toHaveLength(3);
    task.done();
  });

  it("a second 'stopped before it ran' in the same press takes no third id: Failed, in Clawtrate's words", async () => {
    const task = await unconfirmed([refuse(CANCELLED), refuse(CANCELLED), refuse(CANCELLED)]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    await sleep(50);
    const sends = task.sends();
    expect(sends).toHaveLength(3);
    expect(new Set(sends.map((send) => send.idempotencyKey)).size).toBe(2);
    expect(task.transcript().outbox[0]!.error).toBe(STOPPED_BEFORE_IT_RAN);
    expect(STOPPED_BEFORE_IT_RAN).toBe("Stopped before it was sent on. Resend sends it again.");
    // Its Resend is a new press: refused the same way, it goes on under a new id once more.
    task.client.retryMessage(KEY, sends[2]!.idempotencyKey);
    await until(() => task.transcript().outbox[0]?.status === "sent");
    const later = task.sends().slice(3);
    expect(later.map((send) => send.idempotencyKey)[0]).toBe(sends[2]!.idempotencyKey);
    expect(later).toHaveLength(2);
    expect([task.id, sends[2]!.idempotencyKey]).not.toContain(later[1]!.idempotencyKey);
    task.done();
  });

  it("stopped by the person while the answer was on its way, it goes nowhere: Failed, in Clawtrate's words", async () => {
    const answer = deferred<unknown>();
    const task = await unconfirmed([() => answer.promise]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.transcript().runs.some((run) => run.id === task.id));
    void task.client.stopRun(KEY, task.id);
    await until(() => task.transcript().runs.some((run) => run.state === "stopping"));
    answer.reject(new GatewayError(CANCELLED));
    await until(() => task.transcript().outbox[0]?.status === "failed");
    await sleep(50);
    expect(task.sends()).toHaveLength(2);
    expect(task.transcript().outbox[0]!.error).toBe(STOPPED_BEFORE_IT_RAN);
    task.done();
  });
});

describe("Retry on a message the gateway says is still queued (#1299)", () => {
  it("stays Unconfirmed, is read again, and settles as sent once history holds it", async () => {
    const task = await unconfirmed([refuse(STILL_QUEUED)]);
    const before = task.reads();
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.reads() >= before + 2);
    expect(task.transcript().outbox[0]).toMatchObject({
      status: "unconfirmed",
      error: UNCONFIRMED_ERROR,
    });
    // The gateway runs it, and history holds it: it leaves the outbox.
    task.holds(task.id);
    await until(() => task.transcript().outbox.length === 0);
    expect(task.seen).not.toContain("failed");
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    task.done();
  });

  it("not found within the bound, it stays Unconfirmed with Resend and Delete, read no more and sent no more", async () => {
    const task = await unconfirmed([refuse(STILL_QUEUED), started]);
    const before = task.reads();
    task.client.retryMessage(KEY, task.id);
    await until(() => task.reads() === before + 1 + READ_AGAIN_TRIES);
    await sleep(200);
    expect(task.reads()).toBe(before + 1 + READ_AGAIN_TRIES);
    expect(task.transcript().outbox[0]).toMatchObject({
      id: task.id,
      status: "unconfirmed",
      error: UNCONFIRMED_ERROR,
    });
    expect(task.seen).not.toContain("failed");
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    // Resend goes again under its own id, and Delete takes it away.
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "sent");
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id, task.id]);
    task.done();
  });

  it("Delete during the reads ends them", async () => {
    const task = await unconfirmed([refuse(STILL_QUEUED)]);
    task.client.retryMessage(KEY, task.id);
    await until(
      () => task.transcript().outbox[0]?.status === "unconfirmed" && task.sends().length === 2,
    );
    task.client.deleteMessage(KEY, task.id);
    const reads = task.reads();
    await sleep(200);
    expect(task.reads()).toBeLessThanOrEqual(reads + 1);
    expect(task.transcript().outbox).toEqual([]);
    task.done();
  });
});

describe("answers OpenClaw 2026.10.6, 2026.11.10 and 2026.11.11 give a resend: as before (#1299)", () => {
  it("a plain refusal of a resend is Failed, with the gateway's words, and nothing more is sent", async () => {
    const task = await unconfirmed([refuse(PLAIN)]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    await sleep(50);
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    expect(task.transcript().outbox[0]!.error).toBe("send blocked by session policy");
    task.done();
  });

  it("'send the same again' to a message the gateway never held is Failed", async () => {
    const task = await openTask();
    task.gateway.handlers["chat.send"] = (params) => refuse(STILL_QUEUED)(params as Send);
    task.client.sendMessage(KEY, "First words.");
    await until(() => task.transcript().outbox[0]?.status === "failed");
    // Sent again after that refusal, the same answer is Failed again.
    task.client.retryMessage(KEY, task.transcript().outbox[0]!.id);
    await until(() => task.gateway.calls("chat.send").length === 2);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    task.client.stop();
  });
});
