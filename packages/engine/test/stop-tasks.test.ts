// A Stop that waits for Claude Code's helpers to end (#4312), through the engine's runner, with the
// real Claude Code adapter and a stand-in for the SDK's query that the test drives. The frames are
// hand-made from the SDK's types; no real Claude Code has been seen doing this.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ClaudeAdapter,
  STOP_TASKS_WAIT_MS,
  type ClaudeAdapterOptions,
  type Clock,
  type StartProgram,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type EngineRecord } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type RunQuery = NonNullable<ClaudeAdapterOptions["run"]>;
type Query = ReturnType<RunQuery>;
type Frame = Record<string, unknown>;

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

/** Values pushed now and read with `for await`. */
function frames() {
  const items: Frame[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(frame: Frame) {
      items.push(frame);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length > 0) yield items.shift()!;
        else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

interface Opened {
  readonly prompts: { uuid: string; said: string }[];
  readonly stopped: string[];
  closed: boolean;
  say(frame: Frame): void;
}

/** Lets what is already settled run on, in turns of the event loop, never in time. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** Waits for what the engine does after reading files; the limit only ends a check that failed. */
const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 30_000, interval: 5 });

function engine() {
  const queries: Opened[] = [];
  const run: RunQuery = ({ prompt }) => {
    const out = frames();
    const opened: Opened = {
      prompts: [],
      stopped: [],
      closed: false,
      say: (frame) => out.push({ session_id: "s1", uuid: randomUUID(), ...frame }),
    };
    queries.push(opened);
    void (async () => {
      for await (const message of prompt) {
        opened.prompts.push({ uuid: message.uuid!, said: JSON.stringify(message.message) });
      }
    })();
    return {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      interrupt: async () => undefined,
      stopTask: async (taskId: string) => {
        opened.stopped.push(taskId);
      },
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: () => {
        opened.closed = true;
        out.end();
      },
    } as unknown as Query;
  };
  const folder = tempDir("stop-tasks-claude-");
  writeFileSync(join(folder, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(folder, "claude"), 0o755);
  // Naming a task starts no program here.
  const startProgram: StartProgram = () => ({
    ended: Promise.resolve({ code: 1, stdout: "", stderr: "" }),
    stop() {},
  });
  const agentClock = new HeldClock();
  const adapter = new ClaudeAdapter({ run, startProgram, clock: agentClock, newUuid: randomUUID });
  const record: EngineRecord = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["agent", adapter]]),
    resolveBot: async () => ({
      folder: tempDir("stop-tasks-bot-"),
      agent: "agent",
      instructions: "",
    }),
    live: new Live(),
    clock,
    env: { PATH: folder },
  });
  onTestFinished(() => runner.close());
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  const taskId = taskIdOf(
    record.commit({ id: randomUUID(), kind: "task.create", payload: { botId: "bot-1" }, at: 1 }),
  );
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const done = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(done.receipt.status, `${kind}: ${done.receipt.error}`).toBe("accepted");
    return done;
  };
  const turns = () => record.snapshot(taskId).turns;
  return { record, taskId, queries, agentClock, commit, turns, query: () => queries.at(-1)! };
}

describe("a Stop that waits for Claude Code's helpers (#4312)", () => {
  it.each([
    ["Cancel takes it back", "queued.cancel"],
    ["a Stop of its own keeps it, never given", "turn.stop"],
  ] as const)(
    "#4312: a message sent meanwhile waits as any queued one, %s, and the next one opens the program again",
    async (_, kind) => {
      const e = engine();
      e.commit("message.send", { taskId: e.taskId, text: "Research this" });
      await until(() => e.queries.length === 1 && e.query().prompts.length === 1);
      const first = e.query().prompts[0]!.uuid;
      const turnId = e.turns()[0]!.id;
      e.query().say({ type: "command_lifecycle", state: "started", command_uuid: first });
      e.query().say({
        type: "system",
        subtype: "task_started",
        task_id: "helper",
        description: "helper",
        task_type: "local_agent",
        is_backgrounded: true,
      });
      await flush();
      e.commit("turn.stop", { turnId });
      await until(() => e.query().stopped.length === 1);
      expect(e.query().stopped).toEqual(["helper"]);
      e.query().say({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: [],
        user_message_uuids: [first],
      });
      await flush();
      // The run is still stopping: what the person sends now waits behind it.
      expect(e.turns()[0]).toMatchObject({ id: turnId, status: "running" });
      e.commit("message.send", { taskId: e.taskId, text: "Never mind" });
      expect(e.turns().map((turn) => turn.status)).toEqual(["running", "queued"]);
      const { id: waits, messageId } = e.turns()[1]!;
      const isStop = kind === "turn.stop";
      e.commit(kind, isStop ? { turnId: waits } : { messageId });
      const left = isStop ? ["stopped"] : [];
      // The first run is still stopping either way.
      expect(e.turns().map((turn) => turn.status)).toEqual(["running", ...left]);
      e.commit("message.send", { taskId: e.taskId, text: "Try again" });
      expect(e.turns().map((turn) => turn.status)).toEqual(["running", ...left, "queued"]);
      // Claude Code never says the helper ended: its program is ended, and the run with it.
      e.agentClock.pass(STOP_TASKS_WAIT_MS);
      await until(() => e.turns()[0]!.status === "stopped");
      expect(e.queries[0]!.closed).toBe(true);
      // The message that waited opens the program again, and runs.
      await until(() => e.queries.length === 2 && e.query().prompts.length === 1);
      // Never given to the program that was closed.
      expect(e.queries[0]!.prompts).toHaveLength(1);
      const next = e.query().prompts[0]!.uuid;
      e.query().say({ type: "command_lifecycle", state: "started", command_uuid: next });
      e.query().say({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "ok",
        user_message_uuids: [next],
      });
      await until(() => e.turns().at(-1)?.status === "finished");
      expect(e.turns().map((turn) => turn.status)).toEqual(["stopped", ...left, "finished"]);
      expect(JSON.stringify(e.query().prompts)).not.toContain("Never mind");
      expect(e.query().prompts[0]!.said).toContain("Try again");
      const said = e.record.snapshot(e.taskId).messages.map((message) => message.text);
      expect(said).toContain("Try again");
      expect(said.includes("Never mind")).toBe(isStop);
    },
    60_000,
  );
});
