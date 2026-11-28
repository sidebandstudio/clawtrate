// Before Pip's example messages Marlow's main task, the seed waits for the gateway's notice turn
// there (#1146, #1149). Marlow's first run in that task takes in the notices of Marlow's other
// tasks, and the gateway runs one more there about 20 s later; Pip's message sent while that turn
// was admitted failed, or the gateway's turn did. Pip's example comes last, so the other examples
// fill that time. Here a stand-in gateway plays Marlow's main task. Time is faked; nothing waits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTICED_MAIN_TASKS,
  NOTICE_TURN_BOUND_MS,
  NOTICE_TURN_LIMIT_MS,
  awaitNoticeTurn,
  seedExamples,
  type OwnRuns,
} from "../src/examples.ts";
import { SCENARIO_EXAMPLES, sessionKeyFor } from "../src/seed-data.ts";

const MARLOW_MAIN = "agent:marlow:main";
const SEED_RUN = "11111111-1111-4111-8111-111111111111";
const GATEWAY_RUN = "22222222-2222-4222-8222-222222222222";
const NOTICE_TEXT =
  'Session "agent:marlow:newsletter-intro" changed (other actor). Reconcile before acting: session_status sessionKey "agent:marlow:newsletter-intro" changesSince 7.';
const NOTE = { role: "user", content: "Reply with a note on Saturday's plan." };
const NOTICE = {
  role: "user",
  provenance: { kind: "internal_system", sourceTool: "session" },
  content: NOTICE_TEXT,
};

/** One moment of Marlow's main task: its row, whether its history has the notice, and reads that fail. */
type Phase = {
  fromMs: number;
  row: Record<string, unknown>;
  notice: boolean;
  /** A read that errors at once, or never answers within its time. */
  list?: "error" | "hang";
  history?: "error" | "hang";
};
const idle = { status: "done", lastRunId: SEED_RUN };
const running = { status: "running", hasActiveRun: true, lastRunId: GATEWAY_RUN };
const ended = { status: "done", lastRunId: GATEWAY_RUN };

/** A read as the client makes it: an error, or no answer until the time it was given runs out. */
function misread(how: "error" | "hang", timeoutMs: number): Promise<never> {
  if (how === "error") return Promise.reject(new Error("gateway closed the connection"));
  return new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs),
  );
}

/** The task as `phases` say, by the time since the wait began; the last phase that started. */
function standIn(phases: Phase[]) {
  const begun = Date.now();
  const now = () => phases.findLast((p) => Date.now() - begun >= p.fromMs)!;
  /** Each read: its method, when it was made and the time it was given, since the wait began. */
  const reads: { method: string; atMs: number; timeoutMs: number }[] = [];
  const request = vi.fn(
    async (method: string, params: Record<string, unknown>, timeoutMs: number) => {
      reads.push({ method, atMs: Date.now() - begun, timeoutMs });
      const phase = now();
      if (method === "sessions.list") {
        expect(params).toEqual({ agentId: "marlow", search: MARLOW_MAIN });
        if (phase.list) return misread(phase.list, timeoutMs);
        return { sessions: [{ key: MARLOW_MAIN, ...phase.row }] };
      }
      expect(method).toBe("chat.history");
      expect(params).toEqual({ sessionKey: MARLOW_MAIN, limit: 200 });
      if (phase.history) return misread(phase.history, timeoutMs);
      return { messages: phase.notice ? [NOTE, NOTICE] : [NOTE] };
    },
  );
  return { request: request as never, calls: request, reads };
}

/** The wait's outcome, how long it took and what it printed, once the faked time has run out. */
async function wait(op: { request: never }, own: OwnRuns) {
  const begun = Date.now();
  const lines: string[] = [];
  let outcome: { ok: true } | { ok: false; error: Error } | null = null;
  let tookMs = -1;
  void awaitNoticeTurn(op, MARLOW_MAIN, own, (line) => lines.push(line)).then(
    () => ((outcome = { ok: true }), (tookMs = Date.now() - begun)),
    (error: Error) => ((outcome = { ok: false, error }), (tookMs = Date.now() - begun)),
  );
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  return { outcome: outcome as typeof outcome, tookMs, lines };
}

/** The seed's run in the task ended `agoMs` before the wait began. */
const ownRun = (agoMs: number): OwnRuns => ({ runIds: [SEED_RUN], endedAt: Date.now() - agoMs });

const unconfirmed = (why: string) =>
  `    the gateway's notice turn in ${MARLOW_MAIN} could not be confirmed (${why}); going on`;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Pip's message waits for the gateway's notice turn in Marlow's main task (#1146, #1149)", () => {
  it("messages Marlow's main task last, after the example that first runs there", () => {
    const pip = SCENARIO_EXAMPLES.at(-1)!;
    expect(sessionKeyFor(pip.botId, pip.slug)).toBe("agent:pip:ask-marlow");
    expect(pip.recipientSession).toBe(MARLOW_MAIN);
    expect(SCENARIO_EXAMPLES.filter((e) => e.recipientSession)).toEqual([pip]);
    expect(SCENARIO_EXAMPLES.findIndex((e) => sessionKeyFor(e.botId, e.slug) === MARLOW_MAIN)).toBe(
      0,
    );
    // The order leaves the final wait's tasks as they were (#1111).
    expect(NOTICED_MAIN_TASKS).toEqual([MARLOW_MAIN]);
  });

  it("goes on at once when the notice turn has already ended", async () => {
    const op = standIn([{ fromMs: 0, row: ended, notice: true }]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(30_000));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBe(0);
    expect(lines).toEqual([`    the gateway's notice turn in ${MARLOW_MAIN} has ended`]);
    expect(op.calls).toHaveBeenCalledTimes(2);
  });

  it("waits while the notice is not yet written, written but not started, and running", async () => {
    const op = standIn([
      { fromMs: 0, row: idle, notice: false },
      // Admitted: the notice is in the history, and the task's latest run is still the seed's.
      { fromMs: 12_000, row: idle, notice: true },
      { fromMs: 14_000, row: running, notice: true },
      { fromMs: 17_000, row: ended, notice: true },
    ]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(5_000));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(17_000);
    expect(tookMs).toBeLessThan(19_000);
    expect(lines).toEqual([`    the gateway's notice turn in ${MARLOW_MAIN} has ended`]);
  });

  it("stops the seed when the notice turn ended failed, naming the run and its error", async () => {
    const failed = {
      status: "failed",
      lastRunId: GATEWAY_RUN,
      lastRunError: "Session transcript keyed user is outside the current turn: 59ed96f2",
    };
    const op = standIn([
      { fromMs: 0, row: running, notice: true },
      { fromMs: 3_000, row: failed, notice: true },
    ]);
    const { outcome, tookMs } = await wait(op, ownRun(20_000));
    expect(outcome).toMatchObject({ ok: false });
    expect(tookMs).toBeLessThan(5_000);
    // The final wait's words for a failed run, so one signature names it wherever it is found.
    expect((outcome as unknown as { error: Error }).error.message).toBe(
      `${MARLOW_MAIN}: its latest run ${GATEWAY_RUN} ended failed (Session transcript keyed user is outside the current turn: 59ed96f2), after the seed's own runs there ended well`,
    );
  });

  it("goes on at the bound, and says so, when no notice turn comes", async () => {
    const op = standIn([{ fromMs: 0, row: idle, notice: false }]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(10_000));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(NOTICE_TURN_BOUND_MS - 10_000);
    expect(tookMs).toBeLessThan(NOTICE_TURN_BOUND_MS - 10_000 + 2_000);
    expect(lines).toEqual([
      `    no notice turn came in ${MARLOW_MAIN} within 60 s of the seed's run there; going on`,
    ]);
  });

  it("waits past the bound for a run in progress, then goes on once it ends", async () => {
    const op = standIn([
      { fromMs: 0, row: idle, notice: false },
      { fromMs: 40_000, row: running, notice: false },
      { fromMs: 90_000, row: ended, notice: false },
    ]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(0));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBeGreaterThanOrEqual(90_000);
    expect(tookMs).toBeLessThan(92_000);
    expect(lines).toEqual([
      `    no notice turn came in ${MARLOW_MAIN} within 60 s of the seed's run there; going on`,
    ]);
  });

  it("stops 120 s after the seed's run there ended, no later, when a run is still in progress", async () => {
    expect(NOTICE_TURN_LIMIT_MS).toBe(120_000);
    for (const agoMs of [0, 30_000]) {
      const op = standIn([
        { fromMs: 0, row: idle, notice: false },
        { fromMs: 10_000, row: running, notice: true },
      ]);
      const { outcome, tookMs } = await wait(op, ownRun(agoMs));
      expect(outcome).toMatchObject({ ok: false });
      expect(tookMs).toBe(NOTICE_TURN_LIMIT_MS - agoMs);
      expect((outcome as unknown as { error: Error }).error.message).toBe(
        `${MARLOW_MAIN} still had a run in progress (latest run ${GATEWAY_RUN}) 120 s after the seed's own run there ended`,
      );
      // Every read had only the time left until the limit, and none began after it.
      for (const read of op.reads) {
        expect(read.atMs).toBeLessThan(NOTICE_TURN_LIMIT_MS - agoMs);
        expect(read.timeoutMs).toBe(NOTICE_TURN_LIMIT_MS - agoMs - read.atMs);
      }
    }
  });

  it("goes on, saying the turn was not confirmed, when a read errors", async () => {
    const op = standIn([{ fromMs: 0, row: idle, notice: false, list: "error" }]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(5_000));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBe(0);
    expect(lines).toEqual([unconfirmed("sessions.list: gateway closed the connection")]);

    const history = standIn([{ fromMs: 0, row: ended, notice: true, history: "error" }]);
    const second = await wait(history, ownRun(5_000));
    expect(second.outcome).toEqual({ ok: true });
    expect(second.lines).toEqual([unconfirmed("chat.history: gateway closed the connection")]);
  });

  it("goes on at the limit, saying the turn was not confirmed, when a read hangs past it", async () => {
    // A run in progress, then a read that never answers: the wait gives it the time left, no more.
    const op = standIn([
      { fromMs: 0, row: running, notice: false },
      { fromMs: 100_000, row: running, notice: false, list: "hang" },
    ]);
    const { outcome, tookMs, lines } = await wait(op, ownRun(0));
    expect(outcome).toEqual({ ok: true });
    expect(tookMs).toBe(NOTICE_TURN_LIMIT_MS);
    const hung = op.reads.at(-1)!;
    expect(hung.timeoutMs).toBe(NOTICE_TURN_LIMIT_MS - hung.atMs);
    expect(lines).toEqual([
      unconfirmed(`sessions.list: timed out after ${NOTICE_TURN_LIMIT_MS - hung.atMs}ms`),
    ]);
  });
});

describe("the seeder waits for the notice turn before the example that messages that task", () => {
  const notes = SCENARIO_EXAMPLES.find((e) => sessionKeyFor(e.botId, e.slug) === MARLOW_MAIN)!;
  const askMarlow = SCENARIO_EXAMPLES.find((e) => e.recipientSession === MARLOW_MAIN)!;

  /** The seeder's steps, in order: each example's seed or check, and each read of the gateway. */
  async function seeder(examples: typeof SCENARIO_EXAMPLES, seededKeys: string[] = []) {
    const op = standIn([{ fromMs: 0, row: ended, notice: true }]);
    const steps: string[] = [];
    op.calls.mockImplementation(async (method: string) => {
      steps.push(method);
      return method === "sessions.list"
        ? { sessions: [{ key: MARLOW_MAIN, ...ended }] }
        : { messages: [NOTE, NOTICE] };
    });
    const lines: string[] = [];
    await seedExamples(op as never, examples, {
      seeded: (_example, key) => seededKeys.includes(key),
      seed: async (example) => {
        steps.push(`seed ${example.label}`);
        return { runId: example === notes ? SEED_RUN : crypto.randomUUID(), endedAt: Date.now() };
      },
      verify: async (example) => void steps.push(`verify ${example.label}`),
      log: (line) => lines.push(line),
    });
    return { steps, lines };
  }

  it("reads Marlow's main task after the seed's run there and before Pip's message", async () => {
    const { steps, lines } = await seeder([notes, askMarlow]);
    expect(steps).toEqual([
      `seed ${notes.label}`,
      "sessions.list",
      "chat.history",
      `seed ${askMarlow.label}`,
    ]);
    expect(lines).toEqual([
      `  Marlow: ${notes.label}`,
      `  Pip: ${askMarlow.label}`,
      `    the gateway's notice turn in ${MARLOW_MAIN} has ended`,
    ]);
  });

  it("asks nothing and prints nothing more when the seed ran nothing in that task this time", async () => {
    // An instance seeded before: Marlow's example is only verified, its notice long past.
    const before = await seeder([notes, askMarlow], [MARLOW_MAIN]);
    expect(before.steps).toEqual([`verify ${notes.label}`, `seed ${askMarlow.label}`]);
    expect(before.lines).toEqual([
      `  Marlow: ${notes.label} (already seeded, verified)`,
      `  Pip: ${askMarlow.label}`,
    ]);
    const alone = await seeder([askMarlow]);
    expect(alone.steps).toEqual([`seed ${askMarlow.label}`]);
  });
});
