// The presses of a failed turn's card in a chat on iPhone on the engine, from a task record as the
// engine serves it: Try again sends the run's own message again by its id (`sendAgain`), or, for a
// message that never ran, `retryNotRun` on the engine it is on now; Dismiss removes the message
// that never ran, held to the engine the chat was opened on. What the engine does with each is in
// engine-not-run.test.ts. Every name and text is invented.

import {
  initialState,
  STOPPED_BEFORE_IT_REACHED,
  type BotBinding,
  type BridgeCommand,
  type CatalogModel,
  type ClawtrateState,
  type GatewayAccount,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { AppState } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { writeView } from "../../../packages/ui/src/actions/view-state.ts";
import { RUNS_ON_WORDS, untilWords } from "../../../packages/ui/src/bots/runs-on-words.ts";
import { WarnIcon } from "../src/components/icons.tsx";
import { StopNote, TurnError } from "../src/components/RunEnd.tsx";
import {
  endingRows,
  withoutSendAgain,
  type StopNoteRow,
  type TurnErrorRow,
} from "../src/presentation/endings.ts";
import { withTeam } from "../src/presentation/outbox.ts";
import { chatRows } from "../src/transcript.ts";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
    StyleSheet: { absoluteFill: {} },
    PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    Image: "Image",
    Modal: "Modal",
    TextInput: "TextInput",
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    findNodeHandle: () => null,
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      setAccessibilityFocus: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: runtime,
}));
type Turn = Parameters<typeof transcriptOf>[1]["turns"][number];
const KEY = "t1";
const OPENED = { gatewayId: "engine-1", target: 1 };
const TASK = {
  id: KEY,
  botId: "ada",
  title: "Plan",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 3,
};

/**
 * A task whose one message, with a file, started a turn that failed; `handed` as the engine says,
 * and its other `fields`. The phone is on the engine `on` now, which is the one the chat was opened
 * on unless said.
 */
function stateWith(
  handed: boolean,
  on: typeof OPENED = OPENED,
  fields: Partial<Turn> = {},
): ClawtrateState {
  const turn: Turn = {
    id: "u1",
    taskId: KEY,
    messageId: "m1",
    status: "failed",
    canSteer: false,
    stopRequested: false,
    createdAt: 10,
    startedAt: 11,
    endedAt: 12,
    failureKind: "other",
    failureMessage: "It broke.",
    resetsAt: null,
    stopReason: null,
    handed,
    ...fields,
  };
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: 3,
    task: TASK,
    messages: [
      {
        id: "m1",
        taskId: KEY,
        role: "person",
        text: "Look at these",
        status: "sent",
        turnId: null,
        fromBot: null,
        file: null,
        files: [{ id: "f1", name: "notes.txt", type: "text/plain", size: 27 }],
        links: [],
        checkInId: null,
        line: null,
        reactions: [],
        commandId: null,
        createdAt: 10,
        ordinal: 1,
      },
    ],
    turns: [turn],
    items: [],
    requests: [],
    earlier: false,
  } as Parameters<typeof fromSnapshot>[0]);
  const now = { ...on, connectedAt: 5 };
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...now,
      status: "connected",
      canOperate: true,
      engine: true,
    },
    discovery: { ...initialState.discovery, tasksRead: now },
    transcripts: { [KEY]: transcriptOf(KEY, record, 1) },
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  writeView(KEY, "turn-error:dismissed:u1", false);
});

/**
 * The card drawn on the engine, what its presses send, and `update`, which gives the store the
 * state `dress` makes of the one it holds.
 */
async function drawn(
  handed: boolean,
  on?: typeof OPENED,
  fields?: Partial<Turn>,
  dress: (state: ClawtrateState) => ClawtrateState = (state) => state,
) {
  let state = dress(stateWith(handed, on, fields));
  const transcript = state.transcripts[KEY]!;
  const row = endingRows(transcript.runs[0]!, transcript, "Ada", true, [], "Garden Mac").find(
    (each): each is TurnErrorRow => each.kind === "turn-error",
  )!;
  const sent: BridgeCommand[] = [];
  const listeners = new Set<() => void>();
  runtime.mockReturnValue({
    client: {
      store: {
        get: () => state,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    send: async (command: BridgeCommand) => {
      sent.push(command);
    },
    redact: (text: string) => text,
    engine: true,
  });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(TurnError, {
          row,
          env: { taskKey: KEY, botId: "ada", bot: "Ada", opened: OPENED },
          onToggle() {},
        }),
      ),
    );
  });
  const press = (id: string) =>
    act(async () =>
      view!.root
        .find((node) => typeof node.type === "string" && node.props.testID === id)
        .props.onPress({ nativeEvent: {} }),
    );
  const update = (next: (state: ClawtrateState) => ClawtrateState) =>
    act(async () => {
      state = next(state);
      for (const listener of listeners) listener();
    });
  return { sent, press, update };
}

/** The testIDs drawn, in order, of those that are host nodes. */
const drawnIds = () =>
  view!.root
    .findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string")
    .map((node) => node.props.testID as string);
const textOf = (id: string) =>
  view!.root.find((node) => typeof node.type === "string" && node.props.testID === id).props
    .children as string;

describe("a failed turn's card on the engine, on iPhone: its presses", () => {
  it("Try again sends the message the engine handed on again, by its id", async () => {
    const { sent, press } = await drawn(true);
    await press("turn-error-retry");
    expect(sent).toEqual([{ type: "sendAgain", key: KEY, messageId: "m1" }]);
  });

  it("Try again sends a message that never ran again on the engine it is on now", async () => {
    const { sent, press } = await drawn(false);
    await press("turn-error-retry");
    expect(sent).toEqual([{ type: "retryNotRun", key: KEY, runId: "u1", stamp: OPENED }]);
  });

  it("Dismiss of a message that never ran is held to the engine the chat was opened on", async () => {
    const { sent, press } = await drawn(false);
    await press("turn-error-dismiss");
    expect(sent).toEqual([{ type: "dismissNotRun", key: KEY, runId: "u1", stamp: OPENED }]);
  });

  it("Dismiss stays held to the engine the chat was opened on after the phone moved to another", async () => {
    const { sent, press } = await drawn(false, { gatewayId: "engine-2", target: 2 });
    await press("turn-error-dismiss");
    expect(sent).toEqual([{ type: "dismissNotRun", key: KEY, runId: "u1", stamp: OPENED }]);
  });

  it("Dismiss of a turn the engine handed on removes nothing", async () => {
    const { sent, press } = await drawn(true);
    await press("turn-error-dismiss");
    expect(sent).toEqual([]);
  });
});

describe("#1649: Get help on a failed turn's card, on iPhone", () => {
  it("#1649: a failed run's card offers Get help on the engine, and none on a gateway", () => {
    const transcript = stateWith(true).transcripts[KEY]!;
    const card = (on?: string) =>
      endingRows(transcript.runs[0]!, transcript, "Ada", true, [], on).find(
        (each): each is TurnErrorRow => each.kind === "turn-error",
      );
    expect(card("Garden Mac")?.help).toBe(true);
    expect(card(undefined)?.help).toBe(false);
  });
});

describe("#5236: a usage limit's reset on a failed turn's card, on iPhone", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("#5236: says the reported reset time while it is ahead, and nothing once it passed or with none", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const now = new Date(2026, 11, 24, 15, 0).getTime();
    vi.setSystemTime(now);
    const reset = () =>
      view!.root
        .findAll(
          (node) => typeof node.type === "string" && node.props.testID === "turn-error-reset",
        )
        .map((node) => node.props.children as string);
    const limited = (resetsAt: number | null) =>
      drawn(true, undefined, { failureKind: "usage-limit", resetsAt });

    const at = now + 80 * 60_000;
    await limited(at);
    expect(reset()).toEqual([RUNS_ON_WORDS.reportedReset(untilWords(at, now))]);
    // The card wakes as the reset comes, and says it no more.
    await act(async () => {
      vi.advanceTimersByTime(80 * 60_000);
    });
    expect(reset()).toEqual([]);

    await act(async () => view?.unmount());
    await limited(now - 60_000);
    expect(reset()).toEqual([]);
    await act(async () => view?.unmount());
    await limited(null);
    expect(reset()).toEqual([]);
  });
});

describe("#5230: a program missing or signed out on another computer, on iPhone", () => {
  const ids = () =>
    view!.root
      .findAll(
        (node) =>
          typeof node.type === "string" &&
          ["turn-error-retry", "turn-error-help"].includes(node.props.testID as string),
      )
      .map((node) => node.props.testID as string);

  it("#5230: the card offers only Try again, as its main button, and no Get help; on the engine's own computer it stays as it was", async () => {
    for (const failureKind of ["not-found", "not-signed-in"] as const) {
      const card = (worksOn?: string) => {
        const transcript = stateWith(true, OPENED, {
          failureKind,
          failureMessage: "codex: command not found",
          ...(worksOn !== undefined && { worksOn }),
        }).transcripts[KEY]!;
        return endingRows(transcript.runs[0]!, transcript, "Ada", true, [], "Garden Mac").find(
          (each): each is TurnErrorRow => each.kind === "turn-error",
        );
      };
      expect(card("shed-mini")).toMatchObject({
        tryAgain: "offered",
        tryAgainLeads: true,
        help: false,
      });
      expect(card()).toMatchObject({ tryAgain: "offered", tryAgainLeads: false, help: true });

      await drawn(true, undefined, { failureKind, worksOn: "shed-mini" });
      expect(ids()).toEqual(["turn-error-retry"]);
      await act(async () => view?.unmount());
      await drawn(true, undefined, { failureKind });
      expect(ids()).toEqual(["turn-error-retry", "turn-error-help"]);
      await act(async () => view?.unmount());
    }
  });
});

describe("#5230: the computer a program was missing or signed out on, on iPhone", () => {
  const SHED = { id: "shed-mini", name: "Shed mini", connected: true, lastSeenAt: 1 };
  /** The card's reason, as the chat's rows say it on the engine's computer "Garden Mac". */
  const reason = (
    failureKind: "not-found" | "not-signed-in",
    worksOn?: string,
    machines = [SHED],
  ) => {
    const transcript = stateWith(true, OPENED, {
      failureKind,
      failureMessage: "codex: command not found",
      ...(worksOn !== undefined && { worksOn }),
    }).transcripts[KEY]!;
    const task = {
      key: KEY,
      botId: "ada",
      sessionId: null,
      title: "Plan",
      preview: null,
      updatedAt: null,
      status: "idle" as const,
      unread: false,
    };
    const link = { connected: true, closed: false };
    return chatRows(task, transcript, "Ada", 0, link, undefined, {
      writes: true,
      on: "Garden Mac",
      machines,
    }).find((row): row is TurnErrorRow => row.kind === "turn-error")?.reason;
  };

  it("#5230: a run on another computer names that one, or the other computer once it's gone from the list", () => {
    expect(reason("not-found", "shed-mini")).toBe("The agent program isn't on Shed mini.");
    expect(reason("not-signed-in", "shed-mini")).toBe(
      "The agent program isn't signed in on Shed mini.",
    );
    expect(reason("not-found", "shed-mini", [])).toBe(
      "The agent program isn't on the other computer.",
    );
  });

  it("#5230: a run on the engine's own computer still names that one", () => {
    expect(reason("not-found")).toBe("The agent program isn't on Garden Mac.");
    expect(reason("not-signed-in")).toBe("The agent program isn't signed in on Garden Mac.");
  });
});

describe("#5258: the used-up card, on iPhone", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const NOW = new Date(2026, 11, 24, 15, 0).getTime();
  const UNTIL = NOW + 80 * 60_000;
  const plan = (id: string, label: string | null, out?: GatewayAccount["out"]) =>
    ({
      id: `claude:${id}`,
      provider: "claude",
      label,
      status: "ok",
      kind: "subscription",
      subscription: id,
      ...(out && { out }),
    }) as GatewayAccount;
  /** Ada on `runsOn`, with Claude's own and Work, used up as `out` says (none: not used up). */
  const subscriptions =
    (out?: GatewayAccount["out"], runsOn = "work") =>
    (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canManage: true },
      accounts: {
        ...state.accounts,
        status: "ready",
        readOn: { ...OPENED, connectedAt: 5 },
        accounts: [plan("claude", null), plan("work", "Work", out)],
        bindings: [
          {
            botId: "ada",
            provider: "claude",
            account: `claude:${runsOn}`,
            model: "opus",
            effort: "high",
          } as BotBinding,
        ],
      },
    });
  const limited = (subscriptionId: string | undefined, resetsAt: number | null = UNTIL) =>
    ({
      failureKind: "usage-limit",
      resetsAt,
      ...(subscriptionId !== undefined && { subscriptionId }),
    }) as Partial<Turn>;
  const WORK = "Your Claude plan\u00a0·\u00a0Work";
  const OWN = "your Claude plan\u00a0·\u00a0Default";

  it("#5258: a run its named subscription's limit stopped says which one is used up and until when, in the Mac's words, and not the turn's own limit line", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    await drawn(true, undefined, limited("work"), subscriptions({ until: UNTIL }));
    expect(textOf("turn-error-title")).toBe(RUNS_ON_WORDS.usedUp(WORK, untilWords(UNTIL, NOW)));
    expect(drawnIds()).not.toContain("turn-error-reason");
    expect(drawnIds()).not.toContain("turn-error-reset");
    // The card stands until the reset; then it is the failed turn's card again.
    await act(async () => {
      vi.advanceTimersByTime(80 * 60_000);
    });
    expect(textOf("turn-error-reason")).toBe(RUNS_ON_WORDS.turnUsageLimit);
    await act(async () => view?.unmount());

    await drawn(true, undefined, limited("work", null), subscriptions({ until: null }));
    expect(textOf("turn-error-title")).toBe(RUNS_ON_WORDS.usedUpForNow(WORK));
  });

  it("#5258: Move sends the Mac's move to another of the agent's subscriptions, keeping the bot's model and effort; once moved, the card says so and offers Try again", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const { sent, press, update } = await drawn(
      true,
      undefined,
      limited("work"),
      subscriptions({ until: UNTIL }),
    );
    expect(drawnIds()).not.toContain("turn-error-retry");
    expect(
      view!.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "turn-error-move",
      ).props.accessibilityLabel,
    ).toBe(RUNS_ON_WORDS.moveTo(OWN));
    await press("turn-error-move");
    expect(sent).toEqual([
      {
        type: "changeBotAccount",
        botId: "ada",
        account: "claude:claude",
        provider: "claude",
        model: "opus",
        effort: "high",
        stamp: OPENED,
      },
    ]);
    // The engine moved Ada.
    await update(subscriptions({ until: UNTIL }, "claude"));
    expect(textOf("turn-error-title")).toBe(RUNS_ON_WORDS.nowRunsOn("Ada", OWN));
    expect(drawnIds()).toContain("turn-error-retry");
    expect(drawnIds()).not.toContain("turn-error-move");
  });

  it("#9372: Move on a used-up plan says it ends the other chats' messages that wait to be tried again, and not this chat's", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const waits = (keys: (state: ClawtrateState) => string[]) => (state: ClawtrateState) => ({
      ...subscriptions({ until: UNTIL })(state),
      tasksByBot: {
        ada: keys(state).map((key) => ({ key, waitsForReset: true }) as Task),
      },
    });
    const here = (state: ClawtrateState) => Object.keys(state.transcripts);
    await drawn(
      true,
      undefined,
      limited("work"),
      waits((state) => [...here(state), "other"]),
    );
    expect(textOf("turn-error-move-ends")).toBe(
      "Another chat has a message waiting to be tried again. It won't be tried after this change.",
    );
    await act(async () => view?.unmount());
    await drawn(true, undefined, limited("work"), waits(here));
    expect(drawnIds()).not.toContain("turn-error-move-ends");
  });

  it("#8891: Move to a plan that doesn't list the bot's model says which one it uses there, and sends that one", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const row = (id: string, name: string): CatalogModel => ({
      ...{ provider: "claude", id, name, available: true },
      ...{ levels: ["low", "medium"], defaultLevel: "medium" },
    });
    const onlyWork = (state: ClawtrateState): ClawtrateState => {
      const next = subscriptions({ until: UNTIL })(state);
      const { accounts } = next;
      const sonnet = row("sonnet", "Sonnet");
      const lists = accounts.accounts.map((each) =>
        each.subscription === "work" ? { ...each, models: [sonnet, row("opus", "Opus")] } : each,
      );
      return { ...next, accounts: { ...accounts, accounts: lists, models: [sonnet] } };
    };
    const { sent, press } = await drawn(true, undefined, limited("work"), onlyWork);
    expect(textOf("turn-error-move-model")).toBe(
      "Your Claude plan\u00a0·\u00a0Default doesn't list Opus, so Ada will use Sonnet there.",
    );
    await press("turn-error-move");
    expect(sent).toEqual([
      expect.objectContaining({ account: "claude:claude", model: "sonnet", effort: "medium" }),
    ]);
  });

  it("#5258: the used-up card is a plain card, with no triangle and no red, before and after Move; a run that names no subscription keeps the failed turn's card", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const { c } = themeFor("dark");
    const look = () => ({
      fill: view!.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "turn-error",
      ).props.style.backgroundColor as string,
      triangles: view!.root.findAllByType(WarnIcon).length,
    });
    const { press, update } = await drawn(
      true,
      undefined,
      limited("work"),
      subscriptions({ until: UNTIL }),
    );
    expect(look()).toEqual({ fill: c["bg-inset"], triangles: 0 });
    await press("turn-error-move");
    await update(subscriptions({ until: UNTIL }, "claude"));
    expect(look()).toEqual({ fill: c["bg-inset"], triangles: 0 });
    await act(async () => view?.unmount());

    await drawn(true, undefined, limited(undefined), subscriptions({ until: UNTIL }));
    expect(look()).toEqual({ fill: c["danger-soft"], triangles: 1 });
  });

  it("#5258: a run that names no subscription keeps the turn's limit line and its reset time, with no move; a named one the card no longer takes says no reset time", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    await drawn(true, undefined, limited(undefined), subscriptions({ until: UNTIL }));
    expect(textOf("turn-error-reason")).toBe(RUNS_ON_WORDS.turnUsageLimit);
    expect(textOf("turn-error-reset")).toBe(RUNS_ON_WORDS.reportedReset(untilWords(UNTIL, NOW)));
    expect(drawnIds()).not.toContain("turn-error-move");
    await act(async () => view?.unmount());

    // Work is no longer used up.
    await drawn(true, undefined, limited("work"), subscriptions());
    expect(textOf("turn-error-reason")).toBe(RUNS_ON_WORDS.turnUsageLimit);
    expect(drawnIds()).not.toContain("turn-error-reset");
    expect(drawnIds()).not.toContain("turn-error-move");
  });

  it("#5740: OpenCode's free models used up say so by OpenCode's name, until when or for now, beside Try again at the reset", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    /** Ada on OpenCode's own, which has only its free models, used up as `out` says. */
    const openCode =
      (out: GatewayAccount["out"]) =>
      (state: ClawtrateState): ClawtrateState => ({
        ...state,
        connection: { ...state.connection, canManage: true, sendsAtReset: true },
        accounts: {
          ...state.accounts,
          status: "ready",
          readOn: { ...OPENED, connectedAt: 5 },
          accounts: [
            {
              id: "opencode:opencode",
              provider: "opencode",
              label: null,
              status: "unknown",
              kind: "subscription",
              subscription: "opencode",
              out,
            } as GatewayAccount,
          ],
          bindings: [
            { botId: "ada", provider: "opencode", account: "opencode:opencode" } as BotBinding,
          ],
        },
      });
    const free = (resetsAt: number | null) =>
      ({ ...limited("opencode", resetsAt), failureChoice: "free-models" }) as Partial<Turn>;
    await drawn(true, undefined, free(UNTIL), openCode({ until: UNTIL }));
    expect(textOf("turn-error-title")).toBe(
      `OpenCode's free models are used up until ${untilWords(UNTIL, NOW)}.`,
    );
    expect(drawnIds()).toContain("turn-error-try-at-reset");
    await act(async () => view?.unmount());

    await drawn(true, undefined, free(null), openCode({ until: null }));
    expect(textOf("turn-error-title")).toBe("OpenCode's free models are used up for now.");
  });

  describe("#5516: the message again at the reset, on iPhone", () => {
    const AT = untilWords(UNTIL, NOW);
    /** As `subscriptions`, Work used up, on an engine that holds a message to its plan's reset. */
    const holds =
      (more: Partial<ClawtrateState["connection"]> = {}) =>
      (state: ClawtrateState): ClawtrateState => {
        const dressed = subscriptions({ until: UNTIL })(state);
        return { ...dressed, connection: { ...dressed.connection, sendsAtReset: true, ...more } };
      };
    const retry = (state: "scheduled" | "queued") =>
      ({ retry: { at: UNTIL, subscriptionId: "work", state } }) as Partial<Turn>;
    const props = (id: string) =>
      view!.root.find((node) => typeof node.type === "string" && node.props.testID === id).props;

    it("#5516: the used-up card offers Try again at the reset where the engine holds the wait and the person may send, and sends the engine's sendAtReset; elsewhere it isn't offered", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(NOW);
      const { sent, press } = await drawn(true, undefined, limited("work"), holds());
      expect(props("turn-error-try-at-reset").accessibilityLabel).toBe(RUNS_ON_WORDS.tryAt(AT));
      await press("turn-error-try-at-reset");
      expect(sent).toEqual([{ type: "sendAtReset", key: KEY, runId: "u1" }]);
      const later = (state: ClawtrateState): ClawtrateState => {
        const dressed = holds()(state);
        const transcript = dressed.transcripts[KEY]!;
        const runs = [...transcript.runs, { ...transcript.runs[0]!, id: "u2" }];
        return { ...dressed, transcripts: { [KEY]: { ...transcript, runs } } };
      };
      const refused = (state: ClawtrateState): ClawtrateState => {
        const dressed = holds()(state);
        const transcript = dressed.transcripts[KEY]!;
        const asked = transcript.runs[0]!.anchorItemId;
        const items = transcript.items.map((item) =>
          item.id === asked ? { ...item, notAtReset: true as const } : item,
        );
        expect(items).not.toEqual(transcript.items);
        return { ...dressed, transcripts: { [KEY]: { ...transcript, items } } };
      };
      // An engine that can't hold it, a person who may not send, a run the chat has gone past, a
      // message the engine says it would refuse (#8812), and a run that names no subscription, which
      // has no used-up card.
      for (const [fields, dress] of [
        [limited("work"), subscriptions({ until: UNTIL })],
        [limited("work"), holds({ canOperate: false })],
        [limited("work"), later],
        [limited("work"), refused],
        [limited(undefined), holds()],
      ] as const) {
        await act(async () => view?.unmount());
        await drawn(true, undefined, fields, dress);
        expect(drawnIds()).not.toContain("turn-error-try-at-reset");
      }
    });

    it("#5516: a message that waits for the reset says Trying again at, with Cancel, which sends the engine's cancel, and offers no Try again at the reset", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(NOW);
      const { sent, press } = await drawn(
        true,
        undefined,
        { ...limited("work"), ...retry("scheduled") },
        holds(),
      );
      expect(textOf("turn-error-waits")).toBe(RUNS_ON_WORDS.tryingAt(AT));
      expect(props("turn-error-cancel-at-reset").accessibilityLabel).toBe("Cancel");
      expect(drawnIds()).not.toContain("turn-error-try-at-reset");
      await press("turn-error-cancel-at-reset");
      expect(sent).toEqual([{ type: "sendAtReset", key: KEY, runId: "u1", cancel: true }]);
    });

    it("#5516: once the message went again at the reset, the card gives way to Tried again at", () => {
      const state = holds()(
        stateWith(true, undefined, { ...limited("work"), ...retry("queued"), endedAt: NOW }),
      );
      const transcript = state.transcripts[KEY]!;
      const rows = endingRows(transcript.runs[0]!, transcript, "Ada", true, [], "Garden Mac");
      expect(rows.map((row) => row.kind)).not.toContain("turn-error");
      expect(rows.find((row) => row.kind === "ending")).toMatchObject({
        text: RUNS_ON_WORDS.triedAt(AT),
      });
    });

    /** Its wait ended at the reset, unsent, `why` as the engine says; the card drawn after it. */
    const unsent = async (why: "missed" | "not-runnable" | "folder") => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(UNTIL + 60_000);
      const ended = {
        retry: { at: UNTIL, subscriptionId: "work", state: "cancelled", why },
        endedAt: NOW,
      } as Partial<Turn>;
      await drawn(
        true,
        undefined,
        { ...limited("work"), ...ended },
        holds({ computer: "Garden Mac" }),
      );
    };

    it("#5516: a wait the engine missed says Not tried again, the computer was away, in the Mac's words, with no Try again at the reset", async () => {
      await unsent("missed");
      expect(textOf("turn-error-not-tried-at-reset")).toBe(
        RUNS_ON_WORDS.notTriedAt(AT, "Garden Mac was away"),
      );
      expect(drawnIds()).not.toContain("turn-error-try-at-reset");
      expect(drawnIds()).not.toContain("turn-error-waits");
    });

    it("#5516: a wait whose bot couldn't run, or whose folder was gone, says Not tried again, the bot couldn't run, in the Mac's words", async () => {
      for (const why of ["not-runnable", "folder"] as const) {
        await act(async () => view?.unmount());
        await unsent(why);
        expect(textOf("turn-error-not-tried-at-reset")).toBe(
          RUNS_ON_WORDS.notTriedAt(AT, "Ada couldn't run"),
        );
        expect(drawnIds()).not.toContain("turn-error-try-at-reset");
      }
    });
  });
});

describe("#8692: a run stopped before its bot had the message, on iPhone", () => {
  const NEVER = "Stopped before it reached the bot.";
  const STOPPED = { status: "stopped", failureKind: null, failureMessage: null } as Partial<Turn>;
  /** The chat with that run, its message `asked` as well. */
  const early = (handed = false, asked: object = {}, more: object = {}) => {
    const state = stateWith(handed, OPENED, { ...STOPPED, stopRequested: true, startedAt: null });
    const { items, runs, ...rest } = state.transcripts[KEY]!;
    const transcript = {
      ...rest,
      items: items.map((item) => ({ ...item, ...asked })),
      runs: runs.map((run) => ({ ...run, ...more })),
    };
    return { ...state, transcripts: { [KEY]: transcript } } as ClawtrateState;
  };
  const noteOf = (state: ClawtrateState, writes = true) => {
    const transcript = state.transcripts[KEY]!;
    return endingRows(transcript.runs[0]!, transcript, "Ada", writes, [], "Garden Mac").find(
      (row): row is StopNoteRow => row.kind === "ending",
    )!;
  };
  const drawn = async (state: ClawtrateState, send: (command: BridgeCommand) => Promise<void>) => {
    runtime.mockReturnValue({
      client: { store: { get: () => state, subscribe: () => () => {} } },
      ...{ send, redact: (text: string) => text, engine: true },
    });
    const env = { taskKey: KEY, botId: "ada", bot: "Ada", opened: OPENED };
    await act(async () => {
      view = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(StopNote, { row: noteOf(early()), env }),
        ),
      );
    });
    const button = view!.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "stop-note-send-again",
    );
    return () => act(async () => button.props.onPress({ nativeEvent: {} }));
  };

  it("#8692: says so and offers Send again, and one the bot had reads as before", () => {
    expect(noteOf(early())).toMatchObject({
      ...{ lead: NEVER, text: STOPPED_BEFORE_IT_REACHED, sendAgain: true },
    });
    const had = noteOf(early(true));
    expect(had.text).toBe("Stopped. Completed actions are not undone.");
    expect(had.sendAgain).toBeUndefined();
  });

  it.each([
    ["it went again", {}, { sentAgain: true }],
    ["a routine sent it", { sender: "check-in" }, {}],
    ["another bot sent it", { sender: "bot" }, {}],
    ["someone else sent it", { from: { name: "Sam" } }, {}],
    ["it came from Slack", { via: "slack" }, {}],
    ["it came from Discord", { via: "discord" }, {}],
  ])("#8692: offers nothing once or where %s", (_, asked, more) => {
    const note = noteOf(early(false, asked, more));
    expect(note.text).toBe(NEVER);
    expect(note.sendAgain).toBeUndefined();
  });

  it("#8692: offers nothing to who can't write there, or to whose messages the bot doesn't take", () => {
    expect(noteOf(early(), false)).toEqual(withoutSendAgain(noteOf(early())));
    const [row] = withTeam([noteOf(early())], { cantChat: true });
    expect(row).toEqual(withoutSendAgain(noteOf(early())));
    expect(row).toMatchObject({ text: NEVER });
    expect(row).not.toHaveProperty("sendAgain");
    expect(withTeam([noteOf(early())], {})[0]).toHaveProperty("sendAgain", true);
  });

  it("#8692: a press sends the message by its id, once while it goes, and says why when refused", async () => {
    const sent: BridgeCommand[] = [];
    const going = Promise.withResolvers<void>();
    const press = await drawn(early(), (command) => (sent.push(command), going.promise));
    await press();
    await press();
    expect(sent).toEqual([{ type: "sendAgain", key: KEY, messageId: "m1" }]);
    await act(async () => going.reject(new Error("That file is gone.")));
    expect(textOf("stop-note-refused")).toBe("Couldn't send it again: That file is gone.");
    await press();
    expect(sent).toHaveLength(2);
  });

  it.each([
    [
      "the computer's chats are still coming",
      { discovery: { status: "loading", tasksRead: null } },
      "Waiting for Garden Mac. Your words stay here.",
    ],
    [
      "it is on another computer now",
      { connection: { gatewayId: "engine-2" } },
      "This chat is from another computer. Go back and open the task again to send there.",
    ],
    [
      "this phone may no longer send there",
      { connection: { canOperate: false } },
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    ],
  ])(
    "#8692: a press sends nothing while %s, and says why",
    async (_, now: { connection?: object; discovery?: object }, words) => {
      const sent: BridgeCommand[] = [];
      const state = early();
      const connection = { ...state.connection, computer: "Garden Mac", ...now.connection };
      const discovery = { ...state.discovery, ...now.discovery };
      const press = await drawn({ ...state, connection, discovery }, async (command) => {
        sent.push(command);
      });
      await press();
      expect(sent).toEqual([]);
      expect(textOf("stop-note-refused")).toBe(words);
    },
  );

  it("#8692: a press that lands as the app leaves the screen sends nothing", async () => {
    const sent: BridgeCommand[] = [];
    const press = await drawn(early(), async (command) => {
      sent.push(command);
    });
    onTestFinished(() => void (AppState.currentState = "active"));
    AppState.currentState = "background";
    await press();
    expect(sent).toEqual([]);
    AppState.currentState = "active";
    await press();
    expect(sent).toHaveLength(1);
  });

  it("#8692: a press sends nothing once another device sent it", async () => {
    const sent: BridgeCommand[] = [];
    const press = await drawn(early(false, {}, { sentAgain: true }), async (command) => {
      sent.push(command);
    });
    await press();
    expect(sent).toEqual([]);
  });
});
