// A run that has sent nothing for two minutes says how long it has been quiet (#1672). The
// engine is driven by the frames OpenClaw sends while a run is open; the count is read as the
// conversation reads it, with a fake clock.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTHING_NEW_AFTER_MS,
  NothingNewWatch,
  canGoQuiet,
  type NothingNewMark,
  newestHistoryTime,
  nothingNewWords,
} from "../src/nothing-new.ts";
import {
  applyAgentEvent,
  applyChatEvent,
  emptyActivity,
  newRun,
  RawTable,
  runsFromHistory,
  type EngineContext,
  type Run,
  type Step,
  type TaskActivity,
} from "../src/runs.ts";
import type { TranscriptItem } from "../src/types.ts";

const KEY = "agent:otto:disk-space";
const START = Date.UTC(2026, 11, 2, 9, 0);
const MINUTE = 60_000;
const SCOPE = JSON.stringify(["gw-1", "ws://gateway", KEY]);

let raw: RawTable;
let seq = 0;
const ctx = (): EngineContext => ({ sessionKey: KEY, now: Date.now(), raw });
const agent = (stream: string, data: Record<string, unknown>, runId = "run-1") => ({
  runId,
  seq: ++seq,
  stream,
  ts: Date.now(),
  sessionKey: KEY,
  data,
});

/** The task as the conversation holds it: the engine's activity and the history rows. */
type View = TaskActivity & { items: TranscriptItem[] };
const send = (view: View, stream: string, data: Record<string, unknown>): View => ({
  ...view,
  ...applyAgentEvent(view, agent(stream, data), ctx()).activity,
});
const row = (id: string, role: TranscriptItem["role"] = "assistant"): TranscriptItem => ({
  id,
  role,
  timestamp: Date.now(),
  blocks: [{ kind: "text", text: "A row." }],
  model: null,
});
const runOf = (view: View): Run | undefined =>
  view.runs.find((run) => run.state === "running" || run.state === "waiting");

/** A run that has started and said one word. */
function started(): View {
  let view: View = { ...emptyActivity, items: [] };
  view = send(view, "lifecycle", { phase: "start", startedAt: Date.now() });
  return send(view, "assistant", { text: "Looking", delta: "Looking", itemId: "run-1:1" });
}

/** One watch, its mark read as each drawing of the conversation does and kept after it. */
function watching() {
  let shown: { mark: NothingNewMark | null; minutes: number | null } = {
    mark: null,
    minutes: null,
  };
  const changed = vi.fn((mark: NothingNewMark | null, minutes: number | null) => {
    shown = { mark, minutes };
  });
  const watch = new NothingNewWatch(changed);
  const draw = (view: View | null, scope = SCOPE) => {
    const mark = watch.mark(scope, view ? runOf(view) : undefined, view ?? undefined);
    watch.keep(mark);
    return shown.mark === mark ? shown.minutes : null;
  };
  return { watch, draw, changed };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  raw = new RawTable();
  seq = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("F-642: a run that has sent nothing for two minutes says how long it has been quiet", () => {
  it("F-642: the line shows after two minutes and not before", () => {
    const { draw, changed } = watching();
    const view = started();
    expect(draw(view)).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS - 1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(draw(view)).toBeNull();
    vi.advanceTimersByTime(1);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(draw(view)).toBe(2);
    expect(nothingNewWords(2)).toBe("nothing new for 2 min");
  });

  it("F-642: it counts up each minute, in whole minutes, with one timer", () => {
    const { draw, changed } = watching();
    const view = started();
    draw(view);
    vi.advanceTimersByTime(3 * MINUTE + 59_000);
    expect(draw(view)).toBe(3);
    expect(changed).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(changed).toHaveBeenCalledTimes(4);
    expect(draw(view)).toBe(4);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("F-642: a reply word, thinking, a step's start, a step's end and a new row each clear it at once", () => {
    const { draw } = watching();
    let view = started();
    draw(view);
    const quiet = () => {
      vi.advanceTimersByTime(3 * MINUTE);
      expect(draw(view)).toBe(3);
    };
    const news: [string, (view: View) => View][] = [
      ["a reply word", (v) => send(v, "assistant", { text: "Looking at", delta: " at" })],
      ["thinking", (v) => send(v, "thinking", { text: "The cache.", delta: "The cache." })],
      [
        "a step's start",
        (v) =>
          send(v, "tool", {
            phase: "start",
            name: "ls",
            toolCallId: "call_1",
            args: { path: "." },
          }),
      ],
      [
        "a step's end",
        (v) =>
          send(v, "tool", { phase: "result", name: "ls", toolCallId: "call_1", isError: false }),
      ],
      ["a new row", (v) => ({ ...v, items: [...v.items, row(`a${v.items.length}:1`)] })],
    ];
    for (const [what, next] of news) {
      quiet();
      view = next(view);
      expect(draw(view), what).toBeNull();
    }
    // The person's own row is not something new from the run.
    quiet();
    view = { ...view, items: [...view.items, row("u9:9", "user")] };
    expect(draw(view)).toBe(3);
  });

  it("F-642: a second thinking frame on the same step clears it and counts two minutes again", () => {
    const { draw } = watching();
    // The first frame adds a reasoning step, then the run thinks on with nothing sent.
    let view = send(started(), "thinking", { text: "The cache.", delta: "The cache." });
    draw(view);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(draw(view)).toBe(3);
    const was = view;
    const before = runOf(was)!;
    view = send(view, "thinking", { text: "The cache. It is full.", delta: " It is full." });
    const after = runOf(view)!;
    // The frame adds to that step: the same steps, ids and states, only its text longer.
    expect(after.id).toBe(before.id);
    expect(after.steps.map((step) => `${step.id}:${step.status}`)).toEqual(
      before.steps.map((step) => `${step.id}:${step.status}`),
    );
    expect(after.steps.at(-1)!.output!.text).toBe("The cache. It is full.");
    // Nothing else of the run or the task moved but the run's event number.
    const rest = ({ lastSeq: _seq, steps, ...run }: Run) => ({
      ...run,
      steps: steps.map(({ output: _output, continuation: _continuation, ...step }) => step),
    });
    expect(rest(after)).toEqual(rest(before));
    expect({ ...view, runs: [] }).toEqual({ ...was, runs: [] });
    expect(after.lastSeq).toBeGreaterThan(before.lastSeq!);
    expect(draw(view)).toBeNull();
    // The two minutes count again from that frame.
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS - 1);
    expect(draw(view)).toBeNull();
    vi.advanceTimersByTime(1);
    expect(draw(view)).toBe(2);
  });

  it("F-642: a reply word that comes only as a `chat` delta clears it too", () => {
    const { draw } = watching();
    let view: View = { ...emptyActivity, items: [] };
    view = send(view, "lifecycle", { phase: "start", startedAt: Date.now() });
    const delta = (text: string) => {
      const payload = { runId: "run-1", sessionKey: KEY, seq: ++seq, state: "delta" };
      view = { ...view, ...applyChatEvent(view, payload, text, ctx()) };
    };
    delta("Looking");
    draw(view);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(draw(view)).toBe(3);
    delta("Looking at the cache");
    expect(runOf(view)!.text).toBe("Looking at the cache");
    expect(draw(view)).toBeNull();
  });

  it("F-642: a run waiting for the person, or for an answer, and a run stopping, are never quiet", () => {
    const { draw } = watching();
    let view = started();
    draw(view);
    // An approval card waits for the person ("Waiting for you").
    const waitingForYou = (v: View): View => ({
      ...v,
      runs: v.runs.map((run) => ({
        ...run,
        pendingCards: [{ id: "approval-1", kind: "approval" as const, since: Date.now() }],
      })),
    });
    view = waitingForYou(view);
    expect(canGoQuiet(runOf(view)!, view)).toBe(false);
    draw(view);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * MINUTE);
    expect(draw(view)).toBeNull();
    // The wait the gateway reports to a read-only connection ("Waiting for an answer").
    view = {
      ...view,
      runs: view.runs.map((run) => ({ ...run, state: "waiting", pendingCards: [] })),
    };
    expect(canGoQuiet(runOf(view)!, view)).toBe(false);
    vi.advanceTimersByTime(10 * MINUTE);
    expect(draw(view)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    // Answered: the run goes on, and counts from the answer, not from before the wait.
    view = { ...view, runs: view.runs.map((run) => ({ ...run, state: "running" })) };
    expect(draw(view)).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(draw(view)).toBe(2);
    // Stopping.
    const stopping = {
      ...view,
      runs: view.runs.map((run) => ({ ...run, state: "stopping" as const })),
    };
    expect(canGoQuiet(stopping.runs[0]!, stopping)).toBe(false);
  });

  it("F-642: a task opened while its run is going counts from the newest time the history read gives for it", () => {
    // The task's history as `chat.history` gives it, the run in flight: its last row and its
    // snapshot's tool step are the newest times.
    const rows = [
      {
        role: "user",
        content: "The disk is full.",
        timestamp: START - 9 * MINUTE,
        __openclaw: { id: "u1", seq: 1 },
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "call_1", name: "ls", arguments: { path: "." } }],
        timestamp: START - 8 * MINUTE,
        __openclaw: { id: "a1", seq: 2, runId: "run-1" },
      },
    ];
    const snapshot = {
      runId: "run-1",
      startedAt: START - 9 * MINUTE,
      events: [
        {
          stream: "tool",
          seq: 4,
          ts: START - 5 * MINUTE - 30_000,
          data: {
            phase: "start",
            name: "exec",
            toolCallId: "call_2",
            args: { command: "du -sh /srv" },
          },
        },
      ],
    };
    const [rebuilt] = runsFromHistory(rows, snapshot, ctx());
    expect(rebuilt!.state).toBe("running");
    expect(newestHistoryTime(rebuilt!)).toBe(START - 5 * MINUTE - 30_000);
    const view: View = { ...emptyActivity, runs: [rebuilt!], items: [] };
    const { draw } = watching();
    expect(draw(view)).toBe(5);
    // Then a word of the reply: counted from it, not from the history read any more.
    seq = 10;
    const replying = send(view, "assistant", { text: "The disk", delta: "The disk" });
    expect(draw(replying)).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(draw(replying)).toBe(2);
    // A gateway clock ahead of this one counts from now, never from the future.
    const ahead = {
      ...rebuilt!,
      steps: rebuilt!.steps.map((step) => ({ ...step, startedAt: START + 5 * MINUTE })),
    };
    const later = watching();
    expect(later.draw({ ...view, runs: [ahead] })).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(later.draw({ ...view, runs: [ahead] })).toBe(2);
  });

  it("F-642: a run the history read gives no time for, or one this device followed live, counts from when it began watching", () => {
    const [timeless] = runsFromHistory([], { runId: "run-1" }, ctx());
    expect(newestHistoryTime(timeless!)).toBeNull();
    const first = watching();
    expect(first.draw({ ...emptyActivity, runs: [timeless!], items: [] })).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(first.draw({ ...emptyActivity, runs: [timeless!], items: [] })).toBe(2);
    // Followed live: its step times are no history read.
    const live = started();
    const old = {
      ...live,
      runs: live.runs.map((run) => ({ ...run, reportedStartAt: START - 30 * MINUTE })),
    };
    expect(newestHistoryTime(old.runs[0]!)).toBeNull();
    expect(watching().draw(old)).toBeNull();
  });

  it("F-642: the timer is cleared when the task changes, when the gateway changes, when the run ends and when the view goes", () => {
    const { draw, watch } = watching();
    const view = started();
    draw(view);
    expect(vi.getTimerCount()).toBe(1);
    // Another task, with no run going: nothing is counted.
    expect(draw(null, JSON.stringify(["gw-1", "ws://gateway", "agent:otto:other"]))).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    // Back, then the gateway changes: its count starts again, with the one timer.
    draw(view);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(draw(view)).toBe(3);
    expect(draw(view, JSON.stringify(["gw-2", "ws://gateway", KEY]))).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    // The run ends.
    const ended = send(view, "lifecycle", {
      phase: "end",
      stopReason: "stop",
      endedAt: Date.now(),
    });
    expect(runOf(ended)).toBeUndefined();
    expect(draw(ended)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    // The view goes.
    draw(view);
    expect(vi.getTimerCount()).toBe(1);
    watch.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("F-642: the two minutes are one bound", () => {
    expect(NOTHING_NEW_AFTER_MS).toBe(120_000);
  });
});

describe("#7314: a run of the engine's, which numbers no events", () => {
  const step = (id: string, change: Partial<Step> = {}): Step =>
    ({
      ...{ id, kind: "tool", title: id, toolName: "exec", toolCallId: id, status: "done" },
      ...{ startedAt: null, endedAt: null, output: null, result: null },
      ...change,
    }) as Step;
  const thought = (text: string, change: Partial<Step> = {}) =>
    step("reasoning:1", {
      ...{ kind: "reasoning", status: "running", startedAt: START - 20 * MINUTE },
      output: { text, totalChars: text.length },
      ...change,
    });
  /** The chat as the engine's client gives it, its run begun 40 minutes ago. */
  const engine = (change: Partial<Run> = {}, items: TranscriptItem[] = []): View => ({
    ...emptyActivity,
    items,
    runs: [
      {
        ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, START),
        ...{ reportedStartAt: START - 40 * MINUTE, lastSeq: null },
        ...change,
      },
    ],
  });
  const reply = (id: string, minutesAgo: number, role: TranscriptItem["role"] = "assistant") => ({
    ...row(id, role),
    ...{ timestamp: START - minutesAgo * MINUTE, runId: "run-1" },
  });

  it("#7314: opened again, it counts from the last thing that came: its start, a step, an answer or a reply", () => {
    const steps = [step("a", { startedAt: START - 30 * MINUTE, endedAt: START - 12 * MINUTE })];
    expect(watching().draw(engine())).toBe(40);
    expect(watching().draw(engine({ steps }))).toBe(12);
    const answered = { id: "q1", kind: "question", since: START - 11 * MINUTE } as const;
    const closedCards = [
      { ...answered, reason: "answered" as const, answeredAt: START - 9 * MINUTE },
    ];
    expect(watching().draw(engine({ steps, closedCards }))).toBe(9);
    expect(watching().draw(engine({ steps }, [reply("a1:1", 7)]))).toBe(7);
    // What the person sent into it is nothing new from the run, nor is another run's reply.
    const others = [reply("u2:2", 3, "user"), { ...reply("a2:3", 3), runId: "run-2" }];
    expect(watching().draw(engine({ steps }, others))).toBe(12);
    // Something new after that counts from when it came here.
    const { draw } = watching();
    draw(engine({ steps }));
    const more = engine({ steps: [...steps, step("b", { status: "running", startedAt: START })] });
    expect(draw(more)).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(draw(more)).toBe(2);
  });

  it("#7314: opened again while a reply or a thought is being written, it counts from then: no time says when its last word came", () => {
    for (const view of [
      engine({ text: "The backup finished at", textComplete: false }),
      engine({ steps: [thought("The cache.")] }),
    ]) {
      const { draw } = watching();
      expect(draw(view)).toBeNull();
      vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
      expect(draw(view)).toBe(2);
    }
  });

  it("#7314: a thought that grows is something new, and one that stands still isn't", () => {
    const { draw } = watching();
    draw(engine({ steps: [thought("The cache.")] }));
    vi.advanceTimersByTime(3 * MINUTE);
    expect(draw(engine({ steps: [thought("The cache.")] }))).toBe(3);
    const grown = engine({ steps: [thought("The cache. It is full.")] });
    expect(draw(grown)).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(draw(grown)).toBe(2);
  });

  it("#7314: while what it asked another bot is under way, it is never quiet, and counts from when that is over", () => {
    const asked = (messaged: Partial<NonNullable<Step["messaged"]>>, change: Partial<Step> = {}) =>
      engine({
        steps: [
          step("ask", {
            ...{ status: "running", startedAt: START - 30 * MINUTE },
            messaged: { botId: "wren", taskId: "t9", outcome: "waiting", ...messaged },
            ...change,
          }),
        ],
      });
    const { draw } = watching();
    const works = asked({ going: true });
    expect(canGoQuiet(works.runs[0]!, works)).toBe(false);
    expect(draw(works)).toBeNull();
    vi.advanceTimersByTime(10 * MINUTE);
    expect(draw(works)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    // That one ended, and nothing of it came here.
    const over = asked({});
    expect(draw(over)).toBeNull();
    vi.advanceTimersByTime(NOTHING_NEW_AFTER_MS);
    expect(draw(over)).toBe(2);
    // While that is only queued the wait is said, and its start is something new.
    const queued = asked({ going: true, queued: true });
    expect(draw(queued)).toBeNull();
    vi.advanceTimersByTime(3 * MINUTE);
    expect(draw(queued)).toBe(3);
    expect(draw(works)).toBeNull();
    // A bot it asked and doesn't wait for says nothing of this run.
    const sent = asked({ going: true }, { status: "done", endedAt: START - 5 * MINUTE });
    expect(watching().draw(sent)).toBe(20);
  });

  it("#7314: time this device was asleep isn't counted", () => {
    const { draw } = watching();
    const view = engine({ steps: [step("a", { status: "running", startedAt: START })] });
    draw(view);
    vi.advanceTimersByTime(3 * MINUTE + 30_000);
    expect(draw(view)).toBe(3);
    // The clock goes on through the sleep, and the timer's wait doesn't.
    vi.setSystemTime(Date.now() + 480 * MINUTE);
    vi.advanceTimersByTime(30_000);
    expect(draw(view)).toBe(4);
    vi.advanceTimersByTime(MINUTE);
    expect(draw(view)).toBe(5);
  });
});
