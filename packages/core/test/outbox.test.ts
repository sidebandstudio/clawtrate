// A user's words are delivered once, in order, or stay visibly undelivered with
// retry and delete: across held messages, queues, closing a task, failed Stops
// and reconciliation with history.

import { describe, expect, it } from "vitest";
import { createBridgeSession } from "../src/bridge.ts";
import {
  emptyActivity,
  isActive,
  reconcileOutbox,
  startLocalRun,
  type OutgoingMessage,
  type TaskActivity,
} from "../src/runs.ts";
import { READ_SCOPES } from "../src/scopes.ts";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
  questionRecord,
  sentTexts,
} from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

function start(gateway: Parameters<typeof sentTexts>[0], runId = "run-x") {
  gateway.emit("agent", agentEvent(runId, 1, "lifecycle", { phase: "start" }));
}

/** A question the gateway lists as pending until it is resolved, as its list would say. */
function listQuestion(
  gateway: { handlers: Record<string, (params: unknown) => unknown> },
  record: unknown,
) {
  let listed = [record];
  gateway.handlers["question.list"] = () => ({ questions: listed });
  gateway.handlers["question.resolve"] = () => {
    listed = [];
    return { status: "cancelled" };
  };
}

describe("held messages (F-096, F-106)", () => {
  it("releases several held messages once each, in the order they were sent", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    for (const text of ["one", "two", "three"]) client.sendMessage(KEY, text);
    expect(transcript().outbox.map((m) => m.status)).toEqual(["held", "held", "held"]);
    await client.dismissQuestion(KEY, "ask_1");
    await until(() => transcript().outbox.every((m) => m.status === "sent"));
    await sleep(30);
    expect(sentTexts(gateway)).toEqual(["one", "two", "three"]);
    const keys = gateway
      .calls("chat.send")
      .map((p) => (p as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(3);
    client.stop();
  });
});

describe("queued messages held by a question keep their order (F-106)", () => {
  it("two queued messages, the first held by a question that came with the run's end, go out in the order written", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    await until(() => transcript().runs.length === 1);
    client.sendMessage(KEY, "first", { mode: "queue" });
    client.sendMessage(KEY, "second", { mode: "queue" });
    // The run ends and a question from another run arrives in the same batch: the first message
    // starts a local run, then is held before it is sent.
    const socket = (
      gateway as unknown as { sockets: Array<{ push(frame: unknown): void }> }
    ).sockets.at(-1)!;
    socket.push({
      type: "event",
      event: "agent",
      payload: agentEvent("run-x", 2, "lifecycle", { phase: "end" }),
    });
    listQuestion(gateway, questionRecord("ask_1", "run-y"));
    socket.push({
      type: "event",
      event: "question.requested",
      payload: questionRecord("ask_1", "run-y"),
    });
    await until(() => transcript().outbox.find((m) => m.text === "first")?.status === "held");
    await client.dismissQuestion(KEY, "ask_1");
    await until(() => sentTexts(gateway).length >= 1);
    await sleep(60);
    expect(sentTexts(gateway)).toEqual(["first"]);
    // The first message's run ends: the second goes after it.
    const firstRun = transcript().runs.find((run) => run.state === "running")!;
    gateway.emit("agent", agentEvent(firstRun.id, 1, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 2);
    expect(sentTexts(gateway)).toEqual(["first", "second"]);
    client.stop();
  });
});

describe("a released message whose own run the gateway named and ended (F-106)", () => {
  it("is queued with a run that can start, ahead of a message queued after it, and is sent first", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "after this", { mode: "queue" });
    client.sendMessage(KEY, "and then this", { mode: "queue" });
    const socket = (
      gateway as unknown as { sockets: Array<{ push(frame: unknown): void }> }
    ).sockets.at(-1)!;
    socket.push({
      type: "event",
      event: "agent",
      payload: agentEvent("run-x", 2, "lifecycle", { phase: "end" }),
    });
    listQuestion(gateway, questionRecord("ask_1", "run-y"));
    socket.push({
      type: "event",
      event: "question.requested",
      payload: questionRecord("ask_1", "run-y"),
    });
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "held");
    // The gateway reports a run under the message's own id, which starts and ends: that run is
    // the gateway's now.
    gateway.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }));
    gateway.emit("agent", agentEvent(id, 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().runs.some((run) => run.id === id && run.bound));
    await until(() => !transcript().runs.some((run) => run.id === id && run.state === "running"));
    await client.dismissQuestion(KEY, "ask_1");
    await until(() => sentTexts(gateway).length >= 1);
    await sleep(60);
    expect(sentTexts(gateway)).toEqual(["after this"]);
    // One run per message: its id names one run, which is the one now running.
    expect(transcript().runs.filter((run) => run.state === "running")).toHaveLength(1);
    // Its run ends: the message queued after it goes next.
    const running = transcript().runs.find((run) => run.state === "running")!;
    gateway.emit("agent", agentEvent(running.id, 3, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 2);
    expect(sentTexts(gateway)).toEqual(["after this", "and then this"]);
    client.stop();
  });

  it("is out when the gateway is still running a run under its id: it is not sent again", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "after this", { mode: "queue" });
    const socket = (
      gateway as unknown as { sockets: Array<{ push(frame: unknown): void }> }
    ).sockets.at(-1)!;
    socket.push({
      type: "event",
      event: "agent",
      payload: agentEvent("run-x", 2, "lifecycle", { phase: "end" }),
    });
    listQuestion(gateway, questionRecord("ask_1", "run-y"));
    socket.push({
      type: "event",
      event: "question.requested",
      payload: questionRecord("ask_1", "run-y"),
    });
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "held");
    gateway.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === id && run.bound));
    await client.dismissQuestion(KEY, "ask_1");
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "sent");
    await sleep(60);
    expect(sentTexts(gateway)).toEqual([]);
    expect(transcript().runs.filter((run) => run.id === id)).toHaveLength(1);
    client.stop();
  });
});

describe("a retried message cancelled before it starts (F-106)", () => {
  it("is never sent, though an earlier run of it the gateway named has the same id", async () => {
    const { client, gateway, transcript } = await openTask();
    // Accepted without naming a run: the send is unconfirmed.
    gateway.handlers["chat.send"] = () => ({ status: "accepted" });
    // Queued behind a run, it goes when that run ends, and stays a message from the queue.
    start(gateway, "run-a");
    await until(() => transcript().runs.some((run) => run.id === "run-a"));
    const id = client.sendMessage(KEY, "once more", { mode: "queue" });
    gateway.emit("agent", agentEvent("run-a", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "unconfirmed");
    // The gateway then reports a run under the message's own id, which ends.
    gateway.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }));
    gateway.emit("agent", agentEvent(id, 2, "lifecycle", { phase: "end" }));
    await until(() =>
      transcript().runs.some((run) => run.id === id && run.bound && run.state === "completed"),
    );
    // Another run is going: the retry waits in the queue beside that earlier run.
    start(gateway, "run-x");
    await until(() => transcript().runs.some((run) => run.id === "run-x"));
    client.retryMessage(KEY, id);
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "queued");
    // The retry's id names one run: the queued one.
    expect(
      transcript()
        .runs.filter((run) => run.id === id)
        .map((run) => run.state),
    ).toEqual(["queued"]);
    const sends = gateway.calls("chat.send").length;
    client.cancelQueued(KEY, id);
    expect(transcript().outbox.find((m) => m.id === id)?.status).toBe("cancelled");
    expect(transcript().runs.some((run) => run.id === id && run.state === "queued")).toBe(false);
    // The run ends: nothing queued starts, and the cancelled retry is never sent.
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await sleep(100);
    expect(gateway.calls("chat.send")).toHaveLength(sends);
    expect(transcript().outbox.find((m) => m.id === id)?.status).toBe("cancelled");
    client.stop();
  });
});

describe("a retried message the gateway is still running under its own id (F-106)", () => {
  it("is out: nothing is sent again, and its id names one run", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = () => ({ status: "accepted" });
    const id = client.sendMessage(KEY, "still going");
    await until(() => transcript().outbox.find((m) => m.id === id)?.status === "unconfirmed");
    gateway.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === id && run.state === "running"));
    const sends = gateway.calls("chat.send").length;
    client.retryMessage(KEY, id);
    expect(transcript().outbox.find((m) => m.id === id)?.status).toBe("sent");
    await sleep(60);
    expect(gateway.calls("chat.send")).toHaveLength(sends);
    expect(transcript().runs.filter((run) => run.id === id)).toHaveLength(1);
    client.stop();
  });
});

describe("a message written while the connection is down (F-287)", () => {
  it("waits, marked, and is sent exactly once when the connection returns", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.refuseConnections = true;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    const id = client.sendMessage(KEY, "Written offline");
    await sleep(60);
    expect(transcript().outbox[0]).toMatchObject({ id, status: "awaiting-access" });
    expect(gateway.calls("chat.send")).toEqual([]);
    gateway.refuseConnections = false;
    await until(() => gateway.calls("chat.send").length === 1, 4_000);
    await sleep(200);
    // The gateway answered it: accepted (its run is not followed here, so it may read unconfirmed).
    expect(["sent", "unconfirmed"]).toContain(transcript().outbox[0]?.status);
    expect(sentTexts(gateway)).toEqual(["Written offline"]);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
    client.stop();
  });
});

describe("a waiting message goes only to the gateway it was written for (F-287, #749)", () => {
  const ANOTHER =
    "This message was written for another gateway, or one that hasn't said which it is, so it wasn't sent.";
  /** A message written while the connection to "gateway-test" is down, and the gateway that answers next. */
  const writtenOffline = async (answering: string) => {
    const { client, gateway, transcript } = await openTask();
    await until(() => client.state.connection.gatewayId === "gateway-test");
    gateway.refuseConnections = true;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    const id = client.sendMessage(KEY, "Written offline");
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: answering });
    gateway.refuseConnections = false;
    return { client, gateway, transcript, id };
  };

  it("F-287: another gateway answering at the same address is sent nothing, and the message stays, Not sent, with Try again", async () => {
    const { client, gateway, transcript, id } = await writtenOffline("gateway-x");
    await until(() => transcript().outbox[0]?.status === "failed", 4_000);
    expect(transcript().outbox[0]).toMatchObject({ id, error: ANOTHER });
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("F-075: one written before its gateway could be named is sent there by Try again, once it is", async () => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => {
      throw new Error("unavailable");
    };
    const { client, transcript } = await openTask({ gateway });
    const id = client.sendMessage(KEY, "Before its name");
    await until(() => transcript().outbox[0]?.status === "failed", 4_000);
    expect(gateway.calls("chat.send")).toEqual([]);
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
    client.retryMessage(KEY, id);
    await until(() => gateway.calls("chat.send").length === 1, 4_000);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
    client.stop();
  });

  it("F-287: the gateway it was written for, back at the same address, is sent it once", async () => {
    const { client, gateway, transcript, id } = await writtenOffline("gateway-test");
    await until(() => gateway.calls("chat.send").length === 1, 4_000);
    await sleep(100);
    expect(sentTexts(gateway)).toEqual(["Written offline"]);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
    expect(transcript().outbox[0]?.status).not.toBe("failed");
    client.stop();
  });

  /** A gateway whose identity can't be read, and its replacement at the same address. */
  const unnamed = () => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => {
      throw new Error("unavailable");
    };
    return gateway;
  };
  const replace = (gateway: ReturnType<typeof grantingGateway>) => {
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "replacement" });
    gateway.dropAll();
  };

  it("F-287: one written before its gateway could be named isn't named by the gateway that answers next, and Try again sends it nowhere", async () => {
    const gateway = unnamed();
    const { client, transcript } = await openTask({ gateway });
    try {
      const id = client.sendMessage(KEY, "Before its name");
      await until(() => transcript().outbox[0]?.status === "failed", 4_000);
      replace(gateway);
      await until(() => client.state.connection.gatewayId === "replacement", 3_000);
      client.retryMessage(KEY, id);
      expect(transcript().outbox[0]?.gatewayId).toBeUndefined();
      await until(() => transcript().outbox[0]?.status === "failed", 4_000);
      expect(transcript().outbox[0]?.error).toBe(ANOTHER);
      expect(gateway.calls("chat.send")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("F-106: one queued before its gateway could be named takes the name its own connection gives later, and goes", async () => {
    const gateway = unnamed();
    const { client, transcript } = await openTask({ gateway });
    try {
      gateway.emit("agent", agentEvent("active", 1, "lifecycle", { phase: "start" }));
      await until(() => transcript().runs.some((run) => run.id === "active"));
      const reads = gateway.calls("gateway.identity.get").length;
      client.sendMessage(KEY, "After this turn", { mode: "queue" });
      await until(() => gateway.calls("gateway.identity.get").length > reads);
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
      await until(() => client.state.connection.gatewayId === "gateway-test", 3_000);
      expect(gateway.connects).toHaveLength(1);
      expect(transcript().outbox[0]?.gatewayId).toBe("gateway-test");
      gateway.emit("agent", agentEvent("active", 2, "lifecycle", { phase: "end" }));
      await until(() => ["failed", "sent"].includes(transcript().outbox[0]?.status ?? ""));
      expect(transcript().outbox[0]?.status).toBe("sent");
      expect(sentTexts(gateway)).toEqual(["After this turn"]);
    } finally {
      client.stop();
    }
  });

  it("#1175: the record of a message written before its gateway could be named goes with the message, and with its connection", async () => {
    const gateway = unnamed();
    const { client, transcript } = await openTask({ gateway });
    const unnamedSends = () =>
      (client as unknown as { unnamedSends: Map<string, unknown> }).unnamedSends;
    try {
      gateway.emit("agent", agentEvent("active", 1, "lifecycle", { phase: "start" }));
      await until(() => transcript().runs.some((run) => run.id === "active"));
      // Each way a message leaves the outbox takes its record, the one before it already gone.
      const edited = client.sendMessage(KEY, "Edit me", { mode: "queue" });
      expect(unnamedSends().size).toBe(1);
      client.takeBack(KEY, edited);
      expect(unnamedSends().size).toBe(0);
      const cancelled = client.sendMessage(KEY, "Cancel me", { mode: "queue" });
      expect(unnamedSends().size).toBe(1);
      client.cancelQueued(KEY, cancelled);
      expect(unnamedSends().size).toBe(0);
      // Refused while the gateway can't say which it is, it waits, Not sent, with its record.
      const refused = client.sendMessage(KEY, "Delete me");
      await until(
        () => transcript().outbox.find((message) => message.id === refused)?.status === "failed",
        4_000,
      );
      expect(unnamedSends().size).toBe(1);
      client.deleteMessage(KEY, refused);
      expect(unnamedSends().size).toBe(0);
      client.sendMessage(KEY, "After this turn", { mode: "queue" });
      expect(unnamedSends().size).toBe(1);
      gateway.dropAll();
      await until(() => client.state.connection.status !== "connected");
      expect(unnamedSends().size).toBe(0);
    } finally {
      client.stop();
    }
  });

  const FILE = { type: "file", fileName: "a.txt", mimeType: "text/plain", content: "Zmlyc3Q=" };
  const FILES_KEPT =
    "It was written for another gateway, so its files stay on this device. Send it once you're connected to that gateway again.";

  /**
   * A conversation read from "gateway-test", with a turn running and a message with a file queued
   * behind it; the address then answers as `next`, which names itself while its history is out.
   */
  const reconnectedBeforeItsHistory = async (next: string) => {
    const { client, gateway, transcript } = await openTask();
    await until(() => client.state.connection.gatewayId === "gateway-test");
    gateway.emit("agent", agentEvent("active", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === "active"));
    const queued = client.sendMessage(KEY, "After this turn", {
      mode: "queue",
      attachments: [FILE],
    });
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: next });
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    gateway.dropAll();
    await until(() => client.state.connection.gatewayId === next, 4_000);
    return { client, gateway, transcript, queued };
  };

  it("#1175: one written against the first gateway's conversation after another has named itself goes nowhere, nor do its files", async () => {
    const { client, gateway, transcript } = await reconnectedBeforeItsHistory("gateway-x");
    try {
      const words = client.sendMessage(KEY, "Written for the first gateway");
      const files = client.sendMessage(KEY, "Read this.", { attachments: [FILE] });
      const row = (id: string) => transcript().outbox.find((message) => message.id === id);
      await until(
        () =>
          (row(words)?.status === "failed" && row(files)?.status === "not-sent") ||
          gateway.calls("chat.send").length > 0,
        4_000,
      );
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(row(words)).toMatchObject({ gatewayId: "gateway-test", error: ANOTHER });
      expect(row(files)).toMatchObject({ notSentReason: "another-gateway", error: FILES_KEPT });
    } finally {
      client.stop();
    }
  });

  it("#1175: words and files Edit gives back are sent from the same screen: to another gateway, nothing", async () => {
    const { client, gateway, transcript, queued } = await reconnectedBeforeItsHistory("gateway-x");
    try {
      const { text, attachments } = client.takeBack(KEY, queued);
      const again = client.sendMessage(KEY, text, { attachments });
      const row = () => transcript().outbox.find((message) => message.id === again);
      await until(
        () => row()?.status === "not-sent" || gateway.calls("chat.send").length > 0,
        4_000,
      );
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(row()).toMatchObject({ gatewayId: "gateway-test", notSentReason: "another-gateway" });
    } finally {
      client.stop();
    }
  });

  it.each([
    ["deletes", { sessionKey: KEY, reason: "delete" }],
    ["archives", { sessionKey: KEY, session: { archived: true } }],
  ])(
    "#1175: another gateway that %s the task at the same address cancels nothing written for the first, and its files stay",
    async (_, event) => {
      const { client, gateway, transcript, queued } =
        await reconnectedBeforeItsHistory("gateway-x");
      try {
        gateway.emit("sessions.changed", event);
        await sleep(100);
        expect(transcript().outbox.find((message) => message.id === queued)?.status).toBe("queued");
        expect(
          (client as unknown as { attachmentContent: Map<string, unknown> }).attachmentContent.has(
            queued,
          ),
        ).toBe(true);
      } finally {
        client.stop();
      }
    },
  );

  it("#1175: a connection that ends while a file's gateway is checked waits for the next, and the message goes once", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      await until(() => client.state.connection.gatewayId === "gateway-test");
      const inner = client as unknown as {
        requireSameGateway(stamp: unknown): Promise<unknown>;
      };
      const check = inner.requireSameGateway.bind(client);
      let first = true;
      // The connection ends as the check starts, the host still pointed where it was.
      inner.requireSameGateway = async (stamp) => {
        if (first) {
          first = false;
          gateway.dropAll();
          await until(() => client.state.connection.status !== "connected");
        }
        return check(stamp);
      };
      const id = client.sendMessage(KEY, "Read this.", { attachments: [FILE] });
      await until(
        () => gateway.calls("chat.send").length > 0 || transcript().outbox[0]?.status === "failed",
        4_000,
      );
      await sleep(100);
      expect(first).toBe(false);
      expect(transcript().outbox[0]?.status).not.toBe("failed");
      expect(gateway.calls("chat.send")).toHaveLength(1);
      expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
    } finally {
      client.stop();
    }
  });

  /**
   * A conversation read from "gateway-test"; the address then answers as `next`, whose read of who
   * it is is held while a message is written there, then answered.
   */
  const writtenBeforeTheReconnectNamesItself = async (next: string) => {
    const { client, gateway, transcript } = await openTask();
    await until(() => client.state.connection.gatewayId === "gateway-test");
    let answer: (() => void) | null = null;
    gateway.handlers["gateway.identity.get"] = () =>
      new Promise((resolve) => {
        answer = () => resolve({ deviceId: next });
      });
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    gateway.dropAll();
    await until(() => client.state.connection.status === "connected" && answer !== null, 4_000);
    expect(client.state.connection.gatewayId).toBeNull();
    return { client, gateway, transcript, answer: () => answer!() };
  };

  it("#1175: one written after a reconnect, before the gateway named itself, goes nowhere when another gateway answered, and says why", async () => {
    const { client, gateway, transcript, answer } =
      await writtenBeforeTheReconnectNamesItself("gateway-x");
    try {
      const id = client.sendMessage(KEY, "Written for the first gateway");
      answer();
      await until(
        () => transcript().outbox[0]?.status === "failed" || sentTexts(gateway).length > 0,
        4_000,
      );
      expect(sentTexts(gateway)).toEqual([]);
      expect(transcript().outbox[0]).toMatchObject({
        id,
        gatewayId: "gateway-test",
        error: ANOTHER,
      });
    } finally {
      client.stop();
    }
  });

  it("#1175: one written after a reconnect, before the gateway named itself, goes once when it is the same gateway", async () => {
    const { client, gateway, transcript, answer } =
      await writtenBeforeTheReconnectNamesItself("gateway-test");
    try {
      const id = client.sendMessage(KEY, "Written for the first gateway");
      await sleep(50);
      expect(sentTexts(gateway)).toEqual([]);
      answer();
      await until(
        () => sentTexts(gateway).length > 0 || transcript().outbox[0]?.status === "failed",
        4_000,
      );
      await sleep(100);
      expect(sentTexts(gateway)).toEqual(["Written for the first gateway"]);
      expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
    } finally {
      client.stop();
    }
  });

  it("#1175: files written after a reconnect, before another gateway named itself, wait as Not sent, kept", async () => {
    const { client, gateway, transcript, answer } =
      await writtenBeforeTheReconnectNamesItself("gateway-x");
    try {
      client.sendMessage(KEY, "Read this.", {
        attachments: [
          { type: "file", fileName: "a.txt", mimeType: "text/plain", content: "Zmlyc3Q=" },
        ],
      });
      answer();
      await until(
        () =>
          transcript().outbox[0]?.status === "not-sent" || gateway.calls("chat.send").length > 0,
        4_000,
      );
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(transcript().outbox[0]).toMatchObject({
        notSentReason: "another-gateway",
        error:
          "It was written for another gateway, so its files stay on this device. Send it once you're connected to that gateway again.",
      });
    } finally {
      client.stop();
    }
  });

  it("#1175: a conversation read before its connection named the gateway is that gateway's once it does: one written after a reconnect to another goes nowhere", async () => {
    const gateway = unnamed();
    const { client, transcript } = await openTask({ gateway });
    try {
      // The conversation is read before the connection says which gateway it is; then it does.
      expect(client.state.connection.gatewayId).toBeNull();
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
      await until(() => client.state.connection.gatewayId === "gateway-test", 3_000);
      expect(gateway.connects).toHaveLength(1);
      let answer: (() => void) | null = null;
      gateway.handlers["gateway.identity.get"] = () =>
        new Promise((resolve) => {
          answer = () => resolve({ deviceId: "gateway-x" });
        });
      gateway.handlers["chat.history"] = () => new Promise(() => {});
      gateway.dropAll();
      await until(() => client.state.connection.status === "connected" && answer !== null, 4_000);
      client.sendMessage(KEY, "Written for the first gateway");
      answer!();
      await until(
        () => transcript().outbox[0]?.status === "failed" || sentTexts(gateway).length > 0,
        4_000,
      );
      expect(sentTexts(gateway)).toEqual([]);
      expect(transcript().outbox[0]).toMatchObject({ gatewayId: "gateway-test", error: ANOTHER });
    } finally {
      client.stop();
    }
  });

  it("#1175: in a conversation read on a connection that never named its gateway, one written after a reconnect takes the name the next connection gives", async () => {
    const gateway = unnamed();
    const { client, transcript } = await openTask({ gateway });
    try {
      let answer: (() => void) | null = null;
      gateway.handlers["gateway.identity.get"] = () =>
        new Promise((resolve) => {
          answer = () => resolve({ deviceId: "gateway-test" });
        });
      gateway.handlers["chat.history"] = () => new Promise(() => {});
      gateway.dropAll();
      await until(() => client.state.connection.status === "connected" && answer !== null, 4_000);
      client.sendMessage(KEY, "Hello");
      expect(transcript().outbox[0]?.gatewayId).toBeUndefined();
      answer!();
      await until(() => sentTexts(gateway).length > 0, 4_000);
      expect(transcript().outbox[0]?.gatewayId).toBe("gateway-test");
      expect(sentTexts(gateway)).toEqual(["Hello"]);
    } finally {
      client.stop();
    }
  });

  /**
   * Written offline for "gateway-test": the connection comes back, access is held, and the read
   * of who answered is still out when that connection drops.
   */
  const dropsBeforeTheSend = async () => {
    const { client, gateway, transcript } = await openTask();
    await until(() => client.state.connection.gatewayId === "gateway-test");
    gateway.refuseConnections = true;
    gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    const id = client.sendMessage(KEY, "Written offline");
    const reads = gateway.calls("gateway.identity.get").length;
    gateway.handlers["gateway.identity.get"] = () => new Promise(() => {});
    gateway.refuseConnections = false;
    await until(() => gateway.calls("gateway.identity.get").length > reads, 4_000);
    await sleep(30);
    return { client, gateway, transcript, id };
  };

  it("#1175: a connection that drops before the send, and comes back as the same gateway, sends it once with no press", async () => {
    const { client, gateway, transcript, id } = await dropsBeforeTheSend();
    try {
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
      gateway.dropAll();
      await until(
        () => gateway.calls("chat.send").length > 0 || transcript().outbox[0]?.status === "failed",
        4_000,
      );
      await sleep(100);
      expect(sentTexts(gateway)).toEqual(["Written offline"]);
      expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
      expect(transcript().outbox[0]?.status).not.toBe("failed");
    } finally {
      client.stop();
    }
  });

  it("#1175: a connection that drops before the send, and comes back as another gateway, sends it nothing and says why", async () => {
    const { client, gateway, transcript, id } = await dropsBeforeTheSend();
    try {
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-x" });
      gateway.dropAll();
      await until(() => transcript().outbox[0]?.status === "failed", 4_000);
      expect(transcript().outbox[0]).toMatchObject({ id, error: ANOTHER });
      expect(gateway.calls("chat.send")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("#1175: a queued message whose turn comes before its reconnected gateway says who it is, on a connection that then drops, goes once it does", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      await until(() => client.state.connection.gatewayId === "gateway-test");
      gateway.emit("agent", agentEvent("active", 1, "lifecycle", { phase: "start" }));
      await until(() => transcript().runs.some((run) => run.id === "active"));
      const id = client.sendMessage(KEY, "After this turn", { mode: "queue" });
      expect(transcript().outbox[0]?.gatewayId).toBe("gateway-test");
      // The gateway restarts and is slow to say who it is; the turn ends meanwhile.
      gateway.handlers["gateway.identity.get"] = () => new Promise(() => {});
      gateway.dropAll();
      await until(() => client.state.connection.status === "connected", 4_000);
      gateway.emit("agent", agentEvent("active", 2, "lifecycle", { phase: "end" }));
      await until(() => transcript().outbox[0]?.status !== "queued");
      await sleep(30);
      // That connection drops before it answers; the next says it is the same gateway.
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
      gateway.dropAll();
      await until(
        () => gateway.calls("chat.send").length > 0 || transcript().outbox[0]?.status === "failed",
        4_000,
      );
      await sleep(100);
      expect(sentTexts(gateway)).toEqual(["After this turn"]);
      expect(gateway.calls("chat.send")[0]).toMatchObject({ idempotencyKey: id });
      expect(transcript().outbox[0]?.status).not.toBe("failed");
    } finally {
      client.stop();
    }
  });

  it("#1175: a connection that drops before the send and doesn't come back leaves it waiting, not failed", async () => {
    const { client, gateway, transcript } = await dropsBeforeTheSend();
    try {
      gateway.refuseConnections = true;
      gateway.dropAll();
      await until(() => client.state.connection.status !== "connected");
      await sleep(300);
      expect(["sending", "awaiting-access"]).toContain(transcript().outbox[0]?.status);
      expect(transcript().outbox[0]?.error).toBeNull();
      expect(gateway.calls("chat.send")).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("F-287: one written offline on a read-only device asks the gateway that answers next for no access", async () => {
    const { client, gateway, transcript } = await openTask({ held: READ_SCOPES });
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "pending" });
      gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
      replace(gateway);
      await until(() => client.state.connection.status === "reconnecting");
      client.sendMessage(KEY, "Written offline");
      const upgrades = () => gateway.calls("device.scopes.requestUpgrade");
      await until(
        () => transcript().outbox[0]?.status === "failed" || upgrades().length > 0,
        4_000,
      );
      expect(upgrades()).toEqual([]);
      expect(transcript().outbox[0]?.error).toBe(ANOTHER);
      expect(gateway.calls("chat.send")).toEqual([]);
    } finally {
      client.stop();
    }
  });
});

describe("a pending question holds every outgoing message (F-468)", () => {
  it("holds a message queued with the modifier or the menu, and releases it into the queue", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    gateway.handlers["chat.send"] = (params) => ({
      runId: `run-${(params as { message: string }).message}`,
      status: "started",
    });
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    const id = client.sendMessage(KEY, "after this turn", { mode: "queue" });
    expect(transcript().outbox[0]).toMatchObject({ id, status: "held", mode: "queue" });
    expect(transcript().runs.filter((run) => run.state === "queued")).toEqual([]);

    await client.dismissQuestion(KEY, "ask_1");
    // Released as a message queued now: it waits for the run, not steered into it.
    await until(() => transcript().outbox[0]?.status === "queued");
    await sleep(30);
    expect(sentTexts(gateway)).toEqual([]);
    gateway.emit("agent", agentEvent("run-x", 3, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "after this turn",
      queueMode: "followup",
    });
    client.stop();
  });

  it("turns messages still held when the run ends by itself into queued ones, one run each, in order", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = (params) => ({
      runId: `run-${(params as { message: string }).message}`,
      status: "started",
    });
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    client.sendMessage(KEY, "one");
    client.sendMessage(KEY, "two");
    expect(transcript().outbox.map((m) => m.status)).toEqual(["held", "held"]);
    gateway.emit("agent", agentEvent("run-x", 3, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 1);
    await sleep(30);
    // The first starts its own run; the second waits for it, queued.
    expect(sentTexts(gateway)).toEqual(["one"]);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ queueMode: "followup" });
    expect(transcript().outbox.find((m) => m.text === "two")?.status).toBe("queued");
    gateway.emit("agent", agentEvent("run-one", 1, "lifecycle", { phase: "start" }));
    gateway.emit("agent", agentEvent("run-one", 2, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 2);
    expect(sentTexts(gateway)).toEqual(["one", "two"]);
    expect(gateway.calls("chat.send")[1]).toMatchObject({ queueMode: "followup" });
    client.stop();
  });
});

describe("queued messages (F-421, F-420)", () => {
  it("drains several queued messages in order after the run completes or fails", async () => {
    for (const ending of [
      { stream: "lifecycle", data: { phase: "end" } },
      { stream: "lifecycle", data: { phase: "error", error: "boom", executionSettled: true } },
    ]) {
      const { client, gateway, transcript } = await openTask();
      // Each queued message starts its own run; hold the first one open.
      gateway.handlers["chat.send"] = (params) => ({
        runId: `run-${(params as { message: string }).message}`,
        status: "started",
      });
      start(gateway);
      await until(() => transcript().runs.length === 1);
      client.sendMessage(KEY, "a", { mode: "queue" });
      client.sendMessage(KEY, "b", { mode: "queue" });
      gateway.emit("agent", agentEvent("run-x", 2, ending.stream, ending.data));
      await until(() => sentTexts(gateway).length === 1);
      expect(sentTexts(gateway)).toEqual(["a"]);
      gateway.emit("agent", agentEvent("run-a", 1, "lifecycle", { phase: "end" }));
      await until(() => sentTexts(gateway).length === 2);
      expect(sentTexts(gateway)).toEqual(["a", "b"]);
      client.stop();
    }
  });

  it("F-061: starts the next queued message when the oldest one is refused, which keeps its queue origin", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = (params) => {
      if ((params as { message: string }).message === "a") {
        throw new GatewayError({ code: "INVALID_REQUEST", message: "budget exhausted" });
      }
      return { runId: "run-b", status: "started" };
    };
    start(gateway);
    await until(() => transcript().runs.length === 1);
    client.sendMessage(KEY, "a", { mode: "queue" });
    client.sendMessage(KEY, "b", { mode: "queue" });
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 2);
    // Refused as it started: still a queued message, so the shelf says "Couldn't start".
    expect(transcript().outbox.find((m) => m.text === "a")).toMatchObject({
      status: "failed",
      mode: "queue",
      error: expect.stringMatching(/budget exhausted/),
    });
    expect(transcript().outbox.find((m) => m.text === "b")).toMatchObject({ status: "sent" });
    client.stop();
  });

  it("F-061: a queued message keeps its queue origin through every refused Try again, and queues again behind a run", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "budget exhausted" });
    };
    start(gateway);
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "queued words", { mode: "queue" });
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().outbox[0]?.status === "failed");
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      client.retryMessage(KEY, id);
      await until(
        () =>
          gateway.calls("chat.send").length === attempt &&
          transcript().outbox[0]?.status === "failed",
      );
      // Still from the queue: the shelf keeps it as "Couldn't start".
      expect(transcript().outbox[0]).toMatchObject({ id, mode: "queue", status: "failed" });
    }
    // Tried again while another run works, it waits behind that run.
    gateway.emit("agent", agentEvent("run-y", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === "run-y"));
    client.retryMessage(KEY, id);
    expect(transcript().outbox[0]).toMatchObject({ mode: "queue", status: "queued" });
    expect(transcript().runs.find((run) => run.id === id)?.state).toBe("queued");
    expect(gateway.calls("chat.send")).toHaveLength(3);
    client.stop();
  });

  it("cancels and sends-now through the bridge, and refuses send-now while stopping", async () => {
    const { client, gateway, transcript } = await openTask();
    const viewer = createBridgeSession(client);
    await viewer.apply({ type: "openSession", key: KEY });
    start(gateway);
    await until(() => transcript().runs.length === 1);
    const first = await viewer.apply({
      type: "sendMessage",
      key: KEY,
      text: "later",
      mode: "queue",
      attachmentIds: [],
    });
    const second = await viewer.apply({
      type: "sendMessage",
      key: KEY,
      text: "now",
      mode: "queue",
      attachmentIds: [],
    });
    await viewer.apply({ type: "cancelQueued", key: KEY, messageId: first.messageId });
    await viewer.apply({ type: "sendQueuedNow", key: KEY, messageId: second.messageId });
    await until(() => sentTexts(gateway).length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ message: "now", queueMode: "steer" });
    const third = await viewer.apply({
      type: "sendMessage",
      key: KEY,
      text: "third",
      mode: "queue",
      attachmentIds: [],
    });
    await client.stopRun(KEY, "run-x");
    await expect(
      viewer.apply({ type: "sendQueuedNow", key: KEY, messageId: third.messageId }),
    ).rejects.toThrow(/unavailable while the run stops/);
    gateway.emit("agent", agentEvent("run-x", 3, "lifecycle", { phase: "end", aborted: true }));
    // The stop was confirmed: the queued message stays, not sent (§15–16).
    await until(
      () => transcript().outbox.find((m) => m.id === third.messageId)?.status === "not-sent",
    );
    await sleep(30);
    expect(sentTexts(gateway)).toEqual(["now"]);
    viewer.dispose();
    client.stop();
  });

  it("cancels queued messages when the task is deleted", async () => {
    const { client, gateway, transcript } = await openTask();
    start(gateway);
    await until(() => transcript().runs.length === 1);
    client.sendMessage(KEY, "later", { mode: "queue" });
    gateway.emit("sessions.changed", { sessionKey: KEY, reason: "delete" });
    await until(() => transcript().outbox[0]?.status === "cancelled");
    client.stop();
  });
});

describe("after a confirmed Stop nothing starts by itself (F-468)", () => {
  it("keeps queued and held messages as not sent, and Remove and Send act on each", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    const held = client.sendMessage(KEY, "held one");
    expect(transcript().outbox[0]!.status).toBe("held");
    await client.stopRun(KEY, "run-x");
    const queued = client.sendMessage(KEY, "queued one");
    expect(transcript().outbox[1]!.status).toBe("queued");
    gateway.emit("chat", { runId: "run-x", sessionKey: KEY, seq: 9, state: "aborted" });
    await until(() => transcript().outbox.every((m) => m.status === "not-sent"));
    await sleep(30);
    expect(sentTexts(gateway)).toEqual([]);
    expect(transcript().runs.filter((run) => run.state === "queued")).toEqual([]);

    client.deleteMessage(KEY, held);
    expect(transcript().outbox.map((m) => m.id)).toEqual([queued]);
    client.retryMessage(KEY, queued);
    await until(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["queued one"]);
    client.stop();
  });

  it("parks a released message still waiting behind an unanswered send; the one whose frame left settles", async () => {
    const { client, gateway, transcript } = await openTask();
    const firstAnswer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => firstAnswer.promise;
    gateway.handlers["question.resolve"] = () => ({ status: "cancelled" });
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    client.sendMessage(KEY, "one");
    client.sendMessage(KEY, "two");
    // Dismissing releases both as steers; "one" goes out, "two" waits behind it.
    await client.dismissQuestion(KEY, "ask_1");
    await until(() => sentTexts(gateway).length === 1);
    const waiting = transcript().outbox.find((m) => m.text === "two")!;
    expect(waiting).toMatchObject({ status: "sending", leftAt: null });
    expect(transcript().outbox.find((m) => m.text === "one")!.leftAt).not.toBeNull();
    await client.stopRun(KEY, "run-x");
    gateway.emit("chat", { runId: "run-x", sessionKey: KEY, seq: 20, state: "aborted" });
    await until(() => transcript().runs[0]?.state === "stopped");
    expect(transcript().outbox.find((m) => m.text === "two")).toMatchObject({
      status: "not-sent",
      runId: null,
    });
    firstAnswer.resolve({ runId: "steer-one", status: "started" });
    await sleep(50);
    expect(sentTexts(gateway)).toEqual(["one"]);
    expect(transcript().outbox.find((m) => m.text === "two")!.status).toBe("not-sent");
    expect(transcript().runs.filter((run) => isActive(run.state))).toEqual([]);
    client.stop();
  });

  it("still starts queued messages when the run finished before the stop took effect", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.abort"] = () => ({ ok: true, aborted: false, runIds: [] });
    start(gateway);
    await until(() => transcript().runs.length === 1);
    client.sendMessage(KEY, "after it", { mode: "queue" });
    await client.stopRun(KEY, "run-x");
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end", aborted: false }));
    await until(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["after it"]);
    client.stop();
  });
});

describe("closing a task keeps the user's unsent words (F-073, F-421)", () => {
  it("keeps a queued message across close and reopen, and sends it when the run ends", async () => {
    const { client, gateway } = await openTask();
    start(gateway);
    await until(() => client.state.transcripts[KEY]!.runs.length === 1);
    client.sendMessage(KEY, "after this", { mode: "queue" });
    client.closeSession(KEY);
    client.openSession(KEY);
    await until(() => client.state.transcripts[KEY]?.status === "ready");
    expect(client.state.transcripts[KEY]!.outbox.map((m) => [m.text, m.status])).toEqual([
      ["after this", "queued"],
    ]);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["after this"]);
    client.stop();
  });

  it("still sends a queued message when nobody reopens the task", async () => {
    const { client, gateway } = await openTask();
    start(gateway);
    await until(() => client.state.transcripts[KEY]!.runs.length === 1);
    client.sendMessage(KEY, "after this", { mode: "queue" });
    client.closeSession(KEY);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => sentTexts(gateway).length === 1);
    client.stop();
  });

  it("keeps a failed message for retry or delete after the task is closed", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "no" });
    };
    const id = client.sendMessage(KEY, "important");
    await until(() => client.state.transcripts[KEY]!.outbox[0]?.status === "failed");
    client.closeSession(KEY);
    client.openSession(KEY);
    await until(() => client.state.transcripts[KEY]?.status === "ready");
    expect(client.state.transcripts[KEY]!.outbox.map((m) => m.id)).toEqual([id]);
    client.deleteMessage(KEY, id);
    client.closeSession(KEY);
    await sleep(20);
    expect(client.state.transcripts[KEY]).toBeUndefined();
    client.stop();
  });
});

describe("a failed Stop restores what was pending (F-097, F-292)", () => {
  it("returns to waiting with the question still pending, and keeps held messages held", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.abort"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "try again" });
    };
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().runs[0]?.state === "waiting");
    client.sendMessage(KEY, "held one");
    await client.stopRun(KEY, "run-x");
    expect(transcript().runs[0]).toMatchObject({ state: "waiting", stopError: "try again" });
    expect(transcript().runs[0]!.pendingCards.map((card) => card.id)).toEqual(["ask_1"]);
    await sleep(30);
    expect(transcript().outbox[0]!.status).toBe("held");
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("aborts the run the gateway names once it has taken the send, when Stop came before", async () => {
    const { client, gateway, transcript } = await openTask();
    const reply = deferred<unknown>();
    gateway.handlers["chat.send"] = () => reply.promise;
    const id = client.sendMessage(KEY, "go");
    await until(() => gateway.calls("chat.send").length === 1);
    await client.stopRun(KEY, id);
    // An abort before the gateway has registered the send stops nothing; none is sent yet.
    expect(gateway.calls("chat.abort")).toEqual([]);
    reply.resolve({ runId: "run-1", status: "started" });
    await until(() => transcript().runs[0]?.id === "run-1");
    expect(transcript().runs[0]!.state).toBe("stopping");
    await until(() => gateway.calls("chat.abort").length === 1);
    expect(gateway.calls("chat.abort")).toEqual([{ sessionKey: KEY, runId: "run-1" }]);
    client.stop();
  });
});

describe("questions of an ended run are not actionable", () => {
  it("closes a pending question when its run ends, and ignores one requested after", async () => {
    const { client, gateway, transcript } = await openTask();
    start(gateway);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    await until(() => transcript().questions.length === 1);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().runs[0]?.state === "completed");
    expect(transcript().questions[0]!.status).toBe("closed");
    await expect(client.dismissQuestion(KEY, "ask_1")).rejects.toThrow(/no longer open/);
    gateway.emit("question.requested", questionRecord("ask_1", "run-x"));
    gateway.emit("question.requested", questionRecord("ask_2", "run-x"));
    await sleep(20);
    expect(transcript().questions.map((q) => q.status)).toEqual(["closed"]);
    client.stop();
  });
});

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
