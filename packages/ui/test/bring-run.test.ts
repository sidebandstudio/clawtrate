// The shell's hold on a bringing over (`useBringOver`), drawn by a small stand-in for React's
// hooks: state, refs, callbacks and effects, each kept by its place and re-run on each change, so
// the engine's answers can be held and let go in the order a busy computer gives them.

import type { ClawtrateBridge, EngineImport, ImportHome, ImportResult } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import {
  botStates,
  FAILED_READ_LIMIT,
  LOOK_WAIT_MS,
  noticeOf,
  RECHECK_LIMIT,
  RECHECK_MS,
  useBringOver,
  useFound,
  type BringRun,
} from "../src/import/run.ts";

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
    /** The shell goes: each effect's cleanup runs, and nothing is drawn again. */
    unmount() {
      for (const slot of slots) (slot as { cleanup?: () => void } | undefined)?.cleanup?.();
      draw = () => {};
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
    useEffect(effect: () => void | (() => void), list: unknown[]) {
      const slot = at++;
      if (same(slot, list)) return;
      const kept: { list: unknown[]; cleanup?: () => void } = { list };
      (slots[slot] as { cleanup?: () => void } | undefined)?.cleanup?.();
      slots[slot] = kept;
      harness.pending.push(() => {
        const cleanup = effect();
        if (typeof cleanup === "function") kept.cleanup = cleanup;
      });
    },
    pending: [] as Array<() => void>,
  };
});

vi.mock("react", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useState: (initial: unknown) => harness.useState(initial),
  useRef: (initial: unknown) => harness.useRef(initial),
  useCallback: (fn: unknown, list: unknown[]) => harness.useCallback(fn, list),
  useEffect: (effect: () => void | (() => void), list: unknown[]) =>
    harness.useEffect(effect, list),
}));

/** A bridge's state on engine `machine-<n>`, connected since `since`. */
const connectedTo = (n: number, since = 1) => ({
  connection: {
    engine: true,
    status: "connected",
    gatewayId: `machine-${n}`,
    target: n,
    connectedAt: since,
  },
});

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
      getState: () => connectedTo(1),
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

describe("two agents, the second import quick", () => {
  it.each([true, false])(
    "ends once the second import ends, whether or not the shell was drawn with it running (%s)",
    async (drawnRunning) => {
      vi.useFakeTimers();
      try {
        const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
        const scout = {
          ...BOT,
          name: "Scout",
          source: "openclaw:home:scout",
          agent: "codex" as const,
        };
        let running: EngineImport | undefined;
        let hold!: ReturnType<typeof useBringOver>;
        let secondDone = false;
        const calls: string[] = [];
        const bridge = {
          getState: () => connectedTo(1),
          invoke(command: { type: string; agent?: string; importId?: string }) {
            calls.push(`${command.type} ${command.agent ?? command.importId}`);
            if (command.type === "importStart")
              return Promise.resolve({
                importId: command.agent === "claude" ? "import-1" : "import-2",
              });
            if (command.type !== "importResult") return Promise.reject(new Error(command.type));
            if (command.importId === "import-1") return Promise.resolve(ended("done"));
            return Promise.resolve({
              id: "import-2",
              status: secondDone ? "done" : "running",
              bots: secondDone
                ? [{ source: scout.source, botId: "scout", came: {}, left: {}, paused: 0 }]
                : [],
            });
          },
        } as unknown as ClawtrateBridge;
        harness.run(() => {
          hold = useBringOver(bridge, running);
        });
        hold.start("home", "openclaw", [BOT, scout]);
        await tick();
        // The first agent's import is done, and the second's has begun and been read once.
        expect(hold.run?.current).toBe("import-2");
        expect(calls).toContain("importResult import-2");
        if (drawnRunning) {
          running = {
            id: "import-2",
            product: "openclaw",
            bots: { done: 0, total: 1 },
            chats: { done: 0, total: 1 },
            messages: { done: 0 },
          };
          harness.redraw();
        }
        // It ends; the engine's shell no longer shows an import running, if it ever did.
        secondDone = true;
        running = undefined;
        harness.redraw();
        await tick(RECHECK_MS);
        expect(hold.run?.current).toBeNull();
        expect(botStates(hold.run!, running)).toEqual(["here", "here"]);
        // Over, it reads nothing more.
        const reads = calls.length;
        await tick(10 * RECHECK_MS);
        expect(calls).toHaveLength(reads);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("reads a running import again only while the shell doesn't show it", async () => {
    vi.useFakeTimers();
    try {
      const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
      let reads = 0;
      const bridge = {
        getState: () => connectedTo(1),
        invoke(command: { type: string }) {
          if (command.type === "importStart") return Promise.resolve({ importId: "import-1" });
          if (command.type !== "importResult") return Promise.reject(new Error(command.type));
          reads += 1;
          return Promise.resolve(ended("running"));
        },
      } as unknown as ClawtrateBridge;
      // What the engine's shell shows running, as each draw reads it.
      const shell: { running?: EngineImport } = {};
      let hold!: ReturnType<typeof useBringOver>;
      harness.run(() => {
        hold = useBringOver(bridge, shell.running);
      });
      hold.start("home", "openclaw", [BOT]);
      await tick();
      const first = reads;
      await tick(RECHECK_MS);
      expect(reads).toBe(first + 1);
      // The shell shows it running: its end will come with a shell, and nothing is read till then.
      shell.running = {
        id: "import-1",
        product: "openclaw",
        bots: { done: 0, total: 1 },
        chats: { done: 0, total: 1 },
        messages: { done: 0 },
      };
      harness.redraw();
      await tick(RECHECK_MS);
      const shown = reads;
      await tick(10 * RECHECK_MS);
      expect(reads).toBe(shown);
      expect(hold.run?.current).toBe("import-1");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a bringing over bound to its engine and its run", () => {
  const SCOUT = { ...BOT, name: "Scout", source: "openclaw:home:scout", agent: "codex" as const };
  type Step = { type: string; agent?: string; importId?: string; stamp?: unknown };

  /**
   * Two agents' bringing over on engine `machine-<on.at>`: each start answered at once, each read
   * as `read` says. `calls` records which engine each command was sent to.
   */
  function twoAgents(read: (step: Step, on: number) => Promise<ImportResult>) {
    const on = { at: 1, since: 1 };
    const calls: string[] = [];
    const bridge = {
      getState: () => connectedTo(on.at, on.since),
      invoke(step: Step) {
        calls.push(`${on.at} ${step.type} ${step.agent ?? step.importId}`);
        if (step.type === "importStart")
          return Promise.resolve({ importId: step.agent === "claude" ? "import-1" : "import-2" });
        if (step.type === "importResult") return read(step, on.at);
        return Promise.resolve(undefined);
      },
    } as unknown as ClawtrateBridge;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, undefined);
    });
    return {
      on,
      calls,
      get hold() {
        return hold;
      },
    };
  }
  const result = (id: string, status: ImportResult["status"]): ImportResult => ({
    ...ended(status),
    id,
  });
  const starts = (calls: string[]) => calls.filter((call) => call.includes("importStart"));

  it("goes on after a read that failed once, while the shell never showed the import", async () => {
    vi.useFakeTimers();
    try {
      let finished = false;
      let failed = false;
      const run = twoAgents((step) => {
        if (!finished) return Promise.resolve(result(step.importId!, "running"));
        if (!failed) {
          failed = true;
          return Promise.reject(new Error("the socket was dropped"));
        }
        return Promise.resolve(result(step.importId!, "done"));
      });
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(0);
      expect(run.hold.run?.current).toBe("import-1");
      finished = true;
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.hold.run?.current).toBeNull();
      expect(run.hold.run?.results).toHaveLength(2);
      expect(starts(run.calls)).toEqual(["1 importStart claude", "1 importStart codex"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["while a read again waits", false],
    ["while a read is out", true],
  ])("does nothing on another machine the app moved to %s", async (_, inflight) => {
    vi.useFakeTimers();
    try {
      let release: (() => void) | undefined;
      let finished = false;
      const run = twoAgents((step) => {
        if (!finished && inflight)
          return new Promise((answer) => (release = () => answer(result(step.importId!, "done"))));
        return Promise.resolve(result(step.importId!, finished ? "done" : "running"));
      });
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(0);
      expect(run.hold.run?.current).toBe("import-1");
      const before = run.calls.length;
      run.on.at = 2;
      harness.redraw();
      finished = true;
      release?.();
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      // Nothing reaches machine 2: no read, and above all no start of the second agent's run.
      expect(run.calls.slice(before)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["while a read again waits", false],
    ["while a read is out", true],
  ])("does nothing once the shell is gone, %s", async (_, inflight) => {
    vi.useFakeTimers();
    try {
      let release: (() => void) | undefined;
      let finished = false;
      const run = twoAgents((step) => {
        if (!finished && inflight)
          return new Promise((answer) => (release = () => answer(result(step.importId!, "done"))));
        return Promise.resolve(result(step.importId!, finished ? "done" : "running"));
      });
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(0);
      const before = run.calls.length;
      harness.unmount();
      finished = true;
      release?.();
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.calls.slice(before)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["ends with both bots here", "reply"],
    ["sends nothing more once cleared", "clear"],
  ])("%s, as before", async (_, scenario) => {
    vi.useFakeTimers();
    try {
      let finished = false;
      const run = twoAgents((step) =>
        Promise.resolve(result(step.importId!, finished ? "done" : "running")),
      );
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(0);
      const before = run.calls.length;
      if (scenario === "clear") run.hold.clear();
      finished = true;
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      if (scenario === "clear") expect(run.calls.slice(before)).toEqual([]);
      else {
        expect(run.hold.run?.results).toHaveLength(2);
        expect(starts(run.calls)).toHaveLength(2);
      }
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a Stop made while a run was starting: that run is stopped once, and nothing after it starts", async () => {
    let started: ((answer: { importId: string }) => void) | undefined;
    const calls: Step[] = [];
    const bridge = {
      getState: () => connectedTo(1),
      invoke(step: Step) {
        calls.push(step);
        if (step.type === "importStart") return new Promise((answer) => (started = answer));
        if (step.type === "importResult") return Promise.resolve(result(step.importId!, "running"));
        return Promise.resolve(undefined);
      },
    } as unknown as ClawtrateBridge;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, undefined);
    });
    hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    hold.stop();
    started!({ importId: "import-1" });
    await settle();
    expect(hold.run).toMatchObject({ stopped: true, queue: [], current: "import-1" });
    expect(calls.filter((step) => step.type === "importStop")).toEqual([
      {
        type: "importStop",
        importId: "import-1",
        stamp: { gatewayId: "machine-1", target: 1, connectedAt: 1 },
      },
    ]);
    expect(calls.filter((step) => step.type === "importStart")).toHaveLength(1);
  });

  it("ends partway, offering Try again, when reads keep failing, and never starts a run again", async () => {
    vi.useFakeTimers();
    try {
      const run = twoAgents(() => Promise.reject(new Error("no answer")));
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.hold.run).toMatchObject({ current: null, queue: [] });
      expect(noticeOf(run.hold.run)?.partway).toBe(true);
      expect(run.calls.filter((call) => call.includes("importResult"))).toHaveLength(
        FAILED_READ_LIMIT,
      );
      expect(starts(run.calls)).toEqual(["1 importStart claude"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads again when connected again to the same engine", async () => {
    vi.useFakeTimers();
    try {
      let reachable = true;
      let finished = false;
      const run = twoAgents((step) => {
        if (!reachable) return Promise.reject(new Error("disconnected"));
        return Promise.resolve(result(step.importId!, finished ? "done" : "running"));
      });
      run.hold.start("home", "openclaw", [BOT]);
      await vi.advanceTimersByTimeAsync(0);
      // Its reads fail while the connection is down, short of giving up.
      reachable = false;
      await vi.advanceTimersByTimeAsync((FAILED_READ_LIMIT - 2) * RECHECK_MS);
      expect(run.hold.run?.current).toBe("import-1");
      // Back on the same engine, with a new connection: its end is read.
      reachable = true;
      finished = true;
      run.on.since = 2;
      harness.redraw();
      await vi.advanceTimersByTimeAsync(0);
      expect(run.hold.run?.current).toBeNull();
      expect(run.hold.run?.results.map((each) => each.status)).toEqual(["done"]);
      expect(starts(run.calls)).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a run the shell doesn't show again only so many times", async () => {
    vi.useFakeTimers();
    try {
      const run = twoAgents((step) => Promise.resolve(result(step.importId!, "running")));
      run.hold.start("home", "openclaw", [BOT]);
      await vi.advanceTimersByTimeAsync(0);
      const reads = () => run.calls.filter((call) => call.includes("importResult")).length;
      const first = reads();
      await vi.advanceTimersByTimeAsync((RECHECK_LIMIT + 10) * RECHECK_MS);
      expect(reads() - first).toBe(RECHECK_LIMIT);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends each start and undo with the connection it was asked on", async () => {
    const steps: Step[] = [];
    const bridge = {
      getState: () => connectedTo(3, 7),
      invoke(step: Step) {
        steps.push(step);
        if (step.type === "importStart") return Promise.resolve({ importId: "import-1" });
        if (step.type === "importResult") return Promise.resolve(result("import-1", "done"));
        return Promise.resolve(undefined);
      },
    } as unknown as ClawtrateBridge;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, undefined);
    });
    hold.start("home", "openclaw", [BOT]);
    await settle();
    await hold.undo();
    const stamp = { gatewayId: "machine-3", target: 3, connectedAt: 7 };
    expect(steps.find((step) => step.type === "importStart")?.stamp).toEqual(stamp);
    expect(steps.find((step) => step.type === "importUndo")?.stamp).toEqual(stamp);
  });
});
