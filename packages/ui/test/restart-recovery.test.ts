// The desktop draws a stopped run with or without the engine's recovery summary.
import {
  emptyActivity,
  type ApprovalCard,
  initialState,
  newRun,
  STOPPED_BEFORE_IT_REACHED,
  type BridgeCommand,
  type ClawtrateBridge,
  type QuestionCard,
  type Routine,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { questionNote, resolvedView } from "../src/cards/model.ts";
import { recoveryReasonLine, restartNoteOf, turnErrorOf } from "../src/live.ts";
import { ResumedNote, RunEnding } from "../src/LiveTurn.tsx";
import { markPrivate } from "../src/private-files.ts";

// The failed call a run that called a Clawtrate tool stays in view with, as the conversation's feed
// says; none unless a test names one.
const kept = vi.hoisted(() => ({ call: undefined as string | undefined }));
vi.mock("../src/actions/feed.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useKeptCall: () => kept.call,
}));

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: string): Instance[];
};
type Renderer = { root: Instance; unmount(): void; toJSON(): unknown };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
const NOW = 1_795_000_000_000;
const KEY = "task-1";
const OTTO = { id: "otto", name: "Otto" };
const GO_ON = "Send a message to pick up where it left off.";

/** A run of the person's message `m1` that worked 2m 12s, then the engine stopped it. */
const stopped = (restarted: boolean): Run => ({
  ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, NOW),
  state: "stopped",
  outcomeKnown: true,
  anchorItemId: "m1",
  startedAt: NOW,
  endedAt: NOW + 132_000,
  ...(restarted ? { restarted: true as const } : {}),
});

/** The task's history: the person's message, and the reply a run's recovery stands at, if any. */
const transcript = (run: Run, progress = false, asked: object = {}) => {
  const target = run.recovery?.target;
  const reply =
    target?.kind === "reply"
      ? [
          {
            id: target.id,
            role: "assistant",
            text: "Looking through the notes first.",
            ...(progress ? { progress: true } : {}),
          },
        ]
      : [];
  return {
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    loadedAt: NOW,
    items: [{ id: "m1", role: "user", text: "Tidy the notes", ...asked }, ...reply],
    runs: [run],
    outbox: [],
    error: null,
    hasMore: false,
  } as unknown as Transcript;
};

/** A paused routine of Otto's that this person may run once now. */
const PAUSED = {
  ...{ id: "r1", botId: OTTO.id, name: "Weekly tidy", enabled: false },
  ...{ lastStatus: null, lastRunAt: null, runningAt: null },
} as unknown as Routine;

const retryOn = { subscription: "work", worksOn: null };
/** What keeps this person from writing: the chat, its bot, the connection or an unmarked device. */
type Kept = "chat" | "bot" | "connection" | "device";
async function mount(
  run: Run,
  engine: string | null = null,
  retryTargets = true,
  hidden = false,
  kept: Kept | null = null,
  asked: object = {},
) {
  const invoked: BridgeCommand[] = [];
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    computer: "this Mac",
    connectedAt: NOW,
    retryTargets,
    sendsRunAgain: true as const,
    canOperate: kept !== "connection",
    canManage: true,
    ...(kept === "device" && { onlyReads: true as const }),
    ...(engine !== null && { gatewayId: engine }),
  };
  const bot = { ...OTTO, ...(kept === "bot" && { cantChat: true as const }) };
  const task = { key: KEY, title: "Notes", ...(kept === "chat" && { cantWrite: true as const }) };
  const tasksByBot = { [OTTO.id]: [task] } as unknown as typeof initialState.tasksByBot;
  const bindings = [{ botId: OTTO.id, provider: "codex", account: "codex:work" }];
  const state = {
    ...initialState,
    connection,
    bots: [bot],
    tasksByBot,
    ...(!hidden && { workMachines: [] }),
    accounts: { ...initialState.accounts, bindings },
    routines: { ...initialState.routines, routines: [PAUSED] },
    transcripts: { [KEY]: transcript(run, false, asked) },
  };
  const bridge = {
    info: { kind: "desktop", version: "test", engine: true },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: BridgeCommand) => {
      invoked.push(command);
      return { messageId: "m2" };
    },
  } as unknown as ClawtrateBridge;
  let renderer!: Renderer;
  await act(() => {
    renderer = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run,
          bot: bot as never,
          transcript: transcript(run, false, asked),
          taskKey: KEY,
        }),
      }),
    );
  });
  onTestFinished(() => act(() => renderer.unmount()));
  return { renderer, invoked };
}

const words = (node: unknown): string =>
  node === null || node === undefined || typeof node === "boolean"
    ? ""
    : typeof node === "string" || typeof node === "number"
      ? String(node)
      : Array.isArray(node)
        ? node.map(words).join("")
        : words((node as Instance).props.children);

describe("a run the engine stopped when it restarted", () => {
  it("F-755: says once, in plain words, that the bot stopped when Clawtrate restarted", async () => {
    const { renderer } = await mount(stopped(true));
    const notes = renderer.root.findAllByProps({ "data-testid": "stop-note" });
    expect(notes).toHaveLength(1);
    // One row: the line, then its Try again.
    const lines = notes[0]!.findAllByType("p");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.findAllByType("b").map(words)).toEqual([
      "Otto stopped when Clawtrate restarted.",
    ]);
    expect(lines[0]!.findAllByType("button").map(words)).toEqual(["Try again"]);
  });

  it("#7860: an older engine needs an update to retry a message stopped by a restart", async () => {
    const { renderer, invoked } = await mount(stopped(true), null, false);
    expect(renderer.root.findAllByType("p").map(words)).toContain(
      "Update the engine to try this again.",
    );
    expect(invoked).toEqual([]);
  });

  it("#7395: a stopped run has no Try again on an engine that can't check where it runs", async () => {
    const { renderer } = await mount(stopped(true), null, false);
    expect(renderer.root.findAllByType("button").map(words)).not.toContain("Try again");
  });

  it("#7395: a stopped run has no Try again when its computer isn't shown", async () => {
    const { renderer } = await mount(stopped(true), null, true, true);
    expect(renderer.root.findAllByType("button").map(words)).not.toContain("Try again");
  });

  it("F-755: Try again sends the run's own message again, through the engine's send again", async () => {
    const { renderer, invoked } = await mount(stopped(true));
    const buttons = renderer.root.findAllByType("button");
    expect(buttons.map(words)).toEqual(["Try again"]);
    await act(() => (buttons[0]!.props.onClick as () => void)());
    expect(invoked).toEqual([{ type: "sendAgain", key: KEY, messageId: "m1", retryOn }]);
  });

  it("#6804: Try again first reads what a message was sent under, only in a chat with a private file", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return kept.size;
      },
      key: (at: number) => [...kept.keys()][at] ?? null,
      getItem: (name: string) => kept.get(name) ?? null,
      setItem: (name: string, value: string) => void kept.set(name, value),
      removeItem: (name: string) => void kept.delete(name),
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const again = { type: "sendAgain", key: KEY, messageId: "m1", retryOn };
    const look = { ...{ type: "takeBackMessage", key: KEY, messageId: "m1" }, look: true };
    markPrivate(`engine:one|${KEY}`, `message-send:${"a".repeat(32)}`, [0]);
    for (const [engine, commands] of [
      ["one", [{ ...look, replyQuotes: true }, again]],
      ["two", [again]],
    ] as const) {
      const { renderer, invoked } = await mount(stopped(true), engine);
      const [button] = renderer.root.findAllByType("button");
      await act(async () => (button!.props.onClick as () => void)());
      expect(invoked).toEqual(commands);
    }
  });

  it("#6093: one whose message went again says the same line, with nothing to send again", async () => {
    const { renderer } = await mount({ ...stopped(true), sentAgain: true });
    expect(renderer.root.findAllByProps({ "data-testid": "stop-note" })).toHaveLength(1);
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
  });

  it("F-755: one with no message of its own here says the same line, with nothing to send again", async () => {
    const { renderer } = await mount({ ...stopped(true), anchorItemId: null });
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(words(note)).toBe("Otto stopped when Clawtrate restarted.");
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
  });

  it("F-755: a run stopped any other way keeps its own note, with no Try again", async () => {
    const { renderer } = await mount(stopped(false));
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(words(note)).toContain("Stopped after 2m 12s");
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
  });

  it("F-755: an approval it was waiting on is closed by the restart, and says no more", () => {
    const approval = { status: "closed", kind: "plugin", agentId: "otto" } as ApprovalCard;
    const view = resolvedView(approval, [OTTO as never], OTTO as never, stopped(true));
    expect(view.tag).toBe("Closed");
    expect(view.sentence).toBe("Closed when the engine restarted.");
    // Never that nothing was done: what happened is not known.
    expect(view.sentence).not.toContain("Nothing was done");
    // A question stays open for its answer; one closed any other way keeps its words.
    const question = { status: "closed" } as QuestionCard;
    expect(questionNote(question, stopped(true))).toBe("Closed: the run ended");
    // Any other ended run keeps its words.
    expect(resolvedView(approval, [OTTO as never], OTTO as never, stopped(false)).tag).toBe(
      "Closed: the run ended",
    );
  });
});

const recovered = (
  recovery: NonNullable<Run["recovery"]>,
  state: Run["state"] = "stopped",
): Run => ({
  ...stopped(state === "stopped"),
  state,
  recovery,
});

describe("a run stopped before its bot had the message", () => {
  const early = (more: Partial<Run> = {}): Run => ({
    ...stopped(false),
    startedAt: null,
    stopRequestedAt: NOW,
    notGiven: true,
    ...more,
  });
  const NEVER = "Stopped before it reached the bot.";
  const drawn = async (
    run: Run,
    ...how: [engine?: null, targets?: boolean, hidden?: boolean, kept?: Kept | null, asked?: object]
  ) => {
    const { renderer, invoked } = await mount(run, ...how);
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    const buttons = note.findAllByType("button");
    return {
      invoked,
      buttons,
      said: note.findAllByType("p").map(words),
      named: buttons.map(words),
    };
  };

  it("#8692: says so and offers Send again, which sends that message by its id", async () => {
    const { said, named, buttons, invoked } = await drawn(early());
    expect(said).toEqual([`${STOPPED_BEFORE_IT_REACHED} Send again`]);
    expect(named).toEqual(["Send again"]);
    await act(() => (buttons[0]!.props.onClick as () => void)());
    expect(invoked).toEqual([{ type: "sendAgain", key: KEY, messageId: "m1", retryOn }]);
  });

  it("#8692: one stopped after the bot had it reads as before, and so does one an engine says nothing of", async () => {
    const { said, named } = await drawn({ ...stopped(false), stopRequestedAt: NOW });
    expect(said).toEqual(["Stopped after 2m 12s. Completed actions are not undone."]);
    expect(named).toEqual([]);
  });

  it("#8692: once it went again, the old run says what happened and offers nothing", async () => {
    const { said, named } = await drawn(early({ sentAgain: true }));
    expect(said).toEqual([NEVER]);
    expect(named).toEqual([]);
  });

  it("#8692: a routine's has no Run once now either, which one a restart stopped has", async () => {
    const asked = { sender: "check-in", routineId: PAUSED.id };
    const restarted = await drawn(stopped(true), null, true, false, null, asked);
    expect(restarted.named).toEqual(["Run once now"]);
    const { said, named } = await drawn(early(), null, true, false, null, asked);
    expect(said).toEqual([NEVER]);
    expect(named).toEqual([]);
  });

  it.each([
    ["a routine's message", { sender: "check-in", routineId: PAUSED.id }, [NEVER]],
    ["another bot's", { sender: "bot" }, [NEVER]],
    ["someone else's", { from: { name: "Sam" } }, [NEVER]],
    ["one from Slack", { via: "slack" }, [NEVER, "Ask again in Slack."]],
    ["one from Discord", { via: "discord" }, [NEVER, "Ask again in Discord."]],
  ])("#8692: %s has no Send again", async (_, asked, lines) => {
    const { said, named } = await drawn(early(), null, true, false, null, asked);
    expect(said).toEqual(lines);
    expect(named).toEqual([]);
  });

  it.each(["chat", "bot", "connection", "device"] as const)(
    "#8692: whoever can't write there isn't told to send it again (%s)",
    async (kept) => {
      const { said, named } = await drawn(early(), null, true, false, kept);
      expect(said).toEqual([NEVER]);
      expect(named).toEqual([]);
    },
  );

  it("#8692: with more said into it, says how many messages Send again sends", async () => {
    const { said } = await drawn(early({ sendsAgain: 2 }));
    expect(said).toEqual([
      `${STOPPED_BEFORE_IT_REACHED} Send again`,
      "Send again sends both messages from this run.",
    ]);
  });
});

describe("a run a restart found at work", () => {
  it("whose message never reached its agent, kept back by a limit: today's note and Try again, and why under it", async () => {
    const { renderer } = await mount(
      recovered({ outcome: "not-resumed", reasons: ["model", "folder"] }),
    );
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    const lines = note.findAllByType("p");
    expect(lines[0]!.findAllByType("b").map(words)).toEqual([
      "Otto stopped when Clawtrate restarted.",
    ]);
    expect(lines[0]!.findAllByType("button").map(words)).toEqual(["Try again"]);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Not resumed: its model and folder changed while the engine was off.",
    ]);
    // The reason is in view: nothing points to Details for it.
    expect(words(note)).not.toContain("The reason is under Details.");
  });

  it("whose outcome is unknown: it stopped, to check the last action, with Continue, no Try again, and no Review work while its step isn't drawn", async () => {
    const { renderer } = await mount(
      recovered({ outcome: "unknown", action: true, target: { kind: "step", id: "c1" } }),
    );
    const note = renderer.root.findAllByProps({ "data-testid": "stop-note" })[0]!;
    expect(note.findAllByType("b").map(words)).toEqual(["Otto stopped when Clawtrate restarted."]);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Check whether the last action finished.",
    ]);
    // With Show commands off, the default, a run's steps aren't drawn: nowhere to review (#3888).
    expect(renderer.root.findAllByType("button").map(words)).toEqual(["Continue"]);
  });

  it("whose outcome is unknown with no action left open: no line about one; a reason reads as its own sentence", async () => {
    const { renderer } = await mount(
      recovered({ outcome: "unknown", reasons: ["model"], target: { kind: "reply", id: "u1/r1" } }),
    );
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
      "Its model changed while the engine was off.",
    ]);
    expect(renderer.root.findAllByType("button").map(words)).toEqual(["Continue", "Review work"]);
  });

  it("#7315: whose outcome is unknown with nothing more to say: Continue alone, and the time limit's card says how to go on", async () => {
    const { renderer } = await mount(recovered({ outcome: "unknown" }));
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" })).toHaveLength(0);
    expect(renderer.root.findAllByType("button").map(words)).toEqual(["Continue"]);
    const run = stopped(false);
    const limit = turnErrorOf(
      run,
      { kind: "turn-limit", minutes: 50 },
      transcript(run),
      KEY,
      "Otto",
      { engine: true },
      // Without the page, the card leads with its own Go on button instead.
      "General",
    );
    expect(limit.reason).toContain(GO_ON);
  });

  for (const kept of ["chat", "bot", "connection", "device"] as const)
    it(`#7315: never offers to go on where this person can't (${kept})`, async () => {
      const run = recovered({ outcome: "unknown", action: true });
      const { renderer } = await mount(run, null, true, false, kept);
      expect(renderer.root.findAllByProps({ "data-testid": "restart-line" }).map(words)).toEqual([
        "Check whether the last action finished.",
      ]);
      expect(renderer.root.findAllByType("button")).toHaveLength(0);
    });

  it("asking a question: no line of its own, as its card and the bar that says it asked show it", async () => {
    const { renderer } = await mount(recovered({ outcome: "waiting" }));
    expect(renderer.root.findAllByProps({ "data-testid": "stop-note" })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ "data-testid": "restart-line" })).toHaveLength(0);
    expect(renderer.root.findAllByType("button")).toHaveLength(0);
  });

  it("an approval the restart closed: in the one short sentence, whatever the outcome; any other keeps its own words", () => {
    const closed = { status: "closed", kind: "plugin", agentId: "otto", reason: null };
    const byRestart = { ...closed, reason: "engine-restarted" } as ApprovalCard;
    for (const outcome of ["unknown", "waiting", "resumed", "not-resumed"] as const) {
      const run = recovered({ outcome });
      expect(resolvedView(byRestart, [OTTO as never], OTTO as never, run)).toMatchObject({
        tag: "Closed",
        sentence: "Closed when the engine restarted.",
      });
      expect(
        resolvedView(closed as ApprovalCard, [OTTO as never], OTTO as never, run).sentence,
      ).not.toBe("Closed when the engine restarted.");
    }
  });

  it.each(["exec", "plugin"])("#4320: one word for every card its run left open: %s", (kind) => {
    const card = { status: "closed", kind, agentId: "otto", reason: "run-ended" } as ApprovalCard;
    expect(resolvedView(card, [OTTO as never], OTTO as never, stopped(false)).sentence).toBe(
      "The run ended before this was answered. The request was not done.",
    );
  });

  it("its agent took again: one quiet line, once it did, and none while it only waited; never a stop note", async () => {
    const drawn = async (run: Run) => {
      let renderer!: Renderer;
      await act(() => {
        renderer = create(createElement(ResumedNote, { run, bot: OTTO }));
      });
      const json = JSON.stringify(renderer.toJSON());
      await act(() => renderer.unmount());
      return json;
    };
    const took = await drawn(recovered({ outcome: "resumed" }, "completed"));
    expect(took).toContain("Otto picked up where it left off after the engine restarted.");
    expect(took).toContain('"data-testid":"restart-note"');
    expect(await drawn({ ...stopped(false), state: "running" })).toBe("null");
    const { renderer } = await mount(recovered({ outcome: "resumed" }, "completed"));
    expect(renderer.root.findAllByProps({ "data-testid": "stop-note" })).toHaveLength(0);
  });
});

describe("a run's ending drawn on a server", () => {
  const bridge = {
    info: { kind: "desktop", version: "test", engine: true },
    getState: () => ({ ...initialState, bots: [OTTO] }),
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => ({}),
  } as unknown as ClawtrateBridge;
  const draw = (run: Run, progress = false) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run,
          bot: OTTO as never,
          transcript: transcript(run, progress),
          taskKey: KEY,
        }),
      }),
    );

  it("#3888: draws with Show commands off, its default, read from nothing stored: Review work only for a reply", () => {
    const atStep = draw(
      recovered({ outcome: "unknown", action: true, target: { kind: "step", id: "c1" } }),
    );
    expect(atStep).toContain("Otto stopped when Clawtrate restarted.");
    expect(atStep).not.toContain("Review work");
    expect(
      draw(recovered({ outcome: "unknown", target: { kind: "reply", id: "u1/r1" } })),
    ).toContain("Review work");
  });

  it("#3888: with Show commands off, a restart that stood at the failed call its run stays in view with offers Review work, as that step is drawn", () => {
    const atKept = {
      ...recovered({ outcome: "unknown", action: true, target: { kind: "step", id: "c1" } }),
      steps: [{ id: "c1", kind: "tool", toolCallId: "c1", status: "failed" }],
    } as unknown as Run;
    try {
      kept.call = "c1";
      expect(draw(atKept)).toContain("Review work");
      kept.call = "c2";
      expect(draw(atKept)).not.toContain("Review work");
    } finally {
      kept.call = undefined;
    }
  });

  it("#4730: a restart that stood at a progress note offers Review work, as the note is always drawn", () => {
    const atNote = recovered({ outcome: "unknown", target: { kind: "reply", id: "u1/r1" } });
    const html = draw(atNote, true);
    expect(html).toContain("Otto stopped when Clawtrate restarted.");
    expect(html).toContain("Review work");
  });
});

describe("why a restart didn't carry a run on", () => {
  it("is each reason in its own words, joined with and, with or without its prefix", () => {
    expect(recoveryReasonLine(["account"], true)).toBe(
      "Not resumed: its account changed while the engine was off.",
    );
    expect(recoveryReasonLine(["model", "account", "folder"], true)).toBe(
      "Not resumed: its model, account and folder changed while the engine was off.",
    );
    expect(recoveryReasonLine(["time-limit"], true)).toBe(
      "Not resumed: its time limit passed while the engine was off.",
    );
    expect(recoveryReasonLine(["restarts"], true)).toBe(
      "Not resumed: the engine restarted three times in five minutes.",
    );
    expect(recoveryReasonLine(["time-limit"], false)).toBe(
      "Its time limit passed while the engine was off.",
    );
    expect(recoveryReasonLine(["restarts"], false)).toBe(
      "The engine restarted three times in five minutes.",
    );
    expect(recoveryReasonLine([], true)).toBeUndefined();
  });

  it("is nothing for a run with no summary: an earlier engine's restart stop is drawn as it was", () => {
    expect(restartNoteOf(stopped(true), "Otto")).toBeUndefined();
  });
});
