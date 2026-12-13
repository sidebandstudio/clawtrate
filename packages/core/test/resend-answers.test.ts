// What a Resend does with OpenClaw 2026.11.12's answers to a send under an id it already holds
// (#1299): "stopped before it ran" (`INVALID_REQUEST`, `details.reason: "chat-input-cancelled"`)
// and "send the same again" (`UNAVAILABLE`, retryable). 2026.10.6, 2026.11.10 and 2026.11.11 give
// neither, and a plain refusal of a resend is Failed, as before.

import { describe, expect, it } from "vitest";
import type { ClientOptions } from "../src/client.ts";
import {
  STOPPED_BEFORE_IT_REACHED,
  UNCONFIRMED_ERROR,
  UNKNOWN_ERROR,
  type OutgoingMessage,
} from "../src/runs.ts";
import { READ_AGAIN_TRIES } from "../src/read-again.ts";
import { agentEvent, KEY, openTask } from "./client-harness.ts";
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
/** The gateway's refusal while it restarts (`respondChatSendAdmissionError`). */
const RESTARTING = {
  code: "UNAVAILABLE",
  message: "Gateway is restarting; retry after reconnecting",
  retryable: true,
  details: { reason: "gateway-restarting" },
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
 * A task whose `chat.send` gives these answers in turn, then `started`. Its first message is
 * Unconfirmed (accepted with no run named, and not in history) or, with `unknown`, Unknown (its
 * answer lost with the connection, and not in history).
 */
async function sentOnce(
  answers: Answer[],
  options: { files?: (typeof FILE)[]; unknown?: boolean; client?: ClientOptions } = {},
) {
  const task = await openTask(options.client ? { client: options.client } : {});
  // The first send is accepted with no run named, or its answer is lost with the connection.
  const lost: Answer = () => {
    task.gateway.dropAll();
    return new Promise(() => {});
  };
  const queue = [options.unknown ? lost : accepted, ...answers];
  task.gateway.handlers["chat.send"] = (params) => (queue.shift() ?? started)(params as Send);
  let rows: unknown[] = [];
  let reads = 0;
  let history: () => unknown = () => ({ messages: rows, hasMore: false });
  task.gateway.handlers["chat.history"] = () => {
    reads += 1;
    return history();
  };
  const id = task.client.sendMessage(KEY, "Read this.", { attachments: options.files ?? [] });
  const first = options.unknown ? "unknown" : "unconfirmed";
  await until(() => task.transcript().outbox[0]?.status === first, 5_000);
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
    historyAnswers: (next: () => unknown) => {
      history = next;
    },
    done: () => {
      unsubscribe();
      task.client.stop();
    },
  };
}

describe("Resend on a message the gateway says was stopped before it ran (#1299)", () => {
  it("leaves it Not sent in Clawtrate's words, sending nothing more; the next press sends it once under a new id, with its gateway, text and files", async () => {
    const task = await sentOnce([refuse(CANCELLED)], { files: [FILE] });
    const stamp = task.transcript().outbox[0]!.gatewayId;
    expect(stamp).toBe("gateway-test");
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "not-sent");
    expect(task.transcript().outbox[0]).toMatchObject({
      id: task.id,
      steer: "withdrawn",
      runId: null,
      notSentReason: "stopped-before-it-ran",
      error: STOPPED_BEFORE_IT_REACHED,
    });
    expect(STOPPED_BEFORE_IT_REACHED).toBe(
      "Stopped before it reached the bot. Send it again if you still want it.",
    );
    // Its own run never started: none is left under its id.
    expect(task.transcript().runs.some((run) => run.id === task.id)).toBe(false);
    await sleep(100);
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    // The next press: a new id, once.
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "sent");
    const sends = task.sends();
    expect(sends).toHaveLength(3);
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
    expect(task.transcript().outbox[0]!.notSentReason).toBeUndefined();
    expect(task.seen).not.toContain("failed");
    task.holds(again.idempotencyKey);
    task.gateway.emit("chat", { runId: again.idempotencyKey, sessionKey: KEY, state: "final" });
    await until(() => task.transcript().outbox.length === 0);
    expect(task.sends()).toHaveLength(3);
    task.done();
  });

  for (const [what, event] of [
    ["deleted", { sessionKey: KEY, reason: "delete" }],
    ["archived", { sessionKey: KEY, session: { archived: true } }],
  ] as const) {
    it(`sends nothing more when the task is ${what} while the answer is on its way`, async () => {
      const answer = deferred<unknown>();
      const task = await sentOnce([() => answer.promise]);
      task.client.retryMessage(KEY, task.id);
      await until(() => task.sends().length === 2);
      task.gateway.emit("sessions.changed", event);
      await sleep(50);
      answer.reject(new GatewayError(CANCELLED));
      await sleep(200);
      expect(task.sends()).toHaveLength(2);
      task.done();
    });
  }

  it("sends nothing more after a Stop pressed while the answer is on its way", async () => {
    const answer = deferred<unknown>();
    const task = await sentOnce([() => answer.promise]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.transcript().runs.some((run) => run.id === task.id));
    void task.client.stopRun(KEY, task.id);
    await until(() => task.transcript().runs.some((run) => run.state === "stopping"));
    answer.reject(new GatewayError(CANCELLED));
    await until(() => task.transcript().outbox[0]?.status === "not-sent");
    await sleep(200);
    expect(task.sends()).toHaveLength(2);
    expect(task.transcript().outbox[0]!.error).toBe(STOPPED_BEFORE_IT_REACHED);
    task.done();
  });

  it("a message queued after it keeps its place: it goes once, and the stopped one waits before it", async () => {
    const answer = deferred<unknown>();
    const task = await sentOnce([() => answer.promise]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.transcript().runs.some((run) => run.id === task.id));
    const later = task.client.sendMessage(KEY, "Later words.", { mode: "queue" });
    await until(() => task.transcript().outbox[1]?.status === "queued");
    answer.reject(new GatewayError(CANCELLED));
    await until(() => task.sends().length === 3);
    await sleep(200);
    const sends = task.sends();
    expect(sends.map((send) => send.message)).toEqual(["Read this.", "Read this.", "Later words."]);
    expect(sends[2]!.idempotencyKey).toBe(later);
    // The stopped one waits, Not sent, before it; the later one was taken.
    const [stopped, taken] = task.transcript().outbox;
    expect([stopped?.id, stopped?.status]).toEqual([task.id, "not-sent"]);
    expect(taken?.id).toBe(later);
    expect(["sent", "unconfirmed"]).toContain(taken?.status);
    task.done();
  });

  it("a Stop pressed on it with a message queued behind: the gateway's answer confirms the Stop, and the queued one stays Not sent", async () => {
    const answer = deferred<unknown>();
    const task = await sentOnce([() => answer.promise]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.transcript().runs.some((run) => run.id === task.id));
    const later = task.client.sendMessage(KEY, "Later words.", { mode: "queue" });
    await until(() => task.transcript().outbox[1]?.status === "queued");
    void task.client.stopRun(KEY, task.id);
    await until(() => task.transcript().runs.some((run) => run.state === "stopping"));
    answer.reject(new GatewayError(CANCELLED));
    await until(() => task.transcript().outbox[0]?.status === "not-sent");
    await sleep(200);
    expect(task.sends().map((send) => send.message)).toEqual(["Read this.", "Read this."]);
    expect(task.transcript().outbox.map((message) => [message.id, message.status])).toEqual([
      [task.id, "not-sent"],
      [later, "not-sent"],
    ]);
    // Its own run is gone, and the queued one's run ended as any Stop ends it: nothing starts.
    expect(task.transcript().runs.some((run) => run.id === task.id)).toBe(false);
    expect(
      task
        .transcript()
        .runs.filter((run) => run.id === later)
        .map((run) => run.state),
    ).toEqual(["cancelled"]);
    task.done();
  });

  it("an UNAVAILABLE that names the same reason is not taken for it: Failed, as any refusal", async () => {
    const task = await sentOnce([
      refuse({ code: "UNAVAILABLE", message: "x", details: { reason: "chat-input-cancelled" } }),
    ]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    expect(task.transcript().outbox[0]!.steer).toBeUndefined();
    await sleep(50);
    expect(task.sends()).toHaveLength(2);
    task.done();
  });

  it("the new id carries no sequence number of the old, and the old id's steer alias stays: its late end makes no run", async () => {
    const task = await openTask();
    let calls = 0;
    // The new id's answer is held: what the row carries is checked before it comes.
    const third = deferred<unknown>();
    task.gateway.handlers["chat.send"] = (params) => {
      calls += 1;
      const send = params as Send;
      if (calls === 1) return { runId: send.idempotencyKey, status: "started", messageSeq: 7 };
      if (calls === 2) throw new GatewayError(CANCELLED);
      return third.promise;
    };
    // Sent as a steer into a run, with a sequence number, and not in history when the run ends.
    task.gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => task.transcript().runs.some((run) => run.id === "run-x"));
    const id = task.client.sendMessage(KEY, "Only the notes folder.");
    await until(() => task.transcript().outbox[0]?.status === "sent");
    expect(task.transcript().outbox[0]!.messageSeq).toBe(7);
    expect(Object.hasOwn(task.transcript().steerAliases, id)).toBe(true);
    task.gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
    task.client.retryMessage(KEY, id);
    await until(() => task.transcript().outbox[0]?.status === "not-sent");
    task.client.retryMessage(KEY, id);
    await until(() => calls === 3);
    const fresh = task.transcript().outbox[0]!;
    expect(fresh.id).not.toBe(id);
    expect(fresh.messageSeq).toBeNull();
    expect(Object.hasOwn(task.transcript().steerAliases, id)).toBe(true);
    // A late end under the old id is the withdrawn steer's: no run of its own appears.
    task.gateway.emit("chat", { runId: id, sessionKey: KEY, state: "aborted", stopReason: "rpc" });
    task.gateway.emit(
      "agent",
      agentEvent(id, 9, "lifecycle", { phase: "end", aborted: true, status: "cancelled" }),
    );
    await sleep(150);
    expect(task.transcript().runs.some((run) => run.id === id)).toBe(false);
    third.resolve({ runId: fresh.id, status: "started" });
    task.client.stop();
  });
});

describe("Resend on a message the gateway asks to send the same again (#1299)", () => {
  it("an Unconfirmed one stays Unconfirmed, is read again, and settles as sent once history holds it", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED)]);
    const before = task.reads();
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 2);
    await until(() => task.reads() >= before + 2);
    expect(task.transcript().outbox[0]).toMatchObject({
      status: "unconfirmed",
      error: UNCONFIRMED_ERROR,
    });
    task.holds(task.id);
    await until(() => task.transcript().outbox.length === 0);
    expect(task.seen).not.toContain("failed");
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    task.done();
  });

  for (const [what, answer] of [
    ["still queued", STILL_QUEUED],
    ["restarting", RESTARTING],
  ] as const) {
    it(`an Unknown one stays Unknown when the gateway says it is ${what}`, async () => {
      const task = await sentOnce([refuse(answer)], { unknown: true });
      task.client.retryMessage(KEY, task.id);
      await until(() => task.sends().length === 2);
      await until(() => task.seen.length >= 2 && task.transcript().outbox[0]?.status === "unknown");
      expect(task.transcript().outbox[0]).toMatchObject({
        status: "unknown",
        error: UNKNOWN_ERROR,
      });
      expect(task.seen).not.toContain("unconfirmed");
      expect(task.seen).not.toContain("failed");
      task.done();
    });
  }

  it("not settled within the count, it stays Unconfirmed with Resend and Delete, read no more and sent no more", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED), started]);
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
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id]);
    // Resend goes again under its own id.
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "sent");
    expect(task.sends().map((send) => send.idempotencyKey)).toEqual([task.id, task.id, task.id]);
    task.done();
  });

  it("every read refused, retryably: no more history requests than the stated count", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED)]);
    const before = task.reads();
    task.historyAnswers(() => {
      throw new GatewayError(STILL_QUEUED as ConstructorParameters<typeof GatewayError>[0]);
    });
    task.client.retryMessage(KEY, task.id);
    await until(() => task.reads() === before + 1 + READ_AGAIN_TRIES);
    await sleep(300);
    expect(task.reads()).toBe(before + 1 + READ_AGAIN_TRIES);
    task.done();
  });

  it("sent again as a steer into a run and asked to send the same again, a Stop of that run withdraws it once by its id", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED)]);
    task.gateway.handlers["chat.abort"] = (params) => {
      const { runId } = params as { runId: string };
      return { ok: true, aborted: true, runIds: [runId] };
    };
    // Run R is going, as history says too, while the reads look for the message.
    task.historyAnswers(() => ({ messages: [], inFlightRun: { runId: "run-r" }, hasMore: false }));
    task.gateway.emit("agent", agentEvent("run-r", 1, "lifecycle", { phase: "start" }));
    await until(() => task.transcript().runs.some((run) => run.id === "run-r"));
    task.client.retryMessage(KEY, task.id);
    expect(task.transcript().outbox[0]!.mode).toBe("steer");
    await until(() => task.sends().length === 2);
    await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
    await task.client.stopRun(KEY, "run-r");
    await until(() => task.gateway.calls("chat.abort").length >= 2);
    await sleep(100);
    const aborts = task.gateway.calls("chat.abort") as Array<{ runId: string }>;
    expect(aborts.filter((each) => each.runId === task.id)).toHaveLength(1);
    expect(task.transcript().outbox[0]).toMatchObject({ status: "not-sent", steer: "withdrawn" });
    task.done();
  });

  it("a client stopped by a listener as the row is kept as it was reads nothing more, and the task shows no error", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED)]);
    const before = task.reads();
    let armed = false;
    let stopped = false;
    const watch = task.client.store.subscribe(() => {
      const status = task.transcript().outbox[0]?.status;
      if (status === "sending") armed = true;
      if (armed && !stopped && status === "unconfirmed") {
        stopped = true;
        task.client.stop();
      }
    });
    task.client.retryMessage(KEY, task.id);
    await until(() => stopped);
    await sleep(200);
    watch();
    expect(task.reads()).toBe(before);
    expect(task.transcript().status).not.toBe("error");
    expect(task.transcript().error).toBeNull();
    task.done();
  });

  it("a refused re-read never shows the task's error", async () => {
    const task = await sentOnce([refuse(STILL_QUEUED)]);
    const before = task.reads();
    const states: string[] = [];
    const watch = task.client.store.subscribe(() => {
      const { status, error } = task.transcript();
      states.push(`${status} ${error ?? ""}`);
    });
    task.historyAnswers(() => {
      throw new GatewayError(STILL_QUEUED as ConstructorParameters<typeof GatewayError>[0]);
    });
    task.client.retryMessage(KEY, task.id);
    await until(() => task.reads() === before + 1 + READ_AGAIN_TRIES);
    await sleep(100);
    watch();
    expect(states.filter((each) => !each.startsWith("ready "))).toEqual([]);
    expect(task.transcript()).toMatchObject({ status: "ready", error: null });
    task.done();
  });

  it("an earlier attempt's reads end when the row is sent again and comes back as it was", async () => {
    // Two presses, each answered "send the same again": only the second attempt's reads go on.
    const task = await sentOnce([refuse(STILL_QUEUED), refuse(STILL_QUEUED)], {
      client: { readAgainMs: 150 },
    });
    const before = task.reads();
    task.client.retryMessage(KEY, task.id);
    await until(() => task.reads() === before + 1);
    await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
    await sleep(20);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 3);
    await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
    // The second attempt's count: its first read at once, then four, 150 ms apart and doubling.
    await sleep(150 * (1 + 2 + 4 + 8) + 600);
    expect(task.reads()).toBe(before + 1 + 1 + READ_AGAIN_TRIES);
    task.done();
  });

  it("a press of a Failed one forgets what was known before: 'send the same again' is then Failed", async () => {
    const task = await sentOnce([refuse(PLAIN), refuse(STILL_QUEUED)]);
    task.client.retryMessage(KEY, task.id);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    task.client.retryMessage(KEY, task.id);
    await until(() => task.sends().length === 3);
    await until(() => task.transcript().outbox[0]?.status === "failed");
    await sleep(50);
    expect(task.transcript().outbox[0]!.status).toBe("failed");
    expect(task.transcript().outbox[0]!.earlierDelivery).toBeUndefined();
    task.done();
  });

  for (const what of ["deleted", "pressed again", "settled"] as const) {
    it(`${what} during a wait, it gets no further read`, async () => {
      const answer = deferred<unknown>();
      const task = await sentOnce(
        [refuse(STILL_QUEUED), ...(what === "pressed again" ? [() => answer.promise] : [])],
        { client: { readAgainMs: 300 } },
      );
      const before = task.reads();
      task.client.retryMessage(KEY, task.id);
      await until(() => task.reads() === before + 1);
      await until(() => task.transcript().outbox[0]?.status === "unconfirmed");
      if (what === "deleted") task.client.deleteMessage(KEY, task.id);
      if (what === "pressed again") task.client.retryMessage(KEY, task.id);
      if (what === "settled") {
        task.holds(task.id);
        task.gateway.emit("chat", { runId: task.id, sessionKey: KEY, state: "final" });
        await until(() => task.transcript().outbox.length === 0);
      }
      const reads = task.reads();
      await sleep(1_000);
      expect(task.reads()).toBe(reads);
      task.done();
    });
  }
});

describe("answers OpenClaw 2026.10.6, 2026.11.10 and 2026.11.11 give a resend: as before (#1299)", () => {
  it("a plain refusal of a resend is Failed, with the gateway's words, and nothing more is sent", async () => {
    const task = await sentOnce([refuse(PLAIN)]);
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
