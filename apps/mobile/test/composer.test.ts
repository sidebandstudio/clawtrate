// Writing and sending on iPhone (#54, #56), rendered: the real chat and new task screens over a
// real engine in this process (fixtures/engine-chat.ts), as the app draws them. React Native's
// components are host elements that keep their props; the parts that draw files, markdown,
// avatars and the strip are left out. Every name and text is invented.

import {
  createStore,
  MAX_ERROR_JSON_CHARS,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type OutgoingMessage,
  type Task,
} from "@clawtrate/core";
import { notificationAsync } from "expo-haptics";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { mount, stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../../packages/core/test/client-harness.ts";
import { deferred, memoryStorage, sleep, until } from "../../../packages/core/test/helpers.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { historyStamps } from "../src/bot-files.ts";
import { RETRY_FIRST_MS } from "@clawtrate/engine-client";
import { linkedOn } from "../src/engine.ts";
import { BACK, SENDS_ITSELF_MS } from "../../../packages/engine-client/src/client.ts";
import { connected, peer } from "../../../packages/engine-client/test/engine.ts";
import { CANT_ASK_REFUSED } from "../../../packages/engine/src/devices/roles.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { Avatar } from "../src/components/Avatar.tsx";
import { keepSheetMotion } from "../src/components/motion.ts";
import { NavBarScreen, type NavBarScreenValue } from "../src/components/NavBar.tsx";
import {
  VerticalBarHost,
  VerticalBarScope,
  type BarProps,
} from "../src/components/VerticalBar.tsx";
import { Outgoing } from "../src/components/Outgoing.tsx";
import { machineLabel } from "../src/machine.ts";
import {
  draftExcerpt,
  draftPlace,
  fieldMaxHeight,
  tuckable,
} from "../src/presentation/composer.ts";
import type { WindowShape } from "../src/presentation/panes.ts";
import { OUTBOX_WORDS, outgoingRow } from "../src/presentation/outbox.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor, type BubbleChoice, S } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import {
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as unknown[],
  reduceMotion: false,
  /** Each value the field was drawn with, render by render. */
  values: [] as Array<string | undefined>,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    LayoutAnimation: { configureNext: () => {}, Types: { easeInEaseOut: "easeInEaseOut" } },
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    TextInput: forwardRef<unknown, { value?: string }>((props, ref) => {
      native.values.push(props.value);
      return createElement("TextInput", { ...props, ref });
    }),
    Keyboard: {
      addListener: () => ({ remove: () => {} }),
      metrics: () => undefined,
      dismiss: () => {},
    },
    useWindowDimensions: () => native.window,
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      isReduceMotionEnabled: async () => native.reduceMotion,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: (node: unknown, event: string) => {
        if (event === "focus") native.focused.push(node);
      },
    },
  };
});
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
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The chat's read of its task has tests of its own (engine-task-read.test.ts).
// The chat's read is engine-task-read.test.ts's; where it was opened is the real one's.
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** A credential the gateway echoes back: it is never shown. */
const SECRET = "device-token-7f3a9c2e";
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
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};

const OPEN_DUO: WindowShape = {
  width: 951,
  height: 669,
  hasHinge: true,
  sizeClass: "regular",
  verticalBarEdge: "right",
  nativeBar: true,
  safeArea: { top: 0, bottom: 0, left: 0, right: 84 },
  regions: [],
};

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  native.reduceMotion = false;
  stubAnimationFrames();
});

/** The scroll view's and the field's native parts: what the chat asks of them. */
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const input = { focus: vi.fn(), blur: vi.fn(), setSelection: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null;

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  created: string[];
  /** Times Back, or the task list, was asked for. */
  backs: number[];
  update: (screen: Screen) => Promise<void>;
};
type Screen = {
  task?: Task;
  /** New task's bot, in place of `BOT`. */
  bot?: Bot;
  /** A task just created here: the chat opens with the field focused. */
  autoFocus?: boolean;
  newTask?: boolean;
  starts?: string;
  edit?: { id: string; remove: () => void };
  /** New task's Back with its menu of other tasks. */
  backMenu?: boolean;
  /** The screen's system navigation bar, which New task and a chat set. */
  bar?: NavBarScreenValue;
  onProfile?: () => void;
  onTasks?: () => void;
  /** Another page is over the chat. */
  covered?: boolean;
  /** The open iPhone Duo: the chat beside the list, its controls in the vertical bar. */
  openDuo?: boolean;
  dark?: boolean;
  bubbles?: BubbleChoice;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** A command the runtime refuses, as the app's would with this error. */
  refuse?: (command: BridgeCommand) => Error | null;
  /** The task of this key as the client lists it now, in place of `TASK`. */
  live?: string;
  /** New task's Mark as yours, and the runtime's word on whether this device can be marked. */
  onOwnMark?: () => void;
  ownMark?: Runtime["ownMark"];
};

/** The chat of a task (or a new task's), drawn from the client's state as it changes. */
async function draw(
  client: EngineChat["me"]["client"],
  screen: Screen,
  drafts: Drafts,
  made: { runtime: Runtime; commands: BridgeCommand[] },
): Promise<Drawn> {
  const { runtime, commands } = made;
  const created: string[] = [];
  const backs: number[] = [];
  function Live({
    task,
    bot,
    newTask,
    edit,
    starts,
    backMenu,
    autoFocus,
    state: shape,
    live: key,
    onProfile,
    onTasks,
    covered,
    openDuo,
    onOwnMark,
  }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, {
          edit,
          starts,
          state,
          bot: bot ?? BOT,
          choices: state.connection.engine ? state.bots : undefined,
          ...(backMenu && { backMenu: { menu: { offer: 1, rows: [] }, choose: () => {} } }),
          onBack: () => void backs.push(1),
          onCreated: (key: string) => void created.push(key),
          onOwnMark,
        })
      : createElement(Chat, {
          edit,
          state,
          bot: BOT,
          task:
            task ??
            (key === undefined
              ? TASK
              : Object.values(live.tasksByBot)
                  .flat()
                  .find((each) => each.key === key)!),
          now: 0,
          onBack: () => {},
          onRead: () => {},
          autoFocus: autoFocus ?? false,
          onProfile,
          onTasks,
          covered: covered ?? false,
          ...(openDuo && { duo: true, sidebar: { hidden: false, toggle: () => {} } }),
        });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light", each.bubbles) },
        createElement(
          NavBarScreen.Provider,
          { value: each.bar ?? null },
          each.openDuo
            ? createElement(
                VerticalBarHost.Provider,
                {
                  value: {
                    shape: OPEN_DUO,
                    BarView: (props: BarProps) => createElement("Bar", props),
                  },
                },
                // As the app's stack does: the page in front holds the bar.
                createElement(VerticalBarScope, {
                  active: true,
                  owns: !each.covered,
                  children: createElement(Live, each),
                }),
              )
            : createElement(Live, each),
        ),
      ),
    );
  const renderer = await mount(tree(screen), { createNodeMock });
  return {
    renderer,
    commands,
    drafts,
    created,
    backs,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

/** The host elements with this test id. */
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** The buttons VoiceOver reads with this name. */
const buttons = (drawn: Drawn, name: string) =>
  drawn.renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      node.props.accessibilityRole === "button" &&
      ((node.props.accessibilityLabel as string | undefined) ?? textOf(node)) === name,
  );
const field = (drawn: Drawn) => one(drawn, "composer-field");
/** What the bar is drawn on where iOS has no glass: a solid surface filling it. */
const surface = (drawn: Drawn) =>
  Object.assign(
    {},
    ...one(drawn, "composer").find(
      (node) => (node.type as unknown) === "View" && Array.isArray(node.props.style),
    ).props.style,
  ) as Record<string, unknown>;
const type = (drawn: Drawn, text: string) => act(async () => field(drawn).props.onChangeText(text));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** Type a message and press Send. */
async function sendText(drawn: Drawn, text: string) {
  await type(drawn, text);
  await press(one(drawn, "send"));
}
/** Wait, outside React, for the client to reach a state; React draws it as the wait ends. */
const settle = (check: () => boolean) => act(() => until(check));
/** The messages the chat shows as yours, outbox and history, in order, with how each is drawn. */
const yours = (drawn: Drawn) =>
  drawn.renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["outgoing-waiting", "outgoing-accepted", "turn-user"].includes(node.props.testID),
    )
    .map((node) => `${node.props.testID as string}: ${textOf(node)}`);

describe("a message in the outbox, to VoiceOver", () => {
  it("reads its caption with it when the caption says more than its state, as an unconfirmed one's does", async () => {
    const unconfirmed: OutgoingMessage = {
      id: "m-1",
      text: "Check the disk",
      mode: "new",
      status: "unconfirmed",
      runId: null,
      messageSeq: null,
      leftAt: null,
      createdAt: 1,
      error: null,
      attachments: [],
    };
    const renderer = await mount(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(Outgoing, { row: outgoingRow(unconfirmed, true), onAction: () => {} }),
      ),
    );
    const bubble = renderer.root.find((node) => node.props.testID === "outgoing-accepted");
    expect(bubble.props.accessibilityLabel).toBe(
      `Check the disk, Sent. ${OUTBOX_WORDS.unconfirmed}`,
    );
  });

  it("says Sent of a steer of files alone, with what its caption adds", async () => {
    const steer: OutgoingMessage = {
      id: "m-2",
      text: "",
      mode: "steer",
      status: "sent",
      runId: null,
      messageSeq: null,
      leftAt: null,
      createdAt: 1,
      error: null,
      attachments: [],
    };
    const renderer = await mount(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(Outgoing, { row: outgoingRow(steer, true), onAction: () => {} }),
      ),
    );
    const caption = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "outgoing-caption",
    );
    expect(caption.props.accessibilityElementsHidden).toBe(false);
    expect(caption.children.join("")).toBe(`Sent. ${OUTBOX_WORDS.steerAsked}`);
  });
});

/** The text of each host element with this test id. */
function texts(drawn: Drawn, id: string): string[] {
  return all(drawn, id).map(textOf);
}
// On the engine ---------------------------------------------------------------------------------

// The composer over a real engine in this process (fixtures/engine-chat.ts): Otto's task "Disk
// space", its chat drawn over the engine's client and session, the agent playing the test's script.

/** The app's runtime over the engine's session, as `runtimeOf` makes it over core's client. */
function engineRuntimeOf(
  chat: EngineChat,
  drafts: Drafts,
  refuse?: (command: BridgeCommand) => Error | null,
  ownMark?: Runtime["ownMark"],
) {
  const commands: BridgeCommand[] = [];
  const runtime = chat.runtime({
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = refuse?.(command);
      return refused ? Promise.reject(refused) : chat.session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    drafts,
    ...(ownMark && { ownMark }),
  } as never);
  return { runtime, commands };
}

/** The task's chat, or Otto's new task's, over the engine, the task as the engine lists it now. */
function drawOn(
  chat: EngineChat,
  screen: Screen = {},
  drafts: Drafts = createDrafts(memoryStorage(), chat.me.client.store),
) {
  return draw(
    chat.me.client,
    { live: chat.key, ...screen },
    drafts,
    engineRuntimeOf(chat, drafts, screen.refuse, screen.ownMark),
  );
}
const PAUSED: ScriptStep[] = [PAUSE];
/** A task whose turn stays running until the test lets it go. */
const working = (agent: Record<string, unknown> = {}) =>
  engineChat([PAUSED], { agent: { clock: paced().clock, ...agent } as never });
/** What this phone sent the engine as messages, in order. */
const sentOn = (chat: EngineChat) =>
  (chat.sent("message.send") as Array<{ text: string }>).map((each) => each.text);
const outboxOf = (chat: EngineChat) => chat.me.client.state.transcripts[chat.key]!.outbox;

describe("the composer at the foot of a task's chat on the engine (F-068)", () => {
  it("is the rounded bar with Ask Otto, multi-line, growing to a limit, with the Send arrow once there is text", async () => {
    const drawn = await drawOn(await engineChat([]));
    expect(all(drawn, "read-only")).toHaveLength(0);
    expect(one(drawn, "composer").props.style).toMatchObject({
      minHeight: 48,
      borderRadius: 24,
      borderColor: LIGHT["border-strong"],
    });
    expect(surface(drawn)).toMatchObject({ borderRadius: 24, backgroundColor: LIGHT["bg-raised"] });
    expect(field(drawn).props).toMatchObject({
      placeholder: "Ask Otto",
      multiline: true,
      style: expect.objectContaining({ maxHeight: fieldMaxHeight(1, 844) }),
    });
    // iOS reads the placeholder as the empty field's name: a label as well would say it twice.
    expect(field(drawn).props.accessibilityLabel).toBeUndefined();
    // No Send until there is text; blank is not text.
    expect(all(drawn, "send")).toHaveLength(0);
    await type(drawn, "   ");
    expect(all(drawn, "send")).toHaveLength(0);
    await type(drawn, "Is the disk full?");
    expect(buttons(drawn, "Send")).toHaveLength(1);
    // Focus outlines the bar in the accent line.
    await act(async () => field(drawn).props.onFocus());
    expect(one(drawn, "composer").props.style.borderColor).toBe(LIGHT["accent-line"]);
  });

  it("Return adds a line, from the screen's keyboard or a hardware one: it never sends", async () => {
    const chat = await engineChat([]);
    const drawn = await drawOn(chat);
    expect(field(drawn).props).toMatchObject({ multiline: true, submitBehavior: "newline" });
    expect(field(drawn).props.onSubmitEditing).toBeUndefined();
    await type(drawn, "first line\nsecond line");
    expect(field(drawn).props.value).toBe("first line\nsecond line");
    await act(() => sleep(20));
    expect(sentOn(chat)).toEqual([]);
  });

  it("at the largest text size the field grows to under a third of the window, and the controls keep 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const chat = await working();
    const drawn = await drawOn(chat);
    const most = field(drawn).props.style.maxHeight as number;
    expect(most).toBe(fieldMaxHeight(3.12, 844));
    expect(most).toBeLessThanOrEqual(844 * 0.3);
    // Still at least a line of the largest text.
    expect(most).toBeGreaterThanOrEqual(24 * 3.12);
    await sendText(drawn, "Take your time");
    await settle(() => chat.task().status === "running");
    await type(drawn, "Stop when you can");
    for (const id of ["send", "stop"]) {
      const control = one(drawn, id);
      const box = control.props.style({ pressed: false });
      expect(box.width + 2 * (control.props.hitSlop as number), id).toBeGreaterThanOrEqual(44);
    }
  });

  it("in dark, the bar and Send take the dark palette", async () => {
    const drawn = await drawOn(await engineChat([]), { dark: true });
    await type(drawn, "Hello");
    expect(surface(drawn).backgroundColor).toBe(DARK["bg-raised"]);
    expect(one(drawn, "send").props.style({ pressed: false }).backgroundColor).toBe(
      DARK["bg-inverse"],
    );
  });
});

describe("#5848: a long draft tucks away to read the chat", () => {
  const DRAFT = "Tell the printer the paper is fine. Ask for ___ copies by Thursday, and a proof.";
  const blank = { start: DRAFT.indexOf("___"), end: DRAFT.indexOf("___") + 3 };
  const lines = (drawn: Drawn, count: number) =>
    act(async () =>
      field(drawn).props.onContentSizeChange({
        nativeEvent: { contentSize: { width: 280, height: count * 20.4 + 20 } },
      }),
    );
  const row = (drawn: Drawn) => one(drawn, "composer-row").props.style.display as string;
  beforeEach(() => {
    for (const each of Object.values(input)) each.mockClear();
  });

  it("from three lines, tucks into one line of the draft with the keyboard away, and opens again on its blank", async () => {
    const drawn = await drawOn(await engineChat([]));
    await type(drawn, DRAFT);
    await lines(drawn, 2);
    expect(all(drawn, "draft-tuck")).toEqual([]);
    await lines(drawn, 3);
    // The field lets go of the keyboard before it is hidden, so the bar rides down with it.
    await act(async () => field(drawn).props.onFocus());
    await press(one(drawn, "draft-tuck"));
    expect(input.blur).toHaveBeenCalledOnce();
    expect(row(drawn)).toBe("flex");
    await act(async () => field(drawn).props.onBlur());
    expect(row(drawn)).toBe("none");
    const line = one(drawn, "draft-tucked");
    expect(line.props.accessibilityLabel).toMatch(/^Draft\. ….*Ask for ___ copies/);
    input.focus.mockClear();
    await press(line);
    expect(row(drawn)).toBe("flex");
    expect(field(drawn).props.value).toBe(DRAFT);
    expect(input.focus).toHaveBeenCalled();
    expect(input.setSelection).toHaveBeenLastCalledWith(blank.start, blank.end);
  });

  it("a long draft kept from before can be tucked as the chat opens, before iOS says its text's size", async () => {
    const drawn = await drawOn(await engineChat([]));
    await type(drawn, DRAFT);
    const laidOut = (height: number) =>
      act(async () => field(drawn).props.onLayout({ nativeEvent: { layout: { height } } }));
    await laidOut(2 * 20.4 + 20);
    expect(all(drawn, "draft-tuck")).toEqual([]);
    await laidOut(5 * 20.4 + 20);
    expect(all(drawn, "draft-tuck")).toHaveLength(1);
  });

  it("a drag down on the grabber tucks it too, and Stop stays in reach", async () => {
    const chat = await working();
    const drawn = await drawOn(chat);
    await sendText(drawn, "Take your time");
    await settle(() => chat.task().status === "running");
    await type(drawn, DRAFT);
    await lines(drawn, 4);
    const grip = drawn.renderer.root.find(
      (node) =>
        (node.type as unknown) === "GestureDetector" &&
        node.findAll((each) => each.props.testID === "draft-grip").length > 0,
    );
    await act(async () => grip.props.gesture.onActivate());
    expect(all(drawn, "draft-tucked")).toHaveLength(1);
    expect(
      all(drawn, "stop").filter((stop) => {
        for (let at = stop.parent; at; at = at.parent)
          if (at.props.testID === "composer-row") return false;
        return true;
      }),
    ).toHaveLength(1);
  });

  it("opens where the caret or the selection was, unless a blank waits to be filled in", () => {
    const at = (start: number, end = start) => ({ start, end });
    expect(draftPlace("One two three", at(4))).toEqual(at(4));
    expect(draftPlace("One two three", null)).toEqual(at(13));
    expect(draftPlace(DRAFT, at(5, 12))).toEqual(at(5, 12));
    expect(draftPlace(DRAFT, at(DRAFT.length))).toEqual(blank);
    expect(draftPlace("___ and then ___", at(16))).toEqual(at(13, 16));
    expect(draftPlace("___ and then ___", at(0))).toEqual(at(0, 3));
    // Emphasis and names in code aren't blanks.
    expect(draftPlace("__init__ is fine", at(9))).toEqual(at(9));
    // Words taken out since leave the caret at the end.
    expect(draftPlace("Short", at(40))).toEqual(at(5));
  });

  it("shows the words around that place on one line", () => {
    expect(draftExcerpt(DRAFT, blank.start)).toBe(
      "…is fine. Ask for ___ copies by Thursday, and a proof.",
    );
    expect(draftExcerpt("Two\n\nlines", 0)).toBe("Two lines");
    // At the end, enough of what came before to fill the row.
    expect(draftExcerpt(DRAFT, DRAFT.length).length).toBeGreaterThan(30);
    const emoji = draftExcerpt("🌷".repeat(60), 60);
    expect(emoji.isWellFormed()).toBe(true);
  });

  it("counts lines at the text size in use", () => {
    expect(tuckable(3 * 20.4, 1)).toBe(true);
    expect(tuckable(3 * 20.4, 2)).toBe(false);
  });
});

it("#3220: a chat under another page keeps More in the system bar, so it never empties to an outline", async () => {
  const chat = await engineChat([]);
  const setOptions = vi.fn();
  const screen = { live: chat.key, bar: { setOptions, holdBack: vi.fn() }, onTasks: () => {} };
  const drawn = await drawOn(chat, screen);
  type Item = { identifier: string; menu?: { items: Array<{ label: string }> } };
  const more = () =>
    (setOptions.mock.lastCall![0].unstable_headerRightItems() as Item[]).map((item) => [
      item.identifier,
      item.menu?.items.map((row) => row.label),
    ]);
  const open = more();
  expect(open).toEqual([["chat-more", [expect.stringMatching(/^Other tasks/), "Task details"]]]);
  // A page pushed over the chat, then popped: the bar's button stays as it was all the way.
  await drawn.update({ ...screen, covered: true });
  expect(more()).toEqual(open);
  await drawn.update(screen);
  expect(more()).toEqual(open);
});

it("#3220: on the open iPhone Duo a chat under another page draws no controls of its own as it slides", async () => {
  const chat = await engineChat([]);
  const screen = { live: chat.key, openDuo: true, onTasks: () => {} };
  const drawn = await drawOn(chat, screen);
  const controls = () => ({
    page: ["conversation-list-toggle", "chat-more"].filter((id) => all(drawn, id).length > 0),
    bar: drawn.renderer.root
      .findAll((node) => (node.type as unknown) === "Bar")
      .flatMap((bar) => (bar.props as BarProps).items.map((item) => item.id)),
  });
  const front = { page: [], bar: ["conversation-list-toggle", "chat-more"] };
  expect(controls()).toEqual(front);
  // The page pushed over it holds the bar; the chat, still drawn as it slides, keeps its page clear.
  await drawn.update({ ...screen, covered: true });
  expect(controls()).toEqual({ page: [], bar: [] });
  await drawn.update(screen);
  expect(controls()).toEqual(front);
});

describe("sending on the engine (F-106)", () => {
  it("#8470: a new task sends the indented lines without the blank lines around them", async () => {
    const chat = await working();
    const drawn = await drawOn(chat, { newTask: true });
    const code = "    if ready:\n        run()";
    await sendText(drawn, ` \n${code}  \n`);
    await settle(() => sentOn(chat).length > 0);
    expect(sentOn(chat)).toEqual([code]);
  });

  for (const where of ["chat", "New task", "queue"]) {
    it(`#8273: Send in ${where} leaves the last edit in the field if it hasn't been drawn yet`, async () => {
      const chat = await working();
      const drawn = await drawOn(chat, { newTask: where === "New task" });
      if (where === "queue") {
        await sendText(drawn, "Take your time");
        await settle(() => chat.task().status === "running");
      }
      await type(drawn, "Book Friday");
      await act(async () => {
        field(drawn).props.onChangeText("Book Friday afternoon");
        one(drawn, "send").props.onPress({ nativeEvent: {} });
      });
      expect(field(drawn).props.value).toBe("Book Friday afternoon");
      await press(one(drawn, "send"));
      if (where === "queue") {
        await settle(() => outboxOf(chat).some((message) => message.status === "queued"));
        expect(outboxOf(chat).find((message) => message.status === "queued")?.text).toBe(
          "Book Friday afternoon",
        );
      } else {
        await settle(() => sentOn(chat).length > 0);
        expect(sentOn(chat)).toEqual(["Book Friday afternoon"]);
      }
    });
  }

  it.each([
    [true, false],
    [false, true],
  ])(
    "#8956: with Reduce Motion %s, a send takes the chat to its end sweeping there %s",
    async (reduce, animated) => {
      native.reduceMotion = reduce;
      // As the app does from its start.
      const stop = keepSheetMotion();
      const chat = await engineChat([[{ type: "say", pieces: ["It is 91% full."] }]]);
      const drawn = await drawOn(chat);
      scroll.scrollToEnd.mockClear();
      await sendText(drawn, "Check the disk");
      await settle(() => scroll.scrollToEnd.mock.calls.length > 0);
      expect(scroll.scrollToEnd.mock.calls).toEqual([[{ animated }]]);
      stop();
    },
  );

  it("#8954: VoiceOver hears why a message didn't go each time, and nothing of it as the chat opens on it again", async () => {
    const chat = await engineChat([]);
    const refuse = (command: BridgeCommand) =>
      command.type === "sendMessage" ? new Error("The disk is full.") : null;
    const drawn = await drawOn(chat, { refuse });
    await sendText(drawn, "Check the disk");
    await settle(() => all(drawn, "composer-notice").length === 1);
    const why = "Couldn't send this message. The disk is full.";
    expect(native.announced.filter((said) => said.includes("disk is full"))).toEqual([why]);
    await sendText(drawn, "Check the disk again");
    await settle(() => native.announced.filter((said) => said === why).length === 2);

    drawn.drafts.setNotice(draftKey(chat.me.client.state.connection, chat.key), {
      title: "Couldn't send this message.",
      reason: "The disk is full.",
    });
    await act(async () => drawn.renderer.unmount());
    native.announced = [];
    const again = await drawOn(chat, {}, drawn.drafts);
    expect(texts(again, "composer-notice")).toHaveLength(1);
    expect(native.announced).toEqual([]);
  });

  it("F-106: the message shows at once from core's outbox, then once as the engine's record holds it", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["It is 91% full."] }]]);
    const drawn = await drawOn(chat);
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    input.focus.mockClear();
    chat.held.hold();
    // F-068: typing never moves the conversation.
    for (const text of ["C", "Check", "Check the", "Check the disk"]) await type(drawn, text);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    await press(one(drawn, "send"));
    expect(field(drawn).props.value).toBe("");
    // At once, before the engine answers: in the raised fill.
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await settle(() => sentOn(chat).length === 1);
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await act(() => chat.held.release());
    // F-068: once the engine has it, the chat goes to the end and the focus, VoiceOver's too, is
    // back in the field.
    await settle(() => native.focused.length === 1);
    expect(scroll.scrollToEnd).toHaveBeenCalled();
    expect(input.focus).toHaveBeenCalled();
    expect(native.focused).toEqual([input]);
    // The turn ends: the engine's record of it stands in its place.
    await settle(() => outboxOf(chat).length === 0);
    expect(yours(drawn)).toEqual(["turn-user: Check the disk"]);
    expect(sentOn(chat)).toEqual(["Check the disk"]);
  });

  it("F-075: a send the engine refuses comes back to the field with the engine's words; no row stays to resend, and the engine keeps nothing", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Done."] }]]);
    const drawn = await drawOn(chat);
    // The engine refuses it: the message names a task the engine does not hold.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "message.send") (frame.payload as { taskId: string }).taskId = "gone";
    };
    await sendText(drawn, "Try this");
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(texts(drawn, "composer-notice")).toEqual([
      "Couldn't send this message.That task does not exist.",
    ]);
    expect(field(drawn).props.value).toBe("Try this");
    // No Failed to send row with Resend and Delete, as a gateway's outbox keeps one.
    expect(yours(drawn)).toEqual([]);
    expect(outboxOf(chat)).toEqual([]);
    expect(buttons(drawn, "Resend")).toHaveLength(0);
    expect(sentOn(chat)).toEqual(["Try this"]);
    // Sent again from the field, it goes, once.
    chat.held.rewrite = null;
    await press(one(drawn, "send"));
    await settle(() => outboxOf(chat).length === 0 && yours(drawn).length === 1);
    expect(yours(drawn)).toEqual(["turn-user: Try this"]);
    expect(all(drawn, "composer-notice")).toHaveLength(0);
  });

  it("typed as Stop now during a run, it stops the turn and is not sent as words", async () => {
    const chat = await working();
    const drawn = await drawOn(chat);
    await sendText(drawn, "Take your time");
    await settle(() => chat.task().status === "running");
    await sendText(drawn, "Stop now");
    await settle(() => chat.sent("turn.stop").length === 1);
    expect(field(drawn).props.value).toBe("");
    await act(() => sleep(20));
    expect(chat.sent("turn.stop")).toHaveLength(1);
    expect(sentOn(chat)).toEqual(["Take your time"]);
  });
});

describe("drafts on the engine (F-073)", () => {
  /** The state with the connection named as `gatewayId`, or not yet named. */
  const named =
    (gatewayId: string | null) =>
    (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId },
    });

  it("are kept per task and per engine, over a launch, and cleared once the engine has the message", async () => {
    const chat = await working();
    const client = chat.me.client;
    const { key: other } = await chat.session.apply({
      type: "newTask",
      botId: chat.botId,
      label: "Backups",
    });
    await settle(() => client.state.tasksByBot[chat.botId]!.some((task) => task.key === other));
    const storage = memoryStorage();
    let drafts = createDrafts(storage, client.store);
    let drawn = await drawOn(chat, {}, drafts);
    await type(drawn, "Half a thought");
    await act(async () => drawn.renderer.unmount());
    // Another task has its own.
    drawn = await drawOn(chat, { live: other }, drafts);
    expect(field(drawn).props.value).toBe("");
    await type(drawn, "About the backups");
    await act(async () => drawn.renderer.unmount());
    // The same task on another engine has none.
    drawn = await drawOn(chat, { state: named("another-engine") }, drafts);
    expect(field(drawn).props.value).toBe("");
    await act(async () => drawn.renderer.unmount());
    drawn = await drawOn(chat, {}, drafts);
    expect(field(drawn).props.value).toBe("Half a thought");
    await act(async () => drawn.renderer.unmount());
    // A launch: a new app over the same store, which answers after the chat is drawn.
    await sleep(10);
    const read = deferred<void>();
    drafts = createDrafts(
      {
        ...storage,
        get: async (key) => {
          await read.promise;
          return storage.get(key);
        },
      },
      client.store,
    );
    drawn = await drawOn(chat, {}, drafts);
    expect(field(drawn).props.value).toBe("");
    read.resolve();
    await act(() => drafts.ready);
    expect(field(drawn).props.value).toBe("Half a thought");
    // Sent, it leaves the field at once, and the store once the engine has the message.
    await press(one(drawn, "send"));
    const key = draftKey(client.state.connection, chat.key);
    expect(drafts.get(key)).toBe("");
    await settle(() => sentOn(chat).length === 1);
    await settle(() => !(storage.data.get(DRAFTS_KEY) ?? "").includes("Half a thought"));
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({
      drafts: { [draftKey(client.state.connection, other)]: "About the backups" },
      held: [],
      returned: [],
    });
  });

  it("the field shows the draft of where it is in the same render: the engine's own, and none kept by address before it names itself", async () => {
    const chat = await engineChat([]);
    const client = chat.me.client;
    const drafts = createDrafts(memoryStorage(), client.store);
    await drafts.ready;
    const { target } = client.state.connection;
    drafts.set(draftKey(client.state.connection, chat.key), "Mine");
    drafts.set(draftKey({ gatewayId: "another-engine", target }, chat.key), "Theirs");
    const drawn = await drawOn(chat, {}, drafts);
    expect(field(drawn).props.value).toBe("Mine");
    native.values = [];
    await drawn.update({ live: chat.key, state: named("another-engine") });
    // Not one render with the place before's draft, which a keystroke would write here.
    expect(native.values.length).toBeGreaterThan(0);
    expect(new Set(native.values)).toEqual(new Set(["Theirs"]));
    // A connection not yet confirmed: its own, none kept by address.
    native.values = [];
    await drawn.update({
      live: chat.key,
      state: (state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: null, target: state.connection.target + 1 },
      }),
    });
    expect(new Set(native.values)).toEqual(new Set([""]));
    await drawn.update({ live: chat.key });
    expect(field(drawn).props.value).toBe("Mine");
  });

  it("words iOS ends the app on before the engine answers come back to their task's field, never sent by themselves, with a line", async () => {
    const chat = await engineChat([
      [{ type: "say", pieces: ["Checked."] }],
      [{ type: "say", pieces: ["Checked again."] }],
    ]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    // The engine's answer never reaches this launch.
    chat.held.hold();
    await sendText(drawn, "Check the disk");
    await type(drawn, "And then");
    expect(field(drawn).props.value).toBe("And then");
    await settle(() => sentOn(chat).length === 1);
    await act(() => sleep(20));
    // iOS ends the app: nothing of it runs after, and the next launch reads what the store kept.
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    // The next launch: another client of the engine and app over that store.
    const next = await peer(chat.address);
    await connected(next.client);
    await next.apply({ type: "openSession", key: chat.key });
    await settle(() => next.client.state.transcripts[chat.key]?.status === "ready");
    const drafts = createDrafts(kept, next.client.store);
    const commands: BridgeCommand[] = [];
    const runtime = chat.runtime({
      client: next.client,
      send: (command: BridgeCommand) => {
        commands.push(command);
        return next.session.apply(command);
      },
      readOn: historyStamps({
        getState: next.client.store.get,
        subscribe: next.client.store.subscribe,
      }).of,
      drafts,
    } as never);
    const back = await draw(next.client, { live: chat.key }, drafts, {
      runtime,
      commands,
    });
    await act(() => drafts.ready);
    expect(field(back).props.value).toBe("Check the disk\nAnd then");
    expect(texts(back, "composer-returned")).toEqual([
      "This may already have been sent. Look before you send it again.",
    ]);
    await act(() => sleep(30));
    const theirs = () =>
      next.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "message.send")
        .map((frame) => (frame.payload as { text: string }).text);
    expect(theirs()).toEqual([]);
    // Sent again by the person, it goes once, and the line goes with it.
    await press(one(back, "send"));
    await settle(() => theirs().length === 1);
    expect(theirs()).toEqual(["Check the disk\nAnd then"]);
    expect(all(back, "composer-returned")).toHaveLength(0);
  });

  /**
   * The connection in use dies but still looks open: what the phone writes that `drops` picks
   * reaches nothing, though it is recorded as sent.
   */
  function goDead(chat: EngineChat, drops: (frame: Record<string, unknown>) => boolean) {
    const { socket, sent } = chat.me.sockets.at(-1)!;
    const send = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      if (drops(frame)) sent.push(frame);
      else send(data);
    }) as typeof socket.send;
    return socket;
  }

  /** iOS ends the app; the next launch opens the task's chat over what the store kept. */
  async function relaunch(
    chat: EngineChat,
    storage: ReturnType<typeof memoryStorage>,
    drawn: Drawn,
  ) {
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    const next = await peer(chat.address);
    await connected(next.client);
    await next.apply({ type: "openSession", key: chat.key });
    await settle(() => next.client.state.transcripts[chat.key]?.status === "ready");
    const drafts = createDrafts(kept, next.client.store);
    const commands: BridgeCommand[] = [];
    const runtime = chat.runtime({
      client: next.client,
      send: (command: BridgeCommand) => {
        commands.push(command);
        return next.session.apply(command);
      },
      drafts,
    } as never);
    const back = await draw(next.client, { live: chat.key }, drafts, { runtime, commands });
    await act(() => drafts.ready);
    return back;
  }

  it("#5864: words sent on a connection that died but looked open come back to their task's box when iOS ends the app while they wait for the connection", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    chat.held.hold(() => true);
    const dead = goDead(chat, () => true);
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    expect(texts(drawn, "outgoing-caption")).toEqual([OUTBOX_WORDS.sending]);
    // At last the socket closes: the message waits to go again once the phone reconnects.
    chat.held.drop();
    dead.terminate();
    await settle(() => chat.me.client.state.connection.status === "reconnecting");
    expect(texts(drawn, "outgoing-caption")).toEqual([OUTBOX_WORDS.reconnect]);
    const back = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Check the disk");
    expect(texts(back, "composer-returned")).toEqual([
      "This may already have been sent. Look before you send it again.",
    ]);
    expect(yours(back)).toEqual([]);
  });

  it("#5864: words whose one resend was lost on the next connection too come back to their task's box when iOS ends the app, and not before", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    chat.held.hold(() => true);
    const first = goDead(chat, () => true);
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    chat.held.drop();
    first.terminate();
    await settle(() => chat.me.client.state.connection.status === "reconnecting");
    await act(() => chat.held.release());
    await act(async () => chat.me.clock.advance(RETRY_FIRST_MS));
    // The next connection lets the phone in, and loses the message it sends again too.
    const second = goDead(chat, (frame) => frame.kind === "message.send");
    await settle(() => sentOn(chat).length === 2);
    second.terminate();
    await settle(() => outboxOf(chat)[0]?.carried === "waiting");
    // In this launch it waits to go again by itself: nothing comes back to the box to go twice.
    expect(field(drawn).props.value).toBe("");
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    const back = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Check the disk");
    expect(texts(back, "composer-returned")).toEqual([
      "This may already have been sent. Look before you send it again.",
    ]);
    expect(yours(back)).toEqual([]);
  });

  it("#5864: words whose answer was lost though the engine took them don't come back when iOS ends the app once its message is in the chat", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    chat.held.hold((frame) => frame.t === "result" || frame.t === "task.events");
    await sendText(drawn, "Check the disk");
    await settle(() => chat.held.waiting().some((frame) => frame.t === "result"));
    chat.held.drop();
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => outboxOf(chat)[0]?.carried === "waiting");
    await act(() => chat.held.release());
    await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
    await settle(() => outboxOf(chat).length === 0);
    await settle(() => !(storage.data.get(DRAFTS_KEY) ?? "").includes("Check the disk"));
    expect(sentOn(chat)).toEqual(["Check the disk"]);
    const back = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("");
    expect(all(back, "composer-returned")).toHaveLength(0);
  });

  it("#5864: words that came back to the box after 10 minutes on a dead connection are in the box once after iOS ends the app", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    chat.held.hold(() => true);
    goDead(chat, () => true);
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    await act(async () => chat.me.clock.advance(SENDS_ITSELF_MS));
    await settle(() => outboxOf(chat).length === 0);
    expect(field(drawn).props.value).toBe("Check the disk");
    const back = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Check the disk");
    expect(yours(back)).toEqual([]);
  });
});

describe("a new task on the engine (F-282)", () => {
  it("#6634: New app starts the request once and keeps the person's edits", async () => {
    const screen = { newTask: true, starts: "Make me an app: " };
    const drawn = await drawOn(await engineChat([]), screen);
    expect(field(drawn).props.value).toBe(screen.starts);
    await type(drawn, "Track my workouts");
    await drawn.update(screen);
    expect(field(drawn).props.value).toBe("Track my workouts");
  });

  it.each(["Make me an app: ", "Track runs"])(
    "#6634: switching New app with %s protects another bot’s draft",
    async (words) => {
      const chat = await engineChat([]);
      const drafts = createDrafts(memoryStorage(), chat.me.client.store);
      await drafts.ready;
      const where = draftKey(chat.me.client.state.connection, "app:pip");
      drafts.set(where, "Grow herbs");
      const drawn = await drawOn(
        chat,
        {
          newTask: true,
          starts: "Make me an app: ",
          state: (state) => ({ ...state, bots: [BOT, { ...BOT, id: "pip", name: "Pip" }] }),
        },
        drafts,
      );
      await type(drawn, words);
      await press(one(drawn, "new-task-bot"));
      await press(one(drawn, "choose-pip"));
      expect(drafts.get(where)).toBe("Grow herbs");
      await act(async () => drawn.renderer.unmount());
      expect(drafts.get(where)).toBe(
        words === "Track runs" ? "Grow herbs\n\nTrack runs" : "Grow herbs",
      );
    },
  );

  it("#6634: an unavailable app leaves the tag and the person's own words in either composer", async () => {
    for (const newTask of [false, true]) {
      const chat = await engineChat([]);
      const edit = { id: "gone", remove: vi.fn() };
      const drawn = await drawOn(chat, { newTask, edit });
      await sendText(drawn, "Use larger labels");
      await settle(() => all(drawn, "composer-notice").length === 1);
      expect(texts(drawn, "composer-notice").join("")).toContain(
        "That app is no longer available.",
      );
      expect(field(drawn).props.value).toBe("Use larger labels");
      expect(drawn.commands.find((c) => c.type === "sendMessage")).toMatchObject({
        app: "gone",
        text: "Use larger labels",
      });
      expect(drawn.commands.some((c) => c.type === "newTask")).toBe(newTask);
      expect(edit.remove).not.toHaveBeenCalled();
      await press(one(drawn, "composer-app"));
      expect(edit.remove).toHaveBeenCalledOnce();
    }
  });

  it("#6634: a refused edit keeps its new task separate from another app's", async () => {
    const chat = await engineChat([]);
    const drafts = createDrafts(memoryStorage(), chat.me.client.store);
    const requests = [];
    for (const id of ["one", "two", "one"]) {
      const drawn = await drawOn(chat, { newTask: true, edit: { id, remove: vi.fn() } }, drafts);
      await sendText(drawn, "Larger labels");
      await settle(() => all(drawn, "composer-notice").length === 1);
      requests.push(drawn.commands.find((command) => command.type === "sendMessage")!.key);
      await act(async () => drawn.renderer.unmount());
    }
    expect(requests[0]).not.toBe(requests[1]);
    expect(requests[2]).toBe(requests[0]);
  });

  it("F-708: the bot picker has a 44-point touch target at normal text size", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true });
    const picker = one(drawn, "new-task-bot");
    const height = S["avatar-pill"] + 2 * picker.props.style.paddingVertical;
    expect(height + 2 * picker.props.hitSlop).toBeGreaterThanOrEqual(44);
  });

  it("#8922: with several computers paired, the bot picker says whose bot gets the message", async () => {
    const chat = await engineChat([]);
    const drafts = createDrafts(memoryStorage(), chat.me.client.store);
    const made = engineRuntimeOf(chat, drafts);
    const engineSession = { host: "forge.example", computer: "Forge", named: true };
    const machines = createStore<readonly Runtime[]>([]);
    Object.assign(made.runtime, { machines, engineSession });
    machines.set([made.runtime]);
    const drawn = await draw(chat.me.client, { newTask: true }, drafts, made);
    expect(texts(drawn, "new-task-bot")).toEqual(["Otto"]);
    machines.set([made.runtime, { ...made.runtime }]);
    await drawn.update({ newTask: true });
    const named = machineLabel(made.runtime);
    expect(named).toMatch(/ 1$/);
    expect(texts(drawn, "new-task-bot")).toEqual([`Otto · ${named}`]);
    expect(one(drawn, "new-task-bot").props.accessibilityLabel).toBe(`Choose bot, Otto, ${named}`);
  });

  it("keeps the bot picker's size in dark, its line drawn outside layout (#2817)", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true, dark: true });
    const { style } = one(drawn, "new-task-bot").props;
    expect(style).toMatchObject({
      paddingHorizontal: S["space-2"],
      paddingVertical: S["space-1"],
      outlineColor: "transparent",
    });
    expect(style.borderWidth).toBeUndefined();
  });

  it("F-728: New task's Back is the round button Back is on other screens, with its menu", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true, backMenu: true });
    const back = one(drawn, "back");
    expect(back.props.style).toMatchObject({ position: "absolute", top: 0, left: 0 });
    const fills = back.parent!.children.filter(
      (node) => typeof node !== "string" && node.props.testID === "round-fill",
    );
    expect(fills).toHaveLength(1);
  });

  it("#3418: in the system's navigation bar New task is titled New task, with the system's Back for its own and the bot picker kept", async () => {
    const setOptions = vi.fn();
    const drawn = await drawOn(await engineChat([]), {
      newTask: true,
      backMenu: true,
      bar: { setOptions, holdBack: vi.fn() },
    });
    const bar = setOptions.mock.lastCall![0];
    expect(bar).toMatchObject({ title: "New task", headerBackTitle: "" });
    expect(bar.unstable_headerRightItems()).toEqual([]);
    // The page's own Back and its heading give way to the bar's.
    expect(all(drawn, "back")).toEqual([]);
    const headings = drawn.renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "header",
    );
    expect(headings.map(textOf)).toEqual(["Otto"]);
    expect(texts(drawn, "new-task-bot")).toEqual(["Otto"]);
    // The page starts below the bar, so the composer's room for the keyboard is measured in the window.
    expect(
      drawn.renderer.root.findAll((node) => node.type === ("KeyboardAvoidingView" as never)),
    ).toMatchObject([{ props: { automaticOffset: true } }]);
    expect(drawn.backs).toEqual([]);
  });

  it("#3220: pushed, New task's field takes the focus only once the push has ended, so the bar's Back never empties as it ends", async () => {
    const ended: Array<() => void> = [];
    const stop = vi.fn();
    const drawn = await drawOn(await engineChat([]), {
      newTask: true,
      bar: {
        setOptions: vi.fn(),
        holdBack: vi.fn(),
        onShown: (run) => (ended.push(run), stop),
      },
    });
    input.focus.mockClear();
    expect(field(drawn).props.autoFocus).toBe(false);
    await act(async () => ended[0]!());
    expect(input.focus).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
    // Focused as the field's own autoFocus would, VoiceOver stays where the push left it.
    expect(native.focused).toEqual([]);
  });

  it("F-708: opens as the start of a conversation with the bot: its picture, its name and what Send does", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true });
    expect(drawn.renderer.root.findAllByType(Avatar).map((each) => each.props.size)).toContain(
      S["avatar-hero"],
    );
    expect(texts(drawn, "new-task-name")).toEqual(["Otto"]);
    expect(texts(drawn, "new-task-hint")).toEqual([
      "Your first message starts a new task with Otto.",
    ]);
  });

  it("opens with the composer ready, and its first message creates one task however often Send is pressed", async () => {
    const chat = await engineChat([]);
    const drawn = await drawOn(chat, { newTask: true });
    expect(field(drawn).props).toMatchObject({ placeholder: "Ask Otto", autoFocus: true });
    await type(drawn, "Start a report");
    const send = one(drawn, "send");
    await act(async () => {
      send.props.onPress({ nativeEvent: {} });
      send.props.onPress({ nativeEvent: {} });
    });
    await settle(() => drawn.created.length === 1);
    expect(drawn.commands.filter((command) => command.type === "createTask")).toHaveLength(1);
    await settle(() => sentOn(chat).length === 1);
    expect(sentOn(chat)).toEqual(["Start a report"]);
    expect(drawn.drafts.get(draftKey(chat.me.client.state.connection, "new:otto"))).toBe("");
    // The task being made is not the message sent: the new task's chat says Sent when it is.
    expect(native.announced).toEqual(["Sending"]);
  });

  it("#1282: New task's first message takes the line about files that weren't kept with it once it went", async () => {
    const chat = await engineChat([]);
    const where = draftKey(chat.me.client.state.connection, "new:otto");
    const kept = { drafts: { [where]: "Start a report" }, held: [], returned: [], lost: [where] };
    const storage = memoryStorage({ [DRAFTS_KEY]: JSON.stringify(kept) });
    const drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    const drawn = await drawOn(chat, { newTask: true }, drafts);
    expect(all(drawn, "composer-files-lost")).toHaveLength(1);
    await press(one(drawn, "send"));
    await settle(() => drawn.created.length === 1);
    expect([drafts.get(where), drafts.lostFiles(where)]).toEqual(["", false]);
  });

  it("#3617: for a bot that takes no message of a Member's, New task says why in the message box's place", async () => {
    const chat = await engineChat([]);
    // The bot as a Member's app lists it (`Bot.cantChat`, engine-team-may.test.ts).
    const drawn = await drawOn(chat, { newTask: true, bot: { ...chat.bot(), cantChat: true } });
    expect(texts(drawn, "cant-chat")).toEqual([CANT_ASK_REFUSED]);
    // Where the bot runs for nobody yet, the engine says why and whom to ask.
    const cantChatWhy = "Ask a Manager or the owner to choose another agent for Otto.";
    const nobody = { ...chat.bot(), cantChat: true as const, cantChatWhy };
    const other = await drawOn(chat, { newTask: true, bot: nobody });
    expect(texts(other, "cant-chat")).toEqual([cantChatWhy]);
    expect(all(drawn, "new-task-hint")).toEqual([]);
    expect(all(drawn, "new-task-name")).not.toEqual([]);
    expect(all(drawn, "composer-field")).toEqual([]);
    expect(all(drawn, "send")).toEqual([]);
    expect(all(drawn, "read-only")).toEqual([]);
  });

  it("#3617: on a device nobody marked, New task says so with Mark as yours in the message box's place", async () => {
    const chat = await engineChat([]);
    const onOwnMark = vi.fn();
    const drawn = await drawOn(chat, {
      newTask: true,
      bot: chat.bot(),
      // As the engine welcomes a device from before the team that nobody was given.
      state: (live) => ({ ...live, connection: { ...live.connection, onlyReads: true } }),
      onOwnMark,
      // This device's row in Settings can show the code it is marked with.
      ownMark: { call: async () => ({ mine: false, terminal: "no", app: true }) } as never,
    });
    await settle(() => all(drawn, "others-chat-mark").length === 1);
    expect(texts(drawn, "others-chat-words")).toEqual([
      "This device isn't marked as yours, so it can't write here.",
    ]);
    for (const gone of ["composer-field", "send", "read-only", "cant-chat", "new-task-hint"])
      expect(all(drawn, gone), gone).toEqual([]);
    await act(async () => one(drawn, "others-chat-mark").props.onPress({ nativeEvent: {} }));
    expect(onOwnMark).toHaveBeenCalledOnce();
    expect(chat.sent("message.send")).toEqual([]);
  });

  it("#3617: with one person on the engine, New task has its message box", async () => {
    const chat = await engineChat([]);
    const drawn = await drawOn(chat, { newTask: true, bot: chat.bot() });
    expect(all(drawn, "cant-chat")).toEqual([]);
    expect(texts(drawn, "new-task-hint")).toEqual([
      "Your first message starts a new task with Otto.",
    ]);
    expect(field(drawn).props).toMatchObject({ placeholder: "Ask Otto" });
  });

  it("takes a tap on a creation's button at once while the keyboard is up, as the chat does", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true });
    expect(one(drawn, "new-task").props).toMatchObject({
      keyboardDismissMode: "on-drag",
      keyboardShouldPersistTaps: "handled",
    });
  });

  it("refused before the engine is asked, the words come back with why, scrubbed and then cut as a message's reason is", async () => {
    const chat = await engineChat([]);
    const made = chat.sent("task.create").length;
    // A credential across the place the reason is cut: scrubbed first, none of it shows.
    const why = `${"x".repeat(MAX_ERROR_JSON_CHARS - 12)}${SECRET} ${"is busy ".repeat(600)}`;
    const drawn = await drawOn(chat, {
      newTask: true,
      refuse: (command) => (command.type === "createTask" ? new Error(why) : null),
    });
    await sendText(drawn, "Start a report");
    expect(field(drawn).props.value).toBe("Start a report");
    const [notice] = texts(drawn, "composer-notice");
    expect(notice).toMatch(/^Couldn't start this task\./);
    const reason = notice!.slice("Couldn't start this task.".length);
    expect(reason).not.toContain(SECRET.slice(0, 6));
    expect(reason).toContain(REDACTED);
    expect(JSON.stringify(reason).length).toBeLessThanOrEqual(MAX_ERROR_JSON_CHARS);
    expect(reason.length).toBeLessThan(why.length);
    await act(() => sleep(20));
    expect(chat.sent("task.create")).toHaveLength(made);
    expect(sentOn(chat)).toEqual([]);
    expect(drawn.created).toEqual([]);
  });

  /**
   * The connection in use dies but still looks open: what the phone writes that `drops` picks
   * reaches nothing, though it is recorded as sent.
   */
  function goDead(chat: EngineChat, drops: (frame: Record<string, unknown>) => boolean) {
    const { socket, sent } = chat.me.sockets.at(-1)!;
    const send = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      if (drops(frame)) sent.push(frame);
      else send(data);
    }) as typeof socket.send;
    return socket;
  }

  /** iOS ends the app; the next launch opens New task over what the store kept. */
  async function relaunch(
    chat: EngineChat,
    storage: ReturnType<typeof memoryStorage>,
    drawn: Drawn,
  ) {
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    const next = await peer(chat.address);
    await connected(next.client);
    const drafts = createDrafts(kept, next.client.store);
    const commands: BridgeCommand[] = [];
    const runtime = chat.runtime({
      client: linking(next.client),
      send: (command: BridgeCommand) => {
        commands.push(command);
        return next.session.apply(command);
      },
      drafts,
    } as never);
    const back = await draw(next.client, { newTask: true }, drafts, { runtime, commands });
    await act(() => drafts.ready);
    return { back, next };
  }
  const RETURNED = "This may already have been sent. Look before you send it again.";
  /** What New task sent to make its task, with no title, on every connection. */
  const creates = (chat: EngineChat) =>
    chat.me.sockets.flatMap(({ sent }) =>
      sent.filter(
        (frame) =>
          frame.kind === "task.create" && (frame.payload as { title?: string }).title === "",
      ),
    );
  /** The phone's client makes a chip's links from its own list (`engine.ts`). */
  const linking = (client: EngineChat["me"]["client"]) =>
    Object.assign(client, { linkTasks: (keys: readonly string[]) => linkedOn(client, keys) });

  it("#5864: a new task's first message sent on a connection that died but looked open comes back to New task's box when iOS ends the app", async () => {
    const chat = await engineChat([]);
    const storage = memoryStorage();
    const drawn = await drawOn(
      chat,
      { newTask: true },
      createDrafts(storage, chat.me.client.store),
    );
    const tasks = chat.me.client.state.tasksByBot[chat.botId]!.length;
    chat.held.hold(() => true);
    goDead(chat, () => true);
    await sendText(drawn, "Start a report");
    await settle(() => creates(chat).length === 1);
    expect(field(drawn).props.value).toBe("");
    const { back, next } = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Start a report");
    expect(texts(back, "composer-returned")).toEqual([RETURNED]);
    await settle(() => next.client.state.tasksByBot[chat.botId] !== undefined);
    expect(next.client.state.tasksByBot[chat.botId]).toHaveLength(tasks);
  });

  it("#5864: a new task made whose first message is lost on a dead connection comes back to New task's box when iOS ends the app", async () => {
    const chat = await engineChat([]);
    const storage = memoryStorage();
    const drawn = await drawOn(
      chat,
      { newTask: true },
      createDrafts(storage, chat.me.client.store),
    );
    goDead(chat, (frame) => frame.kind === "message.send");
    await sendText(drawn, "Start a report");
    await settle(() => sentOn(chat).length === 1);
    expect(field(drawn).props.value).toBe("");
    const { back } = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Start a report");
    expect(texts(back, "composer-returned")).toEqual([RETURNED]);
  });

  it("#5864: a new task cut off on two connections comes back to New task's box, once, also after iOS ends the app", async () => {
    const chat = await engineChat([]);
    const storage = memoryStorage();
    const drawn = await drawOn(
      chat,
      { newTask: true },
      createDrafts(storage, chat.me.client.store),
    );
    chat.held.hold(() => true);
    const first = goDead(chat, () => true);
    await sendText(drawn, "Start a report");
    await settle(() => creates(chat).length === 1);
    chat.held.drop();
    first.terminate();
    await settle(() => chat.me.client.state.connection.status === "reconnecting");
    await act(() => chat.held.release());
    await act(async () => chat.me.clock.advance(RETRY_FIRST_MS));
    const second = goDead(chat, (frame) => frame.kind === "task.create");
    await settle(() => creates(chat).length === 2);
    second.terminate();
    await settle(() => field(drawn).props.value !== "");
    expect(field(drawn).props.value).toBe("Start a report");
    // Gone once more under its own id, never as a second task.
    expect(new Set(creates(chat).map((frame) => frame.id)).size).toBe(1);
    expect(sentOn(chat)).toEqual([]);
    const { back } = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Start a report");
  });

  it("#5864: a new task's first message with a linked task comes back to New task's box after 10 minutes on a dead connection, and is there once after iOS ends the app", async () => {
    const chat = await engineChat([]);
    const storage = memoryStorage();
    const drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    linking(chat.me.client);
    const drawn = await drawOn(chat, { newTask: true }, drafts);
    const where = draftKey(chat.me.client.state.connection, "new:otto");
    await act(async () => drafts.set(where, "", null, [chat.key]));
    chat.held.hold(() => true);
    goDead(chat, () => true);
    await sendText(drawn, "Start a report");
    await settle(() => creates(chat).length === 1);
    expect((creates(chat)[0]!.payload as { text?: string }).text).toContain("Start a report");
    await act(async () => chat.me.clock.advance(SENDS_ITSELF_MS));
    await settle(() => field(drawn).props.value !== "");
    expect(field(drawn).props.value).toBe("Start a report");
    const { back } = await relaunch(chat, storage, drawn);
    expect(field(back).props.value).toBe("Start a report");
  });
});

describe("a message waiting for the connection on the engine (#5864)", () => {
  /**
   * The connection in use dies but still looks open: what the phone writes reaches nothing, though
   * it is recorded as sent, and nothing comes back.
   */
  function goDead(chat: EngineChat) {
    const { socket, sent } = chat.me.sockets.at(-1)!;
    socket.send = ((data: string) => void sent.push(JSON.parse(data))) as typeof socket.send;
    chat.held.hold(() => true);
    return socket;
  }
  /** A notice's title and the reason under it, in order. */
  const notice = (drawn: Drawn) =>
    one(drawn, "composer-notice")
      .findAll((node) => node.type === ("Text" as never))
      .map(textOf);

  it("#5864: Take back puts its words back in the box once, nothing goes once the phone reconnects, and a relaunch brings no second copy", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const storage = memoryStorage();
    const drawn = await drawOn(chat, {}, createDrafts(storage, chat.me.client.store));
    const dead = goDead(chat);
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    chat.held.drop();
    dead.terminate();
    await settle(() => outboxOf(chat)[0]?.carried === "waiting");
    expect(texts(drawn, "outgoing-caption")).toEqual([OUTBOX_WORDS.reconnect]);
    expect(texts(drawn, "outgoing-cancelQueued")).toEqual(["Take back"]);
    await press(one(drawn, "outgoing-cancelQueued"));
    await settle(() => outboxOf(chat).length === 0);
    expect(field(drawn).props.value).toBe("Check the disk");
    // Without a connection nobody can say whether it arrived.
    expect(notice(drawn)).toEqual(["Couldn't confirm this message.", BACK.unsure]);
    await act(() => chat.held.release());
    await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
    await settle(() => chat.me.client.state.connection.status === "connected");
    await act(() => sleep(50));
    expect(sentOn(chat)).toEqual(["Check the disk"]);
    expect(yours(drawn)).toEqual([]);
    expect(field(drawn).props.value).toBe("Check the disk");
    // iOS ends the app: the next launch has the words once, as a draft.
    const kept = memoryStorage(Object.fromEntries(storage.data));
    await act(async () => drawn.renderer.unmount());
    const next = await peer(chat.address);
    await connected(next.client);
    await next.apply({ type: "openSession", key: chat.key });
    await settle(() => next.client.state.transcripts[chat.key]?.status === "ready");
    const drafts = createDrafts(kept, next.client.store);
    const commands: BridgeCommand[] = [];
    const runtime = chat.runtime({
      client: next.client,
      send: (command: BridgeCommand) => {
        commands.push(command);
        return next.session.apply(command);
      },
      drafts,
    } as never);
    const back = await draw(next.client, { live: chat.key }, drafts, { runtime, commands });
    await act(() => drafts.ready);
    expect(field(back).props.value).toBe("Check the disk");
    expect(all(back, "composer-returned")).toHaveLength(0);
  });

  it("#5864: Message taken back is a plain note with no error buzz, as the person chose it", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const drawn = await drawOn(chat);
    // Only the message gets lost: the engine is there, and says that it hasn't got it.
    const { socket, sent } = chat.me.sockets.at(-1)!;
    const write = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      if (frame.kind === "message.send") sent.push(frame);
      else write(data);
    }) as typeof socket.send;
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    vi.mocked(notificationAsync).mockClear();
    // Its row offers Take back only while it waits: this is a press as the connection comes back.
    const messageId = outboxOf(chat)[0]!.id;
    await act(() => chat.session.apply({ type: "cancelQueued", key: chat.key, messageId }));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(notice(drawn)).toEqual(["Message taken back."]);
    expect(one(drawn, "composer-notice").props.style.backgroundColor).toBe(LIGHT["bg-inset"]);
    expect(all(drawn, "notice-dismiss")).toHaveLength(1);
    expect(notificationAsync).not.toHaveBeenCalled();
  });

  it("#5864: a send that comes back unsure says Couldn't confirm this message, above why", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["Checked."] }]]);
    const drawn = await drawOn(chat);
    goDead(chat);
    await sendText(drawn, "Check the disk");
    await settle(() => outboxOf(chat).length === 1);
    vi.mocked(notificationAsync).mockClear();
    await act(async () => chat.me.clock.advance(SENDS_ITSELF_MS));
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(notice(drawn)).toEqual(["Couldn't confirm this message.", BACK.unsure]);
    expect(one(drawn, "composer-notice").props.style.backgroundColor).toBe(LIGHT["danger-soft"]);
    expect(notificationAsync).toHaveBeenCalledExactlyOnceWith("error");
    expect(field(drawn).props.value).toBe("Check the disk");
  });

  it("#5894: an empty chat on the engine waits for its machine by name, with the line under it", async () => {
    const chat = await engineChat([]);
    const drawn = await drawOn(chat);
    chat.held.hold(() => true);
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => chat.me.client.state.connection.status !== "connected");
    expect(
      one(drawn, "chat-empty")
        .findAll((node) => node.type === ("Text" as never))
        .map(textOf),
    ).toEqual([
      "Waiting for your computer",
      "This conversation loads when the connection returns.",
    ]);
  });
});
