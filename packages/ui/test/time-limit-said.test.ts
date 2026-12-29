// The running line in the last minutes before the engine's time limit stops the run (#7312): when it
// comes, never while it isn't sure to, and the time the run waited for the person left out, as the
// engine leaves it out.

import {
  emptyActivity,
  newRun,
  type Bot,
  type ClosedCard,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusLine } from "../src/StatusLine.tsx";
import { statusLineFor, timeLimitWords } from "../src/live.ts";

const START = Date.UTC(2026, 11, 28, 9, 0);
const MINUTE = 60_000;
const BOT = { id: "otto", name: "Otto", emoji: null, avatarUrl: null } as Bot;

const run = (change: Partial<Run> = {}): Run => ({
  ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, START),
  reportedStartAt: START,
  ...change,
});
const transcript = (of: Run): Transcript =>
  ({
    ...{ ...emptyActivity, linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: "t1" },
    ...{ status: "ready", items: [], error: null, hasMore: false, live: null, loadedAt: START },
    runs: [of],
  }) as unknown as Transcript;
const live = { connected: true, interactive: true, turnLimitMinutes: 50 };
const view = (of: Run, options: Partial<Parameters<typeof statusLineFor>[2]> = {}) =>
  statusLineFor(of, transcript(of), { ...live, ...options });
/** The line `minutes` after the run's start, and its name. */
function line(minutes: number, of: Run = run(), options = {}) {
  vi.setSystemTime(START + minutes * MINUTE);
  const drawn = createElement(StatusLine, { bot: BOT, view: view(of, options), onShow: null });
  const html = renderToStaticMarkup(drawn);
  return {
    said: /data-testid="status-limit">([^<]*)</.exec(html)?.[1] ?? null,
    name: /aria-label="([^"]*)"/.exec(html)![1],
    html,
  };
}
const card = (since: number, answeredAt?: number): ClosedCard => ({
  ...{ id: `q${since}`, kind: "question", since: START + since * MINUTE, reason: "answered" },
  ...(answeredAt !== undefined && { answeredAt: START + answeredAt * MINUTE }),
});

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe("#7312: the running line before the time limit", () => {
  it("#7312: says it in the last five minutes, in whole minutes, and not before", () => {
    expect(line(44.9).said).toBeNull();
    expect(line(45).said).toBe("· time limit in 5 min");
    expect(line(46.5).said).toBe("· time limit in 4 min");
    expect(line(49.5)).toMatchObject({
      said: "· time limit in 1 min",
      name: "Otto, thinking: Thinking · time limit in 1 min.",
    });
    // Past it, nothing is said: the engine stops the run when it looks next.
    expect(line(50).said).toBeNull();
    expect(timeLimitWords(3)).toBe("time limit in 3 min");
  });

  it("#7312: goes by the limit as it is now, and says nothing where none is known", () => {
    expect(line(46, run(), { turnLimitMinutes: 120 }).said).toBeNull();
    expect(line(117, run(), { turnLimitMinutes: 120 }).said).toBe("· time limit in 3 min");
    expect(line(46, run(), { turnLimitMinutes: undefined }).said).toBeNull();
    expect(line(46, run({ reportedStartAt: null })).said).toBeNull();
  });

  it("#7312: leaves out the time it waited for the person, each minute once", () => {
    // Ten minutes for one question, and two cards at once for four.
    const waited = run({ closedCards: [card(5, 15), card(20, 23), card(21, 24)] });
    expect(line(50, waited).said).toBeNull();
    expect(line(60, waited).said).toBe("· time limit in 4 min");
    // One that closed with no time said: how long it waited isn't known.
    expect(line(46, run({ closedCards: [card(5)] })).said).toBeNull();
  });

  it("#7312: says nothing while it waits for the person, stops, or isn't seen live", () => {
    const waiting = run({ pendingCards: [{ id: "q1", kind: "question", since: START }] });
    expect(line(46, waiting).said).toBeNull();
    expect(line(46, run({ state: "stopping", stopRequestedAt: START })).said).toBeNull();
    expect(line(46, run(), { connected: false }).said).toBeNull();
    expect(line(46, run(), { current: false }).said).toBeNull();
  });

  it("#7312: stands in place of how long nothing came, which matters less now", () => {
    expect(line(44, run(), { nothingNewFor: 12 }).html).toContain("nothing new for 12 min");
    const { html, said } = line(46, run(), { nothingNewFor: 14 });
    expect(said).toBe("· time limit in 4 min");
    expect(html).not.toContain("nothing new");
  });
});
