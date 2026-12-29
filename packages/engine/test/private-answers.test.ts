// A private answer goes from the person to the bot that waits for it, and nowhere else: what the
// record keeps is what became of it. Made-up answers, a scripted program, and engines that end
// before, during and after the handoff.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { NotTakenError, ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTurnRunner, Live, type Command } from "../src/index.ts";
import { createMachineHub } from "../src/remote.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const MOSS = "stand-in-moss-lantern-417";
const FERN = "stand-in-fern-anchor-862";
const ASKED = "Which word opens the shed?";
const HOLD: ScriptStep = { type: "pause", ms: 1 };
const ask = (id: string, secret = true): ScriptStep => ({
  ...{ type: "ask", id, kind: "question", prompt: ASKED },
  ...(secret && { secret: true as const }),
});

type Given = { requestId: string; answer: unknown };
/** An engine on the record at `path`, whose bots each play `turns`. */
function start(path: string, turns: ScriptStep[][], remote = false) {
  const record = testRecord(path, { newId: randomUUID });
  if (remote) {
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'remote', subscription = 'codex'");
    db.close();
  }
  const clock = manualClock();
  clock.advance(10_000);
  const agent = new ScriptedAgent({
    turns,
    clock: { sleep: () => new Promise<void>(() => {}) },
    capabilities: { canSteer: true },
  });
  /**
   * What the program was handed, by its session, and what ends each one's run. `takes`: how it
   * takes an answer, when not at once.
   */
  const program = {
    given: [] as Given[][],
    end: [] as (() => void)[],
    takes: undefined as ((given: Given) => Promise<readonly string[] | void>) | undefined,
  };
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    const respond = session.respond.bind(session);
    const mine: Given[] = [];
    program.given.push(mine);
    program.end.push(() => void session.interruptTurn());
    session.respond = async (given) => {
      mine.push(given);
      const says = await program.takes?.(given);
      await respond(given);
      return says as never;
    };
    return session;
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    ...(remote && {
      machines: {
        ...createMachineHub({ names: () => [] }),
        linked: () => true,
        adapter: () => agent,
        canAskEveryTimeNow: async () => {},
      },
    }),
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
  // As the engine closes: its worker takes nothing more before the runs end.
  const close = () => {
    void worker.stop();
    return runner.close();
  };
  onTestFinished(close);
  const act = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  return { path, record, clock, agent, program, act, close };
}
type Engine = ReturnType<typeof start>;

/** A chat with `botId` whose bot has asked and waits, with the ids of what it asked. */
async function waiting(engine: Engine, botId = "bot-1", asks = 1) {
  const made = engine.act("task.create", { botId, title: "Shed" });
  const taskId = String(made.events[0]!.taskId);
  engine.act("message.send", { taskId, text: "Start" });
  await vi.waitFor(() =>
    expect(engine.record.snapshot(taskId).requests.length).toBeGreaterThanOrEqual(asks),
  );
  const { turnId } = engine.record.snapshot(taskId).requests[0]!;
  return { taskId, turnId };
}

const twoBots = (path: string) => {
  const db = new DatabaseSync(path);
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'June', 'null', 'codex', 'full', 0, 'ready')`);
  db.close();
};

/** Where the record holds `words`: its tables, by name, and its files as they are on the disk. */
function holding(engine: Pick<Engine, "path">, words: string): string[] {
  const db = new DatabaseSync(engine.path, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => String(name));
    const read = (name: string) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all());
    const files = ["", "-wal", "-shm"].filter(
      (end) => existsSync(engine.path + end) && readFileSync(engine.path + end).includes(words),
    );
    return [
      ...tables.filter((name) => read(name).includes(words)),
      ...files.map((end) => `file${end}`),
    ];
  } finally {
    db.close();
  }
}

/** The disk refuses each write `refuses` picks. A write of the worker's own has no command. */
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

/** The engine killed now, and another started on what the disk holds. */
function killed(engine: Engine, turns: ScriptStep[][] = [[{ type: "say", pieces: ["Hello."] }]]) {
  const path = recordPath();
  for (const end of ["", "-wal"])
    if (existsSync(engine.path + end)) copyFileSync(engine.path + end, path + end);
  vi.restoreAllMocks();
  return start(path, turns);
}
/** Long enough for what the engine has to do to be done: nothing here waits for a clock. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 60));

const asked = (engine: Engine, taskId: string) =>
  engine.record.snapshot(taskId).requests.map(({ status, answer, answeredAt, delivery }) => ({
    ...{ status, answer, delivery, timed: answeredAt !== undefined },
  }));
/** What the chat says, and the runs it has. */
const said = (engine: Engine, taskId: string) => {
  const { messages, turns } = engine.record.snapshot(taskId);
  return { messages: messages.map(({ text }) => text), runs: turns.length };
};
const WAITS = { status: "answered", answer: null, delivery: "sending", timed: true };
const GIVEN = { ...WAITS, delivery: "given" };
const UNSURE = { ...WAITS, delivery: "unsure" };
const LOST = { status: "open", answer: null, delivery: "not-given", timed: false };

it("#6447: two people's private answers to questions with the same id each reach their own bot once and are nowhere in the record", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  twoBots(engine.path);
  const chats = [await waiting(engine), await waiting(engine, "bot-2")];
  const words = [MOSS, FERN];
  for (const [at, { taskId, turnId }] of chats.entries()) {
    const answer = { text: words[at] };
    const result = engine.act("request.answer", { turnId, requestId: "word", answer });
    expect(result.receipt.status).toBe("accepted");
    // Taken, and still in the committing stack: the bot can't have it yet.
    expect(engine.program.given.flat()).toHaveLength(at);
    expect(asked(engine, taskId)).toEqual([WAITS]);
    expect(holding(engine, words[at]!)).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(words[at]);
    await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN]));
  }
  expect(engine.program.given).toEqual([
    [{ requestId: "word", answer: { text: MOSS } }],
    [{ requestId: "word", answer: { text: FERN } }],
  ]);
  for (const { taskId } of chats)
    expect(said(engine, taskId)).toEqual({ messages: ["Start"], runs: 1 });

  const next = killed(engine);
  await settled();
  for (const { taskId } of chats) {
    expect(asked(next, taskId)).toEqual([GIVEN]);
    expect(said(next, taskId)).toEqual({ messages: ["Start"], runs: 1 });
  }
  expect(next.program.given).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
  for (const each of words) expect([...holding(engine, each), ...holding(next, each)]).toEqual([]);
});

it("#6447: an ordinary answer is kept with its question, where the same look finds it", async () => {
  const engine = start(recordPath(), [[ask("word", false), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() => expect(engine.program.given.flat()).toHaveLength(1));
  expect(asked(engine, taskId)).toEqual([
    { status: "answered", answer: { text: MOSS }, delivery: undefined, timed: true },
  ]);
  expect(holding(engine, MOSS)).toEqual(
    expect.arrayContaining(["events", "messages", "requests", "file-wal"]),
  );
});

it("#6447: a private answer the bot was never handed as the engine ended opens its question again, and nothing sends it", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  // The worker can't even take it.
  fill(engine, (command) => command === undefined);
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await settled();
  expect(engine.program.given.flat()).toEqual([]);

  let next = killed(engine);
  for (const _start of ["the first start", "a further one"]) {
    await settled();
    expect(asked(next, taskId)).toEqual([LOST]);
    // Nobody can answer it any more, so nothing counts it as waiting for the person.
    const listed = next.record.shell().tasks.find(({ id }) => id === taskId)!;
    expect(listed).toMatchObject({ status: "stopped", waitingFor: null });
    expect(listed).not.toHaveProperty("asking");
    expect(next.record.view((state) => state.everyOpenRequest())).toEqual([]);
    expect(said(next, taskId)).toEqual({ messages: ["Start"], runs: 1 });
    expect(next.agent.prompts).toEqual([]);
    expect(next.program.given).toEqual([]);
    expect([...holding(engine, MOSS), ...holding(next, MOSS)]).toEqual([]);
    // The program that asked is gone: no answer goes to it, or as a message to another.
    const late = next.act("request.answer", { turnId, requestId: "word", answer: { text: FERN } });
    expect(late.receipt.status).toBe("refused");
    expect(asked(next, taskId)).toEqual([LOST]);
    expect(holding(next, FERN)).toEqual([]);
    next = killed(next);
  }
});

it("#6447: an engine that ends while the bot is slow to take a private answer leaves it closed as one that may not have arrived", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  const slow = Promise.withResolvers<void>();
  engine.program.takes = () => slow.promise;
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() => expect(engine.program.given.flat()).toHaveLength(1));
  await settled();
  // Not said to have arrived while nothing shows it.
  expect(asked(engine, taskId)).toEqual([WAITS]);

  let next = killed(engine);
  for (const _start of ["the first start", "a further one"]) {
    await settled();
    expect(asked(next, taskId)).toEqual([UNSURE]);
    expect(said(next, taskId)).toEqual({ messages: ["Start"], runs: 1 });
    expect(next.agent.prompts).toEqual([]);
    expect(next.program.given).toEqual([]);
    expect([...holding(engine, MOSS), ...holding(next, MOSS)]).toEqual([]);
    next = killed(next);
  }
  // The same answer, with the engine still there: it is said to have arrived once it has.
  slow.resolve();
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN]));
});

it.each([
  ["before the handoff opens its question again", false, LOST],
  ["during the handoff leaves it closed as one that may not have arrived", true, UNSURE],
] as const)(
  "#6447: an engine closed as usual %s, and its next start sends nothing",
  async (_, handing, was) => {
    const engine = start(recordPath(), [[ask("word"), HOLD]]);
    const { taskId, turnId } = await waiting(engine);
    engine.program.takes = () => new Promise<void>(() => {});
    engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
    if (handing) await vi.waitFor(() => expect(engine.program.given.flat()).toHaveLength(1));
    await engine.close();
    await settled();
    expect(engine.program.given.flat()).toHaveLength(handing ? 1 : 0);
    let next = killed(engine);
    for (const _start of ["the first start", "a further one"]) {
      await settled();
      expect(asked(next, taskId)).toEqual([was]);
      expect(said(next, taskId)).toEqual({ messages: ["Start"], runs: 1 });
      expect([next.program.given, next.agent.prompts]).toEqual([[], []]);
      expect([...holding(engine, MOSS), ...holding(next, MOSS)]).toEqual([]);
      next = killed(next);
    }
  },
);

it("#6447: a private answer the bot took is uncertain until that is written, and is never handed over again", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  twoBots(engine.path);
  const { taskId, turnId } = await waiting(engine);
  const room = fill(engine, (command) => command?.kind === "request.delivered");
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() => expect(engine.program.given.flat()).toHaveLength(1));
  await settled();
  expect(asked(engine, taskId)).toEqual([WAITS]);

  const ended = recordPath();
  for (const end of ["", "-wal"]) copyFileSync(engine.path + end, ended + end);
  // With room again the same engine writes what it knows, and gives nothing twice.
  room();
  engine.clock.advance(5000);
  await waiting(engine, "bot-2");
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN]));
  expect(engine.program.given.flat()).toHaveLength(1);
  expect(holding(engine, MOSS)).toEqual([]);

  // An engine that ended before it could write it can't say.
  const next = start(ended, []);
  await settled();
  expect(asked(next, taskId)).toEqual([UNSURE]);
  expect(next.program.given).toEqual([]);
  expect(next.agent.prompts).toEqual([]);
  expect(holding(next, MOSS)).toEqual([]);
});

it("#6447: a private answer whose handoff fails may have arrived, and starts no message or run", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  engine.program.takes = () => Promise.reject(new Error("The pipe closed."));
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([UNSURE]));
  expect(engine.program.given.flat()).toHaveLength(1);
  expect(said(engine, taskId)).toEqual({ messages: ["Start"], runs: 1 });
  expect(holding(engine, MOSS)).toEqual([]);
});

it("#6447: a private answer whose run ended before the handoff is never said to have arrived, and starts no run", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  twoBots(engine.path);
  const { taskId, turnId } = await waiting(engine);
  const room = fill(engine, (command) => command === undefined);
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await settled();
  engine.program.end[0]!();
  await vi.waitFor(() =>
    expect(engine.record.snapshot(taskId).turns.map(({ status }) => status)).toEqual(["stopped"]),
  );
  room();
  await waiting(engine, "bot-2");
  await vi.waitFor(() =>
    expect(asked(engine, taskId)).toEqual([{ ...WAITS, delivery: "not-given" }]),
  );
  expect(said(engine, taskId)).toEqual({
    messages: ["Start", "The answer didn't reach Bot. Bot has to ask the question again."],
    runs: 1,
  });
  expect(engine.program.given.flat()).toEqual([]);
  expect(holding(engine, MOSS)).toEqual([]);
});

it("#6447: of private questions a bot asked together, none has arrived until the bot has them all", async () => {
  // As Codex takes them: its reply goes once every part has its answer.
  const together = async ({ requestId }: Given) =>
    requestId === "first" ? [] : ["first", "second"];
  const turns = [[ask("first"), ask("second"), HOLD]];
  const engine = start(recordPath(), turns);
  engine.program.takes = together;
  const { taskId, turnId } = await waiting(engine);
  engine.act("request.answer", { turnId, requestId: "first", answer: { text: MOSS } });
  await vi.waitFor(() => expect(asked(engine, taskId)).toHaveLength(2));
  await settled();
  expect(asked(engine, taskId)[0]).toEqual(WAITS);

  // Ended here, the bot never had the first: it is asked for again.
  const next = killed(engine);
  await settled();
  expect(asked(next, taskId)[0]).toEqual(LOST);
  expect(next.program.given).toEqual([]);
  expect(holding(next, MOSS)).toEqual([]);

  engine.act("request.answer", { turnId, requestId: "second", answer: { text: FERN } });
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN, GIVEN]));
  expect(engine.program.given).toEqual([
    [
      { requestId: "first", answer: { text: MOSS } },
      { requestId: "second", answer: { text: FERN } },
    ],
  ]);
  for (const each of [MOSS, FERN]) expect(holding(engine, each)).toEqual([]);

  const earlier = start(recordPath(), turns, true);
  const chat = await waiting(earlier);
  earlier.act("request.answer", {
    turnId: chat.turnId,
    requestId: "first",
    answer: { text: MOSS },
  });
  await vi.waitFor(() => expect(asked(earlier, chat.taskId)[0]).toEqual(UNSURE));
  expect(earlier.program.given.flat()).toHaveLength(1);
  expect(holding(earlier, MOSS)).toEqual([]);
});

const refuses = () => Promise.reject(new NotTakenError("The program still waits for it."));

it("#6447: a private answer the bot never took, while it still asks, opens its question again for a fresh answer", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  twoBots(engine.path);
  const [{ taskId, turnId }, other] = [await waiting(engine), await waiting(engine, "bot-2")];
  engine.program.takes = refuses;
  const payload = { turnId, requestId: "word", answer: { text: MOSS } };
  const press: Command = { id: "press-1", kind: "request.answer", payload, at: 1 };
  // It can be lost more than once.
  for (const id of ["press-1", "press-2"]) {
    expect(engine.record.commit({ ...press, id }).receipt.status).toBe("accepted");
    await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([LOST]));
  }
  expect(engine.program.given[0]).toHaveLength(2);
  engine.program.takes = undefined;

  // The same press sent again is known by its receipt, and brings nothing back.
  expect(engine.record.commit(press)).toMatchObject({
    ...{ committed: false, receipt: { status: "accepted" } },
  });
  await settled();
  expect(asked(engine, taskId)).toEqual([LOST]);
  expect(asked(engine, other.taskId)).toEqual([
    { status: "open", answer: null, delivery: undefined, timed: false },
  ]);
  expect(engine.program.given.map((each) => each.length)).toEqual([2, 0]);

  const fresh = { ...payload, answer: { text: FERN } };
  expect(engine.act("request.answer", fresh).receipt.status).toBe("accepted");
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN]));
  expect(engine.program.given[0]!.at(-1)).toEqual({ requestId: "word", answer: { text: FERN } });
  for (const chat of [taskId, other.taskId])
    expect(said(engine, chat)).toEqual({ messages: ["Start"], runs: 1 });
  for (const words of [MOSS, FERN]) expect(holding(engine, words)).toEqual([]);
});

it("#6447: a private question whose run is stopping isn't opened again", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  engine.program.takes = () => {
    engine.act("turn.stop", { turnId });
    return refuses();
  };
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() =>
    expect(asked(engine, taskId)).toEqual([{ ...WAITS, delivery: "not-given" }]),
  );
  const late = { turnId, requestId: "word", answer: { text: FERN } };
  expect(engine.act("request.answer", late).receipt.status).toBe("refused");
  await settled();
  expect(engine.program.given.flat()).toHaveLength(1);
  expect(said(engine, taskId).runs).toBe(1);
  for (const words of [MOSS, FERN]) expect(holding(engine, words)).toEqual([]);
});

it("#6447: an engine that ends around a private question's opening again never takes an answer for the program that is gone", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  twoBots(engine.path);
  const { taskId, turnId } = await waiting(engine);
  engine.program.takes = refuses;
  const room = fill(engine, (command) => command?.kind === "request.forward");
  engine.act("request.answer", { turnId, requestId: "word", answer: { text: MOSS } });
  await vi.waitFor(() => expect(engine.program.given.flat()).toHaveLength(1));
  await settled();
  expect(asked(engine, taskId)).toEqual([WAITS]);
  const before = recordPath();
  for (const end of ["", "-wal"]) copyFileSync(engine.path + end, before + end);

  // With room again it opens, though the answer went from memory with the first try.
  room();
  engine.clock.advance(5000);
  await waiting(engine, "bot-2");
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([LOST]));
  expect(engine.program.given[0]).toHaveLength(1);

  // Ended before that was written, nobody can tell. Ended after, it is open with nobody to answer.
  for (const [next, was] of [
    [start(before, []), UNSURE],
    [killed(engine), LOST],
  ] as const) {
    await settled();
    expect(asked(next, taskId)).toEqual([was]);
    const late = { turnId, requestId: "word", answer: { text: FERN } };
    expect(next.act("request.answer", late).receipt.status).toBe("refused");
    expect(said(next, taskId)).toEqual({ messages: ["Start"], runs: 1 });
    expect(next.agent.prompts).toEqual([]);
    expect(next.program.given).toEqual([]);
    for (const words of [MOSS, FERN]) expect(holding(next, words)).toEqual([]);
  }
});

it("#6447: after Stop a private answer is refused with a plain line, and neither that nor trying again keeps its words", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  const lines = (["log", "info", "warn", "error"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  const payload = { turnId, requestId: "word", answer: { text: MOSS } };
  const press: Command = { id: "press-1", kind: "request.answer", payload, at: 1 };
  const refused = (command: Command) => {
    const { receipt, events } = engine.record.commit(command);
    expect(receipt).toMatchObject({
      ...{ status: "refused", error: "That question is no longer open." },
    });
    expect(events).toEqual([]);
    expect(JSON.stringify(receipt)).not.toContain(MOSS);
  };
  // While the run stops, once it has, and each sent once more.
  engine.act("turn.stop", { turnId });
  refused(press);
  refused(press);
  await vi.waitFor(() =>
    expect(engine.record.snapshot(taskId).turns.map(({ status }) => status)).toEqual(["stopped"]),
  );
  refused(press);
  refused({ ...press, id: "press-2" });
  await settled();
  expect(asked(engine, taskId)).toEqual([
    { status: "open", answer: null, delivery: undefined, timed: false },
  ]);
  expect(said(engine, taskId)).toEqual({ messages: ["Start"], runs: 1 });
  expect(engine.program.given.flat()).toEqual([]);
  expect(holding(engine, MOSS)).toEqual([]);
  expect(JSON.stringify(lines.map((line) => line.mock.calls))).not.toContain(MOSS);
});

it("#6447: a private question skipped keeps nothing, and an answer to it after that is refused and kept nowhere", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  const which = { turnId, requestId: "word" };
  expect(engine.act("request.skip", which).receipt.status).toBe("accepted");
  await settled();
  const late = engine.act("request.answer", { ...which, answer: { text: MOSS } });
  expect(late.receipt.status).toBe("refused");
  expect(asked(engine, taskId)).toEqual([
    { status: "skipped", answer: null, delivery: undefined, timed: false },
  ]);
  expect(said(engine, taskId)).toEqual({ messages: ["Start"], runs: 1 });
  expect(holding(engine, MOSS)).toEqual([]);
});

it("#6447: an answer a private question can't take is refused, kept nowhere, and leaves it open", async () => {
  const engine = start(recordPath(), [
    [
      {
        ...{ type: "ask", id: "word", kind: "question", prompt: ASKED, secret: true },
        options: [{ id: "blue", label: "Blue" }],
      },
      HOLD,
    ],
  ]);
  const { taskId, turnId } = await waiting(engine);
  for (const answer of [{ optionId: MOSS }, { text: "" }, { words: MOSS }])
    expect(
      engine.act("request.answer", { turnId, requestId: "word", answer }).receipt.status,
      JSON.stringify(answer),
    ).toBe("refused");
  await settled();
  expect(asked(engine, taskId)).toEqual([
    { status: "open", answer: null, delivery: undefined, timed: false },
  ]);
  expect(engine.program.given.flat()).toEqual([]);
  expect(holding(engine, MOSS)).toEqual([]);
});

it("#6447: of two windows that answer a private question at once, the bot gets the first one's words alone and neither is kept", async () => {
  const engine = start(recordPath(), [[ask("word"), HOLD]]);
  const { taskId, turnId } = await waiting(engine);
  const statuses = [MOSS, FERN].map(
    (text) =>
      engine.act("request.answer", { turnId, requestId: "word", answer: { text } }).receipt.status,
  );
  expect(statuses).toEqual(["accepted", "refused"]);
  await vi.waitFor(() => expect(asked(engine, taskId)).toEqual([GIVEN]));
  expect(engine.program.given).toEqual([[{ requestId: "word", answer: { text: MOSS } }]]);
  for (const words of [MOSS, FERN]) expect(holding(engine, words)).toEqual([]);
});
