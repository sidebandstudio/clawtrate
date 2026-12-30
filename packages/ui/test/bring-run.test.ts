// The shell's hold on a bringing over (`useBringOver`), drawn by a small stand-in for React's
// hooks: state, refs, callbacks and effects, each kept by its place and re-run on each change, so
// the engine's answers can be held and let go in the order a busy computer gives them.

import {
  HostReplyLost,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineImport,
  type ImportHome,
  type ImportResult,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CHOSEN_LINK, CHOSEN_MISSING, CHOSEN_REFUSED } from "../../engine/src/import/record.ts";
import { isHeld, openedHere, type OpenChat } from "../src/gone-chat.ts";
import { BringNotice } from "../src/import/BringBotsOver.tsx";
import {
  addedChats,
  botStates,
  FAILED_READ_LIMIT,
  LOOK_WAIT_MS,
  noticeOf,
  RECHECK_LIMIT,
  RECHECK_MS,
  runEnded,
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
  bots: [],
  tasksByBot: {},
  connection: {
    engine: true,
    status: "connected",
    gatewayId: `machine-${n}`,
    target: n,
    connectedAt: since,
    hello: since,
    canManage: true,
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

const SCOUT = { ...BOT, name: "Scout", source: "openclaw:home:scout", agent: "codex" as const };
type Step = {
  type: string;
  bots?: string[];
  sources?: string[];
  importId?: string;
  stamp?: unknown;
  ref?: string;
};

const ended = (status: ImportResult["status"]): ImportResult => ({
  id: "import-1",
  status,
  bots: [{ source: BOT.source, botId: "pebble", came: {}, left: {}, paused: 0 }],
});

describe("choosing a folder", () => {
  it.each([
    { said: CHOSEN_LINK, note: "link" },
    { said: CHOSEN_MISSING, note: "missing" },
    // An older engine says only this, for every refusal.
    { said: CHOSEN_REFUSED, note: "refused" },
    { said: "socket hang up", note: "failed" },
  ])("names the engine's refusal by its sentence: $note", async ({ said, note }) => {
    const connection = { engine: true, status: "connected", gatewayId: "machine", target: 1 };
    const bridge = {
      getState: () => ({ connection }),
      invoke: () =>
        Promise.reject(
          new Error(`Error invoking remote method 'clawtrate:command': Error: ${said}`),
        ),
    } as unknown as ClawtrateBridge;
    let found!: ReturnType<typeof useFound>;
    harness.run(() => {
      found = useFound(bridge, false, "machine#1");
    });
    expect(await found.choose("/srv/linked/.openclaw")).toBe(note);
  });

  it("#2112: a folder on Windows, from a drive or a share, is answered without asking the engine", async () => {
    const connection = { engine: true, status: "connected", gatewayId: "this-mac", target: 1 };
    const invoke = vi.fn(() => Promise.reject(new Error("invalid folder")));
    const bridge = { getState: () => ({ connection }), invoke } as unknown as ClawtrateBridge;
    let found!: ReturnType<typeof useFound>;
    harness.run(() => {
      found = useFound(bridge, false, "this-mac#1");
    });
    for (const path of ["D:\\Bot Archive\\.openclaw", "d:\\", "\\\\server\\share\\.openclaw"])
      expect(await found.choose(path), path).toBe("windows");
    expect(invoke).not.toHaveBeenCalled();
    // A Mac's or a Linux computer's folder is asked about as before, whatever is in its name.
    for (const path of ["/", "/srv/D:\\old/.openclaw"])
      expect(await found.choose(path), path).toBe("failed");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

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
    expect(hold.run?.result?.status).toBe("done");
  });
});

describe("two agents in one run", () => {
  it.each([true, false])(
    "F-751: one press sends one start and ends with both bots, whether the shell shows progress or not (%s)",
    async (drawnRunning) => {
      vi.useFakeTimers();
      try {
        let running: EngineImport | undefined;
        let hold!: ReturnType<typeof useBringOver>;
        let done = false;
        const starts: unknown[] = [];
        let reads = 0;
        const bridge = {
          getState: () => connectedTo(1),
          invoke(command: { type: string; importId?: string }) {
            if (command.type === "importStart") {
              starts.push(command);
              return Promise.resolve({ importId: "import-1" });
            }
            if (command.type !== "importResult") return Promise.reject(new Error(command.type));
            reads += 1;
            return Promise.resolve({
              id: command.importId,
              status: done ? "done" : "running",
              bots: done
                ? [SCOUT, BOT].map(({ source, name }) => ({
                    source,
                    botId: name,
                    came: {},
                    left: {},
                    paused: 0,
                  }))
                : [],
            });
          },
        } as unknown as ClawtrateBridge;
        harness.run(() => {
          hold = useBringOver(bridge, running);
        });
        hold.start("home", "openclaw", [SCOUT, BOT]);
        await vi.advanceTimersByTimeAsync(0);
        expect(starts).toMatchObject([
          {
            bots: [SCOUT.source, BOT.source],
            agent: { [SCOUT.source]: "codex", [BOT.source]: "claude" },
          },
        ]);
        if (drawnRunning) {
          running = {
            id: "import-1",
            product: "openclaw",
            bots: { done: 1, total: 2 },
            chats: { done: 1, total: 2 },
            messages: { done: 0 },
          };
          harness.redraw();
          expect(botStates(hold.run!, running)).toEqual(["here", { done: 0, total: 1 }]);
        }
        done = true;
        running = undefined;
        harness.redraw();
        await vi.advanceTimersByTimeAsync(RECHECK_MS);
        expect(hold.run?.current).toBeNull();
        expect(hold.run?.result?.bots).toHaveLength(2);
        expect(noticeOf(hold.run)).toEqual({
          text: "2 bots are here from OpenClaw.",
          partway: false,
        });
        const last = reads;
        await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
        expect(reads).toBe(last);
        expect(starts).toHaveLength(1);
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
  /**
   * Two agents' bringing over on engine `machine-<on.at>`: the start answered at once, each read
   * as `read` says. `calls` records which engine each command was sent to.
   */
  function twoAgents(read: (step: Step, on: number) => Promise<ImportResult>) {
    const on = { at: 1, since: 1 };
    const calls: string[] = [];
    const bridge = {
      getState: () => connectedTo(on.at, on.since),
      invoke(step: Step) {
        calls.push(`${on.at} ${step.type}${step.importId ? " " + step.importId : ""}`);
        if (step.type === "importStart") return Promise.resolve({ importId: "import-1" });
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
      expect(run.hold.run?.result?.id).toBe("import-1");
      expect(starts(run.calls)).toEqual(["1 importStart"]);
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
      // Nothing reaches machine 2.
      expect(run.calls.slice(before)).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      // An answer that came while the app was there was not taken: back on machine 1, the run
      // is read again there, and goes on to both bots.
      run.on.at = 1;
      harness.redraw();
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.hold.run?.result?.id).toBe("import-1");
      expect(starts(run.calls)).toEqual(["1 importStart"]);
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
        expect(run.hold.run?.result?.id).toBe("import-1");
        expect(starts(run.calls)).toHaveLength(1);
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
    expect(hold.run).toMatchObject({ stopped: true, current: "import-1" });
    expect(calls.filter((step) => step.type === "importStop")).toEqual([
      {
        type: "importStop",
        importId: "import-1",
        stamp: { gatewayId: "machine-1", target: 1, connectedAt: 1 },
      },
    ]);
    expect(calls.filter((step) => step.type === "importStart")).toHaveLength(1);
  });

  it("leaves a run whose reads keep failing unsettled, with no Try again, and never starts a run after it", async () => {
    vi.useFakeTimers();
    try {
      const run = twoAgents(() => Promise.reject(new Error("no answer")));
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.hold.run).toMatchObject({ current: null, unsettled: "import-1" });
      expect(runEnded(run.hold.run!)).toBe(false);
      expect(noticeOf(run.hold.run)).toBeNull();
      expect(run.calls.filter((call) => call.includes("importResult"))).toHaveLength(
        FAILED_READ_LIMIT,
      );
      expect(starts(run.calls)).toEqual(["1 importStart"]);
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
      expect(run.hold.run?.result?.status).toBe("done");
      expect(starts(run.calls)).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#2594: after progress never arrived, the matching end wakes one exact read even after retries ran out", async () => {
    vi.useFakeTimers();
    try {
      let lastEndedImportId: string | undefined;
      const reads: string[] = [];
      const bridge = {
        getState: () => ({ ...connectedTo(1), lastEndedImportId }),
        invoke(step: Step) {
          if (step.type === "importStart") return Promise.resolve({ importId: "import-1" });
          if (step.type !== "importResult") throw new Error(step.type);
          reads.push(step.importId!);
          return Promise.resolve(result(step.importId!, lastEndedImportId ? "stopped" : "running"));
        },
      } as unknown as ClawtrateBridge;
      let hold!: ReturnType<typeof useBringOver>;
      harness.run(() => {
        hold = useBringOver(bridge, undefined);
      });
      hold.start("home", "openclaw", [BOT]);
      await vi.advanceTimersByTimeAsync((RECHECK_LIMIT + 1) * RECHECK_MS);
      const before = reads.length;
      lastEndedImportId = "another-import";
      harness.redraw();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toHaveLength(before);
      lastEndedImportId = "import-1";
      harness.redraw();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.slice(before)).toEqual(["import-1"]);
      expect(hold.run?.result).toMatchObject({ id: "import-1", status: "stopped" });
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

  it("#7363: sends the bots seen here and offers Undo for a bot an older engine made anyway", async () => {
    const steps: Step[] = [];
    const bridge = {
      getState: () => connectedTo(3, 7),
      invoke(step: Step) {
        steps.push(step);
        if (step.type === "importStart") return Promise.resolve({ importId: "import-1" });
        if (step.type === "importResult") {
          const outcome = ended("done");
          outcome.bots[0]!.made = true;
          return Promise.resolve(outcome);
        }
        return Promise.resolve({ removed: 1, notRemoved: 0, unsure: 0 });
      },
    } as unknown as ClawtrateBridge;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, undefined);
    });
    hold.start("home", "openclaw", [{ ...BOT, before: true }]);
    await settle();
    expect(steps.find((step) => step.type === "importStart")).toMatchObject({
      existing: [BOT.source],
    });
    await hold.undo();
    expect(steps.find((step) => step.type === "importUndo")?.sources).toEqual([BOT.source]);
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
    expect(steps.find((step) => step.type === "importStart")).toMatchObject({
      agent: "claude",
      stamp,
    });
    expect(steps.find((step) => step.type === "importUndo")?.stamp).toEqual(stamp);
  });
});

describe("where a bringing over is shown, and what it says it did", () => {
  type Answer = (step: Step) => Promise<unknown> | undefined;

  /**
   * A bridge on engine `machine-<on.at>` (none while `on.at` is 0), connected since `on.since`.
   * Each command is answered by `answer` when it gives an answer, else at once: a start with its
   * import id, a read as done, a stop or undo as all went. `calls` says where each went.
   */
  function bridged(answer: Answer = () => undefined) {
    /**
     * The machine (0: none connected), since when, the connection's target when not the machine's
     * own number, and the bots its list holds, read on this connection, when it was read.
     */
    const on = {
      at: 1,
      since: 1,
      clientId: "first",
      target: undefined as number | undefined,
      listed: null as string[] | null,
      /** The connection the bot list was read on, when not the one live now. */
      listedAt: undefined as number | undefined,
      /** The chats its list holds, by bot. */
      chats: {} as Record<string, string[]>,
      /** Whether this connection may manage the engine. */
      canManage: true,
    };
    const calls: string[] = [];
    const state = () => {
      const { connection } = connectedTo(on.at === 0 ? 1 : on.at, on.since);
      const now = {
        ...connection,
        ...(on.at === 0 ? { status: "reconnecting" } : {}),
        ...(on.target === undefined ? {} : { target: on.target }),
        canManage: on.canManage,
        clientId: on.clientId,
      };
      return {
        connection: now,
        tasksByBot: Object.fromEntries(
          Object.entries(on.chats).map(([bot, keys]) => [bot, keys.map((key) => ({ key }))]),
        ),
        bots: (on.listed ?? []).map((id) => ({ id })),
        discovery: {
          botsRead:
            on.listed === null
              ? null
              : {
                  gatewayId: now.gatewayId,
                  target: now.target,
                  connectedAt: on.listedAt ?? now.connectedAt,
                },
        },
      };
    };
    let sources: string[] = [];
    let starts = 0;
    const bridge = {
      getState: state,
      invoke(step: Step) {
        if (step.type === "importStart") {
          sources = step.bots!;
          starts++;
        }
        calls.push(`${on.at} ${step.type}${step.importId ? " " + step.importId : ""}`);
        const given = answer(step);
        if (given !== undefined) return given;
        if (step.type === "importStart") return Promise.resolve({ importId: `import-${starts}` });
        if (step.type === "importResult") return Promise.resolve(doneAs(step.importId!, sources));
        if (step.type === "importUndo") return Promise.resolve({ removed: 1, notRemoved: 0 });
        return Promise.resolve(undefined);
      },
    } as unknown as ClawtrateBridge;
    let hold!: ReturnType<typeof useBringOver>;
    harness.run(() => {
      hold = useBringOver(bridge, undefined);
    });
    const move = (to: number, since = on.since) => {
      on.at = to;
      on.since = since;
      harness.redraw();
    };
    return {
      on,
      calls,
      state,
      move,
      get hold() {
        return hold;
      },
    };
  }
  const of = (calls: string[], type: string) => calls.filter((call) => call.includes(type));
  const doneAs = (id: string, sources = [BOT.source, SCOUT.source]): ImportResult => ({
    id,
    status: "done",
    bots: sources.map((source) => ({
      source,
      botId: source === BOT.source ? "pebble" : "scout",
      came: {},
      left: {},
      paused: 0,
    })),
  });
  /** An answer the test gives when it chooses. */
  const held = <T>() => {
    let give!: (value: T) => void;
    let refuse!: (error: Error) => void;
    const promise = new Promise<T>((resolve, reject) => {
      give = resolve;
      refuse = reject;
    });
    return { promise, give, refuse };
  };

  it("is shown, and tried again, only on the engine it ran on", async () => {
    vi.useFakeTimers();
    try {
      let reachable = false;
      const run = bridged((step) =>
        step.type === "importStart" && !reachable
          ? Promise.reject(new Error("refused"))
          : undefined,
      );
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(noticeOf(run.hold.run)?.partway).toBe(true);
      reachable = true;
      // On machine 2, its bots aren't shown, and Try again sends machine 1's choices nowhere.
      run.move(2);
      expect(run.hold.run).toBeNull();
      run.hold.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(run.calls.filter((call) => call.startsWith("2 "))).toEqual([]);
      // Back on machine 1 it is there again, and Try again runs there.
      run.move(1);
      expect(noticeOf(run.hold.run)?.partway).toBe(true);
      run.hold.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(of(run.calls, "importStart")).toEqual(["1 importStart", "1 importStart"]);
      expect(run.hold.run?.result?.id).toBe("import-2");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      harness.unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    ["while the app isn't connected", 0],
    ["while the app is on another machine", 2],
  ])("keeps a start answered %s, and reads it once back", async (_, away) => {
    vi.useFakeTimers();
    try {
      const start = held<{ importId: string }>();
      const run = bridged((step) => (step.type === "importStart" ? start.promise : undefined));
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      run.move(away);
      start.give({ importId: "import-1" });
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      // Nothing was asked of the other machine, and the run waits with its import kept.
      expect(run.calls.filter((call) => !call.startsWith("1 "))).toEqual([]);
      run.move(1, 2);
      await vi.advanceTimersByTimeAsync(0);
      expect(run.hold.run).toMatchObject({ current: null });
      expect(run.hold.run?.result?.id).toBe("import-1");
      expect(of(run.calls, "importStart")).toEqual(["1 importStart"]);
      expect(noticeOf(run.hold.run)?.partway).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      harness.unmount();
      vi.useRealTimers();
    }
  });

  it("ends partway when a start fails while the app isn't connected, and never sends it again", async () => {
    vi.useFakeTimers();
    try {
      const start = held<{ importId: string }>();
      const run = bridged((step) => (step.type === "importStart" ? start.promise : undefined));
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      run.move(0);
      start.refuse(new Error("the connection closed"));
      await vi.advanceTimersByTimeAsync(0);
      run.move(1, 2);
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      expect(run.hold.run).toMatchObject({ current: null });
      expect(noticeOf(run.hold.run)).toEqual({
        text: "Bringing bots over stopped partway. 0 of 2 are here.",
        partway: true,
      });
      expect(of(run.calls, "importStart")).toEqual(["1 importStart"]);
    } finally {
      harness.unmount();
      vi.useRealTimers();
    }
  });

  it.each(["answered", "refused"])(
    "reads the next run while a read left from a cleared run is still out, then %s",
    async (how) => {
      vi.useFakeTimers();
      try {
        const left = held<ImportResult>();
        const run = bridged((step) =>
          step.type === "importResult" && step.importId === "import-1" ? left.promise : undefined,
        );
        run.hold.start("home", "openclaw", [BOT]);
        await vi.advanceTimersByTimeAsync(0);
        expect(of(run.calls, "importResult")).toEqual(["1 importResult import-1"]);
        run.hold.clear();
        run.hold.start("home", "openclaw", [SCOUT]);
        await vi.advanceTimersByTimeAsync(0);
        if (how === "answered") left.give({ ...ended("done"), id: "import-1" });
        else left.refuse(new Error("no answer"));
        await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
        expect(run.hold.run?.result?.id).toBe("import-2");
        expect(run.hold.run?.current).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        harness.unmount();
        vi.useRealTimers();
      }
    },
  );

  it.each(["cleared", "gone with the shell"])(
    "sends no more of an Undo once it is %s, and says nothing went",
    async (how) => {
      const removing = held<{ removed: number; notRemoved: number }>();
      const run = bridged((step) =>
        step.type === "importUndo" && step.sources?.[0] === BOT.source
          ? removing.promise
          : undefined,
      );
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      const undone = run.hold.undo();
      if (how === "cleared") run.hold.clear();
      else harness.unmount();
      removing.give({ removed: 1, notRemoved: 0 });
      expect(await undone).toBe(false);
      await settle();
      expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1"]);
    },
  );

  it.each([
    ["is refused", () => Promise.reject(new Error("That was asked on another connection."))],
    ["stops partway", () => Promise.resolve({ removed: 0, notRemoved: 1 })],
  ])(
    "says how many bots went when the second bot's removal %s, and never that all did",
    async (_, second) => {
      const run = bridged((step) =>
        step.type === "importUndo" && step.sources?.[0] === SCOUT.source ? second() : undefined,
      );
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      expect(await run.hold.undo()).toBe(false);
      expect(run.hold.run).toMatchObject({ undoing: false, undone: { removed: 1, total: 2 } });
      // Undo can be pressed again for the rest, and once all went it says so.
      expect(await run.hold.undo()).toBe(false);
      const whole = bridged();
      whole.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      expect(await whole.hold.undo()).toEqual({ kept: 0, changed: 0 });
      expect(of(whole.calls, "importUndo")).toEqual([
        "1 importUndo import-1",
        "1 importUndo import-1",
      ]);
    },
  );

  it.each([
    ["stopped partway", "partial"],
    ["was refused", "refused"],
    ["stopped, and the app went to another machine and back", "away"],
  ])("finishes on a second press an Undo that %s, starting no run", async (_, how) => {
    let presses = 0;
    const run = bridged((step) => {
      if (step.type !== "importUndo") return undefined;
      presses += 1;
      if (presses === 1 && how === "refused") return Promise.reject(new Error("not connected"));
      return Promise.resolve(
        presses === 1 ? { removed: 0, notRemoved: 1 } : { removed: 1, notRemoved: 0 },
      );
    });
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({ undoing: false, undone: { removed: 0, total: 1 } });
    if (how === "away") {
      run.move(2);
      expect(run.hold.run).toBeNull();
      expect(await run.hold.undo()).toBe(false);
      run.move(1);
    }
    expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
    expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1", "1 importUndo import-1"]);
    // Nothing went to machine 2, and no run started again.
    expect(run.calls.filter((call) => call.startsWith("2 "))).toEqual([]);
    expect(of(run.calls, "importStart")).toHaveLength(1);
    expect(of(run.calls, "importResult")).toHaveLength(1);
  });

  it("undoes the chats a run added to bots already here, and says how many it kept across presses", async () => {
    const here = [
      { ...BOT, before: true },
      { ...SCOUT, agent: "claude" as const, before: true },
    ];
    const answers = [
      { removed: 1, notRemoved: 0, kept: 1, changed: 1 },
      { removed: 0, notRemoved: 1 },
      { removed: 1, notRemoved: 0, kept: 1 },
    ];
    const sent: unknown[] = [];
    const run = bridged((step) => {
      if (step.type === "importResult")
        return Promise.resolve({
          ...ended("done"),
          bots: here.map((bot) => ({
            ...doneAs("import-1").bots[0]!,
            source: bot.source,
            added: 2,
          })),
        });
      if (step.type !== "importUndo") return undefined;
      sent.push(step.sources);
      return Promise.resolve(answers.shift());
    });
    run.hold.start("home", "openclaw", here);
    await settle();
    expect(addedChats(run.hold.run!)).toBe(4);
    // Scout at work: Undo stops, with no bot of its own to remove.
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({
      went: [BOT.source],
      kept: 1,
      changed: 1,
      undone: { removed: 0, total: 0 },
    });
    expect(await run.hold.undo()).toEqual({ kept: 2, changed: 1 });
    expect(sent).toEqual([[BOT.source], [SCOUT.source], [SCOUT.source]]);
  });

  it("#7829: Undo takes only the chats it brought to a bot already here, never another one that is open", async () => {
    openedHere("machine-1", ["pebble", "brought", "own"]);
    const answer = held<object>();
    const run = bridged((step) => {
      if (step.type === "importResult")
        return Promise.resolve({
          ...doneAs("import-1"),
          bots: [{ ...doneAs("import-1").bots[0]!, added: 1, addedKeys: ["brought"] }],
        });
      return step.type === "importUndo" ? answer.promise : undefined;
    });
    run.on.listed = ["pebble"];
    run.on.chats = { pebble: ["brought", "own"] };
    run.hold.start("home", "openclaw", [{ ...BOT, before: true }]);
    await settle();
    const undone = run.hold.undo();
    // Another device settles the bot's own chat, and the brought one goes, before the answer comes.
    run.on.chats = { pebble: [] };
    const stays = (key: string) => {
      const open = {
        ...{ gatewayId: "machine-1", bot: { id: "pebble" }, task: { key } },
        ...{ listed: true, on: 1, read: true },
      } as OpenChat;
      return isHeld(open, run.state() as unknown as ClawtrateState);
    };
    expect(stays("brought")).toBe(false);
    expect(stays("own")).toBe(true);
    answer.give({ removed: 1, notRemoved: 0 });
    expect(await undone).toEqual({ kept: 0, changed: 0 });
    openedHere("machine-1", ["brought"]);
  });

  it.each([
    ["lost on the way to the window", () => Promise.reject(new HostReplyLost())],
    [
      "never confirmed by the engine",
      () => Promise.resolve({ removed: 0, notRemoved: 0, unsure: 1 }),
    ],
  ])(
    "says a chat's removal whose answer was %s is unsure, and never sends it again",
    async (_, answer) => {
      let presses = 0;
      const run = bridged((step) => {
        if (step.type === "importResult")
          return Promise.resolve({
            ...doneAs("import-1"),
            bots: [{ ...doneAs("import-1").bots[0]!, added: 1 }],
          });
        if (step.type !== "importUndo") return undefined;
        presses += 1;
        return answer();
      });
      run.hold.start("home", "openclaw", [{ ...BOT, before: true }]);
      await settle();
      expect(await run.hold.undo()).toBe(false);
      expect(run.hold.run?.unsure).toEqual([BOT.source]);
      expect(noticeOf(run.hold.run)?.text).toBe(
        `We couldn't confirm whether the chats brought over to ${BOT.name} were removed. Check ${BOT.name} before trying Undo again.`,
      );
      expect(await run.hold.undo()).toBe(false);
      expect(presses).toBe(1);
    },
  );

  it.each(["cleared", "replaced by a new run", "gone with the shell"])(
    "sends no second Undo once the bringing over is %s",
    async (how) => {
      const run = bridged((step) =>
        step.type === "importUndo" ? Promise.resolve({ removed: 0, notRemoved: 1 }) : undefined,
      );
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      expect(await run.hold.undo()).toBe(false);
      const hold = run.hold;
      if (how === "cleared") hold.clear();
      if (how === "gone with the shell") harness.unmount();
      if (how === "replaced by a new run") {
        hold.start("home", "openclaw", [SCOUT]);
        await settle();
      }
      const before = of(run.calls, "importUndo").length;
      const again = await hold.undo();
      if (how === "replaced by a new run") {
        // The press is the new run's own Undo, of its own import only.
        expect(of(run.calls, "importUndo").slice(before)).toEqual(["1 importUndo import-2"]);
      } else {
        expect(again).toBe(false);
        expect(of(run.calls, "importUndo")).toHaveLength(before);
      }
    },
  );

  it("says a start it can't confirm on the machine it went to, after Done too, and sends nothing more for it", async () => {
    const run = bridged((step) =>
      step.type === "importStart"
        ? Promise.resolve({ importId: null, unconfirmed: true })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(run.hold.run).toMatchObject({ unconfirmed: true, current: null });
    expect(run.hold.starts).toMatchObject([{ state: "unknown", canRetry: false }]);
    // No Stop, Undo or Try again for it, and no notice of its own.
    expect(noticeOf(run.hold.run)).toBeNull();
    run.hold.stop();
    run.hold.retry();
    expect(await run.hold.undo()).toBe(false);
    run.hold.clear();
    await settle();
    expect(run.calls).toEqual(["1 importStart"]);
    // Its notice stays on that machine after Done, and only there, until it is closed.
    expect(run.hold.starts).toHaveLength(1);
    run.move(2);
    expect(run.hold.starts).toEqual([]);
    run.move(1);
    expect(run.hold.starts).toHaveLength(1);
    run.hold.closeStart(run.hold.starts[0]!.press);
    expect(run.hold.starts).toEqual([]);
  });

  it("F-765: keeps a start it can't confirm said beside the next run's notice, each closed on its own", async () => {
    let starts = 0;
    const run = bridged((step) => {
      if (step.type === "importStart")
        return Promise.resolve(
          ++starts === 1 ? { importId: null, unconfirmed: true } : { importId: "import-2" },
        );
      if (step.type === "importResult")
        return Promise.resolve({
          id: "import-2",
          status: "failed",
          bots: [
            { source: BOT.source, botId: "pebble", came: {}, left: {}, paused: 0 },
            { source: SCOUT.source, botId: null, came: {}, left: {}, paused: 0 },
          ],
        });
      return undefined;
    });
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    // Drawn as the shell draws it, the sheet closed.
    const shown = () =>
      [
        ...renderToStaticMarkup(
          createElement(BringNotice, {
            run: run.hold.run,
            onShow: () => {},
            onRetry: () => {},
            onClose: () => {},
            starts: run.hold,
            where: "homelab",
          }),
        ).matchAll(/<p>([^<]*)<\/p>/g),
      ].map((line) => line[1]!.replaceAll("&#x27;", "'"));
    const partway = "Bringing bots over stopped partway. 1 of 2 are here.";
    const unsure =
      "We couldn't confirm whether the import started on homelab. It may still be running.";
    // The newer run's notice first, the earlier one's still there.
    expect(shown()).toEqual([partway, unsure]);
    run.hold.clear();
    expect(shown()).toEqual([unsure]);
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(shown()).toEqual([partway, unsure]);
    run.hold.closeStart(run.hold.starts[0]!.press);
    expect(shown()).toEqual([partway]);
  });

  it("goes on with a start whose answer came though the shell never confirmed it", async () => {
    const run = bridged((step) =>
      step.type === "importStart"
        ? Promise.resolve({ importId: "import-1", unconfirmed: true })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(run.hold.run?.result?.id).toBe("import-1");
    expect(run.hold.starts).toEqual([]);
  });

  it("starts nothing, and shows nothing anywhere, with no engine connected", async () => {
    const run = bridged();
    run.move(0);
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    expect(run.hold.run).toBeNull();
    run.move(1);
    expect(run.hold.run).toBeNull();
    expect(run.calls).toEqual([]);
  });

  it("knows the run again on its engine through another connection to it, and sends the Stop owed there", async () => {
    let stopped = false;
    const run = bridged((step) => {
      if (step.type === "importStop") stopped = true;
      if (step.type === "importResult")
        return Promise.resolve({
          ...doneAs(step.importId!),
          status: stopped ? "stopped" : "running",
        });
      return undefined;
    });
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    run.move(0);
    run.hold.stop();
    await settle();
    expect(of(run.calls, "importStop")).toEqual([]);
    // The same engine, reached anew: another target and another connection.
    run.on.target = 7;
    run.move(1, 2);
    await settle();
    expect(run.hold.run).not.toBeNull();
    expect(of(run.calls, "importStop")).toEqual(["1 importStop import-1"]);
    run.hold.clear();
  });

  it("stops an Undo when the connection changes while it removes, the same engine's included", async () => {
    const first = held<{ removed: number; notRemoved: number; unsure: number }>();
    const run = bridged((step) =>
      step.type === "importUndo" && step.sources?.[0] === BOT.source ? first.promise : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    const undone = run.hold.undo();
    run.on.target = 7;
    run.move(1);
    first.give({ removed: 1, notRemoved: 0, unsure: 0 });
    expect(await undone).toBe(false);
    expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1"]);
    expect(run.hold.run).toMatchObject({ went: [BOT.source], undone: { removed: 1, total: 2 } });
  });

  it("never removes again a bot an earlier press removed, even once it is put back", async () => {
    let presses = 0;
    const run = bridged((step) => {
      if (step.type !== "importUndo" || step.sources?.[0] !== SCOUT.source) return undefined;
      presses += 1;
      return Promise.resolve(
        presses === 1
          ? { removed: 0, notRemoved: 1, unsure: 0 }
          : { removed: 1, notRemoved: 0, unsure: 0 },
      );
    });
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(await run.hold.undo()).toBe(false);
    // Pebble went; the person puts it back; Undo is pressed again: only Scout's removal goes.
    run.on.listed = ["pebble", "scout"];
    expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
    expect(of(run.calls, "importUndo")).toEqual([
      "1 importUndo import-1",
      "1 importUndo import-1",
      "1 importUndo import-1",
    ]);
  });

  it("says a removal the engine never confirmed, never sends it again, and counts it gone once the bot list no longer has it", async () => {
    const run = bridged((step) =>
      step.type === "importUndo" && step.sources?.[0] === BOT.source
        ? Promise.resolve({ removed: 0, notRemoved: 0, unsure: 1 })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({ unsure: [BOT.source], went: [] });
    // Still listed: it stays unknown, and only Scout's removal goes.
    run.on.listed = ["pebble", "scout"];
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({ unsure: [BOT.source], went: [SCOUT.source] });
    // No longer listed: it went, and Undo is done, sending nothing more.
    run.on.listed = [];
    expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
    expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1", "1 importUndo import-1"]);
  });

  it.each([
    ["still runs", "running", () => Promise.resolve({ ...ended("running"), id: "import-1" })],
    ["can't be read", "unsure", () => Promise.reject(new Error("no answer"))],
  ])(
    "offers Stop again when the engine didn't take it and the import %s",
    async (_, note, read) => {
      let stops = 0;
      const run = bridged((step) => {
        if (step.type === "importStop") {
          stops += 1;
          return Promise.reject(new Error("refused"));
        }
        if (step.type === "importResult")
          return stops === 0 ? Promise.resolve({ ...ended("running"), id: "import-1" }) : read();
        return undefined;
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.hold.stop();
      await settle();
      expect(run.hold.run).toMatchObject({ stopped: false, stopNote: note });
      run.hold.stop();
      await settle();
      expect(stops).toBe(2);
      run.hold.clear();
    },
  );

  it("settles an unconfirmed removal only from the bot list read on the connection live now", async () => {
    const run = bridged((step) =>
      step.type === "importUndo" && step.sources?.[0] === BOT.source
        ? Promise.resolve({ removed: 0, notRemoved: 0, unsure: 1 })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    expect(await run.hold.undo()).toBe(false);
    // A new connection; the list still shown is the earlier one's, and empty: it settles nothing.
    run.move(1, 2);
    run.on.listed = [];
    run.on.listedAt = 1;
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({ unsure: [BOT.source] });
    // The current list, read on this connection, no longer has it: it went.
    run.on.listedAt = undefined;
    expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
    expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1"]);
  });

  it("says a start whose answer the host lost is unconfirmed, on its machine, and goes no further", async () => {
    const run = bridged((step) =>
      step.type === "importStart" ? Promise.reject(new HostReplyLost()) : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(run.hold.run).toMatchObject({ unconfirmed: true, current: null });
    expect(run.hold.starts).toMatchObject([{ state: "unknown" }]);
    run.hold.retry();
    expect(await run.hold.undo()).toBe(false);
    await settle();
    expect(of(run.calls, "importStart")).toEqual(["1 importStart"]);
    expect(of(run.calls, "importUndo")).toEqual([]);
  });

  describe("F-782: a start whose answer never came, read again on its machine", () => {
    const REF = "a".repeat(32);
    /**
     * Each start unconfirmed with its own reference (`ref-<n>`), and each read and settle answered
     * by `on.answers`, a reference's answers in turn; `steps` keeps what each read and settle sent.
     */
    function recovering(answers: Record<string, Array<unknown | Error | "wait">> = {}) {
      const steps: Step[] = [];
      const unscripted: string[] = [];
      const waiting: Array<() => void> = [];
      let presses = 0;
      const run = bridged((step) => {
        if (step.type === "importStart")
          return Promise.resolve({
            importId: null,
            unconfirmed: true,
            ref: presses++ === 0 ? REF : String(presses).repeat(32).slice(0, 32),
          });
        if (step.type === "importStarted" || step.type === "importSettle") {
          steps.push(step);
          const scripted = answers[`${step.type} ${step.ref}`];
          // A lookup no test scripted is refused, never answered: it can't pass for an answer.
          if (scripted === undefined || scripted.length === 0) {
            unscripted.push(`${step.type} ${step.ref}`);
            return Promise.reject(new Error(`unscripted ${step.type}`));
          }
          const next = scripted.shift();
          if (next === "wait")
            return new Promise((go) => waiting.push(() => go({ state: "no-receipt" })));
          if (next instanceof Error) return Promise.reject(next);
          return Promise.resolve(next);
        }
        return undefined;
      });
      return { run, steps, waiting, unscripted };
    }
    const read = (state: string, importId?: string) => ({
      state,
      ...(importId ? { importId } : {}),
    });

    it("#3114: a lost host reply leaves the window able to check every retained notice", async () => {
      const installed: string[] = [];
      const checked: string[] = [];
      const run = bridged((step) => {
        if (step.type === "importStart") {
          installed.push(step.ref!);
          return Promise.reject(new HostReplyLost());
        }
        if (step.type === "importStarted") {
          checked.push(step.ref!);
          return Promise.resolve(read("no-receipt"));
        }
        return undefined;
      });
      for (let i = 0; i < 4; i++) {
        run.hold.start("home", "openclaw", [BOT]);
        await settle();
        if (i === 0) {
          run.move(1, 2);
          await settle();
          expect(checked).toEqual([installed[0]]);
        }
      }
      expect(new Set(installed).size).toBe(4);
      run.move(1, 3);
      await settle();
      expect(checked.slice(1)).toEqual(installed.slice(1));
      expect(run.hold.starts.map((start) => start.state)).toEqual([
        "preventable",
        "preventable",
        "preventable",
      ]);
    });

    it("#3135: a replacement client with matching counters needs its own read before Prevent", async () => {
      const { run, steps, waiting } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), "wait", "wait"],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      expect(run.hold.starts[0]?.state).toBe("preventable");
      run.on.clientId = "second";
      run.move(1, 2);
      expect(run.hold.starts[0]?.state).toBe("unknown");
      await run.hold.prevent(1);
      expect(steps.map((step) => step.type)).toEqual(["importStarted", "importStarted"]);
      expect(steps[1]?.stamp).toMatchObject({ clientId: "second" });
      run.on.clientId = "third";
      run.move(1, 2);
      waiting[0]!();
      await settle();
      expect(run.hold.starts[0]?.state).toBe("unknown");
      waiting[1]!();
      await settle();
      expect(run.hold.starts[0]?.state).toBe("preventable");
    });

    it("#3134: after the newer result is cleared the older import can be followed, stopped and undone", async () => {
      let stopped = false;
      const run = bridged((step) => {
        if (step.type === "importStart")
          return Promise.resolve({
            importId: null,
            unconfirmed: true,
            ref: step.bots![0] === BOT.source ? REF : "b".repeat(32),
          });
        if (step.type === "importStarted")
          return Promise.resolve(read("started", step.ref === REF ? "older" : "newer"));
        if (step.type === "importStop") stopped = true;
        if (step.type === "importResult" && step.importId === "older")
          return Promise.resolve({
            ...doneAs("older", [BOT.source]),
            status: stopped ? "stopped" : "running",
          });
        return undefined;
      });
      run.hold.start("first", "openclaw", [BOT]);
      await settle();
      run.hold.start("second", "openclaw", [SCOUT]);
      await settle();
      run.move(1, 2);
      await settle();
      expect(run.hold.run?.result?.id).toBe("newer");
      expect(of(run.calls, "importResult older")).toEqual([]);
      expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
      run.hold.clear();
      await settle();
      expect(run.hold.run).toMatchObject({ home: "first", current: "older", bots: [BOT] });
      run.hold.stop();
      await settle();
      expect(of(run.calls, "importStop")).toEqual(["1 importStop older"]);
      expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
      expect(of(run.calls, "importUndo")).toEqual(["1 importUndo newer", "1 importUndo older"]);
    });

    it("reads it once on the way back to its machine, never on the connection it went on, and offers Prevent only there", async () => {
      const { run, steps } = recovering({
        [`importStarted ${REF}`]: [
          new Error(
            "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
          ),
          read("no-receipt"),
        ],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      expect(steps).toEqual([]);
      // Back on another connection: one read, stamped with it; a failure is not asked again there.
      run.move(1, 2);
      await settle();
      run.move(1, 2);
      await settle();
      expect(steps).toEqual([
        {
          type: "importStarted",
          ref: REF,
          stamp: { gatewayId: "machine-1", target: 1, hello: 2, clientId: "first" },
        },
      ]);
      expect(run.hold.starts).toMatchObject([{ state: "unknown" }]);
      // Another machine reads nothing; back again, on a new connection, it is read.
      run.move(2, 3);
      await settle();
      run.move(1, 4);
      await settle();
      expect(steps).toHaveLength(2);
      expect(run.hold.starts).toMatchObject([{ state: "preventable", canRetry: false }]);
      // Another connection again: what was read no longer stands, until it is read there; a press
      // meanwhile sends nothing.
      run.on.since = 5;
      await run.hold.prevent(run.hold.starts[0]!.press);
      expect(steps.filter((step) => step.type === "importSettle")).toEqual([]);
    });

    it("keeps it from starting later at once on a press, one settle and a read after, and says so with Try again", async () => {
      const { run, steps } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), read("settled")],
        [`importSettle ${REF}`]: [
          new Error(
            "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
          ),
        ],
      });
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      run.move(1, 2);
      await settle();
      const press = run.hold.starts[0]!.press;
      await run.hold.prevent(press);
      expect(steps.map((step) => step.type)).toEqual([
        "importStarted",
        "importSettle",
        "importStarted",
      ]);
      expect(run.hold.starts).toEqual([{ press, state: "settled", canRetry: true }]);
      // Known for good: the host lets it go.
      expect(of(run.calls, "importRelease")).toEqual(["1 importRelease"]);
      // Try again is the whole bringing over again, as a new run; the notice goes.
      run.hold.retryStart(press);
      await settle();
      expect(run.calls.filter((call) => call.endsWith(" importStart"))).toEqual([
        "1 importStart",
        "1 importStart",
      ]);
      expect(run.hold.starts.map((each) => each.press)).not.toContain(press);
    });

    it("after a settle whose answer is lost and still no start, stays unknown, with Prevent again and no Try again", async () => {
      const { run } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), read("no-receipt")],
        [`importSettle ${REF}`]: [
          new Error(
            "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
          ),
        ],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      await run.hold.prevent(run.hold.starts[0]!.press);
      expect(run.hold.starts).toMatchObject([{ state: "preventable", canRetry: false }]);
    });

    it("follows a start that read as started, as the run held, and its notice goes", async () => {
      const { run } = recovering({ [`importStarted ${REF}`]: [read("started", "import-9")] });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      await settle();
      expect(run.hold.starts).toEqual([]);
      expect(run.hold.run?.unconfirmed).not.toBe(true);
      expect(of(run.calls, "importResult")).toEqual(["1 importResult import-9"]);
      expect(run.hold.run?.result?.id).toBe("import-9");
    });

    it("acts as its bringing over once the sheet let it go, with no newer run: Try again, and a start found followed", async () => {
      const second = "2".repeat(32);
      const { run } = recovering({
        [`importStarted ${REF}`]: [read("refused")],
        [`importStarted ${second}`]: [read("started", "import-7")],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      // The sheet closed on it: the bringing over is no longer held.
      run.hold.clear();
      run.move(1, 2);
      await settle();
      const [refused] = run.hold.starts;
      expect(refused).toMatchObject({ state: "refused", canRetry: true });
      run.hold.retryStart(refused!.press);
      await settle();
      // The whole press again; its own start, unconfirmed too, is the run held now.
      expect(run.calls.filter((call) => call.endsWith(" importStart"))).toHaveLength(2);
      run.hold.clear();
      run.move(1, 3);
      await settle();
      await settle();
      expect(run.hold.starts).toEqual([]);
      expect(run.hold.run).toMatchObject({ home: "home", bots: [BOT] });
      expect(of(run.calls, "importResult")).toEqual(["1 importResult import-7"]);
    });

    it("an old notice never acts on a newer run: started, it only goes; refused, it offers no Try again", async () => {
      const second = "2".repeat(32);
      const third = "3".repeat(32);
      const { run, steps, unscripted } = recovering({
        [`importStarted ${REF}`]: [read("started", "import-9")],
        [`importStarted ${second}`]: [read("refused")],
        [`importStarted ${third}`]: [read("no-receipt")],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.hold.start("home", "openclaw", [SCOUT]);
      await settle();
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      const newest = run.hold.run;
      run.move(1, 2);
      await settle();
      await settle();
      // Each was read once, and every read was scripted and answered before the test ends.
      expect(steps.map((step) => step.ref)).toEqual([REF, second, third]);
      expect(unscripted).toEqual([]);
      // The first is gone, the second says it didn't start, with no Try again; the newest, the
      // run held, offers Prevent; the run held is as it was, and no import of an older start is
      // followed in its place.
      expect(run.hold.starts.map((each) => [each.state, each.canRetry])).toEqual([
        ["refused", false],
        ["preventable", false],
      ]);
      expect(run.hold.run).toBe(newest);
      expect(of(run.calls, "importResult")).toEqual([]);
    });

    it.each(["running", "done"] as const)(
      "carries out a Stop pressed while the start was pending once its import is found, only while it runs: %s",
      async (status) => {
        let answerStart!: (value: unknown) => void;
        const run = bridged((step) => {
          if (step.type === "importStart") return new Promise((resolve) => (answerStart = resolve));
          if (step.type === "importStarted") return Promise.resolve(read("started", "import-9"));
          if (step.type === "importResult")
            return Promise.resolve({ ...doneAs("import-9", [BOT.source]), status });
          return undefined;
        });
        run.hold.start("home", "openclaw", [BOT]);
        await settle();
        // Stop while it starts: no import to stop yet.
        run.hold.stop();
        answerStart({ importId: null, unconfirmed: true, ref: REF });
        await settle();
        expect(of(run.calls, "importStop")).toEqual([]);
        run.move(1, 2);
        for (let i = 0; i < 4; i++) await settle();
        if (status === "running") {
          // Exactly one stop, for that import, and it shows as a stopped import does.
          expect(of(run.calls, "importStop")).toEqual(["1 importStop import-9"]);
          expect(run.hold.run).toMatchObject({ current: "import-9", stopped: true });
        } else {
          // Already ended: nothing is sent, and it is shown as it ended.
          expect(of(run.calls, "importStop")).toEqual([]);
          expect(run.hold.run).toMatchObject({ stopped: false, result: { status: "done" } });
        }
      },
    );

    it("sends a Stop only to the start it was pressed for, with two on screen", async () => {
      const second = "2".repeat(32);
      let answerSecond!: (value: unknown) => void;
      let starts = 0;
      const run = bridged((step) => {
        if (step.type === "importStart")
          return ++starts === 1
            ? Promise.resolve({ importId: null, unconfirmed: true, ref: REF })
            : new Promise((resolve) => (answerSecond = resolve));
        if (step.type === "importStarted")
          return Promise.resolve(
            read("started", step.ref === REF ? "import-first" : "import-second"),
          );
        if (step.type === "importResult")
          return Promise.resolve({ ...doneAs(step.importId!, [BOT.source]), status: "running" });
        return undefined;
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.hold.start("home", "openclaw", [SCOUT]);
      await settle();
      // Stop pressed for the second, while it starts.
      run.hold.stop();
      answerSecond({ importId: null, unconfirmed: true, ref: second });
      await settle();
      run.move(1, 2);
      for (let i = 0; i < 4; i++) await settle();
      expect(of(run.calls, "importStop")).toEqual(["1 importStop import-second"]);
    });

    it("keeps a start unknown, offering nothing new and throwing nothing, when its read is no answer, another shape, or refused", async () => {
      const odd: unknown[] = [
        undefined,
        null,
        "started",
        7,
        {},
        [read("settled")],
        { state: "started" },
        { state: "started", importId: "" },
        { state: "started", importId: 9 },
        { state: "later" },
        // A host that doesn't know the read.
        Object.assign(new Error("This isn't available yet."), { name: "NotAvailable" }),
      ];
      for (const answer of odd) {
        const { run, steps } = recovering({ [`importStarted ${REF}`]: [answer] });
        run.hold.start("home", "openclaw", [BOT]);
        await settle();
        run.move(1, 2);
        await settle();
        await settle();
        expect(steps, String(answer)).toHaveLength(1);
        expect(run.hold.starts, String(answer)).toEqual([
          { press: 1, state: "unknown", canRetry: false },
        ]);
        expect(run.hold.run, String(answer)).toMatchObject({ unconfirmed: true });
        // Not read again on that connection.
        run.move(1, 2);
        await settle();
        expect(steps, String(answer)).toHaveLength(1);
      }
    });

    it("changes nothing, and throws nothing, when a read's answer comes after the shell has gone", async () => {
      const { run, steps, waiting } = recovering({ [`importStarted ${REF}`]: ["wait"] });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      expect(steps).toHaveLength(1);
      const before = run.hold.starts;
      harness.unmount();
      for (const go of waiting) go();
      await settle();
      await settle();
      expect(run.hold.starts).toBe(before);
      expect(of(run.calls, "importRelease")).toEqual([]);
    });

    it("drops the notice that offered Prevent once the host can't say any more, and keeps one that offered nothing", async () => {
      const { run } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), read("gone")],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      expect(run.hold.starts).toMatchObject([{ state: "preventable" }]);
      run.move(1, 3);
      await settle();
      expect(run.hold.starts).toEqual([]);
      const plain = recovering({ [`importStarted ${REF}`]: [read("gone")] });
      plain.run.hold.start("home", "openclaw", [BOT]);
      await settle();
      plain.run.move(1, 2);
      await settle();
      expect(plain.run.hold.starts).toMatchObject([{ state: "unknown" }]);
      plain.run.move(1, 3);
      await settle();
      // No reference any more: never read again.
      expect(plain.steps).toHaveLength(1);
    });

    it("sends one settle for a press pressed twice, and none once the grant or the connection changed", async () => {
      const { run, steps, waiting } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), read("no-receipt"), "wait"],
        [`importSettle ${REF}`]: [undefined],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      // Not allowed to manage: nothing goes.
      run.on.canManage = false;
      run.move(1, 2);
      await settle();
      await run.hold.prevent(run.hold.starts[0]!.press);
      expect(steps.filter((step) => step.type === "importSettle")).toEqual([]);
      run.on.canManage = true;
      run.move(1, 3);
      await settle();
      const press = run.hold.starts[0]!.press;
      // Pressed twice before the first is answered: one settle.
      const first = run.hold.prevent(press);
      const again = run.hold.prevent(press);
      await again;
      expect(steps.filter((step) => step.type === "importSettle")).toHaveLength(1);
      // While its read is out, nothing more is on offer.
      await settle();
      expect(run.hold.starts).toMatchObject([{ state: "unknown" }]);
      await run.hold.prevent(press);
      expect(steps.filter((step) => step.type === "importSettle")).toHaveLength(1);
      for (const go of waiting) go();
      await first;
    });

    it("with two on screen, settling one leaves the other's notice and hold as they were, and sends nothing for it", async () => {
      const second = "2".repeat(32);
      const { run, steps } = recovering({
        [`importStarted ${REF}`]: [read("no-receipt"), read("settled")],
        [`importStarted ${second}`]: [read("no-receipt")],
        [`importSettle ${REF}`]: [undefined],
      });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.hold.start("home", "openclaw", [SCOUT]);
      await settle();
      run.move(1, 2);
      await settle();
      const [first, other] = run.hold.starts;
      expect([first!.state, other!.state]).toEqual(["preventable", "preventable"]);
      const before = steps.length;
      await run.hold.prevent(first!.press);
      expect(steps.slice(before).map((step) => [step.type, step.ref])).toEqual([
        ["importSettle", REF],
        ["importStarted", REF],
      ]);
      expect(run.hold.starts).toEqual([
        { press: first!.press, state: "settled", canRetry: false },
        { press: other!.press, state: "preventable", canRetry: false },
      ]);
      expect(of(run.calls, "importRelease")).toEqual(["1 importRelease"]);
    });

    it("keeps three at most: a fourth removes the oldest, its notice and the host's hold together", async () => {
      const { run } = recovering();
      for (const bots of [[BOT], [SCOUT], [BOT, SCOUT], [BOT]]) {
        run.hold.start("home", "openclaw", bots);
        await settle();
      }
      expect(run.hold.starts).toHaveLength(3);
      expect(run.hold.starts.map((each) => each.press)).toEqual([2, 3, 4]);
      expect(of(run.calls, "importRelease")).toEqual(["1 importRelease"]);
    });

    it("never draws the host's reference", async () => {
      const { run } = recovering({ [`importStarted ${REF}`]: [read("no-receipt")] });
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      run.move(1, 2);
      await settle();
      const html = renderToStaticMarkup(
        createElement(BringNotice, {
          run: run.hold.run,
          onShow: () => {},
          onRetry: () => {},
          onClose: () => {},
          starts: run.hold,
        }),
      );
      expect(html).not.toContain(REF);
      expect(JSON.stringify(run.hold.starts)).not.toContain(REF);
    });
  });

  it("says a removal whose answer the host lost is unconfirmed, and never asks it again", async () => {
    let presses = 0;
    const run = bridged((step) => {
      if (step.type !== "importUndo") return undefined;
      presses += 1;
      return Promise.reject(new HostReplyLost());
    });
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    expect(await run.hold.undo()).toBe(false);
    expect(run.hold.run).toMatchObject({ unsure: [BOT.source], went: [] });
    expect(await run.hold.undo()).toBe(false);
    expect(presses).toBe(1);
  });

  it.each([
    ["still runs", "running", false],
    ["still runs", "running", true],
    ["has ended", "done", false],
    ["has ended", "done", true],
    ["can't be read", "unreadable", false],
    ["can't be read", "unreadable", true],
  ])(
    "checks again, by its id, a run whose end couldn't be read and that %s (Stop pressed first: %s)",
    async (_, now, stopFirst) => {
      vi.useFakeTimers();
      try {
        let failing = true;
        const run = bridged((step) => {
          if (step.type !== "importResult" || step.importId !== "import-1") return undefined;
          if (failing || now === "unreadable") return Promise.reject(new Error("no answer"));
          return Promise.resolve(
            now === "running" ? { ...doneAs("import-1"), status: "running" } : doneAs("import-1"),
          );
        });
        run.hold.start("home", "openclaw", [BOT, SCOUT]);
        await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
        expect(run.hold.run).toMatchObject({ unsettled: "import-1", current: null });
        expect(run.hold.run?.result).toBeUndefined();
        expect(await run.hold.undo()).toBe(false);
        if (stopFirst) run.hold.stop();
        failing = false;
        run.hold.checkAgain();
        await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
        expect(of(run.calls, "importUndo")).toEqual([]);
        expect(of(run.calls, "importStop")).toEqual(stopFirst ? ["1 importStop import-1"] : []);
        if (now === "running") {
          // Followed again, with Stop there to press.
          expect(run.hold.run).toMatchObject({ current: "import-1" });
          expect(run.hold.run?.unsettled).toBeUndefined();
          if (!stopFirst) {
            run.hold.stop();
            expect(of(run.calls, "importStop")).toEqual(["1 importStop import-1"]);
          }
        } else if (now === "done") {
          // Its rows first; only a press made after them removes, and only what they list.
          expect(run.hold.run?.result?.id).toBe("import-1");
          expect(runEnded(run.hold.run!)).toBe(true);
          expect(of(run.calls, "importUndo")).toEqual([]);
          expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
          expect(of(run.calls, "importUndo")).toEqual([
            "1 importUndo import-1",
            "1 importUndo import-1",
          ]);
        } else {
          expect(run.hold.run).toMatchObject({ unsettled: "import-1", current: null });
          expect(await run.hold.undo()).toBe(false);
        }
        expect(of(run.calls, "importStart")).toHaveLength(1);
        run.hold.clear();
        await vi.advanceTimersByTimeAsync((RECHECK_LIMIT + 5) * RECHECK_MS);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        harness.unmount();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ["can't be read", false],
    ["still runs", true],
  ])(
    "offers Stop again on the same import when a Stop pressed while its end wasn't known is refused, and it %s",
    async (_, runs) => {
      vi.useFakeTimers();
      try {
        let failing = true;
        const run = bridged((step) => {
          if (step.type === "importStop") return Promise.reject(new HostReplyLost());
          if (step.type === "importResult")
            return failing
              ? Promise.reject(new Error("unreadable"))
              : Promise.resolve({ ...doneAs("import-1"), status: "running" });
          return undefined;
        });
        run.hold.start("home", "openclaw", [BOT]);
        await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
        expect(run.hold.run).toMatchObject({ unsettled: "import-1" });
        failing = !runs;
        run.hold.stop();
        await vi.advanceTimersByTimeAsync(0);
        // Stop can be pressed again, saying whether the import still runs.
        expect(run.hold.run).toMatchObject({
          stopped: false,
          stopNote: runs ? "running" : "unsure",
        });
        failing = false;
        run.hold.checkAgain();
        await vi.advanceTimersByTimeAsync(RECHECK_MS);
        expect(run.hold.run).toMatchObject({ current: "import-1", stopped: false });
        run.hold.stop();
        expect(of(run.calls, "importStop")).toEqual([
          "1 importStop import-1",
          "1 importStop import-1",
        ]);
        expect(of(run.calls, "importStart")).toHaveLength(1);
        expect(of(run.calls, "importUndo")).toEqual([]);
      } finally {
        harness.unmount();
        vi.useRealTimers();
      }
    },
  );

  it("undoes only the bots a run lists as here, never one it couldn't make", async () => {
    const run = bridged((step) =>
      step.type === "importResult"
        ? Promise.resolve({
            ...doneAs(step.importId!),
            bots: [
              { source: BOT.source, botId: "pebble", came: {}, left: {}, paused: 0 },
              { source: SCOUT.source, botId: null, came: {}, left: { botFailed: 1 }, paused: 0 },
            ],
          })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, { ...SCOUT, agent: "claude" }]);
    await settle();
    expect(await run.hold.undo()).toEqual({ kept: 0, changed: 0 });
    expect(of(run.calls, "importUndo")).toEqual(["1 importUndo import-1"]);
  });

  it("puts away the notice of an import whose end isn't known and keeps it, to check again by the same id", async () => {
    vi.useFakeTimers();
    try {
      let failing = true;
      const run = bridged((step) =>
        step.type === "importResult" && failing
          ? Promise.reject(new Error("unreadable"))
          : undefined,
      );
      run.hold.start("home", "openclaw", [BOT]);
      await vi.advanceTimersByTimeAsync(10 * RECHECK_MS);
      run.hold.dismissNotice();
      expect(run.hold.run).toMatchObject({ unsettled: "import-1", noticeHidden: true });
      // Opened again, it is the same run: Check again reads the same id and starts nothing.
      failing = false;
      run.hold.checkAgain();
      await vi.advanceTimersByTimeAsync(RECHECK_MS);
      expect(run.hold.run?.result?.id).toBe("import-1");
      expect(of(run.calls, "importStart")).toHaveLength(1);
    } finally {
      harness.unmount();
      vi.useRealTimers();
    }
  });

  it("says no bots went, and sends nothing, when Undo is pressed away from the run's engine", async () => {
    const run = bridged();
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    run.move(0);
    expect(await run.hold.undo()).toBe(false);
    expect(of(run.calls, "importUndo")).toEqual([]);
    expect(run.hold.run).toMatchObject({ undone: { removed: 0, total: 1 } });
  });

  it("offers Try again when a mixed run fails after the first bot", async () => {
    const run = bridged((step) =>
      step.type === "importResult" ? Promise.resolve(ended("failed")) : undefined,
    );
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(noticeOf(run.hold.run)).toEqual({
      text: "Bringing bots over stopped partway. 1 of 2 are here.",
      partway: true,
    });
    expect(of(run.calls, "importStart")).toHaveLength(1);
  });

  it("is not ended while a start it stopped is out, so Undo and Done wait for it", async () => {
    const start = held<{ importId: string }>();
    const run = bridged((step) => (step.type === "importStart" ? start.promise : undefined));
    run.hold.start("home", "openclaw", [BOT, SCOUT]);
    await settle();
    expect(run.hold.run).toMatchObject({ current: null, starting: true });
    run.hold.stop();
    expect(runEnded(run.hold.run!)).toBe(false);
    expect(noticeOf(run.hold.run)).toBeNull();
    start.give({ importId: "import-1" });
    await settle();
    expect(of(run.calls, "importStop")).toEqual(["1 importStop import-1"]);
    expect(of(run.calls, "importStart")).toHaveLength(1);
    // Once the stopped run is read as ended, the bringing over has ended.
    expect(run.hold.run).toMatchObject({ current: null, stopped: true, starting: false });
    expect(runEnded(run.hold.run!)).toBe(true);
    run.hold.clear();
  });

  it.each([
    ["Done", false],
    ["Open", false],
    ["Undo", false],
    ["Done", true],
    ["Open", true],
    ["Undo", true],
  ])(
    "keeps a Stop pressed while a start is out through %s (on another machine meanwhile: %s), and sends it once to that run on its engine",
    async (then, away) => {
      const start = held<{ importId: string }>();
      // The run reads as running until it is asked to stop.
      let stopped = false;
      const run = bridged((step) => {
        if (step.type === "importStart") return start.promise;
        if (step.type === "importStop") stopped = true;
        if (step.type === "importResult" && step.importId === "import-1" && !stopped)
          return Promise.resolve({ ...doneAs("import-1"), status: "running" });
        return undefined;
      });
      run.hold.start("home", "openclaw", [BOT, SCOUT]);
      await settle();
      run.hold.stop();
      // Done and Open both clear the bringing over; Undo waits for it to end.
      const undone = then === "Undo" ? run.hold.undo() : undefined;
      if (then !== "Undo") run.hold.clear();
      if (away) run.move(2);
      start.give({ importId: "import-1" });
      await settle();
      if (away) {
        // Nothing goes to machine 2; back on machine 1, the Stop goes out there.
        expect(run.calls.filter((call) => call.startsWith("2 "))).toEqual([]);
        expect(of(run.calls, "importStop")).toEqual([]);
        run.move(1, 2);
        await settle();
      }
      expect(of(run.calls, "importStop")).toEqual(["1 importStop import-1"]);
      expect(of(run.calls, "importStart")).toHaveLength(1);
      if (then === "Undo") {
        // Undo went only once the stopped run ended, and removed both bots.
        expect(await undone).toEqual({ kept: 0, changed: 0 });
        expect(of(run.calls, "importUndo")).toEqual([
          "1 importUndo import-1",
          "1 importUndo import-1",
        ]);
        expect(run.calls.indexOf("1 importStop import-1")).toBeLessThan(
          run.calls.indexOf("1 importUndo import-1"),
        );
      } else {
        expect(of(run.calls, "importUndo")).toEqual([]);
        expect(run.hold.run).toBeNull();
      }
      // A later run on the same engine is never stopped by it.
      run.hold.start("home", "openclaw", [BOT]);
      await settle();
      expect(of(run.calls, "importStop")).toHaveLength(1);
      run.hold.clear();
    },
  );

  it("sends a Stop pressed while the app isn't connected once it is back on the run's engine", async () => {
    const run = bridged((step) =>
      step.type === "importResult"
        ? Promise.resolve({ ...ended("running"), id: step.importId })
        : undefined,
    );
    run.hold.start("home", "openclaw", [BOT]);
    await settle();
    run.move(0);
    run.hold.stop();
    await settle();
    expect(of(run.calls, "importStop")).toEqual([]);
    run.move(1, 2);
    await settle();
    expect(of(run.calls, "importStop")).toEqual(["1 importStop import-1"]);
    run.hold.clear();
  });
});
