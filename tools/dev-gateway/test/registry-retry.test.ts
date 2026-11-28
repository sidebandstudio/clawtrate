// A seed read the gateway answers with UNAVAILABLE while it registers an agent database is read
// again within one 30 s allowance for each operation; any other answer, and that one once the
// allowance is used, is handled as before, and the seed's writes are never sent again for it (#1075).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isRegistryChanging,
  openInstance,
  readThroughRegistry,
  REGISTRY_ANSWERS,
  registryAllowance,
  seedConversations,
} from "../src/cli.ts";
import type { OpenclawRunner, RunResult } from "../src/env.ts";
import type { SeedBot } from "../src/seed-data.ts";

const [OWNERSHIP_CHANGING, CHANGED] = REGISTRY_ANSWERS as [string, string];

/** The CLI's output for a gateway call that failed with `error`. */
const output = (error: Record<string, unknown>) =>
  JSON.stringify({ ok: false, error }, null, 2) + "\n";

/** A failed `openclaw gateway call sessions.list`, as `must` throws it, around the CLI's output. */
const failed = (text: string) =>
  new Error(
    `openclaw --profile clawtrate-dev-ios-1 gateway call sessions.list --params {"agentId":"pip","search":"agent:pip:weekend-trip"} --json --timeout 60000 failed:\n${text}`,
  );

const answer = (message: string, code = "UNAVAILABLE") =>
  output({ type: "gateway_request_error", code, message, retryable: false });

/** The CLI's output when the gateway didn't answer in its 60 s. */
const NOT_ANSWERED = output({
  type: "gateway_transport_error",
  kind: "timeout",
  message: "gateway timeout after 60000ms",
  timeoutMs: 60000,
});

/** The answer of the iPhone workflow's run 46146533606, as the CLI printed it. */
const REGISTERING = failed(answer(OWNERSHIP_CHANGING));
/** The registry's other answer: a registration that settled during the read. */
const SETTLED = failed(answer(CHANGED));
/** Another UNAVAILABLE: the gateway's own "busy" answer. */
const BUSY = failed(
  output({
    type: "gateway_request_error",
    code: "UNAVAILABLE",
    message: "The server is busy. Please try again in a moment.",
    retryable: true,
  }),
);
/** The same words under another code. */
const INVALID = failed(answer(OWNERSHIP_CHANGING, "INVALID_REQUEST"));
/** The code and the words, but in different parts of the output. */
const APART = [
  failed(
    output({
      type: "gateway_request_error",
      code: "INVALID_REQUEST",
      message: OWNERSHIP_CHANGING,
      details: { code: "UNAVAILABLE" },
    }),
  ),
  failed(`${answer("The server is busy.")}"message": ${JSON.stringify(OWNERSHIP_CHANGING)}\n`),
];
const TIMEOUT = failed(NOT_ANSWERED);

/**
 * JSON the CLI could print before its failure that isn't the failure: a warning with an `error`
 * that carries the registry's code and words, one shaped like a failure but of another type, and
 * one with the failure's type but no `ok: false`.
 */
const WARNINGS = [
  JSON.stringify({
    level: "warn",
    error: { type: "gateway_request_error", code: "UNAVAILABLE", message: OWNERSHIP_CHANGING },
  }),
  JSON.stringify({ level: "warn", error: { code: "UNAVAILABLE", message: OWNERSHIP_CHANGING } }),
  JSON.stringify({
    ok: false,
    error: { type: "cli_warning", code: "UNAVAILABLE", message: OWNERSHIP_CHANGING },
  }),
];
const BUSY_OUTPUT = output({
  type: "gateway_request_error",
  code: "UNAVAILABLE",
  message: "The server is busy. Please try again in a moment.",
  retryable: true,
});

const WHAT = "sessions.list for agent:pip:weekend-trip";

/** A clock that moves only when the code under test waits, or when `pass` moves it. */
function fakeClock() {
  const waits: number[] = [];
  const lines: string[] = [];
  let time = 0;
  return {
    waits,
    lines,
    pass: (ms: number) => (time += ms),
    options: {
      sleep: async (ms: number) => {
        waits.push(ms);
        time += ms;
      },
      log: (line: string) => lines.push(line),
      now: () => time,
    },
  };
}

/** A stand-in read that throws `answers` in turn, then returns "rows"; each try takes `takes` ms. */
function standIn(answers: Error[], clock: ReturnType<typeof fakeClock>, takes = 0) {
  let tries = 0;
  return {
    get tries() {
      return tries;
    },
    read: async () => {
      tries += 1;
      // A rule undone could try without end; this ends it with a failure of its own.
      if (tries > 50) throw new Error("tried 50 times");
      clock.pass(takes);
      if (tries <= answers.length) throw answers[tries - 1];
      return "rows";
    },
  };
}

const always = (error: Error) => Array.from({ length: 60 }, () => error);

describe("a seed read while the gateway registers an agent database", () => {
  it("knows exactly those two answers, code and words from one error", () => {
    expect(isRegistryChanging(REGISTERING)).toBe(true);
    expect(isRegistryChanging(SETTLED)).toBe(true);
    for (const other of [BUSY, INVALID, TIMEOUT, ...APART])
      expect(isRegistryChanging(other)).toBe(false);
  });

  it.each(WARNINGS.map((warning, at) => [at + 1, warning] as const))(
    "reads only the CLI's own failure, past other JSON (warning %s)",
    (_at, warning) => {
      expect(isRegistryChanging(failed(`${warning}\n${BUSY_OUTPUT}`))).toBe(false);
      expect(isRegistryChanging(failed(`${warning}\n${answer(OWNERSHIP_CHANGING)}`))).toBe(true);
    },
  );

  it("reads no answer from two failures", () => {
    const registry = answer(OWNERSHIP_CHANGING);
    expect(isRegistryChanging(failed(`${registry}${registry}`))).toBe(false);
    expect(isRegistryChanging(failed(`${registry}${BUSY_OUTPUT}`))).toBe(false);
  });

  it.each([
    ["ownership is changing", REGISTERING],
    ["changed during discovery", SETTLED],
  ])("is read again once the answer clears: %s", async (_name, registering) => {
    const clock = fakeClock();
    const stand = standIn([registering], clock);
    await expect(
      readThroughRegistry(stand.read, registryAllowance(clock.options), WHAT),
    ).resolves.toBe("rows");
    expect(stand.tries).toBe(2);
    expect(clock.waits).toEqual([1_000]);
    expect(clock.lines).toEqual([
      `  the gateway is registering an agent database; reading ${WHAT} again in 1 s`,
    ]);
  });

  it("throws the answer itself once the allowance is used", async () => {
    const clock = fakeClock();
    const stand = standIn(always(REGISTERING), clock);
    await expect(
      readThroughRegistry(stand.read, registryAllowance(clock.options), WHAT),
    ).rejects.toBe(REGISTERING);
    expect(stand.tries).toBe(6);
    expect(clock.waits).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
  });

  it("doesn't start a wait that would end past 30 s from the first answer", async () => {
    const clock = fakeClock();
    // Each read takes 10 s: answers at 10, 21, 33 and 47 s, and an 8 s wait would end at 55 s.
    const stand = standIn(always(REGISTERING), clock, 10_000);
    await expect(
      readThroughRegistry(stand.read, registryAllowance(clock.options), WHAT),
    ).rejects.toBe(REGISTERING);
    expect(clock.waits).toEqual([1_000, 2_000, 4_000]);
  });

  it("goes on with the same allowance across the reads it is given to", async () => {
    const clock = fakeClock();
    const allowance = registryAllowance(clock.options);
    const first = standIn([REGISTERING, REGISTERING, REGISTERING], clock);
    await expect(readThroughRegistry(first.read, allowance, WHAT)).resolves.toBe("rows");
    const second = standIn(always(REGISTERING), clock);
    await expect(readThroughRegistry(second.read, allowance, WHAT)).rejects.toBe(REGISTERING);
    expect(clock.waits).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
    expect(second.tries).toBe(3);
  });

  it.each([
    ["the gateway's busy answer", BUSY],
    ["the same words under another code", INVALID],
    ["the code and the words apart", APART[0]!],
    ["a transport failure", TIMEOUT],
  ])("throws another answer at once: %s", async (_name, other) => {
    const clock = fakeClock();
    const stand = standIn([other], clock);
    await expect(
      readThroughRegistry(stand.read, registryAllowance(clock.options), WHAT),
    ).rejects.toBe(other);
    expect(stand.tries).toBe(1);
    expect(clock.waits).toEqual([]);
  });
});

describe("a seeded task whose reads meet the registry", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const KEY = "agent:pip:weekend-trip";
  const LABEL = "Two days in the mountains";
  const BOT: SeedBot = {
    id: "pip",
    name: "Pip",
    tasks: [
      {
        slug: "weekend-trip",
        label: LABEL,
        turns: [{ prompt: "Plan the weekend.", rounds: [[{ kind: "text", text: "Here it is." }]] }],
      },
    ],
  };
  const DONE = {
    messages: [
      { role: "user", content: "Plan the weekend." },
      { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Here it is." }] },
    ],
  };
  const ok = (value: unknown): RunResult => ({
    status: 0,
    stdout: JSON.stringify(value),
    stderr: "",
  });
  const refused = (text: string): RunResult => ({ status: 1, stdout: text, stderr: "" });
  const LISTED = ok({ sessions: [{ key: KEY, agentId: "pip", label: LABEL }] });

  type Answer = RunResult & { takes?: number };
  type Call = { command: string; args: string[]; extra: number };
  /**
   * An instance whose OpenClaw answers each command (`sessions.create`, `sessions.list`,
   * `chat.history`, `agent`) from its own list in turn, the last answer repeating.
   */
  function instance(answers: Record<string, Answer[]>, clock: ReturnType<typeof fakeClock>) {
    const root = mkdtempSync(join(tmpdir(), "clawtrate-seed-registry-"));
    dirs.push(root);
    const calls: Call[] = [];
    const runner = {
      refusal: () => null,
      gatewayPort: () => 19_999,
      run: async (args: string[], ...extra: unknown[]): Promise<RunResult> => {
        const command = args[0] === "gateway" ? args[2]! : args[0]!;
        calls.push({ command, args, extra: extra.length });
        if (calls.length > 60) throw new Error("called 60 times");
        const list = answers[command] ?? [];
        const used = calls.filter((call) => call.command === command).length;
        const next: Answer = list[Math.min(used, list.length) - 1] ?? refused("not scripted");
        clock.pass(next.takes ?? 0);
        return next;
      },
    };
    const inst = openInstance("seed-registry", {
      home: join(root, "home"),
      runRoot: join(root, "run"),
      runner: runner as unknown as OpenclawRunner,
      listening: async () => true,
    });
    const commands = () => calls.map((call) => call.command);
    return { inst, calls, commands };
  }
  const registering = (message = OWNERSHIP_CHANGING) => refused(answer(message));

  it("reads again once at each of the three reads, and sends no write again", async () => {
    const clock = fakeClock();
    const { inst, calls, commands } = instance(
      {
        // The create and the turn get no answer, so the seed reads to see what they did.
        "sessions.create": [refused(NOT_ANSWERED)],
        agent: [refused(NOT_ANSWERED)],
        "sessions.list": [registering(), LISTED],
        // Turn recovery, then the final check.
        "chat.history": [registering(CHANGED), ok(DONE), registering(), ok(DONE)],
      },
      clock,
    );
    await seedConversations(inst, BOT, new Set(), clock.options);
    expect(commands()).toEqual([
      "sessions.create",
      "sessions.list",
      "sessions.list",
      "agent",
      "chat.history",
      "chat.history",
      "chat.history",
      "chat.history",
    ]);
    // Each read again 1 s after the registry's answer, the writes' recovery waits around them.
    expect(clock.waits).toEqual([5_000, 1_000, 5_000, 1_000, 1_000]);
    expect(clock.lines.filter((line) => line.includes("registering"))).toEqual(
      [`sessions.list for ${KEY}`, `chat.history for ${KEY}`, `chat.history for ${KEY}`].map(
        (what) => `  the gateway is registering an agent database; reading ${what} again in 1 s`,
      ),
    );
    expect(clock.lines.at(-1)).toBe(`  Pip: ${LABEL}`);
    // Every call as before: the CLI's own 60 s, and nothing more given to the runner.
    for (const call of calls.filter((call) => call.args[0] === "gateway"))
      expect(call.args.slice(-2)).toEqual(["--timeout", "60000"]);
    expect(calls.map((call) => call.extra)).toEqual(calls.map(() => 0));
  });

  it("doesn't renew a turn recovery's allowance for its next poll", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      {
        "sessions.create": [ok({})],
        agent: [refused(NOT_ANSWERED)],
        // First poll: three registry answers, then no answer, which goes back to the recovery.
        // Second poll: the allowance goes on from 7 s of waits, 17 s after its first answer.
        "chat.history": [
          registering(),
          registering(),
          registering(),
          refused(NOT_ANSWERED),
          registering(),
          registering(),
        ],
      },
      clock,
    );
    const failure = await seedConversations(inst, BOT, new Set(), clock.options).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(commands()).toEqual([
      "sessions.create",
      "agent",
      ...Array.from({ length: 6 }, () => "chat.history"),
    ]);
    // The recovery's 5 s, then 1, 2 and 4 s; the recovery's 10 s; then 8 s, and 15 s would end
    // 40 s after the first answer.
    expect(clock.waits).toEqual([5_000, 1_000, 2_000, 4_000, 10_000, 8_000]);
    // The answer itself, as the seed stopped on it before #1075.
    expect(failure?.message).toMatch(/gateway call chat\.history .* failed:\n\{/);
    expect(isRegistryChanging(failure)).toBe(true);
  });

  it("doesn't renew a create read-back's allowance for its next poll", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      {
        "sessions.create": [refused(NOT_ANSWERED)],
        // As for the turn: three registry answers and no answer, then two registry answers.
        "sessions.list": [
          registering(),
          registering(),
          registering(),
          refused(NOT_ANSWERED),
          registering(),
          registering(),
        ],
      },
      clock,
    );
    const failure = await seedConversations(inst, BOT, new Set(), clock.options).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(commands()).toEqual([
      "sessions.create",
      ...Array.from({ length: 6 }, () => "sessions.list"),
    ]);
    expect(clock.waits).toEqual([5_000, 1_000, 2_000, 4_000, 10_000, 8_000]);
    expect(failure?.message).toMatch(/gateway call sessions\.list .* failed:\n\{/);
    expect(isRegistryChanging(failure)).toBe(true);
  });

  it("stops the final check on the answer itself, as before, once the allowance is used", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance({ "chat.history": [registering()] }, clock);
    // Already seeded, so the final check is the only call.
    const failure = await seedConversations(inst, BOT, new Set([KEY]), clock.options).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(failure?.message).toBe(
      `openclaw --profile clawtrate-dev-seed-registry gateway call chat.history --params ${JSON.stringify(
        { sessionKey: KEY, limit: 200 },
      )} --json --timeout 60000 failed:\n${answer(OWNERSHIP_CHANGING)}`,
    );
    expect(commands()).toHaveLength(6);
    expect(clock.waits).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
  });

  it("stops the final check after one read when a warning, not the failure, names the registry", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      { "chat.history": [refused(`${WARNINGS[0]}\n${BUSY_OUTPUT}`), ok(DONE)] },
      clock,
    );
    await expect(seedConversations(inst, BOT, new Set([KEY]), clock.options)).rejects.toThrow(
      "The server is busy.",
    );
    expect(commands()).toEqual(["chat.history"]);
    expect(clock.waits).toEqual([]);
  });

  it("reads the final check again when the failure after a warning is the registry's", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      { "chat.history": [refused(`${WARNINGS[0]}\n${answer(OWNERSHIP_CHANGING)}`), ok(DONE)] },
      clock,
    );
    await seedConversations(inst, BOT, new Set([KEY]), clock.options);
    expect(commands()).toEqual(["chat.history", "chat.history"]);
    expect(clock.waits).toEqual([1_000]);
  });

  it("stops the final check after one read when its output holds two failures", async () => {
    const clock = fakeClock();
    const registry = answer(OWNERSHIP_CHANGING);
    const { inst, commands } = instance(
      { "chat.history": [refused(`${registry}${registry}`), ok(DONE)] },
      clock,
    );
    await expect(seedConversations(inst, BOT, new Set([KEY]), clock.options)).rejects.toThrow(
      "gateway call chat.history",
    );
    expect(commands()).toEqual(["chat.history"]);
  });

  it("draws on one allowance on both sides of the final check's transport retry", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      {
        "chat.history": [
          registering(),
          registering(),
          registering(),
          refused(NOT_ANSWERED),
          registering(),
          registering(),
        ],
      },
      clock,
    );
    const failure = await seedConversations(inst, BOT, new Set([KEY]), clock.options).then(
      () => null,
      (error: unknown) => error as Error,
    );
    // 1, 2 and 4 s; the transport retry's 5 s; then 8 s, and 15 s would end 35 s after the first
    // answer.
    expect(clock.waits).toEqual([1_000, 2_000, 4_000, 5_000, 8_000]);
    expect(commands()).toHaveLength(6);
    expect(isRegistryChanging(failure)).toBe(true);
  });

  it("finishes a final check that times out at 60 s, waits 5 s, then takes 30 s", async () => {
    const clock = fakeClock();
    const { inst, calls } = instance(
      {
        "chat.history": [
          { ...refused(NOT_ANSWERED), takes: 60_000 },
          { ...ok(DONE), takes: 30_000 },
        ],
      },
      clock,
    );
    await seedConversations(inst, BOT, new Set([KEY]), clock.options);
    expect(calls).toHaveLength(2);
    expect(clock.waits).toEqual([5_000]);
    expect(clock.options.now()).toBe(95_000);
    expect(clock.lines.at(-1)).toBe(`  Pip: ${LABEL} (already seeded, verified)`);
  });

  it("sends a create again after a read-back that got no answer, as before", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      {
        "sessions.create": [refused(NOT_ANSWERED), ok({})],
        "sessions.list": [refused(NOT_ANSWERED), ok({ sessions: [] })],
        agent: [ok({})],
      },
      clock,
    );
    await seedConversations(inst, BOT, new Set(), clock.options).catch(() => {});
    expect(commands().slice(0, 5)).toEqual([
      "sessions.create",
      "sessions.list",
      "sessions.list",
      "sessions.create",
      "agent",
    ]);
    expect(clock.waits.slice(0, 2)).toEqual([5_000, 10_000]);
  });

  it("reads a turn's task again after a recovery read that got no answer, as before", async () => {
    const clock = fakeClock();
    const { inst, commands } = instance(
      {
        "sessions.create": [ok({})],
        agent: [refused(NOT_ANSWERED)],
        "chat.history": [refused(NOT_ANSWERED), ok(DONE), ok(DONE)],
      },
      clock,
    );
    await seedConversations(inst, BOT, new Set(), clock.options);
    expect(commands()).toEqual([
      "sessions.create",
      "agent",
      "chat.history",
      "chat.history",
      "chat.history",
    ]);
    expect(clock.waits).toEqual([5_000, 10_000]);
  });
});
