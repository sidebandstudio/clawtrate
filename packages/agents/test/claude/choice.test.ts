// What Claude Code is told of a turn's model, effort and speed, and what its model report becomes.
// A stand-in for the SDK's query answers each prompt at once; no recording and no program is used.
import type {
  ModelInfo,
  Options,
  SDKControlInitializeResponse,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type * as FsPromises from "node:fs/promises";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ClaudeAdapter,
  COULD_NOT_LOOK,
  KEYCHAIN_LIST_WAIT_MS,
  MODELS_READ_MS,
  type AgentEvent,
  type Clock,
  type AgentSession,
  type ProgramCall,
  type TurnChoice,
} from "../../src/index.ts";
import type { StartProgram } from "../../src/name.ts";
import type { RunQuery } from "../../src/claude/launch.ts";
import { CHANGE_DEADLINE_MS } from "../../src/claude/session.ts";
import { claudeModels, readClaudeModels } from "../../src/claude/models.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import { ASKS_EVERY_TIME_FROM } from "../../src/claude/version.ts";
import { claude, saysVersion, writeInto } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

/** The administrator's tool-server file a look checks for, held until the test opens its gate. */
const held = vi.hoisted(() => ({ path: "/held/managed-mcp.json", open: Promise.resolve() }));
vi.mock("node:fs/promises", async (actual) => {
  const fs = await actual<typeof FsPromises>();
  return {
    ...fs,
    access: async (...args: Parameters<typeof fs.access>) => {
      if (args[0] === held.path) await held.open;
      return fs.access(...args);
    },
  };
});

const PATH_SAID = "/srv/person/.claude/settings.json";

/**
 * A stand-in for the SDK's query: it notes the options it was opened with and each call, answers
 * each prompt with a result, or with a refused model when `refuseModel` is set, and rejects the
 * live calls named in `rejects`.
 */
function standIn(
  options: {
    models?: ModelInfo[] | "never";
    refuseModel?: boolean;
    initializing?: Promise<void>;
    gone?: boolean;
    rejects?: readonly ("setModel" | "applyFlagSettings")[];
    /** The program ends when a live change is asked, which then rejects. */
    endsOnChange?: boolean;
    /** A live change is never answered. */
    hangs?: boolean;
    /** A live change is answered once this settles. */
    holds?: Promise<void>;
    clock?: Clock;
  } = {},
) {
  const opened: Options[] = [];
  const calls: unknown[] = [];
  const closed: number[] = [];
  const run: RunQuery = ({ prompt, options: given }) => {
    opened.push(given);
    const index = opened.length;
    const out = new AsyncQueue<SDKMessage>();
    void (async () => {
      for await (const message of prompt) {
        if (options.initializing && !given.resume) await options.initializing;
        calls.push("prompt");
        if (options.gone && given.resume) {
          given.stderr?.("No conversation found with session ID: old");
          out.end();
          return;
        }
        const uuid = message.uuid!;
        const said = { session_id: "s1", parent_tool_use_id: null, uuid };
        if (options.refuseModel) {
          out.push({
            ...said,
            type: "assistant",
            error: "model_not_found",
            message: { id: "m1", content: [] },
          } as unknown as SDKMessage);
        }
        out.push({
          ...said,
          type: "result",
          subtype: "success",
          is_error: options.refuseModel === true,
          result: options.refuseModel ? `There's an issue with the model. ${PATH_SAID}` : "ok",
          user_message_uuids: [uuid],
        } as unknown as SDKMessage);
      }
    })();
    const live = async (name: "setModel" | "applyFlagSettings", value: unknown) => {
      calls.push({ [name]: value });
      if (options.hangs) return new Promise<void>(() => {});
      if (options.holds) await options.holds;
      if (options.endsOnChange) {
        // The rejection comes first; the end of the program's output just after it.
        setTimeout(() => out.end(), 1);
        throw new Error("the program is gone");
      }
      if (options.rejects?.includes(name)) throw new Error(`refused at ${PATH_SAID}`);
    };
    return {
      [Symbol.asyncIterator]: () => out,
      ...(options.initializing && !given.resume
        ? {
            initializationResult: async () => {
              await options.initializing;
              return { commands: [] } as unknown as SDKControlInitializeResponse;
            },
          }
        : {}),
      interrupt: async () => undefined,
      setModel: async (model) => live("setModel", model ?? null),
      applyFlagSettings: async (settings) => live("applyFlagSettings", settings),
      supportedModels: async () => {
        if (options.models === "never") return new Promise<never>(() => {});
        if (options.models === undefined) throw new Error("not available");
        return options.models;
      },
      close: () => {
        closed.push(index);
        out.end();
      },
    };
  };
  const adapter = new ClaudeAdapter({
    run,
    newUuid: () => crypto.randomUUID(),
    startProgram: saysVersion(() => ASKS_EVERY_TIME_FROM),
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const open = (more = {}) =>
    adapter.openSession({ cwd: "/tmp", instructions: "", env: { PATH: claude.dir }, ...more });
  return { adapter, run, opened, calls, closed, open };
}

async function turn(session: AgentSession, turnId: string, choice?: TurnChoice) {
  const ended = new Promise<AgentEvent>((resolve) =>
    session.subscribe((event) => {
      if (event.type === "turn_ended" && event.turnId === turnId) resolve(event);
    }),
  );
  await session.startTurn({ turnId, text: "hi", files: [], ...(choice ? { choice } : {}) });
  return ended;
}

describe("a machine that can no longer act", () => {
  it.each(["first", "replacement"])(
    "#2531: Claude sends no held prompt or steer after leaving during %s initialization",
    async (which) => {
      const ready = Promise.withResolvers<void>();
      const gone = which === "replacement";
      const stand = standIn({ initializing: ready.promise, gone });
      let left = false;
      const session = await stand.open({
        ...(gone && { resumeSessionId: "old" }),
        beforeActing: () => {
          if (left) throw new Error("Left");
        },
      });
      const events: AgentEvent[] = [];
      session.subscribe((event) => events.push(event));
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      if (gone) await new Promise((resolve) => setImmediate(resolve));
      expect(stand.opened).toHaveLength(gone ? 2 : 1);
      await writeInto(session, { text: "again" });
      left = true;
      ready.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      expect(stand.calls).toEqual(gone ? ["prompt"] : []);
      expect(events.slice(-2)).toMatchObject([
        { type: "turn_ended", outcome: "failed", failure: { message: "Left" } },
        { type: "session", status: "closed" },
      ]);
      expect(stand.closed).toEqual([gone ? 2 : 1]);
    },
  );

  it("#2531: Claude checks each queued steer even after delivering the prompt", async () => {
    const ready = Promise.withResolvers<void>();
    const stand = standIn({ initializing: ready.promise });
    const session = await stand.open({
      beforeActing: () => {
        if (stand.calls.length) throw new Error("Left");
      },
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await writeInto(session, { text: "again" });
    ready.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(stand.calls).toEqual(["prompt"]);
    expect(stand.closed).toEqual([1]);
  });

  it("#2531: Claude denies an approval that resolves after switch-off", async () => {
    const stand = standIn();
    let off = false;
    const session = await stand.open({
      permissionMode: "ask",
      beforeActing: () => {
        if (off) throw new Error("Off");
      },
    });
    const started = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const decision = stand.opened[0]!.canUseTool!(
      "Bash",
      { command: "pwd" },
      {
        signal: new AbortController().signal,
        requestId: "r",
        toolUseID: "tool",
      },
    );
    const answered = session.respond({ requestId: "tool", answer: { optionId: "allow_once" } });
    off = true;
    await Promise.all([started, answered]);
    expect(await decision).toMatchObject({ behavior: "deny" });
    await session.close();
  });

  it("#2531: Claude ends the turn and session when a replacement is refused", async () => {
    const stand = standIn({ gone: true });
    let left = false;
    const session = await stand.open({
      resumeSessionId: "old",
      beforeActing: () => {
        if (left) throw new Error("Left");
      },
    });
    const events: AgentEvent[] = [];
    session.subscribe((event) => {
      events.push(event);
      if (event.type === "session" && event.conversationGone) left = true;
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(stand.opened).toHaveLength(1);
    expect(events.slice(-2)).toMatchObject([
      { type: "turn_ended", outcome: "failed" },
      { type: "session", status: "closed" },
    ]);
  });
});

describe("a turn's model, effort and speed, as Claude Code is told them", () => {
  it("starts at standard speed with no choice, and names only what is chosen", async () => {
    const plain = standIn();
    await (await plain.open()).close();
    expect(plain.opened[0]).toMatchObject({ settings: { fastMode: false } });
    expect(plain.opened[0]).not.toHaveProperty("model");
    expect(plain.opened[0]).not.toHaveProperty("effort");

    const chosen = standIn();
    await (await chosen.open({ model: "opus", effort: "high", fast: true })).close();
    expect(chosen.opened[0]).toMatchObject({
      model: "opus",
      effort: "high",
      settings: { fastMode: true },
    });
  });

  it("changes the live session between turns, and tells it nothing that did not change", async () => {
    const { open, calls, opened } = standIn();
    const session = await open({ model: "opus", fast: false });
    await turn(session, "t1", { model: "opus", fast: false });
    await turn(session, "t2", { model: "sonnet", fast: false });
    await turn(session, "t3", { model: "sonnet", effort: "low", fast: false });
    await turn(session, "t4", { model: "sonnet", effort: "low", fast: true });
    await turn(session, "t5", { model: "sonnet", effort: "low", fast: false });
    expect(calls).toEqual([
      "prompt",
      { setModel: "sonnet" },
      "prompt",
      { applyFlagSettings: { effortLevel: "low" } },
      "prompt",
      { applyFlagSettings: { fastMode: true } },
      "prompt",
      { applyFlagSettings: { fastMode: false } },
      "prompt",
    ]);
    // One query throughout: nothing of the conversation was started again.
    expect(opened).toHaveLength(1);
    await session.close();
  });

  it("says the model was refused, with Claude Code's words where its result gives them", async () => {
    const refusing = standIn({ refuseModel: true });
    const session = await refusing.open({ model: "nope" });
    const ended = await turn(session, "t1");
    expect(ended).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: {
        kind: "model_refused",
        message: "There's an issue with the model. /srv/person/.claude/settings.json",
      },
    });
    await session.close();

    const live = standIn({ rejects: ["applyFlagSettings"] });
    const other = await live.open();
    expect(await turn(other, "t1", { effort: "bogus", fast: false })).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "model_refused" },
    });
    // Nothing was sent to a model for the refused turn.
    expect(live.calls).toEqual([{ applyFlagSettings: { effortLevel: "bogus" } }]);
    await other.close();
  });
});

describe("a live change that does not go through", () => {
  it("is the session's end, not a refused model, when the program ends meanwhile", async () => {
    const gone = standIn({ endsOnChange: true });
    const session = await gone.open();
    expect(await turn(session, "t1", { model: "opus", fast: false })).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "process_ended" },
    });
  });

  it("#2531: sends no prompt that waited on a change of model once the session may no longer act", async () => {
    let release = (): void => {};
    const holding = standIn({ holds: new Promise<void>((resolve) => (release = resolve)) });
    let left = false;
    const session = await holding.open({
      model: "opus",
      beforeActing: () => {
        if (left) throw new Error("Not here now.");
      },
    });
    const ended = turn(session, "t1", { model: "sonnet", fast: false });
    await vi.waitFor(() => expect(holding.calls).toContainEqual({ setModel: "sonnet" }));
    left = true;
    release();
    expect(await ended).toMatchObject({ outcome: "failed", failure: { message: "Not here now." } });
    expect(holding.calls).not.toContain("prompt");
  });

  it("fails the turn plainly at its deadline, and a stop of it returns at once", async () => {
    const waits: { ms: number; wake: () => void }[] = [];
    const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
    const hanging = standIn({ hangs: true, clock });
    const session = await hanging.open();
    const first = turn(session, "t1", { model: "opus", fast: false });
    await vi.waitFor(() => expect(waits.some((each) => each.ms === CHANGE_DEADLINE_MS)).toBe(true));
    for (const each of waits.splice(0)) if (each.ms === CHANGE_DEADLINE_MS) each.wake();
    expect(await first).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: {
        kind: "no_answer",
        step: "a change of model",
        message: "Claude Code did not take the change of model in time.",
      },
    });

    const second = turn(session, "t2", { model: "sonnet", fast: false });
    await vi.waitFor(() => expect(hanging.calls).toContainEqual({ setModel: "sonnet" }));
    await session.interruptTurn();
    expect(await second).toEqual({ type: "turn_ended", turnId: "t2", outcome: "stopped" });
    // Nothing was sent to a model for either turn.
    expect(hanging.calls.filter((call) => call === "prompt")).toEqual([]);
    await session.close();
  });
});

describe("Claude Code's models, as a look reports them", () => {
  /** `--version` and a signed-in `auth status`, answered by a stand-in. */
  const checks = (signedIn: boolean) => (call: ProgramCall) => {
    const stdout =
      call.args[0] === "--version"
        ? "2.1.331 (Claude Code)\n"
        : JSON.stringify({ loggedIn: signedIn, authMethod: "claude.ai", subscriptionType: "max" });
    return { ended: Promise.resolve({ code: 0, stdout }), stop() {} };
  };
  const report: ModelInfo[] = [
    {
      value: "default",
      displayName: "Default (recommended)",
      description: "",
      resolvedModel: "claude-opus-x",
    },
    {
      value: "opus",
      resolvedModel: "claude-opus-x",
      displayName: "Opus",
      description: "",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high", "max"],
      supportsFastMode: true,
    },
    { value: "haiku", displayName: "", description: "", supportsEffort: false },
  ];

  it("asks a query opened only for it, which sends nothing, and closes it", async () => {
    const stand = standIn({ models: report });
    const adapter = new ClaudeAdapter({ run: stand.run, startProgram: checks(true) });
    const looked = await adapter.look({
      env: { PATH: claude.dir },
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    expect(looked).toEqual({
      found: true,
      signedIn: true,
      plan: "max",
      models: [
        {
          id: "opus",
          name: "Opus",
          isDefault: true,
          efforts: ["low", "high", "max"],
          fast: true,
        },
        { id: "haiku", name: "haiku", isDefault: false, efforts: [], fast: false },
      ],
    });
    expect(stand.calls).toEqual([]);
    expect(stand.closed).toEqual([1]);
    expect(stand.opened[0]).toMatchObject({
      persistSession: false,
      allowedTools: [],
      mcpServers: {},
      settings: { disableAllHooks: true },
    });
  });

  it("stops a slow report at its own limit, closing its query, and still says signed in", async () => {
    const slow = standIn({ models: "never" });
    const waits: { ms: number; wake: () => void }[] = [];
    const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
    const adapter = new ClaudeAdapter({ run: slow.run, startProgram: checks(true), clock });
    const looking = adapter.look({
      env: { PATH: claude.dir },
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(waits.some((each) => each.ms === MODELS_READ_MS)).toBe(true));
    expect(slow.closed).toEqual([]);
    for (const each of waits) each.wake();
    expect(await looking).toEqual({ found: true, signedIn: true, plan: "max" });
    expect(slow.closed).toEqual([1]);
  });

  it("gives no list when the query reports none, and asks none when not signed in", async () => {
    const none = standIn();
    const failing = new ClaudeAdapter({ run: none.run, startProgram: checks(true) });
    const input = { env: { PATH: claude.dir }, cwd: "/tmp", signal: new AbortController().signal };
    expect(await failing.look(input)).toEqual({ found: true, signedIn: true, plan: "max" });

    const signedOut = standIn({ models: report });
    const out = new ClaudeAdapter({ run: signedOut.run, startProgram: checks(false) });
    expect(await out.look(input)).toEqual({ found: true, signedIn: false });
    expect(signedOut.opened).toEqual([]);
  });

  it("could not look when Claude Code did not start, ended badly or answered nothing usable; signed out only when it says so", async () => {
    const input = { env: { PATH: claude.dir }, cwd: "/tmp", signal: new AbortController().signal };
    /** `--version` answered, then `auth status` as given. */
    const status = (code: number, stdout: string) => (call: ProgramCall) => ({
      ended: Promise.resolve(
        call.args[0] === "--version"
          ? { code: 0, stdout: "2.1.331 (Claude Code)\n" }
          : { code, stdout },
      ),
      stop() {},
    });
    const lookWith = (startProgram: StartProgram) =>
      new ClaudeAdapter({ run: standIn().run, startProgram }).look(input);
    const throwing = () => {
      throw new Error("spawn failed");
    };
    expect(await lookWith(throwing)).toEqual(COULD_NOT_LOOK);
    expect(await lookWith(status(1, ""))).toEqual(COULD_NOT_LOOK);
    expect(await lookWith(status(0, "not json"))).toEqual(COULD_NOT_LOOK);
    expect(await lookWith(status(0, '{"loggedIn":"yes"}'))).toEqual(COULD_NOT_LOOK);
    expect(await lookWith(status(1, '{"loggedIn":false}'))).toEqual({
      found: true,
      signedIn: false,
    });
  });

  it("on macOS, ends a keychain list that does not answer at its own wait, and still says signed out", async () => {
    const waits: { ms: number; wake: () => void }[] = [];
    const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
    let stopped = 0;
    const startProgram: StartProgram = (call) => {
      if (call.command === "/usr/bin/security")
        return { ended: new Promise(() => {}), stop: () => void (stopped += 1) };
      const version = call.args[0] === "--version";
      const answer = version
        ? { code: 0, stdout: "2.1.331 (Claude Code)\n" }
        : { code: 1, stdout: '{"loggedIn":false}' };
      return { ended: Promise.resolve(answer), stop() {} };
    };
    const adapter = new ClaudeAdapter({
      run: standIn().run,
      startProgram,
      clock,
      platform: "darwin",
    });
    const looking = adapter.look({
      env: { PATH: claude.dir },
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() =>
      expect(waits.some((each) => each.ms === KEYCHAIN_LIST_WAIT_MS)).toBe(true),
    );
    expect(stopped).toBe(0);
    for (const each of waits) each.wake();
    expect(await looking).toEqual({ found: true, signedIn: false });
    expect(stopped).toBe(1);
  });

  it("ends at once, closing its query, when it is stopped before it starts", async () => {
    const slow = standIn({ models: "never" });
    await expect(readClaudeModels(slow.run, {}, AbortSignal.abort())).rejects.toThrow("stopped");
    expect(slow.closed).toEqual([1]);
  });

  it("ends at once, closing its query, when its limit passes while the file check runs", async () => {
    const slow = standIn({ models: "never" });
    const waits: { ms: number; wake: () => void }[] = [];
    const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
    let open!: () => void;
    held.open = new Promise((resolve) => (open = resolve));
    const adapter = new ClaudeAdapter({
      run: slow.run,
      startProgram: checks(true),
      clock,
      managedToolServersPath: held.path,
    });
    const looking = adapter.look({
      env: { PATH: claude.dir },
      cwd: "/tmp",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(waits.some((each) => each.ms === MODELS_READ_MS)).toBe(true));
    for (const each of waits) each.wake();
    open();
    expect(await looking).toEqual({ found: true, signedIn: true, plan: "max" });
    expect(slow.closed).toEqual([1]);
  });

  it("marks no default when the report's pointer names no model", () => {
    const [, ...models] = report;
    expect(claudeModels(models).map((each) => each.isDefault)).toEqual([false, false]);
  });
});
