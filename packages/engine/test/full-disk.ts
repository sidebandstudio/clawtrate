// A run's engine on a disk that fills up and has room again, for the tests of what is then kept, what
// goes once more and what is never given twice.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { onTestFinished, vi } from "vitest";
import { createTurnRunner, EngineRecord, Live, type Command } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

export const HOLD: ScriptStep = { type: "pause", ms: 1 };
export const SAID: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
export const ask = (kind: "question" | "approval"): ScriptStep => ({
  type: "ask",
  id: "ask-1",
  kind,
  prompt: "Which one?",
  options: kind === "approval" ? [{ id: "allow_once", label: "Allow" }] : [],
});

/** An engine on the record at `path`, whose bot plays `turns`. */
export function start(path: string, turns: ScriptStep[][]) {
  const record = testRecord(path, { newId: randomUUID });
  const time = manualClock();
  const clock = { ...time, elapsed: time.now };
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => held.push(resolve));
  const agent = new ScriptedAgent({ turns, clock: { sleep }, capabilities: { canSteer: true } });
  /** What the bot's program is asked to take into a running turn: the test may hold or refuse it. */
  const program = {
    steered: [] as string[],
    answered: [] as unknown[],
    steer: undefined as (() => Promise<void>) | undefined,
    /** The sessions told to stop, by the order they were opened in, each time they were. */
    stopped: [] as number[],
    stop: undefined as (() => Promise<void>) | undefined,
  };
  let sessions = 0;
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    const opened = ++sessions;
    const steer = session.steerTurn.bind(session);
    const interrupt = session.interruptTurn.bind(session);
    session.interruptTurn = async () => {
      program.stopped.push(opened);
      await program.stop?.();
      return interrupt();
    };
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
    wait: (ms) => new Promise<void>((resolve) => void clock.after(ms, resolve)),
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
  return { path, record, clock, agent, program, held, person, runner, close };
}
export type Engine = ReturnType<typeof start>;

export const send = (engine: Engine, taskId: string, text: string) =>
  engine.person("message.send", { taskId, text });

/** The bots Ada and June, and a chat with Ada. */
export function ada(turns: ScriptStep[][]) {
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
 * The disk fills up: from now on every record here refuses each write `refuses` picks, as SQLite
 * refuses one, as its transaction commits. A write of the worker's own has no command. What it
 * gives back makes room again.
 */
export function refuse(refuses: (command: Command | undefined) => boolean) {
  const { exec } = DatabaseSync.prototype;
  const { commit } = EngineRecord.prototype;
  let command: Command | undefined;
  let writes = false;
  const commits = vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
    this: EngineRecord,
    next,
  ) {
    command = next;
    try {
      return commit.call(this, next);
    } finally {
      command = undefined;
    }
  });
  const runs = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql.startsWith("BEGIN")) writes = sql === "BEGIN IMMEDIATE";
    if (sql === "COMMIT" && writes && refuses(command))
      throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    return exec.call(this, sql);
  });
  const room = () => {
    commits.mockRestore();
    runs.mockRestore();
  };
  onTestFinished(room);
  return room;
}
/** The same for the one engine a test has. */
export const fill = (_: Engine, refuses: (command: Command | undefined) => boolean) =>
  refuse(refuses);

/** The engine killed now and started again, with room, on what the disk holds, after `sql` on it. */
export function killed(engine: Engine, turns: ScriptStep[][] = [SAID, SAID], sql?: string) {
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
export const settled = () => new Promise((resolve) => setTimeout(resolve, 60));

/** The chat as the record has it: each message with how the run it started ended. */
export function chat(engine: Engine, taskId: string) {
  const { messages, turns, requests } = engine.record.snapshot(taskId);
  return {
    messages: messages.map((message) => {
      const own = turns.find((turn) => turn.messageId === message.id);
      return [message.role, message.text, own?.failureMessage ?? own?.status];
    }),
    requests: requests.map(({ status }) => status),
  };
}
