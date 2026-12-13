// Writing and sending on iPhone (#54, #56), rendered: the real chat and its composer over the
// real core client and bridge session, against the in-memory gateway core's own tests use.
// React Native's components are host elements that keep their props, as in settings.test.ts;
// the parts that draw files, markdown, avatars and the strip are left out. The tests find a
// control as VoiceOver does, by its role and name, or by its test id as the Simulator checks do.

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
  agentEvent,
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
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import { createAttached } from "../src/attached.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { Outgoing } from "../src/components/Outgoing.tsx";
import { COMPOSER_WORDS, fieldMaxHeight } from "../src/presentation/composer.ts";
import { OUTBOX_WORDS, outgoingRow } from "../src/presentation/outbox.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor, type BubbleChoice, S } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";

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
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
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
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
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
const OTHER: Task = { ...TASK, key: "agent:otto:backups", title: "Backups" };

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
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
  dark?: boolean;
  bubbles?: BubbleChoice;
  state?: (state: ClawtrateState) => ClawtrateState;
  /** A command the runtime refuses, as the app's would with this error. */
  refuse?: (command: BridgeCommand) => Error | null;
};

/** The chat of a task (or a new task's), drawn from the client's state as it changes. */
async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  drafts: Drafts = createDrafts(memoryStorage(), client.store),
): Promise<Drawn> {
  const { runtime, commands } = runtimeOf(client, drafts, screen.refuse);
  const created: string[] = [];
  const backs: number[] = [];
  function Live({ task, newTask, autoFocus, state: shape }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, {
          state,
          bot: BOT,
          onBack: () => void backs.push(1),
          onCreated: (key: string) => void created.push(key),
        })
      : createElement(Chat, {
          state,
          bot: BOT,
          task: task ?? TASK,
          now: 0,
          onBack: () => {},
          onRead: () => {},
          autoFocus: autoFocus ?? false,
        });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light", each.bubbles) },
        createElement(Live, each),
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

/** Everything drawn that a person can read or hear: text and accessible names. */
function shownWords(drawn: Drawn): string {
  const labels = drawn.renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  return [textOf(drawn.renderer.root), ...labels].join("\n");
}

describe("the composer at the foot of a task's chat (F-068)", () => {
  it("is the rounded bar with Ask Otto, multi-line, growing to a limit, with the Send arrow once there is text", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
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
    client.stop();
  });

  it("Return adds a line, from the screen's keyboard or a hardware one: it never sends", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    expect(field(drawn).props).toMatchObject({ multiline: true, submitBehavior: "newline" });
    expect(field(drawn).props.onSubmitEditing).toBeUndefined();
    await type(drawn, "first line\nsecond line");
    expect(field(drawn).props.value).toBe("first line\nsecond line");
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("at the largest text size the field grows to under a third of the window, and the controls keep 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const most = field(drawn).props.style.maxHeight as number;
    expect(most).toBe(fieldMaxHeight(3.12, 844));
    expect(most).toBeLessThanOrEqual(844 * 0.3);
    // Still at least a line of the largest text.
    expect(most).toBeGreaterThanOrEqual(24 * 3.12);
    gateway.emit("agent", {
      runId: "run-x",
      seq: 1,
      stream: "lifecycle",
      ts: 1,
      sessionKey: KEY,
      data: { phase: "start" },
    });
    await settle(() => client.state.transcripts[KEY]!.runs.length === 1);
    await type(drawn, "Stop when you can");
    for (const id of ["send", "stop"]) {
      const control = one(drawn, id);
      const box = control.props.style({ pressed: false });
      expect(box.width + 2 * (control.props.hitSlop as number), id).toBeGreaterThanOrEqual(44);
    }
    client.stop();
  });

  it("in dark, the bar and Send take the dark palette", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { dark: true });
    await type(drawn, "Hello");
    expect(one(drawn, "composer").props.style.backgroundColor).toBe(DARK["bg-raised"]);
    expect(one(drawn, "send").props.style({ pressed: false }).backgroundColor).toBe(
      DARK["bg-inverse"],
    );
    client.stop();
  });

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

  it("what comes in while the chat still goes to the end is followed; a drag, or a chat left elsewhere, isn't", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    const view = () => one(drawn, "transcript").props;
    const at = (y: number, height: number) =>
      act(async () =>
        view().onScroll({
          nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { width: 390, height },
            layoutMeasurement: { width: 390, height: 500 },
          },
        }),
      );
    const grow = (height: number) => act(async () => view().onContentSizeChange(390, height));
    await act(async () =>
      view().onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 500 } } }),
    );
    await grow(3_000);
    // The chat opened at its end; the reader drags back to the top.
    await act(async () => view().onScrollBeginDrag());
    await at(0, 3_000);
    scroll.scrollToEnd.mockClear();
    // Not at the end: nothing is followed.
    await grow(3_050);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    await sendText(drawn, "Check the disk");
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: true });
    // On its way there, the message and then the bot's card come in: the chat goes to the new end.
    await at(1_200, 3_050);
    scroll.scrollToEnd.mockClear();
    await grow(3_150);
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    await at(2_400, 3_150);
    scroll.scrollToEnd.mockClear();
    await grow(3_400);
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    // Once there, a chat that goes elsewhere, as VoiceOver's scroll takes it, is followed no more.
    await at(2_900, 3_400);
    // There, what comes in is followed also when a scroll event brings its height first.
    await sendText(drawn, "And the logs");
    await at(2_900, 3_700);
    await at(2_950, 3_700);
    scroll.scrollToEnd.mockClear();
    await grow(3_700);
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    await at(3_200, 3_700);
    // Dragged up a point at a time past the near-end margin, the chat has left the end as one
    // move takes it: what comes in then stays below.
    await act(async () => view().onScrollBeginDrag());
    for (let y = 3_199; y >= 3_100; y -= 1) await at(y, 3_700);
    scroll.scrollToEnd.mockClear();
    await grow(3_750);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    const left = async (y: number, height: number) => {
      await at(y, height);
      scroll.scrollToEnd.mockClear();
      await grow(height + 100);
      expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    };
    await left(1_000, 3_700);
    // Nor on the way there, once the reader drags it, or it has come to rest short of the end.
    await sendText(drawn, "And the backups");
    await at(1_500, 3_800);
    await act(async () => view().onScrollBeginDrag());
    // At once: what comes in before the drag's first scroll event moves nothing.
    scroll.scrollToEnd.mockClear();
    await grow(3_850);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    await left(1_400, 3_850);
    await sendText(drawn, "And the rest");
    await at(1_500, 3_950);
    await act(async () => view().onMomentumScrollEnd());
    await left(1_400, 3_950);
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
        expect(bubble.props.style).toMatchObject({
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
          expect(one(drawn, "turn-user").props.style.alignSelf).toBe("flex-end");
        }
      }
    } finally {
      await act(async () => drawn.renderer.unmount());
      client.stop();
    }
  });

  it("F-106: the message shows at once from core's outbox, then in your colour, then as history holds it, exactly once", async () => {
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client);
    await sendText(drawn, "Check the disk");
    // At once, before the gateway answers: in the raised fill.
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(yours(drawn)).toEqual(["outgoing-accepted: Check the disk"]);
    expect(sentTexts(gateway)).toEqual(["Check the disk"]);
    // History holds it once the run ends: history's row stands in its place.
    const id = transcript().outbox[0]!.id;
    gateway.handlers["chat.history"] = () => ({
      messages: [
        userRow("Check the disk", id, 1),
        {
          role: "assistant",
          content: [{ type: "text", text: "It is 91% full." }],
          __openclaw: { id: "a-1", seq: 2 },
        },
      ],
      hasMore: false,
    });
    const run = transcript().runs.at(-1)!.id;
    gateway.emit("chat", { runId: run, sessionKey: KEY, seq: 2, state: "final" });
    await settle(() => transcript().outbox.length === 0);
    expect(yours(drawn)).toEqual(["turn-user: Check the disk"]);
    client.stop();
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
    native.announced = [];
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "Budget exhausted" });
    };
    await sendText(drawn, "Try this");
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

  it("#952: your message, the bot's live reply and history's rows each show once, before and after a read that holds the reply", async () => {
    const { client, gateway, transcript } = await openTask();
    // The gateway's run of a message is named by the message's key.
    gateway.handlers["chat.send"] = (params) => ({
      runId: (params as { idempotencyKey: string }).idempotencyKey,
      status: "started",
    });
    const drawn = await draw(client);
    const answer = "That file does not exist, so I will carry on without it.";
    /** How many bubbles of the bot say this. */
    const replies = () =>
      drawn.renderer.root.findAll(
        (node) => String(node.type) === "Markdown" && node.props.text === answer,
      ).length;
    await sendText(drawn, "Look for my old notes.");
    await settle(() => transcript().outbox[0]?.status === "sent");
    const id = transcript().outbox[0]!.id;
    gateway.emit("agent", agentEvent(id, 1, "lifecycle", { phase: "start", startedAt: 1_001 }));
    gateway.emit(
      "agent",
      agentEvent(id, 2, "assistant", { text: answer, delta: answer, itemId: "s:0" }),
    );
    await settle(() => transcript().runs[0]?.text === answer);
    expect(yours(drawn)).toEqual(["outgoing-accepted: Look for my old notes."]);
    expect(replies()).toBe(1);
    // History holds both while the run goes on: history's row of yours, the live reply, once each.
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "user",
          content: "Look for my old notes.",
          idempotencyKey: `${id}:user`,
          __openclaw: { id: "u-1", seq: 1, idempotencyKey: `${id}:user` },
        },
        {
          role: "assistant",
          content: [{ type: "text", text: answer }],
          __openclaw: { id: "a-2", seq: 2, runId: id },
        },
      ],
      inFlightRun: { runId: id },
    });
    gateway.emit("session.message", { sessionKey: KEY });
    await settle(() => transcript().items.length === 2 && transcript().outbox.length === 0);
    expect(yours(drawn)).toEqual(["turn-user: Look for my old notes."]);
    expect(replies()).toBe(1);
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

  it("F-075: a refused send says Failed to send and why in the gateway's words, scrubbed, with Resend and Delete", async () => {
    const { client, gateway, transcript } = await openTask();
    let refuse = true;
    const accept = gateway.handlers["chat.send"]!;
    gateway.handlers["chat.send"] = (params) => {
      if (refuse)
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: `Budget exhausted for ${SECRET}`,
        });
      return accept(params);
    };
    const drawn = await draw(client);
    await sendText(drawn, "Try this");
    await settle(() => transcript().outbox[0]?.status === "failed");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Failed to send"]);
    expect(one(drawn, "outgoing-caption").props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: LIGHT.danger })]),
    );
    expect(texts(drawn, "outgoing-reason")).toEqual([`Budget exhausted for ${REDACTED}`]);
    expect(shownWords(drawn)).not.toContain(SECRET);
    expect(buttons(drawn, "Resend")).toHaveLength(1);
    expect(buttons(drawn, "Delete")).toHaveLength(1);
    // Resend goes again under the same key, so the gateway delivers it at most once.
    const id = transcript().outbox[0]!.id;
    refuse = false;
    await press(buttons(drawn, "Resend")[0]!);
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(
      gateway.calls("chat.send").map((p) => (p as { idempotencyKey: string }).idempotencyKey),
    ).toEqual([id, id]);
    expect(texts(drawn, "outgoing-caption")).toEqual([]);
    // Delete takes a failed one away.
    refuse = true;
    await sendText(drawn, "And this");
    await settle(() => transcript().outbox.some((m) => m.status === "failed"));
    await press(buttons(drawn, "Delete")[0]!);
    expect(transcript().outbox.map((m) => m.text)).toEqual(["Try this"]);
    expect(yours(drawn)).toEqual(["outgoing-accepted: Try this"]);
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
    const { client, transcript } = await openTask();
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

describe("drafts (F-073)", () => {
  /** The state with the gateway named as `gatewayId`, or not yet named. */
  const named =
    (gatewayId: string | null) =>
    (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId },
    });

  it("are kept per task and per gateway, over a launch, and cleared once the gateway has the message", async () => {
    const { client, transcript } = await openTask();
    client.openSession(OTHER.key);
    const storage = memoryStorage();
    let drafts = createDrafts(storage, client.store);
    let drawn = await draw(client, {}, drafts);
    await type(drawn, "Half a thought");
    drawn.renderer.unmount();
    // Another task has its own.
    drawn = await draw(client, { task: OTHER }, drafts);
    expect(field(drawn).props.value).toBe("");
    await type(drawn, "About the backups");
    drawn.renderer.unmount();
    // The same task on another gateway has none.
    drawn = await draw(client, { state: named("another-gateway") }, drafts);
    expect(field(drawn).props.value).toBe("");
    drawn.renderer.unmount();
    drawn = await draw(client, {}, drafts);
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
    drawn = await draw(client, {}, drafts);
    expect(field(drawn).props.value).toBe("");
    read.resolve();
    await act(() => drafts.ready);
    expect(field(drawn).props.value).toBe("Half a thought");
    // Words typed in another task before the read stay as typed: the store's read, held until
    // after the edit, has that task's draft, and it does not replace them.
    const earlyRead = deferred<void>();
    const early = createDrafts(
      {
        ...storage,
        get: async (key) => {
          await earlyRead.promise;
          return storage.get(key);
        },
      },
      client.store,
    );
    const otherDrawn = await draw(client, { task: OTHER }, early);
    await type(otherDrawn, "Typed at once");
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!).drafts).toMatchObject({
      [draftKey(client.state.connection, OTHER.key)]: "About the backups",
    });
    earlyRead.resolve();
    await act(() => early.ready);
    expect(field(otherDrawn).props.value).toBe("Typed at once");
    expect(early.get(draftKey(client.state.connection, OTHER.key))).toBe("Typed at once");
    otherDrawn.renderer.unmount();
    // Sent, it leaves the field at once, and the store once the gateway has the message.
    await press(one(drawn, "send"));
    const key = draftKey(client.state.connection, KEY);
    expect(drafts.get(key)).toBe("");
    await settle(() => transcript().outbox[0]?.status === "sent");
    await sleep(10);
    expect(storage.data.get(DRAFTS_KEY)).not.toContain("Half a thought");
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({
      drafts: { [draftKey(client.state.connection, OTHER.key)]: "About the backups" },
      held: [],
      returned: [],
    });
    client.stop();
  });

  it("the field shows the draft of where it is in the same render: the gateway's own, and none kept by address before it names itself", async () => {
    const { client } = await openTask();
    const drafts = createDrafts(memoryStorage(), client.store);
    await drafts.ready;
    const { target, gatewayUrl } = client.state.connection;
    drafts.set(draftKey(client.state.connection, KEY), "Mine");
    drafts.set(draftKey({ gatewayId: "another-gateway", target }, KEY), "Theirs");
    // As drafts were once kept until a gateway named itself: never shown now.
    drafts.set(`${gatewayUrl}|${KEY}`, "By its address");
    const drawn = await draw(client, {}, drafts);
    expect(field(drawn).props.value).toBe("Mine");
    native.values = [];
    await drawn.update({ state: named("another-gateway") });
    // Not one render with the place before's draft, which a keystroke would write here.
    expect(native.values.length).toBeGreaterThan(0);
    expect(new Set(native.values)).toEqual(new Set(["Theirs"]));
    // A connection not yet confirmed (here, after a Connect): its own, none kept by address.
    native.values = [];
    await drawn.update({
      state: (state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: null, target: state.connection.target + 1 },
      }),
    });
    expect(new Set(native.values)).toEqual(new Set([""]));
    await drawn.update({});
    expect(field(drawn).props.value).toBe("Mine");
    client.stop();
  });

  it("words iOS ends the app on before the gateway has them come back to their task's field, never sent by themselves, with a line", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    const storage = memoryStorage();
    const drawn = await draw(client, {}, createDrafts(storage, client.store));
    await sendText(drawn, "Check the disk");
    await type(drawn, "And then");
    expect(field(drawn).props.value).toBe("And then");
    await settle(() => gateway.calls("chat.send").length === 1);
    drawn.renderer.unmount();
    client.stop();
    // The next launch: another client and app over the same store.
    const next = await openTask();
    const drafts = createDrafts(storage, next.client.store);
    const back = await draw(next.client, {}, drafts);
    await act(() => drafts.ready);
    expect(field(back).props.value).toBe("Check the disk\nAnd then");
    expect(texts(back, "composer-returned")).toEqual([
      "This may already have been sent. Look before you send it again.",
    ]);
    await sleep(30);
    expect(next.gateway.calls("chat.send")).toEqual([]);
    // Sent again by the person, it goes once, and the line goes with it.
    await press(one(back, "send"));
    await settle(() => sentTexts(next.gateway).length === 1);
    expect(sentTexts(next.gateway)).toEqual(["Check the disk\nAnd then"]);
    expect(all(back, "composer-returned")).toHaveLength(0);
    next.client.stop();
  });
});

describe("a reconnect, while the gateway says who it is again (F-073)", () => {
  /** Drop the connection and hold the gateway's answer to who it is, as the reconnect asks it. */
  async function reconnecting(client: ClawtrateClient, gateway: FakeGateway) {
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    return (deviceId: string) => named.resolve({ deviceId });
  }
  const sends = (drawn: Drawn) => drawn.commands.filter((c) => c.type === "sendMessage");

  it("the field keeps the gateway's draft, typing goes to it, and the same gateway back moves nothing", async () => {
    const { client, gateway } = await openTask();
    const drafts = createDrafts(memoryStorage(), client.store);
    const drawn = await draw(client, {}, drafts);
    const mine = draftKey(client.state.connection, KEY);
    await type(drawn, "Half a thought");
    native.values = [];
    const answer = await reconnecting(client, gateway);
    expect(native.values.length).toBeGreaterThan(0);
    expect(new Set(native.values)).toEqual(new Set(["Half a thought"]));
    await type(drawn, "Half a thought, and more");
    expect(drafts.get(mine)).toBe("Half a thought, and more");
    answer("gateway-test");
    await settle(() => client.state.connection.gatewayId === "gateway-test");
    expect(field(drawn).props.value).toBe("Half a thought, and more");
    expect(native.values).not.toContain("");
    expect(drafts.get(mine)).toBe("Half a thought, and more");
    client.stop();
  });

  it("another gateway back shows its own draft in the same render, and the first keeps what was typed", async () => {
    const { client, gateway } = await openTask();
    const drafts = createDrafts(memoryStorage(), client.store);
    const { target } = client.state.connection;
    const mine = draftKey(client.state.connection, KEY);
    drafts.set(draftKey({ gatewayId: "gateway-other", target }, KEY), "Theirs");
    const drawn = await draw(client, {}, drafts);
    await type(drawn, "Mine");
    const answer = await reconnecting(client, gateway);
    await type(drawn, "Mine, and more");
    native.values = [];
    answer("gateway-other");
    await settle(() => client.state.connection.gatewayId === "gateway-other");
    expect(field(drawn).props.value).toBe("Theirs");
    // Once the other gateway's draft shows, the first's never comes back to its field.
    const from = native.values.indexOf("Theirs");
    expect(native.values.slice(from).every((value) => value === "Theirs")).toBe(true);
    expect(native.values).not.toContain("");
    expect(drafts.get(mine)).toBe("Mine, and more");
    client.stop();
  });

  it("Send pressed meanwhile waits, and goes once the same gateway is back", async () => {
    const { client, gateway } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    await type(drawn, "Sent while it reconnects");
    const answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    await act(() => sleep(20));
    expect(sends(drawn)).toEqual([]);
    expect(field(drawn).props.value).toBe("Sent while it reconnects");
    answer("gateway-test");
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["Sent while it reconnects"]);
    expect(field(drawn).props.value).toBe("");
    client.stop();
  });

  it("Send pressed meanwhile never puts the words on another gateway that answers: they stay with the first", async () => {
    const { client, gateway } = await openTask();
    const drafts = createDrafts(memoryStorage(), client.store);
    const { target } = client.state.connection;
    // The other gateway's own draft is not sent either: Send was pressed for the first's words.
    drafts.set(draftKey({ gatewayId: "gateway-other", target }, KEY), "Theirs");
    const drawn = await draw(client, {}, drafts);
    const mine = draftKey(client.state.connection, KEY);
    await type(drawn, "For the first gateway");
    const answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    answer("gateway-other");
    await settle(() => client.state.connection.gatewayId === "gateway-other");
    await act(() => sleep(50));
    expect(sends(drawn)).toEqual([]);
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(field(drawn).props.value).toBe("Theirs");
    expect(drafts.get(mine)).toBe("For the first gateway");
    client.stop();
  });
});

describe("where Send goes: the gateway the screen was opened on", () => {
  async function reconnecting(client: ClawtrateClient, gateway: FakeGateway) {
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    return async (deviceId: string) => {
      named.resolve({ deviceId });
      await settle(() => client.state.connection.gatewayId === deviceId);
      await act(() => sleep(30));
    };
  }
  const sends = (drawn: Drawn) => drawn.commands.filter((c) => c.type === "sendMessage");

  it("another gateway named at its address gets nothing from it: Send says so, and Resend gives way while Delete stays", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "Busy" });
    };
    const drawn = await draw(client);
    await sendText(drawn, "Refused");
    await settle(() => transcript().outbox[0]?.status === "failed");
    expect(buttons(drawn, "Resend")).toHaveLength(1);
    const answer = await reconnecting(client, gateway);
    await answer("gateway-other");
    expect(buttons(drawn, "Resend")).toHaveLength(0);
    expect(buttons(drawn, "Delete")).toHaveLength(1);
    await type(drawn, "For the first gateway");
    await press(one(drawn, "send"));
    await act(() => sleep(30));
    expect(sends(drawn)).toHaveLength(1);
    expect(gateway.calls("chat.send")).toHaveLength(1);
    expect(texts(drawn, "composer-waits")).toEqual([COMPOSER_WORDS.elsewhere]);
    expect(field(drawn).props.value).toBe("For the first gateway");
    client.stop();
  });

  it("New task opened on one gateway starts nothing on another named at its address: Send again gives way, Dismiss stays, and Send says so", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "No room" });
    };
    const drawn = await draw(client, { newTask: true });
    // New task's creature is drawn large on the centre line; the bar's small one stays as cropped.
    const faces = drawn.renderer.root
      .findAll((node) => (node.type as unknown) === "Avatar")
      .map((node) => [node.props.size, node.props.centred === true]);
    expect(faces).toEqual([
      [22, false],
      [64, true],
    ]);
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "failed");
    expect(buttons(drawn, "Send again")).toHaveLength(1);
    const answer = await reconnecting(client, gateway);
    await answer("gateway-other");
    expect(buttons(drawn, "Send again")).toHaveLength(0);
    expect(buttons(drawn, "Dismiss")).toHaveLength(1);
    await type(drawn, "Another report");
    await press(one(drawn, "send"));
    await act(() => sleep(30));
    expect(gateway.calls("sessions.create")).toHaveLength(1);
    expect(texts(drawn, "composer-waits")).toEqual([COMPOSER_WORDS.elsewhere]);
    client.stop();
  });

  it("a chat opened before the gateway named itself takes the first name it gives, and sends there", async () => {
    const { client, gateway } = await openTask();
    keepsWhatItTook(gateway);
    const answer = await reconnecting(client, gateway);
    const drawn = await draw(client);
    await answer("gateway-test");
    await sendText(drawn, "Opened before it named itself");
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["Opened before it named itself"]);
    client.stop();
  });

  it("a Send pressed while it waits says so, offers Retry, and sends the words it was pressed for once it may", async () => {
    const { client, gateway } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    await type(drawn, "Pressed while it waits");
    const answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    expect(texts(drawn, "composer-waits")).toEqual([
      `${COMPOSER_WORDS.naming}${COMPOSER_WORDS.retry}`,
    ]);
    await press(one(drawn, "composer-retry"));
    expect(drawn.commands).toContainEqual({ type: "retry" });
    expect(sends(drawn)).toEqual([]);
    await answer("gateway-test");
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["Pressed while it waits"]);
    expect(all(drawn, "composer-waits")).toHaveLength(0);
    client.stop();
  });

  it("a Send pressed while it waits sends nothing if the words changed meanwhile: it is pressed again", async () => {
    const { client, gateway } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    await type(drawn, "First thought");
    const answer = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    await type(drawn, "First thought, and a working note");
    await answer("gateway-test");
    expect(sends(drawn)).toEqual([]);
    expect(field(drawn).props.value).toBe("First thought, and a working note");
    expect(all(drawn, "composer-waits")).toHaveLength(0);
    await press(one(drawn, "send"));
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["First thought, and a working note"]);
    client.stop();
  });

  it("VoiceOver says Sent for a message gone from the outbox only once the task's history is loaded from its gateway", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["chat.send"] = () => deferred<unknown>().promise;
    const drawn = await draw(client);
    await sendText(drawn, "Check the disk");
    expect(native.announced.at(-1)).toBe("Sending");
    const gone =
      (status: "loading" | "ready") =>
      (state: ClawtrateState): ClawtrateState => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [KEY]: { ...state.transcripts[KEY]!, status, outbox: [] },
        },
      });
    await drawn.update({ state: gone("loading") });
    expect(native.announced).not.toContain("Sent");
    await drawn.update({ state: gone("ready") });
    expect(native.announced.at(-1)).toBe("Sent");
    client.stop();
  });
});

describe("a gateway forgotten while a send is out", () => {
  it("brings nothing back to the draft when the send then fails", async () => {
    const { client } = await openTask();
    const drafts = createDrafts(memoryStorage(), client.store);
    const drawn = await draw(
      client,
      {
        refuse: (command) => {
          if (command.type !== "sendMessage") return null;
          // Use another gateway, while the send is out.
          void drafts.forget();
          return new Error("Not connected to the gateway.");
        },
      },
      drafts,
    );
    await sendText(drawn, "Sent as I left");
    await act(() => sleep(10));
    expect(drafts.get(draftKey(client.state.connection, KEY))).toBe("");
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    client.stop();
  });
});

describe("Stop (F-097)", () => {
  it("is beside Send while a run this device can stop goes on; pressed, it says Stopping at once, and the run's end shows as core says", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "stop")).toHaveLength(0);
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
  /** `sessions.create` as the gateway answers it: per key, once, a repeat waiting on the first. */
  function createsOnce(gateway: FakeGateway) {
    const first = deferred<unknown>();
    const work = new Map<string, Promise<unknown>>();
    gateway.handlers["sessions.create"] = (params) => {
      const { idempotencyKey } = params as { idempotencyKey: string };
      if (!work.has(idempotencyKey)) work.set(idempotencyKey, first.promise);
      return work.get(idempotencyKey);
    };
    return () => first.resolve({ ok: true, key: "agent:otto:fresh", sessionId: "s-1" });
  }
  const keysAsked = (gateway: FakeGateway) =>
    (gateway.calls("sessions.create") as Array<{ idempotencyKey: string }>).map(
      (p) => p.idempotencyKey,
    );

  it("opens with the composer ready, and its first message creates one task however often Send is pressed", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => ({
      ok: true,
      key: "agent:otto:fresh",
      sessionId: "s-1",
    });
    const drawn = await draw(client, { newTask: true });
    expect(field(drawn).props).toMatchObject({ placeholder: "Ask Otto", autoFocus: true });
    await type(drawn, "Start a report");
    const send = one(drawn, "send");
    await act(async () => {
      send.props.onPress({ nativeEvent: {} });
      send.props.onPress({ nativeEvent: {} });
    });
    await settle(() => drawn.created.length === 1);
    expect(drawn.created).toEqual(["agent:otto:fresh"]);
    expect(gateway.calls("sessions.create")).toHaveLength(1);
    await settle(() => sentTexts(gateway).length === 1);
    const [made] = gateway.calls("sessions.create") as Array<{ idempotencyKey: string }>;
    expect(gateway.calls("chat.send")).toMatchObject([
      {
        sessionKey: "agent:otto:fresh",
        message: "Start a report",
        idempotencyKey: made!.idempotencyKey,
      },
    ]);
    expect(drawn.drafts.get(draftKey(client.state.connection, "new:otto"))).toBe("");
    // The task being made is not the message sent: the new task's chat says Sent when it is.
    expect(native.announced).toEqual(["Sending"]);
    client.stop();
  });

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

  it("refused by the gateway, says why in its words, scrubbed, with Send again under the same key and Dismiss; the field stays yours", async () => {
    const { client, gateway } = await openTask();
    let refuse = true;
    gateway.handlers["sessions.create"] = () => {
      if (refuse)
        throw new GatewayError({ code: "INVALID_REQUEST", message: `No room for ${SECRET}` });
      return { ok: true, key: "agent:otto:fresh", sessionId: "s-1" };
    };
    const drawn = await draw(client, { newTask: true });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "failed");
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(texts(drawn, "outgoing-caption")).toEqual(["Couldn't start"]);
    expect(texts(drawn, "outgoing-reason")).toEqual([`No room for ${REDACTED}`]);
    expect(shownWords(drawn)).not.toContain(SECRET);
    refuse = false;
    await press(buttons(drawn, "Send again")[0]!);
    await settle(() => drawn.created.length === 1);
    expect(new Set(keysAsked(gateway)).size).toBe(1);
    expect(gateway.calls("sessions.create")).toHaveLength(2);
    // Dismiss frees a refused one's place.
    refuse = true;
    await sendText(drawn, "Another report");
    await settle(() => client.state.creations.some((c) => c.status === "failed"));
    await press(buttons(drawn, "Dismiss")[0]!);
    expect(client.state.creations).toEqual([]);
    expect(all(drawn, "outgoing")).toHaveLength(0);
    client.stop();
  });

  it("a Send again refused before the gateway is asked says why, scrubbed", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "No room" });
    };
    const drawn = await draw(client, {
      newTask: true,
      refuse: (command) =>
        command.type === "retryCreation" ? new Error(`Not now, for ${SECRET}`) : null,
    });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "failed");
    expect(all(drawn, "new-task-refused")).toHaveLength(0);
    await press(buttons(drawn, "Send again")[0]!);
    await act(() => sleep(10));
    expect(texts(drawn, "new-task-refused")).toEqual([
      `${COMPOSER_WORDS.notStarted}Not now, for ${REDACTED}`,
    ]);
    // It stays while its creation is there, and goes with it.
    await act(() => sleep(20));
    expect(all(drawn, "new-task-refused")).toHaveLength(1);
    await press(buttons(drawn, "Dismiss")[0]!);
    await settle(() => client.state.creations.length === 0);
    expect(all(drawn, "new-task-refused")).toHaveLength(0);
    client.stop();
  });

  it("takes a tap on a creation's button at once while the keyboard is up, as the chat does", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { newTask: true });
    expect(one(drawn, "new-task").props).toMatchObject({
      keyboardDismissMode: "on-drag",
      keyboardShouldPersistTaps: "handled",
    });
    client.stop();
  });

  it("created after its answer was lost, offers the task; its words never come back to the field, and Open opens it", async () => {
    const { client, gateway } = await openTask({
      client: { requestTimeoutMs: 120, creationCheckMs: 40 },
    });
    const accept = createsOnce(gateway);
    const drawn = await draw(client, { newTask: true });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "checking");
    await act(() => sleep(20));
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    expect(texts(drawn, "outgoing-caption")).toEqual([
      "No answer from the gateway yet. Checking whether the task was created…",
    ]);
    accept();
    await settle(() => client.state.creations[0]?.status === "created");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Started as a new task"]);
    expect(field(drawn).props.value).toBe("");
    expect(drawn.created).toEqual([]);
    await press(buttons(drawn, "Open")[0]!);
    expect(drawn.created).toEqual(["agent:otto:fresh"]);
    expect(drawn.commands).toContainEqual({
      type: "dismissCreation",
      creationId: client.state.creations[0]?.id ?? expect.any(String),
    });
    expect(new Set(keysAsked(gateway)).size).toBe(1);
    client.stop();
  });

  it("not known to be created, shows core's warning about a second task and the way to the task list", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => ({});
    const drawn = await draw(client, { newTask: true });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "unknown");
    await act(() => sleep(10));
    expect(field(drawn).props.value).toBe("");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Not known whether the task was created"]);
    expect(texts(drawn, "outgoing-reason")[0]).toContain("retrying may create a second task");
    expect(buttons(drawn, "Send again")).toHaveLength(0);
    await press(buttons(drawn, "Show tasks")[0]!);
    expect(drawn.backs).toHaveLength(1);
    // The same words again ask nothing new: the warning stays where it is.
    await sendText(drawn, "Start a report");
    await act(() => sleep(10));
    expect(gateway.calls("sessions.create")).toHaveLength(1);
    expect(all(drawn, "outgoing")).toHaveLength(1);
    client.stop();
  });

  it("refused before the gateway is asked, the words come back with why, scrubbed and then cut as a message's reason is", async () => {
    const { client, gateway } = await openTask();
    // A credential across the place the reason is cut: scrubbed first, none of it shows.
    const why = `${"x".repeat(MAX_ERROR_JSON_CHARS - 12)}${SECRET} ${"is busy ".repeat(600)}`;
    const drawn = await draw(client, {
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
    expect(gateway.calls("sessions.create")).toEqual([]);
    client.stop();
  });

  it("refused by core after it made the creation and before it asked the gateway, the words come back to the field", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client, {
      newTask: true,
      refuse: (command) => {
        // As the task is asked for, the connection drops and another gateway answers there: core
        // drops the creation it made, having asked the gateway nothing.
        if (command.type === "createTask") {
          gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "another-gateway" });
          gateway.dropAll();
        }
        return null;
      },
    });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.connection.gatewayId === "another-gateway");
    await settle(() => client.state.creations.length === 0);
    expect(gateway.calls("sessions.create")).toEqual([]);
    // Back on the gateway it was written for, the words are in its field.
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
    gateway.dropAll();
    await settle(() => client.state.connection.gatewayId === "gateway-test");
    await act(() => sleep(20));
    expect(field(drawn).props.value).toBe("Start a report");
    client.stop();
  });

  it("where the connection doesn't write, has the read-only line in the composer's place, and a refused one keeps Dismiss", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "No room" });
    };
    const drawn = await draw(client, { newTask: true });
    await sendText(drawn, "Start a report");
    await settle(() => client.state.creations[0]?.status === "failed");
    const readOnly = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canWrite: false },
    });
    await drawn.update({ newTask: true, state: readOnly });
    expect(all(drawn, "composer")).toHaveLength(0);
    expect(all(drawn, "read-only")).toHaveLength(1);
    expect(buttons(drawn, "Send again")).toHaveLength(0);
    expect(buttons(drawn, "Dismiss")).toHaveLength(1);
    expect(texts(drawn, "outgoing-waiting")).toEqual(["Start a report"]);
    client.stop();
  });
});

describe("a connection that only reads", () => {
  it("keeps the read-only line and its request in the composer's place, and once the gateway grants sending, the composer takes it", async () => {
    const { client, gateway } = await openTask({ held: READ_SCOPES, client: PHONE_CLIENT });
    const granted = deferred<unknown>();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => granted.promise;
    const drawn = await draw(client);
    expect(all(drawn, "composer")).toHaveLength(0);
    expect(all(drawn, "read-only")).toHaveLength(1);
    await press(one(drawn, "read-only-ask"));
    expect(drawn.commands).toContainEqual({ type: "requestAccess" });
    await settle(() => client.state.connection.upgrade.status === "pending");
    expect(all(drawn, "composer")).toHaveLength(0);
    granted.resolve({
      status: "approved",
      requestId: "up-1",
      deviceToken: "rotated",
      scopes: ["operator.read", "operator.write"],
    });
    await settle(() => client.state.connection.canWrite);
    expect(all(drawn, "read-only")).toHaveLength(0);
    expect(field(drawn).props.placeholder).toBe("Ask Otto");
    client.stop();
  });

  it("a message that failed keeps its words and Delete, and Resend waits for the composer's access", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "Budget exhausted" });
    };
    const drawn = await draw(client);
    await sendText(drawn, "Try this");
    await settle(() => transcript().outbox[0]?.status === "failed");
    expect(buttons(drawn, "Resend")).toHaveLength(1);
    await drawn.update({
      state: (state) => ({ ...state, connection: { ...state.connection, canWrite: false } }),
    });
    expect(all(drawn, "read-only")).toHaveLength(1);
    expect(buttons(drawn, "Resend")).toHaveLength(0);
    expect(buttons(drawn, "Delete")).toHaveLength(1);
    expect(yours(drawn)).toEqual(["outgoing-waiting: Try this"]);
    client.stop();
  });
});

/** The text of each host element with this test id. */
function texts(drawn: Drawn, id: string): string[] {
  return all(drawn, id).map(textOf);
}
