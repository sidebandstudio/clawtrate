// What a run reports while the record can't take it, as on a full disk, waits until it can, and the
// bot is never run a second time for it.
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  NOT_SAVED_LINE,
  SAVED_AT_ONCE,
  UNSAVED_MAX_BYTES,
  WRITE_AGAIN_MS,
} from "../src/turns/runner.ts";
import { startEngine, type Command } from "../src/index.ts";
import { testRecord } from "./helpers.ts";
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
  let ids = 0;
  const command = async (kind: string, payload: Record<string, unknown>) => {
    const id = `c-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "result" || frame.id !== id) continue;
      expect(frame).toMatchObject({ ok: true });
      return (frame.made as string[])[0]!;
    }
  };
  /** The chat's one run, as an app that opens it is told. */
  const turnOf = async (taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "task.snapshot") return (frame.turns as { id: string }[])[0]!.id;
    }
  };
  return { engine, agent, held, clock, command, turnOf };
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

it("#5906: a Stop while nothing can be written stops the bot at once, and the chat says so once there is room", async () => {
  const more: ScriptStep = { type: "work", id: "w-1", kind: "command", title: "rm notes" };
  const app = await asked([[HOLD, more, ...SAID]]);
  expect(app.held).toHaveLength(1);
  app.fillUp();
  // Taken, so the app says nothing of a Stop that failed.
  await app.command("turn.stop", { turnId: app.turnId });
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
  // Still queued: a Stop takes such a message back, as on any day.
  ["to begin", ["turn.begin"], { roles: [], turns: [] }],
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
    await app.command("turn.stop", { turnId: app.turnId });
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
