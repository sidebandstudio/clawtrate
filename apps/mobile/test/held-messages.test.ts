// Touching and holding a message on iPhone (#54), rendered: the real chat, its composer and the
// bot's markdown over a real engine in this process (fixtures/engine-chat.ts), whose agent answers
// your message. React Native's components are host elements that keep their props, as in
// composer.test.ts; the system's sheet is a list of the sheets asked for, and the clipboard a list
// of what was put on it. A hold is the press-in and the long press iOS reports for it.

import { createStore, type BridgeCommand, type ClawtrateState, type Task } from "@clawtrate/core";
import {
  act,
  createElement,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { mount, stubAnimationFrames } from "./fixtures/render.ts";
import type { ChatMenuRow } from "../src/presentation/chat-menu.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connected, peer } from "../../../packages/engine-client/test/engine.ts";
import { deferred, memoryStorage, sleep, until } from "../../../packages/core/test/helpers.ts";
import { fullDate } from "../../../packages/ui/src/format.ts";
import { messageOf } from "../../../packages/ui/src/message-words.ts";
import type { Attached } from "../src/attached.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, type Drafts } from "../src/drafts.ts";
import { dropQuotes } from "../../../packages/ui/src/quotes.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { RuntimeContext } from "../src/runtime.ts";
import { ReplyBar } from "../src/components/MessageActions.tsx";
import { InlineQuoteBar } from "../src/components/ReplyQuotes.tsx";
import { replyWords } from "../src/reply-quotes.ts";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import { engineChat, type EngineChat } from "./fixtures/engine-chat.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  announced: [] as string[],
  focused: [] as unknown[],
  sheets: [] as Sheet[],
  copied: [] as string[],
  copies: true,
  reduceMotion: false,
  /** iOS's answer on Reduce Motion, when a test holds it; else `reduceMotion` at once. */
  reduceMotionAnswer: null as Promise<boolean> | null,
  /** The app in the foreground, or not. */
  appState: "active",
  /** Times the app put an open sheet away. */
  dismissed: 0,
  /** A file being sent is read once this settles, when a test holds it. */
  reading: null as Promise<void> | null,
  /** The person's text size, 1 for the default. */
  fontScale: 1,
  keyboard: 0,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: {
      dismiss: () => {},
      addListener: () => ({ remove: () => {} }),
      metrics: () => (native.keyboard ? { height: native.keyboard } : undefined),
    },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({
      width: native.keyboard ? 375 : 390,
      height: native.keyboard ? 667 : 844,
      fontScale: native.fontScale,
      scale: 3,
    }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => void (native.dismissed += 1),
    },
    AppState: {
      get currentState() {
        return native.appState;
      },
      addEventListener: () => ({ remove: () => {} }),
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: (node: unknown, event: string) => {
        if (event === "focus") native.focused.push(node);
      },
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: () =>
        native.reduceMotionAnswer ?? Promise.resolve(native.reduceMotion),
    },
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
    if (!native.copies) throw new Error("no pasteboard");
    return true;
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
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/RoutineHarbour.tsx", () => ({ RoutineHarbour: "RoutineHarbour" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The chat's read of its task has tests of its own (engine-task-read.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** A credential the engine echoes back: it is never shown, nor copied. */
const SECRET = "held-token-7f3a9c2e";
const BOT_TEXT = "It is 91% full. See [the report](https://example.com/report).";

beforeEach(() => {
  native.announced = [];
  native.focused = [];
  native.sheets = [];
  native.copied = [];
  native.copies = true;
  native.reduceMotion = false;
  native.reduceMotionAnswer = null;
  native.appState = "active";
  native.dismissed = 0;
  native.reading = null;
  native.fontScale = 1;
  native.keyboard = 0;
  stubAnimationFrames();
});

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null;

type Screen = {
  task?: Task;
  dark?: boolean;
  covered?: boolean;
  /** The chat's clock. */
  now?: number;
  /** The app runs on an engine (`Runtime.engine`); only the first screen drawn sets it. */
  engine?: true;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** Run in the commit that draws this screen, before its passive effects. */
  during?: () => void;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  attached: Attached;
  update: (screen: Screen) => Promise<void>;
};

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
/** Your bubble, and the bot's. */
const yours = (drawn: Drawn) => one(drawn, "turn-user");
const theirs = (drawn: Drawn) => one(drawn, "turn-bot");

/** The context menu the last hold opened, and how many sheets the system had been asked for then. */
let held: { menu: HeldMenuShown | undefined; sheets: number; sub?: ChatMenuRow } = {
  menu: undefined,
  sheets: 0,
};
/** Touch and hold a bubble: the system's context menu it opens. */
async function hold(_drawn: Drawn, bubble: ReactTestInstance) {
  held = { menu: heldMenu(bubble), sheets: native.sheets.length };
}
/** A sheet asked for since the last hold, as VoiceOver's React asks for its reactions. */
const sheetSince = () => (native.sheets.length > held.sheets ? native.sheets.at(-1) : undefined);
/** The last menu or sheet: its title and its choices, a submenu's after its own, but Cancel. */
function sheet() {
  const last = sheetSince();
  if (!last)
    return held.sub
      ? { title: held.sub.title, choices: held.sub.rows!.map((row) => row.title) }
      : { title: held.menu!.menu.title, choices: held.menu!.titles };
  const { options, cancelButtonIndex, title } = last.options;
  expect(options[cancelButtonIndex!]).toBe("Cancel");
  return { title, choices: options.filter((_, index) => index !== cancelButtonIndex) };
}
/** Choose in the last menu or sheet by its words, at once, outside React's act. */
function chooseNow(label: string | RegExp) {
  const last = sheetSince();
  if (!last) {
    const sub = held.menu!.menu.rows.find((row) => row.rows && row.title === label);
    if (sub) held.sub = sub;
    return held.menu!.chooseNow(label);
  }
  const index = last.options.options.findIndex((each) =>
    typeof label === "string" ? each === label : label.test(each),
  );
  expect(index, String(label)).toBeGreaterThanOrEqual(0);
  last.choose(index);
}
/** Choose in the last sheet by the words on its button. */
async function choose(label: string | RegExp) {
  await act(async () => chooseNow(label));
}
const field = (drawn: Drawn) => one(drawn, "composer-field");
const type = (drawn: Drawn, text: string) => act(async () => field(drawn).props.onChangeText(text));
/** The badges under the messages: emoji, count, and whether one is yours. */
const badges = (drawn: Drawn) =>
  all(drawn, "reaction").map((node) => ({
    label: node.props.accessibilityLabel as string,
    role: node.props.accessibilityRole as string,
    text: textOf(node),
  }));
/** Everything drawn that a person can read or hear: text and accessible names. */
function shownWords(drawn: Drawn): string {
  const labels = drawn.renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  const values = drawn.renderer.root
    .findAll((node) => typeof node.props.value === "string")
    .map((node) => node.props.value as string);
  return [textOf(drawn.renderer.root), ...labels, ...values].join("\n");
}
/** The bot's bubble's parts VoiceOver reads, with the actions each offers. */
const spokenParts = (drawn: Drawn) =>
  theirs(drawn).findAll(
    (node) => typeof node.type === "string" && Array.isArray(node.props.accessibilityActions),
  );

// On the engine: your message and Otto's answer on a real engine in this process
// (fixtures/engine-chat.ts), the chat drawn over its client. The engine keeps a reply's reference,
// so its sheet has Reply; it cuts no message, so nothing is read whole from Show all.

const YOU = `Is the disk full?\nMy token is ${SECRET}`;

/** Your `you` and Otto's answer of `reply` on an engine, the turn ended. */
async function onEngine(options: { you?: string; reply?: string } = {}): Promise<EngineChat> {
  const chat = await engineChat([[{ type: "say", pieces: [options.reply ?? BOT_TEXT] }]]);
  await chat.session.apply({
    type: "sendMessage",
    key: chat.key,
    text: options.you ?? YOU,
    mode: "auto",
    attachmentIds: [],
  });
  const items = () => chat.me.client.state.transcripts[chat.key]?.items ?? [];
  await settle(
    () =>
      chat.task().status === "done" &&
      items().some((item) => item.role === "assistant") &&
      items().some((item) => item.role === "user"),
  );
  return chat;
}
/** The message of `role` in the engine's transcript. */
const itemOf = (chat: EngineChat, role: "user" | "assistant") =>
  chat.me.client.state.transcripts[chat.key]!.items.find((item) => item.role === role)!;

/**
 * The task's chat over the engine's client, drawn from its state as it changes; `refuse` and
 * `answer` stand in for the runtime's answer to a command, and `storage` is where its drafts are
 * kept.
 */
async function drawEngine(
  chat: EngineChat,
  screen: Screen & {
    onOpenTask?: (target: { key: string }) => void;
    refuse?: (command: BridgeCommand) => Error | null;
    answer?: (command: BridgeCommand) => Promise<unknown> | null;
    storage?: ReturnType<typeof memoryStorage>;
  } = {},
): Promise<Drawn> {
  const client = chat.me.client;
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: SECRET }));
  const drafts = createDrafts(
    screen.storage ?? memoryStorage(),
    client.store,
    undefined,
    secrets.redact,
  );
  const commands: BridgeCommand[] = [];
  const runtime = chat.runtime({
    threadReads: createStore<readonly string[]>([]),
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = screen.refuse?.(command);
      if (refused) return Promise.reject(refused);
      return screen.answer?.(command) ?? chat.session.apply(command);
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    drafts,
  } as never);
  function Live({ task, covered = false, state: shape, now = 0 }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(live) : live,
      bot: chat.bot(),
      ...(screen.onOpenTask && { onOpenTask: screen.onOpenTask }),
      task: task ?? live.tasksByBot[chat.botId]!.find((each) => each.key === chat.key)!,
      now,
      onBack: () => {},
      onRead: () => {},
      covered,
    });
  }
  /** After the chat in the tree: its layout effect runs once the chat's have, in the commit. */
  function During({ during }: { during?: (() => void) | undefined }) {
    useLayoutEffect(() => during?.());
    return null;
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light") },
        createElement(Live, each),
        each.during ? createElement(During, { during: each.during }) : null,
      ),
    );
  const renderer = await mount(tree(screen), { createNodeMock });
  return {
    renderer,
    commands,
    drafts,
    attached: runtime.attached,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
}
/** Another device of the person's on the same engine, with the task open. */
async function another(chat: EngineChat) {
  const other = await peer(chat.address);
  await connected(other.client);
  await other.apply({ type: "openSession", key: chat.key });
  return other;
}
/** The texts of the messages this phone sent the engine. */
const sentOn = (chat: EngineChat) =>
  (chat.sent("message.send") as Array<{ text: string }>).map((each) => each.text);

describe("touching and holding a message on iPhone, on the engine (#54)", () => {
  it("F-243 #3417: opens the system's context menu headed by when the message was stored, with Reply, React, Copy and Select Text", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await hold(drawn, yours(drawn));
    expect(sheet()).toEqual({
      title: fullDate(itemOf(chat, "user").timestamp!),
      choices: ["Reply", "React", "Copy", "Select Text", "Make Routine"],
    });
    await hold(drawn, theirs(drawn));
    expect(sheet()).toEqual({
      title: fullDate(itemOf(chat, "assistant").timestamp!),
      choices: ["Reply", "React", "Copy", "Select Text"],
    });
  });

  it("F-243: Copy puts the message's text on the clipboard as the desktop's Copy text takes it, scrubbed as the chat shows it, and says so", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await hold(drawn, yours(drawn));
    await choose("Copy");
    // The desktop's Copy text takes `messageOf`'s text; the chat shows it scrubbed.
    await settle(() => native.copied.length === 1);
    const transcript = chat.me.client.state.transcripts[chat.key]!;
    const desktop = messageOf(transcript, itemOf(chat, "user").id)!.text;
    expect(desktop).toContain(SECRET);
    expect(native.copied).toEqual([desktop.replaceAll(SECRET, REDACTED)]);
    expect(native.copied).toEqual([`Is the disk full?\nMy token is ${REDACTED}`]);
    expect(native.announced).toContain("Copied text");
    await hold(drawn, theirs(drawn));
    await choose("Copy");
    await settle(() => native.copied.length === 2);
    // The bot's markdown as it was written, not as drawn.
    expect(native.copied[1]).toBe(BOT_TEXT);
    // A clipboard that refuses: the desktop's words.
    native.copies = false;
    await hold(drawn, theirs(drawn));
    await choose("Copy");
    await settle(() => native.announced.includes("Couldn't copy."));
    expect(drawn.commands.some((command) => command.type === "readHistoryItem")).toBe(false);
  });

  it("#8740: Copy, whole or of a selection, gives a linked file's words and not its address inside Clawtrate", async () => {
    const link = "[the watering list](clawtrate://file/engine-1/task-1/file-1)";
    const chat = await onEngine({ reply: `Print ${link} before Friday.` });
    const drawn = await drawEngine(chat);
    await press(one(drawn, "message-copy"));
    await settle(() => native.copied.length === 1);
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    await press(one(drawn, "select-copy"));
    await settle(() => native.copied.length === 2);
    const words = "Print the watering list before Friday.";
    expect(native.copied).toEqual([words, words]);
    // A selection that starts inside the link's words and goes on past it.
    await act(async () =>
      one(drawn, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: words.indexOf("list"), end: words.length } },
      }),
    );
    await press(one(drawn, "select-copy"));
    await settle(() => native.copied.length === 3);
    expect(native.copied[2]).toBe("list before Friday.");
  });

  it("#9016: Select Text shows a linked file's words and not its address, and quotes what is selected there", async () => {
    const link = "[the watering list](clawtrate://file/engine-1/task-1/file-1)";
    const drawn = await drawEngine(await onEngine({ reply: `Print ${link} before Friday.` }));
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    const field = one(drawn, "select-text-field").props;
    const words = "Print the watering list before Friday.";
    expect(field.value).toBe(words);
    await act(async () =>
      field.onSelectionChange({
        nativeEvent: { selection: { start: words.indexOf("list"), end: words.length } },
      }),
    );
    await press(one(drawn, "select-quote"));
    expect(one(drawn, "quote-excerpt").props.accessibilityLabel).toContain(": list before Friday.");
  });

  it("F-243: a deleted message can't be copied from an open menu", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await hold(drawn, theirs(drawn));
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [chat.key]: { ...state.transcripts[chat.key]!, items: [] },
        },
      }));
      chooseNow("Copy");
    });
    expect(native.copied).toEqual([]);
    expect(native.announced).not.toContain("Copied text");
  });

  it("F-243: Select Text closes when the message is deleted", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    expect(all(drawn, "select-text")).toHaveLength(1);
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [chat.key]: { ...state.transcripts[chat.key]!, items: [] },
        },
      }));
    });
    expect(all(drawn, "select-text")).toHaveLength(0);
  });

  it("F-243 F-260: Select Text shows the text to select; Add to Chat puts the selection into the composer as a block quote after the draft, and Copy copies the selection", async () => {
    native.reduceMotion = true;
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await type(drawn, "Half a thought");
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    const shown = one(drawn, "select-text-field");
    expect(shown.props).toMatchObject({ value: BOT_TEXT, editable: false, multiline: true });
    // Under Reduce Motion it fades in rather than sliding.
    await act(async () => {});
    const sheets = drawn.renderer.root.findAll((node) => (node.type as unknown) === "Modal");
    expect(sheets.map((node) => node.props)).toMatchObject([
      { visible: true, presentationStyle: "pageSheet", animationType: "fade" },
    ]);
    await act(async () =>
      shown.props.onSelectionChange({ nativeEvent: { selection: { start: 0, end: 15 } } }),
    );
    await press(one(drawn, "select-copy"));
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual(["It is 91% full."]);
    await press(one(drawn, "add-to-chat"));
    expect(all(drawn, "select-text")).toHaveLength(0);
    expect(field(drawn).props.value).toBe("Half a thought\n\n> It is 91% full.\n\n");
    // Sent, the quote reads as one in your bubble and goes as typed.
    await type(drawn, `${field(drawn).props.value as string}Is it?`);
    await press(one(drawn, "send"));
    await settle(() => sentOn(chat).length === 2);
    expect(sentOn(chat)[1]).toBe("Half a thought\n\n> It is 91% full.\n\nIs it?");
    await settle(() => all(drawn, "sent-quote").length === 1);
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["It is 91% full."]);
    expect(drawn.commands.some((command) => command.type === "readHistoryItem")).toBe(false);
  });

  it("Select Text fades in until iOS has said Reduce Motion is off, and slides once it has", async () => {
    const answer = deferred<boolean>();
    native.reduceMotionAnswer = answer.promise;
    const drawn = await drawEngine(await onEngine());
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    const modal = () => drawn.renderer.root.findByType("Modal" as never);
    // The sheet is shown with the motion iOS starts it with, before the answer comes.
    expect(modal().props).toMatchObject({ visible: true, animationType: "fade" });
    await act(async () => answer.resolve(false));
    expect(modal().props.animationType).toBe("slide");
  });

  it('F-260: a line starting with ">" typed in the composer is sent as written and reads as a block quote', async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    await type(drawn, "> The disk is fine.\nAre you sure?");
    await press(one(drawn, "send"));
    await settle(() => sentOn(chat).length === 2);
    expect(sentOn(chat)[1]).toBe("> The disk is fine.\nAre you sure?");
    await settle(() => all(drawn, "sent-quote").length === 1);
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["The disk is fine."]);
  });

  it('F-260: your history\'s ">" lines read as block quotes, the lines between as written', async () => {
    const drawn = await drawEngine(
      await onEngine({ you: "> The disk is fine.\n> Mostly.\n\nAre you sure?" }),
    );
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["The disk is fine.\nMostly."]);
    expect(textOf(yours(drawn))).toBe("The disk is fine.\nMostly.Are you sure?");
  });

  it("F-283: a reaction chosen from a sheet opened earlier acts on the reaction as it is then", async () => {
    const chat = await onEngine();
    const other = await another(chat);
    const drawn = await drawEngine(chat);
    const reply = itemOf(chat, "assistant").id;
    await hold(drawn, theirs(drawn));
    await choose("React");
    // While the sheet is open, the same person reacts with 👍 on another device.
    await act(() =>
      other.apply({
        type: "setReaction",
        key: chat.key,
        messageId: reply,
        emoji: "👍",
        remove: false,
      }),
    );
    await settle(
      () => chat.me.client.state.transcripts[chat.key]?.reactions?.[reply]?.[0]?.mine === true,
    );
    await choose(/Thumbs up/);
    await settle(() => chat.sent("message.react").length === 1);
    expect(chat.sent("message.react")[0]).toEqual({ messageId: reply, emoji: "👍", remove: true });
  });

  it("F-283: React offers the desktop's reactions; the badge shows at once with its count, is counted once when the engine's word comes, and pressing yours again removes it", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    const reply = itemOf(chat, "assistant").id;
    await hold(drawn, theirs(drawn));
    await choose("React");
    expect(sheet().choices).toEqual([
      "👍 Thumbs up",
      "❤️ Heart",
      "😂 Laughing",
      "🎉 Party",
      "👀 Looking",
      "🙏 Thank you",
    ]);
    chat.held.hold();
    await choose(/Thumbs up/);
    // At once, before the engine answers.
    expect(badges(drawn)).toEqual([
      { label: "👍 1 reaction, yours among them. Remove yours", role: "button", text: "👍1" },
    ]);
    await settle(() => chat.sent("message.react").length === 1);
    expect(chat.sent("message.react")[0]).toEqual({ messageId: reply, emoji: "👍" });
    await act(() => chat.held.release());
    await settle(() => native.announced.includes("Reacted 👍"));
    expect(badges(drawn).map((badge) => badge.text)).toEqual(["👍1"]);
    // Pressed again, yours goes, at once.
    await press(one(drawn, "reaction"));
    expect(badges(drawn)).toEqual([]);
    await settle(() => native.announced.includes("Removed 👍"));
    expect(chat.sent("message.react")[1]).toEqual({ messageId: reply, emoji: "👍", remove: true });
    expect(badges(drawn)).toEqual([]);
  });

  it("F-283: a reaction refused goes back, and the chat says why, scrubbed", async () => {
    const chat = await onEngine();
    const refusing = { now: true };
    const drawn = await drawEngine(chat, {
      refuse: (command) =>
        command.type === "setReaction" && refusing.now
          ? new Error(`Not for ${SECRET} today`)
          : null,
    });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Party/);
    const words = `Couldn't react: Not for ${REDACTED} today`;
    await settle(() => native.announced.includes(words));
    expect(badges(drawn)).toEqual([]);
    expect(textOf(one(drawn, "reaction-refused"))).toBe(words);
    // The next choice takes the words away.
    refusing.now = false;
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Party/);
    expect(all(drawn, "reaction-refused")).toHaveLength(0);
  });

  it("F-283: a reaction made on another device shows under its message, on its side, and goes live", async () => {
    const chat = await onEngine();
    const other = await another(chat);
    const drawn = await drawEngine(chat);
    expect(badges(drawn)).toEqual([]);
    await act(() =>
      other.apply({
        type: "setReaction",
        key: chat.key,
        messageId: itemOf(chat, "user").id,
        emoji: "👀",
        remove: false,
      }),
    );
    await settle(() => badges(drawn).length === 1);
    expect(badges(drawn)).toEqual([
      { label: "👀 1 reaction, yours among them. Remove yours", role: "button", text: "👀1" },
    ]);
    // Under your message, on your side.
    expect(one(drawn, "reactions").props.style).toMatchObject({ justifyContent: "flex-end" });
  });

  it("F-283: a badge's press writes only as a sheet's choice would: where the chat was opened, in front", async () => {
    const chat = await onEngine();
    const other = await another(chat);
    const drawn = await drawEngine(chat);
    const mine = itemOf(chat, "user").id;
    await act(() =>
      other.apply({
        type: "setReaction",
        key: chat.key,
        messageId: mine,
        emoji: "👀",
        remove: false,
      }),
    );
    await settle(() => badges(drawn).length === 1);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    // A connection that hasn't said which it is yet: the badge stays, and writes nothing.
    const naming = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
    });
    await drawn.update({ state: naming });
    await press(one(drawn, "reaction"));
    // Out of the front: nothing either.
    await drawn.update({});
    native.appState = "background";
    await press(one(drawn, "reaction"));
    expect(reactions()).toEqual([]);
    native.appState = "active";
    await press(one(drawn, "reaction"));
    expect(reactions()).toEqual([
      { type: "setReaction", key: chat.key, messageId: mine, emoji: "👀", remove: true },
    ]);
  });

  it("#3417: in a bot's bubble, a hold on a sideways scroller's content opens the bubble's menu", async () => {
    // React Native's iOS scroll view doesn't scroll while a view above it holds the touch.
    const wide = [
      "| Disk | Used | Log |",
      "| --- | --- | --- |",
      "| root | 61% | [the log](https://example.com/log) |",
      "",
      "```",
      "df -h /",
      "```",
    ].join("\n");
    const drawn = await drawEngine(await onEngine({ reply: wide }));
    const bubble = theirs(drawn);
    const scrollers = bubble.findAll(
      (node) => (node.type as unknown) === "ScrollView" && node.props.horizontal === true,
    );
    expect(scrollers).toHaveLength(2);
    for (const [scroller, word] of [
      [scrollers[0]!, "61%"],
      [scrollers[1]!, "df -h /"],
    ] as const) {
      const at = scroller.find(
        (node) => (node.type as unknown) === "Text" && textOf(node) === word,
      );
      expect(at).toBeDefined();
    }
    // The bubble's whole-message menu sits on its footer (`message-actions`), leaving text free to
    // select while horizontal scrollers still scroll sideways.
    expect(heldMenu(bubble)?.titles).toEqual(["Reply", "React", "Copy", "Select Text"]);
    // The link in the table keeps its own presses, below the hold.
    const link = bubble.find(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
    );
    expect(link.props.onPress).toBeTypeOf("function");
    expect(link.props.onLongPress).toBeTypeOf("function");
  });

  it("VoiceOver has the sheet's choices as custom actions: on your bubble, and on each part of the bot's, whose link keeps its own presses", async () => {
    const drawn = await drawEngine(await onEngine());
    const offered = [
      { name: "reply", label: "Reply" },
      { name: "react", label: "React" },
      { name: "copy", label: "Copy" },
      { name: "select", label: "Select Text" },
    ];
    expect(yours(drawn).props).toMatchObject({
      accessible: true,
      accessibilityActions: [...offered, { name: "routine", label: "Make Routine" }],
    });
    // The bot's bubble is not one element: its parts keep their own, links among them.
    expect(theirs(drawn).props.accessible).toBe(false);
    const parts = spokenParts(drawn);
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) expect(part.props.accessibilityActions).toEqual(offered);
    const link = theirs(drawn).find(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
    );
    expect(link.props.onPress).toBeTypeOf("function");
    expect(link.props.onLongPress).toBeTypeOf("function");
    // An action does what the sheet's choice does, and opens no sheet.
    await act(async () =>
      parts[0]!.props.onAccessibilityAction({ nativeEvent: { actionName: "copy" } }),
    );
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([BOT_TEXT]);
    await act(async () =>
      yours(drawn).props.onAccessibilityAction({ nativeEvent: { actionName: "select" } }),
    );
    expect(all(drawn, "select-text")).toHaveLength(1);
    expect(native.sheets).toEqual([]);
  });

  it("a sheet acts only where it was opened: a choice once the chat left its task or its connection, was put away or left the front does nothing", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    // Another task, not open here: with no history drawn the sheet is put away.
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({ task: { ...chat.task(), key: "another-task", title: "Backups" } });
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    // Back on the task, the chat reads its history again.
    await drawn.update({});
    await settle(() => all(drawn, "turn-bot").length === 1);
    // Another connection, with the same task and message ids: the open sheet is put away, and
    // its choice does nothing.
    await hold(drawn, theirs(drawn));
    await choose("React");
    const replaced = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-engine" },
    });
    await drawn.update({ state: replaced });
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    await drawn.update({});
    // A connection that hasn't said which it is yet: the sheet stays, and nothing that writes
    // goes, until it is the same one again.
    const naming = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
    });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({ state: naming });
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    await drawn.update({});
    // The task's history gone with the chat still drawn: the sheet is put away, as what its
    // choices act in is let go, and its choice does nothing.
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: (state) => ({ ...state, transcripts: {} }) });
    await choose("Copy");
    await drawn.update({});
    // The app out of the front: nothing.
    await hold(drawn, theirs(drawn));
    native.appState = "background";
    await choose("Copy");
    native.appState = "active";
    // The chat gone: its sheet is put away, and its choice does nothing.
    await hold(drawn, theirs(drawn));
    await act(async () => drawn.renderer.unmount());
    await choose("Copy");
    await act(() => sleep(20));
    expect(native.copied).toEqual([]);
    expect(reactions()).toEqual([]);
  });

  it("a sheet's choice made in the very commit that leaves its task or connection, before the passive effects, does nothing", async () => {
    const chat = await onEngine();
    const drawn = await drawEngine(chat);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({
      task: { ...chat.task(), key: "another-task", title: "Backups" },
      during: () => chooseNow(/Thumbs up/),
    });
    await drawn.update({});
    await settle(() => all(drawn, "turn-bot").length === 1);
    await hold(drawn, theirs(drawn));
    await choose("React");
    const replaced = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-engine" },
    });
    await drawn.update({ state: replaced, during: () => chooseNow(/Thumbs up/) });
    await act(() => sleep(20));
    expect(reactions()).toEqual([]);
  });

  it("Copy still copies while the connection has yet to say which it is", async () => {
    const drawn = await drawEngine(await onEngine());
    const naming = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
    });
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: naming });
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([BOT_TEXT]);
  });

  it("a choice that writes, once the connection no longer writes, does nothing; Copy still copies", async () => {
    const drawn = await drawEngine(await onEngine());
    const reading = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canOperate: false },
    });
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: reading });
    const asked = native.sheets.length;
    await choose("React");
    expect(native.sheets).toHaveLength(asked);
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["Copy", "Select Text"]);
    await drawn.update({});
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([BOT_TEXT]);
  });

  it("F-243: Select Text on a connection that only reads has Copy and no Add to Chat, and Done closes it", async () => {
    const reading = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canOperate: false, canManage: false },
    });
    const drawn = await drawEngine(await onEngine(), { state: reading });
    await hold(drawn, yours(drawn));
    expect(sheet().choices).toEqual(["Copy", "Select Text"]);
    await choose("Select Text");
    expect(one(drawn, "select-text-field").props.value).toBe(
      `Is the disk full?\nMy token is ${REDACTED}`,
    );
    expect(all(drawn, "add-to-chat")).toHaveLength(0);
    // Its buttons are 44 points tall.
    const copy = one(drawn, "select-copy");
    expect(Object.assign({}, ...[copy.props.style({ pressed: false })].flat(2))).toMatchObject({
      minHeight: 44,
    });
    await press(one(drawn, "select-text-done"));
    expect(all(drawn, "select-text")).toHaveLength(0);
  });

  it("F-283: on a connection that only reads, reactions show under their message and are not buttons", async () => {
    const chat = await onEngine();
    const other = await another(chat);
    await other.apply({
      type: "setReaction",
      key: chat.key,
      messageId: itemOf(chat, "assistant").id,
      emoji: "🙏",
      remove: false,
    });
    const reading = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canOperate: false },
    });
    const drawn = await drawEngine(chat, { state: reading });
    await settle(() => badges(drawn).length === 1);
    expect(badges(drawn)).toEqual([{ label: "🙏 1 reaction", role: "image", text: "🙏1" }]);
    expect(one(drawn, "reaction").props.onPress).toBeUndefined();
  });

  it("Copy and Select Text hide what the bubble hides: an address carrying a credential, written percent-encoded, is its link's text", async () => {
    const encoded = [...SECRET]
      .map((character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`)
      .join("");
    const linked = `See [the report](https://example.com/report?key=${encoded}) now.`;
    const drawn = await drawEngine(await onEngine({ reply: linked }));
    const hidden = "See the report now.";
    expect(shownWords(drawn)).not.toContain(encoded);
    await hold(drawn, theirs(drawn));
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([hidden]);
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    expect(one(drawn, "select-text-field").props.value).toBe(hidden);
    await press(one(drawn, "select-text-done"));
    expect(shownWords(drawn)).not.toContain(encoded);
  });

  it("in dark, the badges take the dark palette, and keep 44-point targets", async () => {
    const drawn = await drawEngine(await onEngine(), { dark: true });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Thumbs up/);
    // The button is 44 points each way around its 28-point badge, with no slop to clip.
    const badge = one(drawn, "reaction");
    expect(badge.props.style).toMatchObject({ minHeight: 44, minWidth: 44 });
    expect(badge.props.hitSlop).toBeUndefined();
    expect(badge.findByType("View" as never).props.style).toMatchObject({
      minHeight: 28,
      backgroundColor: DARK["accent-soft"],
      borderColor: DARK["accent-line"],
    });
    expect(DARK["accent-soft"]).not.toBe(LIGHT["accent-soft"]);
  });

  it("#1905: a badge shows its press, as a pill does, and lets go when the finger slides off", async () => {
    const drawn = await drawEngine(await onEngine(), { dark: true });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Thumbs up/);
    const badge = () => one(drawn, "reaction");
    const fill = () => badge().findByType("View" as never).props.style.backgroundColor;
    await act(async () => badge().props.onPressIn({ nativeEvent: {} }));
    expect(fill()).toBe(DARK["bg-inset"]);
    await act(async () => badge().props.onPressOut({ nativeEvent: {} }));
    expect(fill()).toBe(DARK["accent-soft"]);
  });

  it("F-067: a reply on its way opens on a file-only parent, whose name is plain text, and counts only once the engine has it", async () => {
    // A name in markdown's link syntax: the parent shows it as words, never as a link.
    const fileName = "[notes](example.com).txt";
    const chat = await engineChat([
      [{ type: "say", pieces: ["Got the file."] }],
      [{ type: "say", pieces: ["Reading it."] }],
    ]);
    const bytes = Buffer.from("Disk notes\n");
    const file = chat.files.add({ fileName, mimeType: "text/plain" }, bytes.byteLength, () =>
      bytes.toString("base64"),
    ).id;
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "",
      mode: "auto",
      attachmentIds: [file],
    });
    await settle(() => chat.task().status === "done" && chat.task().preview === "Got the file.");
    const drawn = await drawEngine(chat);
    await hold(drawn, one(drawn, "turn-user-files"));
    await choose("Reply");
    await type(drawn, "Please read this file");
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => sentOn(chat).length === 2);
    expect(all(drawn, "thread-count-link")).toHaveLength(0);
    await press(one(drawn, "reply-quote"));
    expect(textOf(one(drawn, "thread-parent"))).toBe(fileName);
    expect(one(drawn, "thread-parent").findAllByProps({ accessibilityRole: "link" })).toHaveLength(
      0,
    );
    expect(textOf(one(drawn, "thread-outgoing"))).toBe("Please read this file");
    expect(textOf(one(drawn, "reply-thread"))).toContain("0 replies");
    await act(() => chat.held.release());
    // #7782: the bot's answer counts too.
    await settle(() => textOf(one(drawn, "reply-thread")).includes("2 replies"));
    await press(one(drawn, "thread-close"));
    expect(one(drawn, "thread-count-link").props.accessibilityLabel).toBe("2 replies");
  });

  it("F-067: on a connection that only reads, a reply whose parent is outside the loaded page shows the engine's excerpt of it, and closes on leaving the chat", async () => {
    const chat = await engineChat([
      [{ type: "say", pieces: ["Which volume?"] }],
      [{ type: "say", pieces: ["Checking."] }],
    ]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: `Is the disk full? My token is ${SECRET}`,
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => chat.task().status === "done" && chat.task().preview === "Which volume?");
    const parent = itemOf(chat, "user").messageId!;
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "The first one",
      mode: "auto",
      attachmentIds: [],
      replyToId: parent,
    });
    await settle(() => chat.task().status === "done" && chat.task().preview === "Checking.");
    // A task longer than a page (FOLLOW_PAGE) leaves the parent in the earlier history: the chat
    // holds the reply and what the engine kept of what it answers.
    const paged = (state: ClawtrateState): ClawtrateState => {
      const transcript = state.transcripts[chat.key]!;
      return {
        ...state,
        connection: { ...state.connection, canOperate: false },
        transcripts: {
          ...state.transcripts,
          [chat.key]: {
            ...transcript,
            hasMore: true,
            items: transcript.items.filter((item) => item.messageId !== parent),
          },
        },
      };
    };
    const drawn = await drawEngine(chat, { state: paged });
    await press(one(drawn, "reply-quote"));
    expect(all(drawn, "thread-parent")).toHaveLength(0);
    expect(all(drawn, "thread-write")).toHaveLength(0);
    expect(textOf(one(drawn, "thread-preview"))).toBe(`Is the disk full? My token is ${REDACTED}`);
    const words = textOf(one(drawn, "reply-thread"));
    expect(words).toContain("Quoted excerpt");
    expect(words).toContain("no longer in the loaded history");
    expect(words).not.toContain(SECRET);
    await drawn.update({ state: paged, covered: true });
    await drawn.update({ state: paged });
    expect(all(drawn, "reply-thread")).toHaveLength(0);
    expect(drawn.commands.some((command) => command.type === "sendMessage")).toBe(false);
  });

  it("#1649: a message brought over whose writer isn't known is Message over its quote and in its thread, a message where VoiceOver and the reply bar say it in a sentence; your own is You", async () => {
    const chat = await engineChat([
      [{ type: "say", pieces: ["Which volume?"] }],
      [{ type: "say", pieces: ["Checking."] }],
      [{ type: "say", pieces: ["Backing up."] }],
    ]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Is the disk full?",
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => chat.task().status === "done" && chat.task().preview === "Which volume?");
    const parent = itemOf(chat, "user").messageId!;
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "The first one",
      mode: "auto",
      attachmentIds: [],
      replyToId: parent,
    });
    await settle(() => chat.task().status === "done" && chat.task().preview === "Checking.");
    // With no excerpt kept with the reply, its line names what it answers from the history.
    const brought =
      (unknown: boolean) =>
      (state: ClawtrateState): ClawtrateState => {
        const transcript = state.transcripts[chat.key]!;
        const items = transcript.items.map((item) =>
          item.messageId === parent && unknown
            ? { ...item, writerUnknown: true as const }
            : item.replyTo
              ? { ...item, replyTo: { ...item.replyTo, text: null } }
              : item,
        );
        return {
          ...state,
          transcripts: { ...state.transcripts, [chat.key]: { ...transcript, items } },
        };
      };
    const drawn = await drawEngine(chat, { state: brought(false) });
    // The thread opens on the message it answers, its writer's name over it.
    const threadOpens = () => textOf(one(drawn, "reply-thread"));
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(
      "Replying to You: Is the disk full?",
    );
    await press(one(drawn, "reply-quote"));
    expect(threadOpens()).toMatch(/^YouIs the disk full\?/);
    await press(one(drawn, "thread-write"));
    expect(textOf(one(drawn, "reply-bar"))).toContain("Replying to You");

    await drawn.update({ state: brought(true) });
    expect(textOf(one(drawn, "reply-quote"))).toBe("Message: Is the disk full?");
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(
      "Replying to a message: Is the disk full?",
    );
    await press(one(drawn, "reply-quote"));
    expect(threadOpens()).toMatch(/^MessageIs the disk full\?/);
    await press(one(drawn, "thread-write"));
    expect(textOf(one(drawn, "reply-bar"))).toContain("Replying to a message");
    await type(drawn, "And the backups?");
    chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => sentOn(chat).length === 3);
    // The reply in the history and the one still in the outbox.
    expect(all(drawn, "reply-quote").map((line) => line.props.accessibilityLabel)).toEqual([
      "Replying to a message: Is the disk full?",
      "Replying to a message: Is the disk full?",
    ]);
    expect(shownWords(drawn)).not.toContain("Replying to Message");
    await act(() => chat.held.release());
  });

  it("F-673: opening a discarded draft's folded line keeps the draft open through reaction reads, new reactions, new messages and reconnect", async () => {
    const draftReply =
      "Here is a reply.\n\nDraft reply for X\n\nIn reply to Ivy Marsh (@ivy)\n\nThanks, we can meet at three.\n\nEnd draft\n\nWant it shorter?";
    const chat = await engineChat([
      [{ type: "say", pieces: [draftReply] }],
      [{ type: "say", pieces: ["Got it."] }],
    ]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Draft a reply to Ivy",
      mode: "auto",
      attachmentIds: [],
    });
    const items = () => chat.me.client.state.transcripts[chat.key]?.items ?? [];
    await settle(
      () =>
        chat.task().status === "done" &&
        items().some((item) => item.role === "assistant") &&
        items().some((item) => item.role === "user"),
    );
    const other = await another(chat);
    const drawn = await drawEngine(chat);
    const replyId = itemOf(chat, "assistant").id;
    expect(all(drawn, "draft-card")).toHaveLength(1);
    expect(all(drawn, "draft-folded")).toHaveLength(0);

    // Hold the command's reply so `message.reacted` folds the card before `pending` settles.
    chat.held.hold((frame) => frame.t === "res");
    await press(one(drawn, "draft-discard"));
    await settle(() => all(drawn, "draft-folded").length === 1);
    expect(all(drawn, "draft-card")).toHaveLength(0);

    // Open the folded line while the discard write's reply is still held, then let it settle.
    await press(one(drawn, "draft-folded"));
    expect(all(drawn, "draft-card")).toHaveLength(1);
    expect(all(drawn, "draft-folded")).toHaveLength(0);
    await act(() => chat.held.release());
    expect(all(drawn, "draft-card")).toHaveLength(1);

    // Another reaction on the same message, then removed: `transcript.reactions` changes twice.
    await act(() =>
      other.apply({
        type: "setReaction",
        key: chat.key,
        messageId: replyId,
        emoji: "👍",
        remove: false,
      }),
    );
    await settle(() => badges(drawn).length === 1);
    expect(all(drawn, "draft-card")).toHaveLength(1);
    await act(() =>
      other.apply({
        type: "setReaction",
        key: chat.key,
        messageId: replyId,
        emoji: "👍",
        remove: true,
      }),
    );
    await settle(() => badges(drawn).length === 0);
    expect(all(drawn, "draft-card")).toHaveLength(1);

    // A new message and reply arrive in the same chat.
    await act(() =>
      other.apply({
        type: "sendMessage",
        key: chat.key,
        text: "One more thing",
        mode: "auto",
        attachmentIds: [],
      }),
    );
    await settle(() => items().length >= 4 && chat.task().status === "done");
    expect(all(drawn, "draft-card")).toHaveLength(1);

    // A real connection drop and reconnect that reads back a full `task.snapshot`.
    chat.held.rewrite = (frame) => {
      if (frame.t === "follow" && frame.stream === "task") delete frame.after;
    };
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => chat.me.client.state.connection.status === "reconnecting");
    expect(all(drawn, "draft-card")).toHaveLength(1);
    await act(async () => chat.me.clock.advance(5_000));
    await settle(
      () =>
        chat.me.client.state.connection.status === "connected" &&
        chat.me.client.state.transcripts[chat.key]?.behind !== true,
    );
    expect(all(drawn, "draft-card")).toHaveLength(1);

    // Bringing it back removes the discard reaction and restores Discard.
    await press(one(drawn, "draft-bring-back"));
    await settle(() => all(drawn, "draft-discard").length === 1);
    expect(all(drawn, "draft-folded")).toHaveLength(0);
  });

  it("#5845: selecting a passage in a bot reply highlights it in place, offers an inline comment bar, and preserves any existing draft", async () => {
    const reply =
      "Check the cache first.\n\nThen check the cache again before deploying to staging.";
    const chat = await onEngine({ reply });
    const drawn = await drawEngine(chat);

    // User bubble keeps its long-press held-menu; finished bot reply stays unwrapped for word
    // selection and puts Copy and the system menu on its quiet footer.
    expect(all(drawn, "held-menu")).toHaveLength(1);
    expect(all(drawn, "message-copy")).toHaveLength(1);
    expect(all(drawn, "message-actions")).toHaveLength(1);

    await press(one(drawn, "message-copy"));
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([reply]);

    // Trigger native Quote on the second occurrence of "check the cache" (paragraphs join with \n).
    const selectable = one(drawn, "selectable-reply");
    expect(selectable.props.canQuote).toBe(true);
    const plain = "Check the cache first.\nThen check the cache again before deploying to staging.";
    const secondStart = plain.indexOf("check the cache");
    const secondEnd = secondStart + "check the cache".length;
    await act(async () => {
      selectable.props.onQuote({ nativeEvent: { start: secondStart, end: secondEnd } });
    });

    // Passage stays highlighted in the reply while the inline bar opens with Send (empty composer).
    expect(all(drawn, "turn-bot-quoted")).toHaveLength(1);
    expect(all(drawn, "inline-quote-bar")).toHaveLength(1);
    expect(textOf(one(drawn, "quote-excerpt"))).toContain("check the cache");
    expect(all(drawn, "quote-send")).toHaveLength(1);

    // Cancel clears the inline bar and the highlight without touching the conversation.
    await press(one(drawn, "quote-cancel"));
    expect(all(drawn, "inline-quote-bar")).toHaveLength(0);
    expect(all(drawn, "turn-bot-quoted")).toHaveLength(0);

    // With an existing draft in the composer, Send is hidden and Add to draft keeps the draft.
    await type(drawn, "Existing note");
    await act(async () => {
      one(drawn, "selectable-reply").props.onQuote({
        nativeEvent: { start: secondStart, end: secondEnd },
      });
    });
    expect(all(drawn, "inline-quote-bar")).toHaveLength(1);
    expect(all(drawn, "quote-send")).toHaveLength(0);
    await act(async () => {
      one(drawn, "quote-comment").props.onChangeText("Is this right?");
    });
    await press(one(drawn, "quote-add"));
    expect(all(drawn, "inline-quote-bar")).toHaveLength(0);
    expect(one(drawn, "composer-field").props.value).toBe("Existing note");
    expect(all(drawn, "composer-quote")).toHaveLength(1);
    expect(textOf(one(drawn, "composer-quote"))).toContain("check the cache");
    expect(textOf(one(drawn, "composer-quote-note"))).toBe("Is this right?");

    // Removing the draft and quote lets Send send just the quoted passage directly to the engine.
    await press(one(drawn, "composer-quote-remove"));
    await type(drawn, "");
    await act(async () => {
      one(drawn, "selectable-reply").props.onQuote({
        nativeEvent: { start: secondStart, end: secondEnd },
      });
    });
    expect(all(drawn, "quote-send")).toHaveLength(1);
    await act(async () => {
      one(drawn, "quote-comment").props.onChangeText("Check this line");
    });
    await press(one(drawn, "quote-send"));
    await settle(() => all(drawn, "inline-quote-bar").length === 0);
    await settle(() => all(drawn, "quoted-passage").length === 1);
    expect(textOf(one(drawn, "quoted-passage"))).toContain("check the cache");
    expect(textOf(one(drawn, "quoted-passage-comment"))).toBe("Check this line");

    // Confirm the engine stored the second occurrence's exact `at` offset.
    const sentWithQuote = chat.me.client.state.transcripts[chat.key]?.items.find(
      (item) => item.role === "user" && item.quotes?.length,
    );
    expect(sentWithQuote?.quotes?.[0]).toMatchObject({
      text: "check the cache",
      at: replyWords(reply).words.lastIndexOf("check the cache"),
      comment: "Check this line",
    });

    // Whole-message Select Text stays reachable from the message-actions menu.
    await hold(drawn, all(drawn, "turn-bot")[0]!);
    await choose("Select Text");
    expect(all(drawn, "select-text")).toHaveLength(1);
  });
});

describe("words in the quote bar (#5921)", () => {
  const REPLY = "Check the cache first.\n\nThen check the cache again before deploying to staging.";
  const PASSAGE = "Check the cache";
  const REFUSED = "The engine is busy. Try again.";

  /** The task's chat, whose message sends wait for the test's answer. */
  async function quoteChat(storage?: ReturnType<typeof memoryStorage>) {
    const chat = await onEngine({ reply: REPLY });
    const answer = deferred<{ messageId: string }>();
    const drawn = await drawEngine(chat, {
      answer: (command) => (command.type === "sendMessage" ? answer.promise : null),
      ...(storage && { storage }),
    });
    return { chat, answer, drawn };
  }
  /** Quote the passage in the reply with a comment, in the bar above the keyboard. */
  async function quoteInBar(drawn: Drawn, comment: string) {
    await act(async () => {
      one(drawn, "selectable-reply").props.onQuote({
        nativeEvent: { start: 0, end: PASSAGE.length },
      });
    });
    await act(async () => one(drawn, "quote-comment").props.onChangeText(comment));
  }

  it("#9130: above the keyboard at large text the compact quote field and Send scroll together", async () => {
    native.fontScale = 3.571;
    native.keyboard = 301;
    const { drawn } = await quoteChat();
    await quoteInBar(drawn, "Check this");
    expect(all(drawn, "quote-excerpt")).toHaveLength(0);
    expect(one(drawn, "quote-comment").props.accessibilityHint).toContain(PASSAGE);
    const scroll = drawn.renderer.root.find(
      (node) =>
        String(node.type) === "ScrollView" &&
        node.findAllByProps({ testID: "quote-send" }).length > 0,
    );
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll.findAllByProps({ testID: "quote-comment" })).not.toHaveLength(0);
  });

  it("#5921: the bar's comment can't be typed in while its quote sends, and is kept when it is refused", async () => {
    const { answer, drawn } = await quoteChat();
    await quoteInBar(drawn, "Is this right?");
    expect(one(drawn, "quote-comment").props.editable).toBe(true);
    await press(one(drawn, "quote-send"));
    expect(one(drawn, "quote-comment").props.editable).toBe(false);
    await act(async () => answer.reject(new Error(REFUSED)));
    expect(textOf(one(drawn, "quote-note"))).toBe(REFUSED);
    expect(one(drawn, "quote-comment").props).toMatchObject({
      editable: true,
      value: "Is this right?",
    });
  });

  it("#5921: Select Text's quote comment can't be typed in while its quote sends", async () => {
    const { answer, drawn } = await quoteChat();
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    await act(async () =>
      one(drawn, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: 0, end: PASSAGE.length } },
      }),
    );
    await press(one(drawn, "select-quote"));
    await act(async () => one(drawn, "quote-comment").props.onChangeText("Is this right?"));
    expect(one(drawn, "quote-comment").props.editable).toBe(true);
    await press(one(drawn, "quote-send"));
    expect(one(drawn, "quote-comment").props.editable).toBe(false);
    await act(async () => answer.resolve({ messageId: "m-quoted" }));
    expect(all(drawn, "quote-sheet")).toHaveLength(0);
  });

  it("the passage being quoted sits on a quiet fill with no coloured edge, in the bar, the box and Select Text", async () => {
    const { drawn } = await quoteChat();
    const quiet = (id: string) => {
      const { style } = one(drawn, id).props;
      expect(style).toMatchObject({ backgroundColor: LIGHT["bg-selected"] });
      expect(style.borderLeftWidth).toBeUndefined();
    };
    await quoteInBar(drawn, "Is this right?");
    quiet("quote-excerpt");
    await press(one(drawn, "quote-add"));
    quiet("composer-quote");
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    await act(async () =>
      one(drawn, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: 0, end: PASSAGE.length } },
      }),
    );
    await press(one(drawn, "select-quote"));
    quiet("quote-excerpt");
  });

  it("the message a reply answers sits on the same quiet fill above the box, with no coloured edge", async () => {
    const { drawn } = await quoteChat();
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    const [target] = one(drawn, "reply-bar").findAll(
      (node) => typeof node.type === "string" && node.props.accessible === true,
    );
    expect(target!.props.style).toMatchObject({ backgroundColor: LIGHT["bg-selected"] });
    expect(target!.props.style.borderLeftWidth).toBeUndefined();
  });

  it("#5921: a quote refused after the person went to another computer goes back to its own chat, with its comment", async () => {
    const { answer, drawn } = await quoteChat();
    await quoteInBar(drawn, "Is this right?");
    await press(one(drawn, "quote-send"));
    // Another computer: the bar goes while the quote is on its way.
    await drawn.update({
      state: (state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: "engine-elsewhere" },
      }),
    });
    expect(all(drawn, "inline-quote-bar")).toHaveLength(0);
    await act(async () => answer.reject(new Error(REFUSED)));
    // Back on the first computer, it waits in the chat's box.
    await drawn.update({});
    expect(all(drawn, "composer-quote")).toHaveLength(1);
    expect(textOf(one(drawn, "composer-quote"))).toContain(PASSAGE);
    expect(textOf(one(drawn, "composer-quote-note"))).toBe("Is this right?");
  });

  it("#5921: a quote sent from the bar comes back to its chat's box when iOS ends the app before the engine answers", async () => {
    const storage = memoryStorage();
    const { chat, drawn } = await quoteChat(storage);
    await quoteInBar(drawn, "Is this right?");
    await press(one(drawn, "quote-send"));
    await act(() => sleep(20));
    // iOS ends the app: the next launch reads what the store kept.
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    const back = await drawEngine(chat, { storage: kept });
    await act(() => back.drafts.ready);
    expect(one(back, "composer-field").props.value).toBe(`> ${PASSAGE}\n\nIs this right?`);
    expect(all(back, "composer-returned")).toHaveLength(1);
  });
});

describe("a quote's comment not sent yet (#5864)", () => {
  const REPLY = "Check the cache first.\n\nThen check the cache again before deploying to staging.";
  const PASSAGE = "Check the cache";
  /** The comments of the quotes waiting in the chat's box. */
  const inBox = (drawn: Drawn) => all(drawn, "composer-quote-note").map(textOf);
  async function quoteInBar(drawn: Drawn, comment?: string) {
    await act(async () => {
      one(drawn, "selectable-reply").props.onQuote({
        nativeEvent: { start: 0, end: PASSAGE.length },
      });
    });
    if (comment !== undefined)
      await act(async () => one(drawn, "quote-comment").props.onChangeText(comment));
  }
  async function quoteInSheet(drawn: Drawn, comment?: string) {
    await hold(drawn, all(drawn, "turn-bot")[0]!);
    await choose("Select Text");
    await act(async () =>
      one(drawn, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: 0, end: PASSAGE.length } },
      }),
    );
    await press(one(drawn, "select-quote"));
    if (comment !== undefined)
      await act(async () => one(drawn, "quote-comment").props.onChangeText(comment));
  }

  it("#5864: a comment typed in the quote bar waits in the chat's box with its passage once the chat is covered or left; Cancel, or no comment, leaves nothing there", async () => {
    const chat = await onEngine({ reply: REPLY });
    const drawn = await drawEngine(chat);
    await quoteInBar(drawn, "Is this right?");
    await press(one(drawn, "quote-cancel"));
    await quoteInBar(drawn);
    await drawn.update({ covered: true });
    await drawn.update({});
    expect(all(drawn, "composer-quote")).toHaveLength(0);

    await quoteInBar(drawn, "Is this right?");
    await drawn.update({ covered: true });
    expect(all(drawn, "inline-quote-bar")).toHaveLength(0);
    await drawn.update({});
    expect(textOf(one(drawn, "composer-quote"))).toContain(PASSAGE);
    expect(inBox(drawn)).toEqual(["Is this right?"]);

    await press(one(drawn, "composer-quote-remove"));
    await quoteInBar(drawn, "Still on?");
    await act(async () => drawn.renderer.unmount());
    expect(inBox(await drawEngine(chat))).toEqual(["Still on?"]);
  });

  it("#5864: a comment typed in Select Text's quote sheet waits in the chat's box with its passage once the sheet is put away; Add to draft puts it there once", async () => {
    const chat = await onEngine({ reply: REPLY });
    const drawn = await drawEngine(chat);
    await quoteInSheet(drawn);
    await press(one(drawn, "quote-close"));
    expect(all(drawn, "composer-quote")).toHaveLength(0);

    await quoteInSheet(drawn, "Is this right?");
    await press(one(drawn, "quote-close"));
    expect(all(drawn, "quote-sheet")).toHaveLength(0);
    expect(textOf(one(drawn, "composer-quote"))).toContain(PASSAGE);
    expect(inBox(drawn)).toEqual(["Is this right?"]);

    await quoteInSheet(drawn, "And this?");
    await press(one(drawn, "quote-add"));
    expect(all(drawn, "quote-sheet")).toHaveLength(0);
    expect(inBox(drawn)).toEqual(["Is this right?", "And this?"]);
  });

  /** iOS closes the app, and the chat is opened again on what the phone had stored. */
  async function relaunch(chat: EngineChat, drawn: Drawn, storage: Kept) {
    await act(() => drawn.drafts.saveBeforePairing());
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    dropQuotes(chat.me.client.state.connection.gatewayId, chat.key);
    const back = await drawEngine(chat, { storage: kept });
    await act(() => back.drafts.ready);
    return { back, kept };
  }
  type Kept = ReturnType<typeof memoryStorage>;

  it("#9339: a quote in the box, and a comment still being typed, are in the box after iOS closes the app, until they are removed", async () => {
    const chat = await onEngine({ reply: REPLY });
    const storage = memoryStorage();
    const drawn = await drawEngine(chat, { storage });
    await quoteInBar(drawn, "Is this right?");
    await press(one(drawn, "quote-add"));
    await quoteInBar(drawn, "And th");
    await act(async () => one(drawn, "quote-comment").props.onChangeText("And this?"));

    const { back, kept } = await relaunch(chat, drawn, storage);
    expect(all(back, "composer-quote").map(textOf)[0]).toContain(PASSAGE);
    expect(inBox(back)).toEqual(["Is this right?", "And this?"]);

    await press(all(back, "composer-quote-remove")[0]!);
    const again = await relaunch(chat, back, kept);
    expect(inBox(again.back)).toEqual(["And this?"]);
    await press(one(again.back, "composer-quote-remove"));
    const last = await relaunch(chat, again.back, again.kept);
    expect(all(last.back, "composer-quote")).toHaveLength(0);
  });

  it("#9339: after iOS closes the app, a comment given up with Cancel or holding a secret isn't in the box", async () => {
    const chat = await onEngine({ reply: REPLY });
    const storage = memoryStorage();
    const drawn = await drawEngine(chat, { storage });
    await quoteInSheet(drawn, "Is this right?");
    await act(() => drawn.drafts.saveBeforePairing());
    expect([...storage.data.values()].join()).toContain("Is this right?");
    await press(one(drawn, "quote-add"));
    await press(one(drawn, "composer-quote-remove"));
    await quoteInBar(drawn, "Given up");
    await press(one(drawn, "quote-cancel"));
    await quoteInBar(drawn, `The token is ${SECRET}`);
    await act(() => drawn.drafts.saveBeforePairing());
    expect([...storage.data.values()].join()).not.toContain(SECRET);
    const { back } = await relaunch(chat, drawn, storage);
    expect(all(back, "composer-quote")).toHaveLength(0);
  });
});

describe("the answer bar above the composer (#3824)", () => {
  const shape = {
    width: 459,
    height: 667,
    hasHinge: true,
    sizeClass: "compact" as const,
    verticalBarEdge: "right" as const,
    nativeBar: true,
    safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
    regions: [],
  };
  const onFoldedDuo = (child: ReactElement) =>
    createElement(VerticalBarHost.Provider, { value: { shape, BarView: () => null } }, child);

  it("#3824: on the folded Duo the answer bar's title keeps to one line, so the chat keeps a strip above the keyboard at the largest text size", async () => {
    const title = async (folded: boolean) => {
      const bar = createElement(ReplyBar, {
        answer: { title: "Answering Wren" },
        onClear: () => {},
      });
      const renderer = await mount(folded ? onFoldedDuo(bar) : bar);
      const words = renderer.root.find(
        (node) => typeof node.type === "string" && node.children.includes("Answering Wren"),
      );
      return words.props.numberOfLines as number | undefined;
    };
    expect(await title(true)).toBe(1);
    expect(await title(false)).toBeUndefined();
  });

  it("on the folded Duo a reply's bar keeps its title and the message to one line each, so its fill isn't cut under the header", async () => {
    const lines = async (folded: boolean) => {
      const bar = createElement(ReplyBar, {
        target: { messageId: "m-1", sender: "Wren", text: "The disk is nearly full." },
        onClear: () => {},
      });
      const renderer = await mount(folded ? onFoldedDuo(bar) : bar);
      return renderer.root
        .findAll((node) => node.type === ("Text" as never))
        .map((node) => node.props.numberOfLines as number | undefined);
    };
    expect(await lines(true)).toEqual([1, 1]);
    expect(await lines(false)).toEqual([undefined, 2]);
  });

  it("at the largest text size on the folded Duo a reply's bar shows only the name, and VoiceOver still hears Replying to", async () => {
    const draw = async () => {
      const renderer = await mount(
        onFoldedDuo(
          createElement(ReplyBar, {
            target: { messageId: "m-1", sender: "Wren", text: "The disk is nearly full." },
            onClear: () => {},
          }),
        ),
      );
      const bar = renderer.root.find(
        (node) => typeof node.type === "string" && node.props.accessible === true,
      );
      return {
        shown: bar.findAll((node) => node.type === ("Text" as never)).map(textOf),
        spoken: bar.props.accessibilityLabel,
      };
    };
    const spoken = "Replying to Wren: The disk is nearly full.";
    expect(await draw()).toEqual({
      shown: ["Replying to Wren", "The disk is nearly full."],
      spoken,
    });
    native.fontScale = 3.1;
    expect(await draw()).toEqual({ shown: ["Wren", "The disk is nearly full."], spoken });
  });

  it("at the largest text size on the folded Duo, the quote bar gives the passage's room to its comment field, which shows Comment and reads out the passage and the longer words, and puts Send beside Cancel", async () => {
    const draw = async () => {
      const renderer = await mount(
        onFoldedDuo(
          createElement(InlineQuoteBar, {
            bot: "Wren",
            passage: { at: 0, text: "check the cache", cut: false },
            sends: true,
            onAdd: () => null,
            onKeep: () => {},
            onTyped: () => {},
            onSend: async () => null,
            onCancel: () => {},
          }),
        ),
      );
      const ids = (...wanted: string[]) =>
        renderer.root
          .findAll((node) => typeof node.type === "string" && wanted.includes(node.props.testID))
          .map((node) => node.props);
      const field = ids("quote-comment")[0]!;
      return {
        excerpt: ids("quote-excerpt").length,
        placeholder: field.placeholder,
        label: field.accessibilityLabel,
        hint: field.accessibilityHint,
        pills: ids("quote-cancel", "quote-send", "quote-add").map((props) => props.testID),
      };
    };
    expect(await draw()).toEqual({
      excerpt: 1,
      placeholder: "Add an optional comment…",
      label: "Comment",
      hint: undefined,
      pills: ["quote-cancel", "quote-add", "quote-send"],
    });
    native.fontScale = 3.1;
    // The placeholder says only Comment; VoiceOver, which reads the label first, still hears the rest.
    expect(await draw()).toEqual({
      excerpt: 0,
      placeholder: "Comment",
      label: "Add an optional comment…",
      hint: "Wren: check the cache",
      pills: ["quote-cancel", "quote-send", "quote-add"],
    });
  });
});

describe("#5961: making a routine from your own message on iPhone", () => {
  const ASK = "Water the tomatoes and tell me how dry the soil is.";
  const editor = (drawn: Drawn) => all(drawn, "routine-editor");
  const typeIn = (drawn: Drawn, testID: string, value: string) =>
    act(async () => {
      const node = one(drawn, testID);
      node.props.text.set(value);
      node.props.onTextChange(value);
    });
  const routinesOn = async (chat: EngineChat) => {
    await chat.session.apply({ type: "refreshRoutines" });
    return chat.me.client.state.routines.routines;
  };

  it("#5961: Make routine is offered on your own plain message, and only where you may make routines", async () => {
    const chat = await onEngine({ you: ASK });
    const drawn = await drawEngine(chat);
    await hold(drawn, yours(drawn));
    expect(sheet().choices).toContain("Make Routine");
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).not.toContain("Make Routine");
    const manages = (canManage: boolean) => (state: ClawtrateState) => ({
      ...state,
      connection: { ...state.connection, canManage },
    });
    await drawn.update({ state: manages(false) });
    await hold(drawn, yours(drawn));
    expect(sheet().choices).not.toContain("Make Routine");
    expect(yours(drawn).props.accessibilityActions).not.toContainEqual(
      expect.objectContaining({ name: "routine" }),
    );
  });

  it("#5961: a message that quotes something has no Make routine", async () => {
    const chat = await onEngine({ you: `> It is 91% full.\n\n${ASK}` });
    const drawn = await drawEngine(chat);
    await hold(drawn, yours(drawn));
    expect(sheet().choices).toEqual(["Reply", "React", "Copy", "Select Text"]);
  });

  it("#5961: Make routine opens the routine editor for the chat's bot with the message's words; Cancel leaves the message box and the routines as they were", async () => {
    const chat = await onEngine({ you: ASK });
    const drawn = await drawEngine(chat);
    await type(drawn, "Half a thought");
    await hold(drawn, yours(drawn));
    await choose("Make Routine");
    expect(editor(drawn)).toHaveLength(1);
    expect(one(drawn, "routine-instruction").props.text.value).toBe(ASK);
    expect(one(drawn, "routine-name").props.text.value).toBe("");
    expect(one(drawn, "routine-bot-picker").props.selection).toBe(chat.botId);
    await press(one(drawn, "routine-editor-cancel"));
    expect(editor(drawn)).toHaveLength(0);
    expect(field(drawn).props.value).toBe("Half a thought");
    expect(drawn.commands.filter(({ type }) => type.includes("Routine"))).toEqual([]);
    expect(await routinesOn(chat)).toEqual([]);
  });

  it("#9444: its form left open names the next run still to come", async () => {
    const chat = await onEngine({ you: ASK });
    const drawn = await drawEngine(chat, { now: Date.parse("2026-11-16T12:00Z") });
    await hold(drawn, yours(drawn));
    await choose("Make Routine");
    await act(async () => one(drawn, "routine-when").props.onSelectionChange("daily"));
    const next = () => /Next: \w+ \w+ \d+/.exec(textOf(one(drawn, "routine-preview")))?.[0];
    const first = next();
    expect(first).toMatch(/Nov 1[67]$/);
    await drawn.update({ now: Date.parse("2026-11-18T12:00Z") });
    expect(next()).toMatch(/Nov 1[89]$/);
  });

  it("#5961: Create makes exactly one routine for the chat's bot and runs nothing", async () => {
    const chat = await onEngine({ you: ASK });
    const drawn = await drawEngine(chat);
    const sends = sentOn(chat).length;
    await hold(drawn, yours(drawn));
    await choose("Make Routine");
    await typeIn(drawn, "routine-name", "Tomato check");
    await press(one(drawn, "routine-editor-save"));
    await settle(() => native.announced.includes("Routine created"));
    expect(editor(drawn)).toHaveLength(0);
    const created = drawn.commands.filter(({ type }) => type === "createRoutine");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      input: { botId: chat.botId, name: "Tomato check", text: ASK },
    });
    const routines = await routinesOn(chat);
    expect(routines).toHaveLength(1);
    expect(routines[0]).toMatchObject({ botId: chat.botId, name: "Tomato check", text: ASK });
    expect(routines[0]!.lastRunAt ?? null).toBeNull();
    expect(chat.task().status).toBe("done");
    expect(sentOn(chat)).toHaveLength(sends);
  });
});

it("#8156: Message actions starts a task at the selected reply and leaves word selection and the original draft alone", async () => {
  const chat = await onEngine();
  const open = vi.fn();
  const drawn = await drawEngine(chat, { onOpenTask: open });
  await type(drawn, "A draft");
  expect(all(drawn, "selectable-reply").length).toBeGreaterThan(0);
  expect(heldMenu(yours(drawn))?.titles).not.toContain("New task from here");
  await hold(drawn, theirs(drawn));
  expect(sheet().choices).toContain("New task from here");
  await choose("New task from here");
  await settle(() => open.mock.calls.length === 1);
  expect(drawn.commands).toContainEqual({
    type: "branchTask",
    key: chat.key,
    messageId: itemOf(chat, "assistant").messageId,
  });
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: chat.botId,
      compose: true,
      key: expect.not.stringMatching(chat.key),
    }),
  );
  expect(field(drawn).props.value).toBe("A draft");
  const { key } = open.mock.calls[0]![0] as { key: string };
  const messageId = itemOf(chat, "assistant").messageId;
  await act(async () => {
    await chat.session.apply({ type: "openSession", key });
  });
  await settle(() => chat.me.client.state.transcripts[key]?.status === "ready");
  const task = chat.me.client.state.tasksByBot[chat.botId]!.find((each) => each.key === key)!;
  await drawn.update({ task });
  const line = one(drawn, "engine-line");
  const link = line.find(
    (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
  );
  await press(link);
  expect(open).toHaveBeenLastCalledWith(
    expect.objectContaining({ botId: chat.botId, key: chat.key, messageId }),
  );
});

it("#8156: repeated Message actions while waiting start just one task on iPhone", async () => {
  const chat = await onEngine();
  const open = vi.fn();
  const pending = deferred<{ key: string }>();
  const drawn = await drawEngine(chat, {
    onOpenTask: open,
    answer: (command) => (command.type === "branchTask" ? pending.promise : null),
  });
  await hold(drawn, theirs(drawn));
  await choose("New task from here");
  await hold(drawn, theirs(drawn));
  await choose("New task from here");
  expect(drawn.commands.filter((c) => c.type === "branchTask")).toHaveLength(1);
  await act(async () => pending.resolve({ key: "made" }));
  expect(open).toHaveBeenCalledTimes(1);
});
