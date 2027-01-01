// A bot's questions on iPhone (#57), rendered: the real chat and its question cards over a real
// engine in this process (fixtures/engine-chat.ts), whose agent asks in the turn of your message.
// React Native's components are host elements that keep their props; the parts that draw files,
// markdown, avatars and the strip are left out. A control is found as VoiceOver finds it, by its
// role and name, or by its test id as the Simulator checks do. A task's files are the engine's
// too: the files a turn changed in the bot's folder, read through the engine.

import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { utf8Bytes, type BridgeCommand, type ClawtrateState, type Task } from "@clawtrate/core";
import {
  act,
  createElement,
  useEffect,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { mount, waitForScreen, stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clockTime } from "../../../packages/ui/src/format.ts";
import { connected, peer } from "../../../packages/engine-client/test/engine.ts";
import { KEY } from "../../../packages/core/test/client-harness.ts";
import { deferred, sleep, until } from "../../../packages/core/test/helpers.ts";
import type { ChatMenuButton } from "../src/components/ChatMenuButton.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import { draftKey } from "../src/drafts.ts";
import { questionKey } from "../src/question-drafts.ts";
import { createSharing, SAVE_TO_FILES, SHARE_WORDS } from "../src/host/share.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { CHAT_MIN, type WindowShape } from "../src/presentation/panes.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { S } from "../src/theme/index.ts";
import {
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";

const native = vi.hoisted(() => ({
  keyboard: new Set<(event: object) => void>(),
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as string[],
  alert: vi.fn(),
  gatewayRead: vi.fn(),
  sheet: [] as Array<{ options: string[]; choose: (index: number) => void }>,
  appChanges: new Set<(state: string) => void>(),
}));

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  Alert: { alert: native.alert },
  Keyboard: {
    dismiss: () => {},
    addListener: (name: string, listener: (event: object) => void) => {
      if (name === "keyboardWillShow") native.keyboard.add(listener);
      return { remove: () => native.keyboard.delete(listener) };
    },
    metrics: () => undefined,
  },
  ActionSheetIOS: {
    showActionSheetWithOptions: (
      { options }: { options: string[] },
      choose: (index: number) => void,
    ) => native.sheet.push({ options, choose }),
    dismissActionSheet: () => {},
  },
  Image: "Image",
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, changed: (state: string) => void) => {
      native.appChanges.add(changed);
      return { remove: () => native.appChanges.delete(changed) };
    },
  },
  Linking: { openURL: async () => {} },
  useWindowDimensions: () => native.window,
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
    sendAccessibilityEvent: (node: { id?: string }) => {
      if (node.id) native.focused.push(node.id);
    },
  },
}));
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
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/ChatMenuButton.tsx", async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  ChatMenuButton: (props: ComponentProps<typeof ChatMenuButton>) => {
    useEffect(() => {
      if (props.focus) native.focused.push("chat-more");
    }, [props.focus]);
    return createElement("View", {
      ...props,
      testID: props.buttonId ?? "chat-more",
      accessibilityRole: "button",
      accessibilityLabel: props.buttonLabel,
    });
  },
}));
vi.mock("../src/components/Markdown.tsx", () => ({
  Markdown: "Markdown",
  QuestionText: ({ text }: { text: string }) => text,
}));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The chat's read of its task has tests of its own (engine-task-read.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: (...args: Parameters<typeof GatewayReadModule.useGatewayRead>) =>
    native.gatewayRead(...args),
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/**
 * A credential the gateway echoes back: it is never shown. Not the fake gateway's own device
 * token ("device-token"): the client takes a token it holds out of a question's text itself,
 * before this host's redaction sees it.
 */
const SECRET = "host-secret-7f3a9c2e";
const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Saturday",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  native.alert.mockClear();
  stubAnimationFrames();
});

/**
 * A gateway whose run asks: `question.list` lists what is still open, as a real one does, and
 * `question.resolve` takes an answer or a dismissal once, as the gateway records it.
 */
/** The app's runtime over the engine's session, with the commands it sent. */
type Made = { runtime: Runtime; commands: BridgeCommand[]; refuse: (error: Error) => number };

const scroll = {
  scrollTo: vi.fn(),
  scrollToEnd: vi.fn(),
  measureInWindow: (done: (...at: number[]) => void) => done(0, 0, 390, 400),
};
const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? scroll
    : element.type === "TextInput"
      ? input
      : element.type === "View" &&
          (element.props as { accessibilityRole?: string }).accessibilityRole === "header"
        ? { id: "file-heading" }
        : null;

type Screen = {
  shape?: WindowShape;
  BarView?: (props: BarProps) => ReactElement;
  task?: Task;
  swipe?: boolean;
  onRead?: () => void;
  dark?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** The runtime of a chat drawn before: its drafts are kept. */
  runtime?: Made;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  runtime: Made;
};

async function draw(
  client: EngineChat["me"]["client"],
  screen: Screen & { runtime: Made },
): Promise<Drawn> {
  const made = screen.runtime;
  const { runtime, commands } = made;
  function Live({ task, state: shape, swipe, onRead }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(live) : live,
      bot: BOT,
      task: task ?? TASK,
      now: 0,
      onBack: () => {},
      onRead: onRead ?? (() => {}),
      ...(swipe ? { backSwipe: { page: "chat" } } : {}),
    });
  }
  const chat = createElement(Live, screen);
  const renderer = await mount(
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(screen.dark ? "dark" : "light") },
        screen.shape && screen.BarView
          ? createElement(
              VerticalBarHost.Provider,
              { value: { shape: screen.shape, BarView: screen.BarView } },
              chat,
            )
          : chat,
      ),
    ),
    { createNodeMock },
  );
  return { renderer, commands, runtime: made };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const isHost = (node: ReactTestInstance) => typeof node.type === "string";
/** Whether a node is this mocked host element: "Text", "View", "Path". */
const drawnAs = (node: ReactTestInstance, host: string) => (node.type as unknown) === host;
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const within = (node: ReactTestInstance, id: string) =>
  node.findAll((each) => isHost(each) && each.props.testID === id);
/** The buttons VoiceOver reads with this name. */
const buttons = (drawn: Drawn, name: string) =>
  drawn.renderer.root.findAll(
    (node) =>
      isHost(node) &&
      node.props.accessibilityRole === "button" &&
      ((node.props.accessibilityLabel as string | undefined) ?? textOf(node)) === name,
  );
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
const option = (drawn: Drawn, letter: string) => one(drawn, `question-option-${letter}`);
/**
 * On the engine, the person's messages in order: each answer as the question quoted above it and
 * its words, any other as its words.
 */
function mine(drawn: Drawn): string[] {
  const said: string[] = [];
  let quote: string | null = null;
  for (const node of drawn.renderer.root.findAll(
    (each) => isHost(each) && ["question-quote", "turn-user"].includes(each.props.testID),
  )) {
    if (node.props.testID === "question-quote") quote = node.props.accessibilityLabel as string;
    else {
      said.push(quote === null ? textOf(node) : `${quote} | ${textOf(node)}`);
      quote = null;
    }
  }
  return said;
}
/** The text colour a Txt drew with. */
const colourOf = (node: ReactTestInstance) =>
  ([node.props.style].flat(3) as Array<{ color?: string } | undefined>).find((s) => s?.color)
    ?.color;
/** The nearest host element above `node` that reports its layout. */
function laidOutAbove(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && !(isHost(at) && typeof at.props.onLayout === "function")) at = at.parent;
  if (!at) throw new Error("nothing above reports its layout");
  return at;
}
const layout = (y: number, height: number, width = 390) => ({
  nativeEvent: { layout: { x: 0, y, width, height } },
});

// Still on core's in-memory gateway: the run markers and the live refresh of the list and an open
// file come from a run's file-tool steps; these are F-321's only iOS checks.
// On the engine: the bot's question asked by a real engine in this process (fixtures/engine-chat.ts)
// whose agent asks in the turn of your message and says one more line once answered. An engine's
// question is one question with options of one line each, answered by one choice or by words.

const PLAN = "Plan Saturday";
const ROUTE_ASKED = "Which route should I plan for Saturday?";
/** How the answer to the route reads on the engine: the question above, then the answer. */
const answered = (answer: string) => `Answer to: ${ROUTE_ASKED} | ${answer}`;
const ROUTES = ["Lake loop", "Ridge trail", "Town walk"];
const ASKING = [
  {
    type: "ask",
    id: "route",
    kind: "question",
    prompt: "Which route should I plan for Saturday?",
    options: ROUTES.map((label, index) => ({ id: `route-${index}`, label })),
  },
  { type: "say", pieces: ["Noted."] },
] satisfies [ScriptStep, ScriptStep];

/** The app's runtime over the engine's session, as `runtimeOf` makes it over core's client. */
function engineRuntime(chat: EngineChat): Made {
  const commands: BridgeCommand[] = [];
  const refusals: Error[] = [];
  const runtime = chat.runtime({
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = ["answerQuestion", "dismissQuestion"].includes(command.type)
        ? refusals.shift()
        : undefined;
      return refused ? Promise.reject(refused) : chat.session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
  } as never);
  return { runtime, commands, refuse: (error: Error) => refusals.push(error) };
}

type Asking = {
  chat: EngineChat;
  transcript: () => ClawtrateState["transcripts"][string];
  /** The task's chat drawn over the engine; `runtime` keeps an earlier one's drafts. */
  draw: (screen?: Screen) => Promise<Drawn>;
  /** The answers this phone sent the engine. */
  sent: () => unknown[];
};

/** Your message on an engine whose bot asks in its turn, the card open and waiting. */
async function askedOnEngine(script: ScriptStep[] = ASKING): Promise<Asking> {
  const chat = await engineChat([script]);
  const transcript = () => chat.me.client.state.transcripts[chat.key]!;
  await chat.session.apply({
    type: "sendMessage",
    key: chat.key,
    text: PLAN,
    mode: "auto",
    attachmentIds: [],
  });
  await until(() => transcript().questions[0]?.status === "pending");
  return {
    chat,
    transcript,
    draw: (screen = {}) =>
      draw(chat.me.client, {
        runtime: engineRuntime(chat),
        task: chat.task(),
        ...screen,
      }),
    sent: () => [...chat.sent("request.answer"), ...chat.sent("request.skip")],
  };
}
/** Another device of the person's on the same engine, with the task open. */
async function another(chat: EngineChat) {
  const other = await peer(chat.address);
  await connected(other.client);
  await other.apply({ type: "openSession", key: chat.key });
  return other;
}

describe("a bot's question in a task's chat, on the engine (F-112)", () => {
  it("F-112: shows the question, Dismiss, the options A to C, and Own answer; VoiceOver reads each option as a button with its letter, words and state", async () => {
    const drawn = await (await askedOnEngine()).draw();
    expect(textOf(one(drawn, "question-title"))).toBe("Which route should I plan for Saturday?");
    expect(one(drawn, "question-title").props.accessibilityRole).toBe("header");
    expect(one(drawn, "question-title").props.lineBreakStrategyIOS).toBe("push-out");
    expect(buttons(drawn, "Dismiss Otto's question")).toHaveLength(1);
    expect(["A", "B", "C"].map((letter) => option(drawn, letter).props)).toMatchObject([
      {
        accessibilityRole: "button",
        accessibilityLabel: "A, Lake loop",
        accessibilityState: { selected: false, disabled: false },
      },
      { accessibilityLabel: "B, Ridge trail" },
      { accessibilityLabel: "C, Town walk" },
    ]);
    expect(all(drawn, "question-option-D")).toHaveLength(0);
    // An engine's options have no second line.
    expect(all(drawn, "question-option-sub")).toHaveLength(0);
    expect(one(drawn, "question-own").props.accessibilityRole).toBe("button");
    expect(textOf(one(drawn, "question-own"))).toBe("Own answer");
    expect(one(drawn, "composer-field").props.placeholder).toBe("Your answer");
    // One answer is answered by a tap: no "Choose all that apply" and no Send answer.
    expect(all(drawn, "question-hint")).toHaveLength(0);
    expect(all(drawn, "question-send")).toHaveLength(0);
  });
});

describe("a question with more than four options (#3222)", () => {
  it("#3222: letters every option from A, so VoiceOver reads the fifth with its letter and a tap on it answers", async () => {
    const plans = ["Water", "Weed", "Plant", "Prune", "Rest"];
    const asking = await askedOnEngine([
      { ...ASKING[0], options: plans.map((label, index) => ({ id: `plan-${index}`, label })) },
      ASKING[1],
    ]);
    const drawn = await asking.draw();
    expect(["A", "B", "C", "D", "E"].map((letter) => option(drawn, letter).props)).toMatchObject(
      plans.map((label, index) => ({ accessibilityLabel: `${"ABCDE"[index]}, ${label}` })),
    );
    await press(option(drawn, "E"));
    await settle(() => asking.sent().length === 1);
    expect(asking.sent()).toEqual([
      {
        turnId: expect.any(String),
        requestId: "route",
        answer: { optionId: "plan-4" },
        liveOnly: true,
      },
    ]);
  });
});

describe("answering on the engine (F-113, F-303, F-302)", () => {
  it("F-113: a tap shows the choice at once and answers once; the card leaves, and the answer is your message under the question's muted line, which opens to the whole question", async () => {
    const asking = await askedOnEngine();
    const { chat, transcript } = asking;
    const drawn = await asking.draw();
    chat.held.hold();
    await press(option(drawn, "A"));
    // At once, before the engine answers: chosen, and sending.
    expect(option(drawn, "A").props.accessibilityState).toMatchObject({ selected: true });
    expect(textOf(one(drawn, "question-sending"))).toBe("Sending…");
    // Another tap while it goes sends nothing more.
    await press(option(drawn, "B"));
    await settle(() => asking.sent().length === 1);
    await sleep(20);
    expect(asking.sent()).toEqual([
      {
        turnId: expect.any(String),
        requestId: "route",
        answer: { optionId: "route-0" },
        liveOnly: true,
      },
    ]);
    await act(() => chat.held.release());
    await settle(() => mine(drawn).length === 2);
    expect(transcript().questions[0]!.status).toBe("answered");
    expect(all(drawn, "question-card")).toHaveLength(0);
    expect(all(drawn, "question-folded")).toHaveLength(0);
    expect(mine(drawn)).toEqual([PLAN, answered("Lake loop")]);
    // One muted line, in your messages' column, that unfolds in place.
    const line = () => one(drawn, "question-quote").findAll((node) => drawnAs(node, "Text"))[0]!;
    expect(textOf(line())).toBe(ROUTE_ASKED);
    expect(colourOf(line())).toBe(LIGHT["text-muted"]);
    expect(line().props.numberOfLines).toBe(1);
    expect(one(drawn, "question-quote").props).toMatchObject({
      accessibilityRole: "button",
      accessibilityState: { expanded: false },
    });
    await press(one(drawn, "question-quote"));
    expect(line().props.numberOfLines).toBe(0);
    expect(one(drawn, "question-quote").props.accessibilityState).toEqual({ expanded: true });
    await press(one(drawn, "question-quote"));
    expect(line().props.numberOfLines).toBe(1);
  });

  it.each(["tapped", "typed"] as const)(
    "#3220: a %s answer says Sending… until the task's record ends the card, so the card never shows ready again as it leaves",
    async (how) => {
      const asking = await askedOnEngine();
      const drawn = await asking.draw();
      const came: unknown[] = [];
      asking.chat.held.hold((frame) => {
        came.push(frame.t);
        return frame.t === "task.events";
      });
      if (how === "tapped") await press(option(drawn, "A"));
      else {
        await act(async () => one(drawn, "composer-field").props.onChangeText("Coast weekend"));
        await press(one(drawn, "send"));
      }
      // The engine took the answer and its list caught up; the task's record hasn't come yet.
      await settle(
        () => came.includes("result") && came.lastIndexOf("shell") > came.indexOf("result"),
      );
      await sleep(20);
      expect(textOf(one(drawn, "question-sending"))).toBe("Sending…");
      expect(option(drawn, "A").props.accessibilityState).toMatchObject({ disabled: true });
      await act(() => asking.chat.held.release());
      await settle(() => all(drawn, "question-card").length === 0);
    },
  );

  it("#3273: an expanded question stays open when its answer row remounts", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    await press(option(drawn, "A"));
    await settle(() => mine(drawn).length === 2);
    await press(one(drawn, "question-quote"));
    await act(async () => drawn.renderer.unmount());
    const again = await asking.draw({ runtime: drawn.runtime });
    await settle(() => all(again, "question-quote").length === 1);
    expect(one(again, "question-quote").props.accessibilityState).toEqual({ expanded: true });
  });

  it("F-113: once the turn ends, your answer stands under its question, after your message and before the bot's reply", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    await press(option(drawn, "B"));
    await settle(() => asking.transcript().runs[0]?.state === "completed");
    await settle(() => all(drawn, "turn-bot").length === 1);
    const order = drawn.renderer.root
      .findAll(
        (node) =>
          isHost(node) &&
          ["turn-user", "turn-bot", "question-folded", "question-card", "question-quote"].includes(
            node.props.testID,
          ),
      )
      .map((node) => node.props.testID as string);
    expect(order).toEqual(["turn-user", "question-quote", "turn-user", "turn-bot"]);
    expect(mine(drawn)).toEqual([PLAN, answered("Ridge trail")]);
  });

  it("#8470: the message box sends an indented answer and clears it once it arrives", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    const code = "    if ready:\n        run()";
    await act(async () => one(drawn, "composer-field").props.onChangeText(`\n${code} \n`));
    await press(one(drawn, "send"));
    await settle(() => mine(drawn).length === 2);
    expect(asking.sent()).toMatchObject([{ answer: { text: code } }]);
    expect(mine(drawn)).toEqual([PLAN, answered(code)]);
    expect(one(drawn, "composer-field").props.value).toBe("");
  });

  it("F-303: the composer sends a typed answer, which shows as your message under the question", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    expect(all(drawn, "send")).toHaveLength(0);
    const field = one(drawn, "composer-field");
    expect(field.props.submitBehavior).toBe("newline");
    await act(async () => field.props.onChangeText("Coast weekend"));
    expect(asking.sent()).toEqual([]);
    expect(one(drawn, "send").props.accessibilityLabel).toBe("Send answer");
    await press(one(drawn, "send"));
    await settle(() => mine(drawn).length === 2);
    expect(asking.sent()).toEqual([
      {
        turnId: expect.any(String),
        requestId: "route",
        answer: { text: "Coast weekend" },
        liveOnly: true,
      },
    ]);
    expect(all(drawn, "question-card")).toHaveLength(0);
    expect(mine(drawn)).toEqual([PLAN, answered("Coast weekend")]);
  });

  it("F-302: Dismiss tells the bot there is no answer, and the card leaves nothing in its place", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    await press(buttons(drawn, "Dismiss Otto's question")[0]!);
    await settle(() => all(drawn, "question-card").length === 0);
    expect(asking.chat.sent("request.skip")).toEqual([
      { turnId: expect.any(String), requestId: "route" },
    ]);
    // The turn goes on to its reply, and still nothing stands for the question.
    await settle(() => all(drawn, "turn-bot").length === 1);
    expect(all(drawn, "question-folded")).toHaveLength(0);
    expect(all(drawn, "question-quote")).toHaveLength(0);
    expect(mine(drawn)).toEqual([PLAN]);
  });

  it("#6952: a private answer on another device stays in place with who and when, also for VoiceOver and after reopening", async () => {
    const asking = await askedOnEngine([{ ...ASKING[0], secret: true }, ASKING[1]]);
    const { key } = asking.chat;
    const other = await another(asking.chat);
    const drawn = await asking.draw();
    await until(() => other.client.state.transcripts[key]?.questions[0]?.status === "pending");
    asking.chat.clock.step(60_000);
    const words = "stand-in-copper-river";
    await act(() =>
      other.apply({
        type: "answerQuestion",
        key,
        questionId: asking.transcript().questions[0]!.id,
        answers: { answer: [words] },
      }),
    );
    await settle(() => asking.transcript().questions[0]?.delivery === "given");
    await settle(() => all(drawn, "turn-bot").length === 1);
    const time = asking.transcript().questions[0]!.answeredAt!;
    expect(time).toEqual(expect.any(Number));
    const check = (screen: Drawn) => {
      const folded = one(screen, "question-folded");
      expect(textOf(folded)).toBe(`${ROUTE_ASKED}You answered ${clockTime(time)}`);
      expect(folded.props.accessibilityLabel).toBe(
        `${ROUTE_ASKED} You answered ${clockTime(time)}.`,
      );
      expect(
        screen.renderer.root
          .findAll(
            (node) =>
              isHost(node) &&
              ["turn-user", "turn-bot", "question-folded"].includes(node.props.testID),
          )
          .map((node) => node.props.testID),
      ).toEqual(["turn-user", "question-folded", "turn-bot"]);
      expect(JSON.stringify(screen.renderer.toJSON())).not.toContain(words);
    };
    check(drawn);
    await act(async () => drawn.renderer.unmount());
    const reopened = await asking.draw();
    await settle(() => all(reopened, "turn-bot").length === 1);
    check(reopened);
    expect(asking.sent()).toEqual([]);
    expect(JSON.stringify([asking.chat.me.client.state, native.announced])).not.toContain(words);
  });

  it("#6952: an undelivered private answer can be given again only while its run waits", async () => {
    const asking = await askedOnEngine([{ ...ASKING[0], secret: true }]);
    const { key } = asking.chat;
    const drawn = await asking.draw({
      state: (state) => {
        const chat = state.transcripts[key]!;
        const questions = chat.questions.map((card) => ({
          ...card,
          delivery: "not-given" as const,
        }));
        return { ...state, transcripts: { [key]: { ...chat, questions } } };
      },
    });
    expect(textOf(one(drawn, "question-note"))).toBe("The answer didn't reach Otto. Answer again.");
    expect(one(drawn, "question-own").props.disabled).toBeFalsy();
    expect(one(drawn, "composer-field").props.placeholder).toBe("Your answer");
    await press(one(drawn, "stop"));
    await settle(() => asking.transcript().runs[0]?.state === "stopped");
    expect(textOf(one(drawn, "question-note"))).toBe(
      "The answer didn't reach Otto. Otto has to ask again before you can answer.",
    );
    expect(all(drawn, "question-own")).toHaveLength(0);
    expect(all(drawn, "answer-resume")).toHaveLength(0);
    expect(one(drawn, "composer-field").props.placeholder).toBe("Ask Otto");
  });

  it("a question answered on another device is answered here too: your message under the question", async () => {
    const asking = await askedOnEngine();
    const other = await another(asking.chat);
    const drawn = await asking.draw();
    const card = asking.transcript().questions[0]!;
    await until(
      () => other.client.state.transcripts[asking.chat.key]?.questions[0]?.status === "pending",
    );
    await act(() =>
      other.apply({
        type: "answerQuestion",
        key: asking.chat.key,
        questionId: card.id,
        answers: { [card.questions[0]!.id]: [{ option: 2 }] },
      } as never),
    );
    await settle(() => mine(drawn).length === 2);
    expect(mine(drawn)).toEqual([PLAN, answered("Town walk")]);
    expect(asking.sent()).toEqual([]);
  });
});

describe("when answering fails, on the engine (F-113)", () => {
  it("a refusal keeps the choice and says why, scrubbed; Try again sends the same answer once more, and only once", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    drawn.runtime.refuse(new Error(`Refused for ${SECRET}`));
    await press(option(drawn, "B"));
    await settle(() => all(drawn, "question-error").length === 1);
    const error = one(drawn, "question-error");
    expect(error.props.accessibilityRole).toBe("alert");
    expect(textOf(error)).toContain("Couldn't send.");
    expect(textOf(error)).toContain(`Refused for ${REDACTED}`);
    expect(textOf(drawn.renderer.root)).not.toContain(SECRET);
    // #8954: VoiceOver hears it too.
    expect(native.announced).toEqual([`Couldn't send. Refused for ${REDACTED}`]);
    // The choice stays.
    expect(option(drawn, "B").props.accessibilityState).toMatchObject({ selected: true });
    // Try again: the same answer goes once more. While it goes, Try again is gone, and a tap on
    // an option sends nothing.
    asking.chat.held.hold();
    await press(one(drawn, "question-try-again"));
    expect(all(drawn, "question-try-again")).toHaveLength(0);
    await press(option(drawn, "A"));
    await settle(() => asking.sent().length === 1);
    await sleep(20);
    expect(
      drawn.commands.filter((command) => command.type === "answerQuestion").map((c) => c.answers),
    ).toEqual([{ answer: [{ option: 1 }] }, { answer: [{ option: 1 }] }]);
    expect(asking.sent()).toHaveLength(1);
    await act(() => asking.chat.held.release());
    await settle(() => mine(drawn).length === 2);
    expect(mine(drawn)).toEqual([PLAN, answered("Ridge trail")]);
  });

  it("a dismissal that failed is what Try again sends again", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    drawn.runtime.refuse(new Error("Try later"));
    await press(buttons(drawn, "Dismiss Otto's question")[0]!);
    await settle(() => all(drawn, "question-try-again").length === 1);
    await press(one(drawn, "question-try-again"));
    await settle(() => all(drawn, "question-card").length === 0);
    expect(drawn.commands.filter((command) => command.type === "dismissQuestion")).toHaveLength(2);
    expect(asking.chat.sent("request.skip")).toHaveLength(1);
  });

  it("Try again sends exactly what was pressed; an edit since is a new answer, sent only by its own Send", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    drawn.runtime.refuse(new Error("Try later"));
    await act(async () => one(drawn, "composer-field").props.onChangeText("Coast"));
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "answer-try-again").length === 1);
    drawn.runtime.refuse(new Error("Still unavailable"));
    await press(one(drawn, "answer-try-again"));
    expect(drawn.commands.filter((c) => c.type === "answerQuestion").map((c) => c.answers)).toEqual(
      [{ answer: ["Coast"] }, { answer: ["Coast"] }],
    );
    const retry = one(drawn, "answer-try-again").props.onPress as (event: unknown) => void;
    // Edited: the failure and its Try again go, and an old Try again sends nothing.
    await act(async () => one(drawn, "composer-field").props.onChangeText("Coast weekend"));
    expect(all(drawn, "answer-try-again")).toHaveLength(0);
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    await act(async () => retry({ nativeEvent: {} }));
    await sleep(20);
    expect(drawn.commands.filter((c) => c.type === "answerQuestion")).toHaveLength(2);
    await press(one(drawn, "send"));
    await settle(() => asking.transcript().questions[0]!.status === "answered");
    expect(asking.sent()).toEqual([
      {
        turnId: expect.any(String),
        requestId: "route",
        answer: { text: "Coast weekend" },
        liveOnly: true,
      },
    ]);
  });

  it("two taps in one render send the first and show it; the second is taken as nothing", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    asking.chat.held.hold();
    const a = option(drawn, "A").props.onPress as (event: unknown) => void;
    const b = option(drawn, "B").props.onPress as (event: unknown) => void;
    await act(async () => {
      a({ nativeEvent: {} });
      b({ nativeEvent: {} });
    });
    expect(["A", "B"].map((l) => option(drawn, l).props.accessibilityState.selected)).toEqual([
      true,
      false,
    ]);
    expect(drawn.commands.filter((c) => c.type === "answerQuestion")).toHaveLength(1);
    await act(() => asking.chat.held.release());
    await settle(() => mine(drawn).length === 2);
    expect(mine(drawn)).toEqual([PLAN, answered("Lake loop")]);
  });
});

describe("leaving the chat on the engine (F-113, F-303)", () => {
  it("keeps what was typed while the question is open, and sends nothing by itself", async () => {
    const asking = await askedOnEngine();
    const first = await asking.draw();
    await act(async () => one(first, "composer-field").props.onChangeText("Coast weekend"));
    await act(async () => first.renderer.unmount());
    const again = await asking.draw({ runtime: first.runtime });
    await settle(() => one(again, "composer-field").props.placeholder === "Your answer");
    expect(one(again, "composer-field").props.value).toBe("Coast weekend");
    await sleep(20);
    expect(asking.sent()).toEqual([]);
    const asked = asking.transcript().questions[0]!.id;
    await press(one(again, "send"));
    await settle(() => asking.transcript().questions[0]!.status === "answered");
    await act(async () => again.renderer.unmount());
    // Answered, nothing of it is kept.
    const client = asking.chat.me.client;
    const place = draftKey(client.state.connection, asking.chat.key);
    expect(first.runtime.runtime.drafts.get(place)).toBe("");
    const key = questionKey(place, asked);
    expect(first.runtime.runtime.questions.get(key)).toMatchObject({ choices: {}, attempt: null });
  });

  it("keeps a refusal's Try again, which sends the same answer", async () => {
    const asking = await askedOnEngine();
    const first = await asking.draw();
    first.runtime.refuse(new Error("Try later"));
    await press(option(first, "B"));
    await settle(() => all(first, "question-try-again").length === 1);
    await act(async () => first.renderer.unmount());
    const again = await asking.draw({ runtime: first.runtime });
    await settle(() => all(again, "question-option-B").length === 1);
    expect(option(again, "B").props.accessibilityState).toMatchObject({ selected: true });
    await press(one(again, "question-try-again"));
    await settle(() => asking.transcript().questions[0]!.status === "answered");
    expect(asking.sent()).toEqual([
      {
        turnId: expect.any(String),
        requestId: "route",
        answer: { optionId: "route-1" },
        liveOnly: true,
      },
    ]);
  });

  it("a card no longer in the chat takes no press: one made after the chat was left sends nothing", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    const late = option(drawn, "A").props.onPress as (event: unknown) => void;
    await act(async () => drawn.renderer.unmount());
    await act(async () => late({ nativeEvent: {} }));
    await sleep(20);
    expect(drawn.commands.filter((c) => c.type === "answerQuestion")).toEqual([]);
    expect(asking.sent()).toEqual([]);
  });
});

describe("the keyboard and the chat's line while an engine's question is open (F-303, F-292)", () => {
  it("F-303: the question, composer and Send rise together above the keyboard outside the transcript", async () => {
    const drawn = await (await askedOnEngine()).draw();
    const field = one(drawn, "composer-field");
    await act(async () => {
      field.props.onFocus();
      field.props.onChangeText("Coast weekend");
    });
    const riding = drawn.renderer.root.findAll(
      (node) =>
        (node.type as string) === "KeyboardStickyView" && within(node, "composer-field").length > 0,
    );
    // The keyboard carries the composer up; risen, it sits on the keyboard, not the home bar's inset.
    expect(riding).toHaveLength(1);
    expect(riding[0]!.props.offset).toEqual({ opened: 0 });
    for (const id of ["answer-bar", "composer-field", "send"]) {
      expect(within(riding[0]!, id)).toHaveLength(1);
      expect(within(one(drawn, "transcript"), id)).toHaveLength(0);
    }
  });

  it("F-292: the chat's line says Waiting for you in the warning colour, and the running phrase once answered", async () => {
    const asking = await askedOnEngine();
    asking.chat.held.hold();
    const drawn = await asking.draw();
    const line = one(drawn, "running-text");
    expect(textOf(line)).toBe("Waiting for you");
    expect(colourOf(line)).toBe(LIGHT.warn);
    await press(option(drawn, "A"));
    await act(() =>
      asking.chat.held.releaseUntil(() => asking.transcript().questions[0]!.status === "answered"),
    );
    expect(textOf(one(drawn, "running-text"))).not.toBe("Waiting for you");
    expect(colourOf(one(drawn, "running-text"))).toBe(LIGHT["text-muted"]);
    await act(() => asking.chat.held.release());
  });

  it("a message sent while the question is open is held, shows as held, and runs once it is answered", async () => {
    const asking = await askedOnEngine();
    const drawn = await asking.draw();
    await act(async () => one(drawn, "composer-field").props.onFocus());
    await press(one(drawn, "answer-clear"));
    expect(one(drawn, "composer-field").props.placeholder).toBe("Ask Otto");
    await act(async () => one(drawn, "composer-field").props.onChangeText("Pick the shortest"));
    await press(one(drawn, "send"));
    expect(asking.transcript().outbox[0]).toMatchObject({ status: "held" });
    expect(all(drawn, "outgoing-caption").map(textOf)).toEqual(["Held until you answer"]);
    expect(all(drawn, "outgoing-reason").map(textOf)).toEqual(["Answer the question above."]);
    await settle(() => native.announced.length > 0);
    expect(native.announced[0]).toBe("Held until you answer. Answer the question above.");
    // The engine has it at once, and keeps it queued behind the turn that asks.
    expect(asking.chat.sent("message.send")[1]).toMatchObject({ text: "Pick the shortest" });
    await press(option(drawn, "C"));
    // Answered, the asking turn ends and the queued message runs.
    await settle(() => asking.transcript().outbox.length === 0);
    const persons = asking.chat.me.client
      .record(asking.chat.key)!
      .messages.filter((message) => message.role === "person");
    // The answer is kept as the person's own message too, naming the question it answers.
    expect(persons.filter((message) => message.answers !== undefined)).toHaveLength(1);
    expect(
      persons.filter((message) => message.answers === undefined).map((message) => message.text),
    ).toEqual([PLAN, "Pick the shortest"]);
    expect(asking.transcript().outbox).toEqual([]);
    // VoiceOver never pointed at the computer while the card was here to answer.
    expect(native.announced.filter((said) => said.includes("on your computer"))).toEqual([]);
  });
});

describe("opening a task on the engine that waits for an answer", () => {
  /**
   * The chat 600 points tall over 3,000 of content, with the card 1,500 down the rows; `then`
   * runs in the same moment, before the next frame.
   */
  async function laidOut(drawn: Drawn, card = 1_500, then = () => {}) {
    const scroller = one(drawn, "transcript");
    const row = laidOutAbove(
      drawn.renderer.root.find(
        (node) => isHost(node) && ["question-card", "question-folded"].includes(node.props.testID),
      ),
    );
    await act(async () => {
      scroller.props.onLayout(layout(0, 600));
      scroller.props.onContentSizeChange(390, 3_000);
      row.props.onLayout(layout(60 + card, 300));
      then();
    });
    await act(() => sleep(5));
    return { scroller, row };
  }
  const moves = () => scroll.scrollTo.mock.calls.map(([to]) => to as { y: number });
  /** The chat opened on the task as its row says it while it waits. */
  const opened = async () => {
    const asking = await askedOnEngine();
    await until(() => asking.chat.task().status === "waiting");
    scroll.scrollTo.mockClear();
    return asking.draw({ task: asking.chat.task() });
  };

  it("brings its card into view once, under the compact header your message leaves", async () => {
    const drawn = await opened();
    // Your message is in the chat: the header is the compact one, and nothing reads under it.
    expect(all(drawn, "chat-header-compact")).toHaveLength(1);
    const { scroller, row } = await laidOut(drawn);
    expect(moves()).toEqual([{ y: 60 + 1_500 - S["space-2"], animated: false }]);
    // Laid out again, or the content grown: it stays where the reader is.
    await act(async () => {
      row.props.onLayout(layout(1_580, 340));
      scroller.props.onContentSizeChange(390, 3_400);
    });
    await act(() => sleep(5));
    expect(moves()).toHaveLength(1);
  });

  it("#3222: Jump to latest stays off the card the run waits on, and comes back once the card is out of view", async () => {
    const drawn = await opened();
    const { scroller } = await laidOut(drawn);
    const at = (y: number) =>
      act(async () =>
        scroller.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 3_000 },
            layoutMeasurement: { height: 600 },
          },
        }),
      );
    await at(1_500);
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
    await at(0);
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
  });

  /**
   * The card measured while the rows above it are still at the list's estimate, with all of
   * them in the 600 points of the chat, so the content allows no move yet.
   */
  async function laidOutEarly(drawn: Drawn) {
    const scroller = one(drawn, "transcript");
    const row = laidOutAbove(
      drawn.renderer.root.find((node) => isHost(node) && node.props.testID === "question-card"),
    );
    await act(async () => {
      scroller.props.onLayout(layout(0, 600));
      scroller.props.onContentSizeChange(390, 450);
      row.props.onLayout(layout(240, 150));
    });
    await act(() => sleep(5));
    expect(moves()).toEqual([{ y: 0, animated: false }]);
    /** The rows above the card taking their real heights: the card moves a frame before the content grows. */
    const measured = async (card: number, content: number) => {
      await act(async () => row.props.onLayout(layout(60 + card, 300)));
      await act(() => sleep(5));
      await act(async () => scroller.props.onContentSizeChange(390, content));
      await act(() => sleep(5));
    };
    return { scroller, measured };
  }

  it("#6298: rows above the card that take their real heights after it don't leave it out of view", async () => {
    const drawn = await opened();
    const { scroller, measured } = await laidOutEarly(drawn);
    await measured(1_500, 3_000);
    expect(moves()).toEqual([
      { y: 0, animated: false },
      { y: 60 + 1_500 - S["space-2"], animated: false },
    ]);
    // Once the reader scrolls, rows that grow after that leave the chat where the reader took it.
    await act(async () => scroller.props.onScrollBeginDrag());
    await measured(1_900, 3_400);
    expect(moves()).toHaveLength(2);
  });

  it("#6298: a reader who scrolls before the real heights come stays put, and Jump to latest shows", async () => {
    const drawn = await opened();
    const { scroller, measured } = await laidOutEarly(drawn);
    await act(async () => {
      scroller.props.onScrollBeginDrag();
      scroller.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 0 },
          contentSize: { height: 450 },
          layoutMeasurement: { height: 600 },
        },
      });
    });
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
    await measured(1_500, 3_000);
    expect(moves()).toHaveLength(1);
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
  });

  it("goes no further than the end of the content", async () => {
    const drawn = await opened();
    await laidOut(drawn, 2_800);
    expect(moves()).toEqual([{ y: 3_000 - 600, animated: false }]);
  });

  it("never moves the conversation once the reader has scrolled", async () => {
    const drawn = await opened();
    await act(async () => one(drawn, "transcript").props.onScrollBeginDrag());
    await laidOut(drawn);
    expect(moves()).toEqual([]);
  });

  it("a drag between the card's layout and the next frame keeps the conversation where the reader took it", async () => {
    const drawn = await opened();
    await laidOut(drawn, 1_500, () => one(drawn, "transcript").props.onScrollBeginDrag());
    expect(moves()).toEqual([]);
  });

  it("a question that comes while the chat is open moves nothing", async () => {
    const chat = await engineChat([ASKING]);
    scroll.scrollTo.mockClear();
    const drawn = await draw(chat.me.client, {
      runtime: engineRuntime(chat),
      task: chat.task(),
    });
    await act(() =>
      chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text: PLAN,
        mode: "auto",
        attachmentIds: [],
      }),
    );
    await settle(() => all(drawn, "question-card").length === 1);
    await laidOut(drawn);
    expect(moves()).toEqual([]);
  });
});

describe("an engine's question at the largest text size and in dark", () => {
  it("#8431: the choices are drawn anew when the text size changes, so none keeps its old width", async () => {
    native.window = { width: CHAT_MIN, height: 844, fontScale: 3.12, scale: 3 };
    const { chat, transcript, draw } = await askedOnEngine();
    const drawn = await draw();
    const before = option(drawn, "A");
    native.window = { width: CHAT_MIN, height: 844, fontScale: 1, scale: 3 };
    const questions = transcript().questions.map((question) => ({ ...question }));
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [chat.key]: { ...transcript(), questions } },
      }));
    });
    expect(() => before.props).toThrow();
    expect(option(drawn, "A").props.style({ pressed: false }).flexDirection).toBe("row");
  });

  it("#4519: each choice uses the full line below its letter and grows with its text at the largest size", async () => {
    native.window = { width: CHAT_MIN, height: 844, fontScale: 3.12, scale: 3 };
    const drawn = await (await askedOnEngine()).draw();
    const card = one(drawn, "question-card");
    expect(card.props.style).toMatchObject({ width: "100%", maxWidth: 640 });
    // No text is cut to a number of lines.
    expect(card.findAll((node) => drawnAs(node, "Text") && node.props.numberOfLines)).toEqual([]);
    for (const letter of ["A", "B", "C"]) {
      const style = option(drawn, letter).props.style({ pressed: false });
      expect(style.flexDirection, letter).toBe("column");
      expect(style.minHeight, letter).toBe(52);
      expect(style.height, letter).toBeUndefined();
      // The letter's tile grows with the letter.
      const tile = option(drawn, letter).findAll((node) => drawnAs(node, "View"))[0]!;
      expect(tile.props.style).toMatchObject({ minWidth: 24, minHeight: 24 });
      expect(tile.props.style.width).toBeUndefined();
    }
    const dismiss = one(drawn, "question-dismiss");
    const box = dismiss.props.style({ pressed: false });
    expect(box.width + 2 * (dismiss.props.hitSlop as number)).toBeGreaterThanOrEqual(44);
  });

  it("in dark, the card, its options and a chosen letter take the dark palette", async () => {
    const asking = await askedOnEngine();
    asking.chat.held.hold();
    const drawn = await asking.draw({ dark: true });
    expect(one(drawn, "question-card").props.style.backgroundColor).toBe(DARK["bg-bubble"]);
    await press(option(drawn, "B"));
    const tile = option(drawn, "B").findAll((node) => drawnAs(node, "View"))[0]!;
    expect(tile.props.style.backgroundColor).toBe(DARK["bg-inverse"]);
    expect(colourOf(tile.findAll((node) => drawnAs(node, "Text"))[0]!)).toBe(DARK["text-inverse"]);
    await act(() => asking.chat.held.release());
  });
});

// A task's files on the engine: the files Otto's turn changed in his folder, as his agent reports a
// change and writes the file there, read through the engine's own task files and folder reads.
describe("a task's files on iPhone, on the engine", () => {
  const NOTE = `notes/trail-${SECRET}.txt`;
  const content = `Café 🗺️\r\n${SECRET}\n`;
  const DONE: ScriptStep = { type: "say", pieces: ["Done."] };
  /** A completed change of these files, as an agent reports one. */
  const changes = (id: string, paths: string[]): ScriptStep => ({
    type: "work",
    id,
    kind: "file_change",
    title: paths[0]!,
    status: "completed",
    changes: paths.map((path) => ({ path, kind: "changed" as const })),
  });

  /**
   * Otto's task, whose first turn changed `files` (written in his folder first, as his agent
   * writes them), its chat drawn in dark; `turns` are the turns after it.
   */
  async function setup(
    screen: Screen = {},
    given: {
      files?: Record<string, string | Uint8Array>;
      turns?: ScriptStep[][];
      clock?: ReturnType<typeof paced>["clock"];
    } = {},
  ) {
    const files = given.files ?? { [NOTE]: content, "guide.md": "# Guide\n" };
    const chat = await engineChat(
      [[changes("w1", Object.keys(files)), DONE], ...(given.turns ?? [])],
      given.clock ? { agent: { clock: given.clock } as never } : {},
    );
    const folder = join(chat.home, "bots", chat.botId);
    const write = (path: string, text: string | Uint8Array, changedAt?: number) => {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
      if (changedAt !== undefined) utimesSync(join(folder, path), changedAt, changedAt);
    };
    for (const [path, text] of Object.entries(files)) write(path, text);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Write the notes.",
      mode: "auto",
      attachmentIds: [],
    });
    await until(() => chat.task().status === "done" && chat.task().preview === "Done.");
    const drawn = await draw(chat.me.client, {
      runtime: engineRuntime(chat),
      task: chat.task(),
      dark: true,
      ...screen,
    });
    return { chat, drawn, write };
  }
  const details = (drawn: Drawn) => one(drawn, "task-info-details");
  const rowNamed = (drawn: Drawn, name: string) =>
    all(drawn, "task-file-row").find((node) =>
      String(node.props.accessibilityLabel).startsWith(name),
    );
  const noteRow = (drawn: Drawn) => rowNamed(drawn, `trail-${REDACTED}.txt`);
  const folderRow = (drawn: Drawn, name: string) =>
    all(drawn, "task-folder-row").find((node) => textOf(node).includes(name));
  const open = async (drawn: Drawn) => {
    const more = one(drawn, "chat-more");
    await act(async () =>
      more.props.onChoose({ nativeEvent: { id: "details", offer: more.props.menu.offer } }),
    );
  };
  const back = (drawn: Drawn, to: string) => press(buttons(drawn, `Back to ${to}`)[0]!);
  /** The reads of `kind` this phone asked the engine for. */
  const reads = (chat: EngineChat, kind: string) =>
    chat.me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === kind)
      .map((frame) => frame.payload as Record<string, unknown>);

  it("F-622: closing Task details returns focus to More in the system bar", async () => {
    const focused = vi.fn();
    const { drawn } = await setup({
      shape: {
        width: 459,
        height: 667,
        hasHinge: true,
        sizeClass: "compact",
        verticalBarEdge: "right",
        nativeBar: true,
        safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
        regions: [],
      },
      BarView: (props) => {
        if (props.focusItem) focused(props.focusItem);
        return createElement("NativeBar", { ...props, testID: "native-bar" });
      },
    });
    const barPress = (id: string) =>
      act(async () => one(drawn, "native-bar").props.onItemPress({ nativeEvent: { id } }));
    const bar = one(drawn, "native-bar");
    const more = (bar.props.items as BarProps["items"]).find((item) => item.id === "chat-more")!;
    await act(async () =>
      bar.props.onItemPress({
        nativeEvent: { id: more.id, choice: { id: "details", offer: more.menu!.offer } },
      }),
    );
    expect(one(drawn, "task-info")).toBeDefined();
    await barPress("back");
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(focused).toHaveBeenCalledExactlyOnceWith("chat-more");
  });

  it("F-321 F-448: a file the running turn changes is marked on its row and the open file is read again, then marked as the last run's", async () => {
    const pace = paced();
    const { chat, drawn, write } = await setup(
      {},
      { turns: [[changes("w2", [NOTE]), PAUSE, DONE]], clock: pace.clock },
    );
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);
    const before = reads(chat, "task.files.file").length;
    // The agent writes the file in Otto's folder, then reports the change, and the turn goes on.
    write(NOTE, "The file changed.");
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Change the notes.",
      mode: "auto",
      attachmentIds: [],
    });
    await waitForScreen(() =>
      all(drawn, "task-file-text").some((node) => textOf(node) === "The file changed."),
    );
    expect(reads(chat, "task.files.file").length).toBeGreaterThan(before);
    expect(chat.task().status).toBe("running");
    await back(drawn, "this task's files");
    expect(noteRow(drawn)!.props.accessibilityLabel).toContain("Changed this run");
    await act(() => pace.next());
    await waitForScreen(() =>
      String(noteRow(drawn)?.props.accessibilityLabel).includes("Changed last run"),
    );
  });

  it("F-618: swipes from the reader through its folders and info to chat without reading or focusing previews", async () => {
    const onRead = vi.fn();
    const { drawn } = await setup({ swipe: true, onRead });
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    await press(folderRow(drawn, "Otto's workspace")!);
    await waitForScreen(() => !!folderRow(drawn, "notes"));
    await press(folderRow(drawn, "notes")!);
    await waitForScreen(() => all(drawn, "task-file-row").length === 1);
    await press(one(drawn, "task-file-row"));
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);

    const drag = async () => {
      const commands = drawn.commands.length;
      const focused = native.focused.length;
      const read = onRead.mock.calls.length;
      const swipe = await startSwipe(swipeHandlers(drawn.renderer.root)[0]!);
      expect(swipe.captured).toBe(true);
      await swipe.move(240);
      expect(drawn.commands).toHaveLength(commands);
      expect(native.focused).toHaveLength(focused);
      expect(onRead).toHaveBeenCalledTimes(read);
      expect(native.gatewayRead.mock.lastCall?.[2]).toBe(false);
      return swipe;
    };

    const short = await drag();
    await short.release(35);
    expect(one(drawn, "task-file-preview")).toBeDefined();
    const reader = await drag();
    expect(textOf(drawn.renderer.root)).toContain(`trail-${REDACTED}.txt`);
    await reader.release(240);
    expect(one(drawn, "task-folder")).toBeDefined();
    await (await drag()).release(240);
    expect(textOf(one(drawn, "task-folder"))).toContain("Otto's workspace");
    await (await drag()).release(240);
    expect(details(drawn)).toBeDefined();
    await (await drag()).release(240);
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(one(drawn, "transcript")).toBeDefined();
    await waitForScreen(() => native.focused.includes("chat-more"));
    expect(native.gatewayRead.mock.lastCall?.[2]).toBe(true);
  });

  it("F-322: removes direction controls from file names and displayed paths without changing the path read", async () => {
    const path = "reports/notes‮txt.exe";
    const { chat, drawn } = await setup({}, { files: { [path]: "Not a program.\n" } });
    await open(drawn);
    await waitForScreen(() => all(drawn, "task-file-row").length === 1);
    const file = one(drawn, "task-file-row");
    expect(file.props.accessibilityLabel).toMatch(/^notes.txt\.exe/);
    expect(file.props.accessibilityLabel).not.toContain("‮");
    expect(textOf(file)).not.toContain("‮");
    await press(file);
    await waitForScreen(() => reads(chat, "task.files.file").length >= 1);
    expect(reads(chat, "task.files.file")[0]).toMatchObject({ path });
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);
    const preview = textOf(one(drawn, "task-file-preview"));
    expect(preview).toContain("reports/notestxt.exe");
    expect(preview).not.toContain("‮");
  });

  it.each([true, false])(
    "F-450: task info freezes the chat at the reader's place if following was %s",
    async (following) => {
      const { drawn } = await setup();
      const transcript = () => one(drawn, "transcript");
      await act(async () => {
        transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
        transcript().props.onContentSizeChange(390, 1000);
        transcript().props.onScroll({
          nativeEvent: {
            contentOffset: { y: following ? 300 : 50 },
            contentSize: { height: 1000 },
            layoutMeasurement: { height: 700 },
          },
        });
      });
      await open(drawn);
      scroll.scrollToEnd.mockClear();
      await act(async () => transcript().props.onContentSizeChange(390, 1200));
      expect(scroll.scrollToEnd).not.toHaveBeenCalled();
      await back(drawn, "chat");
      expect(scroll.scrollToEnd).not.toHaveBeenCalled();
      const at = (y: number) =>
        transcript().props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 1200 },
            layoutMeasurement: { height: 700 },
          },
        });
      await act(async () => at(480));
      expect(transcript().props.maintainScrollAtEnd).toBe(false);
      await act(async () => {
        transcript().props.onScrollBeginDrag();
        at(500);
      });
      expect(transcript().props.maintainScrollAtEnd).toBe(true);
    },
  );

  it("#3273: follows again when the whole reply received behind Task info fits on screen", async () => {
    const { drawn } = await setup();
    const transcript = () => one(drawn, "transcript");
    await act(async () => {
      transcript().props.onLayout(layout(0, 600));
      transcript().props.onContentSizeChange(390, 700);
    });
    await open(drawn);
    await act(async () => transcript().props.onContentSizeChange(390, 900));
    await back(drawn, "chat");
    await act(async () => transcript().props.onLayout(layout(0, 850)));
    expect(transcript().props.maintainScrollAtEnd).toBe(false);
    await act(async () => transcript().props.onLayout(layout(0, 900)));
    expect(transcript().props.maintainScrollAtEnd).toBe(true);
    expect(transcript().props.keyboardLiftBehavior).toBe("always");
    await act(async () => transcript().props.onContentSizeChange(390, 1100));
    expect(transcript().props.maintainScrollAtEnd).toBe(true);
  });

  it("#5925: a reply that comes behind Task info is left unread, and the chat counts as read again once it shows", async () => {
    const pace = paced();
    const { chat, drawn } = await setup({}, { turns: [[PAUSE, DONE]], clock: pace.clock });
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Tidy the notes.",
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => chat.task().status === "running");
    await open(drawn);
    await act(() => pace.next());
    await settle(() => chat.task().status === "done");
    expect(chat.task().unread).toBe(true);
    await back(drawn, "chat");
    expect(chat.sent("task.unseen")).toEqual([
      { taskId: chat.key, unseen: true },
      { taskId: chat.key, unseen: false },
    ]);
  });

  it("F-322 F-446: on an engine that lets this phone only read, opens task info, lists the files the task changed, and browses and sorts the bot's folders", async () => {
    native.window = { width: 350, height: 640, fontScale: 2, scale: 3 };
    // A phone joined with read access only, as the engine's client folds a connection without
    // `operate`: Task details and the file reads need no write.
    const { chat, drawn, write } = await setup({
      state: (state) => ({
        ...state,
        connection: { ...state.connection, engine: true, scopes: ["read"], canOperate: false },
      }),
    });
    // Older than the note the turn wrote, z after a.
    write("notes/a.txt", "A.\n", 1_600_000_000);
    write("notes/z.txt", "Z.\n", 1_700_000_000);
    expect(reads(chat, "task.files")).toEqual([]);
    expect(one(drawn, "chat-more").props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "More chat actions",
    });
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    expect(one(drawn, "task-info").props).toMatchObject({
      accessibilityViewIsModal: true,
      style: { position: "absolute" },
    });
    expect(textOf(details(drawn))).toContain("Last activity");
    expect(textOf(details(drawn))).toMatch(/Changed.*(trail|guide).*(trail|guide)/);
    expect(noteRow(drawn)!.props.accessibilityLabel).toContain(`${utf8Bytes(content).length} B`);
    expect(textOf(details(drawn))).not.toContain(SECRET);
    expect(reads(chat, "task.files.file")).toEqual([]);
    expect(reads(chat, "bot.workspace")).toEqual([]);
    await press(folderRow(drawn, "Otto's workspace")!);
    await waitForScreen(() => !!folderRow(drawn, "notes"));
    await press(folderRow(drawn, "notes")!);
    await waitForScreen(() => all(drawn, "task-file-row").length === 3);
    const names = () => all(drawn, "task-file-row").map(textOf).join();
    expect(names()).toMatch(/^a\.txt.*,trail.*,z\.txt/);
    await press(buttons(drawn, "Sort: Name")[0]!);
    const sort = native.sheet.at(-1)!;
    await act(async () => sort.choose(sort.options.indexOf("Modified, newest first")));
    expect(names()).toMatch(/^trail.*,z\.txt.*,a\.txt/);
    expect(reads(chat, "bot.workspace.file")).toEqual([]);
    await back(drawn, "Otto's workspace");
    await waitForScreen(() => !!folderRow(drawn, "notes"));
    await back(drawn, "this task's files");
    expect(noteRow(drawn)).toBeDefined();
  });

  it("F-320 F-449: replaces failed lists and previews on retry, and a PDF, read whole, opens and is shared", async () => {
    const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x01, 0x02, 0x80]);
    const { chat, drawn } = await setup({}, { files: { [NOTE]: content, "lease.pdf": pdf } });
    // The engine refuses the reads this phone sends while this is set.
    let refuse: string | null = "task.files";
    chat.held.rewrite = (frame) => {
      if (frame.kind !== refuse) return;
      const payload = frame.payload as { taskId?: string; path?: string };
      if (refuse === "task.files") payload.taskId = "gone";
      else payload.path = "nowhere.pdf";
    };
    await open(drawn);
    await waitForScreen(() => all(drawn, "task-files-error").length === 1);
    refuse = null;
    await press(buttons(drawn, "Try again")[0]!);
    await waitForScreen(() => !!rowNamed(drawn, "lease.pdf"));
    expect(all(drawn, "task-files-error")).toHaveLength(0);
    refuse = "task.files.file";
    await press(rowNamed(drawn, "lease.pdf")!);
    await waitForScreen(() => all(drawn, "task-files-error").length === 1);
    refuse = null;
    await press(buttons(drawn, "Try again")[0]!);
    await waitForScreen(
      () =>
        all(drawn, "task-files-error").length === 0 &&
        textOf(one(drawn, "task-file-preview")).includes(`${pdf.length} B`),
    );
    const preview = textOf(one(drawn, "task-file-preview"));
    expect(preview).toContain("lease.pdf");
    expect(preview).toContain(`${pdf.length} B`);
    expect(preview).toContain("PDF");
    expect(preview).not.toContain("can't be shown here");
    for (const action of ["Preview", "Share", "Save to Files"])
      expect(buttons(drawn, action)).toHaveLength(1);
  });

  it("F-319 F-450: sends the original bytes to both share actions, deletes the file after the sheet ends, and keeps the same chat mounted", async () => {
    const { drawn } = await setup();
    const transcript = one(drawn, "transcript");
    const remove = vi.fn<(name: string) => void>();
    const written: Array<{ name: string; bytes: Uint8Array }> = [];
    const saved = { end: "completed", activityType: SAVE_TO_FILES } as const;
    const activity = deferred<typeof saved>();
    const sheet = vi.fn(async () => saved).mockImplementationOnce(() => activity.promise);
    drawn.runtime.runtime.shareFile = createSharing({
      newName: () => "file",
      list: () => [],
      remove,
      sheet,
      cancel: () => {},
      later: () => {},
      photosOff: () => false,
      write: async (_folder, name, bytes) => {
        written.push({ name, bytes });
        return "preview-file";
      },
    }).share;
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);
    expect(textOf(one(drawn, "task-file-text"))).toBe(content.replace(SECRET, REDACTED));
    expect(textOf(one(drawn, "task-file-preview"))).not.toContain(SECRET);
    await press(buttons(drawn, "Share")[0]!);
    expect(sheet).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => activity.resolve(saved));
    await press(buttons(drawn, "Save to Files")[0]!);
    expect(written).toEqual(
      Array(2).fill({
        name: `trail-${REDACTED}.txt`,
        bytes: utf8Bytes(content),
      }),
    );
    expect(sheet).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls).toEqual([["file"], ["file"]]);
    scroll.scrollTo.mockClear();
    let chat = transcript.parent!;
    while (chat.props.accessibilityElementsHidden === undefined) chat = chat.parent!;
    expect(chat.props.accessibilityElementsHidden).toBe(true);
    await back(drawn, "this task's files");
    await back(drawn, "chat");
    expect(one(drawn, "transcript")).toBe(transcript);
    expect(chat.props.accessibilityElementsHidden).toBe(false);
    await waitForScreen(() => native.focused.at(-1) === "chat-more");
    expect(scroll.scrollTo).not.toHaveBeenCalled();
  });

  it("#1862: a More choice saved before the connection changed cannot open Task details", async () => {
    const { chat, drawn } = await setup();
    const { offer, rows } = one(drawn, "chat-more").props.menu;
    expect(rows).toContainEqual(expect.objectContaining({ id: "details", title: "Task details" }));
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      }));
    });
    const more = one(drawn, "chat-more");
    expect(more.props.menu.offer).not.toBe(offer);
    await act(async () => more.props.onChoose({ nativeEvent: { id: "details", offer } }));
    expect(native.alert).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("This task changed"),
    );
    expect(all(drawn, "task-info")).toHaveLength(0);
  });

  it("drops a result from a reader that left, and closes task info when the connection changes", async () => {
    const { chat, drawn, write } = await setup();
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    // The engine's answer to the read waits until the reader has left.
    write(NOTE, "Old file read");
    chat.held.hold();
    await press(noteRow(drawn)!);
    await waitForScreen(() => reads(chat, "task.files.file").length === 1);
    await back(drawn, "this task's files");
    await act(() => chat.held.release());
    await act(() => sleep(30));
    expect(all(drawn, "task-file-text")).toHaveLength(0);
    chat.held.hold();
    await press(noteRow(drawn)!);
    await waitForScreen(() => reads(chat, "task.files.file").length === 2);
    expect(all(drawn, "task-file-text")).toHaveLength(0);
    // The chat's connection moves to another target while a preview is on its way.
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      }));
    });
    await act(() => chat.held.release());
    await act(() => sleep(30));
    expect(all(drawn, "task-info")).toHaveLength(0);
    expect(one(drawn, "chat-more").props.menu.rows).toEqual([]);
  });

  it("#8716: back from iPhone Settings with Photos on, a task file no longer says it is off", async () => {
    const { drawn } = await setup();
    const photosOff = vi.fn(() => true);
    Object.assign(drawn.runtime.runtime, {
      photosOff,
      shareFile: () => Promise.reject(new Error(SHARE_WORDS.photosOff)),
    });
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);
    await press(buttons(drawn, "Share")[0]!);
    for (const off of [true, false]) {
      photosOff.mockReturnValue(off);
      await press(one(drawn, "open-iphone-settings"));
      await act(async () => {
        for (const change of [...native.appChanges]) change("active");
      });
      expect(all(drawn, "open-iphone-settings")).toHaveLength(off ? 1 : 0);
    }
    expect(all(drawn, "task-files-error")).toHaveLength(0);
  });

  it("holds Share and Save to Files after reconnect until the open file is read again", async () => {
    const { chat, drawn, write } = await setup();
    const shareFile = vi.fn<Runtime["shareFile"]>(async () => "saved");
    drawn.runtime.runtime.shareFile = shareFile;
    await open(drawn);
    await waitForScreen(() => !!noteRow(drawn));
    await press(noteRow(drawn)!);
    await waitForScreen(() => all(drawn, "task-file-text").length === 1);
    const share = () => buttons(drawn, "Share")[0]!;
    const save = () => buttons(drawn, "Save to Files")[0]!;
    expect(share().props.disabled).toBe(false);
    expect(save().props.disabled).toBe(false);
    const before = chat.me.client.state.connection.connectedAt;
    // Once the connection is back, the open file is read again, and the engine refuses it.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "task.files.file") (frame.payload as { path: string }).path = "gone.txt";
    };
    chat.me.sockets.at(-1)!.socket.terminate();
    await waitForScreen(() => {
      // The client's wait before it dials again, on its own clock.
      chat.me.clock.advance(1_000);
      const { connection } = chat.me.client.state;
      return (
        connection.status === "connected" &&
        connection.connectedAt !== before &&
        all(drawn, "task-files-error").length === 1
      );
    });
    expect(all(drawn, "task-file-text")).toHaveLength(1);
    expect(share().props.disabled).toBe(true);
    expect(save().props.disabled).toBe(true);
    await press(share());
    await press(save());
    expect(shareFile).not.toHaveBeenCalled();

    chat.held.rewrite = null;
    write(NOTE, "From the new socket.");
    await press(buttons(drawn, "Try again")[0]!);
    await waitForScreen(() => share().props.disabled === false);
    await press(save());
    expect(shareFile).toHaveBeenCalledWith(
      `trail-${REDACTED}.txt`,
      utf8Bytes("From the new socket."),
      expect.any(Object),
    );
  });
});
