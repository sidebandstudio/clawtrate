// A message sent into a Claude Code run just before its program ends (#6093), through the engine's
// runner and the Claude Code adapter, on a stand-in for the program. Claude Code says when it takes
// one (#6228): one it took isn't given again, and one it surely never took goes in a run of its own,
// as does one its program was no longer there for. A program that says neither leaves it open. And a
// message whose Claude Code ends before it shows that it started was never given to it, so it waits
// and goes again (#6186).
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ClaudeAdapter,
  type ClaudeAdapterOptions,
  START_ANSWER_MS,
  type StartProgram,
} from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { stoppedUnsaidLine } from "../src/turns/commands.ts";
import { PROGRAM_ENDED_WAIT_MS, PROGRAM_STARTS_WITHIN_MS } from "../src/turns/recovery.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type RunQuery = NonNullable<ClaudeAdapterOptions["run"]>;

/** One start of the program: the words it got, what it says, and its end. */
interface Program {
  readonly got: string[];
  /** The uuid each came with. */
  readonly uuids: string[];
  says(frame: Record<string, unknown>): void;
  /** Answers the start request, as a program that has started does. */
  starts(): void;
  /** Ends it, with `stderr` as its last words there. */
  ends(stderr?: string): void;
}

const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

/**
 * A task with "First" given to a program that goes on; `version` holds what `--version` waits on.
 * `at.next` is what each later program does as it opens.
 */
async function firstRuns() {
  const programs: Program[] = [];
  /** The conversation each was asked to go on with, or none. */
  const resumed: (string | undefined)[] = [];
  const at: { next: (program: Program) => void } = { next: (program) => program.starts() };
  const run: RunQuery = ({ prompt, options }) => {
    const frames: Record<string, unknown>[] = [];
    const got: string[] = [];
    const uuids: string[] = [];
    let over = false;
    let wake = () => {};
    const answer = Promise.withResolvers<object>();
    answer.promise.catch(() => {});
    const ends = (stderr?: string) => {
      if (stderr !== undefined) options?.stderr?.(stderr);
      over = true;
      answer.reject(new Error("Claude Code process exited with code 1"));
      wake();
    };
    const program: Program = {
      got,
      uuids,
      ends,
      starts: () => answer.resolve({ commands: [] }),
      says: (frame) => {
        frames.push({ session_id: "conversation-1", uuid: randomUUID(), ...frame });
        wake();
      },
    };
    programs.push(program);
    resumed.push(options?.resume);
    void (async () => {
      for await (const { message, uuid } of prompt) {
        if (over) continue;
        got.push(JSON.stringify(message.content));
        uuids.push(uuid!);
      }
    })();
    at.next(program);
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
      initializationResult: () => answer.promise,
      close: () => ends(),
    } as unknown as ReturnType<RunQuery>;
  };
  const bin = tempDir("claude-ends-");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "claude"), 0o755);
  const version = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();
  const startProgram: StartProgram = () => ({ ended: version.promise, stop() {} });
  const clock = manualClock();
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  // The record's bot is on Claude Code as well, so its runs are on the bot's own plan.
  const db = new DatabaseSync(path);
  db.exec("UPDATE bots SET agent = 'claude'");
  db.close();
  /** An engine's runs on `record`. */
  const works = (on: typeof record) => {
    const runner = createTurnRunner({
      record: on,
      agents: new Map([
        [
          "claude",
          new ClaudeAdapter({
            run,
            startProgram,
            newUuid: randomUUID,
            clock: { sleep: (ms) => new Promise((done) => void clock.after(ms, done)) },
          }),
        ],
      ]),
      resolveBot: async () => ({ folder: bin, agent: "claude", instructions: "" }),
      live: new Live(),
      clock,
      env: { PATH: bin },
    });
    const worker = on.startWorker({
      handlers: runner.handlers,
      wakes: runner.wakes,
      now: clock.now,
      wait: (ms) => new Promise((done) => void clock.after(ms, done)),
    });
    return async () => {
      const stopped = worker.stop();
      await runner.close();
      await stopped;
    };
  };
  const close = works(record);
  /** The next engine on the record as it is now, this one killed: what its chat's runs are then. */
  const killed = () => {
    const copy = recordPath();
    for (const end of ["", "-wal"])
      if (existsSync(path + end)) copyFileSync(path + end, copy + end);
    const next = testRecord(copy, { newId: randomUUID });
    const over = works(next);
    onTestFinished(async () => {
      await over();
      next.close();
    });
    return () => next.snapshot(taskId).turns;
  };
  onTestFinished(async () => {
    version.resolve({ code: 1, stdout: "", stderr: "" });
    await close();
    record.close();
  });
  const taskId = taskIdOf(createTask(record));
  const send = (text: string, queue = false) => {
    const payload = { taskId, text, ...(queue && { queue }) };
    record.commit({ id: randomUUID(), kind: "message.send", payload, at: clock.now() });
  };
  send("First");
  await vi.waitFor(() => expect(programs[0]?.got).toHaveLength(1));
  /** How often any program got a message with `text`, the history ahead of it left out. */
  const times = (text: string) =>
    programs
      .flatMap(({ got }) => got)
      .filter((words) => words.split("</task-history>").at(-1)!.includes(text)).length;
  const turns = () => record.snapshot(taskId).turns;
  const sent = () => record.snapshot(taskId).messages;
  const messages = () => sent().map(({ text }) => text);
  const statuses = () => turns().map((turn) => turn.failureKind ?? turn.status);
  const stop = (turnId: string) =>
    record.commit({ id: randomUUID(), kind: "turn.stop", payload: { turnId }, at: clock.now() });
  /** Try again on the message `messageId`, as an app sends it. */
  const again = (messageId: string) => {
    const { text } = sent().find((each) => each.id === messageId)!;
    const payload = { taskId, text, again: messageId };
    return record.commit({ id: randomUUID(), kind: "message.send", payload, at: clock.now() })
      .receipt;
  };
  /** Send now on the waiting message `text`. */
  const sendNow = (text: string) => {
    const messageId = sent().find((each) => each.text === text)!.id;
    const payload = { messageId };
    record.commit({ id: randomUUID(), kind: "queued.send-now", payload, at: clock.now() });
  };
  return {
    ...{
      at,
      programs,
      resumed,
      killed,
      clock,
      send,
      again,
      sendNow,
      times,
      statuses,
      version,
      turns,
      sent,
      messages,
      stop,
    },
    close,
  };
}

/**
 * `firstRuns` with more waiting, three unless `texts` says, and "First" ended with its program,
 * which said its conversation's id before if it `says` so.
 */
async function threeWait(texts = ["Second", "Third", "Fourth"], says = false) {
  const e = await firstRuns();
  if (says) e.programs[0]!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  for (const text of texts) e.send(text, true);
  e.version.resolve({ code: 1, stdout: "", stderr: "" });
  e.programs[0]!.ends();
  await vi.waitFor(() =>
    expect(e.statuses()).toEqual(["process-ended", ...texts.map(() => "queued")]),
  );
  await settled();
  const passes = async (ms: number) => {
    e.clock.advance(ms);
    await settled();
  };
  /** The wait after a program's end is over, and the `count`th program has opened. */
  const opens = async (count: number) => {
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.programs).toHaveLength(count));
    await settled();
  };
  /** Each of these was given to a program that often so far. */
  const given = (counts: Record<string, number>) =>
    vi.waitFor(() =>
      expect(Object.fromEntries(Object.keys(counts).map((text) => [text, e.times(text)]))).toEqual(
        counts,
      ),
    );
  return { ...e, passes, opens, given };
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

it("#6185: a message Claude Code took and never answered goes along with Try again, once", async () => {
  const e = await endsWithExtra(["queued", "started"]);
  const first = e.sent()[0]!.id;
  const { error, made } = e.again(first);
  expect(error).toBeNull();
  // Pressed once more, it is the message the first press made.
  expect(e.again(first)).toMatchObject({ error: null, made: [made[0]] });
  const words = e.sent().flatMap(({ role, text }) => (role === "person" ? [text] : []));
  expect(words).toEqual(["First", "Extra", "First\n\nExtra"]);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.programs).toHaveLength(2));
  await vi.waitFor(() => expect(e.programs[1]!.got).toHaveLength(1));
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.times("Extra")).toBe(2);
  expect(e.programs).toHaveLength(2);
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

it("#6186: messages wait in their places while Claude Code can't start, and then each goes once", async () => {
  const e = await threeWait();
  e.at.next = (program) => program.ends();
  for (const started of [2, 3]) {
    await e.opens(started);
    await vi.waitFor(() =>
      expect(e.statuses()).toEqual(["process-ended", "queued", "queued", "queued"]),
    );
    expect(e.turns()[1]).toMatchObject({ handed: false });
  }
  e.at.next = (program) => program.starts();
  await e.opens(4);
  await e.given({ Second: 1, Third: 0, Fourth: 0 });
  expect(e.programs[3]!.got).toHaveLength(1);
  expect(e.statuses()).toEqual(["process-ended", "running", "queued", "queued"]);
});

it("#6186: a message fails, never given, once Claude Code couldn't start for a minute, and the next one waits", async () => {
  const e = await threeWait();
  e.at.next = (program) => program.ends();
  for (let tries = 1; tries * PROGRAM_ENDED_WAIT_MS <= PROGRAM_STARTS_WITHIN_MS; tries += 1)
    await e.opens(1 + tries);
  await vi.waitFor(() =>
    expect(e.statuses()).toEqual(["process-ended", "process-ended", "queued", "queued"]),
  );
  expect(e.turns()[1]).toMatchObject({ status: "failed", handed: false });
  expect(e.programs.slice(1).flatMap(({ got }) => got)).toEqual([]);
});

it("#6186: a message goes to Claude Code the moment it says that it started, and not before", async () => {
  const e = await threeWait();
  e.at.next = () => {};
  await e.opens(2);
  expect(e.times("Second")).toBe(0);
  expect(e.turns()[1]).toMatchObject({ handed: false });
  // No time passes on the test's clock from here until the message is there.
  e.programs[1]!.starts();
  await e.given({ Second: 1 });
  expect(e.turns()[1]).toMatchObject({ handed: true });
  // Given to it now: it isn't given again, whatever becomes of the program.
  e.programs[1]!.ends();
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("process-ended"));
  e.at.next = (program) => program.starts();
  await e.opens(3);
  await e.given({ Second: 1, Third: 1 });
});

it.each<[string, (program: Program) => void]>([
  ["said nothing", () => {}],
  ["told only of a hook", (program) => program.says({ type: "system", subtype: "hook_started" })],
])(
  "#6186: a message given after a while to a Claude Code that %s, and then ended, asks to check before it is sent again",
  async (_, next) => {
    const e = await threeWait();
    e.at.next = next;
    await e.opens(2);
    await e.passes(START_ANSWER_MS - 1);
    expect(e.times("Second")).toBe(0);
    await e.passes(1);
    await e.given({ Second: 1 });
    e.programs[1]!.ends();
    await vi.waitFor(() => expect(e.statuses()[1]).toBe("process-ended"));
    const line = stoppedUnsaidLine("Claude Code", "Bot");
    expect(e.turns()[1]).toMatchObject({ handed: true, failureMessage: line, failureDetail: line });
    // What waits behind it still waits, and it isn't given again.
    expect(e.programs).toHaveLength(2);
    e.at.next = (program) => program.starts();
    await e.opens(3);
    await e.given({ Second: 1, Third: 1 });
  },
);

it("#6186: messages sent with Send now into a run that waits for Claude Code again go behind it, in the order they were sent so", async () => {
  const e = await threeWait(["Second", "Third", "Fourth", "Fifth"]);
  const order = () => {
    const text = new Map(e.sent().map(({ id, text }) => [id, text]));
    return e.turns().map(({ messageId }) => text.get(messageId));
  };
  e.at.next = () => {};
  await e.opens(2);
  e.sendNow("Fourth");
  e.sendNow("Third");
  e.programs[1]!.ends();
  await vi.waitFor(() => expect(order()).toEqual(["First", "Second", "Fourth", "Third", "Fifth"]));
  // Once more: it starts, takes one more, and ends before it was given anything.
  await e.opens(3);
  e.sendNow("Fifth");
  e.programs[2]!.ends();
  await vi.waitFor(() => expect(order()).toEqual(["First", "Second", "Fourth", "Third", "Fifth"]));
  await settled();
  expect(e.statuses()).toEqual(["process-ended", "queued", "queued", "queued", "queued"]);
  e.at.next = (program) => program.starts();
  await e.opens(4);
  await e.given({ Second: 1, Third: 0, Fourth: 0, Fifth: 0 });
});

it("#6186: when Claude Code never says anything and ends, the message its run began with asks to check, and one sent in after it goes by itself", async () => {
  const e = await threeWait(["Second"]);
  e.at.next = () => {};
  await e.opens(2);
  await e.passes(START_ANSWER_MS);
  await e.given({ Second: 1 });
  e.send("Extra");
  await e.given({ Extra: 1 });
  e.programs[1]!.ends();
  await vi.waitFor(() =>
    expect(e.statuses()).toEqual(["process-ended", "process-ended", "queued"]),
  );
  const line = stoppedUnsaidLine("Claude Code", "Bot");
  expect(e.turns()[1]).toMatchObject({ failureMessage: line });
  await settled();
  e.at.next = (program) => program.starts();
  await e.opens(3);
  // Its own run is told "Second" only as said before, and that one's run goes on saying why.
  await e.given({ Second: 1, Extra: 2 });
  expect(e.programs[2]!.got[0]).toContain("Second");
  expect(e.statuses()).toEqual(["process-ended", "process-ended", "running"]);
  expect(e.turns()[1]).toMatchObject({ failureMessage: line });
});

it("#6186: when Claude Code says after a while that it took the first message and then ends, only one sent in after it goes again", async () => {
  const e = await threeWait(["Second"]);
  e.at.next = () => {};
  await e.opens(2);
  await e.passes(START_ANSWER_MS);
  await e.given({ Second: 1 });
  const [program] = e.programs.slice(1);
  const [uuid] = program!.uuids;
  program!.says({ type: "command_lifecycle", state: "started", command_uuid: uuid });
  e.send("Extra");
  await e.given({ Extra: 1 });
  program!.ends();
  await vi.waitFor(() =>
    expect(e.statuses()).toEqual(["process-ended", "process-ended", "queued"]),
  );
  // It had the first one: nothing to check.
  expect(e.turns()[1]).toMatchObject({ handed: true, failureMessage: null });
  await settled();
  e.at.next = (next) => next.starts();
  await e.opens(3);
  await e.given({ Second: 1, Extra: 2 });
});

it.each<[string, number, (e: Awaited<ReturnType<typeof firstRuns>>) => void]>([
  ["at once", 0, (e) => e.version.resolve({ code: 1, stdout: "", stderr: "" })],
  ["nine seconds later", 9000, (e) => e.version.resolve({ code: 1, stdout: "", stderr: "" })],
  // Its version is asked from just before those 30 seconds are over, for ten more.
  ["never", 9998, (e) => e.clock.advance(1)],
])(
  "#6186: a message whose Claude Code ended just before its time to start was over waits and goes again, once, its version known %s",
  async (_, ms, over) => {
    const e = await firstRuns();
    e.programs[0]!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
    e.send("Second", true);
    e.programs[0]!.ends();
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
    await settled();
    e.at.next = () => {};
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    await settled();
    e.clock.advance(START_ANSWER_MS - 1);
    await settled();
    e.programs[1]!.ends();
    await settled();
    e.clock.advance(1);
    await settled();
    e.clock.advance(ms);
    await settled();
    expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
    over(e);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
    expect(e.turns()[1]).toMatchObject({ handed: false });
    expect(e.times("Second")).toBe(0);
    await settled();
    e.at.next = (program) => program.starts();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.times("Second")).toBe(1));
    expect(e.programs).toHaveLength(3);
  },
);

it("#6186: Stop while Claude Code starts ends the run at once, and its message is kept and never given", async () => {
  const e = await threeWait();
  e.at.next = () => {};
  await e.opens(2);
  e.stop(e.turns()[1]!.id);
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("stopped"));
  expect(e.turns()[1]).toMatchObject({ handed: false });
  expect(e.messages()).toContain("Second");
  // The next one goes at once, in the same program or its own.
  e.at.next = (program) => program.starts();
  for (const program of e.programs.slice(1)) program.starts();
  await e.given({ Second: 0, Third: 1 });
});

/** `threeWait` with "Second" stopped while its Claude Code, the second program, still starts. */
async function stoppedAsItStarts() {
  const e = await threeWait();
  e.at.next = () => {};
  await e.opens(2);
  e.stop(e.turns()[1]!.id);
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("stopped"));
  await settled();
  return e;
}

it("#6186: after that Stop the next message waits for Claude Code to start as well, and then goes once", async () => {
  const e = await stoppedAsItStarts();
  expect(e.programs).toHaveLength(2);
  expect(e.times("Third")).toBe(0);
  expect(e.turns()[2]).toMatchObject({ handed: false });
  e.programs[1]!.starts();
  await e.given({ Second: 0, Third: 1 });
  expect(e.programs).toHaveLength(2);
});

it("#6186: after that Stop the next message keeps its place when Claude Code ends before it starts, and then goes once", async () => {
  const e = await stoppedAsItStarts();
  e.programs[1]!.ends();
  await vi.waitFor(() =>
    expect(e.statuses()).toEqual(["process-ended", "stopped", "queued", "queued"]),
  );
  expect(e.turns()[2]).toMatchObject({ handed: false });
  await settled();
  e.at.next = (program) => program.starts();
  await e.opens(3);
  await e.given({ Second: 0, Third: 1, Fourth: 0 });
});

it("#6186: a message whose engine closes while Claude Code starts is left for the next start", async () => {
  const e = await threeWait();
  e.at.next = () => {};
  await e.opens(2);
  await e.close();
  await settled();
  expect(e.times("Second")).toBe(0);
  expect(e.turns()[1]).toMatchObject({ handed: false, endedAt: null });
});

it.each([
  ["refuses the bot's model", "error: option '--model <model>' is invalid", "model-refused", {}],
  ["is too old", "error: unknown option", "other", { stdout: "2.1.325 (Claude Code)" }],
])(
  "#6186: a message whose Claude Code %s as it starts fails with why at once",
  async (_, stderr, failureKind, version) => {
    const e = await firstRuns();
    e.programs[0]!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
    e.send("Second", true);
    e.version.resolve({ code: 0, stdout: "", stderr: "", ...version });
    e.programs[0]!.ends();
    await vi.waitFor(() => expect(e.statuses()[0]).toBe("process-ended"));
    await settled();
    e.at.next = (program) => program.ends(stderr);
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", failureKind]));
    expect(e.times("Second")).toBe(0);
  },
);

const GONE = "No conversation found with session ID: conversation-1\n";
/** The same as Claude Code's own result, which its end follows. */
const SAYS_GONE = {
  type: "result",
  subtype: "error_during_execution",
  startup_failure_reason: "resume_target_not_found",
  errors: [GONE],
  is_error: true,
  num_turns: 0,
};

/** "Second" waits as Claude Code starts again, its conversation gone just before 30 seconds were over. */
async function startsAgain() {
  const e = await threeWait(["Second"], true);
  e.at.next = () => {};
  await e.opens(2);
  await e.passes(START_ANSWER_MS - 1);
  e.programs[1]!.ends(GONE);
  await vi.waitFor(() => expect(e.programs).toHaveLength(3));
  expect(e.resumed).toEqual([undefined, "conversation-1", undefined]);
  await e.passes(1);
  /** From now on Claude Code starts, and says of the old conversation again that it is gone. */
  const starts = () => {
    e.at.next = (program) => (e.resumed.at(-1) ? program.ends(GONE) : program.starts());
  };
  return { ...e, starts };
}

it("#8789: a message isn't given while Claude Code starts again in a new conversation, and goes again by itself when that start ends too", async () => {
  const e = await startsAgain();
  expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
  expect(e.times("Second")).toBe(0);
  e.programs[2]!.ends();
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
  await settled();
  e.starts();
  await e.passes(PROGRAM_ENDED_WAIT_MS);
  await e.given({ Second: 1 });
  expect(e.programs).toHaveLength(5);
  expect(e.programs[4]!.got[0]).toContain("First");
  expect(e.turns()[1]).toMatchObject({ status: "running", handed: true });
});

/**
 * "Second" as Claude Code starts for it, asked to go on with the first conversation, or again after
 * that one turned out gone. Why a program ended isn't known until `version` says.
 */
async function startsWithVersionOpen(again = false) {
  const e = await firstRuns();
  e.programs[0]!.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  e.send("Second", true);
  e.programs[0]!.ends();
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
  await settled();
  e.at.next = () => {};
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.programs).toHaveLength(2));
  await settled();
  if (again) {
    e.programs[1]!.ends(GONE);
    await settled();
    expect(e.programs).toHaveLength(3);
  }
  return { ...e, program: e.programs.at(-1)! };
}

it.each([
  ["", false],
  [" again in a new conversation", true],
])(
  "#8789: a message whose Claude Code answers and ends at once as it starts%s was never given, and goes again by itself",
  async (_, again) => {
    const e = await startsWithVersionOpen(again);
    e.program.starts();
    await Promise.resolve();
    e.program.ends();
    await settled();
    expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
    e.version.resolve({ code: 1, stdout: "", stderr: "" });
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
    expect(e.turns()[1]).toMatchObject({ handed: false });
    expect(e.times("Second")).toBe(0);
    await settled();
    e.at.next = (program) => (e.resumed.at(-1) ? program.ends(GONE) : program.starts());
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.times("Second")).toBe(1));
  },
);

it.each<[string, number, (e: Awaited<ReturnType<typeof startsWithVersionOpen>>) => Promise<void>]>([
  [
    "answered, and then said that its conversation is gone",
    START_ANSWER_MS - 1,
    async ({ program }) => {
      program.starts();
      program.says(SAYS_GONE);
      program.ends();
    },
  ],
  [
    "had its 30 seconds, and then ended as its conversation is gone",
    // The message goes again by itself only within a minute of the first program's end.
    5000,
    async ({ clock, program }) => {
      clock.advance(START_ANSWER_MS);
      await Promise.resolve();
      await Promise.resolve();
      program.ends(GONE);
    },
  ],
])(
  "#8789: a second start isn't given the message for what the first one showed: that one %s",
  async (_, ms, first) => {
    const e = await startsWithVersionOpen();
    await first(e);
    await settled();
    expect(e.programs).toHaveLength(3);
    expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
    // It has 30 seconds of its own, and is given nothing in them before it answers.
    e.clock.advance(ms);
    await settled();
    expect(e.turns()[1]).toMatchObject({ handed: false });
    e.programs[2]!.ends();
    e.version.resolve({ code: 1, stdout: "", stderr: "" });
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
    expect(e.turns()[1]).toMatchObject({ handed: false });
    expect(e.times("Second")).toBe(0);
  },
);

type Opening = Awaited<ReturnType<typeof startsWithVersionOpen>>;

/** Answers and says that its conversation is gone; `count` microtasks later its end can follow. */
const goneThen =
  (count: number) =>
  async ({ program }: Opening) => {
    program.starts();
    program.says(SAYS_GONE);
    for (let i = 0; i < count; i += 1) await Promise.resolve();
  };

it.each<[string, (e: Opening) => Promise<void>]>([
  ["answered, and ends five microtasks after it says so", goneThen(5)],
  ["answered, and ends six microtasks after it says so", goneThen(6)],
  [
    "says so just before its 30 seconds are over, and ends after them",
    async ({ clock, program }) => {
      clock.advance(START_ANSWER_MS - 1);
      program.says(SAYS_GONE);
      await settled();
      clock.advance(1);
      await settled();
    },
  ],
])(
  "#8789: a message isn't given to a Claude Code that said its conversation is gone, and goes again by itself when the next start ends too: that one %s",
  async (_, first) => {
    const e = await startsWithVersionOpen();
    await first(e);
    e.program.ends();
    await settled();
    expect(e.programs).toHaveLength(3);
    expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
    e.programs[2]!.ends();
    e.version.resolve({ code: 1, stdout: "", stderr: "" });
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
    expect(e.turns()[1]).toMatchObject({ handed: false });
    expect(e.times("Second")).toBe(0);
    await settled();
    e.at.next = (program) => (e.resumed.at(-1) ? program.ends(GONE) : program.starts());
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.times("Second")).toBe(1));
    expect(e.turns()[1]).toMatchObject({ status: "running", handed: true });
  },
);

it("#8789: a message already given to a Claude Code that then says its conversation is gone waits for that one's end, and goes once to the next", async () => {
  const e = await startsWithVersionOpen();
  e.program.starts();
  await vi.waitFor(() => expect(e.program.got).toHaveLength(1));
  e.program.says(SAYS_GONE);
  await settled();
  expect(e.programs).toHaveLength(2);
  e.program.ends();
  await vi.waitFor(() => expect(e.programs[2]?.got).toHaveLength(1));
  expect(e.programs[2]!.uuids).toEqual(e.program.uuids);
  expect(e.programs[2]!.got[0]).toContain("First");
  expect(e.turns()[1]).toMatchObject({ status: "running", handed: true });
  expect(e.programs).toHaveLength(3);
});

it("#8789: a second start that answers and ends at once isn't given the message either, when the first one did the same", async () => {
  const e = await startsWithVersionOpen();
  e.program.starts();
  await Promise.resolve();
  e.program.ends(GONE);
  await settled();
  expect(e.programs).toHaveLength(3);
  e.programs[2]!.starts();
  await Promise.resolve();
  e.programs[2]!.ends();
  await settled();
  expect(e.turns()[1]).toMatchObject({ status: "running", handed: false });
  e.version.resolve({ code: 1, stdout: "", stderr: "" });
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued"]));
  expect(e.times("Second")).toBe(0);
});

it("#8789: Stop as the runner waits for that second start ends the run, never given", async () => {
  const e = await startsWithVersionOpen();
  e.clock.advance(START_ANSWER_MS);
  await Promise.resolve();
  await Promise.resolve();
  e.program.ends(GONE);
  await settled();
  e.stop(e.turns()[1]!.id);
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("stopped"));
  expect(e.turns()[1]).toMatchObject({ handed: false });
  e.programs[2]!.starts();
  await settled();
  expect(e.times("Second")).toBe(0);
});

it("#8789: it goes to that second start the moment it says that it started, once, with what was said before", async () => {
  const e = await startsAgain();
  await e.passes(START_ANSWER_MS - 2);
  expect(e.times("Second")).toBe(0);
  e.programs[2]!.starts();
  await e.given({ Second: 1 });
  expect(e.programs[2]!.got[0]).toContain("First");
  await e.passes(START_ANSWER_MS);
  expect(e.programs).toHaveLength(3);
  expect(e.times("Second")).toBe(1);
});

it("#8789: a second start that says nothing for its own 30 seconds is given it then, and once that ends the card asks to check", async () => {
  const e = await startsAgain();
  await e.passes(START_ANSWER_MS - 2);
  expect(e.times("Second")).toBe(0);
  await e.passes(1);
  await e.given({ Second: 1 });
  e.programs[2]!.ends();
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("process-ended"));
  const line = stoppedUnsaidLine("Claude Code", "Bot");
  expect(e.turns()[1]).toMatchObject({ handed: true, failureMessage: line });
  await e.passes(PROGRAM_ENDED_WAIT_MS);
  expect(e.programs).toHaveLength(3);
});

it("#8789: a second start that ends when Claude Code couldn't start for a minute fails it, never given, with why", async () => {
  const e = await startsAgain();
  await e.passes(PROGRAM_STARTS_WITHIN_MS - PROGRAM_ENDED_WAIT_MS - START_ANSWER_MS);
  e.programs[2]!.ends();
  await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "process-ended"]));
  expect(e.turns()[1]).toMatchObject({ status: "failed", handed: false });
  // Nothing was given, so nothing asks to check.
  expect(e.turns()[1]!.failureMessage).toBeNull();
  expect(e.times("Second")).toBe(0);
});

it("#8789: Stop during that second start ends the run at once, and its message is never given", async () => {
  const e = await startsAgain();
  e.stop(e.turns()[1]!.id);
  await vi.waitFor(() => expect(e.statuses()[1]).toBe("stopped"));
  e.programs[2]!.starts();
  await settled();
  expect(e.turns()[1]).toMatchObject({ handed: false });
  expect(e.times("Second")).toBe(0);
});

it("#8789: an engine killed during that second start gives the message once, at its next start", async () => {
  const e = await startsAgain();
  e.starts();
  const turns = e.killed();
  await e.given({ Second: 1 });
  expect(e.programs).toHaveLength(5);
  expect(e.programs[4]!.got[0]).toContain("First");
  expect(turns()[1]).toMatchObject({ status: "running", handed: true });
  expect(turns()).toHaveLength(2);
});
