// Calendar's recorded runs: each placed when it was due, which a run decided late fired after, and
// one bot's read from that bot's whole list rather than the first routines the app keeps. A stand-in
// engine answers the list and the runs a page at a time, newest fired first. Made-up routines.
import { describe, expect, it, vi } from "vitest";
import { EngineRefusal } from "../src/index.ts";
import { ROUTINE_COMMANDS, runOf } from "../src/commands/routines.ts";

const HOUR = 3_600_000;
// Wed Dec 16, 2026, midnight to midnight in UTC.
const FROM = Date.UTC(2026, 11, 16);
const TO = FROM + 24 * HOUR;

type Run = { id: string; checkInId: string; slot?: unknown; firedAt: number; status: string };
const run = (checkInId: string, id: string, firedAt: number, slot: unknown = firedAt): Run => ({
  id,
  checkInId,
  slot,
  firedAt,
  status: "sent",
});
const full = (each: Run) => ({ taskId: null, turnId: null, reason: null, turn: null, ...each });

/** An engine whose lists and runs are these, the app holding `kept` of its routines. */
function engineOf(over: {
  kept?: string[];
  omitted?: number;
  bots?: Record<string, string[]>;
  runs?: Record<string, Run[]>;
  fail?: string;
  beforeRuns?: (id: string) => Promise<void>;
}) {
  const reads: { kind: string; params: Record<string, unknown> }[] = [];
  const page = <T>(all: T[], params: Record<string, unknown>) => {
    const start = Number((params.after as { id: string } | undefined)?.id ?? 0);
    const end = start + Number(params.limit);
    return {
      items: all.slice(start, end),
      next: end < all.length ? { at: 0, id: `${end}` } : null,
    };
  };
  async function read(kind: string, params: Record<string, unknown>) {
    reads.push({ kind, params });
    if (kind === over.fail) throw new Error("The engine didn't answer in time.");
    if (kind === "checkins.list") {
      const { items, next } = page(over.bots?.[String(params.botId)] ?? [], params);
      return { checkIns: items.map((id) => ({ id, pausedReason: null })), next };
    }
    const id = String(params.checkInId);
    await over.beforeRuns?.(id);
    const all = [...(over.runs?.[id] ?? [])].sort(
      (a, b) => b.firedAt - a.firedAt || b.id.localeCompare(a.id),
    );
    const { items, next } = page(all.map(full), params);
    return { runs: items, next };
  }
  const client = {
    state: {
      connection: { gatewayId: "test", target: 1, hello: 1, status: "connected" },
      routines: { routines: (over.kept ?? []).map((id) => ({ id })), omitted: over.omitted ?? 0 },
    },
    read,
    readNow: read,
  };
  const calendar = (botId?: string) =>
    ROUTINE_COMMANDS.readCalendarRuns(
      { type: "readCalendarRuns", from: FROM, to: TO, ...(botId === undefined ? {} : { botId }) },
      { client } as never,
    );
  return { calendar, reads, client };
}

const many = Array.from({ length: 200 }, (_, n) => `r${n}`);

it("#8299: 200 empty routines take under a second at 25 ms per read with few reads in flight", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let peak = 0;
  let active = 0;
  const { calendar, reads } = engineOf({
    kept: many,
    async beforeRuns() {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active--;
    },
  });
  const start = Date.now();
  const reading = calendar();
  await vi.runAllTimersAsync();
  expect(await reading).toEqual({ ids: many, partial: false, runs: [] });
  expect(reads).toHaveLength(200);
  expect(Date.now() - start).toBeLessThan(750);
  expect(peak).toBeLessThanOrEqual(16);
});

it("#8299: of 1,200 runs the 1,000 due latest include every routine, even when older slots fired late", async () => {
  const runs = Object.fromEntries(
    many.map((id) => [
      id,
      [
        run(id, `${id}-late`, TO + HOUR, FROM),
        ...Array.from({ length: 5 }, (_, n) => run(id, `${id}-${n}`, FROM + (n + 1) * HOUR)),
      ],
    ]),
  );
  const read = await engineOf({ kept: many, runs }).calendar();
  expect(read.partial).toBe(true);
  expect(read.runs).toHaveLength(1_000);
  expect(new Set(read.runs.map((each) => each.jobId))).toEqual(new Set(many));
  expect(read.runs.every((each) => each.dueAt !== FROM)).toBe(true);
});

it("#8299: exactly 1,000 runs are complete even with another page outside the range", async () => {
  const runs = Array.from({ length: 1_000 }, (_, n) => run("r1", `${n}`, FROM + n));
  runs.push(run("r1", "before", FROM - 1));
  const read = await engineOf({ kept: many, runs: { r1: runs } }).calendar();
  expect(read.runs).toHaveLength(1_000);
  expect(read.partial).toBe(false);
});

it("#8299: a new connection cannot finish the previous connection's Calendar read", async () => {
  const { calendar, client, reads } = engineOf({ kept: many });
  const reading = calendar();
  client.state.connection = { ...client.state.connection, hello: 2 };
  await expect(reading).rejects.toThrow();
  expect(reads.length).toBeLessThanOrEqual(16);
});

it("#8299: a refusal after a full routine still fails Calendar for retry and stops further reads", async () => {
  const { calendar, reads } = engineOf({
    kept: many,
    runs: { r0: Array.from({ length: 1_000 }, (_, n) => run("r0", `${n}`, FROM + n)) },
    async beforeRuns(id) {
      if (id === "r1") throw new EngineRefusal("No access.");
    },
  });
  await expect(calendar()).rejects.toThrow("No access.");
  expect(reads.length).toBeLessThanOrEqual(16);
});

describe("#6385: Calendar's recorded runs", () => {
  it("#6385: a run carries when it was due only when its slot is a time, and keeps when it fired", () => {
    const fired = FROM + 9 * HOUR + 20 * 60_000;
    const due = FROM + 9 * HOUR;
    expect(runOf(full(run("r1", "a", fired, due)) as never)).toMatchObject({
      runAt: fired,
      dueAt: due,
    });
    for (const slot of [undefined, null, 0, -1, Number.NaN, 9e15, `${due}`]) {
      const shown = runOf(full({ ...run("r1", "a", fired), slot }) as never);
      expect(shown.runAt).toBe(fired);
      expect(shown).not.toHaveProperty("dueAt");
    }
  });

  it("#6385: a run decided late is on the day it was due, read past pages that fired after the day", async () => {
    const after = Array.from({ length: 250 }, (_, n) =>
      run("r1", `after-${n}`, TO + (n + 2) * HOUR),
    );
    const late = run("r1", "late", TO + HOUR / 2, TO - HOUR);
    const early = run("r1", "early", FROM + HOUR / 6, FROM - 2 * HOUR);
    const onTime = run("r1", "on-time", FROM + 8 * HOUR);
    const before = run("r1", "before", FROM - 3 * HOUR);
    const older = Array.from({ length: 250 }, (_, n) =>
      run("r1", `older-${n}`, FROM - (n + 4) * HOUR),
    );
    const { calendar, reads } = engineOf({
      kept: ["r1"],
      runs: { r1: [...after, late, early, onTime, before, ...older] },
    });
    const { runs, partial } = await calendar();
    expect(runs.map((each) => each.runId)).toEqual(["late", "on-time"]);
    expect(runs[0]).toMatchObject({ runAt: TO + HOUR / 2, dueAt: TO - HOUR });
    expect(partial).toBe(false);
    // The second page has a run fired before the day: no older page is read.
    expect(reads.filter((each) => each.kind === "checkin.runs")).toHaveLength(2);
  });

  it("#6385: one bot's runs are read from that bot's list, past the first 200 routines overall", async () => {
    const kept = Array.from({ length: 200 }, (_, n) => `other-${n}`);
    const engine = engineOf({
      kept,
      omitted: 4,
      bots: { pip: ["pip-1"] },
      runs: { "pip-1": [run("pip-1", "a", FROM + HOUR)] },
    });
    // Other bots' routines left out don't leave out any of this bot's.
    expect(await engine.calendar("pip")).toEqual({
      runs: [expect.objectContaining({ jobId: "pip-1", runId: "a" })],
      partial: false,
      ids: ["pip-1"],
    });
    expect(engine.reads[0]).toMatchObject({ kind: "checkins.list", params: { botId: "pip" } });
    // Every bot's: only the routines the app keeps, and it says some are left out.
    const every = await engine.calendar();
    expect(every.runs).toEqual([]);
    expect(every.partial).toBe(true);
    expect(every.ids).toEqual(kept);
  });

  it("#6385: a bot with more routines than are read says some runs aren't shown", async () => {
    const mine = Array.from({ length: 201 }, (_, n) => `pip-${n}`);
    const { calendar, reads } = engineOf({
      bots: { pip: mine },
      runs: { "pip-200": [run("pip-200", "a", FROM + HOUR)] },
    });
    const { runs, partial, ids } = await calendar("pip");
    expect([runs, partial, ids]).toEqual([[], true, mine.slice(0, 200)]);
    expect(reads.filter((each) => each.kind === "checkins.list")).toHaveLength(2);
  });

  it("#6385: a bot's list that can't be read fails the read, to be tried again", async () => {
    const { calendar } = engineOf({ fail: "checkins.list" });
    await expect(calendar("pip")).rejects.toThrow("The engine didn't answer in time.");
  });

  it("#7256: each page asks the engine for the runs due on those days alone", async () => {
    const { calendar, reads } = engineOf({
      kept: ["r1"],
      runs: { r1: Array.from({ length: 230 }, (_, n) => run("r1", `${n}`, TO + n * HOUR)) },
    });
    await calendar();
    const asked = reads.filter((each) => each.kind === "checkin.runs");
    expect(asked).toHaveLength(2);
    for (const { params } of asked) expect(params.due).toEqual({ from: FROM, to: TO });
  });
});
