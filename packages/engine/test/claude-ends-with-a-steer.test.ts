// A message sent into a Claude Code run just before its program ends (#6093), through the engine's
// runner and the Claude Code adapter, on a stand-in for the program. Claude Code says when it takes
// one (#6228). One it took but showed no work on is for the person to try again (#6185).
// One it surely never took goes in a run of its own. A message whose Claude Code ends before
// it shows that it started was never given to it, so it waits and goes again (#6186).
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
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
import { NOT_AS_IT_RAN, stoppedUnsaidLine } from "../src/turns/commands.ts";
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
  const db = new DatabaseSync(path);
  db.exec("UPDATE bots SET agent = 'claude', subscription = 'claude'");
  db.close();
  const runner = createTurnRunner({
    record,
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
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  const close = async () => {
    const stopped = worker.stop();
    await runner.close();
    await stopped;
  };
  onTestFinished(async () => {
    version.resolve({ code: 1, stdout: "", stderr: "" });
    await close();
    record.close();
  });
  const taskId = taskIdOf(createTask(record));
  const commit = (kind: string, more: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload: { taskId, ...more }, at: clock.now() });
  const send = (text: string, queue = false) =>
    commit("message.send", { text, ...(queue && { queue }) });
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
      path,
      taskId,
      commit,
      clock,
      send,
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

/** `firstRuns` with more waiting, three unless `texts` says, and "First" ended with its program. */
async function threeWait(texts = ["Second", "Third", "Fourth"]) {
  const e = await firstRuns();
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

/** The program can report each message as queued, then taken, and stop between any two frames. */
async function withExtra(started = true) {
  const e = await firstRuns();
  const program = e.programs[0]!;
  program.says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  const take = async (text: string, starts = true) => {
    await vi.waitFor(() => expect(e.times(text)).toBe(1));
    const uuid = program.uuids.at(-1);
    program.says({ type: "command_lifecycle", state: "queued", command_uuid: uuid });
    if (starts) program.says({ type: "command_lifecycle", state: "started", command_uuid: uuid });
    await settled();
  };
  e.send("Extra");
  await take("Extra", started);
  const end = async () => {
    program.ends();
    await vi.waitFor(() => expect(e.statuses()[0]).toBe("process-ended"));
    await settled();
  };
  return { ...e, program, take, end };
}

it("#6228: a message Claude Code had and never took before it ended goes in a run of its own, once", async () => {
  const e = await withExtra(false);
  await e.end();
  expect(e.statuses()).toEqual(["process-ended", "queued"]);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.programs).toHaveLength(2));
  await vi.waitFor(() => expect(e.programs[1]!.got).toHaveLength(1));
  expect(e.programs[1]!.got[0]).toContain("Extra");
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.times("Extra")).toBe(2);
});

it("#6185: when Claude Code took a message and ended at once, only the person can try that message again", async () => {
  const e = await withExtra();
  await e.end();
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await settled();
  expect(e.times("Extra")).toBe(1);
  expect(e.turns()).toMatchObject([
    { failureKind: "process-ended" },
    {
      messageId: e.sent()[1]!.id,
      status: "failed",
      handed: true,
      failureMessage: stoppedUnsaidLine("Claude Code", "Bot"),
    },
  ]);
});

it.each([
  { type: "thinking", thinking: "Starting" },
  { type: "text", text: "On it" },
  { type: "tool_use", id: "call", name: "Read", input: { file_path: "note" } },
])(
  "#6228: after Claude Code starts a $type step the message stays in the run and isn't given again",
  async (block) => {
    const e = await withExtra();
    e.program.says({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "answer", role: "assistant", content: [block] },
    });
    await e.end();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await settled();
    expect(e.statuses()).toEqual(["process-ended"]);
    expect(e.times("Extra")).toBe(1);
  },
);

it("#6185: a reply stamped for the earlier message leaves the later one unanswered", async () => {
  const e = await withExtra();
  const first = e.program.uuids.at(-1);
  e.send("Third");
  await e.take("Third");
  e.program.says({
    type: "assistant",
    parent_tool_use_id: null,
    user_message_uuid: first,
    message: { id: "answer", role: "assistant", content: [{ type: "text", text: "On it" }] },
  });
  await e.end();
  expect(e.statuses()).toEqual(["process-ended", "other"]);
  expect(e.turns()[1]!.messageId).toBe(e.sent().find((m) => m.text === "Third")!.id);
  expect(e.programs).toHaveLength(1);
});

it.each([false, true])(
  "#6185: two messages taken before the program ends each get their own choice (unstamped step: %s)",
  async (step) => {
    const e = await withExtra();
    e.send("Third");
    await e.take("Third");
    if (step)
      e.program.says({
        type: "assistant",
        parent_tool_use_id: null,
        message: { id: "answer", role: "assistant", content: [{ type: "text", text: "On it" }] },
      });
    await e.end();
    expect(e.statuses()).toEqual(["process-ended", "other", "other"]);
    expect(e.turns().map((t) => t.messageId)).toEqual(
      e
        .sent()
        .filter((m) => m.role === "person")
        .map((m) => m.id),
    );
    expect(e.programs).toHaveLength(1);
  },
);

it("#6185: a restart between taking a message and working on it leaves it for the person", async () => {
  const e = await withExtra();
  // The next engine sees just what was on disk at the interruption.
  const path = recordPath();
  const db = new DatabaseSync(e.path);
  db.prepare("VACUUM INTO ?").run(path);
  db.close();
  const next = testRecord(path, { newId: randomUUID });
  next.commit({ id: randomUUID(), kind: "turns.recover", payload: {}, at: e.clock.now() });
  expect(next.snapshot(e.taskId).turns).toMatchObject([
    { status: "stopped" },
    {
      status: "failed",
      handed: true,
      messageId: e.sent()[1]!.id,
      failureMessage: expect.stringContaining("Clawtrate restarted"),
    },
  ]);
});

it("#6185: a reply taken just before the program ends can go again once with its file in the same thread", async () => {
  const e = await withExtra();
  e.program.says({
    type: "assistant",
    parent_tool_use_id: null,
    message: { id: "answer", role: "assistant", content: [{ type: "text", text: "Ready" }] },
  });
  await vi.waitFor(() => expect(e.messages()).toContain("Ready"));
  const replyTo = e.sent().find((m) => m.text === "Ready")!.id;
  const file = e.commit("file.put", {
    name: "note.txt",
    type: "text/plain",
    size: 4,
    hash: "a".repeat(64),
  });
  const files = [(file.events[0]!.payload.file as { id: string }).id];
  const reply = { text: "Third", replyTo, files };
  const again = e.commit("message.send", reply).receipt.made[0]!;
  await e.take("Third");
  await e.end();
  expect(e.turns().at(-1)).toMatchObject({ messageId: again, status: "failed" });
  const retryOn: { subscription: string; worksOn: string | null } = {
    subscription: "claude",
    worksOn: null,
  };
  const retry = (target = retryOn) =>
    e.commit("message.send", { ...reply, again, retryOn: target }).receipt;
  const db = new DatabaseSync(e.path);
  try {
    // The app has caught up with a move. Even the new, correctly named destination is wrong.
    db.exec("UPDATE bots SET subscription = 'codex'");
    expect(retry({ ...retryOn, subscription: "codex" }).error).toBe(NOT_AS_IT_RAN);
    db.exec("UPDATE bots SET subscription = 'claude', works_on = 'away'");
    expect(retry({ ...retryOn, worksOn: "away" }).error).toBe(NOT_AS_IT_RAN);
    db.exec("UPDATE bots SET works_on = NULL");
  } finally {
    db.close();
  }
  const sent = retry();
  expect(sent.error).toBeNull();
  expect(retry().made[0]).toBe(sent.made[0]);
  expect(e.sent().at(-1)).toMatchObject({
    id: sent.made[0],
    replyTo: { messageId: replyTo },
    files: [{ name: "note.txt", size: 4 }],
  });
  expect(e.messages().filter((text) => text === "Third")).toHaveLength(2);
  e.clock.advance(PROGRAM_ENDED_WAIT_MS);
  await vi.waitFor(() => expect(e.times("Third")).toBe(2));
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
