// What a Stop asks Codex to end besides its turn (#4312): the commands the run left running, and
// every helper's turn with its commands. A stand-in app-server plays hand-made frames as the test says, and leaves
// each request of a Stop for the test to answer; no recording and no program is used. No real Codex
// has been seen doing any of this: the frames follow its source at rust-v0.171.0.
import { describe, expect, it } from "vitest";
import {
  CodexAdapter,
  STOP_TASKS_WAIT_MS,
  type AgentEvent,
  type AgentSession,
  type Clock,
  type ProgramExit,
} from "../../src/index.ts";
import type {
  ThreadBackgroundTerminal,
  ThreadBackgroundTerminalsListResponse,
} from "../../src/codex/background-terminals.ts";

type Params = Record<string, unknown>;
interface Sent {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Params;
  readonly result?: unknown;
}

const ROOT = "thread-1";
const HELPER = "thread-helper";
const INTERRUPT = "turn/interrupt";
const LIST = "thread/backgroundTerminals/list";
const TERMINATE = "thread/backgroundTerminals/terminate";

/** Waits that end only when the test passes their time. */
class HeldClock implements Clock {
  #waits: { ms: number; resolve: () => void }[] = [];
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.#waits.push({ ms, resolve }));
  }
  pass(ms: number): void {
    const due = this.#waits.filter((wait) => wait.ms === ms);
    this.#waits = this.#waits.filter((wait) => wait.ms !== ms);
    for (const wait of due) wait.resolve();
  }
}

/** Lets every promise already settled run on. Counted in turns of the event loop, never in time. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** A stand-in `codex app-server`, which answers by itself only what opens a conversation. */
class Program {
  readonly clock = new HeldClock();
  readonly sent: Sent[] = [];
  readonly events: AgentEvent[] = [];
  /** How often the adapter asked the program to end. */
  stops = 0;
  readonly #waiting: Sent[] = [];
  readonly #frames = new Set<(frame: unknown) => void>();
  readonly #exits = new Set<(exit: ProgramExit) => void>();

  async open(programStarted?: (exited: Promise<true>) => void): Promise<AgentSession> {
    const adapter = new CodexAdapter({
      version: "0.0.0",
      clock: this.clock,
      start: () => ({
        stop: () => void this.stops++,
        transport: {
          send: (frame) => this.#take(frame as Sent),
          onFrame: (listener) => (this.#frames.add(listener), () => this.#frames.delete(listener)),
          onExit: (listener) => (this.#exits.add(listener), () => this.#exits.delete(listener)),
        },
      }),
    });
    const session = await adapter.openSession({
      ...(programStarted && { programStarted }),
      cwd: "/",
      instructions: "",
      env: {},
    });
    session.subscribe((event) => this.events.push(event));
    return session;
  }

  #take(frame: Sent) {
    this.sent.push(frame);
    if (frame.id === undefined || frame.method === undefined) return;
    this.#waiting.push(frame);
    if (frame.method === "initialize") queueMicrotask(() => this.answer("initialize", {}));
    if (frame.method === "thread/start") {
      queueMicrotask(() => this.answer("thread/start", { thread: { id: ROOT } }));
    }
  }

  say(frame: unknown): void {
    for (const listener of [...this.#frames]) listener(frame);
  }

  note(method: string, params: Params): void {
    this.say({ method, params });
  }

  exit(result: ProgramExit = { status: "error" }): void {
    for (const listener of [...this.#exits]) listener(result);
  }

  #next(method: string): number {
    const index = this.#waiting.findIndex((frame) => frame.method === method);
    expect(index, `${method} waits for an answer`).toBeGreaterThanOrEqual(0);
    return this.#waiting.splice(index, 1)[0]!.id!;
  }

  /** Answers the oldest request of `method` still waiting. */
  answer(method: string, result: unknown): void {
    this.say({ id: this.#next(method), result });
  }

  refuse(method: string, message: string): void {
    this.say({ id: this.#next(method), error: { code: -32600, message } });
  }

  /** What each request of `method` was sent with, in order. */
  asked(method: string): Params[] {
    return this.sent.filter((frame) => frame.method === method).map((frame) => frame.params!);
  }

  /** Starts run `turnId`, which Codex calls `codex-‹turnId›`. */
  async run(session: AgentSession, turnId: string): Promise<void> {
    const starting = session.startTurn({ turnId, text: "Go.", files: [] });
    const turn = { id: `codex-${turnId}` };
    this.answer("turn/start", { turn });
    this.note("turn/started", { threadId: ROOT, turn });
    await starting;
  }

  over(turnId: string, status: "completed" | "interrupted", threadId = ROOT): void {
    this.note("turn/completed", { threadId, turn: { id: `codex-${turnId}`, status, error: null } });
  }

  /** Codex says `turnId`, the bot's or a helper's, started a command. */
  command(turnId: string, id: string, threadId = ROOT): void {
    const item = { type: "commandExecution", id, command: "npm run dev", cwd: "/", processId: "1" };
    this.note("item/started", { threadId, turnId: `codex-${turnId}`, item });
  }

  /** Codex says a command `turnId` started has ended. */
  commandEnded(turnId: string, id: string, threadId = ROOT): void {
    const item = { type: "commandExecution", id, command: "npm run dev", cwd: "/", processId: "1" };
    this.note("item/completed", { threadId, turnId: `codex-${turnId}`, item });
  }

  helper(turnId: string, threadId = HELPER): void {
    this.note("turn/started", { threadId, turn: { id: `codex-${turnId}` } });
  }

  ended(turnId: string): AgentEvent[] {
    return this.events.filter((event) => event.type === "turn_ended" && event.turnId === turnId);
  }

  closed(): number {
    return this.events.filter((event) => event.type === "session" && event.status === "closed")
      .length;
  }
}

const terminal = (itemId: string, processId: string): ThreadBackgroundTerminal => ({
  itemId,
  processId,
  command: "npm run dev",
  cwd: "/",
  osPid: null,
  cpuPercent: null,
  rssKb: null,
});
const page = (
  data: ThreadBackgroundTerminal[],
  nextCursor: string | null = null,
): ThreadBackgroundTerminalsListResponse => ({ data, nextCursor });

const stopped = (turnId: string) => [{ type: "turn_ended", turnId, outcome: "stopped" }];

/** Presses Stop, and has Codex end the turn itself. */
async function stop(program: Program, session: AgentSession, turnId: string): Promise<void> {
  void session.interruptTurn();
  program.answer(INTERRUPT, {});
  program.over(turnId, "interrupted");
  await flush();
}

it("#6117: closing a Codex session and a failed stop do not confirm program exit", async () => {
  const p = new Program();
  const ended = Promise.withResolvers<true>();
  const session = await p.open(ended.resolve);
  await session.close();
  p.exit({ status: "error", error: "could not stop" });
  await flush();
  expect(await Promise.race([ended.promise, false])).toBe(false);
  p.exit({ status: "cancelled" });
  expect(await ended.promise).toBe(true);
});

describe("a Stop on Codex, and what the run left running", () => {
  it("#4312: ends the run's command by Codex's id for it, and the turn once Codex answered for both", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "server");
    const stopping = session.interruptTurn();
    await flush();
    expect(program.asked(INTERRUPT)).toEqual([{ threadId: ROOT, turnId: "codex-t1" }]);
    // Listed only once the turn is over: until then it could still start one.
    expect(program.asked(LIST)).toEqual([]);
    program.answer(INTERRUPT, {});
    program.over("t1", "interrupted");
    await flush();
    expect(program.asked(LIST)).toEqual([{ threadId: ROOT, cursor: null }]);
    program.answer(LIST, page([terminal("server", "41")]));
    await flush();
    expect(program.asked(TERMINATE)).toEqual([{ threadId: ROOT, processId: "41" }]);
    expect(program.ended("t1")).toEqual([]);
    program.answer(TERMINATE, { terminated: true });
    await stopping;
    expect(program.ended("t1")).toEqual(stopped("t1"));
    // The session goes on, and the wait does nothing later.
    program.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect([program.stops, program.closed()]).toEqual([0, 0]);
  });

  it("#4312: ends the commands of every page of the list", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "one");
    program.command("t1", "two");
    await stop(program, session, "t1");
    program.answer(LIST, page([terminal("one", "41")], "41"));
    await flush();
    program.answer(LIST, page([terminal("two", "42")]));
    await flush();
    expect(program.asked(LIST).map((params) => params.cursor)).toEqual([null, "41"]);
    expect(program.asked(TERMINATE).map((params) => params.processId)).toEqual(["41", "42"]);
    program.answer(TERMINATE, { terminated: true });
    await flush();
    expect(program.ended("t1")).toEqual([]);
    // Gone by itself meanwhile, which is an answer too.
    program.answer(TERMINATE, { terminated: false });
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
  });

  it("#4312: leaves running a command an earlier run started, and ends one it never saw start", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "server");
    program.over("t1", "completed");
    await program.run(session, "t2");
    await stop(program, session, "t2");
    program.answer(LIST, page([terminal("server", "41"), terminal("unseen", "42")]));
    await flush();
    expect(program.asked(TERMINATE)).toEqual([{ threadId: ROOT, processId: "42" }]);
    program.answer(TERMINATE, { terminated: true });
    await flush();
    expect(program.ended("t2")).toEqual(stopped("t2"));
  });

  it("#4312: with nothing left running, the turn ends with Codex's list", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    await stop(program, session, "t1");
    program.answer(LIST, page([]));
    await flush();
    expect(program.asked(TERMINATE)).toEqual([]);
    expect(program.ended("t1")).toEqual(stopped("t1"));
  });

  it("#4312: an older Codex that knows no list stops at once, and the person reads nothing of it", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "server");
    await stop(program, session, "t1");
    program.refuse(LIST, `unknown variant \`${LIST}\``);
    await flush();
    expect(program.asked(TERMINATE)).toEqual([]);
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect(program.events.filter((event) => event.type === "notice")).toEqual([]);
    expect([program.stops, program.closed()]).toEqual([0, 0]);
  });

  it.each(["the list", "the command"])(
    "#4312: ends the program when Codex never answers for %s, and the turn still reads stopped",
    async (silent) => {
      const program = new Program();
      const session = await program.open();
      await program.run(session, "t1");
      program.command("t1", "server");
      await stop(program, session, "t1");
      if (silent === "the command") program.answer(LIST, page([terminal("server", "41")]));
      await flush();
      expect(program.ended("t1")).toEqual([]);
      program.clock.pass(STOP_TASKS_WAIT_MS);
      await flush();
      expect(program.ended("t1")).toEqual(stopped("t1"));
      expect([program.stops, program.closed()]).toEqual([1, 1]);
    },
  );

  it("#4312: a Codex that never says the turn is over is left to the engine, and one that says so late ends at once", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "server");
    const stopping = session.interruptTurn();
    program.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(program.ended("t1")).toEqual([]);
    expect([program.stops, program.closed()]).toEqual([0, 0]);
    program.answer(INTERRUPT, {});
    program.over("t1", "interrupted");
    await stopping;
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect([program.stops, program.closed()]).toEqual([1, 1]);
  });

  it("#4312: the wait counts from the Stop, also one asked before Codex had the turn", async () => {
    const program = new Program();
    const session = await program.open();
    const starting = session.startTurn({ turnId: "t1", text: "Go.", files: [] });
    const turn = { id: "codex-t1" };
    program.answer("turn/start", { turn });
    await starting;
    const stopping = session.interruptTurn();
    await flush();
    expect(program.asked(INTERRUPT)).toEqual([]);
    program.note("turn/started", { threadId: ROOT, turn });
    await flush();
    program.answer(INTERRUPT, {});
    program.over("t1", "interrupted");
    await flush();
    program.clock.pass(STOP_TASKS_WAIT_MS);
    await stopping;
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect(program.stops).toBe(1);
  });

  it("#4312: two Stops in a row are one to Codex, and both are heard", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    const both = [session.interruptTurn(), session.interruptTurn()];
    program.answer(INTERRUPT, {});
    program.over("t1", "interrupted");
    await flush();
    program.answer(LIST, page([]));
    await Promise.all(both);
    expect(program.asked(INTERRUPT)).toHaveLength(1);
    expect(program.asked(LIST)).toHaveLength(1);
    expect(program.ended("t1")).toEqual(stopped("t1"));
  });

  it("#4312: a turn that ends by itself as Stop is pressed still has its commands ended", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.command("t1", "server");
    const stopping = session.interruptTurn();
    program.over("t1", "completed");
    program.refuse(INTERRUPT, "no active turn to interrupt");
    await flush();
    program.answer(LIST, page([terminal("server", "41")]));
    await flush();
    expect(program.ended("t1")).toEqual([]);
    program.answer(TERMINATE, { terminated: true });
    await stopping;
    expect(program.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("#4312: a turn that ends by itself as Stop is pressed never fails the Stop, also when a helper answers last", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("now");
    let failed = false;
    const stopping = session.interruptTurn().catch(() => (failed = true));
    program.over("t1", "completed");
    program.refuse(INTERRUPT, "no active turn to interrupt");
    await flush();
    program.answer(LIST, page([]));
    await flush();
    // The helper has still to answer: a Stop that failed now would have the engine fail the run.
    expect(failed).toBe(false);
    expect(program.ended("t1")).toEqual([]);
    program.answer(INTERRUPT, {});
    await flush();
    program.answer(LIST, page([]));
    await flush();
    await stopping;
    expect(failed).toBe(false);
    expect(program.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("#4312: a program that ends while the Stop waits leaves the turn stopped, not failed", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    await stop(program, session, "t1");
    program.exit();
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect(program.closed()).toBe(1);
  });

  it("#4312: the engine closing the session during the wait ends the turn once", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    await stop(program, session, "t1");
    await session.close();
    program.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect([program.stops, program.closed()]).toEqual([1, 1]);
  });
});

describe("a Stop on Codex, and the bot's helpers", () => {
  it("#4312: ends the turn of every helper, one of an earlier run too, the bot's own first", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("early", "thread-early");
    program.helper("done", "thread-done");
    program.over("done", "completed", "thread-done");
    program.over("t1", "completed");
    await program.run(session, "t2");
    program.helper("now");
    void session.interruptTurn();
    expect(program.asked(INTERRUPT)).toEqual([
      { threadId: ROOT, turnId: "codex-t2" },
      { threadId: "thread-early", turnId: "codex-early" },
      { threadId: HELPER, turnId: "codex-now" },
    ]);
    program.answer(INTERRUPT, {});
    program.over("t2", "interrupted");
    await flush();
    program.answer(LIST, page([]));
    program.answer(INTERRUPT, {});
    await flush();
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t2")).toEqual([]);
    // One that ended by itself meanwhile is refused, which is an answer too.
    program.refuse(INTERRUPT, "no active turn to interrupt");
    await flush();
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t2")).toEqual(stopped("t2"));
    expect(program.stops).toBe(0);
  });

  it("#4312: ends a helper that starts while the Stop waits", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    await stop(program, session, "t1");
    program.helper("late");
    program.answer(LIST, page([]));
    await flush();
    expect(program.asked(INTERRUPT).at(-1)).toEqual({ threadId: HELPER, turnId: "codex-late" });
    expect(program.ended("t1")).toEqual([]);
    program.answer(INTERRUPT, {});
    await flush();
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
  });

  it("#4312: ends a helper heard of only after the Stop is done, but none of the next run", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    await stop(program, session, "t1");
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
    program.helper("late");
    program.command("late", "build", HELPER);
    expect(program.asked(INTERRUPT).at(-1)).toEqual({ threadId: HELPER, turnId: "codex-late" });
    program.answer(INTERRUPT, {});
    program.over("late", "interrupted", HELPER);
    await flush();
    program.answer(LIST, page([terminal("build", "41")]));
    await flush();
    expect(program.asked(TERMINATE)).toEqual([{ threadId: HELPER, processId: "41" }]);
    await program.run(session, "t2");
    program.helper("next");
    program.over("t2", "completed");
    // After a run nobody stopped, a helper may start.
    program.helper("after", "thread-after");
    await flush();
    expect(program.asked(INTERRUPT)).toHaveLength(2);
    expect(program.ended("t1")).toHaveLength(1);
  });

  it("#4312: ends the command a helper was running, once the helper's turn is over", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("now");
    program.command("now", "early", HELPER);
    program.over("t1", "completed");
    await program.run(session, "t2");
    program.command("now", "build", HELPER);
    await stop(program, session, "t2");
    program.answer(LIST, page([]));
    await flush();
    expect(program.asked(LIST).map((params) => params.threadId)).toEqual([ROOT]);
    program.answer(INTERRUPT, {});
    program.over("now", "interrupted", HELPER);
    await flush();
    expect(program.asked(LIST).map((params) => params.threadId)).toEqual([ROOT, HELPER]);
    const running = [terminal("early", "40"), terminal("build", "41"), terminal("unseen", "42")];
    program.answer(LIST, page(running));
    await flush();
    // By the bot's run each began in, though the helper's own turn is the same one.
    expect(program.asked(TERMINATE)).toEqual([
      { threadId: HELPER, processId: "41" },
      { threadId: HELPER, processId: "42" },
    ]);
    program.answer(TERMINATE, { terminated: true });
    await flush();
    expect(program.ended("t2")).toEqual([]);
    program.answer(TERMINATE, { terminated: true });
    await flush();
    expect(program.ended("t2")).toEqual(stopped("t2"));
    expect(program.stops).toBe(0);
  });

  it("#4312: ends what a helper that ended by itself left running, but not what one of an earlier run did", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("first", "thread-first");
    program.command("first", "server", "thread-first");
    program.over("first", "completed", "thread-first");
    program.over("t1", "completed");
    // Started while the bot had no run: no earlier run is known to have started it.
    program.helper("between", "thread-between");
    program.command("between", "watch", "thread-between");
    program.over("between", "completed", "thread-between");
    await program.run(session, "t2");
    program.helper("now");
    program.command("now", "build", HELPER);
    program.over("now", "completed", HELPER);
    // One whose command has ended has nothing to be asked about.
    program.helper("tidy", "thread-tidy");
    program.command("tidy", "test", "thread-tidy");
    program.commandEnded("tidy", "test", "thread-tidy");
    program.over("tidy", "completed", "thread-tidy");
    await stop(program, session, "t2");
    expect(program.asked(INTERRUPT)).toHaveLength(1);
    expect(program.asked(LIST).map((params) => params.threadId)).toEqual([
      "thread-between",
      HELPER,
      ROOT,
    ]);
    program.answer(LIST, page([terminal("watch", "41")]));
    program.answer(LIST, page([terminal("build", "41")]));
    program.answer(LIST, page([]));
    await flush();
    expect(program.asked(TERMINATE)).toEqual([
      { threadId: "thread-between", processId: "41" },
      { threadId: HELPER, processId: "41" },
    ]);
    program.answer(TERMINATE, { terminated: true });
    program.answer(TERMINATE, { terminated: true });
    await flush();
    expect(program.ended("t2")).toEqual(stopped("t2"));
  });

  it("#4312: ends the program when Codex never answers for a helper", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("now");
    await stop(program, session, "t1");
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t1")).toEqual([]);
    program.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
    expect(program.stops).toBe(1);
  });

  it("#4312: what is asked after the Stop is declined at once, with no card then or on the next run", async () => {
    const program = new Program();
    const session = await program.open();
    await program.run(session, "t1");
    program.helper("now");
    await stop(program, session, "t1");
    const declined = (id: number) => program.sent.filter((frame) => frame.id === id);
    // The turn's own approval and question, while the Stop waits.
    const own = { threadId: ROOT, turnId: "codex-t1", itemId: "late", startedAtMs: 0 };
    program.say({
      id: 101,
      method: "item/commandExecution/requestApproval",
      params: { ...own, command: "rm -rf build", reason: null },
    });
    const question = { id: "q", header: "", question: "Which one?", isOther: true, options: null };
    program.say({
      id: 102,
      method: "item/tool/requestUserInput",
      params: { ...own, questions: [question], isBlocking: true },
    });
    expect(declined(101)).toEqual([{ id: 101, result: { decision: "decline" } }]);
    expect(declined(102)).toEqual([{ id: 102, result: { answers: { q: { answers: [] } } } }]);
    const ask = (id: number, threadId: string, turnId: string | null) => {
      program.say({
        id,
        method: "mcpServer/elicitation/request",
        params: {
          threadId,
          turnId,
          serverName: "docs",
          mode: "form",
          message: "Read the page?",
          requestedSchema: { type: "object", properties: {} },
        },
      });
      const result = { action: "decline", content: null, _meta: null };
      expect(declined(id)).toEqual([{ id, result }]);
    };
    ask(103, HELPER, "codex-now");
    expect(program.ended("t1")).toEqual([]);
    program.answer(INTERRUPT, {});
    program.answer(LIST, page([]));
    await flush();
    program.answer(LIST, page([]));
    await flush();
    expect(program.ended("t1")).toEqual(stopped("t1"));
    // The next run is starting: Codex has not said its id for it yet.
    const starting = session.startTurn({ turnId: "t2", text: "Again.", files: [] });
    ask(104, HELPER, "codex-now");
    const turn = { id: "codex-t2" };
    program.answer("turn/start", { turn });
    program.note("turn/started", { threadId: ROOT, turn });
    await starting;
    // One that names no turn is a helper's by its thread.
    ask(105, HELPER, null);
    expect(program.events.filter((event) => event.type === "request")).toEqual([]);
  });
});
