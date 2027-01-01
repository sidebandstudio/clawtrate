// A followed task after the engine connection comes back (#2569): it is in sync again only once its
// follow on the new connection is answered, an answer that changes nothing included, and never
// before that answer, however soon after the welcome it is read. A socket and clock made here.
import type { ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { transcriptInSync } from "../../ui/src/live-flags.ts";
import { createEngineClient, createEngineSession, type EngineSocket } from "../src/index.ts";

const task = {
  id: "t1",
  botId: "ada",
  title: "Garden",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 3,
};
const shell = {
  t: "shell",
  sequence: 4,
  tasks: [{ ...task, lastMessageAt: 5, preview: "Hi" }],
  bots: [
    {
      id: "ada",
      name: "Ada",
      label: null,
      createdAt: 1,
      checkIns: 0,
      nextCheckInAt: null,
      picture: null,
      agent: "codex",
      model: null,
      effort: null,
      fast: false,
      permissions: "full",
      subscription: "codex",
      status: "ready",
      failure: null,
      nameBy: null,
      previousName: null,
      renameId: null,
      commandsRev: 0,
      pictureRev: 0,
    },
  ],
  subscriptions: [],
};
const snapshot = {
  t: "task.snapshot",
  taskId: "t1",
  sequence: 3,
  task,
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
};

/** A client on a socket made here, its clock at `now`. */
function setUp(extra?: { cacheClosedTasks?: number }) {
  let now = 100;
  let socket: EngineSocket & { onopen?: () => void; onmessage?: (e: { data: string }) => void };
  const sent: Record<string, unknown>[] = [];
  const client = createEngineClient({
    credential: "example",
    reconnect: false,
    ...extra,
    clock: { now: () => now, after: () => () => {} },
    open: () =>
      (socket = {
        readyState: 1,
        send: (data: string) => void sent.push(JSON.parse(data) as Record<string, unknown>),
        close() {},
      } as unknown as typeof socket),
  });
  const give = (frame: object) => socket.onmessage!({ data: JSON.stringify(frame) });
  const welcome = (engineId: string) =>
    give({
      t: "welcome",
      engineId,
      startId: `start-${now}`,
      version: "example",
      protocol: 1,
      scopes: ["owner", "operate", "manage"],
    });
  /** The engine says that it sends large chats one at a time. */
  const inTurn = () =>
    give({ t: "answer", id: "kinds-read", ok: true, value: { settledPrompts: true } });
  const connect = async (url = "ws://engine.invalid/ws", engineId?: string) => {
    await client.connect({ url, token: "example", ...(engineId ? { engineId } : {}) });
    socket.onopen!();
  };
  const inSync = (state: ClawtrateState = client.state) =>
    transcriptInSync(state.connection, state.transcripts.t1);
  /** The task open and in sync on a first connection; then the connection dropped. */
  const openThenDrop = async () => {
    await connect();
    welcome("engine-1");
    give(shell);
    client.follow("t1");
    give(snapshot);
    expect(inSync()).toBe(true);
    client.suspend();
  };
  const lastFollow = () => sent.filter((frame) => frame.stream === "task").at(-1)!;
  return {
    client,
    give,
    welcome,
    inTurn,
    connect,
    inSync,
    openThenDrop,
    lastFollow,
    sent,
    at: (ms: number) => (now = ms),
  };
}

it("F-778 sends and resends ordinary words to an older engine with an empty quote list", async () => {
  const { client, connect, welcome, sent, give } = setUp();
  await connect();
  welcome("engine-1");
  give(shell);
  const sending = client.command("message.send", { taskId: "t1", text: "Hi", quotes: [] });
  client.pause();
  client.retry();
  welcome("engine-1");
  give(shell);
  const frames = sent.filter((frame) => frame.kind === "message.send");
  give({ t: "result", id: frames[0]?.id, ok: true, committed: true, sequence: 1, made: ["m1"] });
  await sending;
  expect(frames).toHaveLength(2);
  expect(frames[0]?.payload).toEqual({ taskId: "t1", text: "Hi" });
  expect(frames[1]).toEqual(frames[0]);
});

it("refuses a quoted message before sending any of it to an older engine", async () => {
  const { client, connect, welcome, sent } = setUp();
  await connect();
  welcome("engine-1");
  await expect(
    client.command("message.send", {
      taskId: "t1",
      text: "Please check.",
      quotes: [{ messageId: "reply", at: 0, text: "tomorrow", comment: "When?" }],
    }),
  ).rejects.toThrow("Update the engine");
  expect(sent.some((frame) => frame.kind === "message.send")).toBe(false);
});

describe("a followed task after the engine connection comes back", () => {
  it("is in sync again after an empty catch-up answer, and not before it", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    expect(it.client.state.transcripts.t1?.behind).toBe(true);
    expect(it.inSync()).toBe(false);
    expect(it.lastFollow()).toMatchObject({ taskId: "t1", after: 3 });
    it.at(300);
    it.give({ t: "task.events", taskId: "t1", events: [] });
    expect(it.client.state.transcripts.t1?.behind).toBeUndefined();
    expect(it.inSync()).toBe(true);
  });

  it("is in sync again after an answer holding only events it already has", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.at(300);
    it.give({
      t: "task.events",
      taskId: "t1",
      events: [{ sequence: 2, at: 2, kind: "task.renamed", payload: { title: "Garden" } }],
    });
    expect(it.inSync()).toBe(true);
  });

  it("isn't in sync before its follow is answered, even when the welcome comes in the same tick", async () => {
    const it = setUp();
    await it.openThenDrop();
    // The clock never moves: the transcript's load and the welcome share a millisecond.
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    expect(it.client.state.connection.connectedAt).toBe(it.client.state.transcripts.t1?.loadedAt);
    expect(it.inSync()).toBe(false);
    it.give({ t: "task.events", taskId: "t1", events: [] });
    expect(it.inSync()).toBe(true);
  });

  it("is in sync again after a snapshot answer, as before", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect();
    it.welcome("engine-1");
    it.at(300);
    it.give(snapshot);
    expect(it.inSync()).toBe(true);
  });

  it("is never in sync on another engine at the same address before that engine's answer", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect();
    it.welcome("engine-2");
    it.give(shell);
    expect(it.inSync()).toBe(false);
  });

  it("asks the engine nothing but reads of its own while it comes back and catches up", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.give({ t: "task.events", taskId: "t1", events: [] });
    expect(it.sent.filter((frame) => frame.t === "command")).toEqual([]);
  });

  it("keeps what it holds when the same engine comes back on another port, as its host says", async () => {
    const it = setUp();
    await it.openThenDrop();
    it.at(200);
    await it.connect("ws://engine.invalid/other", "engine-1");
    // Before the welcome: the same bots, the chat and the engine's id, at the new address.
    const held = it.client.state;
    expect(held.connection.gatewayId).toBe("engine-1");
    expect(held.connection.gatewayUrl).toBe("ws://engine.invalid/other");
    expect(held.bots.map((bot) => bot.id)).toEqual(["ada"]);
    expect(held.transcripts.t1?.status).toBe("ready");
    it.welcome("engine-1");
    expect(it.inSync()).toBe(false);
    it.at(300);
    it.give({ t: "task.events", taskId: "t1", events: [] });
    expect(it.inSync()).toBe(true);
  });

  it("forgets what it held when another engine answers there, whatever the host said", async () => {
    const it = setUp();
    await it.openThenDrop();
    await it.connect("ws://engine.invalid/other", "engine-1");
    it.welcome("engine-2");
    expect(it.client.state.connection.gatewayId).toBe("engine-2");
    expect(it.client.state.transcripts.t1?.status).not.toBe("ready");
  });

  it("starts afresh at a new address when the host names no engine, as before", async () => {
    const it = setUp();
    await it.openThenDrop();
    await it.connect("ws://engine.invalid/other");
    expect(it.client.state.connection.gatewayId).toBeNull();
    expect(it.client.state.bots).toEqual([]);
  });

  it.each(["hidden account", "owner on desktop", "owner on phone"])(
    "#5913: reconnecting after an answer keeps history and the settled words (%s)",
    async (view) => {
      const redacted = view === "hidden account";
      const it = setUp();
      await it.connect();
      it.welcome("engine-1");
      it.give(shell);
      it.client.follow("t1");
      const waiting = {
        id: "card",
        turnId: "run",
        taskId: "t1",
        kind: "approval",
        prompt: redacted ? "The owner is asked about an email." : "Rename the phone?",
        options: [
          ...(view === "owner on desktop" ? [{ id: "allow_once", label: "Allow" }] : []),
          { id: "decline", label: "Don't send" },
        ],
        status: "open",
        createdAt: 1,
        byOwner: true,
        ...(redacted && { settledPrompt: "The owner was asked about an email." }),
        you: { answer: !redacted, decline: !redacted, team: true },
      };
      it.give({ ...snapshot, requests: [waiting] });
      const payload = { turnId: "run", requestId: "card", answer: { optionId: "decline" } };
      const event = { kind: "request.answered", taskId: "t1", sequence: 4, occurredAt: 4, payload };
      it.give({ t: "task.events", taskId: "t1", events: [event] });
      expect(it.client.record("t1")?.requests[0]).toMatchObject({
        status: "answered",
        prompt: redacted ? "The owner was asked about an email." : waiting.prompt,
      });
      it.client.suspend();
      await it.connect();
      it.welcome("engine-1");
      expect(it.lastFollow()).toEqual({
        t: "follow",
        stream: "task",
        taskId: "t1",
        after: 4,
      });
    },
  );

  const message = {
    id: "m0",
    taskId: "t1",
    role: "person",
    text: "Hello",
    status: "whole",
    turnId: null,
    createdAt: 4,
    ordinal: 1,
    commandId: null,
    replyToId: null,
    file: null,
    line: null,
    reactions: [],
    files: [],
    links: [],
  };

  it("#5913: a device that loses its mark asks again for owner-only cards", async () => {
    const it = setUp();
    await it.connect();
    it.welcome("engine-1");
    it.inTurn();
    it.give({ ...shell, ownersDevice: true });
    it.client.follow("t1");
    const card = {
      id: "computer",
      turnId: "run",
      taskId: "t1",
      kind: "approval",
      prompt: "Add Studio to your computers\nAddress: studio.example",
      options: [],
      status: "answered",
      createdAt: 1,
      ownerOnly: true,
    };
    it.give({ ...snapshot, requests: [card] });
    expect(it.client.record("t1")?.requests[0]?.prompt).toBe(card.prompt);
    it.give({ ...shell, sequence: 5 });
    expect(it.client.record("t1")).toBeUndefined();
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
  });

  it("#5913: reopening a chat after the owner marks this device asks for newly visible steps", async () => {
    const it = setUp({ cacheClosedTasks: 1 });
    await it.connect();
    it.welcome("engine-1");
    it.inTurn();
    it.give({ ...shell, ownersAlone: true });
    it.client.follow("t1");
    it.give({ ...snapshot, messages: [message] });
    it.give({ ...shell, sequence: 5, ownersDevice: true });
    it.client.unfollow("t1");
    it.client.follow("t1");
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
  });

  it("#5524: reuses a cached task record across unfollow and follow with an incremental after cursor", async () => {
    const it = setUp({ cacheClosedTasks: 4 });
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.client.follow("t1");
    it.give({ ...snapshot, messages: [message] });
    expect(it.inSync()).toBe(true);

    // Closing the task drops it from state.transcripts, then reopening shows the cached record
    // immediately as behind until the incremental follow answers.
    it.client.unfollow("t1");
    expect(it.client.state.transcripts.t1).toBeUndefined();

    it.client.follow("t1");
    expect(it.client.state.transcripts.t1?.status).toBe("ready");
    expect(it.client.state.transcripts.t1?.behind).toBe(true);
    expect(it.inSync()).toBe(false);
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1", after: 3 });

    it.give({ t: "task.events", taskId: "t1", events: [] });
    expect(it.inSync()).toBe(true);
  });

  const makeMessage = (id: string, commandId: string | null) => ({
    id,
    taskId: "t1",
    role: "person",
    text: "Hi",
    status: "whole",
    turnId: null,
    createdAt: 5,
    ordinal: 1,
    commandId,
    replyToId: null,
    file: null,
    line: null,
    reactions: [],
    files: [],
    links: [],
  });

  const latest = {
    ...snapshot,
    earlier: true,
    messages: [{ ...makeMessage("m2", null), ordinal: 2 }],
  };
  const previous = {
    messages: [makeMessage("m1", null)],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  };

  it("#8369: rechecking an earlier link keeps the running reply and ignores a lost or refused answer", async () => {
    const { client, connect, welcome, give, sent, lastFollow } = setUp();
    await connect();
    welcome("engine-1");
    give(shell);
    client.follow("t1");
    give({
      ...latest,
      turns: [{ id: "run", taskId: "t1", messageId: "m2", status: "running", startedAt: 5 }],
    });
    const loading = client.loadEarlier("t1");
    const links = [{ taskId: "old", name: "Notes", state: "archived" }];
    give({
      t: "answer",
      id: sent.at(-1)!.id,
      ok: true,
      value: { ...previous, messages: [{ ...previous.messages[0], links }] },
    });
    await loading;
    const piece = { t: "task.live", taskId: "t1", turnId: "run", messageId: "reply" };
    give({ ...piece, text: "Still" });
    const chat = () => client.state.transcripts.t1!;
    const reconnect = () => {
      client.pause();
      const before = sent.length;
      client.retry();
      welcome("engine-1");
      give(shell);
      give({ t: "task.events", taskId: "t1", events: [] });
      expect(lastFollow()).toMatchObject({ after: 3 });
      expect(chat().live?.text).toBe("Still");
      const reads = sent.slice(before).filter((frame) => frame.kind === "tasks.missing");
      expect(reads.map((read) => read.payload)).toEqual([{ taskIds: ["old"] }]);
      return reads[0]!.id;
    };
    const lost = reconnect();
    const refused = reconnect();
    expect(refused).not.toBe(lost);
    const answer = { t: "answer", ok: true, value: { missing: ["old"] } };
    give({ ...answer, id: lost });
    give({ t: "answer", id: refused, ok: false, reason: "not allowed" });
    await new Promise(setImmediate);
    expect(chat().items[0]?.links).toEqual([{ key: "old", title: "Notes", state: "archived" }]);
    give({ t: "answer", id: reconnect(), ok: false, reason: "unknown read" });
    await new Promise(setImmediate);
    expect(chat().items[0]?.links?.[0]?.state).toBe("archived");
    const id = reconnect();
    give({ ...piece, text: "Still writing" });
    give({ ...answer, id });
    await new Promise(setImmediate);
    expect(chat().items[0]).toMatchObject({ id: "m1", links: [{ key: "old", state: "gone" }] });
    expect(chat().live?.text).toBe("Still writing");
  });

  it.each(["found", "refused", "gap", "between pages"] as const)(
    "#6995: an older routine reads its own conversation without moving the chat (%s)",
    async (answer) => {
      const { client, connect, welcome, give, sent } = setUp();
      await connect();
      welcome("engine-1");
      give(shell);
      client.follow("t1");
      const prompt = { ...makeMessage("m1", null), text: "Check the beds", checkInId: "garden" };
      const reply = {
        ...makeMessage("m2", null),
        ordinal: 2,
        role: "bot",
        text: "All clear",
        turnId: "r",
      };
      const later = { ...prompt, id: "m3", ordinal: 3, createdAt: 8, text: "Another day" };
      give({ ...latest, messages: [later] });
      const held = client.record("t1")!;
      if (answer === "between pages") {
        // The start is visible but the two messages from this run are not.
        Object.assign(held, {
          earlier: false,
          gap: { after: 0, before: 3 },
          messages: [{ ...makeMessage("m0", null), ordinal: 0 }, ...held.messages],
        });
      }
      const read = createEngineSession(client).apply({
        type: "readRunConversation",
        id: "garden",
        runId: null,
        runAt: 5,
        sessionKey: "t1",
      });
      const next = async (before: string) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const request = sent.filter((frame) => frame.kind === "task.history").at(-1);
        expect(request?.payload).toMatchObject({ taskId: "t1", before });
        return request!.id;
      };
      const id = await next("m3");
      if (answer === "refused") {
        give({ t: "answer", id, ok: false, reason: "Unknown read" });
      } else if (answer === "gap") {
        give({ t: "answer", id, ok: true, value: { ...previous, earlier: true, messages: [] } });
      } else {
        give({
          t: "answer",
          id,
          ok: true,
          value: { ...previous, earlier: true, messages: [reply] },
        });
        const turn = {
          id: "r",
          messageId: "m1",
          status: "finished",
          startedAt: 5,
          endedAt: 7,
          taskId: "t1",
        };
        give({
          t: "answer",
          id: await next("m2"),
          ok: true,
          value: { ...previous, messages: [prompt], turns: [turn] },
        });
      }
      expect(await read).toMatchObject(
        answer === "found" || answer === "between pages"
          ? { status: "kept", message: prompt.text, items: [{ id: reply.id, role: "assistant" }] }
          : { status: "none", reason: "too-long" },
      );
      expect(client.record("t1")).toBe(held);
    },
  );

  for (const change of ["reload", "cached reopen", "invalidation"]) {
    it(`#6505: a delayed page cannot join the same first message after ${change}`, async () => {
      const { client, connect, welcome, give, sent } = setUp({ cacheClosedTasks: 1 });
      await connect();
      welcome("engine-1");
      give(shell);
      client.follow("t1");
      give(latest);
      const pending = client.loadEarlier("t1");
      const read = sent.find((frame) => frame.kind === "task.history")!;
      expect(read.payload).toMatchObject({ before: "m2" });

      if (change === "reload") {
        // On reconnect the new follow goes before the old read is sent again.
        client.pause();
        client.reload("t1");
        client.retry();
        welcome("engine-1");
        give(shell);
        give(latest);
      } else if (change === "cached reopen") {
        client.unfollow("t1");
        client.follow("t1");
        give({ t: "task.events", taskId: "t1", events: [] });
      } else {
        give({ ...snapshot, task: null });
        give(latest);
      }
      const fresh = client.record("t1");
      expect(fresh?.messages[0]?.id).toBe("m2");
      give({ t: "answer", id: read.id, ok: true, value: previous });
      await pending;
      expect(client.record("t1")).toBe(fresh);
    });
  }

  it("#6505: an earlier page still joins a shared task after reconnect and catch-up", async () => {
    const { client, connect, welcome, give, sent } = setUp();
    await connect();
    welcome("engine-1");
    give(shell);
    client.follow("t1");
    give(latest);
    const pending = client.loadEarlier("t1");
    client.follow("t1");
    client.unfollow("t1");
    client.pause();
    client.retry();
    welcome("engine-1");
    give(shell);
    give({ ...latest, sequence: 4 });
    const reads = sent.filter((frame) => frame.kind === "task.history");
    expect(reads).toHaveLength(2);
    expect(reads[1]).toEqual(reads[0]);
    give({ t: "answer", id: reads[1]!.id, ok: true, value: previous });
    await pending;
    expect(client.record("t1")?.messages.map(({ id }) => id)).toEqual(["m1", "m2"]);
  });

  it("#5524: ignores the task record cache on reload, disconnect, bot purge, and holds", async () => {
    const it = setUp({ cacheClosedTasks: 4 });
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.client.follow("t1");
    it.give({ ...snapshot, messages: [makeMessage("m0", null)] });
    it.client.unfollow("t1");

    // `holds` must not resolve from a cached record before the engine answers.
    const held = it.client.holds("t1", "cmd-1");
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
    it.give({
      ...snapshot,
      messages: [makeMessage("m1", "cmd-1")],
    });
    expect(await held).toBe(true);

    // A purged bot evicts its cached task records.
    it.give({ t: "bot.purged", botId: "ada" });
    it.client.follow("t1");
    expect(it.client.state.transcripts.t1?.status).toBe("loading");
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
    it.give({ ...snapshot, messages: [makeMessage("m1", "cmd-1")] });

    // `reload` forces a full snapshot even while followed.
    it.client.reload("t1");
    expect(it.client.state.transcripts.t1?.status).toBe("loading");
    expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
  });
});
