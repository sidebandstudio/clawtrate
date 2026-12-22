// A Stop that waits for Codex to end what the run left running (#4312), through the engine's
// runner, with the real Codex adapter and a stand-in for `codex app-server` that the test drives.
// The frames are hand-made; no real Codex has been seen doing this.
import { randomUUID } from "node:crypto";
import { CodexAdapter, STOP_TASKS_WAIT_MS, type Clock, type StartProgram } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

interface Sent {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

const THREAD = "thread-1";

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

/** Waits for what the engine does after reading files; the limit only ends a check that failed. */
const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 30_000, interval: 5 });

/** One program the adapter started. It opens a conversation and takes each turn by itself. */
class Program {
  readonly sent: Sent[] = [];
  stopped = false;
  readonly #frames = new Set<(frame: unknown) => void>();
  readonly #turn: string;

  constructor(turn: string) {
    this.#turn = turn;
  }

  readonly transport = {
    send: (frame: unknown) => {
      const sent = frame as Sent;
      this.sent.push(sent);
      const { id, method } = sent;
      const turn = { id: this.#turn };
      if (method === "initialize") this.#soon({ id, result: {} });
      if (method === "thread/start" || method === "thread/resume")
        this.#soon({ id, result: { thread: { id: THREAD } } });
      if (method !== "turn/start") return;
      this.#soon({ id, result: { turn } });
      this.#soon({ method: "turn/started", params: { threadId: THREAD, turn } });
    },
    onFrame: (listener: (frame: unknown) => void) => {
      this.#frames.add(listener);
      return () => this.#frames.delete(listener);
    },
    onExit: () => () => {},
  };

  #soon(frame: unknown) {
    setImmediate(() => this.say(frame));
  }

  say(frame: unknown): void {
    for (const listener of [...this.#frames]) listener(frame);
  }

  asked(method: string): Sent[] {
    return this.sent.filter((frame) => frame.method === method);
  }

  answer(method: string, result: unknown): void {
    this.say({ id: this.asked(method).at(-1)!.id, result });
  }

  over(status: "completed" | "interrupted"): void {
    const turn = { id: this.#turn, status, error: null };
    this.say({ method: "turn/completed", params: { threadId: THREAD, turn } });
  }
}

it("#4312: a message sent while a Stop waits for Codex runs afterwards, never in the program being ended", async () => {
  const programs: Program[] = [];
  // Naming a task starts no program here.
  const startProgram: StartProgram = () => ({
    ended: Promise.resolve({ code: 1, stdout: "", stderr: "" }),
    stop() {},
  });
  const agentClock = new HeldClock();
  const adapter = new CodexAdapter({
    version: "0.0.0",
    clock: agentClock,
    startProgram,
    start: () => {
      const program = new Program(`codex-turn-${programs.length + 1}`);
      programs.push(program);
      return { transport: program.transport, stop: () => void (program.stopped = true) };
    },
  });
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const folder = tempDir("stop-tasks-codex-");
  const runner = createTurnRunner({
    record,
    agents: new Map([["agent", adapter]]),
    resolveBot: async () => ({ folder, agent: "agent", instructions: "" }),
    live: new Live(),
    clock,
    env: {},
  });
  onTestFinished(() => runner.close());
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  const taskId = taskIdOf(
    record.commit({ id: randomUUID(), kind: "task.create", payload: { botId: "bot-1" }, at: 1 }),
  );
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const done = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(done.receipt.status, `${kind}: ${done.receipt.error}`).toBe("accepted");
  };
  const statuses = () => record.snapshot(taskId).turns.map((turn) => turn.status);

  commit("message.send", { taskId, text: "Start the server" });
  await until(() => programs[0]?.asked("turn/start").length === 1);
  const first = programs[0]!;
  await until(() => statuses()[0] === "running");
  commit("turn.stop", { turnId: record.snapshot(taskId).turns[0]!.id });
  await until(() => first.asked("turn/interrupt").length === 1);
  first.answer("turn/interrupt", {});
  first.over("interrupted");
  await until(() => first.asked("thread/backgroundTerminals/list").length === 1);
  const terminal = { itemId: "server", processId: "41", command: "npm run dev", cwd: "/" };
  first.answer("thread/backgroundTerminals/list", { data: [terminal], nextCursor: null });
  await until(() => first.asked("thread/backgroundTerminals/terminate").length === 1);
  // The run is still stopping: what the person sends now waits behind it.
  commit("message.send", { taskId, text: "Try again" });
  expect(statuses()).toEqual(["running", "queued"]);

  // Codex never says the command ended: its program is ended, and the run with it.
  agentClock.pass(STOP_TASKS_WAIT_MS);
  await until(() => statuses()[0] === "stopped");
  expect(first.stopped).toBe(true);
  // The message that waited opens the program again, on the same conversation, and runs.
  await until(() => programs[1]?.asked("turn/start").length === 1);
  const second = programs[1]!;
  expect(second.asked("thread/resume")[0]?.params?.threadId).toBe(THREAD);
  expect(first.asked("turn/start")).toHaveLength(1);
  await until(() => statuses()[1] === "running");
  // After Codex's own word that the turn started.
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  second.over("completed");
  await until(() => statuses()[1] === "finished");
  expect(statuses()).toEqual(["stopped", "finished"]);
}, 60_000);
