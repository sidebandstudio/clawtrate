// A bot's messages to T3 Code as the client keeps them: each state of the card the same live as
// after a reload, the owner's card with whether this device may allow it, and the switch in
// Connections. The engine is one of the test's own; no T3 Code is looked for or run.
import { HELD_MARK, selectMessageCards, TRANSCRIPT, type T3CodeState } from "@clawtrate/core";
import type {
  AgentRequest,
  ServerFrame,
  StoredEvent,
  T3CallOutcome,
  WorkItem,
} from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { enforce } from "../../core/src/bounds.ts";
import { EXTRA_COMMANDS } from "../src/commands/extras.ts";
import {
  applyEvents,
  fromSnapshot,
  shownRecord,
  withoutOwn,
  type TaskRecord,
} from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const snapshot = (
  rows: Partial<
    Pick<Extract<ServerFrame, { t: "task.snapshot" }>, "messages" | "turns" | "items" | "requests">
  >,
): TaskRecord =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: {
      ...{ id: "t1", botId: "ada", title: "Garden", status: "running", waitingFor: null },
      ...{ agentSessionId: null, agentSubscription: null, titleSource: "person", pinned: false },
      ...{ unread: false, archivedAt: null, startedBy: null, isMain: false, model: null },
      ...{ effort: null, fast: null, fastUnavailable: false },
      ...{ createdAt: 1, updatedAt: 2, lastSequence: 3 },
    },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    ...rows,
  });

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: 100 + sequence,
  payload,
});

const CALL = {
  tool: "send",
  threadId: "thread-a",
  title: "Weekly check",
  project: "project-1",
  computer: "Studio",
  sent: "Skip machines that are asleep.\n\nLeave the report.",
} as const;
const ids = { turnId: "u1", itemId: "i1" };
/** The person's message, and the turn it starts. */
const began = () => [
  event("message.sent", {
    messageId: "m1",
    role: "person",
    text: "Ask the weekly check thread.",
    ordinal: 1,
    startsTurn: "u1",
  }),
  event("turn.began", { turnId: "u1", canSteer: false }),
];
const said = (outcome: T3CallOutcome, reason?: string) =>
  event("t3.call.changed", { ...ids, ...CALL, outcome, ...(reason && { reason }) });
const item = (status: WorkItem["status"]) =>
  event("item.changed", {
    ...ids,
    kind: "tool_call",
    status,
    title: "anything: at_all",
    ...(status !== "running" && { detail: "What the bot was told." }),
  });
const ended = () => event("turn.ended", { turnId: "u1", status: "finished" });

/** The record as the engine sends it whole to an app that opens the task now. */
const reloaded = ({ messages, turns, items, requests }: TaskRecord): TaskRecord =>
  snapshot(
    structuredClone({
      messages: [...messages],
      turns: [...turns],
      items: [...items],
      requests: [...requests],
    }),
  );
const cardsOf = (record: TaskRecord) =>
  selectMessageCards(transcriptOf("t1", record, 500), {}).mcpCalls;

describe("#48: the card of a message to T3 Code", () => {
  it.each<[T3CallOutcome, T3CodeState, string?]>([
    ["sent", "sent"],
    ["queued", "queued"],
    ["answered", "answered"],
    ["refused", "not-sent", "“Weekly check” is waiting for your answer in T3 Code."],
    ["failed", "not-sent", "T3 Code said: The thread is archived."],
    [
      "unknown",
      "unknown",
      "T3 Code's command failed without saying why. It isn't known whether T3 Code got this.",
    ],
  ])("#48: %s is the same live as after a reload", (outcome, state, reason) => {
    const sending = applyEvents(snapshot({}), [...began(), item("running"), said("unknown")]);
    expect(cardsOf(sending)).toMatchObject([{ state: "sending", call: { sent: CALL.sent } }]);
    expect(cardsOf(reloaded(sending))).toEqual(cardsOf(sending));

    const live = applyEvents(sending, [said(outcome, reason), item("completed"), ended()]);
    const { threadId: _, ...shown } = CALL;
    expect(cardsOf(live)).toMatchObject([
      { state, toolCallId: "i1", call: { ...shown, ...(reason && { reason }) } },
    ]);
    expect(cardsOf(reloaded(live))).toEqual(cardsOf(live));
    // Opened again in the middle of the send, it ends the same.
    const middle = applyEvents(reloaded(sending), [
      said(outcome, reason),
      item("completed"),
      ended(),
    ]);
    expect(cardsOf(middle)[0]).toMatchObject({ state, call: cardsOf(live)[0]!.call });
  });

  it("#48: what the engine keeps of a call may come before the call's own item, which takes it as it comes", () => {
    const early = applyEvents(snapshot({}), [...began(), said("unknown")]);
    expect(cardsOf(early)).toEqual([]);
    expect(cardsOf(applyEvents(early, [item("running")]))).toMatchObject([{ state: "sending" }]);
    expect(
      cardsOf(applyEvents(early, [said("sent"), item("running"), item("completed")])),
    ).toMatchObject([{ state: "sent" }]);
    // One the engine hasn't tied to a call yet is none of this task's cards.
    const loose = event("t3.call.changed", { ...CALL, outcome: "unknown", turnId: "u1" });
    expect(cardsOf(applyEvents(early, [loose, item("running")]))).toHaveLength(1);
  });

  it("#48: a call the engine kept nothing of is no card, whatever its name and words", () => {
    const start = began();
    const named = event("item.changed", {
      ...ids,
      kind: "tool_call",
      status: "completed",
      title: "clawtrate: send_to_t3_thread",
      engineTool: "send_to_t3_thread",
      detail: "Sent.",
    });
    const record = applyEvents(snapshot({}), [...start, named]);
    const transcript = transcriptOf("t1", record, 500);
    expect(transcript.runs[0]?.steps).toMatchObject([
      {
        kind: "tool",
        toolCallId: ids.itemId,
        engineTool: "send_to_t3_thread",
        title: "clawtrate: send_to_t3_thread",
        result: { text: "Sent." },
      },
    ]);
    expect(selectMessageCards(transcript, {}).mcpCalls).toEqual([]);
  });

  it("#48: what was sent never shows this device's own credential", () => {
    const own = "example-device-credential";
    const record = applyEvents(snapshot({}), [
      ...began(),
      item("running"),
      event("t3.call.changed", { ...ids, ...CALL, sent: `Use ${own}`, outcome: "sent" }),
    ]);
    const shown = shownRecord(record, (text) => withoutOwn(text, own));
    expect(cardsOf(shown)[0]!.call.sent).toBe(`Use ${HELD_MARK}`);
  });

  it("#48: a step keeps the start of a long message, marked so, and all of a short one", () => {
    const keptOf = (sent: string) => {
      const record = applyEvents(snapshot({}), [
        ...began(),
        item("running"),
        event("t3.call.changed", { ...ids, ...CALL, sent, outcome: "sent" }),
      ]);
      const transcript = enforce(TRANSCRIPT, transcriptOf("t1", record, 500));
      return selectMessageCards(transcript, {}).mcpCalls[0]!;
    };
    const short = keptOf("a\n".repeat(400));
    expect(short.call.sent).toBe("a\n".repeat(400));
    expect(short.textCut).toBeUndefined();
    const sent = "Skip machines that are asleep. ".repeat(600);
    const long = keptOf(sent);
    expect(long.textCut).toBe(true);
    expect(long.call.sent.length).toBeGreaterThan(1_900);
    expect(sent.startsWith(long.call.sent)).toBe(true);
  });
});

describe("#49: what became of a T3 Code thread", () => {
  it.each(["working", "waiting", "finished", "failed", "stopped", "expired"] as const)(
    "#49: %s is on the card the same live as after a reload, and gone once the engine asks no more",
    (watch) => {
      const now = (more: Record<string, unknown>) =>
        event("t3.call.changed", { ...ids, ...CALL, outcome: "sent", ...more });
      const live = applyEvents(snapshot({}), [
        ...[...began(), item("completed"), ended()],
        now({ watch }),
      ]);
      expect(cardsOf(live)).toMatchObject([{ state: watch }]);
      expect(cardsOf(reloaded(live))).toEqual(cardsOf(live));
      expect(cardsOf(applyEvents(live, [now({ watch: "ended" })]))).toMatchObject([
        { state: "sent" },
      ]);
    },
  );

  it("#49: the engine's news of a thread is a message from T3 Code, not the bot's or the person's, live and after a reload", () => {
    const text = "The T3 Code thread “Weekly check” is done.";
    const live = applyEvents(snapshot({}), [
      ...[...began(), item("completed"), ended()],
      event("message.sent", {
        ...{ messageId: "m2", role: "person", text, ordinal: 2, startsTurn: "u2", fromBot: "ada" },
        t3Code: { kind: "t3-thread", threadId: "thread-a", heard: "finished" },
      }),
      event("turn.began", { turnId: "u2", canSteer: false }),
    ]);
    for (const record of [live, reloaded(live)]) {
      const transcript = enforce(TRANSCRIPT, transcriptOf("t1", record, 500));
      expect(transcript.interSession).toEqual([
        expect.objectContaining({
          ...{ itemId: "m2", text, senderLabel: "T3 Code", senderAgentId: null, t3Code: true },
        }),
      ]);
      expect(transcript.items.find(({ id }) => id === "m2")).toMatchObject({ sender: "bot" });
      expect(transcript.runs.find(({ id }) => id === "u2")?.anchorItemId).toBe("m2");
    }
  });
});

it("#48: a call's whole read has all that was sent, without this device's own credential", async () => {
  const own = "example-device-credential";
  const sent = `${"Skip machines that are asleep. ".repeat(600)}Use ${own}`;
  const held = {
    ...{ id: "i1", turnId: "u1", kind: "tool_call", status: "completed", title: "a: b" },
    t3Call: { ...CALL, sent, outcome: "sent" },
  };
  const client = {
    record: () => ({ items: [held] }),
    read: async () => ({ item: held, cut: false }),
    hideOwn: (text: string) => withoutOwn(text, own),
  };
  const read = await EXTRA_COMMANDS.readStepRaw(
    { type: "readStepRaw", key: "t1", stepId: "tool:i1" },
    { client, mine: (key: string) => key } as never,
  );
  expect(read).toMatchObject({
    status: "available",
    raw: { call: { sent: `${"Skip machines that are asleep. ".repeat(600)}Use ${HELD_MARK}` } },
  });
});

describe("#50: the owner's card", () => {
  const card = {
    turnId: "u1",
    requestId: "t3code-1",
    kind: "approval",
    prompt: "Let your bots use T3 Code on Studio?\nEvery bot can then read your threads there.",
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Not now" },
    ],
    status: "open",
    byOwner: true,
  };

  it.each([true, false])(
    "#50: says whether this device may allow it (%s), live and reloaded",
    (may) => {
      const live = applyEvents(snapshot({}), [
        ...began(),
        event("request.changed", { ...card, you: { answer: may, decline: true } }),
      ]);
      const shown = (record: TaskRecord) => transcriptOf("t1", record, 500).approvals;
      expect(shown(live)).toMatchObject([
        {
          ...{ status: "pending", byOwner: true, declineLabel: "Not now" },
          you: { answer: may, decline: true },
        },
      ]);
      expect(shown(reloaded(live))).toEqual(shown(live));
      const { byOwner: _, ...plain } = live.requests[0] as AgentRequest;
      expect(shown({ ...live, requests: [plain] })[0]).not.toHaveProperty("byOwner");
    },
  );

  it.each(["send", "start"] as const)(
    "#50: whether its yes would %s stays with it once it is answered, live and reloaded",
    (t3Code) => {
      const open = applyEvents(snapshot({}), [
        ...began(),
        event("request.changed", { ...card, t3Code }),
      ]);
      const no = { ...{ turnId: "u1", requestId: "t3code-1" }, answer: { optionId: "decline" } };
      const answered = applyEvents(open, [event("request.answered", no)]);
      const shown = (record: TaskRecord) => transcriptOf("t1", record, 500).approvals;
      expect(shown(answered)).toMatchObject([{ status: "denied", t3Code }]);
      expect(shown(reloaded(answered))).toEqual(shown(answered));
      const other = applyEvents(snapshot({}), [...began(), event("request.changed", card)]);
      expect(shown(other)[0]).not.toHaveProperty("t3Code");
    },
  );
});

describe("#48: the switch in Connections", () => {
  const settingsSent = (me: Peer) =>
    me.sockets.flatMap(({ sent }) => sent).filter(({ kind }) => kind === "settings.set");
  const held = (me: Peer) => ({
    ...stamp(me.client),
    hello: me.client.state.connection.hello,
  });
  const reach = (found: boolean) => ({
    // Only whether it is there is asked here: nothing is ever run.
    find: async () => (found ? { kind: "command" as const, file: "/nowhere/t3" } : undefined),
    env: {},
  });

  it("#48: one press is one write, and the state is what the engine then holds, on every device", async () => {
    const e = await engine([], { t3Code: reach(true) });
    const me = await peer(e.address);
    const other = await peer(e.address);
    await Promise.all([connected(me.client), connected(other.client)]);
    expect(await me.apply({ type: "lookT3Code", stamp: held(me) })).toEqual({ found: true });
    expect(me.client.state.t3Code ?? false).toBe(false);
    await me.apply({ type: "setT3Code", on: true, stamp: held(me) });
    await Promise.all(
      [me, other].map(({ client }) => until(client, (state) => state.t3Code === true)),
    );
    expect(settingsSent(me).map(({ payload }) => payload)).toEqual([{ t3Code: true }]);
    await me.apply({ type: "setT3Code", on: false, stamp: held(me) });
    await until(other.client, (state) => state.t3Code !== true);
    expect(settingsSent(me)).toHaveLength(2);
  });

  it("#48: another device is told why it may not turn it, and the engine refuses it", async () => {
    const e = await engine([], { t3Code: reach(false) });
    const me = await peer(e.address);
    await connected(me.client);
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const device = await peer(e.address, { pair: { code, name: "Phone" } });
    await connected(device.client);
    const why = "Only the owner can turn this on or off.";
    expect(await device.apply({ type: "lookT3Code", stamp: held(device) })).toEqual({
      found: false,
      why,
    });
    await expect(
      device.apply({ type: "setT3Code", on: true, stamp: held(device) }),
    ).rejects.toThrow(why);
    expect(me.client.state.t3Code ?? false).toBe(false);
  });

  it("#48: a device is told in its state when the owner marks it as theirs, and when they no longer do", async () => {
    const e = await engine([], { t3Code: reach(true) });
    const me = await peer(e.address);
    await connected(me.client);
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const device = await peer(e.address, { pair: { code, name: "Laptop" } });
    await connected(device.client);
    const devices = (await me.client.read("devices.list", {})) as { id: string }[];
    const { code: shown } = (await device.client.call("device.owner.ask", {})) as { code: string };
    const mark = (ownerDevice: boolean) =>
      me.client.call("device.owner.set", {
        ...{ deviceId: devices[0]!.id, ownerDevice },
        ...(ownerDevice && { code: shown }),
      });
    expect(device.client.state.connection).not.toHaveProperty("ownersDevice");
    await mark(true);
    await until(device.client, ({ connection }) => connection.ownersDevice === true);
    expect(await device.apply({ type: "lookT3Code", stamp: held(device) })).toEqual({
      found: true,
    });
    await mark(false);
    await until(device.client, ({ connection }) => connection.ownersDevice === undefined);
    expect(me.client.state.connection).not.toHaveProperty("ownersDevice");
  });

  it("#48: an engine from before the switch says nothing of T3 Code, with no error", async () => {
    const e = await engine([], { t3Code: reach(true) });
    // The engine is asked for a read it doesn't know, as an older one would be by the real name.
    const me = await peer(e.address, {
      rewrite: (frame) => {
        if (frame.kind === "t3code.look") frame.kind = "t3code.unheard-of";
      },
    });
    await connected(me.client);
    expect(await me.apply({ type: "lookT3Code", stamp: held(me) })).toBeNull();
    expect(me.client.state).not.toHaveProperty("t3Code");
  });

  it("#48: a press made for another connection is refused before anything is sent", async () => {
    const e = await engine([], { t3Code: reach(true) });
    const me = await peer(e.address);
    await connected(me.client);
    const stale = { ...held(me), hello: -1 };
    await expect(me.apply({ type: "setT3Code", on: true, stamp: stale })).rejects.toThrow();
    expect(settingsSent(me)).toEqual([]);
  });
});
