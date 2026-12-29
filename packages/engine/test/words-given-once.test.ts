// What a start does with words the last engine was giving a bot when it ended without writing down
// how that went, as on a full disk: they are given once, and the person decides about the rest.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, UnansweredError, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live, MAX_ATTEMPTS, type Command } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const HOLD: ScriptStep = { type: "pause", ms: 1 };
const SAID: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const ask = (kind: "question" | "approval"): ScriptStep => ({
  type: "ask",
  id: "ask-1",
  kind,
  prompt: "Which one?",
  options: kind === "approval" ? [{ id: "allow_once", label: "Allow" }] : [],
});
const maybe = (what: string, { bot = "Ada", who = bot }: { bot?: string; who?: string } = {}) =>
  `Clawtrate restarted before it could tell whether ${bot} got ${what}. ` +
  `Check what ${who} did before you send it again.`;

/** An engine on the record at `path`, whose bot plays `turns`. */
function start(path: string, turns: ScriptStep[][]) {
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => held.push(resolve));
  const agent = new ScriptedAgent({ turns, clock: { sleep }, capabilities: { canSteer: true } });
  /** What the bot's program is asked to take into a running turn: the test may hold or refuse it. */
  const program = {
    steered: [] as string[],
    answered: [] as unknown[],
    steer: undefined as (() => Promise<void>) | undefined,
  };
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    const steer = session.steerTurn.bind(session);
    const respond = session.respond.bind(session);
    session.steerTurn = async (given) => {
      program.steered.push(given.text);
      await program.steer?.();
      return steer(given);
    };
    session.respond = (given) => (program.answered.push(given.answer), respond(given));
    return session;
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    // The bots are on Codex's own subscription in the record, so that is where their runs start.
    resolveBot: async () => ({
      ...{ folder: "/bots/ada", agent: "scripted", subscription: "codex" },
      instructions: "Be brief.",
    }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: () => new Promise<void>(() => {}),
  });
  const close = async () => {
    await runner.close();
    await worker.stop();
  };
  onTestFinished(close);
  const person = (kind: string, payload: Record<string, unknown>) => {
    const made = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    if (made.receipt.error) throw new Error(made.receipt.error);
    return made;
  };
  return { path, record, clock, agent, program, held, person, close };
}
type Engine = ReturnType<typeof start>;

const send = (engine: Engine, taskId: string, text: string) =>
  engine.person("message.send", { taskId, text });

/** The bots Ada and June, and a chat with Ada. */
function ada(turns: ScriptStep[][]) {
  const engine = start(recordPath(), turns);
  const db = new DatabaseSync(engine.path);
  db.exec(`UPDATE bots SET name = 'Ada';
    INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'June', 'null', 'codex', 'full', 0, 'ready')`);
  db.close();
  const made = engine.person("task.create", { botId: "bot-1", title: "Work" });
  return { engine, taskId: String(made.events[0]!.taskId) };
}

/**
 * The disk fills up: from now on the record refuses each write `refuses` picks, as SQLite refuses
 * one, as its transaction commits. A write of the worker's own has no command.
 */
function fill(engine: Engine, refuses: (command: Command | undefined) => boolean) {
  const exec = DatabaseSync.prototype.exec;
  const commit = engine.record.commit.bind(engine.record);
  let command: Command | undefined;
  let writes = false;
  engine.record.commit = (next) => {
    command = next;
    try {
      return commit(next);
    } finally {
      command = undefined;
    }
  };
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql.startsWith("BEGIN")) writes = sql === "BEGIN IMMEDIATE";
    if (sql === "COMMIT" && writes && refuses(command))
      throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    return exec.call(this, sql);
  });
  onTestFinished(() => void spy.mockRestore());
  return () => void spy.mockRestore();
}
/** The worker takes its next work, and nothing it writes after that goes through. */
const outcomeRefused = () => {
  let own = 0;
  return (command: Command | undefined) => command === undefined && ++own > 1;
};

/** The engine killed now and started again, with room, on what the disk holds, after `sql` on it. */
function killed(engine: Engine, turns: ScriptStep[][] = [SAID, SAID], sql?: string) {
  const path = recordPath();
  for (const end of ["", "-wal"])
    if (existsSync(engine.path + end)) copyFileSync(engine.path + end, path + end);
  vi.restoreAllMocks();
  if (sql !== undefined) {
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
  }
  return start(path, turns);
}

/** Long enough for what the engine has to do to be done: nothing here waits for a clock. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 60));

/** The chat as the record has it: each message with how the run it started ended. */
function chat(engine: Engine, taskId: string) {
  const { messages, turns, requests } = engine.record.snapshot(taskId);
  return {
    messages: messages.map((message) => {
      const own = turns.find((turn) => turn.messageId === message.id);
      return [message.role, message.text, own?.failureMessage ?? own?.status];
    }),
    requests: requests.map(({ status }) => status),
  };
}
const lines = (engine: Engine, taskId: string) =>
  engine.record
    .snapshot(taskId)
    .turns.map((turn) => turn.failureMessage)
    .filter((line) => line?.includes("could tell"));

it("#5957: a message a bot may have got isn't given to it again after a restart, and the person can send it again", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toEqual(["Also this"]));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([
    ["person", "Start", "stopped"],
    ["person", "Also this", maybe("this")],
  ]);
  // Each app shows the reason of such a run as it stands.
  expect(next.record.snapshot(taskId).turns.at(-1)).toMatchObject({
    failureKind: "other",
    failureDetail: maybe("this"),
  });

  // A further start says no more of it.
  const third = killed(next);
  await settled();
  expect(third.agent.prompts).toEqual([]);
  expect(chat(third, taskId)).toEqual(chat(next, taskId));

  send(third, taskId, "Also this");
  await vi.waitFor(() => expect(chat(third, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(third.agent.prompts).toHaveLength(1);
});

it("#5957: an answer a bot may have got isn't given to it again after a restart, and the person can answer again", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  const words = 'Answer to "Which one?": The red one';
  expect(chat(next, taskId)).toEqual({
    messages: [
      ["person", "Start", "stopped"],
      ["person", words, maybe("your answer")],
    ],
    requests: ["answered"],
  });

  send(next, taskId, words);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
});

it("#5957: in a chat with several bots, the bot that may have got a message is named", async () => {
  const { engine } = ada([[HOLD], [HOLD]]);
  const made = engine.person("botTeam.create", {
    name: "House",
    goal: "Find a flat.",
    leadBotId: "bot-1",
    members: [
      { botId: "bot-1", role: "" },
      { botId: "bot-2", role: "Looks around" },
    ],
  });
  const [chatId] = engine.person("botTeam.chat", { teamId: made.receipt.made[0] }).receipt.made;
  send(engine, chatId!, "Find a flat");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const [lead] = engine.record.snapshot(chatId!).turns;
  const startedBy = { botId: "bot-1", taskId: chatId, turnId: lead!.id, tool: "message_bot" };
  const asked = engine.person("task.start", { botId: "bot-2", text: "Look around", startedBy });
  const taskId = String(asked.events[0]!.taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(2));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Near the park");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(lines(next, taskId)).toEqual([maybe("this", { bot: "June" })]);
});

it("#5957: a routine's run isn't run again after a restart, and words sent into it name the routine", async () => {
  const { engine } = ada([[HOLD]]);
  const made = engine.person("checkin.create", {
    botId: "bot-1",
    name: "Review",
    text: "Look at the reviews",
    schedule: { kind: "once", at: 99_000_000 },
  });
  const { id } = made.events[0]!.payload.checkIn as { id: string };
  const taskId = String(engine.person("checkin.run", { checkInId: id }).events[0]!.taskId);
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  fill(engine, outcomeRefused());
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([
    ["person", "Look at the reviews", "stopped"],
    ["person", "Also this", maybe("this", { who: "this routine" })],
  ]);
});

it("#5957: a message the record shows was never given goes out after a restart", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // The worker can't even take it: the program is given nothing.
  fill(engine, (command) => command === undefined);
  send(engine, taskId, "Not taken");
  await settled();
  expect(engine.program.steered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(next.agent.prompts[0]).toContain("Not taken");
  expect(lines(next, taskId)).toEqual([]);
});

it("#5957: an answer the record shows was never given goes out after a restart", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, (command) => command === undefined);
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await settled();
  expect(engine.program.answered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(next.agent.prompts[0]).toContain("The red one");
  expect(lines(next, taskId)).toEqual([]);
});

it("#5957: a message whose note that it is being given is refused isn't given, and goes out after a restart", async () => {
  const { engine, taskId } = ada([[HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  // Neither that note nor anything the engine writes after it goes through.
  const later = outcomeRefused();
  const notes = new Set(["message.hand", "message.requeue"]);
  fill(engine, (command) => notes.has(command?.kind ?? "") || later(command));
  send(engine, taskId, "Not given");
  await settled();
  expect(engine.program.steered).toEqual([]);

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).messages.at(-1)?.[1]).toBe("Done."));
  expect(next.agent.prompts).toHaveLength(1);
  expect(lines(next, taskId)).toEqual([]);
});

it("#6093: an ordinary close and start, as for an update, gives nothing again that the program had not answered", async () => {
  const { engine, taskId } = ada([[ask("question"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  engine.person("request.answer", { turnId, requestId, answer: { text: "The red one" } });
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  send(engine, taskId, "Also this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(1));
  // One more, on its way to the program as the engine closes, which never answers it.
  let fail = (_: Error) => {};
  engine.program.steer = () => new Promise((_, reject) => (fail = reject));
  send(engine, taskId, "And this");
  await vi.waitFor(() => expect(engine.program.steered).toHaveLength(2));
  const closing = engine.close();
  fail(new UnansweredError("the session closed"));
  await closing;

  const next = killed(engine);
  await settled();
  expect(next.agent.prompts).toEqual([]);
  const { messages } = chat(next, taskId);
  expect(messages.at(-1)).toEqual(["person", "And this", maybe("this")]);
});

it("#5957: an approval nothing shows a bot got is closed after a restart, and is no yes", async () => {
  const { engine, taskId } = ada([[ask("approval"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(engine);
  await vi.waitFor(() => expect(chat(next, taskId).requests).toEqual(["closed"]));
  await settled();
  expect(next.program.answered).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
  expect(chat(next, taskId).messages).toEqual([["person", "Start", "stopped"]]);
});

it("#6125: an approval the engine was killed over at its last try is closed after a restart too, and is no yes", async () => {
  const { engine, taskId } = ada([[ask("approval"), HOLD]]);
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(chat(engine, taskId).requests).toEqual(["open"]));
  const { turnId, id: requestId } = engine.record.snapshot(taskId).requests[0]!;
  fill(engine, outcomeRefused());
  engine.person("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
  await vi.waitFor(() => expect(engine.program.answered).toHaveLength(1));
  await settled();

  const next = killed(
    engine,
    [SAID],
    `UPDATE effects SET attempt_count = ${MAX_ATTEMPTS} WHERE kind = 'request.respond'`,
  );
  await vi.waitFor(() => expect(chat(next, taskId).requests).toEqual(["closed"]));
  await settled();
  expect(next.program.answered).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
});

/** Ada hands its whole job to a new chat after it spoke; the disk refuses what `refuses` picks. */
async function handedOver(refuses: (command: Command | undefined) => boolean) {
  const words: ScriptStep = { type: "say", pieces: ["I pass this on,", " but look out."] };
  const { engine, taskId } = ada([[words, HOLD], [HOLD]]);
  let full = false;
  fill(engine, (command) => (full && command?.kind === "turn.end") || refuses(command));
  send(engine, taskId, "Do it all");
  await vi.waitFor(() => expect(engine.held).toHaveLength(1));
  const turnId = engine.record.snapshot(taskId).turns[0]!.id;
  full = true;
  const startedBy = { botId: "bot-1", taskId, turnId, tool: "start_task" };
  engine.person("task.start", { botId: "bot-1", text: "All of it", startedBy, handoff: "task" });
  await settled();
  const next = killed(engine, [[], []]);
  await settled();
  const { messages, turns } = next.record.snapshot(taskId);
  expect(turns[0]?.status).toBe("finished");
  return messages.filter(({ role }) => role !== "person").map(({ role, text }) => [role, text]);
}

it("#5957: a reply whose end was never saved says so once its job was handed to a new chat", async () => {
  const whole = (command: Command | undefined) =>
    command?.kind === "turn.message" && command.payload.whole === true;
  const said = await handedOver(whole);
  expect(said[0]?.[0]).toBe("bot");
  expect(said.slice(1)).toEqual([["system", "The end of this reply may be missing."]]);
});

it("#5957: a reply saved whole stands alone once its job was handed to a new chat", async () => {
  expect(await handedOver(() => false)).toEqual([["bot", "I pass this on, but look out."]]);
});

it("#5957: a question never saved doesn't open in a chat the person settled, also after they open it again", async () => {
  const { engine, taskId } = ada([[ask("question")]]);
  const asked: Command[] = [];
  const room = fill(engine, (command) => {
    if (command?.kind !== "turn.request") return false;
    asked.push(command);
    return true;
  });
  send(engine, taskId, "Start");
  await vi.waitFor(() => expect(asked).not.toEqual([]));
  engine.person("task.archive", { taskId, stop: true });
  room();
  for (let second = 0; second < 5; second++) {
    engine.clock.advance(1000);
    await settled();
  }
  expect(chat(engine, taskId)).toEqual({
    messages: [["person", "Start", "stopped"]],
    requests: [],
  });
  engine.person("task.restore", { taskId });
  await settled();
  expect(chat(engine, taskId).requests).toEqual([]);
});
