// A message to a task deleted, started over or archived elsewhere never goes into a new task by
// itself (#157, parity F-616). OpenClaw 2026.10.6 makes a new, empty task under a deleted task's
// key for a plain `chat.send`; one that names its session's id with `expectedLeafEntryId: null` is
// admitted only while the key's session has that id (`chat-send-active-leaf.ts`), and is otherwise
// refused as `active-leaf-changed`, with nothing started. A reset keeps the id, so what this client
// has read of one refuses here; a steer is never checked there, so one whose turn ended isn't sent.
import { describe, expect, it } from "vitest";
import { isStopRequest } from "../src/send-marker.ts";
import { chatSendParams, SESSION_CHECK_MOST_BYTES, sendFrameBytes } from "../src/send-size.ts";
import { utf8Length } from "../src/encoding.ts";
import { MAX_ID_CHARS } from "../src/state-bounds.ts";
import { agentEvent, identifiedGateway, KEY, openTask } from "./client-harness.ts";
import { GatewayError, sleep, until } from "./fake-gateway.ts";

const SESSION = "117d0ea4-3792-489d-ae25-c603c455ad8f";
const REPLACEMENT = "9b0c1d2e-3f40-4152-8637-48495a6b7c8d";
const NEW_KEY = "agent:otto:dashboard:5d1f0c3e-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
const ROW = {
  key: KEY,
  agentId: "otto",
  sessionId: SESSION,
  lifecycleRevision: "r1",
  updatedAt: 10,
};
const LEAF_CHANGED = {
  code: "INVALID_REQUEST",
  message: "active branch changed; review and retry",
  details: { reason: "active-leaf-changed" },
};
const ARCHIVED = {
  code: "INVALID_REQUEST",
  message: `Session "${KEY}" is archived. Restore it before starting new work.`,
};
const GONE_WORDS = "This task was deleted, so this message wasn't sent.";
const base64 = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);

type Sent = {
  sessionKey: string;
  message: string;
  sessionId?: string;
  expectedLeafEntryId?: null;
  queueMode: string;
  attachments?: unknown[];
};

/** A gateway whose task's history names `SESSION` at revision `r1`, as a real one's does. */
function sessionGateway() {
  const gateway = identifiedGateway();
  let revision = "r1";
  let id = SESSION;
  gateway.handlers["agents.list"] = () => ({ defaultId: "otto", agents: [{ id: "otto" }] });
  gateway.handlers["sessions.list"] = () => ({ sessions: [ROW], hasMore: false });
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [ROW], hasMore: false },
  });
  gateway.handlers["chat.history"] = (params) =>
    (params as { sessionKey: string }).sessionKey === NEW_KEY
      ? { sessionId: "s-new", messages: [], hasMore: false }
      : {
          sessionInfo: { sessionId: id, lifecycleRevision: revision },
          messages: [],
          hasMore: false,
        };
  gateway.handlers["sessions.create"] = () => ({
    ok: true,
    key: NEW_KEY,
    sessionId: "s-new",
    entry: { sessionId: "s-new", updatedAt: 20, createdAt: 20 },
    runStarted: false,
  });
  return {
    gateway,
    /** What the next history read names. */
    readAs: (next: { id?: string; revision?: string }) => {
      id = next.id ?? id;
      revision = next.revision ?? revision;
    },
  };
}

const sent = (gateway: { calls: (method: string) => unknown[] }) =>
  gateway.calls("chat.send") as Sent[];

describe("a message to a task that is gone (#157)", () => {
  it("F-616: a message names the session id its task was read in, so the gateway refuses it once the task is deleted, and it waits Not sent with its words", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError(LEAF_CHANGED);
    };
    const id = client.sendMessage(KEY, "Book the table for four");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(sent(gateway)).toHaveLength(1);
    expect(sent(gateway)[0]).toMatchObject({
      message: "Book the table for four",
      queueMode: "followup",
      sessionId: SESSION,
      expectedLeafEntryId: null,
    });
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      text: "Book the table for four",
      status: "not-sent",
      notSentReason: "task-gone",
      error: GONE_WORDS,
    });
    // Nothing goes again by itself, and no run is shown for it.
    await sleep(50);
    expect(sent(gateway)).toHaveLength(1);
    expect(transcript().runs.some((run) => run.id === id)).toBe(false);
    client.stop();
  });

  it("F-616: the session stays the one on screen when a later read of the deleted task names none", async () => {
    const { gateway } = sessionGateway();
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
    expect(sent(gateway)[0]!.sessionId).toBe(SESSION);
    client.stop();
  });

  it("F-616: once a row names another session, a message written for the one on screen goes nowhere and waits as gone", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    const replaced = { ...ROW, sessionId: REPLACEMENT, lifecycleRevision: "r9", updatedAt: 20 };
    gateway.handlers["sessions.list"] = () => ({ sessions: [replaced], hasMore: false });
    gateway.emit("sessions.changed", { ...replaced, sessionKey: KEY });
    await until(() =>
      Object.values(client.state.tasksByBot).some((tasks) =>
        tasks.some((task) => task.sessionId === REPLACEMENT),
      ),
    );
    const id = client.sendMessage(KEY, "Where were we?");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(transcript().outbox.find((each) => each.id === id)!.notSentReason).toBe("task-gone");
    expect(sent(gateway)).toEqual([]);
    client.stop();
  });

  it("F-616: a task started over keeps its session id, so a message queued before this client read the reset waits as started over and never goes", async () => {
    const { gateway, readAs } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    const queued = client.sendMessage(KEY, "After this one", { mode: "queue" });
    // A reset elsewhere draws a new revision and keeps the id; this client reads it.
    readAs({ revision: "r2" });
    const loaded = transcript().loadedAt;
    client.reloadSession(KEY);
    await until(() => transcript().loadedAt !== loaded);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(
      () => transcript().outbox.find((each) => each.id === queued)?.status === "not-sent",
    );
    expect(transcript().outbox.find((each) => each.id === queued)).toMatchObject({
      notSentReason: "task-reset",
      error: "This task was started over, so this message wasn't sent.",
    });
    expect(sent(gateway)).toEqual([]);
    // One written now is for the task as it is now, and goes, checked.
    client.sendMessage(KEY, "Fresh start");
    await until(() => sent(gateway).length === 1);
    expect(sent(gateway)[0]).toMatchObject({ message: "Fresh start", sessionId: SESSION });
    client.stop();
  });

  it("F-616: the gateway's refusal of an archived task, or an archive this client hears of, leaves its messages Not sent as archived", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError(ARCHIVED);
    };
    const refused = client.sendMessage(KEY, "One more thing");
    await until(
      () => transcript().outbox.find((each) => each.id === refused)?.status === "not-sent",
    );
    expect(transcript().outbox.find((each) => each.id === refused)).toMatchObject({
      text: "One more thing",
      notSentReason: "task-archived",
      error: "This task was archived, so this message wasn't sent.",
    });

    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === "run-x"));
    const queued = client.sendMessage(KEY, "And this, later", { mode: "queue" });
    gateway.emit("sessions.changed", { sessionKey: KEY, session: { archived: true } });
    await until(
      () => transcript().outbox.find((each) => each.id === queued)?.status === "not-sent",
    );
    expect(transcript().outbox.find((each) => each.id === queued)!.notSentReason).toBe(
      "task-archived",
    );
    client.stop();
  });

  it("F-616: another refusal fails as before, and a task with no known session sends unchecked", async () => {
    const gateway = identifiedGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "something else" });
    };
    const id = client.sendMessage(KEY, "Hello");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "failed");
    const first = sent(gateway)[0]!;
    expect("sessionId" in first).toBe(false);
    expect("expectedLeafEntryId" in first).toBe(false);
    expect(transcript().outbox.find((each) => each.id === id)!.notSentReason).toBeUndefined();
    client.stop();
  });

  it("F-616: a message's size counts exactly the session it names once settled, and the most it can add before", async () => {
    const { gateway } = sessionGateway();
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
    const shape = {
      sessionKey: KEY,
      text: "Count me",
      idempotencyKey: id,
      queueMode: "followup" as const,
      files: [],
    };
    const exact = sendFrameBytes({ ...shape, sessionId: SESSION });
    expect(exact - utf8Length(frame)).toBe(64 - frameId.length);
    // Before its session is settled (a draft, a message entering the outbox), the most counts:
    // an id at the cap, every character of it three bytes.
    expect(SESSION_CHECK_MOST_BYTES).toBe(
      utf8Length(JSON.stringify({ sessionId: "", expectedLeafEntryId: null })) + 3 * MAX_ID_CHARS,
    );
    expect(sendFrameBytes(shape)).toBe(
      sendFrameBytes({ ...shape, sessionId: null }) + SESSION_CHECK_MOST_BYTES,
    );
    expect(sendFrameBytes(shape)).toBeGreaterThan(exact);
    client.stop();
  });
});

describe("a steer whose turn ended (#157)", () => {
  it("F-616: is never sent, nor sent as something else: it waits for the person, who can send it as a new message, checked", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "Also check the patio");
    expect(transcript().outbox.find((each) => each.id === id)!.mode).toBe("steer");
    // The turn ends before the steer leaves.
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      notSentReason: "turn-ended",
      error: "The turn it was for is no longer running, so it wasn't sent.",
    });
    await sleep(30);
    expect(sent(gateway)).toEqual([]);

    client.retryMessage(KEY, id, { followUp: true });
    await until(() => sent(gateway).length === 1);
    expect(sent(gateway)[0]).toMatchObject({
      message: "Also check the patio",
      queueMode: "followup",
      sessionId: SESSION,
      expectedLeafEntryId: null,
    });
    client.stop();
  });

  it("F-616: Send now on a queued message whose turn ends first is not sent as a steer", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "Right away", { mode: "queue" });
    client.sendQueuedNow(KEY, id);
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(transcript().outbox.find((each) => each.id === id)!.notSentReason).toBe("turn-ended");
    expect(sent(gateway)).toEqual([]);
    client.stop();
  });

  it("F-616: a new message chosen while a turn runs waits behind it, and goes checked once it ends", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "Wait for it");
    gateway.emit("agent", agentEvent("run-x", 2, "lifecycle", { phase: "end" }));
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    gateway.emit("agent", agentEvent("run-y", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.some((run) => run.id === "run-y"));
    client.retryMessage(KEY, id, { followUp: true });
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      mode: "queue",
      status: "queued",
    });
    await sleep(30);
    expect(sent(gateway)).toEqual([]);
    gateway.emit("agent", agentEvent("run-y", 2, "lifecycle", { phase: "end" }));
    await until(() => sent(gateway).length === 1);
    expect(sent(gateway)[0]).toMatchObject({ queueMode: "followup", sessionId: SESSION });
    client.stop();
  });
});

describe("a message moved to a new task (#157)", () => {
  it("F-616: a deletion heard first keeps queued words and files; the person's move takes both to a new task once, and only then leaves the old one", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs.length === 1);
    const id = client.sendMessage(KEY, "With the menu", {
      mode: "queue",
      attachments: [
        { type: "file", mimeType: "application/pdf", fileName: "menu.pdf", content: base64(900) },
      ],
    });
    gateway.emit("sessions.changed", { sessionKey: KEY, agentId: "otto", reason: "delete" });
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "not-sent");
    expect(transcript().outbox.find((each) => each.id === id)).toMatchObject({
      notSentReason: "task-gone",
      text: "With the menu",
      attachments: [{ fileName: "menu.pdf" }],
    });

    let create: () => void = () => {};
    const created = gateway.handlers["sessions.create"]!;
    gateway.handlers["sessions.create"] = (params) =>
      new Promise((resolve) => {
        create = () => resolve(created(params));
      });
    const first = client.startTaskFromMessage(KEY, id);
    const second = client.startTaskFromMessage(KEY, id);
    await until(() => gateway.calls("sessions.create").length === 1);
    // Until the new task holds it, the message stays where it was.
    expect(transcript().outbox.some((each) => each.id === id)).toBe(true);
    create();
    expect(await first).toBe(NEW_KEY);
    expect(await second).toBe(NEW_KEY);
    expect(gateway.calls("sessions.create")).toHaveLength(1);
    expect(transcript().outbox.some((each) => each.id === id)).toBe(false);
    await until(() => sent(gateway).length === 1);
    expect(sent(gateway)[0]).toMatchObject({
      sessionKey: NEW_KEY,
      message: "With the menu",
      queueMode: "followup",
      sessionId: "s-new",
      attachments: [{ fileName: "menu.pdf" }],
    });
    // Moved, it is no longer there to move.
    await expect(client.startTaskFromMessage(KEY, id)).rejects.toThrow(
      "This message isn't waiting for a new task.",
    );
    client.stop();
  });

  it("F-616: only a message whose task is gone, started over or archived moves", async () => {
    const { gateway } = sessionGateway();
    const { client, transcript } = await openTask({ gateway });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "something else" });
    };
    const id = client.sendMessage(KEY, "Hello");
    await until(() => transcript().outbox.find((each) => each.id === id)?.status === "failed");
    await expect(client.startTaskFromMessage(KEY, id)).rejects.toThrow(
      "This message isn't waiting for a new task.",
    );
    expect(gateway.calls("sessions.create")).toEqual([]);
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

  it("F-616: a stop, which starts no task, goes without it, exactly as the gateway reads one", () => {
    for (const text of [
      "stop",
      "Stop!",
      "please stop",
      "/stop",
      "/STOP",
      "/stop:",
      "/stop :",
      "/stop !",
      "/stop: !",
      "/stop.",
      "/STOP!!",
      "/stop\nand more",
      "/stop:\nand more",
    ]) {
      expect(isStopRequest(text), text).toBe(true);
      expect("sessionId" in chatSendParams(shape(text), []), text).toBe(false);
    }
    for (const text of [
      "/stop.\nand more",
      "/stop now",
      "/stop now\nand more",
      "/stop: now",
      "/stop@otto",
      "/stop ! !",
      "/stopping",
      "stop the build",
      "please stop\nnow",
      "/model fast",
      "/new",
    ]) {
      expect(isStopRequest(text), text).toBe(false);
      expect(chatSendParams(shape(text), []), text).toMatchObject({ sessionId: SESSION });
    }
  });
});
