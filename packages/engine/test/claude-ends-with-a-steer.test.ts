// A message sent into a Claude Code run just before its program ends (#6093), through the engine's
// runner and the Claude Code adapter, on a stand-in for the program. Claude Code says when it takes
// one (#6228): one it took isn't given again, and one it surely never took goes in a run of its own,
// as does one its program was no longer there for. A program that says neither leaves it open.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeAdapter, type ClaudeAdapterOptions, type StartProgram } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { PROGRAM_ENDED_WAIT_MS } from "../src/turns/recovery.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type RunQuery = NonNullable<ClaudeAdapterOptions["run"]>;

/** One start of the program: the words it got, what it says, and its end. */
interface Program {
  readonly got: string[];
  /** The uuid each came with. */
  readonly uuids: string[];
  says(frame: Record<string, unknown>): void;
  ends(): void;
}

const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

/** A task with "First" given to a program that goes on; `version` holds what `--version` waits on. */
async function firstRuns() {
  const programs: Program[] = [];
  const run: RunQuery = ({ prompt }) => {
    const frames: Record<string, unknown>[] = [];
    const got: string[] = [];
    const uuids: string[] = [];
    let over = false;
    let wake = () => {};
    const ends = () => ((over = true), wake());
    programs.push({
      got,
      uuids,
      ends,
      says: (frame) => {
        frames.push({ session_id: "conversation-1", uuid: randomUUID(), ...frame });
        wake();
      },
    });
    void (async () => {
      for await (const { message, uuid } of prompt) {
        if (over) continue;
        got.push(JSON.stringify(message.content));
        uuids.push(uuid!);
      }
    })();
    async function* out() {
      for (;;) {
        if (frames.length > 0) yield frames.shift()!;
        else if (over) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return {
      [Symbol.asyncIterator]: out,
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: ends,
    } as unknown as ReturnType<RunQuery>;
  };
  const bin = tempDir("claude-ends-");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "claude"), 0o755);
  const version = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();
  const startProgram: StartProgram = () => ({ ended: version.promise, stop() {} });
  const clock = manualClock();
  const record = testRecord(recordPath(), { newId: randomUUID });
  const runner = createTurnRunner({
    record,
    agents: new Map([["claude", new ClaudeAdapter({ run, startProgram, newUuid: randomUUID })]]),
    resolveBot: async () => ({ folder: bin, agent: "claude", instructions: "" }),
    live: new Live(),
    clock,
    env: { PATH: bin },
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  onTestFinished(async () => {
    version.resolve({ code: 1, stdout: "", stderr: "" });
    await runner.close();
    await worker.stop();
    record.close();
  });
  const taskId = taskIdOf(createTask(record));
  const send = (text: string) => {
    const payload = { taskId, text };
    record.commit({ id: randomUUID(), kind: "message.send", payload, at: clock.now() });
  };
  send("First");
  await vi.waitFor(() => expect(programs[0]?.got).toHaveLength(1));
  /** How often any program got a message with `text`. */
  const times = (text: string) =>
    programs.flatMap(({ got }) => got).filter((words) => words.includes(text)).length;
  const statuses = () =>
    record.snapshot(taskId).turns.map((turn) => turn.failureKind ?? turn.status);
  return { programs, clock, send, times, statuses, version };
}

/** "Extra" is with the program, which says so and then `says` more of it, and ends. */
async function endsWithExtra(says: readonly string[]) {
  const e = await firstRuns();
  const [program] = e.programs;
  program!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  e.send("Extra");
  await vi.waitFor(() => expect(e.times("Extra")).toBe(1));
  const uuid = program!.uuids.at(-1);
  for (const state of says) program!.says({ type: "command_lifecycle", state, command_uuid: uuid });
  program!.ends();
  await vi.waitFor(() => expect(e.statuses()[0]).toBe("process-ended"));
  await settled();
  return e;
}

it("#6228: a message Claude Code had and never took before it ended goes in a run of its own, once", async () => {
  const e = await endsWithExtra(["queued"]);
  expect(e.statuses()).toEqual(["process-ended", "queued"]);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.programs).toHaveLength(2));
  await vi.waitFor(() => expect(e.programs[1]!.got).toHaveLength(1));
  expect(e.programs[1]!.got[0]).toContain("Extra");
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.times("Extra")).toBe(2);
});

it("#6228: a message Claude Code took before it ended stays in that run and isn't given again", async () => {
  const e = await endsWithExtra(["queued", "started"]);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.statuses()).toEqual(["process-ended"]);
  expect(e.times("Extra")).toBe(1);
});

it("#6093: a message given to a Claude Code that never says what it takes isn't given again when it ends", async () => {
  const e = await firstRuns();
  e.programs[0]!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  e.send("Extra");
  await vi.waitFor(() => expect(e.times("Extra")).toBe(1));
  e.programs[0]!.ends();
  // Nobody can tell whether the bot got it: its own run says so.
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "other"]));
  await settled();
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.times("Extra")).toBe(1);
  expect(e.programs).toHaveLength(1);
});

it("#6093: a message sent into a run whose Claude Code has already ended goes in a run of its own, once", async () => {
  const e = await firstRuns();
  // It ended having said nothing, and the run waits to hear which version it is.
  e.programs[0]!.ends();
  await settled();
  expect(e.statuses()).toEqual(["running"]);
  e.send("Extra");
  await settled();
  e.version.resolve({ code: 1, stdout: "", stderr: "" });
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
  await settled();
  expect(e.times("Extra")).toBe(0);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.times("Extra")).toBe(1));
  expect(e.programs).toHaveLength(2);
});
