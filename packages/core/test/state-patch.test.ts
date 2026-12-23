import { describe, expect, it, vi } from "vitest";
import {
  applyStatePatch,
  batchSnapshots,
  createStore,
  diffState,
  emptyActivity,
  initialState,
  newRun,
} from "../src/index.ts";
import type { ClawtrateState, Transcript } from "../src/types.ts";

function transcript(key: string, text: string): Transcript {
  const run0 = {
    ...newRun("r0", { state: "completed", origin: "local", bound: true }, 10),
    text: "done",
    textComplete: true,
    state: "completed" as const,
  };
  const run1 = {
    ...newRun("r1", { state: "running", origin: "local", bound: true }, 20),
    text,
    state: "running" as const,
  };
  return {
    ...emptyActivity,
    sessionKey: key,
    status: "ready",
    items: [
      {
        id: "m1",
        role: "user",
        timestamp: 1,
        blocks: [{ kind: "text", text: "hi" }],
        model: null,
      },
    ],
    runs: [run0, run1],
    error: null,
    hasMore: false,
    live: { runId: "r1", text },
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: 100,
  };
}

describe("incremental state patches", () => {
  it("#3461: the first ready chat replaces a waiting load, then streaming updates batch again", () => {
    vi.useFakeTimers();
    const store = createStore(initialState);
    const sent: ClawtrateState[] = [];
    const stop = batchSnapshots(
      store.subscribe,
      (state) => sent.push(state),
      16,
      (state) => state.transcripts.chat?.status === "ready" && !sent.length,
    );
    try {
      const chat = transcript("chat", "one");
      store.set({ ...initialState, transcripts: { chat: { ...chat, status: "loading" } } });
      vi.advanceTimersByTime(4);
      expect(sent).toHaveLength(0);
      store.set({ ...initialState, transcripts: { chat } });
      expect(sent.map((state) => state.transcripts.chat)).toEqual([chat]);
      store.set({ ...initialState, transcripts: { chat: transcript("chat", "two") } });
      const last = transcript("chat", "three");
      store.set({ ...initialState, transcripts: { chat: last } });
      vi.advanceTimersByTime(15);
      expect(sent).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(sent.map((state) => state.transcripts.chat)).toEqual([chat, last]);
      store.set(initialState);
      stop();
      vi.runAllTimers();
      expect(sent).toHaveLength(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("returns null when state references are identical", () => {
    expect(diffState(initialState, initialState)).toBeNull();
  });

  it("emits only the changed transcript run and preserves object identity of unchanged slices", () => {
    const tr0 = transcript("t0", "hello");
    const tr1 = transcript("t1", "other");
    const prev: ClawtrateState = {
      ...initialState,
      bots: [
        {
          id: "b1",
          name: "Ada",
          emoji: null,
          avatarUrl: null,
          theme: null,
          model: null,
          isDefault: true,
        },
      ],
      tasksByBot: {
        b1: [
          {
            key: "t0",
            botId: "b1",
            sessionId: "s0",
            title: "Task 0",
            preview: null,
            updatedAt: 1,
            status: "running",
            unread: false,
            isMain: true,
          },
        ],
      },
      transcripts: { t0: tr0, t1: tr1 },
    };
    const nextRun1 = { ...tr0.runs[1]!, text: "hello world" };
    const next: ClawtrateState = {
      ...prev,
      transcripts: {
        ...prev.transcripts,
        t0: {
          ...tr0,
          runs: [tr0.runs[0]!, nextRun1],
          live: { runId: "r1", text: "hello world" },
          loadedAt: 200,
        },
      },
    };

    const patch = diffState(prev, next);
    expect(patch).not.toBeNull();
    // Simulate JSON / structuredClone transport.
    const wire = JSON.parse(JSON.stringify(patch));
    const applied = applyStatePatch(prev, wire);

    expect(applied).toEqual(next);
    // Unchanged slices keep exact identity for React.memo / useMemo.
    expect(applied.bots).toBe(prev.bots);
    expect(applied.tasksByBot).toBe(prev.tasksByBot);
    expect(applied.connection).toBe(prev.connection);
    expect(applied.transcripts.t1).toBe(prev.transcripts.t1);
    expect(applied.transcripts.t0!.items).toBe(prev.transcripts.t0!.items);
    expect(applied.transcripts.t0!.runs[0]).toBe(prev.transcripts.t0!.runs[0]);
    expect(applied.transcripts.t0!.runs[1]).toEqual(nextRun1);
  });

  it("handles added, removed, and deleted optional fields and map entries", () => {
    const prev: ClawtrateState = {
      ...initialState,
      tasksByBot: { b1: [], b2: [] },
      transcripts: { t0: transcript("t0", "a"), t1: transcript("t1", "b") },
      showGatewayBot: true,
    };
    const next: ClawtrateState = {
      ...initialState,
      tasksByBot: { b1: prev.tasksByBot.b1!, b3: [] },
      transcripts: { t0: prev.transcripts.t0!, t2: transcript("t2", "c") },
    };

    const patch = diffState(prev, next)!;
    const applied = applyStatePatch(prev, JSON.parse(JSON.stringify(patch)));
    expect(applied).toEqual(next);
    expect(applied.tasksByBot.b1).toBe(prev.tasksByBot.b1);
    expect(applied.tasksByBot.b2).toBeUndefined();
    expect(applied.transcripts.t0).toBe(prev.transcripts.t0);
    expect(applied.transcripts.t1).toBeUndefined();
    expect(applied.showGatewayBot).toBeUndefined();
  });
});
