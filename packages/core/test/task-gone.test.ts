// A message to a task deleted, started over or archived elsewhere never goes into a new task by
// itself (#157, parity F-616). OpenClaw 2026.10.6 makes a new, empty task under a deleted task's
// key for a plain `chat.send`; one that names its session with `expectedLeafEntryId: null` is
// admitted only while the key still holds that session (`chat-send-active-leaf.ts`), and is
// otherwise refused as `active-leaf-changed`, with nothing started.
import { describe, expect, it } from "vitest";
import { isStopRequest } from "../src/send-marker.ts";
import { chatSendParams, sendFrameBytes } from "../src/send-size.ts";
import { utf8Length } from "../src/encoding.ts";
import { agentEvent, grantingGateway, KEY, openTask } from "./client-harness.ts";
import { GatewayError, sleep, until } from "./fake-gateway.ts";

const SESSION = "117d0ea4-3792-489d-ae25-c603c455ad8f";
const REPLACEMENT = "9b0c1d2e-3f40-4152-8637-48495a6b7c8d";
const ROW = { key: KEY, agentId: "otto", sessionId: SESSION, updatedAt: 10 };
const LEAF_CHANGED = {
  code: "INVALID_REQUEST",
  message: "active branch changed; review and retry",
  details: { reason: "active-leaf-changed" },
};
const ARCHIVED = {
  code: "INVALID_REQUEST",
  message: `Session "${KEY}" is archived. Restore it before starting new work.`,
};

type Sent = { message: string; sessionId?: string; expectedLeafEntryId?: null; queueMode: string };

/** A gateway whose task history names `SESSION`, as a real one's does. */
function sessionGateway() {
  const gateway = grantingGateway();
  gateway.handlers["agents.list"] = () => ({ defaultId: "otto", agents: [{ id: "otto" }] });
  gateway.handlers["sessions.list"] = () => ({ sessions: [ROW], hasMore: false });
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [ROW], hasMore: false },
  });
  gateway.handlers["chat.history"] = () => ({ sessionId: SESSION, messages: [], hasMore: false });
  return gateway;
}

describe("a message to a task that is gone (#157)", () => {
  it("F-616: a message names the session its task was read in, so the gateway refuses it once the task is deleted, and it waits Not sent with its words", async () => {
    const gateway = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError(LEAF_CHANGED);
    };
    const id = client.sendMessage(KEY, "Book the table for four");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    const sent = gateway.calls("chat.send") as Sent[];
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      message: "Book the table for four",
      queueMode: "followup",
      sessionId: SESSION,
      expectedLeafEntryId: null,
    });
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      text: "Book the table for four",
      status: "not-sent",
      notSentReason: "task-gone",
      error: "This task was deleted or started over, so this message wasn't sent.",
    });
    // Nothing goes again by itself, and no run is shown for it.
    await sleep(50);
    expect(gateway.calls("chat.send")).toHaveLength(1);
    expect(transcript().runs.some((run) => run.id === id)).toBe(false);
    client.stop();
  });

  it("F-616: the session stays the one on screen when a later read of the deleted task names none", async () => {
    const gateway = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    // Deleted elsewhere: its row goes, and its history answers with no session and no messages.
    gateway.handlers["chat.history"] = () => ({ messages: [], hasMore: false });
    gateway.handlers["sessions.list"] = () => ({ sessions: [], hasMore: false });
    gateway.emit("sessions.changed", { sessionKey: KEY, agentId: "otto", reason: "delete" });
    await until(() => (client.state.tasksByBot.otto ?? []).length === 0);
    const loaded = transcript().loadedAt;
    client.reloadSession(KEY);
    await until(() => transcript().loadedAt !== loaded);
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError(LEAF_CHANGED);
    };
    const id = client.sendMessage(KEY, "Still there?");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect((gateway.calls("chat.send") as Sent[])[0]!.sessionId).toBe(SESSION);
    client.stop();
  });

  it("F-616: a row that names a replacement session doesn't change the session a message names", async () => {
    const gateway = sessionGateway();
    const { client } = await openTask({ gateway });
    const replaced = { ...ROW, sessionId: REPLACEMENT, updatedAt: 20 };
    gateway.handlers["sessions.list"] = () => ({ sessions: [replaced], hasMore: false });
    gateway.emit("sessions.changed", { ...replaced, sessionKey: KEY });
    await until(() =>
      Object.values(client.state.tasksByBot).some((tasks) =>
        tasks.some((task) => task.sessionId === REPLACEMENT),
      ),
    );
    client.sendMessage(KEY, "Where were we?");
    await until(() => gateway.calls("chat.send").length === 1);
    expect((gateway.calls("chat.send") as Sent[])[0]!.sessionId).toBe(SESSION);
    client.stop();
  });

  it("F-616: a message queued while one session was on screen names it when it goes, after the screen shows another", async () => {
    const gateway = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    client.sendMessage(KEY, "After this one", { mode: "queue" });
    // Started over elsewhere: the next read shows the new session.
    gateway.handlers["chat.history"] = () => ({
      sessionId: REPLACEMENT,
      messages: [],
      hasMore: false,
    });
    const loaded = transcript().loadedAt;
    client.reloadSession(KEY);
    await until(() => transcript().loadedAt !== loaded);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => gateway.calls("chat.send").length === 1);
    expect((gateway.calls("chat.send") as Sent[])[0]).toMatchObject({
      message: "After this one",
      sessionId: SESSION,
    });
    // One written now, with no run to steer into, is for the session on screen now.
    gateway.emit("agent", agentEvent("run-1", 1, "lifecycle", { phase: "end" }));
    await until(() => transcript().runs.every((run) => run.state !== "running"));
    client.sendMessage(KEY, "And this");
    await until(() => gateway.calls("chat.send").length === 2);
    expect((gateway.calls("chat.send") as Sent[])[1]!.sessionId).toBe(REPLACEMENT);
    client.stop();
  });

  it("F-616: the gateway's refusal of an archived task leaves the message Not sent as archived", async () => {
    const gateway = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError(ARCHIVED);
    };
    const id = client.sendMessage(KEY, "One more thing");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      text: "One more thing",
      notSentReason: "task-archived",
      error: "This task was archived, so this message wasn't sent.",
    });
    client.stop();
  });

  it("F-616: another refusal fails as before, and a task with no known session sends unchecked", async () => {
    const gateway = grantingGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "something else" });
    };
    const id = client.sendMessage(KEY, "Hello");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "failed");
    const sent = (gateway.calls("chat.send") as Sent[])[0]!;
    expect("sessionId" in sent).toBe(false);
    expect("expectedLeafEntryId" in sent).toBe(false);
    expect(transcript().outbox.find((each) => each.id === id)!.notSentReason).toBeUndefined();
    client.stop();
  });

  it("F-616: a message's size counts the session it names, exactly as the engine writes it", async () => {
    const gateway = sessionGateway();
    const { client } = await openTask({ gateway });
    const socket = gateway.sockets.at(-1)!;
    const frames: string[] = [];
    const send = socket.send.bind(socket);
    socket.send = (data: string) => {
      frames.push(data);
      send(data);
    };
    const id = client.sendMessage(KEY, "Count me");
    await until(() => frames.some((frame) => frame.includes('"chat.send"')));
    const frame = frames.find((each) => each.includes('"chat.send"'))!;
    const frameId = (JSON.parse(frame) as { id: string }).id;
    const computed = sendFrameBytes({
      sessionKey: KEY,
      text: "Count me",
      idempotencyKey: id,
      queueMode: "followup",
      sessionId: SESSION,
      files: [],
    });
    expect(computed - utf8Length(frame)).toBe(64 - frameId.length);
    client.stop();
  });
});

describe("what goes without the session check (#157)", () => {
  const shape = (text: string, queueMode: "steer" | "followup" = "followup") => ({
    sessionKey: KEY,
    text,
    idempotencyKey: "m1",
    queueMode,
    sessionId: SESSION,
  });

  it("F-616: a steer goes without it: OpenClaw 2026.10.6 doesn't check a steer's session", () => {
    const params = chatSendParams(shape("Also check the patio", "steer"), []);
    expect("sessionId" in params).toBe(false);
    expect("expectedLeafEntryId" in params).toBe(false);
    expect(chatSendParams(shape("Also check the patio"), [])).toMatchObject({
      sessionId: SESSION,
      expectedLeafEntryId: null,
    });
  });

  it("F-616: a stop, which starts no task, goes without it, as the gateway reads one", () => {
    for (const text of [
      "stop",
      "Stop!",
      "please stop",
      "/stop",
      "/STOP",
      "/stop:",
      "/stop\nand more",
    ]) {
      expect(isStopRequest(text), text).toBe(true);
      expect("sessionId" in chatSendParams(shape(text), []), text).toBe(false);
    }
    for (const text of ["/stop now", "/stop@otto", "stop the build", "/model fast", "/new"]) {
      expect(isStopRequest(text), text).toBe(false);
      expect(chatSendParams(shape(text), []), text).toMatchObject({ sessionId: SESSION });
    }
  });
});
