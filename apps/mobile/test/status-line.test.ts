// The status line on iPhone while a bot works (#55): rendered, the real chat over a real engine in
// this process, its agent's turn going on one step at a time as the test says
// (fixtures/engine-chat.ts); and the line alone, with the app's state, Reduce Motion and the native
// thread's loops in the test's hands. The avatar is a host element that keeps its props. Every
// name and text is invented.

import {
  activeRun,
  emptyActivity,
  newRun,
  type Bot,
  type Run,
  type Task,
  type Transcript,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { statusLineFor } from "../../../packages/ui/src/live.ts";
import {
  chatScreen,
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { deferred, sleep, until } from "./fixtures/waits.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { RunActivity } from "../src/components/RunActivity.tsx";
import { StatusLine, useRunAnnouncement } from "../src/components/StatusLine.tsx";
import { StateMark } from "../src/components/StateMark.tsx";
import { useInFront } from "../src/components/motion.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { endingRows } from "../src/presentation/endings.ts";
import { summarize } from "../src/presentation/summary.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { LIGHT } from "../src/theme/tokens.ts";
import { runningWords, type Link, type RunningLine } from "../src/transcript.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  /** The app's state as iOS reports it, and who listens for its changes. */
  app: "active",
  appListeners: new Set<(state: string) => void>(),
  /** Reduce Motion, who listens for its changes, and an answer to a read of it held back. */
  reduce: false,
  reduceListeners: new Set<(on: boolean) => void>(),
  reduceRead: null as Promise<boolean> | null,
  /** The views drawn, by the handle iOS gives each, and where VoiceOver was sent. */
  views: new Map<number, { props: Record<string, unknown> }>(),
  focused: [] as number[],
  /** The UI thread's loops running now. */
  loops: 0,
  scrolledTo: [] as Array<{ y: number; animated: boolean }>,
  /** How many times the chat scrolled to its end. */
  toEnd: 0,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: {
      get currentState() {
        return native.app;
      },
      addEventListener: (_: string, listener: (state: string) => void) => {
        native.appListeners.add(listener);
        return { remove: () => native.appListeners.delete(listener) };
      },
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: (_: string, listener: (on: boolean) => void) => {
        native.reduceListeners.add(listener);
        return { remove: () => native.reduceListeners.delete(listener) };
      },
      isReduceMotionEnabled: async () => native.reduceRead ?? native.reduce,
      setAccessibilityFocus: (node: number) => native.focused.push(node),
    },
    findNodeHandle: (view: { handle?: number } | null) => view?.handle ?? null,
    Easing: motion.Easing,
    Animated: {
      ...motion.Animated,
      View: "Animated.View",
    },
  };
});
vi.mock("react-native-reanimated", async (load) => ({
  ...(await load()),
  withRepeat: (animation: number) => {
    native.loops += 1;
    return animation;
  },
  cancelAnimation: () => (native.loops -= 1),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The gateway's read mark has tests of its own (access.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.app = "active";
  native.appListeners.clear();
  native.reduce = false;
  native.reduceListeners.clear();
  native.reduceRead = null;
  native.views.clear();
  native.focused = [];
  native.loops = 0;
  native.scrolledTo = [];
  native.toEnd = 0;
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const AT = 1_800_000_000_000;
const RUN = "run-live";
const BOT: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK: Task = {
  key: "agent:otto:disk-space",
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const KEY = TASK.key;
const ASK = "Is the disk full?";
const REPLY = "It is 91% full.";
/** The bot's turn: it thinks, runs a command, says the answer and ends, stopping at each pause. */
const TURN: ScriptStep[] = [
  PAUSE,
  { type: "work", id: "c1", kind: "command", title: "du -sh /srv", status: "running" },
  PAUSE,
  { type: "work", id: "c1", kind: "command", title: "du -sh /srv", status: "completed" },
  { type: "say", pieces: [REPLY] },
  PAUSE,
];
/** The turn's action `id` is shown, with `status` when given. */
const ran = (id: string, status?: string) => (transcript: Transcript) =>
  transcript.runs
    .at(-1)
    ?.steps.some(
      (each) => each.toolCallId === id && (status === undefined || each.status === status),
    ) === true;
/** The turn's reply says `text`, live or as its message. */
const said = (text: string) => (transcript: Transcript) =>
  transcript.runs.at(-1)?.text === text ||
  transcript.items.some(
    (item) =>
      item.role === "assistant" &&
      item.blocks.some((block) => block.kind === "text" && block.text === text),
  );
/** The turn ended. */
const ended = (transcript: Transcript) => transcript.runs.at(-1)?.state === "completed";
/** An earlier turn, answered whole, so the chat has something to scroll. */
const EARLIER: ScriptStep[] = [{ type: "say", pieces: ["Hi."] }];

const createNodeMock = (element: ReactElement) => {
  if (element.type === "View" || element.type === "Pressable") {
    const handle = native.views.size + 1;
    native.views.set(handle, element as { props: Record<string, unknown> });
    return { handle };
  }
  return element.type === "ScrollView"
    ? {
        scrollTo: (to: { y: number; animated: boolean }) => native.scrolledTo.push(to),
        scrollToEnd: () => (native.toEnd += 1),
      }
    : null;
};

const isHost = (node: ReactTestInstance) => typeof node.type === "string";
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
/** The avatar the line draws, with the props it was given. */
const avatarOf = (renderer: ReactTestRenderer) =>
  one(renderer, "running").findByType("Avatar" as never);
const layout = (y: number, height: number, width = 390) => ({
  nativeEvent: { layout: { x: 0, y, width, height } },
});
/** The nearest host element above `node` that reports its layout. */
function laidOutAbove(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && !(isHost(at) && typeof at.props.onLayout === "function")) at = at.parent;
  if (!at) throw new Error("nothing above reports its layout");
  return at;
}

/**
 * The chat open on an engine's task, its bot named by the engine or drawn as `bot`, its agent
 * playing `turn` for your message. With `start`, the message has gone and its turn waits at its
 * first pause: the bot thinks.
 */
async function opened(
  options: { turn?: ScriptStep[]; start?: boolean; bot?: Bot; earlier?: boolean } = {},
) {
  const pace = paced();
  const turns = [options.turn ?? TURN];
  const chat = await engineChat(options.earlier ? [EARLIER, ...turns] : turns, {
    agent: { clock: pace.clock },
  });
  const transcript = () => chat.me.client.state.transcripts[chat.key]!;
  const send = (text: string) =>
    chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text,
      mode: "auto",
      attachmentIds: [],
    });
  if (options.earlier) {
    await send("Hello");
    await until(() => transcript().runs[0]?.state === "completed");
  }
  const secrets = createSecrets();
  const runtime = chat.runtime({ redact: secrets.redact });
  const screen = chatScreen(chat, {
    now: AT + 600_000,
    ...(options.bot ? { bot: options.bot } : {}),
  });
  /** Another chat on the same task, opened now. */
  const draw = () => drawOver(chat, screen, { runtime, createNodeMock });
  const renderer = await draw();
  /** Your message goes through the session, and its turn waits at its first pause. */
  const start = () =>
    act(async () => {
      const runs = transcript().runs.length;
      await send(ASK);
      await until(
        () => transcript().runs.length > runs && transcript().runs.at(-1)!.state === "running",
      );
      await sleep(20);
    });
  /** The turn goes on to its next pause, or to its end, until the phone shows its last event. */
  const step = (shown: (transcript: Transcript) => boolean) =>
    act(async () => {
      await pace.next();
      await until(() => shown(transcript()));
      await sleep(20);
    });
  if (options.start !== false) await start();
  return { chat, renderer, step, start, transcript, draw, secrets };
}

/**
 * The chat 600 points tall over 3,000 of content, scrolled to `top`, with the line and each of
 * `rows` (a test id inside the row, and its top) where they say.
 */
async function lay(
  renderer: ReactTestRenderer,
  top: number,
  rows: Record<string, number> = {},
  line = 2_900,
) {
  const scroller = one(renderer, "transcript");
  const lineRow = laidOutAbove(one(renderer, "running"));
  await act(async () => {
    scroller.props.onLayout(layout(0, 600));
    scroller.props.onContentSizeChange(390, 3_000);
    for (const [id, y] of Object.entries(rows))
      laidOutAbove(one(renderer, id)).props.onLayout(layout(60 + y, 60));
    lineRow.props.onLayout(layout(60 + line, 44));
    scroller.props.onScroll({
      nativeEvent: {
        contentOffset: { x: 0, y: top },
        contentSize: { width: 390, height: 3_000 },
        layoutMeasurement: { width: 390, height: 600 },
      },
    });
  });
  await act(() => sleep(5));
}

/** A credential this device holds, long enough that a phrase shortens it. */
const CREDENTIAL = "device-token-7f3a9c2e5b8d1f4a6c0e9b7d3a5f8c1e2b4d6f8a0c";

describe("#55: the status line while a bot works", () => {
  it("F-081 F-083 F-085: right after the press, before the engine answers, the line says Sending once, then Thinking in its place once the run shows, with the bot's avatar thinking", async () => {
    const { chat, renderer, transcript } = await opened({ start: false });
    expect(all(renderer, "running")).toHaveLength(0);
    chat.held.hold();
    await act(async () => one(renderer, "composer-field").props.onChangeText(ASK));
    await act(async () => one(renderer, "send").props.onPress({ nativeEvent: {} }));
    // Nothing from the engine yet: no run, and your message on its way.
    await act(() => until(() => chat.sent("message.send").length === 1));
    expect(transcript().runs).toEqual([]);
    expect(one(renderer, "outgoing-waiting").props.accessibilityLabel).toBe(`${ASK}, Sending`);
    expect(textOf(one(renderer, "running-text"))).toBe("Sending");
    // It says what the app knows, and nothing of the bot.
    expect(one(renderer, "running").props.accessibilityLabel).toBe("Sending");
    await act(() => chat.held.release());
    // The engine's run of the message, its turn waiting at its first pause: nothing said yet.
    await act(() => until(() => transcript().runs[0]?.state === "running"));
    expect(transcript().runs[0]!.steps).toEqual([]);
    expect(transcript().runs[0]!.text).toBe("");
    expect(textOf(one(renderer, "running-text"))).toBe("Thinking");
    expect(avatarOf(renderer).props).toMatchObject({ bot: BOT, size: 28, state: "thinking" });
    expect(one(renderer, "running").props.accessibilityLabel).toBe("Otto, thinking.");
    expect(chat.sent("message.send")).toHaveLength(1);
  });

  it("F-082 F-086 F-089: an action's running words replace Thinking with the avatar working, as the desktop says them; the line stays while bubbles and cards arrive, and leaves only as the run ends", async () => {
    const { renderer, step, transcript } = await opened();
    const desktop = () => {
      const t = transcript();
      return statusLineFor(activeRun(t)!, t, { connected: true, interactive: true }).phrase;
    };
    expect(textOf(one(renderer, "running-text"))).toBe("Thinking");
    await step(ran("c1", "running"));
    expect(textOf(one(renderer, "running-text"))).toBe(desktop());
    expect(desktop()).not.toBe("Thinking");
    expect(avatarOf(renderer).props.state).toBe("working");
    await step((t) => ran("c1", "done")(t) && said(REPLY)(t));
    // A bubble came, and the card's command ended: the line stays, at the end.
    expect(all(renderer, "running")).toHaveLength(1);
    expect(all(renderer, "turn-bot").length).toBeGreaterThan(0);
    await step(ended);
    await act(async () => until(() => activeRun(transcript()) === undefined));
    expect(all(renderer, "running")).toHaveLength(0);
  });

  it("F-084: in the chat, the line moves only while it is on screen", async () => {
    const { renderer } = await opened();
    // Laid out below the view: still.
    await lay(renderer, 0);
    expect(avatarOf(renderer).props.animate).toBe(false);
    // Scrolled to it: it moves.
    await lay(renderer, 2_400);
    expect(avatarOf(renderer).props.animate).toBe(true);
    // Scrolled away: still again.
    await lay(renderer, 1_000);
    expect(avatarOf(renderer).props.animate).toBe(false);
  });

  it("F-087 F-662: the status button opens the actions in place and keeps VoiceOver focus", async () => {
    const { renderer, step } = await opened();
    expect(one(renderer, "running").props.accessibilityRole).toBeUndefined();
    await step(ran("c1", "running"));
    const line = () => one(renderer, "running");
    expect(line().props.accessibilityRole).toBe("button");
    expect(line().props.accessibilityLabel).toMatch(/^Otto, working: .+\.$/);
    expect(line().props.accessibilityState).toEqual({ expanded: false });
    expect(all(renderer, "action-line")).toHaveLength(0);
    native.scrolledTo = [];
    await act(async () => line().props.onPress({ nativeEvent: {} }));
    expect(line().props.accessibilityState).toEqual({ expanded: true });
    expect(all(renderer, "action-line")).toHaveLength(1);
    expect(all(renderer, "action-body")).toHaveLength(0);
    expect(native.scrolledTo).toEqual([]);
    expect(native.focused).toEqual([]);
    await act(async () => line().props.onPress({ nativeEvent: {} }));
    expect(line().props.accessibilityState).toEqual({ expanded: false });
    expect(all(renderer, "action-line")).toHaveLength(0);
  });

  it("scrubs a credential from the phrase before it shortens it, and from the bot's name in the label and what VoiceOver hears", async () => {
    const named = { ...BOT, name: `Otto ${CREDENTIAL}` };
    const query = `quarterly numbers ${CREDENTIAL} and more words after it`;
    const { renderer, start, step, secrets } = await opened({
      start: false,
      bot: named,
      turn: [PAUSE, { type: "work", id: "s1", kind: "search", title: query }, PAUSE],
    });
    await act(async () => secrets.learn("connection", JSON.stringify({ token: CREDENTIAL })));
    await start();
    await step(ran("s1"));
    const phrase = textOf(one(renderer, "running-text"));
    expect(phrase).toMatch(/^Searching the web for /);
    const label = one(renderer, "running").props.accessibilityLabel as string;
    // Not even the credential's start, which shortening would leave.
    for (const said of [phrase, label, ...native.announced])
      expect(said.includes(CREDENTIAL.slice(0, 16))).toBe(false);
    expect(label.startsWith(`Otto ${REDACTED}, working: Searching the web for `)).toBe(true);
    expect(native.announced).toEqual([`Otto ${REDACTED} is working`]);
  });

  it("VoiceOver hears the run's lifecycle once for each change, as the desktop says it, and not for each action", async () => {
    const { renderer, step, draw } = await opened({
      turn: [
        PAUSE,
        { type: "work", id: "c1", kind: "command", title: "du -sh /srv", status: "running" },
        { type: "work", id: "c1", kind: "command", title: "du -sh /srv", status: "completed" },
        { type: "work", id: "c2", kind: "command", title: "df -h", status: "running" },
        { type: "say", pieces: ["It is full."] },
        PAUSE,
      ],
    });
    // The run started after the chat opened.
    expect(native.announced).toEqual(["Otto is working"]);
    await step((t) => ran("c2", "running")(t) && said("It is full.")(t));
    expect(native.announced).toEqual(["Otto is working"]);
    // The line is one element, by its name.
    expect(one(renderer, "running").props.accessibilityLabel).toMatch(/^Otto, working: /);
    // A chat opened on the run going on shows it, and doesn't say it.
    const other = await draw();
    expect(all(other, "running")).toHaveLength(1);
    expect(native.announced).toEqual(["Otto is working"]);
    await step(ended);
    await act(async () => until(() => native.announced.length > 1));
    await act(() => sleep(20));
    // Said once by each chat open on it.
    expect(native.announced).toEqual(["Otto is working", "Otto finished", "Otto finished"]);
  });

  it.each([
    { size: "standard", fontScale: 1, lines: 1, query: "winter travel deals in Spain" },
    { size: "accessibility", fontScale: 3.2, lines: undefined, query: "winter travel" },
  ])(
    "F-082: Jump to latest keeps its action and the live phrase at $size text size",
    async ({ fontScale, lines, query }) => {
      native.window = { width: 375, height: 667, fontScale, scale: 2 };
      const { renderer, start, step } = await opened({
        start: false,
        earlier: true,
        turn: [PAUSE, { type: "work", id: "search", kind: "search", title: query }, PAUSE],
      });
      const scroll = one(renderer, "transcript");
      await act(async () => {
        scroll.props.onLayout(layout(0, 538, 375));
        scroll.props.onContentSizeChange(375, 3000);
        scroll.props.onScrollBeginDrag();
        scroll.props.onScroll({
          nativeEvent: {
            contentOffset: { x: 0, y: 250 },
            contentSize: { width: 375, height: 3000 },
            layoutMeasurement: { width: 375, height: 538 },
          },
        });
      });
      const endCalls = native.toEnd;
      const checkButton = (words: string, name: string) => {
        const button = one(renderer, "jump-to-latest");
        expect(button.props.accessibilityRole).toBe("button");
        expect(button.props.accessibilityLabel).toBe(name);
        expect(textOf(button)).toBe(`${words} ↓`);
        const label = button.findByType("Text" as never);
        expect(label.props.numberOfLines).toBe(lines);
        expect(button.props.style).toMatchObject({ flexShrink: 1, minHeight: 44 });
        return button;
      };
      checkButton("Jump to latest", "Jump to latest");
      await start();
      await step(ran("search"));
      const phrase = textOf(one(renderer, "running-text"));
      expect(phrase).toBe(`Searching the web for "${query}"`);
      const live = checkButton(phrase, `${phrase}. Jump to latest`);
      const { left, right } = live.parent!.props.style;
      if (fontScale === 1) {
        const { maxWidth, paddingHorizontal, borderWidth } = live.props.style;
        const buttonWidth = Math.min(native.window.width - left - right, maxWidth);
        // Core Text measures this phrase and arrow at 334.7 pt in 14 pt Figtree Medium.
        expect(buttonWidth - 2 * (paddingHorizontal + borderWidth)).toBeGreaterThanOrEqual(335);
      } else {
        expect([left, right]).toEqual([8, 8]);
      }
      expect(native.toEnd).toBe(endCalls);
      expect(native.scrolledTo).toEqual([]);
      await act(async () => live.props.onPress({ nativeEvent: {} }));
      expect(native.toEnd).toBe(endCalls + 1);
    },
  );
});

describe("the status line, alone", () => {
  const LINE: RunningLine = {
    text: "Thinking",
    name: "Otto",
    tone: "live",
    state: "thinking",
    badge: null,
    shimmer: true,
    callId: null,
  };
  async function drawLine(line: RunningLine, onScreen = true) {
    const tree = (shown: RunningLine, seen: boolean) =>
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(StatusLine, { line: shown, bot: BOT, onScreen: seen }),
      );
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(tree(line, onScreen));
    });
    // The phrase reports its size.
    const phrase = laidOutAbove(one(renderer, "running-text"));
    await act(async () => phrase.props.onLayout(layout(0, 21, 240)));
    await act(() => sleep(5));
    return {
      renderer,
      redraw: (shown: RunningLine, seen = onScreen) =>
        act(async () => renderer.update(tree(shown, seen))),
    };
  }
  /** The light crosses the phrase, and the creature moves. */
  const moving = (renderer: ReactTestRenderer) => ({
    light: all(renderer, "running-light").length === 1 && native.loops === 1,
    creature: avatarOf(renderer).props.animate as boolean,
  });

  it("F-084 F-291: the light crosses the phrase and the creature moves only on screen, with the app in front and Reduce Motion off", async () => {
    const { renderer, redraw } = await drawLine(LINE);
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    // The app goes behind another: both stop.
    await act(async () => {
      native.app = "background";
      for (const listener of native.appListeners) listener("background");
    });
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => {
      native.app = "active";
      for (const listener of native.appListeners) listener("active");
    });
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    // Reduce Motion turned on: both stop.
    await act(async () => {
      for (const listener of native.reduceListeners) listener(true);
    });
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => {
      for (const listener of native.reduceListeners) listener(false);
    });
    // Off screen: both stop, and nothing listens to iOS.
    await redraw(LINE, false);
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    expect([native.appListeners.size, native.reduceListeners.size]).toEqual([0, 0]);
  });

  it("F-084 F-291: Reduce Motion turned on while the line is off screen: back on screen, nothing moves before iOS answers, nor after", async () => {
    const { renderer, redraw } = await drawLine(LINE);
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    await redraw(LINE, false);
    // Turned on in Settings meanwhile, with nothing listening.
    native.reduce = true;
    const read = deferred<boolean>();
    native.reduceRead = read.promise;
    await redraw(LINE, true);
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => read.resolve(true));
    expect(moving(renderer)).toEqual({ light: false, creature: false });
  });

  it("F-084 F-291: nothing moves with Reduce Motion on from the start, and the light only while the bot thinks or works", async () => {
    native.reduce = true;
    const still = await drawLine(LINE);
    expect(moving(still.renderer)).toEqual({ light: false, creature: false });
    native.reduce = false;
    // Waiting for you: the creature asks, the phrase has no light, in the warning colour.
    const waiting = await drawLine({
      ...LINE,
      text: "Waiting for you",
      warn: true,
      state: "waiting",
      badge: "waiting",
      shimmer: false,
    });
    expect(moving(waiting.renderer)).toEqual({ light: false, creature: true });
    expect(one(waiting.renderer, "running-text").props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: LIGHT.warn })]),
    );
    expect(all(waiting.renderer, "state-waiting")).toHaveLength(1);
  });

  it("F-084: a lost connection stops every motion, whatever the setting, and shows the blocked badge", async () => {
    const lost = await drawLine({
      ...LINE,
      text: "Reconnecting. Last seen thinking",
      tone: "lost",
      state: "blocked",
      badge: "blocked",
      shimmer: false,
    });
    expect(moving(lost.renderer)).toEqual({ light: false, creature: false });
    expect(all(lost.renderer, "state-blocked")).toHaveLength(1);
    expect(all(lost.renderer, "running-avatar-lost")).toHaveLength(1);
  });

  it("is one element for VoiceOver by the desktop's name and wraps at the largest text sizes", async () => {
    const plain = await drawLine(LINE, false);
    const line = one(plain.renderer, "running");
    expect(line.props).toMatchObject({ accessible: true, accessibilityLabel: "Otto, thinking." });
    expect(line.props.accessibilityRole).toBeUndefined();
    // No line count: the phrase wraps rather than being cut.
    expect(one(plain.renderer, "running-text").props.numberOfLines).toBeUndefined();
  });
});

describe("F-086: the state marks the line and the rows show", () => {
  it("Home's row shows the most urgent of its tasks' states, in section 4's order; a queued task is idle", () => {
    const tasks = (
      [
        "queued",
        "stopped",
        "running",
        "done-with-failures",
        "blocked",
        "failed",
        "waiting",
      ] as const
    ).map((status, i) => ({ ...TASK, key: `agent:otto:t${i}`, status, updatedAt: 10 }));
    const order = tasks.map((_, i) => summarize(tasks.slice(0, tasks.length - i), {}, null).state);
    expect(order).toEqual([
      "waiting",
      "failed",
      "blocked",
      "done-with-failures",
      "working",
      "stopped",
      null,
    ]);
  });

  it("blocked is a warning and failed a danger, so the two are told apart", async () => {
    const colour = async (state: "blocked" | "failed" | "waiting") => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            createElement(StateMark, { state }),
          ),
        );
      });
      return one(renderer, `state-${state}`).props.style.backgroundColor as string;
    };
    expect(await colour("blocked")).toBe(LIGHT.warn);
    expect(await colour("waiting")).toBe(LIGHT.warn);
    expect(await colour("failed")).toBe(LIGHT.danger);
  });
});

describe("the status line's words (section 5's order, the desktop's rule)", () => {
  const LINK = { connected: true, closed: false };
  function transcript(runs: Run[], extra: Partial<Transcript> = {}): Transcript {
    return {
      ...emptyActivity,
      linkedRuns: {},
      interSession: [],
      mcpTools: {},
      sessionKey: KEY,
      status: "ready",
      items: [],
      error: null,
      hasMore: false,
      live: null,
      loadedAt: 1,
      runs,
      ...extra,
    };
  }
  const run = (extra: Partial<Run> = {}): Run => ({
    ...newRun(RUN, { state: "running", origin: "local", bound: true }, 1),
    ...extra,
  });
  const line = (r: Run, link: Link = LINK) => runningWords(TASK, transcript([r]), "Otto", link)!;

  it("F-082 F-085: stopping, then waiting for you, then a retry, then the reported phase, then Thinking; never empty", () => {
    const waiting = { pendingCards: [{ kind: "question" as const, id: "ask_1", since: 10 }] };
    const retry = { retry: { attempt: 2, of: 5, reason: "rate_limit" } };
    const phase = { phase: "preparing workspace" };
    expect(line(run({ state: "stopping", ...waiting, ...retry }))).toMatchObject({
      text: "Stopping…",
      state: "idle",
      shimmer: false,
    });
    expect(line(run({ state: "waiting", ...waiting, ...retry }))).toMatchObject({
      text: "Waiting for you",
      state: "waiting",
      badge: "waiting",
      warn: true,
      shimmer: false,
    });
    expect(line(run({ ...retry, ...phase }))).toMatchObject({
      text: "Rate limited. Retrying, attempt 2 of 5",
      state: "thinking",
      shimmer: true,
    });
    expect(line(run(phase))).toMatchObject({ text: "Setting up the workspace", shimmer: true });
    expect(line(run())).toMatchObject({ text: "Thinking", state: "thinking", shimmer: true });
  });

  it("F-082: a lost connection says what was last seen, blocked and still, and keeps the card it brings into view", () => {
    expect(line(run(), { connected: false, closed: false })).toMatchObject({
      text: "Reconnecting. Last seen thinking",
      tone: "lost",
      state: "blocked",
      badge: "blocked",
      shimmer: false,
      callId: null,
    });
    expect(line(run(), { connected: false, closed: true }).text).toBe(
      "Disconnected. Last seen thinking",
    );
    // A running action's card stays the one the line brings into view, offline too.
    const working = run({
      steps: [
        {
          id: "tool:c1",
          kind: "tool",
          title: "exec",
          toolName: "exec",
          toolCallId: "c1",
          status: "running",
          startedAt: 1,
          endedAt: null,
          argsText: null,
          args: { command: "du -sh /srv" },
          output: null,
          result: null,
          error: null,
          approvalId: null,
          failureKind: null,
          truncated: false,
          replaceable: false,
          correction: 0,
          continuation: null,
          raw: null,
          rawSize: null,
        } as Run["steps"][number],
      ],
    });
    expect(line(working).callId).toBe("c1");
    for (const closed of [false, true])
      expect(line(working, { connected: false, closed })).toMatchObject({
        state: "blocked",
        callId: "c1",
      });
  });

  it("a confirmed end wins over an older row that says the task runs; the row speaks for a run the transcript hasn't seen", () => {
    const running = { ...TASK, status: "running" as const, updatedAt: 100 };
    const ended = (extra: Partial<Run>) =>
      transcript([run({ state: "completed", outcomeKnown: true, endedAt: 200, ...extra })]);
    // The row was read before the end the gateway confirmed.
    expect(runningWords(running, ended({}), "Otto", LINK)).toBeNull();
    expect(runningWords(running, ended({}), "Otto", { connected: false, closed: true })).toBeNull();
    // A row newer than every end speaks of a run not seen yet; so does an end nothing confirmed.
    expect(runningWords({ ...running, updatedAt: 300 }, ended({}), "Otto", LINK)?.text).toBe(
      "The gateway reports a run for Otto.",
    );
    expect(runningWords(running, ended({ outcomeKnown: false }), "Otto", LINK)?.text).toBe(
      "The gateway reports a run for Otto.",
    );
  });

  it("F-662: a task update after the run ended does not restore the working line", () => {
    const row = { ...TASK, status: "running" as const, updatedAt: 300, runStartedAt: 100 };
    const ended = transcript([run({ state: "completed", outcomeKnown: true, endedAt: 200 })]);
    expect(runningWords(row, ended, "Otto", LINK)).toBeNull();
    expect(runningWords({ ...row, runStartedAt: 250 }, ended, "Otto", LINK)?.text).toBe(
      "The gateway reports a run for Otto.",
    );
  });

  it("a task not caught up with this connection says what was last seen, blocked and still", () => {
    expect(line(run(), { connected: true, closed: false, current: false })).toMatchObject({
      text: "Catching up. Last seen thinking",
      tone: "lost",
      state: "blocked",
      shimmer: false,
    });
    expect(line(run(), { connected: true, closed: false, current: true })).toMatchObject({
      text: "Thinking",
      tone: "live",
    });
  });

  /** A chat's announcements over these transcripts, one after another. */
  async function hearing(
    first: Transcript | undefined,
    redact = (text: string) => text,
    canApprove = false,
    on?: string,
    machines?: readonly WorkMachine[],
    excerpt = redact,
  ) {
    function Hear({
      shown,
      covered = false,
    }: {
      shown: Transcript | undefined;
      covered?: boolean;
    }) {
      useRunAnnouncement("Otto", shown, redact, excerpt, covered, on, canApprove, machines);
      return null;
    }
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(Hear, { shown: first }));
    });
    return (next: Transcript | undefined, covered = false) =>
      act(async () => renderer.update(createElement(Hear, { shown: next, covered })));
  }
  const ending = (id: string, state: Run["state"], outcomeKnown = true) =>
    run({ id, state, outcomeKnown, endedAt: 200 });

  it("#1282: VoiceOver reads the failed card once before the next run in the same update", async () => {
    const hear = await hearing(
      transcript([]),
      (text) => text.replace("Otto", "[bot]"),
      false,
      undefined,
      undefined,
      (text) => text.replace("The gateway didn't say why.", "[reason]"),
    );
    await hear(transcript([run({ id: "a" })]));
    const next = () => transcript([ending("a", "failed"), run({ id: "b" })]);
    await hear(next());
    await hear(next());
    expect(native.announced).toEqual([
      "[bot] is working",
      "The gateway couldn't run an earlier message. [reason]",
      "[bot] is working",
    ]);
  });

  it("#1282: VoiceOver stays quiet for past, covered and unconfirmed failures between runs", async () => {
    const hear = await hearing(transcript([ending("past", "failed"), run({ id: "a" })]));
    const covered = transcript([ending("a", "failed"), run({ id: "b" })]);
    await hear(covered, true);
    await hear(covered);
    await hear(transcript([ending("b", "failed", false), run({ id: "c" })]));
    expect(native.announced).toEqual([]);
  });

  it("F-102: follows the run under another chat without speaking its end on return", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "covered" })]), true);
    const finished = transcript([ending("covered", "failed")]);
    await hear(finished, true);
    await hear(finished);
    expect(native.announced).toEqual([]);
    await hear(transcript([run({ id: "next" })]));
    expect(native.announced).toEqual(["Otto is working"]);
  });

  it("F-102: speaks a failure discovered by history after a confirmed finish once", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "corrected" })]));
    await hear(transcript([ending("corrected", "completed")]));
    const failed = () => transcript([ending("corrected", "failed")]);
    await hear(failed());
    await hear(failed());
    expect(native.announced).toEqual([
      "Otto is working",
      "Otto finished",
      "The gateway couldn't run an earlier message. The gateway didn't say why.",
    ]);
  });

  describe("#1649: VoiceOver names the computer a failed run was on, as its card does", () => {
    const SHED = { id: "shed-mini", name: "Shed mini", connected: true, lastSeenAt: 1 };
    /** The run's agent program wasn't found, on `worksOn` or the engine's own computer. */
    const missing = (worksOn?: string) =>
      transcript([
        run({
          id: "run-a",
          state: "failed",
          outcomeKnown: true,
          reportedStartAt: 100,
          endedAt: 200,
          error: {
            kind: "not-found",
            message: "codex: command not found",
            ...(worksOn !== undefined && { worksOn }),
          },
        }),
      ]);
    /** What VoiceOver hears as the run ends, on the engine's computer "Garden Mac". */
    async function heard(worksOn?: string) {
      const hear = await hearing(transcript([]), undefined, false, "Garden Mac", [SHED]);
      await hear(transcript([run({ id: "run-a" })]));
      await hear(missing(worksOn));
      return native.announced.at(-1);
    }
    /** The card's reason for the same end, as the chat draws it. */
    function cardReason(worksOn?: string) {
      const shown = missing(worksOn);
      return endingRows(shown.runs[0]!, shown, "Otto", false, undefined, "Garden Mac", [SHED]).find(
        (row) => row.kind === "turn-error",
      )?.reason;
    }

    it("#1649: a run on another computer is heard by that computer's name, the card's words", async () => {
      expect(cardReason("shed-mini")).toBe("The agent program isn't on Shed mini.");
      expect(await heard("shed-mini")).toContain(cardReason("shed-mini"));
    });

    it("#1649: a run on the engine's own computer is heard by its name, as before", async () => {
      expect(cardReason()).toBe("The agent program isn't on Garden Mac.");
      expect(await heard()).toContain(cardReason());
    });
  });

  it("says the end of the run it followed, by its id, and only as the gateway confirmed it", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "run-a" }), run({ id: "run-b" })]));
    expect(native.announced).toEqual(["Otto is working"]);
    // The later run ends first; the one followed goes on.
    await hear(transcript([run({ id: "run-a" }), ending("run-b", "completed")]));
    expect(native.announced).toEqual(["Otto is working"]);
    // A failure is heard in its card's words, once.
    await hear(transcript([ending("run-a", "failed"), ending("run-b", "completed")]));
    expect(native.announced).toEqual([
      "Otto is working",
      "The gateway couldn't run an earlier message. The gateway didn't say why.",
    ]);
    // An end nothing confirmed isn't said.
    native.announced = [];
    const unconfirmed = await hearing(transcript([]));
    await unconfirmed(transcript([run({ id: "run-c" })]));
    await unconfirmed(transcript([ending("run-c", "failed", false)]));
    expect(native.announced).toEqual(["Otto is working"]);
  });

  it("is in front once the app came to the front between drawing and listening, which iOS doesn't tell again", async () => {
    native.app = "background";
    const seen: boolean[] = [];
    function Front() {
      seen.push(useInFront(true));
      return null;
    }
    const listen = native.appListeners.add.bind(native.appListeners);
    vi.spyOn(native.appListeners, "add").mockImplementationOnce((listener) => {
      native.app = "active";
      return listen(listener);
    });
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(Front));
    });
    expect(seen.at(-1)).toBe(true);
    act(() => renderer.unmount());
  });

  it("says nothing for a run the history shows once it loads after a failed first read", async () => {
    const hear = await hearing({ ...transcript([]), status: "error" });
    await hear(transcript([run({ id: "run-a" })]));
    expect(native.announced).toEqual([]);
    await hear(transcript([ending("run-a", "completed")]));
    expect(native.announced).toEqual([expect.stringContaining("Otto")]);
  });

  it("says the wait in the line's words: Waiting for an answer where this phone can't answer", async () => {
    const approval = run({
      state: "waiting",
      pendingCards: [{ kind: "approval", id: "ap-1", since: 10 }],
    });
    expect(line(approval).text).toBe("Waiting for an answer");
    const hear = await hearing(transcript([]));
    await hear(transcript([approval]));
    const question = run({
      state: "waiting",
      pendingCards: [{ kind: "question", id: "ask_1", since: 10 }],
    });
    // A question it can answer here: Waiting for you, as the line says.
    await hear(transcript([question]));
    expect(line(question).text).toBe("Waiting for you");
    expect(native.announced).toEqual(["Otto is waiting for an answer", "Otto is waiting for you"]);
  });

  it("#3617: says whom the wait is for where the engine names someone else; one for you as before", async () => {
    const waiting = (kind: "approval" | "question", you: object, canAnswer?: object[]) => {
      const card = { id: "card-1", runId: RUN, status: "pending", you, canAnswer } as never;
      return transcript(
        [run({ state: "waiting", pendingCards: [{ kind, id: "card-1", since: 10 }] })],
        kind === "approval" ? { approvals: [card] } : { questions: [card] },
      );
    };
    const others = { answer: false, decline: true, team: true };
    const hear = await hearing(transcript([]));
    await hear(waiting("question", others, [{ name: "Robin" }]));
    await hear(waiting("question", { answer: true, decline: true, team: true }));
    await hear(waiting("approval", others, [{ name: "Sam" }]));
    expect(native.announced).toEqual([
      "Otto is waiting for Robin",
      "Otto is waiting for you",
      "Otto is waiting for Sam",
    ]);
  });

  describe("#3617: VoiceOver says what the line says", () => {
    const waiting = (you?: object, canAnswer?: object[]) =>
      transcript(
        [run({ state: "waiting", pendingCards: [{ kind: "approval", id: "card-1", since: 10 }] })],
        { approvals: [{ id: "card-1", runId: RUN, status: "pending", you, canAnswer } as never] },
      );
    async function labelOf(element: ReactElement) {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          createElement(ThemeContext.Provider, { value: themeFor("light") }, element),
        );
      });
      const label = one(renderer, "running").props.accessibilityLabel as string;
      act(() => renderer.unmount());
      return label;
    }
    /** What the line shows, what VoiceOver reads on it, and what it hears as the wait starts. */
    async function said(shown: Transcript, canApprove: boolean) {
      const line = runningWords(TASK, shown, "Otto", { ...LINK, canApprove })!;
      const label = await labelOf(createElement(StatusLine, { line, bot: BOT, onScreen: false }));
      // The same line over its run's folded actions reads the same.
      const folded = await labelOf(
        createElement(RunActivity, {
          id: RUN,
          taskKey: KEY,
          line: { kind: "running", id: "running", ...line },
          finished: null,
          text: line.text,
          hasDetails: true,
          bot: BOT,
          open: false,
          onScreen: false,
          onToggle: () => {},
          held: null,
        }),
      );
      expect(folded).toBe(label);
      native.announced = [];
      const hear = await hearing(transcript([]), undefined, canApprove);
      await hear(shown);
      return { text: line.text, label, heard: native.announced };
    }

    it("#3617: on a shared engine, an approval this person can answer is heard as Waiting for you, as the line says", async () => {
      // The engine's word on the card decides, whatever this phone's own scope.
      for (const canApprove of [true, false])
        expect(
          await said(waiting({ answer: true, decline: true, team: true }), canApprove),
        ).toEqual({
          text: "Waiting for you",
          label: "Otto, waiting for you.",
          heard: ["Otto is waiting for you"],
        });
    });

    it("#3617: a wait for somebody else is read and heard by whom the line names", async () => {
      const others = waiting({ answer: false, decline: true, team: true }, [{ name: "Sam" }]);
      expect(await said(others, true)).toEqual({
        text: "Waiting for Sam",
        label: "Otto, waiting for Sam.",
        heard: ["Otto is waiting for Sam"],
      });
    });

    it("#3617: with one person on the engine, an approval is heard as the line says: for you where this phone approves, an answer where it can't", async () => {
      expect(await said(waiting(), false)).toEqual({
        text: "Waiting for an answer",
        label: "Otto, thinking: Waiting for an answer.",
        heard: ["Otto is waiting for an answer"],
      });
      expect(await said(waiting(), true)).toEqual({
        text: "Waiting for you",
        label: "Otto, waiting for you.",
        heard: ["Otto is waiting for you"],
      });
    });
  });

  it("opened on a run going on, says nothing of it while the history loads empty, then only its end", async () => {
    const hear = await hearing(transcript([], { status: "loading", loadedAt: null }));
    await hear(transcript([run({ id: "run-a" })]));
    expect(native.announced).toEqual([]);
    await hear(transcript([ending("run-a", "completed")]));
    expect(native.announced).toEqual(["Otto finished"]);
  });

  it("scrubs every word it says", async () => {
    const hear = await hearing(transcript([]), (text) => text.replace("Otto", "[redacted]"));
    await hear(transcript([run()]));
    expect(native.announced).toEqual(["[redacted] is working"]);
  });
});
