// The shell's hold on a bringing over (`useBringOver`), drawn by a small stand-in for React's
// hooks: state, refs, callbacks and effects, each kept by its place and re-run on each change, so
// the engine's answers can be held and let go in the order a busy computer gives them.

import type { ClawtrateBridge, EngineImport, ImportHome, ImportResult } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { LOOK_WAIT_MS, useBringOver, useFound, type BringRun } from "../src/import/run.ts";

const harness = vi.hoisted(() => {
  const slots: unknown[] = [];
  let at = 0;
  let draw: () => void = () => {};
  /** Whether `list` is the same as the one kept at `slot`. */
  const same = (slot: number, list: unknown[]) => {
    const before = (slots[slot] as { list?: unknown[] } | undefined)?.list;
    return before !== undefined && before.every((value, index) => value === list[index]);
  };
  return {
    /** Draw `hook` from a fresh start, and again on every change of its state. */
    run(hook: () => void) {
      slots.length = 0;
      draw = () => {
        at = 0;
        const effects: Array<() => void> = [];
        harness.pending = effects;
        hook();
        for (const effect of effects) effect();
      };
      draw();
    },
    redraw: () => draw(),
    useState(initial: unknown) {
      const slot = at++;
      if (!(slot in slots)) slots[slot] = { value: initial };
      const kept = slots[slot] as { value: unknown };
      const set = (next: unknown) => {
        kept.value =
          typeof next === "function" ? (next as (was: unknown) => unknown)(kept.value) : next;
        draw();
      };
      return [kept.value, set];
    },
    useRef(initial: unknown) {
      const slot = at++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
    useCallback(fn: unknown, list: unknown[]) {
      const slot = at++;
      if (!same(slot, list)) slots[slot] = { fn, list };
      return (slots[slot] as { fn: unknown }).fn;
    },
    useEffect(effect: () => void, list: unknown[]) {
      const slot = at++;
      if (same(slot, list)) return;
      slots[slot] = { list };
      harness.pending.push(effect);
    },
    pending: [] as Array<() => void>,
  };
});

vi.mock("react", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useState: (initial: unknown) => harness.useState(initial),
  useRef: (initial: unknown) => harness.useRef(initial),
  useCallback: (fn: unknown, list: unknown[]) => harness.useCallback(fn, list),
  useEffect: (effect: () => void, list: unknown[]) => harness.useEffect(effect, list),
}));

/** Lets every answer already given be read. */
const settle = () => new Promise((done) => setTimeout(done, 0));

const BOT = {
  source: "openclaw:home:pebble",
  name: "Pebble",
  skills: 0,
  schedules: 0,
  chats: 1,
  left: {},
  before: false,
  agent: "claude",
} as unknown as BringRun["bots"][number];

const ended = (status: ImportResult["status"]): ImportResult => ({
  id: "import-1",
  status,
  bots: [{ source: BOT.source, botId: "pebble", came: {}, left: {}, paused: 0 }],
});

describe("choosing a folder", () => {
  it.each([
    { step: "the chosen home lookup", held: 1 },
    { step: "the chosen home preview", held: 2 },
    { step: "the default homes lookup", held: 3 },
    { step: "the chosen home lookup on refresh", held: 4 },
    { step: "the chosen home preview on refresh", held: 5 },
  ])("drops the choice if the app moves during $step, before a redraw", async ({ held }) => {
    const home: ImportHome = {
      id: "openclaw-test",
      product: "openclaw",
      name: ".openclaw",
      readable: true,
    };
    const connection = { engine: true, status: "connected", gatewayId: "this-mac", target: 1 };
    const commands: { type: string; path?: string }[] = [];
    const answers = [[home], { bots: [BOT] }, [], [home], { bots: [BOT] }];
    let answer!: () => void;
    const bridge = {
      getState: () => ({ connection }),
      invoke(command: (typeof commands)[number]) {
        const result = answers[commands.length];
        commands.push(command);
        if (commands.length === held)
          return new Promise((resolve) => {
            answer = () => resolve(result);
          });
        return Promise.resolve(result);
      },
    } as unknown as ClawtrateBridge;
    const on = `${connection.gatewayId}#${connection.target}`;
    let found!: ReturnType<typeof useFound>;
    harness.run(() => {
      found = useFound(bridge, false, on);
    });
    const choice = found.choose("/path/to/.openclaw");
    await settle();
    connection.gatewayId = "machine";
    connection.target += 1;
    answer();
    const result = await choice;
    expect(commands).toHaveLength(held);
    expect(result).toBeNull();
  });
});

describe("a look that gets no answer", () => {
  const home: ImportHome = {
    id: "openclaw-test",
    product: "openclaw",
    name: ".openclaw",
    readable: true,
  };
  const connection = { engine: true, status: "connected", gatewayId: "this-mac", target: 1 };
  /** Reads the homes, the engine answering each command as `answer` says or never. */
  async function look(answer: (type: string) => unknown) {
    vi.useFakeTimers();
    const bridge = {
      getState: () => ({ connection }),
      invoke: ({ type }: { type: string }) => {
        const answered = answer(type);
        return answered === undefined ? new Promise(() => {}) : Promise.resolve(answered);
      },
    } as unknown as ClawtrateBridge;
    let found!: ReturnType<typeof useFound>;
    harness.run(() => {
      found = useFound(bridge, true, "this-mac#1");
    });
    await vi.advanceTimersByTimeAsync(LOOK_WAIT_MS - 1);
    const before = found.found;
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    return { before, after: found.found };
  }

  it("ends in Couldn't check once the homes go unanswered for its time", async () => {
    const { before, after } = await look(() => undefined);
    expect(before).toEqual({ status: "looking", homes: [] });
    expect(after).toEqual({ status: "idle", homes: [], failed: true });
  });

  it("ends a home's row in Try again once its bots go unanswered for its time", async () => {
    const { before, after } = await look((type) => (type === "importHomes" ? [home] : undefined));
    expect(before.status).toBe("looking");
    expect(after).toEqual({
      status: "ready",
      homes: [{ id: home.id, product: "openclaw", name: ".openclaw", bots: null }],
    });
  });
});

describe("bringing bots over", () => {
  it("sees the run end when it ends while an earlier read of it is still being answered", async () => {
    // Each read of the run's result is answered only when the test says so.
    const reads: Array<(result: ImportResult) => void> = [];
    const bridge = {
      invoke: (command: { type: string }) => {
        if (command.type === "importStart") return Promise.resolve({ importId: "import-1" });
        if (command.type === "importResult")
          return new Promise<ImportResult>((answer) => reads.push(answer));
        return Promise.reject(new Error(command.type));
      },
    } as unknown as ClawtrateBridge;
    let running: EngineImport | undefined;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, running);
    });

    hold.start("home", "openclaw", [BOT]);
    await settle();
    // The run has begun, and the first read of it is out.
    expect(hold.run?.current).toBe("import-1");
    expect(reads).toHaveLength(1);
    running = {
      id: "import-1",
      product: "openclaw",
      bots: { done: 0, total: 1 },
      chats: { done: 0, total: 1 },
      messages: { done: 0 },
    };
    harness.redraw();
    // It ends, and the engine's shell says so, before that first read is answered.
    running = undefined;
    harness.redraw();
    reads[0]!(ended("running"));
    await settle();
    // The end is read once more, and the run is over.
    expect(reads.length).toBeGreaterThan(1);
    for (const answer of reads.slice(1)) answer(ended("done"));
    await settle();
    expect(hold.run?.current).toBeNull();
    expect(hold.run?.results.map((result) => result.status)).toEqual(["done"]);
  });
});
