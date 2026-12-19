// Writing and sending on iPhone (#54, #56), rendered: the real chat and new task screens over a
// real engine in this process (fixtures/engine-chat.ts), as the app draws them. React Native's
// components are host elements that keep their props; the parts that draw files, markdown,
// avatars and the strip are left out. Some checks stay on core's in-memory gateway: on the engine,
// Send waits for the engine's answer before it scrolls, focuses, announces or takes the next
// press; a chat that is reconnecting there draws no composer; and the engine's session takes a
// message past core's size limit. Every name and text is invented.

import {
  AttachmentStore,
  createBridgeSession,
  MAX_ERROR_JSON_CHARS,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type OutgoingMessage,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  grantingGateway,
  KEY,
  openTask,
  sentTexts,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { Avatar } from "../src/components/Avatar.tsx";
import { NavBarScreen, type NavBarScreenValue } from "../src/components/NavBar.tsx";
import { Outgoing } from "../src/components/Outgoing.tsx";
import { fieldMaxHeight } from "../src/presentation/composer.ts";
import { OUTBOX_WORDS, outgoingRow } from "../src/presentation/outbox.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor, type BubbleChoice, S } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import { connected, peer } from "../../../packages/engine-client/test/engine.ts";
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
  /** Each value the field was drawn with, render by render. */
  values: [] as Array<string | undefined>,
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => vi.unstubAllGlobals());

/** The app's runtime over a client: its bridge session, its scrubbing, and drafts. */
function runtimeOf(
  client: ClawtrateClient,
  drafts: Drafts,
  refuse?: (command: BridgeCommand) => Error | null,
) {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = refuse?.(command);
      return refused ? Promise.reject(refused) : session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    // Where each task history shown was read, as the app's runtime keeps it.
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
    pickers: { pasted: () => () => {} },
  } as unknown as Runtime;
  return { runtime, commands };
}

/** The scroll view's and the field's native parts: what the chat asks of them. */
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const input = { focus: vi.fn() };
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
  /** A task just created here: the chat opens with the field focused. */
  autoFocus?: boolean;
  newTask?: boolean;
  /** New task's Back with its menu of other tasks. */
  backMenu?: boolean;
  /** The screen's system navigation bar, which New task and a chat set. */
  bar?: NavBarScreenValue;
  onProfile?: () => void;
  onTasks?: () => void;
  dark?: boolean;
  bubbles?: BubbleChoice;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** A command the runtime refuses, as the app's would with this error. */
  refuse?: (command: BridgeCommand) => Error | null;
  /** The task of this key as the client lists it now, in place of `TASK`. */
  live?: string;
};

/** The chat of a task (or a new task's), drawn from the client's state as it changes. */
async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  drafts: Drafts = createDrafts(memoryStorage(), client.store),
  made: { runtime: Runtime; commands: BridgeCommand[] } = runtimeOf(client, drafts, screen.refuse),
): Promise<Drawn> {
  const { runtime, commands } = made;
  const created: string[] = [];
  const backs: number[] = [];
  function Live({
    task,
    newTask,
    backMenu,
    autoFocus,
    state: shape,
    live: key,
    onProfile,
    onTasks,
  }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, {
          state,
          bot: BOT,
          choices: state.connection.engine ? state.bots : undefined,
          ...(backMenu && { backMenu: { menu: { offer: 1, rows: [] }, choose: () => {} } }),
          onBack: () => void backs.push(1),
          onCreated: (key: string) => void created.push(key),
        })
      : createElement(Chat, {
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
          createElement(Live, each),
        ),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), { createNodeMock });
  });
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

/** A gateway's history row for a message this client sent under `key`. */
const userRow = (text: string, key: string, seq: number) => ({
  role: "user",
  content: text,
  timestamp: 1_800_000_000_000 + seq,
  __openclaw: { id: `u-${seq}`, idempotencyKey: key, seq },
});

/** History holds every message the gateway took, as a real gateway's does. */
function keepsWhatItTook(gateway: FakeGateway) {
  gateway.handlers["chat.history"] = () => ({
    messages: (
      gateway.calls("chat.send") as Array<{ message: string; idempotencyKey: string }>
    ).map((sent, index) => userRow(sent.message, sent.idempotencyKey, index + 1)),
    hasMore: false,
  });
}

describe("the composer at the foot of a task's chat (F-068)", () => {
  it("typing never moves the conversation; sending goes to the end, keeps the focus in the field and is announced", async () => {
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    input.focus.mockClear();
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client);
    for (const text of ["W", "Wh", "Where", "Where is it?"]) await type(drawn, text);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    await press(one(drawn, "send"));
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: true });
    expect(input.focus).toHaveBeenCalled();
    expect(native.focused).toEqual([input]);
    // Sent only once the gateway has it: until then, Sending (#4). The run's start is the
    // status line's to say.
    expect(native.announced).toEqual(["Otto is working", "Sending"]);
    expect(field(drawn).props.value).toBe("");
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(native.announced).toEqual(["Otto is working", "Sending", "Sent"]);
    client.stop();
  });

  it("opens at the end and keeps a reader there as what comes in grows the chat; one who moved up stays where they are", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    // The list does the keeping: at the end, it follows what comes in; elsewhere, it holds the
    // rows in view as rows come or grow above or below them.
    expect(one(drawn, "transcript").props).toMatchObject({
      initialScrollAtEnd: true,
      maintainScrollAtEnd: true,
      maintainVisibleContentPosition: true,
    });
    await act(async () => one(drawn, "transcript").props.onScrollBeginDrag());
    scroll.scrollToEnd.mockClear();
    await sendText(drawn, "Check the disk");
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: true });
    client.stop();
  });
});

describe("sending (F-075, F-106, F-287)", () => {
  it("F-064: saved and newly accepted messages use the selected fill and text, while a waiting message keeps its delivery style", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({ messages: [userRow("Earlier note", "first", 1)] });
    const { client, transcript } = await openTask({ gateway });
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client, { bubbles: "neutral" });
    try {
      const colors = (id: string, fill: string, ink: string) => {
        const bubble = one(drawn, id);
        // A held bubble's look is its menu's, which lifts it whole as the menu's preview.
        const held = bubble.parent!.props.testID === "held-menu";
        expect((held ? bubble.parent! : bubble).props.style).toMatchObject({
          backgroundColor: fill,
          borderRadius: S["radius-lg"],
          maxWidth: "78%",
        });
        expect(bubble.find((node) => (node.type as string) === "Text").props.style[0].color).toBe(
          ink,
        );
      };
      await sendText(drawn, "Another note");
      colors("outgoing-waiting", LIGHT["bg-bubble"], LIGHT.text);
      answer.resolve({ runId: "run-bubbles", status: "started" });
      await settle(() => transcript().outbox[0]?.status === "sent");
      for (const dark of [false, true]) {
        const c = dark ? DARK : LIGHT;
        for (const bubbles of ["neutral", "accent"] as const) {
          await drawn.update({ dark, bubbles });
          const fill = c[bubbles === "neutral" ? "bg-inverse" : "bubble-user"];
          const ink = c[bubbles === "neutral" ? "text-inverse" : "bubble-user-text"];
          colors("outgoing-accepted", fill, ink);
          colors("turn-user", fill, ink);
          expect(one(drawn, "outgoing").props.style.alignItems).toBe("flex-end");
          expect(one(drawn, "turn-user").parent!.props.style.alignSelf).toBe("flex-end");
        }
      }
    } finally {
      await act(async () => drawn.renderer.unmount());
      client.stop();
    }
  });

  it("VoiceOver and the row follow the message's own state: Sends when reconnected offline, Failed to send when refused, Sent only once accepted", async () => {
    const { client, gateway, transcript } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    await sendText(drawn, "While you were away");
    native.announced = native.announced.filter((words) => words !== "Otto is working");
    expect(native.announced).toEqual(["Sends when reconnected"]);
    expect(one(drawn, "outgoing-waiting").props.accessibilityLabel).toBe(
      "While you were away, Sends when reconnected",
    );
    await act(() => sleep(30));
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(native.announced).toEqual(["Sends when reconnected"]);
    gateway.refuseConnections = false;
    await settle(() => sentTexts(gateway).length === 1 && transcript().outbox.length === 0);
    // Back online it may be Sending a moment; Sent comes once, last.
    expect(native.announced).toEqual([
      "Sends when reconnected",
      ...native.announced.slice(1, -1).map(() => "Sending"),
      "Sent",
    ]);
    // Refused by the gateway: never Sent.
    const accepted = gateway.handlers["chat.history"]!(null);
    // A rejected request never appears in history if the client rereads after the refusal.
    gateway.handlers["chat.history"] = () => accepted;
    native.announced = [];
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "Budget exhausted" });
    };
    await sendText(drawn, "Try this");
    await settle(() => gateway.calls("chat.send").length === 2);
    expect(gateway.handlers["chat.history"]!(null)).toEqual(accepted);
    await settle(() => transcript().outbox[0]?.status === "failed");
    // The run it would have started ended as the desktop says it (`lifecycleWords`).
    expect(native.announced).toEqual([
      "Otto is working",
      "Sending",
      "Failed to send",
      "Otto couldn't finish",
    ]);
    expect(one(drawn, "outgoing-waiting").props.accessibilityLabel).toBe(
      "Try this, Failed to send",
    );
    client.stop();
  });

  it("F-106: several quick sends all go, once each, in the order sent", async () => {
    const { client, gateway } = await openTask();
    // A steer reads history again: it holds what the gateway took.
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    for (const text of ["one", "two", "three"]) await sendText(drawn, text);
    expect(yours(drawn).map((row) => row.split(": ")[1])).toEqual(["one", "two", "three"]);
    await settle(() => sentTexts(gateway).length === 3);
    await sleep(30);
    expect(sentTexts(gateway)).toEqual(["one", "two", "three"]);
    const keys = gateway
      .calls("chat.send")
      .map((p) => (p as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(3);
    client.stop();
  });

  it("F-287: written offline, it is marked to send after reconnect and sent exactly once when the connection returns", async () => {
    const { client, gateway, transcript } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    // The composer keeps its place, in its offline form.
    expect(field(drawn).props.placeholder).toBe("Offline. Messages send when you reconnect.");
    await sendText(drawn, "While you were away");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sends when reconnected"]);
    expect(gateway.calls("chat.send")).toEqual([]);
    gateway.refuseConnections = false;
    await settle(() => sentTexts(gateway).length === 1 && transcript().outbox.length === 0);
    await act(() => sleep(60));
    expect(sentTexts(gateway)).toEqual(["While you were away"]);
    expect(yours(drawn)).toEqual(["turn-user: While you were away"]);
    expect(texts(drawn, "outgoing-caption")).toEqual([]);
    expect(field(drawn).props.placeholder).toBe("Ask Otto");
    client.stop();
  });

  it("words core refuses to send come back to the field, ahead of anything typed since, with why", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const long = "word ".repeat(7_000);
    await sendText(drawn, long);
    expect(field(drawn).props.value).toBe(long);
    expect(texts(drawn, "composer-notice")).toEqual([
      "Couldn't send this message.The message is too long.",
    ]);
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(yours(drawn)).toEqual([]);
    client.stop();
  });

  it("a message sent while the bot works goes into the run as a steer, and says so", async () => {
    const { client, gateway, transcript } = await openTask();
    // Each accepted send reads history 150 ms later; this fake's empty history would end the run
    // and leave both messages unconfirmed (#2609). Held, the caption is the one before that read.
    gateway.handlers["chat.history"] = () => deferred<unknown>().promise;
    const drawn = await draw(client);
    await sendText(drawn, "Start");
    await settle(() => transcript().outbox[0]?.status === "sent");
    await sendText(drawn, "Also check the logs");
    await settle(() => transcript().outbox[1]?.status === "sent");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Steer requested"]);
    client.stop();
  });
});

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
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("light") },
          createElement(Outgoing, { row: outgoingRow(unconfirmed, true), onAction: () => {} }),
        ),
      );
    });
    const bubble = renderer.root.find((node) => node.props.testID === "outgoing-accepted");
    expect(bubble.props.accessibilityLabel).toBe(
      `Check the disk, Sent. ${OUTBOX_WORDS.unconfirmed}`,
    );
    renderer.unmount();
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
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("light") },
          createElement(Outgoing, { row: outgoingRow(steer, true), onAction: () => {} }),
        ),
      );
    });
    const caption = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "outgoing-caption",
    );
    expect(caption.props.accessibilityElementsHidden).toBe(false);
    expect(caption.children.join("")).toBe(`Sent. ${OUTBOX_WORDS.steerAsked}`);
    renderer.unmount();
  });
});

describe("Stop (F-097)", () => {
  it("is beside Send while a run this device can stop goes on; pressed, it says Stopping at once, and the run's end shows as core says", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "stop")).toHaveLength(0);
    // The run goes on until the gateway says how it ended, and a history read meanwhile says so:
    // one that said nothing runs would settle the Stop as stopped before the gateway's word.
    let running = true;
    gateway.handlers["chat.history"] = () => ({
      messages: [],
      hasMore: false,
      sessionInfo: { hasActiveRun: running },
    });
    await sendText(drawn, "Take your time");
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(buttons(drawn, "Stop Otto")).toHaveLength(1);
    // Beside Send, before it, as the desktop places it.
    await type(drawn, "more");
    const bar = one(drawn, "composer");
    const order = bar.findAll(
      (node) => typeof node.type === "string" && ["stop", "send"].includes(node.props.testID),
    );
    expect(order.map((node) => node.props.testID)).toEqual(["stop", "send"]);
    await type(drawn, "");
    await press(one(drawn, "stop"));
    expect(texts(drawn, "stopping")).toEqual(["Stopping…"]);
    expect(all(drawn, "stop")).toHaveLength(0);
    // "Stopping" once: the run's own lifecycle says it, as core has it stopping.
    expect(native.announced).toEqual(["Otto is working", "Sending", "Sent", "Stopping"]);
    await settle(() => gateway.calls("chat.abort").length === 1);
    const { runId } = gateway.calls("chat.abort")[0] as { runId: string };
    running = false;
    gateway.emit("chat", { runId, sessionKey: KEY, seq: 2, state: "aborted", stopReason: "rpc" });
    await settle(() => transcript().runs.at(-1)?.state === "stopped");
    expect(all(drawn, "stopping")).toHaveLength(0);
    expect(texts(drawn, "stop-note")).toEqual([
      expect.stringMatching(/^Stopped( after .+)?\. Completed actions are not undone\.$/),
    ]);
    client.stop();
  });

  it("typed as Stop now during a run, it stops and is not sent as words", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    // The run goes on: a history read while it stops says so, as in the case above.
    gateway.handlers["chat.history"] = () => ({
      messages: [],
      hasMore: false,
      sessionInfo: { hasActiveRun: true },
    });
    await sendText(drawn, "Take your time");
    await settle(() => transcript().outbox[0]?.status === "sent");
    await sendText(drawn, "Stop now");
    expect(texts(drawn, "stopping")).toEqual(["Stopping…"]);
    await settle(() => gateway.calls("chat.abort").length === 1);
    expect(sentTexts(gateway)).toEqual(["Take your time"]);
    client.stop();
  });
});

describe("a new task (F-282)", () => {
  it("once created, its chat says Sent when the gateway has its first message", async () => {
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    client.sendMessage(KEY, "Start a report");
    const drawn = await draw(client, { autoFocus: true });
    expect(native.announced).toEqual([]);
    expect(field(drawn).props.autoFocus).toBe(true);
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(native.announced).toEqual(["Sent"]);
    client.stop();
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
    chat.me.client as unknown as ClawtrateClient,
    { live: chat.key, ...screen },
    drafts,
    engineRuntimeOf(chat, drafts, screen.refuse),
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
      backgroundColor: LIGHT["bg-raised"],
      borderColor: LIGHT["border-strong"],
    });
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
    expect(one(drawn, "composer").props.style.backgroundColor).toBe(DARK["bg-raised"]);
    expect(one(drawn, "send").props.style({ pressed: false }).backgroundColor).toBe(
      DARK["bg-inverse"],
    );
  });
});

describe("sending on the engine (F-106)", () => {
  it("F-106: the message shows at once from core's outbox, then once as the engine's record holds it", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["It is 91% full."] }]]);
    const drawn = await drawOn(chat);
    chat.held.hold();
    await sendText(drawn, "Check the disk");
    // At once, before the engine answers: in the raised fill.
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await settle(() => sentOn(chat).length === 1);
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await act(() => chat.held.release());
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
    drawn.renderer.unmount();
    // Another task has its own.
    drawn = await drawOn(chat, { live: other }, drafts);
    expect(field(drawn).props.value).toBe("");
    await type(drawn, "About the backups");
    drawn.renderer.unmount();
    // The same task on another engine has none.
    drawn = await drawOn(chat, { state: named("another-engine") }, drafts);
    expect(field(drawn).props.value).toBe("");
    drawn.renderer.unmount();
    drawn = await drawOn(chat, {}, drafts);
    expect(field(drawn).props.value).toBe("Half a thought");
    drawn.renderer.unmount();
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
    drawn.renderer.unmount();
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
    const back = await draw(next.client as unknown as ClawtrateClient, { live: chat.key }, drafts, {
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
});

describe("a new task on the engine (F-282)", () => {
  it("F-708: the bot picker has a 44-point touch target at normal text size", async () => {
    const drawn = await drawOn(await engineChat([]), { newTask: true });
    const picker = one(drawn, "new-task-bot");
    const height = S["avatar-pill"] + 2 * picker.props.style.paddingVertical;
    expect(height + 2 * picker.props.hitSlop).toBeGreaterThanOrEqual(44);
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
});

describe("a chat under the system's navigation bar", () => {
  it("#3490: under the system's navigation bar a chat is titled with the bot's pill, which opens its profile, and More is the bar's menu of the chat's rows", async () => {
    const { client } = await openTask();
    const setOptions = vi.fn();
    let held: (() => void) | null = null;
    const holdBack = vi.fn((back: (() => void) | null) => void (held = back));
    const onProfile = vi.fn();
    const onTasks = vi.fn();
    const drawn = await draw(client, { bar: { setOptions, holdBack }, onProfile, onTasks });
    const bar = () => setOptions.mock.lastCall![0];
    // Back is the system's, titled with the page beneath; the chat's name is Back's above it.
    expect(bar()).toMatchObject({ title: "Disk space", headerBackTitle: "" });
    expect(held).toBeNull();
    let title!: ReactTestRenderer;
    await act(async () => {
      title = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtimeOf(client, createDrafts(memoryStorage(), client.store)).runtime },
          createElement(ThemeContext.Provider, { value: themeFor("light") }, bar().headerTitle()),
        ),
      );
    });
    const pill = title.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "title-pill",
    );
    expect(pill.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "Otto",
      accessibilityHint: "Opens bot profile",
    });
    await press(pill);
    expect(onProfile).toHaveBeenCalledTimes(1);
    const [more] = bar().unstable_headerRightItems();
    expect(more).toMatchObject({ type: "menu", label: "More chat actions" });
    const rows = more.menu.items as { label: string; onPress: () => void }[];
    expect(rows.map((row) => row.label)).toEqual(["Other tasks (1)", "Task details"]);
    await act(async () => rows[0]!.onPress());
    expect(onTasks).toHaveBeenCalledTimes(1);

    // Task info takes the bar: its title, and a Back that closes it to the chat.
    await act(async () => rows[1]!.onPress());
    expect(one(drawn, "task-info")).toBeDefined();
    expect(bar()).toMatchObject({ title: "Disk space", headerBackTitle: "Disk space" });
    expect(bar().unstable_headerRightItems()).toEqual([]);
    expect(typeof bar().headerTitle).toBe("string");
    await act(async () => held!());
    expect(all(drawn, "task-info")).toEqual([]);
    expect(held).toBeNull();
    expect(bar()).toMatchObject({ title: "Disk space", headerBackTitle: "" });
    expect(typeof bar().headerTitle).toBe("function");
    client.stop();
  });

  it("#3490: under the system's navigation bar an empty chat keeps its large face and its task line in the page, below the bar", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { bar: { setOptions: vi.fn(), holdBack: vi.fn() } });
    // Back, the pill and More are the bar's.
    for (const id of ["back", "chat-more", "title-pill"]) expect(all(drawn, id), id).toEqual([]);
    const header = one(drawn, "chat-header-overlay");
    const face = header.find(
      (node) => typeof node.type === "string" && node.props.testID === "chat-face",
    );
    expect(face.findByType(Avatar).props.size).toBe(76);
    expect(texts(drawn, "task-line")).toEqual(["Disk space"]);
    client.stop();
  });
});
