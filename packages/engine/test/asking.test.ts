// One question asked of a subscription's agent outside any bot or task, through the engine, with a
// scripted agent that answers as the test says.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as files from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  AcpAdapter,
  ClaudeAdapter,
  CodexAdapter,
  COPILOT,
  KIRO,
  OPENCODE,
  ScriptedAgent,
  type AgentAdapter,
  type Illustration,
  type AskOnceAnswer,
  type AskOnceInput,
  type StartProgram,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CALL_SCOPES, createAsker, startEngine, type EngineRecord } from "../src/index.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { ASK_END_KINDS, isOffered, offerUnreleased } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { owner, SECRET, serve } from "./socket.ts";
import { PROGRAM } from "../../agents/test/windows-host.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof files>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

const ENV = { PATH: "/usr/bin" };

/**
 * `env`, with Codex's program as its call names it. On Windows, where the very program a question
 * starts is looked for first, the PATH is one folder holding `codex.exe` (starting as a program
 * does, `PROGRAM`), which nothing runs: the test's `startProgram` stands in for it.
 */
function codexOnPath(env: Readonly<Record<string, string>> = {}) {
  if (process.platform !== "win32") return { env: { ...env }, codex: "codex" };
  const folder = tempDir("question-codex-");
  const codex = join(folder, "codex.exe");
  writeFileSync(codex, PROGRAM);
  return { env: { ...env, PATH: folder }, codex };
}

const MODEL = "gpt-6.2-sol";
const MODELS = [
  { id: MODEL, name: "Sol", isDefault: true, efforts: ["low"] },
  { id: "gpt-6-luna", name: "Luna", isDefault: false, efforts: ["low"] },
].map((each) => ({ ...each, defaultEffort: null, fast: false }));

type AskOnce = (input: AskOnceInput) => Promise<AskOnceAnswer>;

let reports = 0;
/** What a look of a subscription kept: its models, and whether it is signed in. */
function looked(
  record: EngineRecord,
  signedIn: boolean,
  models: unknown = MODELS,
  subscriptionId = "codex",
) {
  record.commit({
    id: `${REPORT_ID_PREFIX}models-${++reports}`,
    kind: "subscription.models",
    payload: {
      subscriptionId,
      models: signedIn ? models : null,
      seen: { version: "1.0.0", signedIn, plan: null },
      chosen: true,
    },
    at: 5000,
  });
}

/** A question that waits until the test answers it, with what it was given. */
function held() {
  const asked: {
    input: AskOnceInput;
    answer(ended: AskOnceAnswer): void;
    fail(error: Error): void;
  }[] = [];
  let started = Promise.withResolvers<void>();
  const askOnce: AskOnce = (input) =>
    new Promise((resolve, reject) => {
      asked.push({ input, answer: resolve, fail: reject });
      started.resolve();
      started = Promise.withResolvers<void>();
    });
  const called = async (count = 1) => {
    while (asked.length < count) await started.promise;
    expect(asked).toHaveLength(count);
  };
  return { askOnce, asked, called };
}

/** An engine's record and asker, with Codex on a scripted agent that answers by `askOnce`. */
function engine(
  askOnce?: AskOnce,
  {
    home = tempDir("question-home-"),
    signedIn = true,
    reportsFirstOutput = false,
    ...limits
  }: {
    home?: string;
    log?: (line: string) => void;
    reportsFirstOutput?: boolean;
    firstReplyMs?: number;
    longTotalMs?: number;
    deadlineMs?: number;
    concurrencyLimit?: number;
    signedIn?: boolean;
  } = {},
) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const codex = new ScriptedAgent({ turns: [], ...(askOnce === undefined ? {} : { askOnce }) });
  Object.assign(codex, { reportsFirstOutput });
  // Claude Code without a way to answer: it is never offered one.
  const claude = new ScriptedAgent({ turns: [] });
  const agents = new Map([
    ["codex", codex],
    ["claude", claude],
  ]);
  looked(record, signedIn);
  const asker = createAsker({ home, record, agents, env: ENV, now: () => 10_000, ...limits });
  onTestFinished(() => asker.close());
  /** A connection of its own: its signal aborts when it goes. */
  const connection = () => {
    const gone = new AbortController();
    const call = (kind: string, payload: Record<string, unknown> = {}) =>
      asker.callers[kind]!(payload, gone.signal);
    return {
      gone,
      ask: (payload: Record<string, unknown> = {}) =>
        call("agent.ask", {
          subscription: "codex",
          model: MODEL,
          prompt: "A warm theme?",
          ...payload,
        }),
      stop: () => call("agent.ask.stop"),
      subscriptions: () => call("agent.ask.subscriptions"),
    };
  };
  return { record, asker, codex, connection };
}

const THEME = {
  type: "object",
  properties: { accent: { type: "string" }, dark: { type: "boolean" } },
  required: ["accent"],
  additionalProperties: false,
};

describe("a question asked of a subscription's agent", () => {
  it("answers once, on the chosen model, in an empty folder of its own", async () => {
    const question = held();
    const { record, codex, connection } = engine(question.askOnce);
    const asking = connection().ask();
    await question.called();
    const { input } = question.asked[0]!;
    expect(input).toMatchObject({ prompt: "A warm theme?", model: MODEL, env: ENV });
    expect(input.home).toBeUndefined();
    expect(input).not.toHaveProperty("effort");
    expect(readdirSync(input.cwd)).toEqual([]);
    question.asked[0]!.answer({ answer: "  Amber on charcoal.\n" });
    expect(await asking).toEqual({ value: { answer: "Amber on charcoal." } });
    // The folder was its for that call alone; no session, task or message was made.
    expect(existsSync(input.cwd)).toBe(false);
    expect(codex.opened).toEqual([]);
    expect(record.shell(10_000).tasks).toEqual([]);
  });

  const effortRefusal = {
    kind: "effort-not-offered",
    refused: "That model doesn't offer this quality level. Choose another level.",
  };

  it("F-787: states the long wait per agent, using the figures in force", async () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const agents = new Map<string, AgentAdapter>([
      ["codex", new CodexAdapter({ version: "1.0.0" })],
      ["claude", new ClaudeAdapter({})],
    ]);
    const list = async (options = {}) => {
      const asker = createAsker({ home: tempDir("question-home-"), record, agents, ...options });
      onTestFinished(() => asker.close());
      return asker.callers["agent.ask.subscriptions"]!({}, new AbortController().signal);
    };
    const both = {
      images: true,
      effort: true,
      long: { firstReplyMs: 600_000, totalMs: 3_600_000 },
    };
    expect(await list()).toMatchObject({ value: { asks: { codex: both, claude: both } } });
    agents.set(
      "claude",
      new ScriptedAgent({ turns: [], askOnce: async () => ({ answer: "Amber" }) }),
    );
    expect(await list({ firstReplyMs: 60_000, longTotalMs: 120_000 })).toEqual({
      value: {
        subscriptions: expect.arrayContaining(["codex", "claude"]),
        asks: {
          codex: {
            images: true,
            illustration: true,
            effort: true,
            long: { firstReplyMs: 60_000, totalMs: 120_000 },
          },
          claude: { effort: true },
        },
      },
    });
  });

  it.each([true, false])(
    "F-787: waits for the start of the turn before allowing a silent exec to continue (started=%s)",
    async (starts) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const record = testRecord(recordPath(), { newId: randomUUID });
      looked(record, true);
      const launched = Promise.withResolvers<void>();
      const stop = vi.fn();
      const agent = new CodexAdapter({
        version: "1.0.0",
        startProgram(call) {
          if (call.args.includes("list"))
            return { ended: Promise.resolve({ code: 0, stdout: "[]" }), stop() {} };
          queueMicrotask(() => {
            call.onStdout!('{"type":"thread.started","thread_id":"t"}\n');
            if (starts) call.onStdout!('{"type":"turn.started"}\n');
            launched.resolve();
          });
          return { ended: new Promise<never>(() => {}), stop };
        },
      });
      const asker = createAsker({
        home: tempDir("question-home-"),
        record,
        agents: new Map([["codex", agent]]),
        env: codexOnPath().env,
        now: () => 10_000,
        firstReplyMs: 5,
        longTotalMs: 20,
      });
      onTestFinished(() => asker.close());
      const pending = asker.callers["agent.ask"]!(
        { subscription: "codex", model: MODEL, prompt: "Amber?", wait: "long" },
        new AbortController().signal,
      );
      await launched.promise;
      vi.advanceTimersByTime(6);
      if (starts) {
        expect(stop).not.toHaveBeenCalled();
        vi.advanceTimersByTime(14);
      }
      expect(await pending).toHaveProperty("kind", starts ? "timed-out" : "timed-out-first-reply");
      expect(stop).toHaveBeenCalledOnce();
    },
  );

  it("F-787: passes the listed effort to each program and reports its own refusal", async () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const calls: string[][] = [];
    const codexCommands = new Set<string>();
    let refuse = false;
    const startProgram: StartProgram = ({ command, args, onStdout }) => {
      calls.push([...args]);
      const claude = args.includes("-p");
      if (!claude) codexCommands.add(command);
      const result = args.includes("list")
        ? { code: 0, stdout: "[]" }
        : refuse
          ? {
              code: 1,
              stdout: "",
              stderr: claude
                ? "error: option '--effort <level>' is invalid"
                : "Unsupported value for 'reasoning.effort'",
            }
          : {
              code: 0,
              stdout: claude
                ? JSON.stringify({ type: "result", result: "Amber" })
                : [
                    JSON.stringify({
                      type: "item.completed",
                      item: { id: "i", type: "agent_message", text: "Amber" },
                    }),
                    JSON.stringify({
                      type: "turn.completed",
                      usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 },
                    }),
                  ].join("\n"),
            };
      onStdout?.(result.stdout);
      return { ended: Promise.resolve(result), stop() {} };
    };
    const agents = new Map<string, AgentAdapter>([
      [
        "claude",
        new ClaudeAdapter({
          startProgram,
          claudePath: process.execPath,
          managedToolServersPath: recordPath(),
        }),
      ],
      ["codex", new CodexAdapter({ startProgram, version: "1.0.0" })],
    ]);
    const { env, codex } = codexOnPath(ENV);
    const asker = createAsker({ home: tempDir("question-home-"), record, agents, env });
    onTestFinished(() => asker.close());
    const gone = new AbortController().signal;
    for (const subscription of agents.keys()) {
      looked(record, true, MODELS, subscription);
      const ask = (effort: string) =>
        asker.callers["agent.ask"]!(
          { subscription, model: MODEL, prompt: "A warm theme?", effort },
          gone,
        );
      calls.length = 0;
      expect(await ask("high")).toEqual(effortRefusal);
      expect(calls).toEqual([]);
      refuse = false;
      expect(await ask("low")).toEqual({ value: { answer: "Amber" } });
      expect(calls.at(-1)?.join(" ")).toContain(
        subscription === "claude" ? "--effort low" : '-c model_reasoning_effort="low"',
      );
      refuse = true;
      expect(await ask("low")).toEqual(
        subscription === "claude"
          ? effortRefusal
          : { kind: "failed", refused: "Codex gave no answer." },
      );
    }
    // Its list and each question start the one program found.
    expect([...codexCommands]).toEqual([codex]);
  });

  it("F-787: checks the exact effort on the named model before asking, including its length", async () => {
    const inputs: AskOnceInput[] = [];
    const { record, connection } = engine(async (input) => {
      inputs.push(input);
      return { answer: "Amber" };
    });
    const { ask } = connection();
    const longest = "a".repeat(100);
    const tooLong = longest + "a";
    // Even a malformed list cannot make an invalid level valid.
    looked(record, true, [
      { ...MODELS[0], efforts: ["x", longest, tooLong, ""] },
      { ...MODELS[1], efforts: [] },
    ]);
    for (const effort of ["", tooLong, null, 1, ["x"], {}, "X", " x", "other"]) {
      expect(await ask({ effort })).toEqual(effortRefusal);
    }
    expect(await ask({ model: MODELS[1]!.id, effort: "x" })).toEqual(effortRefusal);
    expect(inputs).toEqual([]);
    for (const effort of ["x", longest]) {
      expect(await ask({ effort })).toEqual({ value: { answer: "Amber" } });
    }
    expect(inputs.map((input) => input.effort)).toEqual(["x", longest]);
  });

  it("F-787: uses the subscription's own efforts once listed, even if the agent offers others", async () => {
    const inputs: AskOnceInput[] = [];
    const { record, connection } = engine(async (input) => {
      inputs.push(input);
      return { answer: "Amber" };
    });
    const home = realpathSync.native(tempDir("ask-home-"));
    const { receipt } = record.commit({
      id: randomUUID(),
      kind: "subscription.add",
      payload: { agent: "codex", name: "Work", home },
      at: 6000,
    });
    expect(receipt.status).toBe("accepted");
    const subscription = receipt.made[0]!;
    const { ask } = connection();
    expect(await ask({ subscription, effort: "low" })).toHaveProperty("value");
    looked(record, true, [{ ...MODELS[0], efforts: ["high"] }], subscription);
    expect(await ask({ subscription, effort: "low" })).toEqual(effortRefusal);
    expect(await ask({ subscription, effort: "high" })).toHaveProperty("value");
    expect(inputs.map((input) => input.effort)).toEqual(["low", "high"]);
  });

  it("F-787: refuses unknown fields before asking and accepts the released payload with or without a shape", async () => {
    const inputs: AskOnceInput[] = [];
    const { ask } = engine(async (input) => {
      inputs.push(input);
      return { answer: '{"accent":"amber"}' };
    }).connection();
    for (const extra of [
      { future: null },
      { constructor: true },
      { wait: "later" },
      { wait: null },
      { wait: 60 },
    ]) {
      expect(await ask(extra)).toEqual({
        kind: "unsupported",
        refused: "Update the engine to use this.",
      });
    }
    expect(inputs).toEqual([]);
    expect(await ask()).toEqual({ value: { answer: '{"accent":"amber"}' } });
    expect(await ask({ schema: THEME })).toEqual({ value: { answer: { accent: "amber" } } });
    for (const input of inputs) expect(input).not.toHaveProperty("effort");
  });

  it("gives the agent no tools: no tool server, no instructions, no session", async () => {
    const question = held();
    const { codex, connection } = engine(question.askOnce);
    const asking = connection().ask({ schema: THEME });
    await question.called();
    const { input } = question.asked[0]!;
    expect(Object.keys(input).sort()).toEqual(
      ["cwd", "deadlineMs", "env", "model", "prompt", "schema", "signal"].sort(),
    );
    expect(input.schema).toEqual(THEME);
    question.asked[0]!.answer({ answer: '{"accent":"#d08a2c"}' });
    await asking;
    expect(codex.opened).toEqual([]);
  });

  it("checks an answer against the shape asked for and gives its JSON value", async () => {
    const question = held();
    const { connection } = engine(question.askOnce);
    const asking = connection().ask({ schema: THEME });
    await question.called();
    question.asked[0]!.answer({ answer: '```json\n{"accent":"#d08a2c","dark":true}\n```' });
    expect(await asking).toEqual({ value: { answer: { accent: "#d08a2c", dark: true } } });
  });

  it("F-787: refuses an answer that doesn't fit the shape, or isn't JSON at all", async () => {
    for (const answer of ['{"accent":3}', '{"accent":"#fff","glow":1}', "Amber, I think."]) {
      const { connection } = engine(async () => ({ answer }));
      expect(await connection().ask({ schema: THEME })).toEqual({
        refused: "The answer wasn't in the shape asked for.",
        kind: "wrong-shape",
      });
    }
  });

  it("F-787: keeps each sentence for a decline, a partial answer, a program limit or a cut read", async () => {
    const cases: [AskOnceAnswer, string, string][] = [
      [
        { failure: { kind: "declined", answerChars: 3 } },
        "declined",
        "The answer wasn't in the shape asked for.",
      ],
      [{ failure: { kind: "declined", answerChars: 0 } }, "declined", "Codex gave no answer."],
      [
        { failure: { kind: "incomplete", answerChars: 5 } },
        "incomplete",
        "The answer wasn't in the shape asked for.",
      ],
      [
        { failure: { kind: "incomplete", answerChars: 32_001 } },
        "incomplete",
        "The answer was too long.",
      ],
      [{ failure: { kind: "incomplete" } }, "incomplete", "Codex gave no answer."],
      [{ failure: { kind: "program_limit" } }, "program-limit", "Codex gave no answer."],
      [{ failure: { kind: "answer_too_long" } }, "answer-too-long", "The answer was too long."],
      [{ failure: { kind: "output_cut" } }, "answer-too-long", "Codex gave no answer."],
    ];
    for (const [end, kind, refused] of cases) {
      const { ask } = engine(async () => end).connection();
      expect(await ask({ schema: THEME })).toEqual({ kind, refused });
    }
  });

  it("only a result previously read as an answer clears a past usage limit", async () => {
    const answers: AskOnceAnswer[] = [
      { failure: { kind: "usage_limit", resetsAt: "1970-01-01T00:00:05Z" } },
      { failure: { kind: "incomplete" } },
      { failure: { kind: "incomplete", answerChars: 5 } },
    ];
    const { record, connection } = engine(async () => answers.shift()!);
    const { ask } = connection();
    const marked = () => record.view((view) => view.subscriptionState("codex")?.outAt);
    await ask();
    await ask();
    expect(marked()).toEqual(expect.any(Number));
    await ask({ schema: THEME });
    expect(marked()).toBeNull();
  });

  it("F-787: uses bounded lower-case codes for questions", () => {
    for (const kind of ASK_END_KINDS) expect(kind).toMatch(/^[a-z-]{1,40}$/);
  });

  it("refuses an empty or long question and an overlong model before asking", async () => {
    const question = held();
    const { ask } = engine(question.askOnce).connection();
    expect(await ask({ prompt: " " })).toEqual({
      refused: "Write a question to ask.",
      kind: "bad-request",
    });
    expect(await ask({ prompt: "a".repeat(32_001) })).toEqual({
      refused: "That question is too long.",
      kind: "question-too-long",
    });
    expect(await ask({ model: "a".repeat(201) })).toEqual({
      refused: "Choose a model to ask.",
      kind: "bad-request",
    });
    expect(question.asked).toHaveLength(0);
  });

  it("refuses a shape it can't check, before the agent is asked", async () => {
    const question = held();
    const { connection } = engine(question.askOnce);
    const ask = connection().ask;
    for (const schema of [
      ["not", "a", "schema"],
      { description: "a".repeat(16_000) },
      { if: { type: "string" }, then: {} },
    ]) {
      expect(await ask({ schema })).toEqual({
        refused: "That answer shape can't be checked.",
        kind: "bad-request",
      });
    }
    expect(question.asked).toHaveLength(0);
  });

  it("F-787: refuses an answer too long to keep, never cutting it", async () => {
    const { connection } = engine(async () => ({ answer: "a".repeat(32_001) }));
    expect(await connection().ask()).toEqual({
      refused: "The answer was too long.",
      kind: "answer-too-long",
    });
  });

  it("F-787: is stopped before the call or while its folder is being made", async () => {
    const question = held();
    const one = engine(question.askOnce).connection();
    const stopped = { refused: "The question was stopped.", kind: "stopped" };
    const asking = one.ask();
    await one.stop();
    expect(await asking).toEqual(stopped);
    one.gone.abort();
    expect(await one.ask()).toEqual(stopped);
    expect(question.asked).toHaveLength(0);
  });

  it("F-787: is stopped by its connection, and the program's signal aborts", async () => {
    const question = held();
    const { connection } = engine(question.askOnce);
    const one = connection();
    const asking = one.ask();
    await question.called();
    expect(await one.stop()).toEqual({ value: { result: "stopped" } });
    expect(await asking).toEqual({ refused: "The question was stopped.", kind: "stopped" });
    expect(question.asked[0]!.input.signal?.aborted).toBe(true);
    expect(existsSync(question.asked[0]!.input.cwd)).toBe(false);
    expect(await one.stop()).toEqual({ value: { result: "none" } });
  });

  it("F-787: is stopped when its connection goes", async () => {
    const question = held();
    const { connection } = engine(question.askOnce);
    const one = connection();
    const asking = one.ask();
    await question.called();
    one.gone.abort();
    expect(await asking).toEqual({ refused: "The question was stopped.", kind: "stopped" });
    expect(question.asked[0]!.input.signal?.aborted).toBe(true);
  });

  describe("F-787: how long the engine waits", () => {
    function clocks() {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
    }

    it.each([
      [{}, true],
      [{ wait: "short" }, true],
      [{ wait: "long" }, false],
    ] as const)(
      "keeps the short clock for %j with first output support %s",
      async (payload, reportsFirstOutput) => {
        clocks();
        const question = held();
        const { connection } = engine(question.askOnce, { reportsFirstOutput });
        const result = connection().ask(payload);
        await question.called();
        const { input } = question.asked[0]!;
        expect(input.deadlineMs).toBe(120_000);
        expect(input.onProgramStart).toBeUndefined();
        expect(input.onFirstOutput).toBeUndefined();
        expect(input.firstReplyMs).toBeUndefined();
        vi.advanceTimersByTime(89_999);
        expect(input.signal!.aborted).toBe(false);
        vi.advanceTimersByTime(1);
        expect(await result).toEqual({
          kind: "timed-out",
          refused: "Codex didn't answer in time.",
        });
        expect(input.signal!.aborted).toBe(true);
      },
    );

    it.each([
      [{}, 600_000, "Codex didn't start a reply within 10 minutes."],
      [{ firstReplyMs: 120_000 }, 120_000, "Codex didn't start a reply within 2 minutes."],
      [{ firstReplyMs: 60_000 }, 60_000, "Codex didn't start a reply within 1 minute."],
    ] as const)(
      "counts from launch to first output with limits %j",
      async (limits, ms, refused) => {
        clocks();
        const question = held();
        const { connection } = engine(question.askOnce, { reportsFirstOutput: true, ...limits });
        const result = connection().ask({ wait: "long" });
        await question.called();
        const { input } = question.asked[0]!;
        expect(input.firstReplyMs).toBe(ms);
        vi.advanceTimersByTime(ms);
        input.onProgramStart!();
        vi.advanceTimersByTime(ms - 1);
        expect(input.signal!.aborted).toBe(false);
        vi.advanceTimersByTime(1);
        expect(await result).toEqual({ kind: "timed-out-first-reply", refused });
        expect(input.signal!.aborted).toBe(true);
      },
    );

    it.each([
      [{}, 3_600_000, "Codex was stopped after 1 hour without an answer."],
      [{ longTotalMs: 7_200_000 }, 7_200_000, "Codex was stopped after 2 hours without an answer."],
    ] as const)(
      "counts the whole call even after output with limits %j",
      async (limits, ms, refused) => {
        clocks();
        const question = held();
        const { connection } = engine(question.askOnce, { reportsFirstOutput: true, ...limits });
        const result = connection().ask({ wait: "long" });
        vi.advanceTimersByTime(1000);
        await question.called();
        const { input } = question.asked[0]!;
        expect(input.deadlineMs).toBe(ms + 30_000);
        input.onProgramStart!();
        input.onFirstOutput!();
        vi.advanceTimersByTime(ms - 1001);
        expect(input.signal!.aborted).toBe(false);
        vi.advanceTimersByTime(1);
        expect(await result).toEqual({ kind: "timed-out", refused });
        expect(input.signal!.aborted).toBe(true);
      },
    );

    it.each(["preparing", "waiting for output", "answering"])(
      "stops while %s and ignores a late result",
      async (phase) => {
        clocks();
        const question = held();
        const { connection } = engine(question.askOnce, {
          reportsFirstOutput: true,
          firstReplyMs: 5,
          longTotalMs: 15,
        });
        const one = connection();
        const result = one.ask({ wait: "long" });
        await question.called();
        const { input, answer } = question.asked[0]!;
        if (phase !== "preparing") input.onProgramStart!();
        if (phase === "answering") input.onFirstOutput!();
        expect(await one.stop()).toEqual({ value: { result: "stopped" } });
        expect(await result).toEqual({ kind: "stopped", refused: "The question was stopped." });
        expect(input.signal!.aborted).toBe(true);
        input.onProgramStart!();
        input.onFirstOutput!();
        answer({ failure: { kind: "usage_limit", resetsAt: "2099-01-01T00:00:00Z" } });
        vi.advanceTimersByTime(20);
        const again = one.ask({ wait: "long" });
        await question.called(2);
        const next = question.asked[1]!;
        next.input.onProgramStart!();
        next.input.onFirstOutput!();
        vi.advanceTimersByTime(5);
        next.answer({ answer: "Amber" });
        expect(await again).toEqual({ value: { answer: "Amber" } });
      },
    );
  });

  it("F-787: refuses a second question on a connection while one runs; another connection may ask", async () => {
    const question = held();
    const { connection } = engine(question.askOnce);
    const one = connection();
    const first = one.ask();
    await question.called();
    expect(await one.ask({ prompt: "And a cool one?" })).toEqual({
      refused: "A question is already being answered here. Wait for it, or stop it.",
      kind: "busy",
    });
    const other = connection().ask({ prompt: "And a cool one?" });
    await question.called(2);
    question.asked[0]!.answer({ answer: "Amber." });
    question.asked[1]!.answer({ answer: "Teal." });
    expect(await first).toEqual({ value: { answer: "Amber." } });
    expect(await other).toEqual({ value: { answer: "Teal." } });
    // Once one ends, the same connection may ask again.
    const again = one.ask();
    await question.called(3);
    question.asked[2]!.answer({ answer: "Rust." });
    expect(await again).toEqual({ value: { answer: "Rust." } });
  });

  it("refuses a moved subscription folder on discovery and from the record", async () => {
    const question = held();
    const { record, connection } = engine(question.askOnce);
    const home = realpathSync.native(tempDir("ask-home-"));
    const { receipt } = record.commit({
      id: randomUUID(),
      kind: "subscription.add",
      payload: { agent: "codex", name: "Work", home },
      at: 6000,
    });
    expect(receipt.status).toBe("accepted");
    const subscription = receipt.made[0]!;
    rmdirSync(home);
    const changed = {
      refused: "Work's folder has moved or changed. Confirm it under Providers.",
      kind: "home-changed",
    };
    expect(await connection().ask({ subscription })).toEqual(changed);
    expect(record.view((state) => state.subscription(subscription)?.homeChanged)).toBe(true);
    expect(await connection().ask({ subscription })).toEqual(changed);
    expect(question.asked).toHaveLength(0);
  });

  it("refuses a signed-out subscription without asking, and one its program says is", async () => {
    const before = held();
    const out = engine(before.askOnce, { signedIn: false });
    expect(await out.connection().ask()).toEqual({
      refused: "Codex is signed out. Sign in under Providers.",
      kind: "signed-out",
    });
    expect(before.asked).toHaveLength(0);
    for (const kind of ["not_signed_in", "auth_required"] as const) {
      const { connection } = engine(async () => ({ failure: { kind } }));
      expect(await connection().ask()).toEqual({
        refused: "Codex is signed out. Sign in under Providers.",
        kind: "signed-out",
      });
    }
  });

  it("refuses a model the subscription doesn't offer, or none it listed, without asking", async () => {
    const question = held();
    const { record, connection } = engine(question.askOnce);
    const ask = connection().ask;
    expect(await ask({ model: "gpt-7" })).toEqual({
      refused: "Codex doesn't offer that model.",
      kind: "model-not-offered",
    });
    expect(await ask({ model: "" })).toEqual({
      refused: "Choose a model to ask.",
      kind: "bad-request",
    });
    looked(record, true, null);
    expect(await ask()).toEqual({
      refused: "Codex has no models listed yet. Look again under Providers.",
      kind: "no-models",
    });
    expect(question.asked).toHaveLength(0);
  });

  it("refuses a subscription that doesn't exist, or whose agent can't answer yet", async () => {
    const { connection } = engine(async () => ({ answer: "Amber." }));
    const ask = connection().ask;
    expect(await ask({ subscription: "nope" })).toEqual({
      refused: "That subscription does not exist.",
      kind: "no-subscription",
    });
    expect(await ask({ subscription: "claude" })).toEqual({
      refused: "Claude Code can't answer a question here yet.",
      kind: "cannot-answer",
    });
  });

  it("F-777: never lists or asks an agent this engine doesn't offer, whatever its adapter can do", async () => {
    // GitHub Copilot is known and not offered in a released build.
    expect(isOffered("copilot")).toBe(false);
    const asked: string[] = [];
    const answering = (kind: string) =>
      new ScriptedAgent({
        turns: [],
        askOnce: async () => {
          asked.push(kind);
          return { answer: "Amber." };
        },
      });
    const record = testRecord(recordPath(), { newId: randomUUID });
    looked(record, true);
    const agents = new Map(["codex", "copilot"].map((kind) => [kind, answering(kind)]));
    const asker = createAsker({
      home: tempDir("question-home-"),
      record,
      agents,
      env: ENV,
      now: () => 10_000,
    });
    onTestFinished(() => asker.close());
    const gone = new AbortController().signal;
    expect(await asker.callers["agent.ask.subscriptions"]!({}, gone)).toEqual({
      value: { subscriptions: ["codex"], asks: { codex: { effort: true } } },
    });
    const refused = await asker.callers["agent.ask"]!(
      { subscription: "copilot", model: MODEL, prompt: "A warm theme?" },
      gone,
    );
    expect(refused).toHaveProperty("refused");
    expect(asked).toEqual([]);
    // Offered where a check turns it on, it can be: the adapter alone never decides.
    offerUnreleased(true);
    onTestFinished(() => offerUnreleased(false));
    expect(await asker.callers["agent.ask.subscriptions"]!({}, gone)).toMatchObject({
      value: { subscriptions: expect.arrayContaining(["codex", "copilot"]) },
    });
  });

  it("F-777: never lists OpenCode, Kiro or GitHub Copilot, offered or not: none can be held to no tools", async () => {
    offerUnreleased(true);
    onTestFinished(() => offerUnreleased(false));
    const record = testRecord(recordPath(), { newId: randomUUID });
    looked(record, true);
    const agents = new Map<string, AgentAdapter>([
      ["codex", new ScriptedAgent({ turns: [], askOnce: async () => ({ answer: "Amber." }) })],
      ...[OPENCODE, KIRO, COPILOT].map(
        (agent) => [agent.kind, new AcpAdapter({ agent, version: "1.2.3" })] as const,
      ),
    ]);
    const asker = createAsker({
      home: tempDir("question-home-"),
      record,
      agents,
      env: ENV,
      now: () => 10_000,
    });
    onTestFinished(() => asker.close());
    const gone = new AbortController().signal;
    expect(await asker.callers["agent.ask.subscriptions"]!({}, gone)).toEqual({
      value: { subscriptions: ["codex"], asks: { codex: { effort: true } } },
    });
    for (const subscription of ["opencode", "kiro", "copilot"]) {
      const answer = await asker.callers["agent.ask"]!(
        { subscription, model: MODEL, prompt: "A warm theme?" },
        gone,
      );
      expect(answer).toHaveProperty("refused");
    }
  });

  it("says which subscriptions can answer: only those whose agent can", async () => {
    expect(
      await engine(async () => ({ answer: "" }))
        .connection()
        .subscriptions(),
    ).toEqual({
      value: { subscriptions: ["codex"], asks: { codex: { effort: true } } },
    });
    expect(await engine().connection().subscriptions()).toEqual({
      value: { subscriptions: [], asks: {} },
    });
  });

  it("is counted in usage as a turn is: a limit marks the subscription, an answer clears it", async () => {
    const answers: AskOnceAnswer[] = [
      { failure: { kind: "usage_limit", resetsAt: "1970-01-01T00:00:05Z" } },
      { answer: "Amber." },
    ];
    const { record, connection } = engine(async () => answers.shift()!);
    const state = () => record.view((view) => view.subscriptionState("codex"));
    expect(await connection().ask()).toEqual({
      refused: "Codex has reached its usage limit. Try again once it resets.",
      kind: "usage-limit",
    });
    expect(state()).toMatchObject({ outAt: expect.any(Number), outUntil: 5000 });
    // Its reset has passed, so the next question is asked, and its answer clears the mark.
    expect(await connection().ask()).toEqual({ value: { answer: "Amber." } });
    expect(state()?.outAt).toBeNull();
  });

  it("refuses without asking while a usage limit holds until a time still to come", async () => {
    const question = held();
    const { record, connection } = engine(question.askOnce);
    record.commit({
      id: `${REPORT_ID_PREFIX}out`,
      kind: "subscription.out",
      payload: { subscriptionId: "codex", until: 60_000 },
      at: 5000,
    });
    expect(await connection().ask()).toEqual({
      refused: "Codex has reached its usage limit. Try again once it resets.",
      kind: "usage-limit",
    });
    expect(question.asked).toHaveLength(0);
  });

  it("F-787: refuses with plain words when the program fails or gives nothing", async () => {
    const failing = engine(() => Promise.reject(new Error("Codex ended with code 1")));
    expect(await failing.connection().ask()).toEqual({
      refused: "Codex gave no answer.",
      kind: "failed",
    });
    const other = engine(async () => ({ failure: { kind: "other" } }));
    expect(await other.connection().ask()).toEqual({
      refused: "Codex gave no answer.",
      kind: "failed",
    });
    const model = engine(async () => ({ failure: { kind: "model_refused" } }));
    expect(await model.connection().ask()).toEqual({
      refused: "Codex doesn't offer that model.",
      kind: "model-not-offered",
    });
    const empty = engine(async () => ({ answer: "  \n" }));
    expect(await empty.connection().ask()).toEqual({
      refused: "Codex gave no answer.",
      kind: "no-answer",
    });
  });

  describe("F-787: the limit across connections", () => {
    const full = {
      kind: "engine-busy",
      refused: "The engine is busy with 3 other requests. Try again when one finishes.",
    };

    it("counts all three before their folders are ready and refuses a fourth without waiting", async () => {
      const question = held();
      const { asker, connection } = engine(question.askOnce);
      const callers = [connection(), connection(), connection()];
      const pending = callers.map((caller) => caller.ask());
      const fourth = connection();
      // All four calls in the same turn. A refusal must settle without waiting for any I/O.
      expect(await Promise.race([fourth.ask(), Promise.resolve("waited")])).toEqual(full);
      expect(await callers[0]!.ask()).toEqual({
        kind: "busy",
        refused: "A question is already being answered here. Wait for it, or stop it.",
      });
      await question.called(3);
      expect(await fourth.stop()).toEqual({ value: { result: "none" } });
      asker.close();
      for (const result of await Promise.all(pending)) {
        expect(result).toEqual({ refused: "The engine is closing.", kind: "closing" });
      }
      for (const { input } of question.asked) expect(input.signal?.aborted).toBe(true);
      for (const caller of callers)
        expect(await caller.stop()).toEqual({ value: { result: "none" } });
      expect(await fourth.ask()).toEqual({ refused: "The engine is closing.", kind: "closing" });
    });

    it.each([
      [1, "The engine is busy with 1 other request. Try again when one finishes."],
      [2, "The engine is busy with 2 other requests. Try again when one finishes."],
    ] as const)("uses the limit of %i in the refusal", async (concurrencyLimit, refused) => {
      const question = held();
      const { connection } = engine(question.askOnce, { concurrencyLimit });
      const pending = Array.from({ length: concurrencyLimit }, () => connection().ask());
      await question.called(concurrencyLimit);
      expect(await connection().ask()).toEqual({ kind: "engine-busy", refused });
      expect(question.asked).toHaveLength(concurrencyLimit);
      for (const call of question.asked) call.answer({ answer: "Amber" });
      await Promise.all(pending);
    });

    it.each([
      "answer",
      "wrong shape",
      "stop",
      "timeout",
      "first timeout",
      "long timeout",
      "disconnect",
      "program failure",
    ])("releases exactly one place after %s", async (ending) => {
      const timeout = ending.endsWith("timeout");
      if (timeout) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        onTestFinished(() => void vi.useRealTimers());
      }
      const question = held();
      const { connection } = engine(question.askOnce, {
        reportsFirstOutput: true,
        firstReplyMs: 10,
        longTotalMs: 20,
      });
      const first = connection();
      const long = ending === "first timeout" || ending === "long timeout";
      const endingCall = first.ask(
        ending === "wrong shape" ? { schema: THEME } : long ? { wait: "long" } : {},
      );
      await question.called();
      if (long) question.asked[0]!.input.onProgramStart!();
      if (ending === "long timeout") question.asked[0]!.input.onFirstOutput!();
      // Only the first deadline will pass. The two other connections stay busy.
      if (timeout) vi.advanceTimersByTime(1);
      const others = [connection().ask(), connection().ask()];
      await question.called(3);
      const next = connection();
      expect(await next.ask()).toEqual(full);
      const call = question.asked[0]!;
      switch (ending) {
        case "answer":
          call.answer({ answer: "Amber" });
          expect(await endingCall).toEqual({ value: { answer: "Amber" } });
          break;
        case "wrong shape":
          call.answer({ answer: "{}" });
          expect(await endingCall).toHaveProperty("kind", "wrong-shape");
          break;
        case "stop":
          await first.stop();
          expect(await endingCall).toHaveProperty("kind", "stopped");
          break;
        case "timeout":
        case "first timeout":
        case "long timeout":
          vi.advanceTimersToNextTimer();
          expect(await endingCall).toHaveProperty(
            "kind",
            ending === "first timeout" ? "timed-out-first-reply" : "timed-out",
          );
          break;
        case "disconnect":
          first.gone.abort();
          expect(await endingCall).toHaveProperty("kind", "stopped");
          break;
        case "program failure":
          call.fail(new Error("program ended"));
          expect(await endingCall).toHaveProperty("kind", "failed");
          break;
      }
      const replacement = next.ask();
      await question.called(4);
      // A late result or a second stop cannot free the replacement's place.
      call.answer({ answer: "Late" });
      expect(await first.stop()).toEqual({ value: { result: "none" } });
      expect(await connection().ask()).toEqual(full);
      for (const active of question.asked.slice(1)) active.answer({ answer: "Amber" });
      for (const result of await Promise.all([...others, replacement])) {
        expect(result).toEqual({ value: { answer: "Amber" } });
      }
    });
  });

  it("F-787: uses the same socket again after stopping the third question and drops its late answer", async () => {
    const question = held();
    const { record, asker } = engine(question.askOnce, { reportsFirstOutput: true });
    const server = await serve(record, { callers: asker.callers });
    const peer = await owner(server.port);
    const ask = (id: string) =>
      peer.send({
        t: "call",
        id,
        kind: "agent.ask",
        payload: { subscription: "codex", model: MODEL, prompt: "A warm theme?", wait: "long" },
      });
    for (const n of [1, 2, 3, 4]) {
      const id = "ask" + n;
      ask(id);
      await question.called(n);
      const call = question.asked[n - 1]!;
      call.input.onProgramStart!();
      if (n === 3) {
        peer.send({ t: "call", id: "stop", kind: "agent.ask.stop", payload: {} });
        expect([await peer.next(), await peer.next()]).toEqual(
          expect.arrayContaining([
            { t: "answer", id: "stop", ok: true, value: { result: "stopped" } },
            { t: "answer", id, ok: false, reason: "The question was stopped.", kind: "stopped" },
          ]),
        );
        expect(call.input.signal!.aborted).toBe(true);
        continue;
      }
      if (n === 4) question.asked[2]!.answer({ answer: "Late" });
      call.input.onFirstOutput!();
      call.answer({ answer: "Amber" });
      expect(await peer.next()).toEqual({ t: "answer", id, ok: true, value: { answer: "Amber" } });
    }
  });

  it("is a call a person who may send a message may make, over the socket", async () => {
    expect(CALL_SCOPES["agent.ask"]).toBe("operate");
    expect(CALL_SCOPES["agent.ask.stop"]).toBe("operate");
    expect(CALL_SCOPES["agent.ask.subscriptions"]).toBe("operate");
    const question = held();
    const { record, asker } = engine(question.askOnce);
    const server = await serve(record, { callers: asker.callers });
    const peer = await owner(server.port);
    const payload = { subscription: "codex", model: MODEL, prompt: "A warm theme?" };
    peer.send({ t: "call", id: "a1", kind: "agent.ask", payload });
    await question.called();
    peer.send({ t: "call", id: "a2", kind: "agent.ask", payload });
    expect(await peer.next()).toEqual({
      t: "answer",
      id: "a2",
      ok: false,
      reason: "A question is already being answered here. Wait for it, or stop it.",
      kind: "busy",
    });
    peer.send({ t: "call", id: "a3", kind: "agent.ask.stop", payload: {} });
    const answers = [await peer.next(), await peer.next()];
    expect(answers).toEqual(
      expect.arrayContaining([
        { t: "answer", id: "a3", ok: true, value: { result: "stopped" } },
        { t: "answer", id: "a1", ok: false, reason: "The question was stopped.", kind: "stopped" },
      ]),
    );
  });
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

it("refuses unsupported, oversized or malformed previews before asking and removes the question folder", async () => {
  const question = held();
  const { codex, connection } = engine(question.askOnce);
  const { ask } = connection();
  expect(await ask({ images: [png] })).toMatchObject({ kind: "unsupported" });
  Object.assign(codex, { acceptsAskImages: true });
  for (const images of [
    null,
    [],
    [png, png, png, png, png],
    [png.slice(0, -4)],
    ["file:///image.png"],
    [png.replace("42mNk", "42mNj")],
    [png.repeat(3000), png, png, png],
  ]) {
    expect(await ask({ images })).toMatchObject({ kind: "bad-request" });
  }
  expect(question.asked).toHaveLength(0);
  const asking = ask({ images: [png, png] });
  await question.called();
  const { input, answer } = question.asked[0]!;
  expect(input.images).toEqual([png, png]);
  answer({ answer: "Amber" });
  expect(await asking).toEqual({ value: { answer: "Amber" } });
  expect(existsSync(input.cwd)).toBe(false);
});

it("retries a failed preview removal without losing the answer", async () => {
  const home = tempDir("questions-");
  const question = held();
  const { codex, connection } = engine(question.askOnce, { home });
  Object.assign(codex, { acceptsAskImages: true });
  const asking = connection().ask({ images: [png] });
  await question.called();
  const { input, answer } = question.asked[0]!;
  writeFileSync(join(input.cwd, "preview-1.png"), Buffer.from(png, "base64"));
  vi.mocked(files.rm).mockRejectedValueOnce(new Error("file is busy"));
  answer({ answer: "Amber" });
  expect(await asking).toEqual({ value: { answer: "Amber" } });
  expect(existsSync(input.cwd)).toBe(false);
});

it("on restart removes only this engine's abandoned preview folders and leaves a live question alone", async () => {
  const home = tempDir("questions-");
  const question = held();
  const { codex, connection } = engine(question.askOnce, { home });
  Object.assign(codex, { acceptsAskImages: true });
  const asking = connection().ask({ images: [png] });
  await question.called();
  const { input, answer } = question.asked[0]!;
  const preview = join(input.cwd, "preview-1.png");
  writeFileSync(preview, Buffer.from(png, "base64"));
  const root = join(home, "question-previews");
  const abandoned = join(root, "ask-" + randomUUID());
  const unrelated = join(root, "unrelated");
  const other = join(tempDir("other-engine-"), "question-previews", "ask-" + randomUUID());
  for (const folder of [abandoned, unrelated, other]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "preview-1.png"), Buffer.from(png, "base64"));
  }
  const restarted = await startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: ENV });
  try {
    expect(existsSync(abandoned)).toBe(false);
    expect(readdirSync(root)).toContain("unrelated");
    expect(existsSync(other)).toBe(true);
    expect(existsSync(preview)).toBe(true);
    expect(input.cwd).toMatch(/^.+[\\/]question-previews[\\/]ask-/);
  } finally {
    answer({ answer: "Amber" });
    await asking;
    await restarted.close();
  }
  expect(existsSync(input.cwd)).toBe(false);
});

it("keeps a failed removal for the next start even when logging fails", async () => {
  const home = tempDir("questions-");
  const log = vi.fn(() => {
    throw new Error("log closed");
  });
  const question = held();
  const { codex, connection } = engine(question.askOnce, { home, log });
  Object.assign(codex, { acceptsAskImages: true });
  const asking = connection().ask({ images: [png] });
  await question.called();
  const { input, answer } = question.asked[0]!;
  const preview = join(input.cwd, "preview-1.png");
  writeFileSync(preview, Buffer.from(png, "base64"));
  vi.mocked(files.rm)
    .mockRejectedValueOnce(new Error(preview))
    .mockRejectedValueOnce(new Error(preview));
  answer({ answer: "Amber" });
  expect(await asking).toEqual({ value: { answer: "Amber" } });
  expect(log).toHaveBeenCalledWith("A temporary question folder could not be removed.");
  expect(existsSync(preview)).toBe(true);
  const restarted = await startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: ENV });
  await restarted.close();
  expect(existsSync(input.cwd)).toBe(false);
});

it("never opens or sweeps preview storage through a link", async () => {
  const home = tempDir("questions-");
  const outside = tempDir("elsewhere-");
  const keep = join(outside, "ask-" + randomUUID());
  mkdirSync(keep);
  symlinkSync(outside, join(home, "question-previews"), "junction");
  const restarted = await startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: ENV });
  await restarted.close();
  expect(existsSync(keep)).toBe(true);
  const askOnce = vi.fn(async () => ({ answer: "Amber" }));
  const { codex, connection } = engine(askOnce, { home });
  Object.assign(codex, { acceptsAskImages: true });
  expect(await connection().ask({ images: [png] })).toMatchObject({ kind: "failed" });
  expect(askOnce).not.toHaveBeenCalled();
});

it("keeps a separate illustration request out of ordinary answers, even on failure or Stop", async () => {
  const ordinary = vi.fn(async () => ({ answer: "no" }));
  const { codex, connection } = engine(ordinary, { reportsFirstOutput: true });
  const me = connection();
  const req = { illustration: true, wait: "long" };
  expect(await me.ask(req)).toMatchObject({ kind: "unsupported" });
  const photo = "data:image/jpeg;base64,/9j/AA==";
  const illustrate = vi.fn(async (): Promise<Illustration> => ({
    photo,
  }));
  Object.assign(codex, { acceptsAskImages: true, illustrate });
  expect(await me.subscriptions()).toMatchObject({
    value: { asks: { codex: { illustration: true } } },
  });
  for (const bad of [
    { illustration: 1 },
    { wait: "short" },
    { schema: THEME },
    { prompt: "x".repeat(4801) },
  ])
    expect(await me.ask({ ...req, ...bad })).toMatchObject({ kind: "bad-request" });
  expect(illustrate).not.toHaveBeenCalled();
  expect(await me.ask(req)).toEqual({
    value: { answer: { route: "chatgpt", model: "gpt-image", photo } },
  });
  illustrate.mockResolvedValueOnce({ kind: "image-limit" });
  expect(await me.ask(req)).toMatchObject({ kind: "image-limit" });
  illustrate.mockResolvedValueOnce({ photo: "https://example.invalid" });
  expect(await me.ask(req)).toMatchObject({ kind: "image-empty" });
  illustrate.mockResolvedValueOnce({ photo: photo + "a".repeat(3 * 1024 * 1024) });
  expect(await me.ask(req)).toMatchObject({ kind: "image-empty" });
  const waiting = Promise.withResolvers<void>();
  illustrate.mockImplementationOnce(() => {
    waiting.resolve();
    return new Promise(() => {});
  });
  const response = me.ask(req);
  await waiting.promise;
  await me.stop();
  expect(await response).toMatchObject({ kind: "stopped" });
  expect(ordinary).not.toHaveBeenCalled();
});

it("keeps the image check in the local log and the one setup refusal on the wire", async () => {
  const log = vi.fn();
  const { codex, connection } = engine(async () => ({ answer: "unused" }), {
    reportsFirstOutput: true,
    log,
  });
  Object.assign(codex, {
    acceptsAskImages: true,
    async illustrate(input: AskOnceInput) {
      input.onIllustrationIssue?.("thread/start model, model missing");
      return { kind: "image-setup" };
    },
  });
  const ask = () => connection().ask({ illustration: true, wait: "long" });
  const refusal = {
    kind: "image-setup",
    refused: "Studio couldn’t verify the ChatGPT connection for images. Your theme is unchanged.",
  };
  expect(await ask()).toEqual(refusal);
  expect(log.mock.calls).toEqual([["Studio illustration: thread/start model, model missing"]]);
  log.mockImplementation(() => {
    throw Error("offline");
  });
  expect(await ask()).toEqual(refusal);
});
