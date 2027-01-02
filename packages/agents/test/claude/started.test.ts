// How a session says that its Claude Code started (`AgentSession.started`), so that a message goes
// only to one that did (#6186). A stand-in for the SDK's query answers the start request, or ends
// before it; no program is used.
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { OpenSessionInput } from "../../src/adapter.ts";
import type { RunQuery } from "../../src/claude/launch.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import { ASKS_EVERY_TIME_FROM, VERSION_READ_MS } from "../../src/claude/version.ts";
import { ClaudeAdapter, START_ANSWER_MS, type StartProgram } from "../../src/index.ts";
import { claude, OWN, saysVersion, Watched } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const NOT_FOUND = "No conversation found with session ID: s1\n";
const settled = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
};

/** An opened session on a stand-in, each start of it, and whether it said that it started. */
async function opened(
  more: Partial<OpenSessionInput> = {},
  {
    version = ASKS_EVERY_TIME_FROM,
    answers = true,
    startProgram = saysVersion(() => version) as StartProgram,
    /** What closing one does: ends it, only refuses its start request, or nothing yet. */
    closes = "ends" as "ends" | "refuses" | "nothing",
  } = {},
) {
  const programs: {
    answer(): void;
    says(frame: object): void;
    /** Its output ends; its answer to the start request may still come. */
    goesQuiet(stderr: string): void;
    /** Its start request fails; its output doesn't end. */
    refuses(stderr?: string): void;
    ends(stderr?: string): void;
    closed: boolean;
    resume: unknown;
  }[] = [];
  const waits: { ms: number; over: () => void; signal?: AbortSignal | undefined }[] = [];
  const run: RunQuery = ({ options }) => {
    const { stderr, resume } = options as Options;
    const out = new AsyncQueue<SDKMessage>();
    const start = Promise.withResolvers<object>();
    start.promise.catch(() => {});
    const refuses = (words = "") => {
      stderr?.(words);
      start.reject(new Error("Claude Code process exited with code 1"));
    };
    const ends = (words = "") => {
      refuses(words);
      out.end();
    };
    const program: (typeof programs)[number] = {
      resume,
      closed: false,
      ends,
      refuses,
      answer: () => start.resolve({ commands: [] }),
      says: (frame) =>
        out.push({ session_id: "s1", uuid: "u1", ...frame } as unknown as SDKMessage),
      goesQuiet: (words) => {
        stderr?.(words);
        out.end();
      },
    };
    programs.push(program);
    return {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      ...(answers && { initializationResult: () => start.promise }),
      close: () => {
        program.closed = true;
        ({ ends, refuses, nothing: () => {} })[closes]();
      },
    } as unknown as ReturnType<RunQuery>;
  };
  const adapter = new ClaudeAdapter({
    run,
    log: () => {},
    clock: { sleep: (ms, signal) => new Promise((over) => waits.push({ ms, over, signal })) },
    startProgram,
  });
  const watched = new Watched(
    await adapter.openSession({
      ...{ ...OWN, instructions: "" },
      ...more,
    }),
  );
  const { session } = watched;
  const at = { started: false };
  void session.started!().then(() => (at.started = true));
  await settled();
  const last = () => watched.events.at(-1);
  /** The timers for an answer to the start request that still run. */
  const timers = () => waits.filter((w) => w.ms === START_ANSWER_MS && !w.signal?.aborted).length;
  return { at, last, programs, session, timers, waits, watched };
}

const CLOSED = { type: "session", status: "closed" };

describe("a session says that its Claude Code started", () => {
  it("#6186: once it answered the start request", async () => {
    const e = await opened();
    expect(e.at.started).toBe(false);
    e.programs[0]!.answer();
    await settled();
    expect(e.at.started).toBe(true);
    expect(e.last()).not.toMatchObject(CLOSED);
    // And at once from then on.
    await e.session.started!();
  });

  it("#6186: at once when it is asked for no such answer", async () => {
    const e = await opened({}, { answers: false });
    expect(e.at.started).toBe(true);
  });

  it("#6186: no longer waits once it ended first, and is closed by then", async () => {
    const e = await opened();
    const closedBefore = e.session.started!().then(() => e.last());
    e.programs[0]!.ends();
    expect(await closedBefore).toEqual(CLOSED);
  });

  it("#6186: no longer waits once it is closed", async () => {
    const e = await opened();
    await e.session.close();
    await settled();
    expect(e.at.started).toBe(true);
  });

  it("#6186: or after a while without an answer, still open", async () => {
    const e = await opened();
    const [wait] = e.waits.filter(({ ms }) => ms === START_ANSWER_MS);
    wait!.over();
    await settled();
    expect(e.at.started).toBe(true);
    expect(e.last()).not.toMatchObject(CLOSED);
  });

  it.each([
    ["says its version", true],
    ["never says it", false],
  ])(
    "#6186: and when it ended just before that while is over, not until it %s, and is closed by then",
    async (_, says) => {
      const version = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();
      const e = await opened({}, { startProgram: () => ({ ended: version.promise, stop() {} }) });
      const over = (after: number) => {
        for (const wait of e.waits) if (wait.ms === after) wait.over();
      };
      e.programs[0]!.ends();
      await settled();
      over(START_ANSWER_MS);
      await settled();
      expect(e.at.started).toBe(false);
      if (says) version.resolve({ code: 1, stdout: "", stderr: "" });
      else over(VERSION_READ_MS);
      await settled();
      expect(e.at.started).toBe(true);
      expect(e.last()).toEqual(CLOSED);
    },
  );

  it.each<[string, Partial<OpenSessionInput>]>([
    ["", {}],
    [" and its folder is looked at again", { permissionMode: "ask" }],
  ])("#6186: by its next start when its conversation is gone%s", async (_, more) => {
    const e = await opened({ resumeSessionId: "s1", ...more });
    expect(e.programs[0]!.resume).toBe("s1");
    e.programs[0]!.ends(NOT_FOUND);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    await settled();
    expect(e.at.started).toBe(false);
    e.programs[1]!.answer();
    await settled();
    expect(e.at.started).toBe(true);
    expect(e.last()).not.toMatchObject(CLOSED);
  });

  it("#8789: and keeps one timer for that while a start is open, and none after it", async () => {
    const e = await opened({ resumeSessionId: "s1" });
    void e.session.started!();
    await settled();
    // The same start has one time to answer, however often it is asked for.
    expect(e.timers()).toBe(1);
    e.programs[0]!.ends(NOT_FOUND);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    await settled();
    expect(e.timers()).toBe(1);
    expect(e.session.starting!()).toBe(true);
    e.programs[1]!.answer();
    await settled();
    expect(e.timers()).toBe(0);
    expect(e.session.starting!()).toBe(false);
    for (const over of [
      (one: typeof e) => one.programs[0]!.ends(),
      (one: typeof e) => one.session.close(),
    ]) {
      const one = await opened();
      expect(one.timers()).toBe(1);
      await over(one);
      await settled();
      expect(one.timers()).toBe(0);
      expect(one.session.starting!()).toBe(false);
    }
  });

  it.each(["refuses", "nothing"] as const)(
    "#8789: and no longer waits once it is closed, though its output never ends (%s)",
    async (closes) => {
      const e = await opened({}, { closes });
      expect(e.at.started).toBe(false);
      await e.session.close();
      await settled();
      expect(e.last()).toEqual(CLOSED);
      expect(e.timers()).toBe(0);
      expect(e.at.started).toBe(true);
    },
  );

  it("#8789: and by its next start, though the output of the one before never ends", async () => {
    const e = await opened(
      { resumeSessionId: "s1", beforeActing: () => {} },
      { closes: "refuses" },
    );
    e.programs[0]!.refuses(NOT_FOUND);
    await settled();
    expect(e.programs).toHaveLength(2);
    expect(e.at.started).toBe(false);
    e.programs[1]!.answer();
    await settled();
    expect(e.session.starting!()).toBe(false);
    expect(e.at.started).toBe(true);
  });

  it("#8789: and one that says its conversation is gone before a turn came is closed and started again right then", async () => {
    const e = await opened({ resumeSessionId: "s1" }, { closes: "nothing" });
    e.programs[0]!.answer();
    e.programs[0]!.says({
      type: "result",
      subtype: "error_during_execution",
      errors: [NOT_FOUND],
    });
    await settled();
    expect(e.programs.map(({ resume, closed }) => [resume, closed])).toEqual([
      ["s1", true],
      [undefined, false],
    ]);
    expect(e.session.starting!()).toBe(true);
  });

  it("#8789: and that next start has as long as the first had, from its own begin", async () => {
    const e = await opened({ resumeSessionId: "s1" });
    e.programs[0]!.ends(NOT_FOUND);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    await settled();
    const [first, second] = e.waits.filter(({ ms }) => ms === START_ANSWER_MS);
    first!.over();
    await settled();
    expect(e.at.started).toBe(false);
    second!.over();
    await settled();
    expect(e.at.started).toBe(true);
    expect(e.last()).not.toMatchObject(CLOSED);
  });

  it("#8789: and not while no Claude Code runs between the two, though the first one's time is over", async () => {
    const version = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();
    const says = saysVersion(() => ASKS_EVERY_TIME_FROM);
    let held = false;
    const startProgram: StartProgram = (...given) =>
      held ? { ended: version.promise, stop() {} } : says(...given);
    const more = { resumeSessionId: "s1", permissionMode: "ask" } as const;
    const e = await opened(more, { startProgram });
    held = true;
    e.programs[0]!.ends(NOT_FOUND);
    await settled();
    expect(e.programs).toHaveLength(1);
    for (const wait of e.waits) if (wait.ms === START_ANSWER_MS) wait.over();
    await settled();
    expect(e.at.started).toBe(false);
    expect(e.session.starting!()).toBe(true);
    version.resolve({ code: 0, stdout: `${ASKS_EVERY_TIME_FROM} (Claude Code)`, stderr: "" });
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    e.programs[1]!.answer();
    await settled();
    expect(e.at.started).toBe(true);
  });

  it("#6186: and asked again after its next start, not before that one answered", async () => {
    const e = await opened({ resumeSessionId: "s1" });
    e.programs[0]!.answer();
    await settled();
    expect(e.at.started).toBe(true);
    e.programs[0]!.ends(NOT_FOUND);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    const next = { started: false };
    void e.session.started!().then(() => (next.started = true));
    await settled();
    expect(next.started).toBe(false);
    e.programs[1]!.answer();
    await settled();
    expect(next.started).toBe(true);
  });

  it("#6186: and a late answer from the one before doesn't count for its next start", async () => {
    const e = await opened({ resumeSessionId: "s1" });
    e.programs[0]!.goesQuiet(NOT_FOUND);
    await vi.waitFor(() => expect(e.programs).toHaveLength(2));
    e.programs[0]!.answer();
    await settled();
    const next = { started: false };
    void e.session.started!().then(() => (next.started = true));
    await settled();
    expect([e.at.started, next.started]).toEqual([false, false]);
    e.programs[1]!.answer();
    await settled();
    expect([e.at.started, next.started]).toEqual([true, true]);
  });

  it("#6186: and one that told only of a hook says that the turn given to it may have been taken", async () => {
    const e = await opened();
    void e.session.startTurn({ turnId: "t1", text: "Hello", files: [] });
    e.programs[0]!.says({ type: "system", subtype: "hook_started" });
    await settled();
    e.programs[0]!.ends();
    expect(await e.watched.ended("t1")).toMatchObject({
      failure: { kind: "process_ended", unsure: true },
    });
  });

  it("#6186: and its end says that it refused the model when no turn has come yet", async () => {
    const e = await opened();
    e.programs[0]!.ends("error: option '--model <model>' is invalid\n");
    expect(await e.watched.closed()).toEqual({ ...CLOSED, failure: { kind: "model_refused" } });
  });

  it.each([
    ["never answered", false, { kind: "process_ended", unsure: true }],
    ["answered", true, { kind: "process_ended" }],
  ])(
    "#6186: and a turn given to one that %s says whether it may have it",
    async (_, up, failure) => {
      const e = await opened();
      if (up) e.programs[0]!.answer();
      void e.session.startTurn({ turnId: "t1", text: "Hello", files: [] });
      await settled();
      e.programs[0]!.ends();
      const end = await e.watched.ended("t1");
      expect(end).toEqual({ type: "turn_ended", turnId: "t1", outcome: "failed", failure });
    },
  );

  it("#6186: and one too old says so to the turn that comes", async () => {
    const e = await opened({}, { version: "2.1.325" });
    e.programs[0]!.ends();
    await settled();
    expect(e.at.started).toBe(true);
    expect(e.session.starting!()).toBe(false);
    await e.session.startTurn({ turnId: "t1", text: "Hello", files: [] });
    expect(await e.watched.ended("t1")).toMatchObject({
      failure: { kind: "process_ended", tooOld: true },
    });
  });
});
