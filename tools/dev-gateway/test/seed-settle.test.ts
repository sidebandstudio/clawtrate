// The seed ends only once the gateway's own turns in the bots' main tasks have ended, and stops
// when one ended badly (#576). The seed's messages in Marlow's tasks queue a notice for Marlow's
// main task, their parent, and the gateway runs it there as a turn of its own about 20 s after the
// seed's last run there. Nothing waited for it: on a loaded runner it ended failed after the seed,
// and the iPhone's Home check found "Marlow, a run failed". Here a stand-in gateway plays that
// task's row. Time is faked; nothing waits.
import { GatewayClientRequestTimeoutError } from "@openclaw/gateway-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAIN_TASK_QUIET_MS,
  NOTICED_MAIN_TASKS,
  noticedMainTasks,
  SEED_ANSWER_MS,
  SEED_RUN_MS,
  SEEDED_MAIN_TASKS,
  settleTasks,
} from "../src/examples.ts";
import {
  SCENARIO_EXAMPLES,
  SEED_BOTS,
  type ScenarioExample,
  type SeedBot,
} from "../src/seed-data.ts";

const MARLOW_MAIN = "agent:marlow:main";
const SEED_RUN = "11111111-1111-4111-8111-111111111111";
const GATEWAY_RUN = "22222222-2222-4222-8222-222222222222";

type Turn = { startsAfterMs: number; endsAfterMs: number | null; row: Record<string, unknown> };

/**
 * Reads from `fromMs` on that the gateway doesn't answer. The operator ends each at its limit,
 * `earlyMs` before it as a timer can fire, with `error`.
 */
type Unanswered = { fromMs: number; earlyMs?: number; error: (limitMs: number) => Error };

/**
 * Marlow's main task: the seed's run ended when the wait begins, then the gateway's turn, if any.
 * `reads` is when each read started and the limit it was given.
 */
function standIn(turn: Turn | null, unanswered?: Unanswered) {
  const begun = Date.now();
  const reads: { atMs: number; timeoutMs: number | undefined }[] = [];
  const request = vi.fn(async (method: string, params: unknown, timeoutMs?: number) => {
    expect(method).toBe("sessions.list");
    expect(params).toEqual({ agentId: "marlow", search: MARLOW_MAIN });
    const now = Date.now() - begun;
    reads.push({ atMs: now, timeoutMs });
    if (unanswered && now >= unanswered.fromMs) {
      // A request that names no limit gets the seed operator's own (SEED_ANSWER_MS).
      const limit = timeoutMs ?? SEED_ANSWER_MS;
      await new Promise((resolve) => setTimeout(resolve, limit - (unanswered.earlyMs ?? 0)));
      throw unanswered.error(limit);
    }
    const done = { key: MARLOW_MAIN, status: "done", lastRunId: SEED_RUN, endedAt: begun };
    if (!turn || now < turn.startsAfterMs) return { sessions: [done] };
    if (turn.endsAfterMs === null || now < turn.endsAfterMs) {
      return {
        sessions: [{ ...done, status: "running", hasActiveRun: true, lastRunId: GATEWAY_RUN }],
      };
    }
    return {
      sessions: [
        { ...done, lastRunId: GATEWAY_RUN, endedAt: begun + turn.endsAfterMs, ...turn.row },
      ],
    };
  });
  return { request: request as never, calls: request, reads };
}

/** The wait's outcome, and how long it took, once the faked time has run out. */
async function settle(op: { request: never }, runForMs: number, keys = [MARLOW_MAIN]) {
  const begun = Date.now();
  let outcome: { ok: true } | { ok: false; error: Error } | null = null;
  let tookMs = -1;
  void settleTasks(op, keys).then(
    () => ((outcome = { ok: true }), (tookMs = Date.now() - begun)),
    (error: Error) => ((outcome = { ok: false, error }), (tookMs = Date.now() - begun)),
  );
  await vi.advanceTimersByTimeAsync(runForMs);
  return { outcome: outcome as typeof outcome, tookMs };
}

/** When the gateway's notice turn comes: about 20 s after the seed's last run there. */
const NOTICE_AT_MS = 21_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the seed waits for the gateway's own turns in the main tasks (#576)", () => {
  it("waits for Marlow's main task, which the seed opens and Pip messages", () => {
    expect(SEEDED_MAIN_TASKS).toContain(MARLOW_MAIN);
  });

  it("waits longer than the gateway's 20 s before it runs a notice there", () => {
    expect(MAIN_TASK_QUIET_MS).toBeGreaterThan(20_000);
  });

  it("stops the seed when the gateway's turn there ends failed, naming it", async () => {
    const op = standIn({
      startsAfterMs: NOTICE_AT_MS,
      endsAfterMs: NOTICE_AT_MS + 2_000,
      row: {
        status: "failed",
        lastRunError: "Session event admission no longer owns its destination",
      },
    });
    const { outcome } = await settle(op, 5 * 60_000);
    expect(outcome).toMatchObject({ ok: false });
    const message = (outcome as unknown as { error: Error }).error.message;
    expect(message).toContain(MARLOW_MAIN);
    expect(message).toContain(GATEWAY_RUN);
    expect(message).toContain(
      "ended failed (Session event admission no longer owns its destination)",
    );
  });

  it("ends once that turn ended well and the task has had no run since for the stated time", async () => {
    const op = standIn({ startsAfterMs: NOTICE_AT_MS, endsAfterMs: NOTICE_AT_MS + 2_000, row: {} });
    const { outcome, tookMs } = await settle(op, 5 * 60_000);
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(NOTICE_AT_MS + 2_000 + MAIN_TASK_QUIET_MS);
    expect(tookMs).toBeLessThan(NOTICE_AT_MS + 2_000 + MAIN_TASK_QUIET_MS + 5_000);
  });

  it("ends after the stated time when no turn comes", async () => {
    const { outcome, tookMs } = await settle(standIn(null), 5 * 60_000);
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(MAIN_TASK_QUIET_MS);
    expect(tookMs).toBeLessThan(MAIN_TASK_QUIET_MS + 5_000);
  });

  it("counts an end the gateway marked not to show as no failure, as the app does", async () => {
    // 2026.11.10's end of a turn no person asked for that answered nothing.
    const op = standIn({
      startsAfterMs: NOTICE_AT_MS,
      endsAfterMs: NOTICE_AT_MS + 2_000,
      row: {
        status: "failed",
        lastRunError: "No answer was returned. Ask again if you still need one.",
        suppressErrorNotice: true,
      },
    });
    const { outcome } = await settle(op, 5 * 60_000);
    expect(outcome).toEqual({ ok: true });
  });

  it("counts quiet time to when the tasks were asked, not to when the slowest answered", async () => {
    // Marlow's row is read at once and is idle; Pip's read answers only after 60 s. A turn that
    // starts in Marlow's task while Pip's is still being read is still waited for.
    const PIP_MAIN = "agent:pip:main";
    const begun = Date.now();
    const turnFromMs = 25_000;
    const turnToMs = 120_000;
    const request = vi.fn(async (_method: string, params: { search?: string }) => {
      if (params.search === PIP_MAIN) {
        await new Promise((resolve) => setTimeout(resolve, 60_000));
        return { sessions: [{ key: PIP_MAIN, status: "done", endedAt: begun }] };
      }
      const now = Date.now() - begun;
      const done = { key: MARLOW_MAIN, status: "done", lastRunId: SEED_RUN, endedAt: begun };
      if (now < turnFromMs) return { sessions: [done] };
      if (now < turnToMs) {
        return {
          sessions: [{ ...done, status: "running", hasActiveRun: true, lastRunId: GATEWAY_RUN }],
        };
      }
      return { sessions: [{ ...done, lastRunId: GATEWAY_RUN, endedAt: begun + turnToMs }] };
    });
    const { outcome, tookMs } = await settle({ request: request as never }, 5 * 60_000, [
      MARLOW_MAIN,
      PIP_MAIN,
    ]);
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(turnToMs + MAIN_TASK_QUIET_MS);
  });

  it("stops the seed when that turn never ends, after a stated limit", async () => {
    const op = standIn({ startsAfterMs: NOTICE_AT_MS, endsAfterMs: null, row: {} });
    const limit = MAIN_TASK_QUIET_MS + SEED_RUN_MS;
    const { outcome, tookMs } = await settle(op, limit + 5_000);
    expect(outcome).toMatchObject({ ok: false });
    expect((outcome as unknown as { error: Error }).error.message).toBe(
      `${MARLOW_MAIN} still had a run after ${limit / 1000} s`,
    );
    expect(tookMs).toBeGreaterThanOrEqual(limit);
  });
});

describe("the seed waits only on the main tasks that can get the gateway's change notice (#1066)", () => {
  const task = (slug: string) => ({ slug, label: slug, turns: [] });
  const example = (botId: string, slug: string, recipientSession?: string): ScenarioExample => ({
    botId,
    slug,
    label: slug,
    prompt: "",
    finalText: "",
    toolCalls: [],
    toolErrors: 0,
    results: [],
    ...(recipientSession === undefined ? {} : { recipientSession }),
  });
  const sorted = (keys: string[]) => [...keys].sort();

  it("waits on Marlow's main task alone of the main tasks the seed opens", () => {
    // The gateway's own main task is opened too, and has no task of its own to notice.
    expect(sorted(SEEDED_MAIN_TASKS)).toEqual(["agent:main:main", MARLOW_MAIN]);
    expect(NOTICED_MAIN_TASKS).toEqual([MARLOW_MAIN]);
  });

  it("picks up a new seeded bot whose tasks the seed makes with sessions.create", () => {
    const quill: SeedBot = {
      id: "quill",
      name: "Quill",
      tasks: [{ ...task("main"), main: true }, task("draft")],
    };
    expect(sorted(noticedMainTasks([...SEED_BOTS, quill], SCENARIO_EXAMPLES))).toEqual([
      MARLOW_MAIN,
      "agent:quill:main",
    ]);
  });

  it("picks up a new seeded bot that another bot's task messages", () => {
    const wren: SeedBot = { id: "wren", name: "Wren", tasks: [] };
    const examples = [
      ...SCENARIO_EXAMPLES,
      example("wren", "main"),
      example("pip", "ask-wren", "agent:wren:main"),
    ];
    expect(sorted(noticedMainTasks([...SEED_BOTS, wren], examples))).toEqual([
      MARLOW_MAIN,
      "agent:wren:main",
    ]);
  });

  it("leaves out a main task the seed doesn't open, and a bot that messages only itself", () => {
    // Lark's created tasks have no opened main task to get a notice in.
    const lark: SeedBot = { id: "lark", name: "Lark", tasks: [task("outline")] };
    const wren: SeedBot = { id: "wren", name: "Wren", tasks: [] };
    const examples = [
      ...SCENARIO_EXAMPLES,
      example("wren", "main"),
      example("wren", "note-to-self", "agent:wren:main"),
    ];
    expect(noticedMainTasks([...SEED_BOTS, lark, wren], examples)).toEqual([MARLOW_MAIN]);
  });
});

describe("the seed's wait for the main tasks ends at its limit (#1066)", () => {
  const limit = MAIN_TASK_QUIET_MS + SEED_RUN_MS;
  const notQuiet = `the bots' main tasks were not quiet for ${MAIN_TASK_QUIET_MS / 1000} s within ${limit / 1000} s`;
  // The gateway's turn ends at 290 s; the next read, 45 s later and 10 s before the limit, goes
  // unanswered.
  const turn: Turn = { startsAfterMs: NOTICE_AT_MS, endsAfterMs: 290_000, row: {} };
  const lastReadAtMs = 290_000 + MAIN_TASK_QUIET_MS;
  const clientTimeout = (limitMs: number) =>
    new GatewayClientRequestTimeoutError({
      method: "sessions.list",
      timeoutMs: limitMs,
      requestSent: true,
    });
  const failure = (outcome: unknown) => (outcome as { error: Error }).error;

  it("gives each read only the time left, and stops at the limit with its own words when one goes unanswered", async () => {
    const op = standIn(turn, { fromMs: lastReadAtMs, error: clientTimeout });
    const { outcome, tookMs } = await settle(op, 10 * 60_000);
    expect(outcome).toMatchObject({ ok: false });
    expect(failure(outcome).message).toBe(notQuiet);
    expect(failure(outcome).cause).toBeInstanceOf(GatewayClientRequestTimeoutError);
    expect(tookMs).toBe(limit);
    expect(op.reads.at(-1)).toEqual({ atMs: lastReadAtMs, timeoutMs: limit - lastReadAtMs });
    for (const read of op.reads) expect(read.timeoutMs).toBe(limit - read.atMs);
  });

  it("counts the client's timeout as the limit when its timer fires a moment early", async () => {
    const op = standIn(turn, { fromMs: lastReadAtMs, earlyMs: 1, error: clientTimeout });
    const { outcome, tookMs } = await settle(op, 10 * 60_000);
    expect(failure(outcome).message).toBe(notQuiet);
    expect(tookMs).toBe(limit - 1);
  });

  it("stops with its own words when the gateway closed and didn't come back before the limit", async () => {
    const op = standIn(turn, {
      fromMs: lastReadAtMs,
      error: (limitMs) =>
        new Error(`not reconnected within ${limitMs} ms after the gateway closed (1006)`),
    });
    const { outcome, tookMs } = await settle(op, 10 * 60_000);
    expect(failure(outcome).message).toBe(notQuiet);
    expect(tookMs).toBe(limit);
  });

  it("names the task that still had a run when a read goes unanswered after it", async () => {
    const op = standIn(
      { startsAfterMs: NOTICE_AT_MS, endsAfterMs: null, row: {} },
      { fromMs: limit - 5_000, error: clientTimeout },
    );
    const { outcome, tookMs } = await settle(op, 10 * 60_000);
    expect(failure(outcome).message).toBe(`${MARLOW_MAIN} still had a run after ${limit / 1000} s`);
    expect(tookMs).toBe(limit);
  });

  it("starts no read once the time is up", async () => {
    const op = standIn({ startsAfterMs: NOTICE_AT_MS, endsAfterMs: null, row: {} });
    const { outcome, tookMs } = await settle(op, limit + 60_000);
    expect(failure(outcome).message).toBe(`${MARLOW_MAIN} still had a run after ${limit / 1000} s`);
    expect(tookMs).toBe(limit);
    expect(op.reads.length).toBeGreaterThan(0);
    for (const read of op.reads) expect(read.atMs).toBeLessThan(limit);
  });

  it("still stops at once, as it is, on a read the gateway refused before the limit", async () => {
    const refusal = new Error("sessions.list: missing scope operator.read");
    const request = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      throw refusal;
    });
    const { outcome, tookMs } = await settle({ request: request as never }, 10 * 60_000);
    expect(failure(outcome)).toBe(refusal);
    expect(tookMs).toBe(1_000);
  });
});
