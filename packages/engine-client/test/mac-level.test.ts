// What a bot may do on its engine's Mac, View and control or View only (#4657), as the client reads
// and changes it: against a real engine in this process, one that names no level, and the card and
// the line of a bot's own change folded from the record.
import type { ComputerHost } from "@clawtrate/engine";
import type { AgentRequest, Message, StoredEvent } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import { NotAvailable } from "../src/errors.ts";
import { drawnAs, optionFor } from "../src/fold/cards.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const computerHost: ComputerHost = { perform: async () => ({ status: "ready" }), close() {} };
const botOf = (me: Peer, botId: string) => me.client.state.bots.find((each) => each.id === botId);
/** The calls of `kind` that `me` sent, in order. */
const calls = (me: Peer, kind: string) =>
  me.sockets.flatMap(({ sent }) => sent).filter((frame) => frame.kind === kind);

it("#4657: a press writes the level once, and every device reads it, with a standing yes gone as it goes up", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address);
  const other = await peer(address);
  const botId = await bot(me);
  await until(other.client, () => botOf(other, botId)?.macLevel === "control");
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await me.apply({ type: "setBotMacLevel", botId, level: "view", stamp: stamp(me.client) });
  await until(other.client, () => botOf(other, botId)?.macLevel === "view");
  expect(botOf(other, botId)?.canUseMac).toBe(true);
  await me.apply({ type: "setBotMacLevel", botId, level: "control", stamp: stamp(me.client) });
  await until(other.client, () => botOf(other, botId)?.macLevel === "control");
  expect(botOf(other, botId)?.canUseMac).toBe(false);
  expect(calls(me, "computer.level").map((frame) => frame.payload)).toEqual([
    { botId, level: "view" },
    { botId, level: "control" },
  ]);
});

it("#4657: an engine that names no level is never sent the call, and keeps its switch", async () => {
  const { address } = await engine([], { computerHost });
  // As an engine from before the choice sends its bots.
  const me = await peer(address, {
    reshape(frame) {
      for (const each of (frame.bots ?? []) as Record<string, unknown>[]) delete each.macLevel;
      if (frame.bot) delete (frame.bot as Record<string, unknown>).macLevel;
    },
  });
  const botId = await bot(me);
  await until(me.client, () => botOf(me, botId)?.canUseMac === false);
  expect(botOf(me, botId)).not.toHaveProperty("macLevel");
  await expect(
    me.apply({ type: "setBotMacLevel", botId, level: "view", stamp: stamp(me.client) }),
  ).rejects.toThrow(new NotAvailable().message);
  expect(calls(me, "computer.level")).toEqual([]);
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await until(me.client, () => botOf(me, botId)?.canUseMac === true);
});

it("#4657: a level this app has no name for is none, so it offers no choice", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address, {
    reshape(frame) {
      for (const each of (frame.bots ?? []) as Record<string, unknown>[])
        if (each.macLevel) each.macLevel = "something-newer";
    },
  });
  const botId = await bot(me);
  await until(me.client, () => botOf(me, botId)?.canUseMac === false);
  expect(botOf(me, botId)).not.toHaveProperty("macLevel");
});

it("#4657: an engine with no Mac to use names no level", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, () => botOf(me, botId));
  expect(botOf(me, botId)).not.toHaveProperty("macLevel");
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
const empty = fromSnapshot({
  t: "task.snapshot",
  taskId: "t1",
  sequence: 0,
  task: { id: "t1", botId: "ada", title: "Garden", status: "running" } as never,
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
});

it("#4657: a View only bot's card for control is an approval with Allow and Don't allow, and is given only as the engine says so", () => {
  const ids = { turnId: "u1", requestId: "mac-level-1" };
  const action = { kind: "access", macControl: "asked" };
  const card = {
    ...ids,
    kind: "approval",
    prompt: "Let Ada control this Mac?",
    options: [
      { id: "give_control", label: "Allow" },
      { id: "decline", label: "Don't allow" },
    ],
  };
  const opened = applyEvents(empty, [
    event("message.sent", { messageId: "m1", role: "person", text: "Hi", startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("request.changed", { ...card, status: "open", action }),
  ]);
  const shown = (record: typeof opened) => transcriptOf("t1", record, 5).approvals[0];
  expect(shown(opened)).toMatchObject({
    status: "pending",
    action: { macControl: "asked" },
    allowedDecisions: ["allow-once", "deny"],
  });
  const request: AgentRequest = opened.requests[0]!;
  expect(optionFor(request, "allow-once")).toBe("give_control");
  expect(optionFor(request, "deny")).toBe("decline");
  expect(optionFor(request, "allow-always")).toBeUndefined();
  // An app from before the card doesn't know the mark: the same two buttons, as a question's.
  expect(drawnAs({ ...request, action: { kind: "access" } })).toBe("question");

  const answered = applyEvents(opened, [
    event("request.answered", { ...ids, answer: { optionId: "give_control" } }),
  ]);
  expect(shown(answered)?.action?.macControl).toBe("asked");
  const given = applyEvents(answered, [
    event("request.changed", {
      ...ids,
      status: "answered",
      action: { ...action, macControl: "given" },
    }),
  ]);
  expect(shown(given)).toMatchObject({ status: "allowed", action: { macControl: "given" } });
});

it("#4657: the line of a bot's own change to View only is drawn from its fields, and says once it was undone", () => {
  const line = { kind: "mac-view-only", botId: "ada", changeId: "m9", undone: false } as const;
  const said = applyEvents(empty, [
    event("message.sent", {
      messageId: "m9",
      role: "system",
      text: "Ada changed itself to View only in Computer use.",
      line: line satisfies Message["line"],
    }),
  ]);
  const lines = (record: typeof said) =>
    transcriptOf("t1", record, 5).items.map((item) => item.engineLine);
  expect(lines(said)).toEqual([line]);
  expect(lines(applyEvents(said, [event("computer.level.undone", { changeId: "other" })]))).toEqual(
    [line],
  );
  expect(lines(applyEvents(said, [event("computer.level.undone", { changeId: "m9" })]))).toEqual([
    { ...line, undone: true },
  ]);
});

/** Sends every task as one whose bot has the Mac. */
const having = {
  reshape(frame: Record<string, unknown>) {
    for (const task of (frame.tasks ?? []) as Record<string, unknown>[]) task.usesMac = true;
  },
};
const mainOf = (me: Peer, botId: string) => me.client.state.tasksByBot[botId]?.[0];

it("#4657: the chat whose bot has the Mac is read from the engine, and Stop names that chat, once, unopened", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address, having);
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId)?.usesMac === true);
  const key = mainOf(me, botId)!.key;
  // Its bot has nothing to stop here, and the engine says so.
  expect(await me.apply({ type: "stopMac", key, stamp: stamp(me.client) })).toBe(false);
  expect(calls(me, "computer.stop").map((frame) => frame.payload)).toEqual([{ taskId: key }]);
});

it("#4657: Stop pressed on the engine shown before this one is never sent to it", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address, having);
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId)?.usesMac === true);
  const key = mainOf(me, botId)!.key;
  await expect(
    me.apply({ type: "stopMac", key, stamp: { ...stamp(me.client), gatewayId: "another" } }),
  ).rejects.toThrow();
  expect(calls(me, "computer.stop")).toEqual([]);
});

it("#4657: an engine that says nothing of the Mac's use, as one from before it, names no chat", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId));
  expect(mainOf(me, botId)).not.toHaveProperty("usesMac");
});

it("#6666: what the session has seen, and the permission it waits for, are read as the engine says them", async () => {
  const { address } = await engine([], { computerHost });
  const said: Record<string, unknown> = { usesMac: true, macNeeds: "recording" };
  const me = await peer(address, {
    reshape(frame) {
      // Its lists stay whole (#5332): this changes a chat the engine itself sees no change in.
      delete frame.shellChanges;
      for (const task of (frame.tasks ?? []) as object[]) Object.assign(task, said);
    },
  });
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId)?.usesMac === true);
  expect(mainOf(me, botId)).toMatchObject({ macNeeds: "recording" });
  expect(mainOf(me, botId)).not.toHaveProperty("sawMac");
  // A picture came, and a later engine names a permission this app has no words for.
  Object.assign(said, { sawMac: true, macNeeds: "something-newer" });
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await until(me.client, () => mainOf(me, botId)?.sawMac === true);
  expect(mainOf(me, botId)).not.toHaveProperty("macNeeds");
});

it("#6835: that someone has control of the Mac is read while the engine says it, and gone once it doesn't", async () => {
  const { address } = await engine([], { computerHost });
  const said: Record<string, unknown> = { usesMac: true, macPaused: true, macWaits: true };
  const me = await peer(address, {
    reshape(frame) {
      // Its lists stay whole (#5332): this changes a chat the engine itself sees no change in.
      delete frame.shellChanges;
      for (const task of (frame.tasks ?? []) as object[]) Object.assign(task, said);
    },
  });
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId)?.macPaused === true);
  expect(mainOf(me, botId)).toMatchObject({ macWaits: true });
  delete said.macPaused;
  delete said.macWaits;
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await until(me.client, () => mainOf(me, botId)?.macPaused === undefined);
  expect(mainOf(me, botId)).toMatchObject({ usesMac: true });
  expect(mainOf(me, botId)).not.toHaveProperty("macWaits");
});

it("#4657: a chat's own yes to the Mac is read while the engine says it, and gone once it doesn't", async () => {
  const { address } = await engine([], { computerHost });
  let yes: unknown = true;
  const me = await peer(address, {
    reshape(frame) {
      // Its lists stay whole (#5332): this changes a chat the engine itself sees no change in.
      delete frame.shellChanges;
      for (const task of (frame.tasks ?? []) as Record<string, unknown>[]) task.mayUseMac = yes;
    },
  });
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId)?.mayUseMac === true);
  // Another change of the engine's sends its chats again, now with something that is no yes.
  yes = "something-newer";
  await me.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(me.client) });
  await until(me.client, () => botOf(me, botId)?.canUseMac === true);
  expect(mainOf(me, botId)).not.toHaveProperty("mayUseMac");
});

it("#4657: an engine that says nothing of a chat's own yes, as one from before it, gives none", async () => {
  const { address } = await engine([], { computerHost });
  const me = await peer(address);
  const botId = await bot(me);
  await until(me.client, () => mainOf(me, botId));
  expect(mainOf(me, botId)).not.toHaveProperty("mayUseMac");
});

it.each(["working", "waiting for Screen Recording", "paused for the person"])(
  "#8250: a paired phone stops a followed run without opening its chat and releases the Mac while the bot is %s",
  async (phase) => {
    let closed = 0;
    const { address } = await engine(
      [
        [
          {
            type: "tool",
            id: "look",
            tool: "computer",
            tell: true,
            input: { action: "screenshot" },
          },
          { type: "pause", ms: 1 },
        ],
      ],
      {
        control: { platform: "darwin" },
        agent: { clock: { sleep: () => new Promise<void>(() => {}) } },
        computerHost: {
          perform: async ({ action }) =>
            phase === "waiting for Screen Recording"
              ? { status: "recording" }
              : action === "screenshot"
                ? { status: "picture", width: 160, height: 90, png: "AAAA" }
                : { status: "ready" },
          preview: async () => ({ status: "frame", jpeg: "screen" }),
          close: () => {
            closed++;
          },
        },
      },
    );
    const owner = await peer(address);
    const botId = await bot(owner);
    await owner.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(owner.client) });
    const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
    const phone = await peer(address, { pair: { code, name: "Phone" } });
    const { key } = await owner.apply({ type: "createTask", botId, text: "Look", label: null });
    const task = () => phone.client.state.tasksByBot[botId]?.find((each) => each.key === key);
    await until(phone.client, () => task()?.usesMac);
    expect(phone.client.state.connection.scopes).toEqual(["read", "operate", "manage"]);
    if (phase === "waiting for Screen Recording") {
      await until(phone.client, () => task()?.macNeeds === "recording");
    } else {
      await until(phone.client, () => task()?.sawMac);
      if (phase === "paused for the person") {
        await owner.client.call("computer.control", { take: true });
        await until(phone.client, () => task()?.macPaused);
      }
    }
    phone.client.follow(key, true);
    const runId = await until(phone.client, (state) => state.transcripts[key]?.runs[0]?.id);
    expect(phone.session.openTasks().has(key)).toBe(false);
    const before = closed;
    await phone.apply({ type: "stopRun", key, runId });
    expect(phone.session.openTasks().has(key)).toBe(false);
    phone.client.unfollow(key, true);
    await until(phone.client, () => task() && !task()!.usesMac);
    expect(closed).toBeGreaterThan(before);
    expect(task()?.macPaused).toBeUndefined();
    expect(task()?.macNeeds).toBeUndefined();
  },
);

it("#8704: Stop from a paired device ends the scripted run before its Mac answers and both chats get the count on the same action", async () => {
  const typing = Promise.withResolvers<void>();
  const count = Promise.withResolvers<void>();
  const { address } = await engine(
    [
      [
        { type: "tool", id: "look", tool: "computer", input: { action: "screenshot" } },
        {
          type: "tool",
          id: "field",
          tool: "computer",
          input: { action: "type", text: "abcdefghijklmnop and more" },
          tell: true,
        },
      ],
    ],
    {
      control: { platform: "darwin" },
      computerHost: {
        async perform(action) {
          if (action.action === "screenshot")
            return { status: "picture", width: 160, height: 90, png: "AAAA" };
          if (action.action !== "type") return { status: "ready" };
          typing.resolve();
          await count.promise;
          return { status: "failed", typed: { count: 16, unsure: true } };
        },
        close() {},
      },
    },
  );
  const owner = await peer(address);
  const botId = await bot(owner);
  await owner.apply({ type: "setBotComputer", botId, on: true, stamp: stamp(owner.client) });
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const phone = await peer(address, { pair: { code, name: "Phone" } });
  const { key } = await owner.apply({
    type: "createTask",
    botId,
    text: "Type in the field",
    label: null,
  });
  await typing.promise;
  const both = [owner, phone];
  for (const me of both) me.client.follow(key, true);
  const runId = await until(phone.client, (state) => state.transcripts[key]?.runs[0]?.id);
  await phone.apply({ type: "stopRun", key, runId });
  for (const me of both) {
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((run) => run.id === runId && run.state === "stopped"),
    );
    expect(run.steps.find((step) => step.toolCallId === "field")?.status).toBe("unknown");
  }
  count.resolve();
  for (const me of both) {
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find(
        (run) =>
          run.id === runId &&
          run.steps.some((step) => step.toolCallId === "field" && step.status === "failed"),
      ),
    );
    expect(run.state).toBe("stopped");
    expect(run.steps.filter((step) => step.toolCallId === "field")).toMatchObject([
      { engineTool: "computer", result: { text: "Typing stopped after at least 16 characters." } },
    ]);
    expect(me.client.state.transcripts[key]?.outbox).toEqual([]);
    me.client.unfollow(key, true);
  }
});
