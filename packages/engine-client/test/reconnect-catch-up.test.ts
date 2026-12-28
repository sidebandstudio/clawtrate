// A followed task after the engine connection comes back (#2569): it is in sync again only once its
// follow on the new connection is answered, an answer that changes nothing included, and never
// before that answer, however soon after the welcome it is read. A socket and clock made here.
import type { ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { transcriptInSync } from "../../ui/src/live-flags.ts";
import { createEngineClient, type EngineSocket } from "../src/index.ts";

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

  it("#5913: a settled card for a device's name leaves someone else's chat to follow from its cursor", async () => {
    const it = setUp();
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.client.follow("t1");
    const requestId = "tool-setting:device-name:phone:1";
    const card = {
      ...{ id: requestId, turnId: "run", taskId: "t1", kind: "approval", status: "open" },
      ...{ prompt: "Rename the phone?", options: [], createdAt: 1 },
      ...{ byOwner: true, you: { answer: false, decline: true, team: true } },
    };
    it.give({ ...snapshot, requests: [card] });
    const payload = { turnId: "run", requestId, answer: { optionId: "allow_once" } };
    const answer = { kind: "request.answered", taskId: "t1", sequence: 4, occurredAt: 4, payload };
    it.give({ t: "task.events", taskId: "t1", events: [answer] });
    it.client.suspend();
    await it.connect();
    it.welcome("engine-1");
    expect(it.lastFollow()).toMatchObject({ taskId: "t1", after: 4 });
  });

  it("#5913: after an older engine's answer, each reconnect loads the chat afresh until the settled words come", async () => {
    const it = setUp();
    await it.connect();
    it.welcome("engine-1");
    it.give(shell);
    it.client.follow("t1");
    const card = {
      ...{ id: "card", turnId: "run", taskId: "t1", kind: "approval", status: "open" },
      ...{ prompt: "The owner is asked about an email.", options: [], createdAt: 1 },
      ...{ byOwner: true, you: { answer: false, decline: true, team: true } },
    };
    it.give({ ...snapshot, requests: [card] });
    const payload = { turnId: "run", requestId: "card", answer: { optionId: "decline" } };
    const answer = { kind: "request.answered", taskId: "t1", sequence: 4, occurredAt: 4, payload };
    const later = { ...answer, kind: "task.pinned", sequence: 5, payload: { pinned: true } };
    it.give({ t: "task.events", taskId: "t1", events: [answer, later] });
    for (const _ of ["the first drop", "a drop before the chat comes"]) {
      it.client.suspend();
      await it.connect();
      it.welcome("engine-1");
      expect(it.lastFollow()).toEqual({ t: "follow", stream: "task", taskId: "t1" });
    }
    const { byOwner: _byOwner, you: _you, ...rest } = card;
    const settled = { ...rest, status: "answered", prompt: "The owner was asked about an email." };
    it.give({ ...snapshot, sequence: 5, requests: [settled] });
    it.client.suspend();
    await it.connect();
    it.welcome("engine-1");
    expect(it.lastFollow()).toMatchObject({ taskId: "t1", after: 5 });
  });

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

  it("#5524: ignores the task record cache on reload, disconnect, bot purge, and holds", async () => {
    const it = setUp({ cacheClosedTasks: 4 });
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
