// A bot's question card in a task's chat on iPhone on the engine (#57, #54), rendered over a real
// engine in this process whose agent answers your first message and asks in your second's turn
// (fixtures/engine-chat.ts): a hold on
// the bot's message above the card offers that message's actions and leaves the card as it is;
// and files sent while the question is open go with their message, which the engine keeps queued
// behind the turn until the card is answered. Every name and text is invented.

import { waitForScreen } from "./fixtures/render.ts";
import { bot, peer, stamp } from "../../../packages/engine-client/test/engine.ts";
import * as core from "@clawtrate/core";
import { toBase64, UNSURE_MS, type ConnectionState, type Task } from "@clawtrate/core";
import { notificationAsync } from "expo-haptics";
import { cloneElement, type ContextType, type ReactElement } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { heldMenu } from "./fixtures/held-menu.ts";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import type { AppFieldContext } from "../src/file-links.ts";
import { createAttached } from "../src/attached.ts";
import { RETRY_FIRST_MS } from "@clawtrate/engine-client";
import { SENDS_ITSELF_MS } from "../../../packages/engine-client/src/client.ts";
import { createDrafts, DRAFTS_KEY } from "../src/drafts.ts";
import { QUESTION_WORDS } from "../../../packages/ui/src/cards/question-draft.ts";
import { questionKey } from "../src/question-drafts.ts";
import { linkedOn } from "../src/engine.ts";
import { homeWork } from "../src/lists.ts";
import type { Pasted, Picked, Pickers } from "../src/host/pickers.ts";
import type { Runtime } from "../src/runtime.ts";
import { chatScreen, drawAppearing, engineChat, type ScriptStep } from "./fixtures/engine-chat.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  fontScale: 1,
  alert: vi.fn(),
  announced: [] as string[],
  sheets: [] as Sheet[],
  visible: false,
  appField: null as ContextType<typeof AppFieldContext>,
  keyboard: new Set<{ event: string; run: (event: unknown) => void }>(),
  opened: [] as string[],
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./swipe-back-native.ts")).swipeBackNative();
  return {
    ...motion,
    Alert: { alert: native.alert },
    View: "View",
    Text: "Text",
    Image: "Image",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Switch: "Switch",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: {
      addListener: (event: string, run: (event: unknown) => void) => {
        const heard = { event, run };
        native.keyboard.add(heard);
        return { remove: () => native.keyboard.delete(heard) };
      },
      metrics: () => undefined,
      isVisible: () => native.visible,
      dismiss: () => {},
    },
    Linking: { openURL: async (url: string) => void native.opened.push(url) },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: native.fontScale, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => void native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () => {
  const { useContext } = await import("react");
  const { AppFieldContext } = await import("../src/file-links.ts");
  const list = (await import("./legend-list-native.ts")).legendListKeyboard();
  return {
    KeyboardAwareLegendList(props: Parameters<typeof list.KeyboardAwareLegendList>[0]) {
      native.appField = useContext(AppFieldContext);
      return list.KeyboardAwareLegendList(props);
    },
  };
});
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The chat's read mark has tests of its own (engine-task-read.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const ASK = "Plan Saturday";
const BOT_TEXT = "Saturday looks dry.";
const ROUTE = "Which route should I plan for Saturday?";
const PICK = "Pick a route for me";
/** Your first message's turn: the bot answers it. */
const ANSWERED: ScriptStep[] = [{ type: "say", pieces: [BOT_TEXT] }];
/** Your second message's turn: the bot asks, and waits for the answer. */
const ASKING: ScriptStep[] = [
  {
    type: "ask",
    id: "route",
    kind: "question",
    prompt: ROUTE,
    options: [
      { id: "lake", label: "Lake loop" },
      { id: "ridge", label: "Ridge trail" },
    ],
  },
];
/** The turn of a message sent after the answer. */
const AFTER: ScriptStep[] = [{ type: "say", pieces: ["Noted."] }];

beforeEach(() => {
  native.fontScale = 1;
  listHeight = 700;
  native.visible = false;
  vi.mocked(notificationAsync).mockClear();
  native.sheets = [];
  native.opened = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const focus = vi.fn();
const scrollToEnd = vi.fn();
const scrollTo = vi.fn();
/** The list's height as drawn, which can change before its layout says so. */
let listHeight = 700;
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? {
        scrollTo,
        scrollToEnd,
        measureInWindow: (done: (...at: number[]) => void) => done(0, 0, 390, listHeight),
      }
    : element.type === "TextInput"
      ? { focus }
      : { measureInWindow: (done: (...at: number[]) => void) => done(0, 300, 390, 48) };

/**
 * The system's pickers: Files gives what the test sets, Photos and Camera nothing, and a copy
 * reads as its content. Each says when it was asked.
 */
const NOTES = Uint8Array.from("Trail map notes\n", (char) => char.charCodeAt(0));
const NOTES_URI = "file:///cache/DocumentPicker/notes.txt";
const NOTES_FILE = {
  uri: NOTES_URI,
  name: "notes.txt",
  mimeType: "text/plain",
  bytes: NOTES.length,
};
function fakePickers() {
  const pickers = {
    next: { status: "cancelled" } as Picked,
    asked: [] as string[],
    files: async () => (pickers.asked.push("files"), pickers.next),
    photos: async (): Promise<Picked> => (pickers.asked.push("photos"), { status: "cancelled" }),
    camera: async (): Promise<Picked> => (pickers.asked.push("camera"), { status: "cancelled" }),
    read: async () => toBase64(NOTES),
    write: async () => "file:///cache/Edited/notes",
    keep: (uri: string) => uri,
    kept: () => [],
    keptFolders: () => {},
    removed: [] as string[],
    remove: (uri: string) => void pickers.removed.push(uri),
    sweep: () => {},
    /** Who listens for pasted images now: the field, while it is focused. */
    pasting: [] as Array<(paste: Pasted) => void>,
    pasted: (listener: (paste: Pasted) => void) => {
      pickers.pasting.push(listener);
      return () => void (pickers.pasting = pickers.pasting.filter((each) => each !== listener));
    },
  };
  return pickers;
}

/**
 * The bot answered your first message, and asks in the turn of your second; the chat is drawn
 * with its card open. With `reply`, the second is a reply to the bot's answer, sent from another
 * client, so the answer has a thread. With `file`, the chat opens with a file already attached.
 * `more` gives the chat more props and the runtime more of its parts, and `after` is the turn of
 * your third message.
 */
async function asked(
  steps = ASKING,
  reply = false,
  file = false,
  more: { props?: object; runtime?: Partial<Runtime>; after?: ScriptStep[] } = {},
) {
  const chat = await engineChat([ANSWERED, steps, more.after ?? AFTER]);
  const transcript = () => chat.me.client.state.transcripts[chat.key]!;
  const send = (text: string, replyToId?: string) =>
    chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text,
      mode: "auto",
      attachmentIds: [],
      ...(replyToId === undefined ? {} : { replyToId }),
    });
  await send(ASK);
  await until(() => transcript().runs[0]?.state === "completed");
  const answer = transcript().items.find((item) => item.role === "assistant")?.messageId;
  await send(PICK, reply ? answer : undefined);
  await until(() => (transcript().questions[0] ?? transcript().approvals[0])?.status === "pending");
  const pickers = fakePickers();
  const runtime = chat.runtime({
    pickers: pickers as Pickers,
    attached: createAttached(chat.files, pickers),
    ...more.runtime,
  });
  if (file) {
    const draft = runtime.drafts.place(chat.me.client.state.connection, chat.key).key;
    runtime.attached.add(draft, [NOTES_FILE]);
  }
  const screen = chatScreen(chat);
  let split: boolean | undefined;
  const drawn = await drawAppearing(
    chat,
    (state) =>
      split === undefined
        ? cloneElement(screen(state), more.props)
        : cloneElement(screen(state), {
            ...more.props,
            duo: true,
            backSwipe: { page: "home", left: split ? 320 : 0 },
            sidebar: split ? { hidden: false, toggle: () => {} } : undefined,
          }),
    { runtime, createNodeMock },
  );
  // The bot's message drawn in its place, above the card.
  await settle(() => all(drawn.renderer, "turn-bot").length >= 1);
  return {
    chat,
    transcript,
    pickers,
    runtime,
    ...drawn,
    posture: (open: boolean) => {
      split = open;
      return drawn.appearance("light");
    },
  };
}

const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
/** The field takes the focus, as a tap on it does: the keyboard comes up. */
const focusField = (renderer: ReactTestRenderer) =>
  act(async () => one(renderer, "composer-field").props.onFocus());
/** Touch and hold a bubble: the system's context menu it opens. */
const heldOn = (bubble: ReactTestInstance) => {
  const menu = heldMenu(bubble);
  expect(menu).toBeDefined();
  return menu!;
};
/** Choose "+"'s Files, as iOS sends it. */
const chooseFiles = (renderer: ReactTestRenderer) =>
  act(async () => {
    one(renderer, "attach").props.onChoose({ nativeEvent: { id: "attach:files", offer: 0 } });
    await sleep(0);
  });
/** The order of the bubbles and the card down the chat. */
const order = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["turn-user", "turn-bot", "question-card"].includes(node.props.testID as string),
    )
    .map((node) => node.props.testID as string);
describe("a bot's question card in a chat on the engine", () => {
  it("#4531: proposing a brief needs a current engine and permission, and a double tap waits for one receipt", async () => {
    const chat = await engineChat([
      [
        {
          type: "tool",
          id: "brief",
          tool: "propose_brief",
          input: { days: [1, 2, 3, 4, 5], time: "08:00", time_zone: "America/New_York" },
        },
      ],
    ]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Summarise each weekday",
      mode: "auto",
      attachmentIds: [],
    });
    const { store } = chat.me.client;
    await until(() => store.get().transcripts[chat.key]?.runs[0]?.state === "completed");
    const { renderer } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ session: chat.session }),
      createNodeMock,
    });
    const show = (proposalReceipts: boolean, canManage: boolean) =>
      act(async () =>
        store.update((state) => ({
          ...state,
          connection: { ...state.connection, proposalReceipts, canManage },
        })),
      );
    await show(false, true);
    await settle(() => all(renderer, "proposal-older").length === 1);
    expect(textOf(one(renderer, "proposal-older"))).toContain("Update the engine");
    expect(all(renderer, "proposal-confirm")).toHaveLength(0);
    await show(true, false);
    await settle(() => all(renderer, "proposal-cant").length === 1);
    expect(textOf(one(renderer, "proposal-cant"))).toContain("can't be turned on");
    expect(all(renderer, "proposal-confirm")).toHaveLength(0);
    await show(true, true);
    await settle(() => all(renderer, "proposal-edit").length === 1);
    await press(one(renderer, "proposal-edit"));
    await act(async () =>
      one(renderer, "proposal-time").props.onDateChange(new Date(2000, 0, 1, 9, 15)),
    );
    chat.held.hold();
    const turnOn = one(renderer, "proposal-confirm").props.onPress;
    await act(async () => {
      turnOn({ nativeEvent: {} });
      turnOn({ nativeEvent: {} });
    });
    await settle(() => chat.sent("checkin.create").length > 0);
    expect(chat.sent("checkin.create")).toHaveLength(1);
    expect(textOf(renderer.root)).not.toContain("Turned on for");
    await act(() => chat.held.release());
    await settle(() => textOf(renderer.root).includes("Turned on for weekdays at 9:15"));
    expect(all(renderer, "proposal-confirm")).toHaveLength(0);
    expect(chat.sent("checkin.create")).toHaveLength(1);
  });

  it("#6387: a brief proposal's time shows in the system's time picker and turns on as the time picked", async () => {
    const chat = await engineChat([
      [
        {
          type: "tool",
          id: "brief",
          tool: "propose_brief",
          input: { days: [1, 2, 3, 4, 5], time: "08:00", time_zone: "America/New_York" },
        },
      ],
    ]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Summarise each weekday",
      mode: "auto",
      attachmentIds: [],
    });
    const { store } = chat.me.client;
    await until(() => store.get().transcripts[chat.key]?.runs[0]?.state === "completed");
    const { renderer } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ session: chat.session }),
      createNodeMock,
    });
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...state.connection, proposalReceipts: true, canManage: true },
      })),
    );
    await settle(() => all(renderer, "proposal-edit").length === 1);
    await press(one(renderer, "proposal-edit"));
    const picker = () => one(renderer, "proposal-time");
    const shown = () => {
      const at = picker().props.selection as Date;
      return [at.getHours(), at.getMinutes()];
    };
    expect(picker().type).toBe("DatePicker");
    expect(picker().props.displayedComponents).toEqual(["hourAndMinute"]);
    expect(picker().props.title).toBe("Time");
    // Drawn where its host was laid out, also where the chat runs under the screen's bars.
    expect(picker().parent!.props.ignoreSafeArea).toBe("all");
    expect(textOf(renderer.root)).not.toContain("24-hour");
    expect(shown()).toEqual([8, 0]);
    // The picker gives back a moment in this device's zone; the brief keeps its hours and minutes.
    await act(async () => picker().props.onDateChange(new Date(2000, 0, 1, 18, 5)));
    expect(shown()).toEqual([18, 5]);
    await act(async () => one(renderer, "proposal-confirm").props.onPress({ nativeEvent: {} }));
    await settle(() => chat.sent("checkin.create").length > 0);
    expect(chat.sent("checkin.create")).toMatchObject([
      {
        schedule: { kind: "cron", expression: "5 18 * * 1-5", timeZone: "America/New_York" },
        proposal: { time: "18:05" },
      },
    ]);
  });

  it("F-555: folding keeps the same field, draft and answer target", async () => {
    const { renderer, posture, chat, transcript, runtime } = await asked();
    await posture(false);
    await press(one(renderer, "question-own"));
    const input = one(renderer, "composer-field");
    await act(async () => input.props.onChangeText("Ridge trail"));
    const key = runtime.drafts.place(chat.me.client.state.connection, chat.key).key;
    for (const split of [true, false, true]) {
      await posture(split);
      expect(all(renderer, "back")).toHaveLength(split ? 0 : 1);
      expect(all(renderer, "conversation-list-toggle")).toHaveLength(split ? 1 : 0);
      expect(one(renderer, "composer-field")).toBe(input);
      expect(input.props.value).toBe("Ridge trail");
      expect(runtime.drafts.questionId(key)).toBe(transcript().questions[0]!.id);
    }
  });

  it("F-704 F-303: Own answer and Answer focus the one composer, which sends to the question", async () => {
    const { chat, renderer, runtime, transcript } = await asked();
    const field = () => one(renderer, "composer-field").props;
    expect(field().placeholder).toBe("Your answer");
    expect(renderer.root.findAll((node) => node.type === ("TextInput" as never))).toHaveLength(1);
    // With the keyboard down the card shows the question: no bar says it twice (#2805).
    expect(all(renderer, "answer-bar")).toHaveLength(0);
    await focusField(renderer);
    // The bar says what Send answers; the card alone shows the question (#2805).
    expect(one(renderer, "answer-bar").props.accessibilityLabel).toBe(
      `Answering ${chat.bot().name}`,
    );
    expect(all(renderer, "reply-bar-text")).toHaveLength(0);
    await act(async () => one(renderer, "composer-field").props.onBlur());
    expect(all(renderer, "answer-bar")).toHaveLength(0);
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    expect(field().placeholder).toBe(`Ask ${chat.bot().name}`);
    focus.mockClear();
    await press(one(renderer, "question-own"));
    expect(one(renderer, "answer-bar").props.accessibilityLabel).toBe(
      `Answering ${chat.bot().name}`,
    );
    expect(field().placeholder).toBe("Your answer");
    expect(focus).toHaveBeenCalledOnce();
    await act(async () => field().onChangeText("Coast weekend"));
    const key = runtime.drafts.place(chat.me.client.state.connection, chat.key).key;
    expect(runtime.drafts.questionId(key)).toBe(transcript().questions[0]!.id);
    await press(one(renderer, "answer-clear"));
    expect(field().placeholder).toBe(`Ask ${chat.bot().name}`);
    expect(field().value).toBe("Coast weekend");
    expect(runtime.drafts.questionId(key)).toBeNull();
    focus.mockClear();
    await press(one(renderer, "answer-resume"));
    expect(focus).toHaveBeenCalledOnce();
    expect(field().value).toBe("Coast weekend");
    expect(all(renderer, "mode-word")).toHaveLength(0);
    await press(one(renderer, "send"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: "Coast weekend" } }]);
    expect(chat.sent("message.send")).toHaveLength(2);
    expect(field().value).toBe("");
    expect(all(renderer, "answer-bar")).toHaveLength(0);
  });

  it("F-704: after Stop and reopening, the next words are a message unless Answer is chosen", async () => {
    const { chat, renderer, runtime, transcript } = await asked();
    await focusField(renderer);
    const runId = transcript().questions[0]!.runId!;
    await press(one(renderer, "question-own"));
    await act(async () => {
      await chat.session.apply({ type: "stopRun", key: chat.key, runId });
      await until(() => transcript().runs.find((run) => run.id === runId)?.state === "stopped");
    });
    expect(one(renderer, "composer-field").props.placeholder).toBe(`Ask ${chat.bot().name}`);
    await press(one(renderer, "answer-resume"));
    expect(one(renderer, "answer-bar").props.accessibilityLabel).toBe(
      `Answering ${chat.bot().name}`,
    );
    await act(async () => renderer.unmount());
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime,
      createNodeMock,
    });
    await settle(() => transcript().questions[0]?.status === "pending");
    expect(one(again, "composer-field").props.placeholder).toBe(`Ask ${chat.bot().name}`);
    expect(all(again, "answer-resume")).toHaveLength(1);
    await act(async () => one(again, "composer-field").props.onChangeText("Do this instead"));
    await press(one(again, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: "Do this instead" });
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("F-704: closing the bar with no words survives reopening while the run waits", async () => {
    const { chat, renderer, runtime } = await asked();
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    await act(async () => renderer.unmount());
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime,
      createNodeMock,
    });
    await settle(() => all(again, "question-card").length === 1);
    expect(one(again, "composer-field").props.placeholder).toBe(`Ask ${chat.bot().name}`);
    await press(one(again, "answer-resume"));
    await focusField(again);
    expect(one(again, "answer-bar").props.accessibilityLabel).toBe(`Answering ${chat.bot().name}`);
  });

  it("F-704: closing a sending answer cannot turn its words into a second send", async () => {
    const { chat, renderer, transcript } = await asked();
    await focusField(renderer);
    await act(async () => one(renderer, "composer-field").props.onChangeText("By the coast"));
    const close = one(renderer, "answer-clear");
    chat.held.hold();
    await press(one(renderer, "send"));
    await settle(() => chat.sent("request.answer").length === 1);
    expect(notificationAsync).not.toHaveBeenCalled();
    expect(close.props.disabled).toBe(true);
    await press(close);
    await act(() => chat.held.release());
    await settle(() => vi.mocked(notificationAsync).mock.calls.length > 0);
    expect(notificationAsync).toHaveBeenCalledExactlyOnceWith("success");
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(all(renderer, "send")).toHaveLength(0);
    expect(chat.sent("message.send")).toHaveLength(2);
  });

  it("F-704: Answer stays disabled while a choice sends", async () => {
    const { chat, renderer } = await asked();
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    chat.held.hold();
    await press(one(renderer, "question-option-A"));
    expect(one(renderer, "answer-resume").props.disabled).toBe(true);
    await act(() => chat.held.release());
  });

  it("F-704: a settled question leaves its unsent words for an explicit switch to a message", async () => {
    const { renderer, chat, transcript } = await asked();
    await act(async () => one(renderer, "composer-field").props.onChangeText("By the coast"));
    await press(one(renderer, "question-option-A"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(one(renderer, "composer-field").props.value).toBe("By the coast");
    expect(one(renderer, "send").props.disabled).toBe(true);
    expect(chat.sent("message.send")).toHaveLength(2);
    await press(one(renderer, "answer-clear"));
    expect(one(renderer, "send").props.disabled).toBe(false);
    expect(one(renderer, "composer-field").props.placeholder).toBe(`Ask ${chat.bot().name}`);
  });

  it("F-704: a card with only its own options leaves the composer for a message", async () => {
    const { renderer, chat } = await asked([
      {
        type: "ask",
        id: "route",
        kind: "approval",
        prompt: ROUTE,
        options: [
          { id: "lake", label: "Lake loop" },
          { id: "ridge", label: "Ridge trail" },
        ],
      },
    ]);
    expect(all(renderer, "answer-bar")).toHaveLength(0);
    expect(all(renderer, "question-own")).toHaveLength(0);
    expect(one(renderer, "composer-field").props.placeholder).toBe(`Ask ${chat.bot().name}`);
    await press(one(renderer, "question-option-B"));
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { optionId: "ridge" } }]);
  });

  it("#4731: a question's link shows its words and opens as a message's does; an approval's text stays as written", async () => {
    const address = `https://plants.example.com/${"seedlings".repeat(70)}`;
    const prompt = `Read [the guide](${address}). Move the pots?`;
    for (const kind of ["question", "approval"] as const) {
      native.opened = [];
      const { renderer } = await asked([{ ...ASKING[0]!, kind, prompt } as ScriptStep]);
      const title = one(renderer, "question-title");
      const links = title.findAll(
        (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
      );
      if (kind === "approval") {
        expect(textOf(title)).toBe(prompt);
        expect(links).toHaveLength(0);
        continue;
      }
      expect(textOf(title)).toBe("Read the guide. Move the pots?");
      expect(links.map(textOf)).toEqual(["the guide"]);
      await press(links[0]!);
      expect(native.opened).toEqual([address]);
    }
  });

  const approval = (allow: string): ScriptStep[] => [
    {
      type: "ask",
      id: "clear",
      kind: "approval",
      prompt: "Clear the build folder?",
      options: [
        { id: allow, label: "Allow" },
        { id: "decline", label: "Deny" },
      ],
    },
  ];

  async function helperChat(steps = ASKING) {
    const chat = await engineChat([
      [
        {
          type: "tool",
          id: "send",
          tool: "message_bot",
          input: { bot: "June", message: PICK, wait: true },
        },
        ...steps,
      ],
    ]);
    const { me, botId, key } = chat;
    const helper = await bot(me, "June");
    await me.apply({
      type: "setBotPermissions",
      botId,
      permissions: "full",
      stamp: stamp(me.client),
    });
    await chat.session.apply({
      type: "sendMessage",
      key,
      text: ASK,
      mode: "auto",
      attachmentIds: [],
    });
    const task = () => me.client.state.tasksByBot[helper]?.find((each) => each.waitingFor);
    await until(
      () =>
        !!task() &&
        !!me.client.state.transcripts[key]?.runs[0]?.steps.some((step) => step.messaged?.turnId),
    );
    const target = task()!;
    const storage = memoryStorage();
    const runtime = chat.runtime({ drafts: createDrafts(storage, me.client.store) });
    const open = vi.fn();
    const screen = chatScreen(chat);
    const { renderer } = await drawAppearing(
      chat,
      (state) => cloneElement(screen(state), { onOpenTask: open }),
      { runtime, createNodeMock },
    );
    expect(all(renderer, "messaged-card")).toHaveLength(1);
    return { chat, runtime, renderer, target, storage, open };
  }

  it("#8202: at the largest size VoiceOver names the helper and answering reaches only its previewed task", async () => {
    native.fontScale = 3.1;
    const { chat, renderer, target } = await helperChat();
    expect(one(renderer, "messaged-toggle").props.accessibilityLabel).toContain("June");
    expect(textOf(one(renderer, "messaged-state"))).toBe("Waiting for you");
    await waitForScreen(() => all(renderer, "question-option-A").length === 1);
    expect(textOf(one(renderer, "question-title"))).toBe(ROUTE);
    expect(one(renderer, "messaged-state").parent).toBe(one(renderer, "messaged-toggle"));
    expect(one(renderer, "question-option-A").props.style({ pressed: false })).toMatchObject({
      flexDirection: "column",
    });
    expect(one(renderer, "question-dismiss").props.accessibilityLabel).toContain("June");
    expect(chat.commands).toContainEqual({ type: "openSession", key: target.key, preview: true });
    await press(one(renderer, "question-option-A"));
    await waitForScreen(() =>
      chat.commands.some(
        (command) => command.type === "closeSession" && command.key === target.key,
      ),
    );
    expect(chat.commands.filter((command) => command.type === "answerQuestion")).toMatchObject([
      { key: target.key, stamp: stamp(chat.me.client), questionId: target.asking!.requestId },
    ]);
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { optionId: "lake" } }]);
  });

  it("#8202: scrolling keeps the reader’s place, folding releases the preview and June shares one draft across chats and launches", async () => {
    focus.mockClear();
    const { chat, renderer, target, runtime, storage } = await helperChat();
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    const place = runtime.drafts.place(chat.me.client.state.connection, target.key).key;
    await act(async () => runtime.drafts.set(place, "Keep this message"));
    await act(async () => one(renderer, "question-own").props.onChangeText("Old bridge"));
    const list = one(renderer, "transcript");
    await act(async () => {
      one(renderer, "question-own").props.onFocus();
      list.props.onScrollBeginDrag();
      list.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 1200 },
          contentSize: { height: 2100 },
          layoutMeasurement: { height: 700 },
        },
      });
      list.props.onScrollEndDrag();
    });
    scrollTo.mockClear();
    listHeight = 240;
    await act(async () =>
      list.props.onLayout({ nativeEvent: { layout: { width: 390, height: listHeight } } }),
    );
    expect(scrollTo).not.toHaveBeenCalled();
    listHeight = 700;
    await press(one(renderer, "messaged-toggle"));
    expect(textOf(one(renderer, "messaged-state"))).toBe("Waiting for you");
    expect(all(renderer, "question-card")).toHaveLength(0);
    expect(chat.commands).toContainEqual({ type: "closeSession", key: target.key, preview: true });
    await press(one(renderer, "messaged-toggle"));
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    expect(one(renderer, "question-own").props.value).toBe("Old bridge");
    expect(focus).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
    const helper = chatScreen(
      { ...chat, botId: target.botId, key: target.key },
      { bot: chat.me.client.state.bots.find((bot) => bot.id === target.botId)! },
    );
    const { renderer: own } = await drawAppearing(chat, helper, { runtime, createNodeMock });
    await waitForScreen(() => all(own, "question-card").length === 1);
    expect(one(own, "composer-field").props.value).toBe("Old bridge");
    await act(async () => one(own, "composer-field").props.onChangeText("Footpath"));
    await until(() => storage.data.get(DRAFTS_KEY)?.includes("Footpath") === true);
    await act(async () => own.unmount());
    const drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ drafts }),
      createNodeMock,
    });
    await waitForScreen(() => all(again, "question-own").length === 1);
    expect(one(again, "question-own").props.value).toBe("Footpath");
    await press(one(again, "question-send-own"));
    await waitForScreen(
      () => chat.sent("request.answer").length > 0 && drafts.questionId(place) === null,
    );
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: "Footpath" } }]);
    expect(drafts.aside(place)).toBe("Keep this message");
  });

  it("#6256: in a helper's card, an option chosen after typing is marked, and Send sends the options and not the words", async () => {
    const { chat, renderer, runtime, target } = await helperChat([
      { ...ASKING[0]!, several: true } as ScriptStep,
    ]);
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    const place = runtime.drafts.place(chat.me.client.state.connection, target.key).key;
    await act(async () => one(renderer, "question-own").props.onChangeText("Old bridge"));
    await press(one(renderer, "question-option-A"));
    expect(one(renderer, "question-own").props.value).toBe("");
    expect(runtime.drafts.questionId(place)).toBeNull();
    expect(textOf(one(renderer, "question-progress"))).toBe("1 chosen");
    await press(one(renderer, "question-option-B"));
    expect(textOf(one(renderer, "question-progress"))).toBe("2 chosen");
    await press(one(renderer, "question-send"));
    await waitForScreen(() => chat.sent("request.answer").length > 0);
    expect(chat.sent("request.answer")).toMatchObject([
      { answer: { optionIds: ["lake", "ridge"] } },
    ]);
  });

  it("#8202: a private answer survives folding but is never saved for another launch", async () => {
    const { renderer, runtime, target, chat, storage } = await helperChat([
      { ...ASKING[0]!, secret: true } as ScriptStep,
    ]);
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    const place = runtime.drafts.place(chat.me.client.state.connection, target.key).key;
    await act(async () => one(renderer, "question-own").props.onChangeText("Hidden bridge"));
    await press(one(renderer, "messaged-toggle"));
    await press(one(renderer, "messaged-toggle"));
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    expect(one(renderer, "question-own").props.value).toBe("Hidden bridge");
    expect(runtime.drafts.secret(place)).toBe(true);
    expect([...storage.data.values()].join("")).not.toContain("Hidden bridge");
  });

  for (const secret of [false, true]) {
    it(`#8202: ${secret ? "clearing a secret" : "editing an answer"} in June's chat discards the refused inline retry`, async () => {
      const { chat, renderer, runtime, target } = await helperChat([
        { ...ASKING[0]!, secret } as ScriptStep,
      ]);
      await waitForScreen(() => all(renderer, "question-own").length === 1);
      await act(async () => one(renderer, "question-own").props.onChangeText("Old bridge"));
      vi.spyOn(chat.session, "apply").mockRejectedValueOnce(new Error("Try later"));
      await press(one(renderer, "question-send-own"));
      expect(all(renderer, "question-try-again")).toHaveLength(1);
      await act(async () => renderer.unmount());
      const helper = chatScreen(
        { ...chat, botId: target.botId, key: target.key },
        { bot: chat.me.client.state.bots.find((bot) => bot.id === target.botId)! },
      );
      const { renderer: own } = await drawAppearing(chat, helper, { runtime, createNodeMock });
      await waitForScreen(() => all(own, "question-try-again").length === 1);
      const retry = one(own, "question-try-again").props;
      await act(async () => {
        one(own, "composer-field").props.onChangeText(secret ? "" : "Footpath");
        if (secret) retry.onPress({ nativeEvent: {} });
      });
      expect(chat.commands.filter((command) => command.type === "answerQuestion")).toHaveLength(1);
      expect(all(own, "question-error")).toHaveLength(0);
      const place = runtime.drafts.place(chat.me.client.state.connection, target.key).key;
      expect(runtime.questions.get(questionKey(place, target.asking!.requestId))).toMatchObject({
        attempt: null,
        refused: null,
      });
    });
  }

  it("#8202: a refused preview never releases another screen's hold", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    await press(one(renderer, "messaged-toggle"));
    chat.commands.length = 0;
    const apply = chat.session.apply.bind(chat.session);
    vi.spyOn(chat.session, "apply").mockImplementation(async (command) => {
      if (command.type === "openSession") throw new Error("Four chats open");
      return apply(command);
    });
    await press(one(renderer, "messaged-toggle"));
    expect(textOf(one(renderer, "messaged-body"))).toContain("June needs your approval.");
    await press(one(renderer, "messaged-toggle"));
    expect(chat.commands.filter(({ type }) => type !== "readExchange")).toEqual([
      { type: "openSession", key: target.key, preview: true },
    ]);
  });

  it("#8202: folding a loaded card releases its preview before another screen can take it over", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    chat.commands.length = 0;
    act(() => one(renderer, "messaged-toggle").props.onPress({ nativeEvent: {} }));
    expect(chat.commands).toEqual([{ type: "closeSession", key: target.key, preview: true }]);
  });

  it("#8202: a preview acquired after folding releases its hold exactly once on success", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    await press(one(renderer, "messaged-toggle"));
    chat.commands.length = 0;
    const opening = deferred<void>();
    const apply = chat.session.apply.bind(chat.session);
    vi.spyOn(chat.session, "apply").mockImplementation(async (command) => {
      if (command.type === "openSession") await opening.promise;
      return apply(command);
    });
    await press(one(renderer, "messaged-toggle"));
    await press(one(renderer, "messaged-toggle"));
    const closes = () => chat.commands.filter((command) => command.type === "closeSession");
    expect(closes()).toHaveLength(0);
    await act(async () => opening.resolve());
    await waitForScreen(() => closes().length > 0);
    expect(closes()).toEqual([{ type: "closeSession", key: target.key, preview: true }]);
  });

  it("#8202: only the messaged run's ordinary open questions appear, and a read-only helper has no controls", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-card").length === 1);
    const { store } = chat.me.client;
    const transcript = store.get().transcripts[target.key]!;
    const card = transcript.questions[0]!;
    await act(async () =>
      store.update((state) => ({
        ...state,
        tasksByBot: { ...state.tasksByBot, [target.botId]: [{ ...target, cantWrite: true }] },
        transcripts: {
          ...state.transcripts,
          [target.key]: {
            ...transcript,
            questions: [
              { ...card, id: "other", runId: "elsewhere" },
              { ...card, id: "form", ordinary: false },
              { ...card, id: "closed", status: "closed" },
              card,
            ],
          },
        },
      })),
    );
    expect(all(renderer, "question-card")).toHaveLength(1);
    expect(all(renderer, "question-own")).toHaveLength(0);
    expect(one(renderer, "question-option-A").props.disabled).toBe(true);
    await press(one(renderer, "question-option-A"));
    expect(chat.sent("request.answer")).toHaveLength(0);
  });

  it("#8202: reconnecting waits for the helper's own history before sending a waiting choice once", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-option-A").length === 1);
    const { store } = chat.me.client;
    const connection = store.get().connection;
    const transcript = store.get().transcripts[target.key]!;
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...connection, status: "disconnected" },
      })),
    );
    await press(one(renderer, "question-option-A"));
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection,
        transcripts: { ...state.transcripts, [target.key]: { ...transcript, behind: true } },
      })),
    );
    expect(chat.sent("request.answer")).toHaveLength(0);
    await act(async () =>
      store.update((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [target.key]: transcript },
      })),
    );
    await waitForScreen(() => all(renderer, "messaged-body").length === 0);
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { optionId: "lake" } }]);
  });

  it("#8202: an offline answer waits and a different computer never sees or sends it", async () => {
    const { chat, renderer } = await helperChat();
    await waitForScreen(() => all(renderer, "question-option-A").length === 1);
    const { store } = chat.me.client;
    const connection = store.get().connection;
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...connection, status: "disconnected" },
      })),
    );
    await press(one(renderer, "question-option-A"));
    expect(all(renderer, "question-waits")).toHaveLength(1);
    await act(async () =>
      store.update((state) => ({ ...state, connection: { ...connection, gatewayId: "other" } })),
    );
    expect(all(renderer, "question-card")).toHaveLength(0);
    expect(chat.sent("request.answer")).toHaveLength(0);
  });

  it("#8202: an answer on another device removes the open request without a second answer", async () => {
    const { chat, renderer, target } = await helperChat();
    await waitForScreen(() => all(renderer, "question-option-A").length === 1);
    const other = await peer(chat.address);
    await other.apply({ type: "openSession", key: target.key });
    await until(() => !!other.client.state.transcripts[target.key]?.questions.length);
    await act(async () =>
      other.apply({
        type: "answerQuestion",
        key: target.key,
        stamp: stamp(other.client),
        questionId: target.asking!.requestId,
        answers: { answer: ["Trail"] },
      }),
    );
    await waitForScreen(() => all(renderer, "messaged-body").length === 0);
    expect(chat.sent("request.answer")).toHaveLength(0);
    expect(chat.commands).toContainEqual({ type: "closeSession", key: target.key, preview: true });
  });

  it("#8202: June's command, details and authority checks precede a single approval in her task", async () => {
    const command = "git status";
    const { chat, renderer, target } = await helperChat([
      {
        ...approval("accept")[0]!,
        action: { kind: "command", command, exact: true },
      } as ScriptStep,
    ]);
    await waitForScreen(() => all(renderer, "approval-approve").length === 1);
    expect(textOf(one(renderer, "approval-asked"))).toBe(command);
    await press(one(renderer, "approval-details"));
    expect(textOf(one(renderer, "approval-call"))).toBe(command);
    const { store } = chat.me.client;
    const connection = store.get().connection;
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...connection, canApprove: false, canManage: false },
      })),
    );
    expect(all(renderer, "approval-always")).toHaveLength(0);
    await press(one(renderer, "approval-approve"));
    expect(chat.sent("request.answer")).toHaveLength(0);
    await act(async () => store.update((state) => ({ ...state, connection })));
    await press(one(renderer, "approval-approve"));
    await waitForScreen(() => all(renderer, "messaged-body").length === 0);
    expect(chat.commands.filter((command) => command.type === "resolveApproval")).toMatchObject([
      { key: target.key, approvalId: target.asking!.requestId, decision: "allow-once" },
    ]);
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { optionId: "accept" } }]);
  });

  it("#8202: another person's approval and an incomplete decision never offer a yes", async () => {
    const { chat, renderer, target } = await helperChat(approval("accept"));
    await waitForScreen(() => all(renderer, "approval-card").length === 1);
    const { store } = chat.me.client;
    const transcript = store.get().transcripts[target.key]!;
    const card = transcript.approvals[0]!;
    for (const change of [
      { you: { answer: false, decline: false }, canAnswer: [{ name: "Robin" }] },
      { decisionCut: true },
    ]) {
      await act(async () =>
        store.update((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [target.key]: { ...transcript, approvals: [{ ...card, ...change }] },
          },
        })),
      );
      expect(all(renderer, "approval-approve")).toHaveLength(0);
      expect(all(renderer, "approval-always")).toHaveLength(0);
      if (change.you) {
        expect(textOf(one(renderer, "approval-who"))).toContain("Robin");
        expect(all(renderer, "approval-deny")).toHaveLength(0);
      }
    }
  });

  it("#8202: a stopped approval closes and releases the task", async () => {
    const { chat, renderer, target } = await helperChat(approval("accept"));
    await waitForScreen(() => all(renderer, "approval-card").length === 1);
    const runId = chat.me.client.state.transcripts[target.key]!.approvals[0]!.runId!;
    await act(async () => chat.session.apply({ type: "stopRun", key: target.key, runId }));
    await waitForScreen(() => all(renderer, "messaged-body").length === 0);
    expect(chat.commands).toContainEqual({ type: "closeSession", key: target.key, preview: true });
    expect(chat.sent("request.answer")).toHaveLength(0);
  });

  it("#8202: mail and Mac access take the reader to June's chat with no inline decision", async () => {
    const { chat, renderer, target, open } = await helperChat(approval("accept"));
    await waitForScreen(() => all(renderer, "approval-card").length === 1);
    const { store } = chat.me.client;
    const transcript = store.get().transcripts[target.key]!;
    for (const action of [
      { computer: "consent" },
      { macBlocked: true },
      { mail: { state: "waiting" } },
    ]) {
      await act(async () =>
        store.update((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [target.key]: {
              ...transcript,
              approvals: transcript.approvals.map((card) => ({
                ...card,
                action: { kind: "tool", ...action } as core.ApprovalAction,
              })),
            },
          },
        })),
      );
      expect(textOf(one(renderer, "messaged-body"))).toContain("June needs your approval.");
      expect(all(renderer, "approval-approve")).toHaveLength(0);
      expect(all(renderer, "mail-card")).toHaveLength(0);
    }
    await press(one(renderer, "messaged-open"));
    expect(open).toHaveBeenCalledWith({
      botId: target.botId,
      key: target.key,
      runId: transcript.approvals[0]!.runId,
    });
  });

  async function teamChat(steps: ScriptStep[]) {
    const chat = await engineChat([steps]);
    const { me, botId } = chat;
    const helper = await bot(me, "June");
    const at = stamp(me.client);
    const { teamId } = await me.apply({
      type: "createBotTeam",
      stamp: at,
      team: {
        name: "Studio",
        leadBotId: botId,
        route: "open",
        members: [botId, helper].map((botId) => ({ botId, role: "" })),
        goal: "",
        example: "",
      },
    });
    const { key } = await me.apply({ type: "openBotTeamChat", teamId, stamp: at });
    await until(() => !!me.client.state.tasksByBot[botId]?.some((t) => t.key === key));
    const runtime = chat.runtime();
    const { renderer } = await drawAppearing(chat, chatScreen({ ...chat, key }), {
      runtime,
      createNodeMock: (element) =>
        element.type === "TextInput" ? { focus, setSelection: vi.fn() } : createNodeMock(element),
    });
    await waitForScreen(() => me.client.state.transcripts[key]?.status === "ready");
    return { chat, renderer, key, helper, runtime };
  }

  it("#8155: a refused draft and newer words for another bot wait for a recipient", async () => {
    const { chat, renderer, key, helper, runtime } = await teamChat(ASKING);
    const drafts = runtime.drafts;
    const place = drafts.place(chat.me.client.state.connection, key).key;
    await act(async () => {
      const held = drafts.hold(place, "Blue", undefined, 0, {
        kind: "bot",
        botId: helper,
        name: "June",
        insert: "@June",
        description: null,
      });
      drafts.set(place, "For Otto");
      held.back();
    });
    expect(one(renderer, "composer-field").props.value).toBe("@June Blue\nFor Otto");
    expect(one(renderer, "send").props.disabled).toBe(true);
    await press(one(renderer, "send"));
    expect(chat.sent("message.send")).toHaveLength(0);
    await press(one(renderer, "draft-recipient:" + helper));
    expect(one(renderer, "send").props.disabled).toBe(false);
    await press(one(renderer, "send"));
    expect(chat.commands).toContainEqual(
      expect.objectContaining({
        type: "sendMessage",
        handTo: helper,
        text: "@June Blue\nFor Otto",
      }),
    );
  });

  it("#8155: streaming the lead’s words keeps the team history until the run changes", async () => {
    const { chat, key } = await teamChat(ASKING);
    const store = chat.me.client.store;
    await act(async () => {
      await chat.session.apply({
        type: "sendMessage",
        key,
        text: "Plan",
        mode: "auto",
        attachmentIds: [],
      });
    });
    await waitForScreen(() => store.get().transcripts[key]?.questions.length === 1);
    const measure = vi.spyOn(core, "openChat");
    try {
      const change = async (text: string, complete = false) =>
        act(async () => {
          store.update((state) => {
            const t = state.transcripts[key]!;
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [key]: {
                  ...t,
                  runs: t.runs.map((run) => ({
                    ...run,
                    text,
                    ...(complete && { textComplete: true }),
                  })),
                },
              },
            };
          });
        });
      for (let i = 0; i < 12; i++) await change("Plan " + i);
      expect(measure).toHaveBeenCalledTimes(0);
      await change("Done", true);
      expect(measure).toHaveBeenCalledTimes(1);
    } finally {
      measure.mockRestore();
    }
  });

  it("#8155: choosing @June sends only to June and her question can be answered inside Studio", async () => {
    const { chat, renderer, key, helper } = await teamChat(ASKING);
    await focusField(renderer);
    const field = () => one(renderer, "composer-field").props;
    await act(async () => {
      field().onChangeText("Check @Ju");
      field().onSelectionChange({ nativeEvent: { selection: { start: 9, end: 9 } } });
    });
    await waitForScreen(() => all(renderer, "composer-menu-row").length === 1);
    await press(one(renderer, "composer-menu-row"));
    expect(field().value).toBe("Check ");
    await press(one(renderer, "send"));
    await waitForScreen(() => all(renderer, "question-option-A").length === 1);
    expect(chat.commands).toContainEqual(
      expect.objectContaining({ type: "sendMessage", key, handTo: helper, text: "Check" }),
    );
    expect(textOf(one(renderer, "team-request"))).toContain("June");
    await press(one(renderer, "question-option-A"));
    await waitForScreen(
      () => chat.me.client.state.tasksByBot[helper]?.some((t) => t.status === "done") === true,
    );
  });

  it("#8182: a helper's own field returns after a restart until answered or skipped, and a secret never reaches storage", async () => {
    for (const end of ["answer", "skip", "secret"]) {
      const steps = end === "secret" ? [{ ...ASKING[0]!, secret: true } as ScriptStep] : ASKING;
      const { chat, renderer, key, helper } = await teamChat(steps);
      await act(async () => {
        await chat.session.apply({
          type: "sendMessage",
          key,
          handTo: helper,
          text: "Plan",
          mode: "auto",
          attachmentIds: [],
        });
      });
      await waitForScreen(() => all(renderer, "question-own").length === 1);
      await act(async () => renderer.unmount());
      const storage = memoryStorage();
      const writes = vi.spyOn(storage, "set");
      const open = async () => {
        const drafts = createDrafts(storage, chat.me.client.store);
        const { renderer } = await drawAppearing(chat, chatScreen({ ...chat, key }), {
          runtime: chat.runtime({ drafts }),
          createNodeMock,
        });
        await waitForScreen(() => all(renderer, "question-own").length === 1);
        return { renderer, drafts };
      };
      const first = await open();
      await act(async () => one(first.renderer, "question-own").props.onChangeText("By the coast"));
      await first.drafts.saveBeforePairing();
      await act(async () => first.renderer.unmount());
      await first.drafts.handOver();
      const again = await open();
      if (end === "secret") {
        expect(writes.mock.calls.flat().join("")).not.toContain("By the coast");
        expect(one(again.renderer, "question-own").props.value).toBe("");
      } else {
        expect(one(again.renderer, "question-own").props.value).toBe("By the coast");
        expect(one(again.renderer, "composer-field").props.value).toBe("");
        await press(
          one(again.renderer, end === "answer" ? "question-send-own" : "question-dismiss"),
        );
        await waitForScreen(() => all(again.renderer, "question-own").length === 0);
        await again.drafts.saveBeforePairing();
        expect(storage.data.get(DRAFTS_KEY) ?? "").not.toContain("By the coast");
      }
      await act(async () => again.renderer.unmount());
    }
  });

  async function teamApproval() {
    const { chat, renderer, key, helper } = await teamChat(approval("accept"));
    await act(async () => {
      await chat.session.apply({
        type: "sendMessage",
        key,
        handTo: helper,
        text: "Clear it",
        mode: "auto",
        attachmentIds: [],
      });
    });
    await waitForScreen(() => all(renderer, "approval-deny").length === 1);
    return { chat, renderer, key, helper };
  }

  it("#8155: a waiting helper has a named approval in the team and Stop reaches it without a lead run", async () => {
    const { chat, renderer, key, helper } = await teamApproval();
    expect(textOf(one(renderer, "team-request"))).toContain("June");
    expect(homeWork(chat.me.client.state, {}, new Map()).needs).toMatchObject([
      { bot: { id: helper }, chat: { key }, badge: "Approval" },
    ]);
    await press(one(renderer, "stop"));
    expect(chat.commands).toContainEqual({ type: "stopBotTeam", key });
    await waitForScreen(
      () => all(renderer, "stop").length === 0 && all(renderer, "approval-deny").length === 0,
    );
  });

  it("#8202: Studio keeps the helper's Mac controls and the waiting email with Don't send", async () => {
    const { chat, renderer } = await teamApproval();
    const { store } = chat.me.client;
    const request = homeWork(store.get(), {}, new Map()).needs[0]!;
    const change = (action: core.ApprovalAction) =>
      act(async () =>
        store.update((state) => {
          const transcript = state.transcripts[request.key]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [request.key]: {
                ...transcript,
                approvals: transcript.approvals.map((card) => ({ ...card, action })),
              },
            },
          };
        }),
      );
    await change({ kind: "access", computer: "consent" });
    expect(all(renderer, "approval-approve")).toHaveLength(1);
    expect(all(renderer, "approval-deny")).toHaveLength(1);
    await change({
      kind: "access",
      mail: {
        from: "desk@example.com",
        to: ["ferry@example.com"],
        cc: [],
        bcc: [],
        subject: "Ferry times",
        body: "The ferry leaves at six.",
        digest: "5f".repeat(32),
        state: "waiting",
      },
    });
    expect(textOf(one(renderer, "team-request"))).toContain("The ferry leaves at six.");
    expect(all(renderer, "mail-decline")).toHaveLength(1);
  });

  it("#8155: a decision in Studio goes to the helper’s request once and stays under her name", async () => {
    const { chat, renderer } = await teamApproval();
    const request = homeWork(chat.me.client.state, {}, new Map()).needs[0]!;
    await press(one(renderer, "approval-deny"));
    await waitForScreen(() => all(renderer, "approval-folded").length === 1);
    expect(textOf(one(renderer, "team-request"))).toContain("June");
    expect(chat.commands.filter((command) => command.type === "resolveApproval")).toMatchObject([
      { key: request.key, decision: "deny" },
    ]);
    expect(chat.sent("request.answer")).toHaveLength(1);
  });

  it("F-292: a pending approval says Waiting for you on the iPhone", async () => {
    const { renderer } = await asked(approval("accept"));
    expect(one(renderer, "running-text").children).toEqual(["Waiting for you"]);
  });

  it("#4552: only a device that can change bots can let one stop asking", async () => {
    const { renderer, chat, transcript } = await asked([
      { type: "tool", id: "off", tool: "set_asking", input: { on: false } },
    ]);
    const name = chat.bot().name;
    const allow = one(renderer, "approval-approve").props.onPress;
    expect(textOf(one(renderer, "approval-title"))).toBe(
      `Let ${name} work without asking you first?`,
    );
    expect(textOf(one(renderer, "approval-reason"))).toContain("This run still asks.");
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage: false },
      }));
      allow();
    });
    expect(chat.sent("request.answer")).toHaveLength(0);
    expect(all(renderer, "approval-approve")).toHaveLength(0);
    expect(textOf(one(renderer, "approval-card"))).toContain(
      `Only someone who can change ${name}'s settings can allow this.`,
    );
    await press(one(renderer, "approval-deny"));
    await settle(() => transcript().approvals[0]?.status === "denied");
    expect(chat.sent("request.answer")).toHaveLength(1);
    expect(textOf(one(renderer, "approval-folded"))).toContain(
      `Ask before changes stayed on for ${name}.`,
    );
  });

  it("F-705: a session grant is never offered as a one-time approval", async () => {
    const { renderer, transcript } = await asked(approval("acceptForSession"));
    expect(transcript().approvals[0]?.allowedDecisions).toEqual(["deny"]);
    expect(all(renderer, "approval-always")).toHaveLength(0);
    expect(all(renderer, "approval-approve")).toHaveLength(0);
    expect(all(renderer, "approval-deny")).toHaveLength(1);
  });

  it.each([
    ["approve", "accept", "allowed", "Allowed once"],
    ["deny", "decline", "denied", "Denied"],
  ])(
    "F-705 F-663: %s decides the card once, with activity closed",
    async (decision, optionId, status, outcome) => {
      const { renderer, chat, transcript } = await asked(approval("accept"));
      expect(all(renderer, "pending-approval")).toHaveLength(0);
      expect(all(renderer, "approval-card")).toHaveLength(1);
      expect(all(renderer, "answer-bar")).toHaveLength(0);
      const decide = one(renderer, `approval-${decision}`).props.onPress;
      await act(async () => {
        decide();
        decide();
      });
      await settle(() => transcript().approvals[0]?.status === status);
      expect(chat.sent("request.answer")).toMatchObject([{ answer: { optionId } }]);
      await settle(() => vi.mocked(notificationAsync).mock.calls.length > 0);
      expect(notificationAsync).toHaveBeenCalledExactlyOnceWith(
        decision === "deny" ? "warning" : "success",
      );
      expect(all(renderer, "approval-approve")).toHaveLength(0);
      expect(all(renderer, "approval-deny")).toHaveLength(0);
      const folded = one(renderer, "approval-folded");
      expect(folded.props.accessibilityLabel).toBe(`${outcome}. Clear the build folder?`);
      expect(
        folded
          .findAll((node) => node.type === ("Text" as never))
          .map((node) => node.children.join("")),
      ).toEqual([outcome, "Clear the build folder?"]);
    },
  );

  it("F-721: an approval says what the bot wants to do, the command under it, before and after", async () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    const { renderer, transcript } = await asked([
      {
        ...approval("accept")[0]!,
        prompt: command,
        action: { kind: "command", command },
      } as ScriptStep,
    ]);
    const text = (node: ReactTestInstance) =>
      node.findAll((each) => each.type === ("Text" as never)).map((each) => each.children.join(""));
    expect(text(one(renderer, "approval-title"))).toEqual(["Run a command"]);
    expect(all(renderer, "approval-reason")).toHaveLength(0);
    // The command itself is one step down, behind Details.
    expect(all(renderer, "approval-call")).toHaveLength(0);
    await press(one(renderer, "approval-details"));
    expect(text(one(renderer, "approval-call"))).toEqual([command]);
    await press(one(renderer, "approval-approve"));
    await settle(() => transcript().approvals[0]?.status === "allowed");
    const folded = one(renderer, "approval-folded");
    expect(folded.props.accessibilityLabel).toBe(`Allowed once. Run a command. ${command}`);
    expect(text(folded)).toEqual(["Allowed once", "Run a command", command]);
  });

  it("F-721: a Codex approval keeps the reason it gave, one line under the command", async () => {
    const command = "curl -O https://example.com/receipts.zip";
    const reason = "Needs network access to fetch the receipts.";
    const { renderer } = await asked([
      {
        ...approval("accept")[0]!,
        prompt: `${reason}\n${command}`,
        action: { kind: "command", command, reason },
      } as ScriptStep,
    ]);
    expect(textOf(one(renderer, "approval-title"))).toBe("Run a command");
    expect(textOf(one(renderer, "approval-reason"))).toBe(reason);
    await press(one(renderer, "approval-details"));
    expect(textOf(one(renderer, "approval-call"))).toBe(command);
  });

  it("#3705: Allow once, Always allow and Don't allow; Always allow leaves one line that links to Rules", async () => {
    const command = "git status";
    const { renderer, chat, transcript } = await asked([
      {
        ...approval("accept")[0]!,
        prompt: command,
        action: { kind: "command", command, exact: true },
      } as ScriptStep,
    ]);
    expect(textOf(one(renderer, "approval-approve"))).toBe("Allow once");
    expect(textOf(one(renderer, "approval-always"))).toBe("Always allow");
    expect(textOf(one(renderer, "approval-deny"))).toBe("Don't allow");
    await press(one(renderer, "approval-always"));
    await settle(() => transcript().approvals[0]?.status === "allowed");
    expect(chat.sent("request.answer")).toMatchObject([
      { answer: { optionId: "accept", always: true } },
    ]);
    await settle(() => vi.mocked(notificationAsync).mock.calls.length > 0);
    expect(notificationAsync).toHaveBeenCalledExactlyOnceWith("success");
    expect(all(renderer, "approval-folded")).toHaveLength(0);
    expect(textOf(one(renderer, "approval-always-line"))).toContain(
      `Always allowed. ${chat.bot().name} runs git status without asking.`,
    );
  });

  it("#4811: a device that may work with bots but not manage them is offered Allow and Don't allow, no Always allow", async () => {
    const command = "git status";
    const { renderer, chat } = await asked([
      {
        ...approval("accept")[0]!,
        prompt: command,
        action: { kind: "command", command, exact: true },
      } as ScriptStep,
    ]);
    expect(all(renderer, "approval-always")).toHaveLength(1);
    await act(async () => {
      chat.me.client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage: false },
      }));
    });
    expect(all(renderer, "approval-always")).toHaveLength(0);
    expect(textOf(one(renderer, "approval-approve"))).toBe("Allow");
    expect(textOf(one(renderer, "approval-deny"))).toBe("Don't allow");
  });

  it("F-113: in a long turn each card goes where it came, an open one at the end, and an answer is your message where you gave it", async () => {
    const { renderer, transcript, chat } = await asked([
      { type: "say", pieces: ["Checking the shed first."] },
      ...approval("accept"),
      { type: "say", pieces: ["The shed is clear."] },
      ...ASKING,
      { type: "say", pieces: ["Planning the ridge."] },
    ]);
    // Each step a second after the last, so each row has a time of its own.
    chat.clock.step(1000);
    await press(one(renderer, "approval-approve"));
    await settle(() => transcript().questions[0]?.status === "pending");
    await settle(() => all(renderer, "turn-bot").length === 3);
    const drawn = () =>
      renderer.root
        .findAll(
          (node) =>
            typeof node.type === "string" &&
            [
              "turn-user",
              "turn-bot",
              "approval-folded",
              "question-card",
              "question-quote",
            ].includes(node.props.testID as string),
        )
        .map(
          (node) =>
            `${node.props.testID}${node.props.testID === "turn-bot" ? `: ${textOf(node)}` : ""}`,
        );
    // The decided approval between what the bot said before and after it; the open question last.
    expect(drawn()).toEqual([
      "turn-user",
      `turn-bot: ${BOT_TEXT}`,
      "turn-user",
      "turn-bot: Checking the shed first.",
      "approval-folded",
      "turn-bot: The shed is clear.",
      "question-card",
    ]);
    chat.clock.step(1000);
    await press(one(renderer, "question-option-B"));
    await settle(() => all(renderer, "turn-bot").length === 4);
    expect(drawn()).toEqual([
      "turn-user",
      `turn-bot: ${BOT_TEXT}`,
      "turn-user",
      "turn-bot: Checking the shed first.",
      "approval-folded",
      "turn-bot: The shed is clear.",
      "question-quote",
      "turn-user",
      "turn-bot: Planning the ridge.",
    ]);
    expect(textOf(all(renderer, "turn-user").at(-1)!)).toBe("Ridge trail");
    // Every message of the bot's, short or long, is its words with no bubble.
    for (const bot of all(renderer, "turn-bot"))
      expect([bot.props.style].flat(3).some((style) => style?.backgroundColor)).toBe(false);
  });

  it("F-113: opening the question above an answer holds the reader's place: the end is no longer followed", async () => {
    const { renderer } = await asked();
    await press(one(renderer, "question-option-B"));
    await settle(() => all(renderer, "question-quote").length === 1);
    const transcript = one(renderer, "transcript");
    const grows = (content: number) =>
      act(async () => {
        transcript.props.onContentSizeChange(390, content);
        await sleep(5);
      });
    // At the end, following it: the list keeps to the end as it grows.
    await act(async () => {
      transcript.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript.props.onContentSizeChange(390, 1000);
      transcript.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 300 },
          contentSize: { height: 1000 },
          layoutMeasurement: { height: 700 },
        },
      });
    });
    expect(transcript.props.maintainScrollAtEnd).toBe(true);
    scrollToEnd.mockClear();
    await press(one(renderer, "question-quote"));
    await grows(1200);
    expect(transcript.props.maintainScrollAtEnd).toBe(false);
    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it("#3824: the keyboard risen to answer at the chat's end brings the question and its choices into view, and leaves a reader's place above it", async () => {
    const { renderer } = await asked();
    const transcript = one(renderer, "transcript");
    const scrolled = (y: number, inset?: number) =>
      act(async () =>
        transcript.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentInset: { bottom: inset },
            contentSize: { height: 1000 },
            layoutMeasurement: { height: 700 },
          },
        }),
      );
    // The card's row is the last 450 points of the content, its question above the end's view.
    let row = one(renderer, "question-card").parent!;
    while (!row.props.onLayout) row = row.parent!;
    scrollTo.mockClear();
    await act(async () => {
      transcript.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript.props.onContentSizeChange(390, 1000);
      row.props.onLayout({ nativeEvent: { layout: { x: 0, y: 550, width: 358, height: 450 } } });
    });
    // The card takes its initial place on the next frame, before the keyboard opens.
    await settle(() => scrollTo.mock.calls.some(([options]) => options.animated === false));
    const risen = async (during?: () => Promise<void>) => {
      scrollTo.mockClear();
      await act(async () => {
        for (const { event, run } of native.keyboard)
          if (event === "keyboardWillShow") run({ endCoordinates: { height: 336 } });
      });
      await during?.();
      await act(async () => {
        for (const { event, run } of native.keyboard) if (event === "keyboardDidShow") run({});
      });
    };
    await focusField(renderer);
    expect(one(renderer, "answer-bar")).toBeDefined();
    await scrolled(300);
    // The keyboard's inset can arrive with the old offset, before keyboardDidShow.
    await risen(() => scrolled(300, 336));
    expect(scrollTo).toHaveBeenCalledOnce();
    const { y } = scrollTo.mock.calls[0]![0] as { y: number };
    expect(y).toBeLessThan(550);
    expect(y).toBeGreaterThan(550 - 200);
    // Read up into the choices, the reader keeps the place the keyboard finds them at.
    await scrolled(450);
    await risen();
    expect(scrollTo).not.toHaveBeenCalled();
    await scrolled(300, 0);
    await risen(async () => {
      await act(async () => transcript.props.onScrollBeginDrag());
      await scrolled(450, 336);
    });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  /** The chat laid out 700 points tall over 1000 of content, the card's row at 550, `height` tall. */
  async function laidOut(renderer: ReactTestRenderer, height: number) {
    const transcript = one(renderer, "transcript");
    let row = one(renderer, "question-card").parent!;
    while (!row.props.onLayout) row = row.parent!;
    await act(async () => {
      transcript.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript.props.onContentSizeChange(390, 1000);
      row.props.onLayout({ nativeEvent: { layout: { x: 0, y: 550, width: 358, height } } });
    });
    await settle(() => scrollTo.mock.calls.some(([options]) => options.animated === false));
    const scrolled = (y: number, inset?: number) =>
      act(async () =>
        transcript.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentInset: { bottom: inset },
            contentSize: { height: 1000 },
            layoutMeasurement: { height: 700 },
          },
        }),
      );
    const keyboard = (event: string) =>
      act(async () => {
        for (const heard of native.keyboard)
          if (heard.event === event) heard.run({ endCoordinates: { height: 336 } });
      });
    return { scrolled, keyboard };
  }
  /** Where each scroll since `scrollTo` was cleared went. */
  const scrolledTo = () => scrollTo.mock.calls.map(([options]) => (options as { y: number }).y);

  async function appInChat() {
    const { renderer } = await asked();
    const events = await laidOut(renderer, 450);
    const transcript = one(renderer, "transcript");
    const box = { y: 300, height: 380 };
    const page = {
      current: {
        measureInWindow: (done: (...at: number[]) => void) => done(0, box.y, 390, box.height),
      },
    };
    const focus = (top: number, tapped = true) =>
      act(async () => native.appField!({ page, top, bottom: top + 48, tapped }));
    const grow = (height: number) =>
      act(async () => transcript.props.onContentSizeChange(390, height));
    return { ...events, transcript, box, page, focus, grow };
  }

  it("#8311: a drag ignores a moving field until the next tap in the app", async () => {
    const { transcript, focus, scrolled, keyboard } = await appInChat();
    await scrolled(100);
    await focus(90);
    native.visible = true;
    await keyboard("keyboardWillShow");
    await act(async () => transcript.props.onScrollBeginDrag());
    scrollTo.mockClear();
    await focus(91, false);
    await act(async () => transcript.props.onScrollEndDrag());
    await focus(92, false);
    expect(scrolledTo()).toEqual([]);
    await focus(92);
    expect(scrolledTo()[0]).toBeGreaterThan(100);
  });

  it("#8311: an app opened at the end follows new messages on dismissal even when the keyboard inset arrives first", async () => {
    const { focus, scrolled, keyboard, grow } = await appInChat();
    await scrolled(300);
    await keyboard("keyboardWillShow");
    await scrolled(300, 336);
    await focus(90);
    native.visible = true;
    await keyboard("keyboardDidShow");
    await grow(1300);
    scrollToEnd.mockClear();
    await keyboard("keyboardWillHide");
    await keyboard("keyboardDidHide");
    expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
  });

  it("#8311: the field stays clear as a banner moves the app and a taller page catches up to its field", async () => {
    const { focus, scrolled, keyboard, grow, box, page } = await appInChat();
    await scrolled(100);
    await focus(0);
    native.visible = true;
    await keyboard("keyboardWillShow");
    scrollTo.mockClear();
    box.y += 100;
    await grow(1100);
    expect(scrolledTo()[0]).toBeGreaterThan(100);
    await focus(390, false);
    scrollTo.mockClear();
    box.height = 460;
    await act(async () => native.appField!({ page, layout: true }));
    expect(scrolledTo()[0]).toBeGreaterThan(100);
  });

  it("#8311: the keyboard reveals an app's field and its next field, then gives back the reading place unless the reader dragged", async () => {
    const { transcript, scrolled, keyboard, focus, box } = await appInChat();
    await scrolled(50);
    scrollTo.mockClear();
    await focus(130);
    expect(scrolledTo()).toEqual([]);
    await keyboard("keyboardWillShow");
    expect(scrolledTo()).toEqual([]);
    native.visible = true;
    await keyboard("keyboardDidShow");
    const first = scrolledTo()[0]!;
    box.y -= first - 50;
    expect(box.y + 130 + 48).toBeLessThanOrEqual(700 - 336);
    await scrolled(first, 336);
    scrollTo.mockClear();
    await focus(350);
    expect(scrolledTo()).toEqual([]);
    await focus(250, false);
    expect(scrolledTo()[0]).toBeGreaterThan(first);
    await keyboard("keyboardWillHide");
    await keyboard("keyboardDidHide");
    expect(scrolledTo().at(-1)).toBe(50);

    box.y = 300;
    await scrolled(50);
    await focus(130);
    await keyboard("keyboardWillShow");
    await act(async () => transcript.props.onScrollBeginDrag());
    scrollTo.mockClear();
    await keyboard("keyboardWillHide");
    await keyboard("keyboardDidHide");
    expect(scrolledTo()).toEqual([]);
  });

  it("#6442: with the keyboard already up, Own answer and Answer bring the question's top into view from the end", async () => {
    const { renderer } = await asked();
    const { scrolled, keyboard } = await laidOut(renderer, 450);
    await focusField(renderer);
    await keyboard("keyboardWillShow");
    await keyboard("keyboardDidShow");
    // The waiting jump leaves the chat at its end, the keyboard over its foot: only the card's
    // choices show.
    await scrolled(636, 336);
    scrollTo.mockClear();
    await press(one(renderer, "question-own"));
    // Taller than the room left, the card shows from its top.
    await settle(() => scrollTo.mock.calls.length > 0);
    expect(scrolledTo()).toEqual([542]);
    await scrolled(636, 336);
    await press(one(renderer, "answer-clear"));
    scrollTo.mockClear();
    await press(one(renderer, "answer-resume"));
    await settle(() => scrollTo.mock.calls.length > 0);
    expect(scrolledTo()).toEqual([542]);
    // Only a press moves the chat: the reader's own place above stays as the field takes the focus.
    await scrolled(300, 336);
    scrollTo.mockClear();
    await focusField(renderer);
    await sleep(5);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("#6442: the answer bar that comes with the field's focus counts in the room the question is brought into", async () => {
    const { renderer } = await asked();
    const { scrolled, keyboard } = await laidOut(renderer, 280);
    await scrolled(300);
    await press(one(renderer, "question-own"));
    // The bar takes 48 points of the list before its layout says so.
    listHeight = 652;
    scrollTo.mockClear();
    await keyboard("keyboardWillShow");
    await scrolled(300, 336);
    await keyboard("keyboardDidShow");
    await settle(() => scrollTo.mock.calls.length > 0);
    // The whole card, 8 points clear of the bar: 550 + 280 + 8 - (652 - 336).
    expect(scrolledTo()).toEqual([522]);
  });

  it.each([
    ["is cleared", "answer-clear"],
    ["settles", "question-option-A"],
  ])(
    "#6442: Own answer on a stopped run's question that %s before the keyboard has risen brings no other question into view",
    async (_, before) => {
      const { chat, renderer, transcript } = await asked(ASKING, false, false, { after: ASKING });
      const { scrolled, keyboard } = await laidOut(renderer, 100);
      const { id, runId } = transcript().questions[0]!;
      await act(async () => {
        await chat.session.apply({ type: "stopRun", key: chat.key, runId: runId! });
        await until(() => transcript().runs.find((run) => run.id === runId)?.state === "stopped");
        await chat.session.apply({
          type: "sendMessage",
          key: chat.key,
          text: "And Sunday?",
          mode: "auto",
          attachmentIds: [],
        });
      });
      await settle(() => all(renderer, "question-card").length === 2);
      let row = all(renderer, "question-card").at(-1)!.parent!;
      while (!row.props.onLayout) row = row.parent!;
      await act(async () =>
        row.props.onLayout({ nativeEvent: { layout: { x: 0, y: 700, width: 358, height: 300 } } }),
      );
      await scrolled(100);
      await press(all(renderer, "question-own")[0]!);
      await focusField(renderer);
      scrollTo.mockClear();
      await keyboard("keyboardWillShow");
      await press(all(renderer, before)[0]!);
      // Its run is over, so a choice goes only with Send.
      if (before.startsWith("question-option")) await press(one(renderer, "question-send"));
      if (before !== "answer-clear")
        await settle(
          () => transcript().questions.find((card) => card.id === id)?.status === "answered",
        );
      // The box now answers the run going on, whose question nobody pressed for.
      expect(one(renderer, "composer-field").props.placeholder).toBe("Your answer");
      await keyboard("keyboardDidShow");
      await sleep(5);
      expect(scrollTo).not.toHaveBeenCalled();
    },
  );

  it("#9374: after Stop, a question says its answer goes as a new message, and a choice sends nothing until Send as new message", async () => {
    const { chat, renderer, transcript } = await asked();
    const { runId } = transcript().questions[0]!;
    expect(textOf(one(renderer, "question-card"))).not.toContain("This run ended.");
    await act(async () => {
      await chat.session.apply({ type: "stopRun", key: chat.key, runId: runId! });
      await until(() => transcript().runs.find((run) => run.id === runId)?.state === "stopped");
    });
    expect(textOf(one(renderer, "question-card"))).toContain(QUESTION_WORDS.runOver(false));
    expect(one(renderer, "question-send").props.accessibilityLabel).toBe(QUESTION_WORDS.sendNew);
    await press(one(renderer, "question-option-A"));
    await act(() => sleep(100));
    expect(chat.sent("request.answer")).toEqual([]);
    await press(one(renderer, "question-send"));
    await settle(() => chat.sent("request.answer").length === 1);
    await settle(() => transcript().runs.length === 2);
  });

  it("a hold on a message above the card offers the message's actions, no Reply, and leaves the card as it is", async () => {
    const { chat, renderer, transcript } = await asked();
    expect(order(renderer)).toEqual(["turn-user", "turn-bot", "turn-user", "question-card"]);
    // The question holds the composer, where a reply would go unseen: no Reply. The engine keeps
    // reactions, so React is offered.
    expect(heldOn(one(renderer, "turn-bot")).titles).toEqual(["React", "Copy", "Select Text"]);
    expect(all(renderer, "question-card")).toHaveLength(1);
    expect(transcript().questions[0]).toMatchObject({ status: "pending", submitting: false });
    expect(one(renderer, "question-option-A").props.accessibilityState).toMatchObject({
      selected: false,
      disabled: false,
    });
    await act(() => sleep(20));
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("files sent while the question is open go with their message, which waits queued behind the turn until the card is answered, then runs", async () => {
    const { chat, renderer, transcript, pickers } = await asked();
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    await act(async () => one(renderer, "composer-field").props.onChangeText("Take these too"));
    pickers.next = {
      status: "picked",
      files: [{ uri: NOTES_URI, name: "notes.txt", mimeType: "text/plain", bytes: NOTES.length }],
    };
    await chooseFiles(renderer);
    expect(pickers.asked).toEqual(["files"]);
    await press(one(renderer, "send"));
    // The engine has the message and its file at once, and keeps it queued behind the turn
    // that asks: the row says Sends when it's done, with its file under it and Cancel.
    await settle(() => transcript().outbox[0]?.status === "queued");
    expect(chat.sent("message.send")).toHaveLength(3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: "Take these too" });
    expect((chat.sent("message.send")[2] as { files?: unknown[] }).files).toHaveLength(1);
    expect(one(renderer, "outgoing-waiting").props.accessibilityLabel).toBe(
      "Take these too, Sends when it's done",
    );
    expect(
      one(renderer, "outgoing").findAll((node) => node.type === ("SentFiles" as never)),
    ).toHaveLength(1);
    expect(all(renderer, "outgoing-cancelQueued")).toHaveLength(1);
    // Answered, the asking turn ends and the queued message runs, with its file.
    await press(one(renderer, "question-option-B"));
    expect(chat.sent("request.answer")).toHaveLength(1);
    await settle(
      () => transcript().runs.length === 3 && transcript().runs[2]!.state === "completed",
    );
    const persons = chat.me.client.record(chat.key)!.messages.filter((m) => m.role === "person");
    // The answer is kept as the person's own message too, naming the question it answers.
    expect(persons.filter((m) => m.answers !== undefined)).toHaveLength(1);
    expect(
      persons.filter((m) => m.answers === undefined).map((m) => [m.text, m.files.length]),
    ).toEqual([
      [ASK, 0],
      [PICK, 0],
      ["Take these too", 1],
    ]);
    expect(transcript().outbox).toEqual([]);
  });
});

describe("#5923: words for a bot's question and for a message stay apart, on the engine", () => {
  const SECRET: ScriptStep[] = [{ ...ASKING[0]!, secret: true } as ScriptStep];
  const EARLIER = "Pack snacks for the ridge";
  const TYPED = "sk-example-not-a-real-key";
  const draftOf = (chat: Awaited<ReturnType<typeof asked>>) =>
    chat.runtime.drafts.place(chat.chat.me.client.state.connection, chat.chat.key).key;
  /** Words in the box as the question arrives. */
  const written = (chat: Awaited<ReturnType<typeof asked>>, words: string) =>
    act(async () => chat.runtime.drafts.set(draftOf(chat), words));
  const sentText = (chat: Awaited<ReturnType<typeof asked>>) =>
    JSON.stringify([chat.chat.sent("message.send"), chat.chat.sent("request.answer")]);

  async function askAgain(secret = false) {
    const storage = memoryStorage();
    const drawn = await asked(ASKING, false, false, {
      after: [
        {
          type: "ask",
          id: "meal",
          kind: "question",
          prompt: "What should I pack for lunch?",
          ...(secret && { secret: true as const }),
        },
      ],
      runtime: { drafts: createDrafts(storage) },
    });
    const { chat, renderer, transcript } = drawn;
    const { runId, id } = transcript().questions[0]!;
    await act(async () => one(renderer, "composer-field").props.onChangeText("Follow the river"));
    await act(async () => {
      await chat.session.apply({ type: "stopRun", key: chat.key, runId: runId! });
      await until(() => transcript().runs.find((run) => run.id === runId)?.state === "stopped");
      await chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text: "Plan lunch too",
        mode: "auto",
        attachmentIds: [],
      });
    });
    await waitForScreen(() => all(renderer, "question-own").length === 2);
    expect(drawn.runtime.drafts.questionId(draftOf(drawn))).toBe(id);
    await press(all(renderer, "question-own")[1]!);
    return { ...drawn, storage };
  }

  it("#8271: Own answer keeps both runs' words with their questions across a restart and a late answer", async () => {
    const drawn = await askAgain();
    const { chat, renderer, runtime, storage, transcript } = drawn;
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(all(renderer, "send")).toHaveLength(0);
    await act(async () => one(renderer, "composer-field").props.onChangeText("Sandwiches"));
    await press(all(renderer, "question-own")[0]!);
    expect(one(renderer, "composer-field").props.value).toBe("Follow the river");
    await act(async () => renderer.unmount());
    await runtime.drafts.saveBeforePairing();
    const drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ drafts }),
      createNodeMock,
    });
    await waitForScreen(() => all(again, "question-own").length === 2);
    expect(one(again, "composer-field").props.value).toBe("Follow the river");
    await press(one(again, "send"));
    await waitForScreen(() => drafts.questionId(draftOf(drawn)) === transcript().questions[1]!.id);
    expect(one(again, "composer-field").props.value).toBe("Sandwiches");
    await press(one(again, "send"));
    await settle(() => chat.sent("request.answer").length === 2);
    expect(chat.sent("request.answer")).toMatchObject([
      { requestId: "route", answer: { text: "Follow the river" } },
      { requestId: "meal", answer: { text: "Sandwiches" } },
    ]);
  });

  it("#8271: closing the first answer never offers its words as the waiting run's answer", async () => {
    const { renderer: first, chat, runtime } = await askAgain();
    await act(async () => first.unmount());
    const { renderer } = await drawAppearing(chat, chatScreen(chat), { runtime, createNodeMock });
    await waitForScreen(() => all(renderer, "question-own").length === 2);
    await press(all(renderer, "question-own")[0]!);
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    expect(one(renderer, "composer-field").props.value).toBe("Follow the river");
    expect(all(renderer, "send-as-answer")).toHaveLength(0);
  });

  it("#8271: closing two previews never hands the first answer to the second question", async () => {
    const { renderer, chat } = await askAgain();
    const own = (index: number) => press(all(renderer, "question-own")[index]!);
    await focusField(renderer);
    await own(0);
    await press(one(renderer, "answer-clear"));
    await own(1);
    await press(one(renderer, "answer-clear"));
    expect(one(renderer, "composer-field").props.value).toBe("Follow the river");
    await own(1);
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(all(renderer, "send")).toHaveLength(0);
    await own(0);
    await press(one(renderer, "send"));
    await settle(() => chat.sent("request.answer").length === 1);
    expect(chat.sent("request.answer")).toMatchObject([
      { requestId: "route", answer: { text: "Follow the river" } },
    ]);
  });

  it("#8271: choosing an option keeps the unused words through another question and a restart", async () => {
    const { renderer, chat, runtime, storage } = await askAgain();
    await press(all(renderer, "question-own")[0]!);
    await press(one(renderer, "question-option-A"));
    await press(one(renderer, "question-send"));
    await waitForScreen(() => all(renderer, "question-own").length === 1);
    await press(one(renderer, "question-own"));
    expect(one(renderer, "composer-field").props.value).toBe("");
    await act(async () => renderer.unmount());
    await runtime.drafts.saveBeforePairing();
    const drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ drafts }),
      createNodeMock,
    });
    await focusField(again);
    await waitForScreen(() => all(again, "answer-clear").length === 1);
    await press(one(again, "answer-clear"));
    expect(one(again, "composer-field").props.value).toBe("Follow the river");
    await press(one(again, "question-own"));
    expect(one(again, "composer-field").props.value).toBe("");
  });

  it("#8271: switching, closing and settling questions keeps each unsent answer or sends it to its own question", async () => {
    for (const end of ["option", "dismiss", "send"]) {
      const { renderer, chat } = await askAgain();
      await focusField(renderer);
      const own = (index: number) => press(all(renderer, "question-own")[index]!);
      const field = () => one(renderer, "composer-field").props;
      await act(async () => field().onChangeText("Sandwiches"));
      await own(0);
      await press(one(renderer, "answer-clear"));
      await own(1);
      expect(field().value).toBe("Sandwiches");
      await own(0);
      expect(field().value).toBe("Follow the river");
      if (end === "send") await press(one(renderer, "send"));
      else {
        await own(1);
        await press(all(renderer, end === "option" ? "question-option-A" : "question-dismiss")[0]!);
        if (end === "option") await press(one(renderer, "question-send"));
      }
      await waitForScreen(() => all(renderer, "question-own").length === 1);
      expect(field().value).toBe("Sandwiches");
      await press(one(renderer, "send"));
      await waitForScreen(() => all(renderer, "question-own").length === 0);
      expect(chat.sent("request.answer").at(-1)).toMatchObject({
        requestId: "meal",
        answer: { text: "Sandwiches" },
      });
      if (end === "send") {
        expect(chat.sent("request.answer")[0]).toMatchObject({
          requestId: "route",
          answer: { text: "Follow the river" },
        });
        expect(field().value).toBe("");
      } else expect(field().value).toBe("Follow the river");
    }
  });

  it("#8271: a late Send as the answer press cannot take another question's draft", async () => {
    const drawn = await askAgain();
    const { renderer, chat } = drawn;
    await written(drawn, EARLIER);
    const send = one(renderer, "send-as-answer").props.onPress;
    await press(all(renderer, "question-own")[0]!);
    await act(async () => one(renderer, "composer-field").props.onChangeText("Along the river"));
    await act(async () => send());
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("#8271: switching to a private question keeps the other answer out of the message and the secret out of storage", async () => {
    const drawn = await askAgain(true);
    const { renderer, runtime, storage } = drawn;
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(runtime.drafts.aside(draftOf(drawn))).toBe("");
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(all(renderer, "question-own")[0]!);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    await runtime.drafts.saveBeforePairing();
    expect(JSON.stringify([...storage.data])).not.toContain(TYPED);
    await act(async () => one(renderer, "composer-field").props.onChangeText(""));
    await press(all(renderer, "question-own")[0]!);
    expect(one(renderer, "composer-field").props.value).toBe("Follow the river");
  });

  it("#8183: a saved or held app change keeps its task while an early answer sends on its own", async () => {
    for (const via of ["load", "held", "refused"]) {
      const drawn = await asked();
      const { chat, renderer, transcript } = drawn;
      const key = draftOf(drawn);
      const id = transcript().questions[0]!.id;
      await act(async () => renderer.unmount());
      const other = await chat.session.apply({
        type: "newTask",
        botId: chat.botId,
        label: "Trail map",
      });
      const { client } = chat.me;
      Object.assign(client, { linkTasks: (keys: readonly string[]) => linkedOn(client, keys) });
      const storage = memoryStorage();
      let drafts = createDrafts(storage);
      await drafts.ready;
      drafts.set(key, EARLIER, null, [other.key], null, "trips");
      const held = via === "load" ? null : drafts.hold(key, EARLIER);
      held?.linked([other.key], EARLIER);
      await drafts.saveBeforePairing();
      if (via !== "refused") drafts = createDrafts(storage);
      drafts.set(key, "By the coast", undefined, undefined, id);
      if (via === "refused") held!.back();
      await drafts.ready;
      expect(drafts.taskKeys(key), via).toEqual([]);
      expect(drafts.app(key), via).toBeNull();
      await drafts.saveBeforePairing();
      drafts = createDrafts(storage);
      await drafts.ready;
      const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
        runtime: chat.runtime({ drafts }),
        createNodeMock,
      });
      expect(drafts.questionId(key)).toBe(id);
      expect(drafts.taskKeys(key)).toEqual([]);
      await waitForScreen(() => all(again, "question-card").length === 1);
      expect(one(again, "composer-field").props.value).toBe("By the coast");
      expect(one(again, "composer-field").props.placeholder).toBe("Your answer");
      await press(one(again, "send"));
      await settle(() => transcript().questions[0]?.status === "answered");
      expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: "By the coast" } }]);
      await waitForScreen(() => one(again, "composer-field").props.value === EARLIER);
      expect(drafts.app(key), via).toBe("trips");
      expect(drafts.taskKeys(key), via).toEqual([other.key]);
      await act(async () => again.unmount());
    }
  });

  it("#8155: closing a newer answer preview brings back the parked message and the older answer", async () => {
    const drawn = await asked();
    const { chat, renderer, transcript } = drawn;
    const key = draftOf(drawn);
    const id = transcript().questions[0]!.id;
    await act(async () => renderer.unmount());
    const storage = memoryStorage();
    const saved = createDrafts(storage);
    await saved.ready;
    saved.set(key, "Old answer", undefined, undefined, { answer: "older", aside: EARLIER });
    await saved.saveBeforePairing();
    const drafts = createDrafts(storage);
    drafts.set(key, "New answer", undefined, undefined, id);
    await drafts.ready;
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ drafts }),
      createNodeMock,
    });
    await focusField(again);
    expect(one(again, "composer-field").props.value).toBe("New answer");
    await press(one(again, "answer-clear"));
    expect(one(again, "composer-field").props.value).toBe(
      [EARLIER, "Old answer", "New answer"].join("\n"),
    );
    expect(drafts.separateFor(key)).toBe(id);
    expect(chat.sent("request.answer")).toEqual([]);
    expect(chat.sent("message.send")).toHaveLength(2);
  });

  it("#6952: Stop leaves a private question dismissible with no answer controls or way to send the words in the box", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript } = drawn;
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(one(renderer, "stop"));
    await settle(() => transcript().runs[1]?.state === "stopped");
    expect(textOf(one(renderer, "question-note"))).toBe(
      "This run ended. Otto has to ask again before you can answer.",
    );
    for (const id of ["question-item", "question-own", "answer-resume", "send-as-answer"])
      expect(all(renderer, id)).toHaveLength(0);
    expect(one(renderer, "send").props.disabled).toBe(true);
    await press(one(renderer, "secret-clear"));
    expect(one(renderer, "composer-field").props.placeholder).toBe("Ask Otto");
    await press(one(renderer, "question-dismiss"));
    await settle(() => all(renderer, "question-card").length === 0);
    expect(sentText(drawn)).not.toContain(TYPED);
  });

  it("#5923: words typed for a secret are never sent once its question closes, and Clear brings back the words from before", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, chat } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "question-own"));
    expect(one(renderer, "composer-field").props.value).toBe("");
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(one(renderer, "question-option-A"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(textOf(one(renderer, "secret-closed"))).toBe(
      "That question has closed.What you typed was only meant as its answer, so it won't be sent as a message.Clear",
    );
    expect(all(renderer, "answer-clear")).toHaveLength(0);
    expect(one(renderer, "send").props.disabled).toBeTruthy();
    await press(one(renderer, "send"));
    await chooseFiles(renderer);
    expect(drawn.pickers.asked).toEqual([]);
    await press(one(renderer, "secret-clear"));
    await settle(() => one(renderer, "composer-field").props.value === EARLIER);
    expect(all(renderer, "secret-closed")).toHaveLength(0);
    await press(one(renderer, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: EARLIER });
    expect(sentText(drawn)).not.toContain(TYPED);
  });

  it("#5923: emptying the box keeps the words from before set aside until the question is answered", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, runtime } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await act(async () => one(renderer, "composer-field").props.onChangeText(""));
    await sleep(10);
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(one(renderer, "composer-field").props.placeholder).toBe("Your answer");
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(EARLIER);
    await press(one(renderer, "question-option-B"));
    await settle(() => transcript().questions[0]?.status === "answered");
    await settle(() => one(renderer, "composer-field").props.value === EARLIER);
    expect(sentText(drawn)).not.toContain(TYPED);
  });

  it("#6526: a message taken back over an emptied answer is never its answer, and comes back in front of the words from before once the question closes", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, runtime } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await act(async () => one(renderer, "composer-field").props.onChangeText(""));
    const edit = {
      ...{ id: "e1", message: "m1", text: "Bring the map", chip: null, taskKeys: [] },
      ...{ files: [], quotes: [] },
    };
    await act(async () => {
      await runtime.drafts.keepEdit(draftOf(drawn), edit);
      runtime.drafts.editEnded("e1", true);
    });
    expect(one(renderer, "composer-field").props.value).toBe("");
    // Nothing in the box to send as the answer.
    expect(all(renderer, "send")).toHaveLength(0);
    await press(one(renderer, "question-dismiss"));
    await settle(() => transcript().questions[0]?.status !== "pending");
    await settle(() => one(renderer, "composer-field").props.value !== "");
    expect(one(renderer, "composer-field").props.value).toBe(`Bring the map\n${EARLIER}`);
    expect(runtime.drafts.questionId(draftOf(drawn))).toBeNull();
    expect(sentText(drawn)).not.toContain("Bring the map");
  });

  /** The composer's notice, its title and what is under it. */
  const noticed = (renderer: ReactTestRenderer) =>
    one(renderer, "composer-notice")
      .findAll((node) => node.type === ("Text" as never))
      .map(textOf);
  const AFTER_ANSWER = "It comes back to the box after your answer.";
  /** `EARLIER` set aside for the open question, its answer typed and emptied. */
  async function emptied(drawn: Awaited<ReturnType<typeof asked>>) {
    await written(drawn, EARLIER);
    await press(one(drawn.renderer, "question-own"));
    await act(async () => one(drawn.renderer, "composer-field").props.onChangeText(TYPED));
    await act(async () => one(drawn.renderer, "composer-field").props.onChangeText(""));
  }
  /** A message waiting behind the question, sent from another device, and its id. */
  async function waiting({ chat, transcript }: Awaited<ReturnType<typeof asked>>, more = {}) {
    const { messageId } = await chat.session.apply({
      ...{ type: "sendMessage", key: chat.key, text: "Bring the map", mode: "queue" },
      attachmentIds: [],
      ...more,
    } as const);
    await settle(() => transcript().outbox.some((each) => each.id === messageId));
    return messageId;
  }

  it("#6526: Edit over an emptied answer says the message comes back after it, to VoiceOver too", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, runtime } = drawn;
    await waiting(drawn);
    await emptied(drawn);
    native.announced = [];
    await press(one(renderer, "outgoing-takeBackMessage"));
    await settle(() => transcript().outbox.length === 0);
    await settle(() => all(renderer, "composer-notice").length === 1);
    expect(noticed(renderer)).toEqual(["Message taken back.", AFTER_ANSWER]);
    const taken = () =>
      native.announced.filter((said) => said === `Message taken back. ${AFTER_ANSWER}`).length;
    expect(taken()).toBe(1);
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(`Bring the map\n${EARLIER}`);
    // #8954: another one says the same words, so it is said again.
    await waiting(drawn);
    await press(one(renderer, "outgoing-takeBackMessage"));
    await settle(() => transcript().outbox.length === 0);
    await settle(() => taken() === 2);
  });

  it("#6526: Edit that puts the message in the box says nothing, also when the task it links turns an emptied answer to a message", async () => {
    const plain = await asked(SECRET);
    await waiting(plain);
    await press(one(plain.renderer, "outgoing-takeBackMessage"));
    await settle(() => one(plain.renderer, "composer-field").props.value === "Bring the map");
    expect(all(plain.renderer, "composer-notice")).toHaveLength(0);

    const drawn = await asked(SECRET);
    const { session, botId } = drawn.chat;
    const other = await session.apply({ type: "newTask", botId, label: "Trail map" });
    // As the app wraps the engine's client: chips' links from its own list.
    const { client } = drawn.chat.me;
    Object.assign(drawn.runtime.client, {
      linkTasks: (keys: readonly string[]) => linkedOn(client, keys),
    });
    await waiting(drawn, { linkKeys: [other.key] });
    await emptied(drawn);
    await press(one(drawn.renderer, "outgoing-takeBackMessage"));
    await settle(() => one(drawn.renderer, "composer-field").props.value !== "");
    expect(one(drawn.renderer, "composer-field").props.value).toBe(`Bring the map\n${EARLIER}`);
    expect(all(drawn.renderer, "composer-notice")).toHaveLength(0);
  });

  it("#6526: an Edit whose answer was lost says so too, once it is found taken back", async () => {
    const drawn = await asked(SECRET);
    const { renderer, runtime } = drawn;
    const message = await waiting(drawn);
    await emptied(drawn);
    const edit = {
      id: "e1",
      message,
      text: "Bring the map",
      chip: null,
      taskKeys: [],
      files: [],
      quotes: [],
    };
    await act(async () => {
      await runtime.drafts.keepEdit(draftOf(drawn), edit);
      runtime.drafts.editLost("e1");
    });
    await settle(() => all(renderer, "composer-notice").length === 1);
    expect(noticed(renderer)).toEqual(["Message taken back.", AFTER_ANSWER]);
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(`Bring the map\n${EARLIER}`);
  });

  it("#6526: and one that stays unanswered says it may have arrived as well", async () => {
    const drawn = await asked(SECRET);
    const { renderer, runtime, chat } = drawn;
    const message = await waiting(drawn);
    await emptied(drawn);
    chat.held.hold((frame) => frame.t === "result");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldClearNativeTimers: true });
    onTestFinished(() => void vi.useRealTimers());
    const edit = {
      id: "e2",
      message,
      text: "Bring the map",
      chip: null,
      taskKeys: [],
      files: [],
      quotes: [],
    };
    await act(async () => {
      await runtime.drafts.keepEdit(draftOf(drawn), edit);
      runtime.drafts.editLost("e2");
    });
    await act(async () => void vi.advanceTimersByTime(UNSURE_MS));
    expect(noticed(renderer)).toEqual([
      "Couldn't confirm this message.",
      `It may have arrived. ${AFTER_ANSWER}`,
    ]);
  });

  it("#6526: a send taken back over an emptied answer says so as over a typed one", async () => {
    // Not a private one: Stop closes those to an answer (#6952).
    const drawn = await asked();
    const { renderer, transcript, chat, runtime } = drawn;
    // Only a question its run left open, after Stop, leaves a send to wait for the connection.
    await press(one(renderer, "stop"));
    await settle(() => transcript().runs[1]?.state === "stopped");
    // The connection dies but still looks open: what the phone writes reaches nothing.
    const { socket, sent } = chat.me.sockets.at(-1)!;
    socket.send = ((data: string) => void sent.push(JSON.parse(data))) as typeof socket.send;
    chat.held.hold(() => true);
    await written(drawn, "Bring the map");
    await press(one(renderer, "send"));
    await settle(() => transcript().outbox.length === 1);
    chat.held.drop();
    socket.terminate();
    await settle(() => all(renderer, "outgoing-cancelQueued").length === 1);
    await emptied(drawn);
    await press(one(renderer, "outgoing-cancelQueued"));
    await settle(() => transcript().outbox.length === 0);
    await settle(() => all(renderer, "composer-notice").length === 1);
    expect(noticed(renderer).at(-1)).toContain(AFTER_ANSWER);
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(`Bring the map\n${EARLIER}`);
  });

  it("#5923: words typed for a secret never reach the Keychain, and a relaunch drops them while the words set aside come back", async () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const keychain = {
      ...storage,
      set: (key: string, value: string) => (writes.push(value), storage.set(key, value)),
    };
    const first = await asked(SECRET, false, false, {
      runtime: { drafts: createDrafts(keychain, undefined) },
    });
    const { chat, renderer, transcript } = first;
    await written(first, EARLIER);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await settle(() => writes.some((value) => value.includes(EARLIER)));
    await act(async () => renderer.unmount());
    const drafts = createDrafts(storage, undefined);
    await drafts.ready;
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime: chat.runtime({ drafts }),
      createNodeMock,
    });
    await settle(() => all(again, "question-card").length === 1);
    expect(one(again, "composer-field").props).toMatchObject({
      value: "",
      placeholder: "Your answer",
    });
    for (const line of ["secret-closed", "as-message", "composer-notice"])
      expect(all(again, line), line).toHaveLength(0);
    await press(one(again, "question-option-A"));
    await settle(() => transcript().questions[0]?.status === "answered");
    await settle(() => one(again, "composer-field").props.value === EARLIER);
    expect(writes.join("")).not.toContain(TYPED);
    expect(sentText(first)).not.toContain(TYPED);
  });

  it("#5923: leaving the chat and coming back keeps words typed for a secret in the box", async () => {
    const drawn = await asked(SECRET);
    const { chat, renderer, runtime, transcript } = drawn;
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await act(async () => renderer.unmount());
    const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
      runtime,
      createNodeMock,
    });
    // The chat is read again first: its question is open all along, never said to be closed.
    expect(one(again, "composer-field").props.value).toBe(TYPED);
    expect(all(again, "secret-closed")).toHaveLength(0);
    await settle(() => one(again, "composer-field").props.placeholder === "Your answer");
    expect(all(again, "secret-closed")).toHaveLength(0);
    await press(one(again, "send"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: TYPED } }]);
  });

  it("#5923: while words typed for a secret stand in the box, Edit and Add to Chat add nothing and say so", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript } = drawn;
    const refused = "Send or clear the answer in the box first.";
    await written(drawn, EARLIER);
    await press(one(renderer, "send"));
    await settle(() => transcript().outbox[0]?.status === "queued");
    await settle(() => one(renderer, "composer-field").props.placeholder === "Your answer");
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(one(renderer, "outgoing-takeBackMessage"));
    expect(all(renderer, "outgoing-note").map(textOf)).toEqual([refused]);
    expect(transcript().outbox.map((each) => [each.text, each.status])).toEqual([
      [EARLIER, "queued"],
    ]);
    await heldOn(one(renderer, "turn-bot")).choose("Select Text");
    await press(one(renderer, "add-to-chat"));
    expect(textOf(one(renderer, "add-to-chat-note"))).toBe(refused);
    expect(all(renderer, "select-text")).toHaveLength(1);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
  });

  it("#5864: a quote left unsent while words typed for a secret stand in the box waits with the words set aside, and comes back with them", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await heldOn(one(renderer, "turn-bot")).choose("Select Text");
    await act(async () =>
      one(renderer, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: 0, end: "Saturday".length } },
      }),
    );
    await press(one(renderer, "select-quote"));
    await act(async () => one(renderer, "quote-comment").props.onChangeText("Is this right?"));
    await press(one(renderer, "quote-close"));
    expect(all(renderer, "quote-sheet")).toHaveLength(0);
    expect(all(renderer, "composer-quote")).toHaveLength(0);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    await press(one(renderer, "question-option-A"));
    await settle(() => transcript().questions[0]?.status === "answered");
    await press(one(renderer, "secret-clear"));
    await settle(
      () =>
        one(renderer, "composer-field").props.value ===
        `${EARLIER}\n\n> Saturday\n\nIs this right?`,
    );
    expect(all(renderer, "composer-quote")).toHaveLength(0);
  });

  it("#5923: a task's row says Unsent answer for words typed for a secret, which the box still shows", async () => {
    const drawn = await asked(SECRET);
    const { renderer, runtime, chat } = drawn;
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    const { state } = chat.me.client;
    const rows = runtime.drafts.list(state.connection.gatewayId);
    expect(rows.get(chat.key)?.text).toBe("Unsent answer");
    const row = homeWork(state, {}, rows).all.find((each) => each.key === chat.key);
    expect(row?.preview).toBe("Unsent answer");
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
  });

  it("#5923: while words typed for a secret stand in the box, Add to draft adds no quote and says so", async () => {
    const drawn = await asked(SECRET);
    const { renderer } = drawn;
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await heldOn(one(renderer, "turn-bot")).choose("Select Text");
    await act(async () =>
      one(renderer, "select-text-field").props.onSelectionChange({
        nativeEvent: { selection: { start: 0, end: 5 } },
      }),
    );
    await press(one(renderer, "select-quote"));
    await press(one(renderer, "quote-add"));
    expect(textOf(one(renderer, "quote-note"))).toBe("Send or clear the answer in the box first.");
    expect(all(renderer, "quote-sheet")).toHaveLength(1);
    expect(all(renderer, "composer-quote")).toHaveLength(0);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
  });

  it("#6952: a sent secret stays out of the saved draft, preview, chat and VoiceOver, and the earlier message comes back", async () => {
    const storage = memoryStorage();
    const drawn = await asked(SECRET, false, false, {
      runtime: { drafts: createDrafts(storage, undefined) },
    });
    const { renderer, transcript, chat, runtime } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(EARLIER);
    await press(one(renderer, "send"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: TYPED } }]);
    await settle(() => one(renderer, "composer-field").props.value === EARLIER);
    expect(chat.sent("message.send")).toHaveLength(2);
    await settle(() => transcript().questions[0]?.delivery === "given");
    expect(textOf(one(renderer, "question-note"))).toMatch(/^You answered /);
    const { state } = chat.me.client;
    const previews = runtime.drafts.list(state.connection.gatewayId);
    expect(
      JSON.stringify([[...storage.data], homeWork(state, {}, previews), state, renderer.toJSON()]),
    ).not.toContain(TYPED);
  });

  it("#6952: after Stop, Take back over words typed for a secret sets the message aside, the secret goes nowhere, and Clear brings the message back", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, chat, runtime } = drawn;
    // Only a question its run left open, after Stop, leaves a send to wait for the connection.
    await press(one(renderer, "stop"));
    await settle(() => transcript().runs[1]?.state === "stopped");
    // The connection dies but still looks open: what the phone writes reaches nothing.
    const { socket, sent } = chat.me.sockets.at(-1)!;
    socket.send = ((data: string) => void sent.push(JSON.parse(data))) as typeof socket.send;
    chat.held.hold(() => true);
    await written(drawn, EARLIER);
    await press(one(renderer, "send"));
    await settle(() => transcript().outbox.length === 1);
    chat.held.drop();
    socket.terminate();
    await settle(() => all(renderer, "outgoing-cancelQueued").length === 1);
    await act(async () =>
      runtime.drafts.set(draftOf(drawn), TYPED, undefined, undefined, {
        answer: transcript().questions[0]!.id,
        secret: true,
      }),
    );
    await press(one(renderer, "outgoing-cancelQueued"));
    await settle(() => transcript().outbox.length === 0);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    expect(
      one(renderer, "composer-notice")
        .findAll((node) => node.type === ("Text" as never))
        .map(textOf),
    ).toEqual([
      "Couldn't confirm this message.",
      "It may have arrived. It comes back to the box after your answer.",
    ]);
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(EARLIER);
    await act(() => chat.held.release());
    await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
    await settle(() => chat.me.client.state.connection.status === "connected");
    await press(one(renderer, "question-dismiss"));
    await settle(() => all(renderer, "question-card").length === 0);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    await press(one(renderer, "secret-clear"));
    await settle(() => one(renderer, "composer-field").props.value === EARLIER);
    expect(JSON.stringify(transcript().items)).not.toContain(EARLIER);
    await press(one(renderer, "send"));
    await settle(() => transcript().runs[2]?.state === "completed");
    expect(chat.sent("message.send")[2]).toMatchObject({ text: EARLIER });
    expect(JSON.stringify(chat.me.sockets.map((each) => each.sent))).not.toContain(TYPED);
    expect(JSON.stringify(transcript())).not.toContain(TYPED);
  });

  it("#6952: a message the connection gives up on over words typed for a secret is set aside, and its notice says it may have arrived", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, chat, runtime } = drawn;
    await press(one(renderer, "stop"));
    await settle(() => transcript().runs[1]?.state === "stopped");
    // The connection dies but still looks open: what the phone writes reaches nothing.
    const { socket, sent } = chat.me.sockets.at(-1)!;
    socket.send = ((data: string) => void sent.push(JSON.parse(data))) as typeof socket.send;
    chat.held.hold(() => true);
    await written(drawn, EARLIER);
    await press(one(renderer, "send"));
    await settle(() => transcript().outbox.length === 1);
    chat.held.drop();
    socket.terminate();
    await settle(() => all(renderer, "outgoing-cancelQueued").length === 1);
    await act(async () =>
      runtime.drafts.set(draftOf(drawn), TYPED, undefined, undefined, {
        answer: transcript().questions[0]!.id,
        secret: true,
      }),
    );
    vi.mocked(notificationAsync).mockClear();
    await act(async () => chat.me.clock.advance(SENDS_ITSELF_MS));
    await settle(() => transcript().outbox.length === 0);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    expect(
      one(renderer, "composer-notice")
        .findAll((node) => node.type === ("Text" as never))
        .map(textOf),
    ).toEqual([
      "Couldn't confirm this message.",
      "It may have arrived. It comes back to the box after your answer.",
    ]);
    expect(notificationAsync).toHaveBeenCalledWith("error");
    expect(runtime.drafts.aside(draftOf(drawn))).toBe(EARLIER);
  });

  it("#5923: an image pasted beside words typed for a secret adds nothing and says so, before and after its question closes", async () => {
    const drawn = await asked(SECRET);
    const { renderer, transcript, pickers } = drawn;
    const image = {
      uri: "file:///cache/Pasted/shot.png",
      name: "shot.png",
      mimeType: "image/png",
      bytes: 2048,
    };
    const paste = () =>
      act(async () =>
        pickers.pasting.forEach((listener) => listener({ files: [image], unread: 0 })),
      );
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await act(async () => one(renderer, "composer-field").props.onFocus({}));
    await paste();
    expect(textOf(one(renderer, "attach-line"))).toBe("Send or clear the answer in the box first.");
    expect(all(renderer, "attached-remove")).toHaveLength(0);
    await press(one(renderer, "question-option-A"));
    await settle(() => all(renderer, "secret-closed").length === 1);
    await paste();
    expect(textOf(one(renderer, "attach-line"))).toBe("Send or clear the answer in the box first.");
    expect(all(renderer, "attached-remove")).toHaveLength(0);
    expect(pickers.removed).toEqual([image.uri, image.uri]);
    expect(one(renderer, "composer-field").props.value).toBe(TYPED);
    expect(transcript().questions[0]?.status).toBe("answered");
  });

  it("#6952: a message already in the box cannot be sent as a secret answer", async () => {
    const drawn = await asked(SECRET);
    const { renderer, chat } = drawn;
    await written(drawn, EARLIER);
    for (const id of ["send-as-answer", "as-message", "answer-resume"])
      expect(all(renderer, id)).toHaveLength(0);
    await press(one(renderer, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: EARLIER });
    expect(chat.sent("request.answer")).toEqual([]);
  });

  const refuseAnswer = (frame: Record<string, unknown>) => {
    if (frame.kind === "request.answer")
      (frame.payload as { requestId: string }).requestId = "gone";
  };

  it("#6952: Own answer sets a separate message aside and a failed secret answer stays out of storage and previews", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    const drawn = await asked(SECRET, false, false, { runtime: { drafts } });
    drawn.chat.held.rewrite = refuseAnswer;
    const { renderer, chat } = drawn;
    await focusField(renderer);
    await press(one(renderer, "answer-clear"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(EARLIER));
    await press(one(renderer, "question-own"));
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(drafts.aside(draftOf(drawn))).toBe(EARLIER);
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(one(renderer, "send"));
    await settle(() => all(renderer, "answer-try-again").length === 1);
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: TYPED } }]);
    expect(drafts.list(chat.me.client.state.connection.gatewayId).get(chat.key)?.text).toBe(
      "Unsent answer",
    );
    expect(storage.data.get(DRAFTS_KEY)).toContain(EARLIER);
    expect(storage.data.get(DRAFTS_KEY)).not.toContain(TYPED);
  });

  it.each(["before", "after"])(
    "#6952: an older answer loaded %s its secret question stays private even if sending fails",
    async (when) => {
      const drawn = await asked(SECRET);
      const { chat, renderer, transcript } = drawn;
      const key = draftOf(drawn);
      const id = transcript().questions[0]!.id;
      if (when === "before") await act(async () => renderer.unmount());
      const storage = memoryStorage({
        [DRAFTS_KEY]: JSON.stringify({ drafts: { [key]: TYPED }, answers: { [key]: id } }),
      });
      const drafts = createDrafts(storage, chat.me.client.store);
      await drafts.ready;
      const preview = () =>
        drafts.list(chat.me.client.state.connection.gatewayId).get(chat.key)?.text;
      expect(preview()).toBe("Unsent answer");
      expect(drafts.secret(key)).toBe(when === "after");
      if (when === "after") await act(async () => renderer.unmount());
      const runtime = chat.runtime({ drafts });
      const { renderer: again } = await drawAppearing(chat, chatScreen(chat), {
        runtime,
        createNodeMock,
      });
      chat.held.rewrite = refuseAnswer;
      await settle(() => one(again, "composer-field").props.placeholder === "Your answer");
      await press(one(again, "send"));
      await settle(() => all(again, "answer-try-again").length === 1);
      expect(drafts.secret(key)).toBe(true);
      expect(preview()).toBe("Unsent answer");
      expect(JSON.stringify([...storage.data])).not.toContain(TYPED);
    },
  );

  it("#5923: words written before a question arrives go as a message, not as its answer", async () => {
    const drawn = await asked();
    const { renderer, chat } = drawn;
    await written(drawn, EARLIER);
    expect(textOf(one(renderer, "as-message"))).toBe("This goes as a message, not as the answer.");
    expect(all(renderer, "answer-resume")).toHaveLength(0);
    await press(one(renderer, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: EARLIER });
    expect(chat.sent("request.answer")).toEqual([]);
    // Empty once, the box answers the question again.
    await settle(() => all(renderer, "as-message").length === 0);
    expect(one(renderer, "composer-field").props.placeholder).toBe("Your answer");
  });

  it("#8743: at the largest text sizes the buttons beside the lines over the message box stand under them", async () => {
    native.fontScale = 3.1;
    const direction = (node: ReactTestInstance) =>
      Object.assign({}, ...[node.props.style].flat(4)).flexDirection;
    const plain = await asked();
    await written(plain, EARLIER);
    let row = one(plain.renderer, "as-message").parent!;
    while ((row.type as unknown) !== "View") row = row.parent!;
    expect(direction(row)).toBe("column");

    const { renderer } = await asked(SECRET);
    await press(one(renderer, "question-own"));
    await act(async () => one(renderer, "composer-field").props.onChangeText(TYPED));
    await press(one(renderer, "question-option-A"));
    await settle(() => all(renderer, "secret-closed").length === 1);
    expect(direction(one(renderer, "secret-closed"))).toBe("column");
  });

  it("#5923: Send as the answer sends the words written before the question as its answer", async () => {
    const drawn = await asked();
    const { renderer, chat, transcript } = drawn;
    await written(drawn, EARLIER);
    await press(one(renderer, "send-as-answer"));
    await settle(() => transcript().questions[0]?.status === "answered");
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: EARLIER } }]);
    expect(chat.sent("message.send")).toHaveLength(2);
    expect(one(renderer, "composer-field").props.value).toBe("");
  });
});

describe("a reply in a thread while a question is open, on the engine", () => {
  /** The bot's answer, which your second message replies to, as the engine keeps it. */
  const parentOf = (transcript: () => { items: { role: string; messageId?: string }[] }) =>
    transcript().items.find((item) => item.role === "assistant")!.messageId!;
  /** Your typed words, then the answer's thread opened from the quote on your reply. */
  async function threadWithDraft(renderer: ReactTestRenderer, words: string) {
    await act(async () => one(renderer, "composer-field").props.onChangeText(words));
    await press(one(renderer, "reply-quote"));
    await settle(() => all(renderer, "reply-thread").length === 1);
  }

  it("F-067 F-704: after Stop leaves the question open, the thread and a hold offer no Reply, and the words go as a message with no reply", async () => {
    const { chat, renderer, transcript } = await asked(ASKING, true);
    const runId = transcript().questions[0]!.runId!;
    await act(async () => {
      await chat.session.apply({ type: "stopRun", key: chat.key, runId });
      await until(() => transcript().runs.find((run) => run.id === runId)?.state === "stopped");
    });
    await settle(() => all(renderer, "answer-resume").length === 1);
    await threadWithDraft(renderer, "Do this instead");
    expect(all(renderer, "thread-write")).toHaveLength(0);
    await press(one(renderer, "thread-close"));
    expect(heldOn(one(renderer, "turn-bot")).titles).not.toContain("Reply");
    expect(all(renderer, "reply-bar-text")).toHaveLength(0);
    expect(one(renderer, "composer-field").props.value).toBe("Do this instead");
    await press(one(renderer, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({ text: "Do this instead" });
    expect(chat.sent("message.send")[2]).not.toHaveProperty("replyTo");
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("F-067 F-704: while the question waits, the thread offers no Reply, and the words stay the answer they show as", async () => {
    const { chat, renderer } = await asked(ASKING, true);
    await focusField(renderer);
    await threadWithDraft(renderer, "By the coast");
    expect(all(renderer, "thread-write")).toHaveLength(0);
    await press(one(renderer, "thread-close"));
    expect(one(renderer, "answer-bar").props.accessibilityLabel).toBe(
      `Answering ${chat.bot().name}`,
    );
    expect(one(renderer, "composer-field").props.value).toBe("By the coast");
    await press(one(renderer, "send"));
    await settle(() => chat.sent("request.answer").length === 1);
    expect(chat.sent("request.answer")).toMatchObject([{ answer: { text: "By the coast" } }]);
    expect(chat.sent("message.send")).toHaveLength(2);
  });

  it("F-067 F-704: a reply sent while the question waits offers nothing until the engine has it, then Cancel and no Edit, with its reply", async () => {
    const { chat, renderer, transcript } = await asked();
    const parent = parentOf(transcript);
    // The engine's answer held: the reply stays on its way, held behind the question, under an
    // id the engine has never seen, so Edit and Cancel could only fail.
    chat.held.hold();
    const going = chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "And the coast?",
      mode: "auto",
      attachmentIds: [],
      replyToId: parent,
    });
    await settle(() => all(renderer, "outgoing-waiting").length === 1);
    expect(transcript().outbox).toMatchObject([
      { text: "And the coast?", status: "held", replyToId: parent, onItsWay: true },
    ]);
    expect(all(renderer, "outgoing-takeBackMessage")).toHaveLength(0);
    expect(all(renderer, "outgoing-cancelQueued")).toHaveLength(0);
    await act(() => chat.held.release());
    await act(async () => {
      await going;
    });
    expect(chat.sent("message.send").at(-1)).toMatchObject({ replyTo: parent });
    // The engine's own row: a reply's words can't come back without the message it answers.
    await settle(() => transcript().outbox[0]?.status === "queued");
    expect(transcript().outbox).toMatchObject([{ replyToId: parent }]);
    expect(all(renderer, "outgoing-takeBackMessage")).toHaveLength(0);
    expect(all(renderer, "outgoing-cancelQueued")).toHaveLength(1);
  });

  /** The VoiceOver actions on each part of the bot's answer, by name. */
  const spoken = (renderer: ReactTestRenderer) =>
    one(renderer, "turn-bot")
      .findAll(
        (node) => typeof node.type === "string" && Array.isArray(node.props.accessibilityActions),
      )
      .map((node) => node.props as { accessibilityActions: { name: string }[] } & Handlers);
  type Handlers = { onAccessibilityAction: (event: object) => void };
  const offersReply = (renderer: ReactTestRenderer) =>
    spoken(renderer).map((part) => part.accessibilityActions.some((each) => each.name === "reply"));
  /** The context menu a hold on the bot's answer opens, left open. */
  const hold = async (renderer: ReactTestRenderer) => heldOn(one(renderer, "turn-bot"));
  async function attachNotes(renderer: ReactTestRenderer, pickers: ReturnType<typeof fakePickers>) {
    pickers.next = { status: "picked", files: [NOTES_FILE] };
    await chooseFiles(renderer);
    await settle(() => all(renderer, "answer-bar").length === 0);
  }

  it("F-067 F-704: a file added while the question waits takes Answer away and brings Reply back to a hold and to VoiceOver", async () => {
    const { renderer, pickers } = await asked();
    expect((await hold(renderer)).titles).not.toContain("Reply");
    expect(offersReply(renderer)).not.toContain(true);
    await attachNotes(renderer, pickers);
    expect((await hold(renderer)).titles).toContain("Reply");
    expect(offersReply(renderer)).not.toContain(false);
    expect(offersReply(renderer).length).toBeGreaterThan(0);
  });

  it("F-067 F-704: a chat opened with a file, the file removed, brings Answer back and takes Reply from a hold and VoiceOver, and a Reply pressed from before chooses no parent and sends nothing", async () => {
    const { chat, renderer } = await asked(ASKING, false, true);
    await focusField(renderer);
    expect(all(renderer, "answer-bar")).toHaveLength(0);
    const sheet = await hold(renderer);
    expect(sheet.titles).toContain("Reply");
    const [part] = spoken(renderer);
    expect(offersReply(renderer)).not.toContain(false);
    await press(one(renderer, "attached-remove"));
    await settle(() => all(renderer, "answer-bar").length === 1);
    expect((await hold(renderer)).titles).not.toContain("Reply");
    expect(offersReply(renderer)).not.toContain(true);
    // The sheet and the VoiceOver action drawn while the file was there, pressed now.
    await sheet.choose("Reply");
    await act(async () => part!.onAccessibilityAction({ nativeEvent: { actionName: "reply" } }));
    await act(() => sleep(20));
    expect(all(renderer, "reply-bar")).toHaveLength(0);
    expect(all(renderer, "answer-bar")).toHaveLength(1);
    expect(chat.sent("message.send")).toHaveLength(2);
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("F-067: once the question is answered, the thread's Reply shows its parent above the field and the reply names it", async () => {
    const { chat, renderer, transcript } = await asked(ASKING, true);
    await press(one(renderer, "question-option-A"));
    await settle(() => transcript().questions[0]?.status === "answered");
    await threadWithDraft(renderer, "And the ridge?");
    await press(one(renderer, "thread-write"));
    await settle(() => all(renderer, "reply-thread").length === 0);
    expect(textOf(one(renderer, "reply-bar-text"))).toBe(BOT_TEXT);
    expect(one(renderer, "composer-field").props.value).toBe("And the ridge?");
    await press(one(renderer, "send"));
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send")[2]).toMatchObject({
      text: "And the ridge?",
      replyTo: parentOf(transcript),
    });
  });
});

describe("#3617: whose chat it is, on the engine", () => {
  /** The chat as an engine several people share lists it to this app, with `task` and `connection`. */
  const listed = (
    chat: Awaited<ReturnType<typeof asked>>["chat"],
    task: Partial<Task>,
    connection: Partial<ConnectionState> = {},
  ) =>
    act(async () =>
      chat.me.client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, ...connection },
        tasksByBot: {
          ...state.tasksByBot,
          [chat.botId]: state.tasksByBot[chat.botId]!.map((each) =>
            each.key === chat.key ? { ...each, ...task } : each,
          ),
        },
      })),
    );

  it("#8155: a refused Stop in someone else's team chat names the team and the reason", async () => {
    const { chat, renderer } = await asked(ASKING);
    await listed(chat, {
      cantWrite: true,
      whose: { name: "Sam" },
      teamChat: { teamId: "studio", route: "open", botIds: [chat.botId], atWork: true },
    });
    await settle(() => all(renderer, "others-chat").length === 1);
    const refused = vi
      .spyOn(chat.session, "apply")
      .mockRejectedValueOnce(new Error("The machine is offline."));
    try {
      await press(one(renderer, "stop"));
      expect(refused).toHaveBeenCalledWith({ type: "stopBotTeam", key: chat.key });
      expect(native.alert).toHaveBeenCalledWith(
        "Couldn't stop everyone in Disk space.",
        "The machine is offline.",
      );
    } finally {
      refused.mockRestore();
    }
  });

  it("#3617: someone else's chat says whose it is with New chat and Stop where the message box was, offers no Cancel, and its question is only read", async () => {
    const onNewChat = vi.fn();
    const { chat, renderer, transcript } = await asked(ASKING, false, false, {
      props: { onNewChat, onOwnMark: () => {} },
    });
    // A message that waits behind the question, Cancel offered while the chat is this person's.
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "Then the coast",
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => all(renderer, "outgoing-cancelQueued").length === 1);
    await listed(chat, { cantWrite: true, whose: { name: "Sam" } });
    await settle(() => all(renderer, "others-chat").length === 1);
    expect(textOf(one(renderer, "others-chat-words"))).toBe(
      "This is Sam's chat. Only Sam can write here.",
    );
    for (const gone of ["composer-field", "read-only", "others-chat-mark", "outgoing-cancelQueued"])
      expect(all(renderer, gone), gone).toHaveLength(0);
    // At large text only the words scroll, as the message box's do: New chat stays in view.
    const scrolls = (node: ReactTestInstance) => {
      for (let at = node.parent; at && at.props.testID !== "others-chat"; at = at.parent)
        if ((at.type as unknown) === "ScrollView") return true;
      return false;
    };
    expect(scrolls(one(renderer, "others-chat-words"))).toBe(true);
    expect(scrolls(one(renderer, "others-chat-new"))).toBe(false);
    expect(all(renderer, "read-only-scroll")).toHaveLength(0);
    await press(one(renderer, "others-chat-new"));
    expect(onNewChat).toHaveBeenCalledOnce();
    // Reactions and Copy stay.
    expect(heldOn(one(renderer, "turn-bot")).titles).toEqual(["React", "Copy", "Select Text"]);
    // The card can be read, with nothing to press and no field; the line below says why.
    for (const gone of [
      "question-dismiss",
      "question-own",
      "question-read-only",
      "question-access",
    ])
      expect(all(renderer, gone), gone).toHaveLength(0);
    expect(one(renderer, "question-option-A").props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press(one(renderer, "stop"));
    await settle(() => transcript().runs[1]?.state === "stopped");
    expect(chat.sent("request.answer")).toEqual([]);
  });

  it("#3617: in someone else's chat Select Text keeps Copy and offers no Quote or Add to Chat", async () => {
    const { chat, renderer } = await asked(ASKING, false, false, {
      props: { onNewChat: () => {}, onOwnMark: () => {} },
    });
    const selected = async () => {
      await heldOn(one(renderer, "turn-bot")).choose("Select Text");
      await act(async () =>
        one(renderer, "select-text-field").props.onSelectionChange({
          nativeEvent: { selection: { start: 0, end: 5 } },
        }),
      );
      return ["select-quote", "add-to-chat", "select-copy"].map((id) => all(renderer, id).length);
    };
    expect(await selected()).toEqual([1, 1, 1]);
    await press(one(renderer, "select-text-done"));
    await listed(chat, { cantWrite: true, whose: { name: "Sam" } });
    await settle(() => all(renderer, "others-chat").length === 1);
    expect(await selected()).toEqual([0, 0, 1]);
  });

  it("#3617: on an iPhone nobody marked the chat says so with Mark as yours, which opens its row, and offers no New chat or reactions", async () => {
    const onOwnMark = vi.fn();
    const { chat, renderer } = await asked(ASKING, false, false, {
      props: { onNewChat: () => {}, onOwnMark },
      // This device's row in Settings can show the code it is marked with.
      runtime: {
        ownMark: { call: async () => ({ mine: false, terminal: "no", app: true }) } as never,
      },
    });
    await listed(chat, { cantWrite: true }, { onlyReads: true });
    await settle(() => all(renderer, "others-chat-mark").length === 1);
    expect(textOf(one(renderer, "others-chat-words"))).toBe(
      "This device isn't marked as yours, so it can't write here.",
    );
    expect(all(renderer, "others-chat-new")).toHaveLength(0);
    expect(all(renderer, "composer-field")).toHaveLength(0);
    expect(heldOn(one(renderer, "turn-bot")).titles).toEqual(["Copy", "Select Text"]);
    await press(one(renderer, "others-chat-mark"));
    expect(onOwnMark).toHaveBeenCalledOnce();
  });

  it("#3617: with one person on the engine the chat keeps its message box and its question's choices", async () => {
    const { renderer } = await asked(ASKING, false, false, {
      props: { onNewChat: () => {}, onOwnMark: () => {} },
    });
    expect(all(renderer, "others-chat")).toHaveLength(0);
    expect(all(renderer, "composer-field")).toHaveLength(1);
    expect(all(renderer, "question-dismiss")).toHaveLength(1);
    expect(one(renderer, "question-option-A").props.accessibilityState).toMatchObject({
      disabled: false,
    });
  });
});

describe("Slack and Discord in the open chat", () => {
  const reply = {
    digest: "shown",
    text: "The rota is ready.",
    files: [
      { id: "1", name: "rota.txt", stays: false },
      { id: "2", name: "schedule.zip", stays: true },
    ],
    part: false,
    why: null,
    again: false,
  };
  const card: core.ServiceWaitCard = {
    seq: 2,
    service: "slack",
    stands: "post",
    place: "#rota",
    workspace: "Harbour",
    at: 10,
    sentAt: 5,
    turnId: "turn",
    messageId: "message",
    reply,
  };
  const late: core.ServiceWaitCard = {
    seq: 1,
    service: "discord",
    stands: "start",
    place: null,
    direct: true,
    at: 4,
    sentAt: 1,
    turnId: null,
    messageId: "late",
  };

  async function serviceChat(cards = [card], read?: () => Promise<core.ServiceWaitCard[]>) {
    const chat = await engineChat([]);
    const { store } = chat.me.client;
    const sent: core.BridgeCommand[] = [];
    const engine = {
      cards,
      decide: async () => {},
      read: read ?? (async (): Promise<core.ServiceWaitCard[]> => engine.cards),
    };
    const runtime = chat.runtime({
      redact: (words) => words.replaceAll("phone-key", "[hidden]"),
      send: (async (command: core.BridgeCommand) => {
        if (command.type !== "readServiceWaits" && command.type !== "decideServiceWait")
          return chat.session.apply(command);
        sent.push(command);
        return command.type === "readServiceWaits" ? engine.read() : engine.decide();
      }) as Runtime["send"],
    });
    const update = (connection: Partial<ConnectionState> = {}) =>
      store.update((state) => ({
        ...state,
        connection: { ...state.connection, ...connection },
        serviceLinks: { links: [{ botId: chat.botId, by: null }] } as core.ServiceLinksState,
        tasksByBot: {
          [chat.botId]: [
            {
              ...chat.task(),
              serviceWaits: engine.cards.flatMap(({ stands, seq, place, service, at }) =>
                stands === "post" || stands === "posting" || stands === "start"
                  ? [{ stands, seq, place, service, at }]
                  : [],
              ),
            },
          ],
        },
      }));
    update();
    const screen = chatScreen(chat);
    const { renderer } = await drawAppearing(
      chat,
      (state) => cloneElement(screen(state), { service: "service-2", duo: true }),
      { runtime, dark: true, createNodeMock },
    );
    return {
      renderer,
      engine,
      sent,
      change: (cards: core.ServiceWaitCard[], connection?: Partial<ConnectionState>) =>
        act(async () => {
          engine.cards = cards;
          update(connection);
        }),
      decisions: () => sent.filter(({ type }) => type === "decideServiceWait"),
      words: () => all(renderer, "service-card").map(textOf).join(" "),
    };
  }

  it("#8259: the selected card among several opens at its full reply and files, and two taps post that digest once", async () => {
    const { renderer, engine, decisions, words } = await serviceChat([late, card]);
    expect(all(renderer, "service-card")).toHaveLength(2);
    expect(words()).toContain("Asked in your direct messages on Discord");
    expect(words()).toContain(
      "Post this in #rota in Harbour on Slack?Everyone in #rota sees it.The rota is ready.Files that go with itrota.txtschedule.zip can't be sent there. It stays here.Post",
    );
    const list = one(renderer, "transcript");
    let row = all(renderer, "service-card")[1]!.parent!;
    while (!row.props.onLayout) row = row.parent!;
    scrollTo.mockClear();
    await act(async () => {
      list.props.onLayout({ nativeEvent: { layout: { width: 720, height: 700 } } });
      list.props.onContentSizeChange(720, 1800);
      row.props.onLayout({ nativeEvent: { layout: { x: 0, y: 900, width: 640, height: 450 } } });
    });
    await settle(() => scrollTo.mock.calls.some(([to]) => to.y > 600));
    const out = deferred<void>();
    engine.decide = () => out.promise;
    const post = one(renderer, "service-post").props.onPress;
    await act(async () => {
      post({ nativeEvent: {} });
      post({ nativeEvent: {} });
    });
    expect(decisions()).toMatchObject([{ decision: "post", seq: 2, digest: "shown" }]);
    expect(words()).not.toContain("Posted in");
    engine.cards = [late, { ...card, stands: "posted" }];
    await act(async () => out.resolve());
    expect(words()).toContain("Posted in #rota.");
    engine.cards = [];
    engine.decide = async () => {};
    await press(one(renderer, "service-answer"));
    expect(decisions()[1]).toMatchObject({ decision: "answer", seq: 1, digest: null });
    expect(all(renderer, "service-answer")).toHaveLength(0);
  });

  it("#8259: a held Post cannot approve replacement words, a renamed place or a retry on release", async () => {
    const { renderer, change, decisions } = await serviceChat();
    const revised = { ...card, reply: { ...reply, text: "New rota.", digest: "revised" } };
    const moved = { ...revised, place: "#next" };
    // Pressability uses the mounted button's latest handler on release.
    const held = one(renderer, "service-post");
    const release = held.props.onPress;
    await change([revised, late]);
    const updated = one(renderer, "service-post");
    expect(updated === held).toBe(false);
    await act(async () => release({ nativeEvent: {} }));
    await change([moved, late]);
    const renamed = one(renderer, "service-post");
    expect(renamed === updated).toBe(false);
    await change([{ ...moved, stands: "failed", reply: { ...moved.reply, again: true } }]);
    expect(one(renderer, "service-again") === renamed).toBe(false);
    expect(decisions()).toEqual([]);
  });

  it("#8259: a changed reply folds anew and an old press cannot approve the new words, files or place", async () => {
    const { renderer, engine, decisions, words } = await serviceChat();
    const out = deferred<void>();
    engine.decide = () => out.promise;
    const post = one(renderer, "service-post").props.onPress;
    await act(async () => post({ nativeEvent: {} }));
    const text = "Next week. ".repeat(150);
    engine.cards = [
      { ...card, place: "#other", reply: { ...reply, text, files: [], digest: "new" } },
    ];
    await act(async () => out.reject(new Error("refused")));
    expect(words()).toContain("The answer has changed.");
    expect(words()).toContain("#other");
    expect(words()).not.toContain("rota.txt");
    expect(all(renderer, "service-post")).toHaveLength(0);
    expect(one(renderer, "service-reply").props.accessibilityLabel).toBe(text);
    await press(one(renderer, "service-all"));
    expect(textOf(one(renderer, "service-reply"))).toBe(text);
    await act(async () => post({ nativeEvent: {} }));
    expect(decisions()).toHaveLength(1);
    engine.decide = async () => {};
    await press(one(renderer, "service-post"));
    expect(decisions()[1]).toMatchObject({ digest: "new" });
  });

  it("#8259: hidden and phone-redacted words and file names can only be dismissed", async () => {
    const { renderer, engine, decisions, words } = await serviceChat([
      { ...card, reply: { ...reply, hidden: true } },
      {
        ...card,
        seq: 3,
        readFirst: { accounts: ["desk@example.com"], canAllow: true },
        reply: { ...reply, text: "My phone-key" },
      },
      {
        ...card,
        seq: 4,
        reply: { ...reply, files: [{ id: "3", name: "phone-key", stays: false }] },
      },
    ]);
    expect(words()).not.toContain("phone-key");
    expect(words()).toContain("You asked to read answers with desk@example.com first");
    expect(all(renderer, "service-post")).toHaveLength(0);
    expect(all(renderer, "service-dismiss")).toHaveLength(3);
    engine.cards = [];
    await press(all(renderer, "service-dismiss")[0]!);
    expect(decisions()).toMatchObject([{ seq: 2, decision: "dismiss", digest: null }]);
    expect(words()).toContain("Not posted.");
  });

  it("#8259: a reconnect holds Post until the new place and files arrive and invalidates the previous button", async () => {
    const { renderer, engine, change, decisions, words } = await serviceChat();
    const post = one(renderer, "service-post").props.onPress;
    await change([card], { status: "reconnecting" });
    const held = deferred<core.ServiceWaitCard[]>();
    engine.read = () => held.promise;
    await change([card], { status: "connected", hello: 2 });
    expect(one(renderer, "service-post").props.disabled).toBe(true);
    await act(async () => post({ nativeEvent: {} }));
    const revised = { ...card, place: "#next", reply: { ...reply, digest: "next", files: [] } };
    await act(async () => held.resolve([revised]));
    expect(words()).toContain("#next");
    expect(words()).not.toContain("rota.txt");
    await act(async () => post({ nativeEvent: {} }));
    expect(decisions()).toHaveLength(0);
    await press(one(renderer, "service-post"));
    expect(decisions()).toMatchObject([{ digest: "next", stamp: { hello: 2 } }]);
  });

  it("#8259: a lost Post has no second press, and a reconnect reads how it ended", async () => {
    const { renderer, engine, change, words } = await serviceChat();
    engine.decide = () => Promise.reject(new Error("The engine didn't confirm it."));
    await press(one(renderer, "service-post"));
    expect(words()).toContain("This may not have gone through.");
    expect(all(renderer, "service-post")).toHaveLength(0);
    await change([card], { status: "reconnecting" });
    await change([{ ...card, stands: "uncertain" }], { status: "connected", hello: 3 });
    expect(words()).toContain("Slack didn't confirm it");
    expect(all(renderer, "service-again")).toHaveLength(0);
  });

  it("#8259: a lost Post stays locked until a read after reconnect confirms the same reply still waits", async () => {
    const { renderer, engine, change, words } = await serviceChat();
    engine.decide = () => Promise.reject(new Error("The engine didn't confirm it."));
    await press(one(renderer, "service-post"));
    const held = deferred<core.ServiceWaitCard[]>();
    engine.read = () => held.promise;
    await change([card], { status: "reconnecting" });
    await change([card], { status: "connected", hello: 3 });
    expect(all(renderer, "service-post")).toHaveLength(0);
    expect(all(renderer, "service-dismiss")).toHaveLength(0);
    await act(async () => held.resolve([card]));
    expect(words()).not.toContain("This may not have gone through.");
    expect(one(renderer, "service-post").props.disabled).toBe(false);
    expect(one(renderer, "service-dismiss").props.disabled).toBe(false);
  });

  it("#8259: a failed read after the last wait leaves the list retries to show the final result", async () => {
    const { engine, change, words } = await serviceChat();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    onTestFinished(() => void vi.useRealTimers());
    engine.read = async () => {
      throw new Error("away");
    };
    await change([{ ...card, stands: "posted" }]);
    expect(words()).not.toContain("Posted in #rota.");
    engine.read = async () => engine.cards;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(words()).toContain("Posted in #rota.");
  });

  it("#8259: a decision on another device replaces Post and only a confirmed failure offers Try again", async () => {
    const { renderer, engine, change, decisions, words } = await serviceChat();
    const post = one(renderer, "service-post").props.onPress;
    await change([{ ...card, stands: "posting" }]);
    expect(words()).toContain("Waiting for Slack to confirm it.");
    await act(async () => post({ nativeEvent: {} }));
    expect(decisions()).toHaveLength(0);
    await change([{ ...card, stands: "failed", reply: { ...reply, why: "refused", again: true } }]);
    expect(words()).toContain("Slack refused it.");
    engine.cards = [{ ...card, stands: "expired" }];
    await press(one(renderer, "service-again"));
    expect(decisions()).toMatchObject([{ decision: "again", digest: null }]);
    expect(words()).toContain("Slack stopped waiting");
  });

  it("#8259: a different computer never gets the words of a late read", async () => {
    const held = deferred<core.ServiceWaitCard[]>();
    const { change, words, sent } = await serviceChat([card], () => held.promise);
    await change([card], { gatewayId: "other" });
    await act(async () => held.resolve([card]));
    expect(words()).toBe("");
    expect(sent).toMatchObject([{ type: "readServiceWaits" }]);
  });

  it("#8259: changing computers while Post is out discards its result and never reads the other computer", async () => {
    const { renderer, engine, change, sent, words } = await serviceChat();
    const held = deferred<void>();
    engine.decide = () => held.promise;
    const post = one(renderer, "service-post").props.onPress;
    await act(async () => post({ nativeEvent: {} }));
    await change([card], { target: 100 });
    await act(async () => held.resolve());
    await act(async () => post({ nativeEvent: {} }));
    expect(words()).toBe("");
    expect(sent.map(({ type }) => type)).toEqual(["readServiceWaits", "decideServiceWait"]);
  });

  it("#8259: an engine without the read command keeps the line about the computer", async () => {
    const { renderer, words, sent } = await serviceChat([card], async () => {
      throw new Error("unavailable");
    });
    expect(words()).toBe("");
    expect(sent).toMatchObject([{ type: "readServiceWaits" }]);
    expect(textOf(renderer.root)).toContain("Open Clawtrate on your computer.");
  });
});

/** The phone presses while its connection is dead; the Mac stops the run; the phone comes back. */
async function stoppedMeanwhile(pressed: (renderer: ReactTestRenderer) => Promise<void>) {
  const { chat, renderer, transcript } = await asked();
  const runId = transcript().questions[0]!.runId!;
  const mac = await peer(chat.address);
  await until(() => mac.client.state.connection.status === "connected");
  await mac.apply({ type: "openSession", key: chat.key });
  await until(() => mac.client.state.transcripts[chat.key]?.status === "ready");
  chat.held.rewrite = (frame) => {
    if (frame.kind === "request.answer" && chat.me.sockets.length === 1)
      chat.me.sockets[0]!.socket.terminate();
  };
  await pressed(renderer);
  await settle(() => chat.me.client.state.connection.status === "reconnecting");
  await mac.apply({ type: "stopRun", key: chat.key, runId });
  await until(
    () =>
      mac.client.state.transcripts[chat.key]!.runs.find((r) => r.id === runId)?.state === "stopped",
  );
  const runs = mac.client.state.transcripts[chat.key]!.runs.length;
  await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
  await settle(() => chat.me.client.state.connection.status === "connected");
  await act(() => sleep(300));
  return {
    before: runs,
    after: mac.client.state.transcripts[chat.key]!.runs.length,
    renderer,
    chat,
  };
}

describe("an answer that arrives after Stop", () => {
  const over = "The run that asked is over. You can still send your answer as a new message.";

  it("#9367: a choice pressed before Stop starts no new run, and the card says why", async () => {
    const { before, after, renderer } = await stoppedMeanwhile((renderer) =>
      press(one(renderer, "question-option-A")),
    );
    expect(after).toBe(before);
    expect(textOf(renderer.root)).toContain(over);
  });

  it("#9367: typed words sent before Stop start no new run, and stay in the field", async () => {
    const { before, after, renderer } = await stoppedMeanwhile(async (renderer) => {
      await focusField(renderer);
      await act(async () => one(renderer, "composer-field").props.onChangeText("By the coast"));
      await press(one(renderer, "send"));
    });
    expect(after).toBe(before);
    expect(textOf(renderer.root)).toContain(over);
    expect(one(renderer, "composer-field").props.value).toBe("By the coast");
  });
});
