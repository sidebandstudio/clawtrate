// What a run reports while the record can't take it, as on a full disk, waits until it can, and the
// bot is never run a second time for it.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { ENGINE_UNCONFIRMED } from "@clawtrate/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  SAVED_AT_ONCE,
  STREAM_WRITE_MS,
  UNSAVED_MAX_BYTES,
  WRITE_AGAIN_MS,
} from "../src/turns/runner.ts";
import { NOT_SAVED_LINE } from "../src/turns/commands.ts";
import { startEngine, type Command } from "../src/index.ts";
import type { From } from "../src/turns/speaker.ts";
import { addPerson, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET } from "./socket.ts";
import {
  ada,
  ask,
  chat,
  type Engine,
  fill,
  HOLD,
  killed,
  refuse,
  SAID,
  send,
  settled,
} from "./full-disk.ts";

/** What a run writes goes through no more; the worker's own writes and a person's still do. */
const reports = (command: Command | undefined) => command?.id.startsWith("effect:") === true;

/** The engine tries again what waits, and what that lets go on is done. */
const again = async (engine: Engine, times = 1) => {
  for (let each = 0; each < times; each += 1) {
    engine.clock.advance(WRITE_AGAIN_MS);
    await settled();
  }
};
/** The bot goes on past its pause. */
const goOn = async (engine: Engine) => {
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  engine.held.shift()!();
  await settled();
};

it.each(["turn.begin", "turn.hand"])(
  "#5906: a message about to start starts once there is room again, and once, when its %s was refused",
  async (kind) => {
    const { engine, taskId } = ada([SAID, SAID]);
    const room = fill(engine, (command) => command?.kind === kind);
    send(engine, taskId, "Start");
    await settled();
    await again(engine, 5);
    expect(engine.agent.prompts).toEqual([]);
    room();
    await again(engine, 3);
    expect(engine.agent.prompts).toHaveLength(1);
    expect(chat(engine, taskId).messages).toEqual([
      ["person", "Start", "finished"],
      ["bot", "Done.", undefined],
    ]);
  },
);

it("#5906: a begin that was written although the disk said no runs its bot once", async () => {
  const { engine, taskId } = ada([SAID, SAID]);
  const commit = engine.record.commit.bind(engine.record);
  let failed = false;
  engine.record.commit = (command) => {
    const done = commit(command);
    if (command.kind !== "turn.begin" || failed) return done;
    failed = true;
    throw Object.assign(new Error("disk I/O error"), { errcode: 10 });
  };
  send(engine, taskId, "Start");
  await settled();
  await again(engine, 3);
  expect(failed).toBe(true);
  expect(engine.agent.prompts).toHaveLength(1);
  expect(chat(engine, taskId).messages).toEqual([
    ["person", "Start", "finished"],
    ["bot", "Done.", undefined],
  ]);
});

it("#5906: a hand-over that was written although the disk said no gives the bot its message once", async () => {
  const { engine, taskId } = ada([SAID, SAID]);
  const commit = engine.record.commit.bind(engine.record);
  const phase = () => {
    const [turn] = engine.record.snapshot(taskId).turns;
    return engine.record.view((state) => state.attempt(turn!.id)?.phase);
  };
  const phases: unknown[] = [];
  engine.record.commit = (command) => {
    if (command.kind !== "turn.hand" || phases.length === 2) return commit(command);
    // Refused for good at first: the record has the run as begun, and nothing may be given.
    if (phases.length === 1) commit(command);
    phases.push(phase());
    throw Object.assign(new Error("disk I/O error"), { errcode: 10 });
  };
  send(engine, taskId, "Start");
  await settled();
  expect(phases).toEqual(["claimed"]);
  expect(engine.agent.prompts).toEqual([]);
  await again(engine, 3);
  expect(phases).toEqual(["claimed", "sending"]);
  expect(engine.agent.prompts).toHaveLength(1);
  expect(chat(engine, taskId).messages).toEqual([
    ["person", "Start", "finished"],
    ["bot", "Done.", undefined],
  ]);
});

it("#5906: a message taken back while its start can't be written never runs", async () => {
  const { engine, taskId } = ada([SAID]);
  const room = fill(engine, reports);
  send(engine, taskId, "Start");
  await settled();
  const [turn] = engine.record.snapshot(taskId).turns;
  engine.person("turn.stop", { turnId: turn!.id });
  room();
  await again(engine, 3);
  expect(engine.agent.prompts).toEqual([]);
});

it("#5906: a run that ended ends in the chat once there is room, with its whole reply, and the next goes after it", async () => {
  const reply: ScriptStep = { type: "say", pieces: ["The first half", " and the second."] };
  const { engine, taskId } = ada([[HOLD, reply], SAID]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // The first piece of the reply is saved, and nothing after it.
  let pieces = 0;
  const room = fill(
    engine,
    (command) => reports(command) && (command?.kind !== "turn.message" || ++pieces > 1),
  );
  await goOn(engine);
  expect(chat(engine, taskId).messages).toEqual([
    ["person", "Start", "running"],
    ["bot", "The first half", undefined],
  ]);
  send(engine, taskId, "Next");
  await again(engine, 3);
  expect(engine.agent.prompts).toHaveLength(1);

  room();
  await again(engine, 3);
  expect(engine.agent.prompts).toHaveLength(2);
  expect(engine.agent.prompts[1]).toContain("Next");
  expect(chat(engine, taskId).messages).toEqual([
    ["person", "Start", "finished"],
    ["bot", "The first half and the second.", undefined],
    ["person", "Next", "finished"],
    ["bot", "Done.", undefined],
  ]);
  const statuses = engine.record.snapshot(taskId).messages.map(({ status }) => status);
  expect(statuses).not.toContain("streaming");
});

it("#5906: a question that couldn't be saved is asked once there is room, after what the bot did before it", async () => {
  const work: ScriptStep = { type: "work", id: "w-1", kind: "command", title: "ls" };
  const { engine, taskId } = ada([[HOLD, work, ask("question"), ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const room = fill(engine, reports);
  await goOn(engine);
  await again(engine, 2);
  expect(chat(engine, taskId).requests).toEqual([]);

  room();
  await again(engine);
  expect(chat(engine, taskId).requests).toEqual(["open"]);
  const { requests, items } = engine.record.snapshot(taskId);
  expect(items.map(({ id }) => id)).toEqual(["w-1"]);
  const { turnId, id: requestId } = requests[0]!;
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await vi.waitFor(() => expect(chat(engine, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(engine.program.answered).toEqual([{ text: "The red one" }]);
  expect(engine.agent.prompts).toHaveLength(1);
});

it("#5906: what waited is written in groups, in order, with other work between them", async () => {
  const count = SAVED_AT_ONCE * 2 + 10;
  const work = Array.from({ length: count }, (_, n): ScriptStep => ({
    ...{ type: "work", id: `w-${n}`, kind: "command", title: `Step ${n}` },
  }));
  const { engine, taskId } = ada([[HOLD, ...work, ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const room = fill(engine, reports);
  await goOn(engine);
  room();
  const items = () => engine.record.snapshot(taskId).items.map(({ id }) => id);
  engine.clock.advance(WRITE_AGAIN_MS);
  expect(items()).toHaveLength(SAVED_AT_ONCE);
  // Each next group goes as soon as the engine is free again.
  for (let group = 0; group < 4; group += 1) engine.clock.advance(0);
  await settled();
  expect(items()).toEqual(work.map((_, n) => `w-${n}`));
  expect(chat(engine, taskId).messages).toEqual([
    ["person", "Start", "finished"],
    ["bot", "Done.", undefined],
  ]);
});

it("#5906: more than can wait ends the run, and says that the rest is missing", async () => {
  // Two texts, as the same words again would count as said once.
  const [half, other] = ["x", "y"].map((each) => each.repeat(UNSAVED_MAX_BYTES / 2)) as [
    string,
    string,
  ];
  const says = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
  const { engine, taskId } = ada([[HOLD, says(half), says(other), HOLD, says("Never")], SAID]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const room = fill(engine, reports);
  await goOn(engine);
  room();
  await again(engine);
  const { messages } = chat(engine, taskId);
  expect(messages.map(([role, text, end]) => [role, text!.length, end])).toEqual([
    ["person", 5, NOT_SAVED_LINE],
    ["bot", half.length, undefined],
  ]);
  // The next message has room to run in.
  send(engine, taskId, "Next");
  await vi.waitFor(() => expect(engine.agent.prompts).toHaveLength(2));
});

it("#5906: last words with no room to wait in never leave the run finished", async () => {
  const says = (length: number): ScriptStep => ({ type: "say", pieces: ["y".repeat(length)] });
  const { engine, taskId } = ada([[HOLD, says(UNSAVED_MAX_BYTES + 1)]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const room = fill(engine, reports);
  await goOn(engine);
  room();
  await again(engine);
  expect(chat(engine, taskId).messages).toEqual([["person", "Start", NOT_SAVED_LINE]]);
});

it("#5906: a write that can never go through is not tried for ever", async () => {
  const { engine, taskId } = ada([[HOLD, ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const commit = engine.record.commit.bind(engine.record);
  engine.record.commit = (command) => {
    if (command.kind !== "turn.message") return commit(command);
    throw Object.assign(new Error("constraint failed"), { errcode: 19 });
  };
  await goOn(engine);
  expect(chat(engine, taskId).messages).toEqual([["person", "Start", "finished"]]);
});

it("#5906: an engine that closes before a start could be written runs it at the next start, once", async () => {
  for (const kind of ["turn.begin", "turn.hand"]) {
    const { engine, taskId } = ada([SAID]);
    const room = fill(
      engine,
      (command) => command?.kind === kind || command?.kind === "turn.requeue",
    );
    send(engine, taskId, "Start");
    await settled();
    await engine.close();
    expect(engine.agent.prompts).toEqual([]);
    room();
    const next = killed(engine);
    await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
    expect(next.agent.prompts).toHaveLength(1);
  }
});

it("#5906: what waits is written as the engine closes when there is room by then", async () => {
  const { engine, taskId } = ada([[HOLD, ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const room = fill(engine, reports);
  await goOn(engine);
  room();
  await engine.close();
  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([
    ["person", "Start", "finished"],
    ["bot", "Done.", undefined],
  ]);
});

it.each([-5000, 5000])(
  "#8332: a clock change of %i ms leaves replies and thoughts on their two-second save interval",
  async (shift) => {
    const say = (text: string): ScriptStep => ({
      type: "say",
      id: "r",
      pieces: [text],
      unfinished: true,
    });
    const thought = { type: "work", id: "t", kind: "thinking", title: "Thinking" } as const;
    const { engine, taskId } = ada([
      [say("A"), { ...thought, detail: "X" }, HOLD, say("AB"), { ...thought, detail: "XY" }, HOLD],
    ]);
    send(engine, taskId, "Go");
    await settled();
    const now = engine.clock.now;
    engine.clock.now = () => now() + shift;
    engine.clock.advance(500);
    await goOn(engine);
    engine.clock.advance(STREAM_WRITE_MS - 501);
    const before = engine.record.snapshot(taskId);
    expect([before.messages.at(-1)?.text, before.items[0]?.detail]).toEqual(["A", "X"]);
    engine.clock.advance(1);
    const after = killed(engine).record.snapshot(taskId);
    expect([after.messages.at(-1)?.text, after.items[0]?.detail]).toEqual(["AB", "XY"]);
  },
);

it("#5906: an engine that ends with a run's end still waiting never runs the bot again", async () => {
  const { engine, taskId } = ada([[HOLD, ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  fill(engine, reports);
  await goOn(engine);
  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([["person", "Start", "stopped"]]);
});

/** An engine as it is started, at `home`, with a bot that plays `turns`; and its person's calls. */
async function started(home: string, turns: ScriptStep[][]) {
  const clock = manualClock();
  const held: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => held.push(resolve));
  const agent = new ScriptedAgent({ turns, clock: { sleep } });
  const agents = new Map([["codex", agent]]);
  const engine = await startEngine({ home, ownerSecret: SECRET, agents, env: {}, clock });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const answered = async (kind: string, payload: Record<string, unknown>) => {
    const id = randomUUID();
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id) return frame;
    }
  };
  const command = async (kind: string, payload: Record<string, unknown>) => {
    const frame = await answered(kind, payload);
    expect(frame).toMatchObject({ ok: true });
    return (frame.made as string[])[0]!;
  };
  /** The chat's one run, as an app that opens it is told. */
  const turnOf = async (taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "task.snapshot") return (frame.turns as { id: string }[])[0]!.id;
    }
  };
  return { engine, agent, held, clock, answered, command, turnOf };
}

/** What the record at `home` holds of a chat, read once its engine has closed. */
function kept(home: string, taskId: string) {
  const record = testRecord(join(home, "record.sqlite"));
  const { messages, turns } = record.snapshot(taskId);
  record.close();
  return {
    messages: messages.map(({ role, text, status }) => [role, text, status]),
    turns: turns.map(({ status, failureKind }) => [status, failureKind]),
  };
}

it.each([
  [
    "there is room as it closes",
    true,
    { reply: ["bot", "The first half and the second.", "whole"], turn: ["finished", null] },
  ],
  [
    "the disk is full to the end",
    false,
    { reply: ["bot", "The first half", "whole"], turn: ["stopped", "engine-restarted"] },
  ],
] as const)(
  "#5906: the engine's own close and a second start, when %s, never run the bot again",
  async (_, hasRoom, { reply, turn }) => {
    const home = join(tempDir("full-disk-"), "home");
    const say: ScriptStep = { type: "say", pieces: ["The first half", " and the second."] };
    const first = await started(home, [[HOLD, say]]);
    const botId = await first.command("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    // Its folder is made first.
    await settled();
    const taskId = await first.command("task.create", { botId, title: "Work" });
    await first.command("message.send", { taskId, text: "Start" });
    await vi.waitFor(() => expect(first.held).toHaveLength(1));
    let pieces = 0;
    const room = refuse(
      (command) => reports(command) && (command?.kind !== "turn.message" || ++pieces > 1),
    );
    first.held.shift()!();
    await settled();
    if (hasRoom) room();
    await first.engine.close();
    room();
    const next = await started(home, [SAID]);
    await settled();
    await next.engine.close();
    expect(next.agent.prompts).toEqual([]);
    expect(kept(home, taskId)).toEqual({
      messages: [["person", "Start", expect.anything()], reply],
      turns: [turn],
    });
  },
);

/** An engine at a new home whose bot plays `turns`, and a chat with it; its person sends "Start". */
async function asked(turns: ScriptStep[][], refuses?: (command: Command | undefined) => boolean) {
  const home = join(tempDir("full-disk-"), "home");
  const app = await started(home, turns);
  const botId = await app.command("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  // Its folder is made first.
  await settled();
  const taskId = await app.command("task.create", { botId, title: "Work" });
  let room = refuses && refuse(refuses);
  await app.command("message.send", { taskId, text: "Start" });
  await settled();
  const turnId = await app.turnOf(taskId);
  /** From now on nothing a command writes goes through. */
  const fillUp = () => {
    room?.();
    room = refuse((command) => command !== undefined);
  };
  const again = async () => {
    app.clock.advance(WRITE_AGAIN_MS);
    await settled();
  };
  return { ...app, home, taskId, turnId, fillUp, makeRoom: () => room?.(), again };
}

/** What a Stop is answered that reached its bot and isn't saved. */
const UNCONFIRMED = { ok: false, kind: "unconfirmed", reason: ENGINE_UNCONFIRMED };

it("#5906: a Stop while nothing can be written stops the bot at once, and the chat says so once there is room", async () => {
  const more: ScriptStep = { type: "work", id: "w-1", kind: "command", title: "rm notes" };
  const app = await asked([[HOLD, more, ...SAID]]);
  expect(app.held).toHaveLength(1);
  app.fillUp();
  // Nothing of it is saved, so the app is never told that it is done (#8691).
  expect(await app.answered("turn.stop", { turnId: app.turnId })).toMatchObject(UNCONFIRMED);
  app.held.shift()!();
  await settled();
  await app.again();
  app.makeRoom();
  await app.again();
  await app.engine.close();
  expect(app.agent.prompts).toHaveLength(1);
  // Nothing it would have done after the Stop.
  expect(kept(app.home, app.taskId)).toEqual({
    messages: [["person", "Start", expect.anything()]],
    turns: [["stopped", null]],
  });
});

it.each([
  // Still queued: its message stays all the same (#6218).
  ["to begin", ["turn.begin"], { roles: ["person"], turns: [["stopped", null]] }],
  // Begun, and neither given to its bot nor queued again.
  [
    "to be given its message",
    ["turn.hand", "turn.requeue"],
    { roles: ["person"], turns: [["stopped", null]] },
  ],
])(
  "#5906: a Stop of a run that waits for room %s means that it never starts",
  async (_, kinds, { roles, turns }) => {
    const app = await asked([SAID, SAID], (command) => kinds.includes(command?.kind ?? ""));
    app.fillUp();
    expect(await app.answered("turn.stop", { turnId: app.turnId })).toMatchObject(UNCONFIRMED);
    await app.again();
    app.makeRoom();
    for (let second = 0; second < 4; second += 1) await app.again();
    await app.engine.close();
    expect(app.agent.prompts).toEqual([]);
    const now = kept(app.home, app.taskId);
    expect(now.messages.map(([role]) => role)).toEqual(roles);
    expect(now.turns).toEqual(turns);
  },
);

it("#8691: a Stop that a restart loses before it is saved is never answered as done, and pressed again with room it is", async () => {
  const app = await asked([[HOLD, ...SAID]], ({ kind } = {} as Command) =>
    ["turn.hand", "turn.requeue"].includes(kind),
  );
  app.fillUp();
  const { turnId } = app;
  for (let press = 0; press < 2; press += 1)
    expect(await app.answered("turn.stop", { turnId })).toMatchObject(UNCONFIRMED);
  await app.engine.close();
  app.makeRoom();
  expect(app.agent.prompts).toEqual([]);

  // Its message still waited for the bot, which is given it now.
  const next = await started(app.home, [[HOLD, ...SAID]]);
  await vi.waitFor(() => expect(next.held).toHaveLength(1));
  expect(next.agent.prompts).toHaveLength(1);
  expect(await next.answered("turn.stop", { turnId })).toMatchObject({ ok: true, committed: true });
  await next.engine.close();
  expect(kept(app.home, app.taskId).turns).toEqual([["stopped", null]]);
});

it("#5906: the tries end with a deleted chat, and with the engine's close", async () => {
  for (const end of ["delete", "close"]) {
    const app = await asked([[HOLD, ...SAID]]);
    let tries = 0;
    const room = refuse((command) => reports(command) && ++tries > 0);
    app.held.shift()!();
    await settled();
    await app.again();
    expect(tries).toBeGreaterThan(0);
    if (end === "delete") await app.command("task.delete", { taskId: app.taskId });
    else await app.engine.close();
    tries = 0;
    for (let second = 0; second < 3; second += 1) await app.again();
    expect(tries).toBe(0);
    room();
  }
});

/** The run a chat last started. */
const lastTurn = (engine: Engine, taskId: string) => engine.record.snapshot(taskId).turns.at(-1)!;

/** Ada's run asks June with `message_bot`, in a chat of June's own. */
function askJune(engine: Engine, taskId: string) {
  const startedBy = {
    botId: "bot-1",
    taskId,
    turnId: lastTurn(engine, taskId).id,
    tool: "message_bot",
  };
  const made = engine.person("task.start", { botId: "bot-2", text: "Look around", startedBy });
  return String(made.events[0]!.taskId);
}

async function juneAsks(engine: Engine, taskId: string) {
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const helper = askJune(engine, taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(2));
  engine.held[1]!();
  await vi.waitFor(() => expect(chat(engine, helper).requests).toEqual(["open"]));
  return helper;
}

it("#8331: the limit interrupts once with a full disk and leaves an ordinary chat's helper alone", async () => {
  const { engine, taskId } = ada([[HOLD, ask("approval")]]);
  engine.person("settings.set", { turnLimitMinutes: 1 });
  send(engine, taskId, "Go");
  const helper = await juneAsks(engine, taskId);
  const slow = Promise.withResolvers<void>();
  engine.program.stop = () => slow.promise;
  const room = fill(engine, (command) => command?.kind === "turn.limit");
  engine.clock.work(65_000);
  await settled();
  expect(engine.program.stopped).toEqual([1]);
  room();
  await again(engine);
  expect(lastTurn(engine, taskId)).toMatchObject({ status: "running", stopReason: "limit" });
  expect(engine.program.stopped).toEqual([1]);
  slow.resolve();
  await settled();
  expect(lastTurn(engine, taskId)).toMatchObject({ status: "stopped", stopReason: "limit" });
  expect(chat(engine, helper).requests).toEqual(["open"]);
});

it("#8331: a routine's limit stops its blocked helper with a full disk and records the reason once", async () => {
  const { engine } = ada([[HOLD, ask("approval")]]);
  engine.person("settings.set", { turnLimitMinutes: 1 });
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const routine = { botId: "bot-1", name: "Morning", text: "Plan.", schedule };
  const checkInId = engine.person("checkin.create", routine).receipt.made[0];
  const ran = engine.person("checkin.run", { checkInId });
  const taskId = String(ran.events.find((event) => event.kind === "message.sent")!.taskId);
  const helper = await juneAsks(engine, taskId);
  const room = fill(engine, (command) => command?.kind === "turn.limit");
  engine.clock.work(65_000);
  await settled();
  expect(engine.program.stopped.toSorted()).toEqual([1, 2]);
  expect(lastTurn(engine, helper).status).toBe("running");
  room();
  await again(engine, 2);
  expect(lastTurn(engine, taskId)).toMatchObject({
    status: "stopped",
    stopReason: "limit",
    handoffs: [{ taskId: helper, stop: "stopped" }],
  });
  expect(lastTurn(engine, helper)).toMatchObject({ status: "stopped", stopReason: null });
  expect(chat(engine, helper).requests).toEqual(["closed"]);
  expect(
    engine.record.eventsAfter(0).filter((event) => event.kind === "turn.stopping"),
  ).toMatchObject([
    { taskId, payload: { reason: "limit" } },
    { taskId: helper, payload: { stoppedFrom: lastTurn(engine, taskId).id } },
  ]);
  expect(engine.program.stopped.toSorted()).toEqual([1, 2]);
});

it("#8331: a run that finishes before its interrupt and the next write keeps its own end", async () => {
  const { engine, taskId } = ada([[HOLD, ...SAID]]);
  engine.person("settings.set", { turnLimitMinutes: 1 });
  send(engine, taskId, "Go");
  await settled();
  const slow = Promise.withResolvers<void>();
  engine.program.stop = () => slow.promise;
  const room = fill(engine, (command) => command?.kind === "turn.limit");
  engine.clock.work(65_000);
  expect(engine.program.stopped).toEqual([1]);
  await goOn(engine);
  slow.resolve();
  room();
  await again(engine);
  expect(lastTurn(engine, taskId)).toMatchObject({ status: "finished", stopReason: null });
  expect(engine.program.stopped).toEqual([1]);
});

it("#8331: a kill before the limit can be written leaves the interrupted run stopped on restart", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  engine.person("settings.set", { turnLimitMinutes: 1 });
  send(engine, taskId, "Go");
  await settled();
  fill(engine, reports);
  engine.clock.work(65_000);
  await settled();
  expect(engine.program.stopped).toEqual([1]);
  const next = killed(engine);
  await settled();
  expect(lastTurn(next, taskId)).toMatchObject({
    status: "stopped",
    stopReason: null,
    failureKind: "engine-restarted",
  });
  expect(next.agent.prompts).toEqual([]);
});

/** A person's Stop, as the server takes it: written, or refused by the record and given here. */
function pressStop(engine: Engine, taskId: string, from?: From) {
  const payload = { turnId: lastTurn(engine, taskId).id };
  const at = engine.clock.now();
  const command = { id: randomUUID(), kind: "turn.stop", payload, at, ...(from && { from }) };
  try {
    engine.record.commit(command);
  } catch {
    expect(engine.runner.stopUnsaved(command)).toBe(true);
  }
}

it.each([
  ["The owner", "kit"],
  ["kit", "The owner"],
] as const)(
  "#6218: %s stops a run while the disk is full and %s after them: the chat says the first did",
  async (first, second) => {
    const from: Record<typeof first, From> = {
      "The owner": { allowed: "owner", owner: true },
      kit: { allowed: "manage", owner: false, person: "kit" },
    };
    const { engine, taskId } = ada([[HOLD]]);
    const db = new DatabaseSync(engine.path);
    addPerson(db, "kit", "manager");
    db.close();
    send(engine, taskId, "Start");
    await vi.waitFor(() => expect(engine.held).toHaveLength(1));
    const room = fill(engine, (command) => command !== undefined);
    for (const who of [first, second]) pressStop(engine, taskId, from[who]);
    await settled();
    expect(engine.program.stopped).toEqual([1]);
    room();
    await again(engine, 2);
    expect(chat(engine, taskId).messages).toEqual([
      ["person", "Start", "stopped"],
      ["system", `${first} stopped this.`, undefined],
    ]);
  },
);

/** Ada stopped while June works for her: what each chat is told of it from then on. */
async function stoppedWithJune(disk: "has room" | "is full" | "has room as they stop") {
  const says: ScriptStep = { type: "say", pieces: ["I look."] };
  // Each bot's first run plays it: Ada stays at the first pause.
  const { engine, taskId } = ada([[HOLD, says, HOLD, ...SAID]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const asked = askJune(engine, taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(2));
  const room = disk === "has room" ? undefined : fill(engine, (command) => command !== undefined);
  // What June says waits before the Stop does, so her chat is the first to be written.
  engine.held[1]!();
  await vi.waitFor(() => expect(engine.held).toHaveLength(3));
  const told: [string, string][] = [];
  engine.record.subscribe((event) => {
    if (event.kind === "bot.message") return;
    told.push([event.taskId === asked ? "June" : "Ada", event.kind]);
  });
  const slow = Promise.withResolvers<void>();
  if (disk === "has room as they stop") engine.program.stop = () => slow.promise;
  pressStop(engine, taskId);
  await settled();
  // Both at once, the disk full or not.
  expect(engine.program.stopped.toSorted()).toEqual([1, 2]);
  if (disk === "has room as they stop") {
    room?.();
    await again(engine);
    expect(told).toContainEqual(["June", "turn.stopping"]);
    expect(lastTurn(engine, asked).status).toBe("running");
    slow.resolve();
  }
  await settled();
  room?.();
  await again(engine, 2);
  const of = (name: string) => told.filter(([who]) => who === name).map(([, kind]) => kind);
  return {
    stopped: engine.program.stopped.toSorted(),
    told: { Ada: of("Ada"), June: of("June") },
    chats: [chat(engine, taskId), chat(engine, asked)],
    asked: lastTurn(engine, taskId).handoffs?.map(({ botId, stop }) => [botId, stop]),
  };
}

it.each(["is full", "has room as they stop"] as const)(
  "#5957: a Stop when the disk %s stops the bot that was asked for help at once too, and says of it what any Stop says, once",
  async (disk) => {
    const usual = await stoppedWithJune("has room");
    expect(usual.asked).toEqual([["bot-2", "stopped"]]);
    expect(usual.chats.map(({ messages }) => messages)).toEqual([
      [["person", "Start", "stopped"]],
      [
        ["person", "Look around", "stopped"],
        ["bot", "I look.", undefined],
      ],
    ]);
    expect(await stoppedWithJune(disk)).toEqual(usual);
  },
);

it("#5957: a bot asked for help whose run waits for room never starts once the run that asked is stopped", async () => {
  const { engine, taskId } = ada([[HOLD], SAID]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  let full = false;
  const room = fill(engine, ({ kind } = {} as Command) => (full ? !!kind : kind === "turn.begin"));
  const asked = askJune(engine, taskId);
  await settled();
  full = true;
  pressStop(engine, taskId);
  await again(engine);
  room();
  await again(engine, 4);
  expect(engine.agent.prompts).toHaveLength(1);
  expect(chat(engine, asked)).toEqual({ messages: [], requests: [] });
  expect(lastTurn(engine, taskId).handoffs).toMatchObject([{ botId: "bot-2", stop: "cancelled" }]);
});

it("#5957: a Stop that couldn't be written leaves the asked bot's other runs alone, and those begun after it", async () => {
  const { engine, taskId } = ada([
    [HOLD, ...SAID],
    [HOLD, ...SAID],
  ]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // June answered Ada there, and works for the person now.
  const answered = askJune(engine, taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(2));
  engine.held[1]!();
  await vi.waitFor(() => expect(chat(engine, answered).messages.at(-1)?.[1]).toBe("Done."));
  send(engine, answered, "And this");
  await vi.waitFor(() => expect(engine.held).toHaveLength(3));
  const own = String(
    engine.person("task.create", { botId: "bot-2", title: "Own" }).events[0]!.taskId,
  );
  send(engine, own, "Something else");
  await vi.waitFor(() => expect(engine.held).toHaveLength(4));
  const helps = askJune(engine, taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(5));
  const stopped = lastTurn(engine, helps).id;

  const room = fill(engine, (command) => reports(command) || command?.kind === "turn.stop");
  pressStop(engine, taskId);
  await settled();
  // Written, and begun only once the Stop is.
  send(engine, helps, "Now this");
  await again(engine);
  room();
  await again(engine, 3);
  await vi.waitFor(() => expect(engine.held).toHaveLength(6));
  engine.held[5]!();
  await vi.waitFor(() => expect(chat(engine, helps).messages.at(-1)?.[1]).toBe("Done."));
  const turns = engine.record.snapshot(helps).turns;
  expect(turns.map(({ id, status }) => [id === stopped, status])).toEqual([
    [true, "stopped"],
    [false, "finished"],
  ]);
  expect([answered, own].map((each) => lastTurn(engine, each).status)).toEqual([
    "running",
    "running",
  ]);
});
