// The plan's limits, asked of Claude Code. A stand-in answers for the SDK's query: no program runs.
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ClaudeAdapter, type Clock, type LookInput } from "../../src/index.ts";
import { limitWindow } from "../../src/claude/events.ts";
import type { QueryLike, RunQuery } from "../../src/claude/launch.ts";
import { claudeLimits, readClaudeLimits } from "../../src/claude/limits.ts";
import { LIMITS_READ_MS } from "../../src/models.ts";
import type { StartProgram } from "../../src/name.ts";
import { claude } from "./harness.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const RESET = "2026-12-23T01:00:00.000Z";
const window = (utilization: unknown, resets_at: unknown = RESET) => ({ utilization, resets_at });
const answer = (rate_limits: unknown, more: Record<string, unknown> = {}) => ({
  session: { total_cost_usd: 3 },
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits,
  behaviors: null,
  ...more,
});
const never: Clock = { sleep: () => new Promise(() => {}) };

/** A query that only answers for its limits; `ask` is what the call does, none for no such call. */
function standIn(ask?: (options: unknown) => Promise<unknown>) {
  const asked: unknown[] = [];
  const query = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKMessage>>(() => {}),
    }),
    interrupt: async () => undefined,
    setModel: async () => {},
    applyFlagSettings: async () => {},
    supportedModels: async () => [],
    ...(ask && {
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: (options: unknown) => {
        asked.push(options);
        return ask(options);
      },
    }),
    close() {},
  } as QueryLike;
  const run: RunQuery = () => query;
  return { query, run, asked };
}

const signedIn: StartProgram = (call) => ({
  ended: Promise.resolve({
    code: 0,
    stdout:
      call.args[0] === "--version"
        ? "2.1.337 (Claude Code)\n"
        : '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}',
  }),
  stop() {},
});
const lookInput = (more: Partial<LookInput> = {}): LookInput => ({
  env: { PATH: claude.dir },
  cwd: "/tmp",
  signal: new AbortController().signal,
  ...more,
});

describe("the limits in Claude Code's answer", () => {
  it("#4655: takes each window's share as given, 0 to 100, with its reset to the minute", () => {
    expect(
      claudeLimits(
        answer({
          five_hour: window(42, "2026-12-23T00:59:59.943648+00:00"),
          seven_day: window(0.5),
          seven_day_opus: window(7),
          extra_usage: { is_enabled: true, used_credits: 900, utilization: 12 },
          seven_day_oauth_apps: window(3),
        }),
      ),
    ).toEqual({
      windows: [
        { id: "five_hour", usedPercent: 42, resetsAt: RESET },
        { id: "seven_day", usedPercent: 0.5, resetsAt: RESET },
        { id: "seven_day_opus", usedPercent: 7, resetsAt: RESET },
      ],
    });
  });

  it("#4655: its 0 to 100 and the event's 0 to 1 give one window the same share", () => {
    const asked = claudeLimits(answer({ five_hour: window(82) }))?.windows[0];
    const told = limitWindow({
      status: "allowed_warning",
      rateLimitType: "five_hour",
      utilization: 0.82,
      resetsAt: Date.parse(RESET) / 1000,
    });
    expect(asked).toEqual(told);
  });

  it("#4655: a window that is null or has no share is left out, never read as 0", () => {
    const given = {
      five_hour: null,
      seven_day: window(null),
      seven_day_opus: window("12"),
      seven_day_sonnet: window(4, null),
    };
    expect(claudeLimits(answer(given))?.windows).toEqual([
      { id: "seven_day_sonnet", usedPercent: 4 },
    ]);
    expect(claudeLimits(answer({ five_hour: null, seven_day: null }))).toBeUndefined();
  });

  it("#4655: one model's window goes by the name given, once, and its list makes the answer whole", () => {
    const model = (display_name: unknown, share: number) => ({ display_name, ...window(share) });
    const limits = claudeLimits(
      answer({
        seven_day_opus: window(7),
        model_scoped: [model("Opus", 9), model("Big Model", 30), model(4, 1), model("", 1)],
      }),
    );
    expect(limits).toEqual({
      windows: [
        { id: "seven_day_opus", usedPercent: 7, resetsAt: RESET },
        { id: "seven_day_big_model", usedPercent: 30, resetsAt: RESET, name: "Big Model" },
      ],
      whole: true,
    });
  });

  it("#4655: a sign-in it gives no plan limits for is told apart, and another shape is no reading", () => {
    const apiKey = answer(null, { rate_limits_available: false, subscription_type: null });
    expect(claudeLimits(apiKey)).toEqual({ windows: [], none: true });
    for (const odd of [undefined, null, "", [], {}, answer(null), answer("soon"), answer({})])
      expect(claudeLimits(odd)).toBeUndefined();
    expect(claudeLimits({ rate_limits: { five_hour: window(5) } })).toBeUndefined();
  });
});

describe("asking Claude Code for its limits", () => {
  it("#4655: always turns the scan of transcripts off", async () => {
    const stand = standIn(async () => answer({ five_hour: window(10) }));
    expect((await readClaudeLimits(stand.query, never))?.windows).toHaveLength(1);
    expect(stand.asked).toEqual([{ skipBehaviors: true }]);
  });

  it("#4655: no such call, a refusal or a slow answer is no reading and no error", async () => {
    expect(await readClaudeLimits(standIn().query, never)).toBeUndefined();
    const refused = standIn(async () => {
      throw new Error("unknown request");
    });
    expect(await readClaudeLimits(refused.query, never)).toBeUndefined();
    const waits: number[] = [];
    const slow = standIn(() => new Promise(() => {}));
    const clock: Clock = { sleep: async (ms) => void waits.push(ms) };
    expect(await readClaudeLimits(slow.query, clock)).toBeUndefined();
    expect(waits).toEqual([LIMITS_READ_MS]);
  });

  it("#4655: a look asks the query it opens for the models, only when told to", async () => {
    const stand = standIn(async () => answer({ five_hour: window(10) }));
    const adapter = new ClaudeAdapter({ run: stand.run, startProgram: signedIn, clock: never });
    expect(await adapter.look(lookInput({ readLimits: () => true }))).toMatchObject({
      signedIn: true,
      models: [],
      limits: { windows: [{ id: "five_hour", usedPercent: 10 }] },
    });
    expect(await adapter.look(lookInput({ readLimits: () => false }))).not.toHaveProperty("limits");
    expect(await adapter.look(lookInput())).not.toHaveProperty("limits");
    // No query opens for the limits alone.
    const readLimits = vi.fn(() => true);
    await adapter.look(lookInput({ readModels: () => false, readLimits }));
    expect(readLimits).not.toHaveBeenCalled();
    expect(stand.asked).toHaveLength(1);
  });

  it("#4655: a refused ask leaves the look's models and sign-in as they were", async () => {
    const refused = standIn(() => Promise.reject(new Error("no")));
    const adapter = new ClaudeAdapter({ run: refused.run, startProgram: signedIn, clock: never });
    expect(await adapter.look(lookInput({ readLimits: () => true }))).toEqual({
      found: true,
      signedIn: true,
      plan: "max",
      models: [],
    });
  });

  it("#4655: a session asks its own running query, and none once it is closed", async () => {
    const stand = standIn(async () => answer({ seven_day: window(33) }));
    const adapter = new ClaudeAdapter({ run: stand.run, clock: never });
    const session = await adapter.openSession({
      cwd: "/tmp",
      instructions: "",
      env: { PATH: claude.dir },
    });
    expect(await session.readLimits!()).toMatchObject({ windows: [{ usedPercent: 33 }] });
    await session.close();
    expect(await session.readLimits!()).toBeUndefined();
    expect(stand.asked).toEqual([{ skipBehaviors: true }]);
  });
});
