// Send modes and waiting messages on iPhone (#56; F-061, F-096, F-280, F-281, F-282, F-421),
// rendered: the real chat, its composer and its waiting rows over the real core client and bridge
// session, against the in-memory gateway, as composer.test.ts and questions-with-actions.test.ts
// draw them. The mode word and its sheet, touch and hold on Send, VoiceOver's actions, Queue after
// this turn, Send now, Edit on a held message, Start as new task, where a choice acts, and the
// composer's one row at the largest text size.

import {
  AttachmentStore,
  createBridgeSession,
  toBase64,
  type BridgeCommand,
  type ClawtrateClient,
  type ClientOptions,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { askUserQuestionId } from "../../../packages/core/src/action-feed.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import { SHELF_WORDS } from "../src/components/Shelf.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, draftKey, type Drafts } from "../src/drafts.ts";
import type { Picked, Pickers } from "../src/host/pickers.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
import { CHAT_MIN } from "../src/presentation/panes.ts";
import { MODE_WORD_MAX, SEND_MENU_WORDS, sendMenu } from "../src/presentation/send-menu.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { S, ThemeContext, themeFor, TOUCH } from "../src/theme/index.ts";

type Sheet = {
  options: { title?: string; message?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  announced: [] as string[],
  app: { currentState: "active" },
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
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
    Image: "Image",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Keyboard: { addListener: () => ({ remove: () => {} }) },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: Object.assign(native.app, { addEventListener: motion.AppState.addEventListener }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
const TASK = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Saturday",
  preview: null,
  updatedAt: null,
  status: "idle" as const,
  unread: false,
};
const FRESH = "agent:otto:fresh";
const HISTORY = [
  { role: "user", content: "Plan Saturday", __openclaw: { id: "u1", seq: 1 } },
  {
    role: "assistant",
    content: [{ type: "text", text: "Saturday looks dry." }],
    __openclaw: { id: "b1", seq: 2 },
  },
];
/** The bot's weather skill as the "/" menu lists it. */
const WEATHER = {
  kind: "skill",
  name: "weather",
  description: "Get the weather.",
  insert: "/weather",
} as const;
const NOTES = Uint8Array.from("Trail map notes\n", (char) => char.charCodeAt(0));
const NOTES_URI = "file:///cache/DocumentPicker/notes.txt";

beforeEach(() => {
  native.sheets = [];
  native.announced = [];
  native.app.currentState = "active";
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

/** A task whose history has your message and the bot's; a new task is created as `FRESH`. */
async function plain(client?: ClientOptions, history: unknown[] = HISTORY) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  gateway.handlers["sessions.create"] = () => ({ ok: true, key: FRESH, sessionId: "s-1" });
  return { ...(await openTask({ gateway, ...(client ? { client } : {}) })), gateway };
}

/** A question the bot's run `runId` asks: it holds every message sent meanwhile. */
function ask(gateway: FakeGateway, runId: string) {
  const record = {
    id: askUserQuestionId(runId, "call_ask"),
    questions: [
      {
        questionId: "route",
        header: "Route",
        question: "Which route should I plan for Saturday?",
        options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
        isOther: true,
      },
    ],
    agentId: "otto",
    sessionKey: KEY,
    runId,
    createdAtMs: 1,
    expiresAtMs: 9_000_000_000_000,
    status: "pending",
  };
  gateway.handlers["question.list"] = () => ({ questions: [record] });
  gateway.emit("question.requested", record);
}

/** The same task with its run asking a question. */
async function asked(history: unknown[] = HISTORY) {
  const opened = await plain(undefined, history);
  opened.gateway.emit("agent", agentEvent("run-q", 1, "lifecycle", { phase: "start" }));
  ask(opened.gateway, "run-q");
  await until(() => opened.transcript().questions[0]?.status === "pending");
  return opened;
}

/** The system's pickers: Files gives the notes, and a copy written back is kept (`write`). */
function fakePickers() {
  const pickers = {
    next: { status: "cancelled" } as Picked,
    written: [] as string[],
    files: async () => pickers.next,
    photos: async (): Promise<Picked> => ({ status: "cancelled" }),
    camera: async (): Promise<Picked> => ({ status: "cancelled" }),
    /** A read or a write waits for this, when the test sets it. */
    hold: null as Promise<void> | null,
    /** Each write fails, as a full disk's would. */
    full: false,
    removed: [] as string[],
    read: async () => {
      if (pickers.hold) await pickers.hold;
      return toBase64(NOTES);
    },
    write: async (content: string) => {
      if (pickers.hold) await pickers.hold;
      if (pickers.full) throw new Error("No space left on the device.");
      pickers.written.push(content);
      return `file:///cache/Edited/${pickers.written.length}`;
    },
    remove: (uri: string) => void pickers.removed.push(uri),
    sweep: () => {},
  };
  return pickers;
}

const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? { scrollTo: () => {}, scrollToEnd: () => {}, measureInWindow: () => {} }
    : element.type === "TextInput"
      ? input
      : null;

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  pickers: ReturnType<typeof fakePickers>;
  runtime: Runtime;
};

async function draw(client: ClawtrateClient, storage = memoryStorage()): Promise<Drawn> {
  const store = new AttachmentStore({ newId: () => "held-file" });
  const session = createBridgeSession(client, { attachments: store });
  const pickers = fakePickers();
  const drafts = createDrafts(storage, client.store);
  const commands: BridgeCommand[] = [];
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    questions: createQuestionDrafts(client.store),
    pickers: pickers as Pickers,
    attached: createAttached(store, pickers),
  } as unknown as Runtime;
  function Live() {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: live,
      bot: BOT,
      task: TASK,
      now: 0,
      onBack: () => {},
      onRead: () => {},
    });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
      ),
      { createNodeMock },
    );
  });
  return { renderer, commands, drafts, pickers, runtime };
}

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
const texts = (drawn: Drawn, id: string) => all(drawn, id).map(textOf);
const field = (drawn: Drawn) => one(drawn, "composer-field");
const type = (drawn: Drawn, text: string) => act(async () => field(drawn).props.onChangeText(text));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
const of = (drawn: Drawn, kind: BridgeCommand["type"]) =>
  drawn.commands.filter((command) => command.type === kind);
/** The last sheet's buttons, as iOS shows them. */
const sheet = () => native.sheets.at(-1)!.options;
/** Choose in the last sheet by the words on its button. */
async function choose(label: string) {
  const last = native.sheets.at(-1)!;
  const index = last.options.options.indexOf(label);
  expect(index, label).toBeGreaterThanOrEqual(0);
  await act(async () => last.choose(index));
}
/** VoiceOver's actions on a control, by their names. */
const actionsOf = (node: ReactTestInstance) =>
  (node.props.accessibilityActions as Array<{ label: string }>).map((each) => each.label);
const voiceOver = (node: ReactTestInstance, name: string) =>
  act(async () => node.props.onAccessibilityAction({ nativeEvent: { actionName: name } }));
/** Choose a file with "+" → Files. */
async function attachNotes(drawn: Drawn) {
  drawn.pickers.next = {
    status: "picked",
    files: [{ uri: NOTES_URI, name: "notes.txt", mimeType: "text/plain", bytes: NOTES.length }],
  };
  await press(one(drawn, "attach"));
  await choose("Files");
  await settle(() => all(drawn, "attached-file").length === 1);
}
/** Touch and hold a bubble: the system's sheet with its actions. */
const holdOn = (drawn: Drawn, id: string) =>
  act(async () => {
    const bubble = one(drawn, id);
    bubble.props.onPressIn({ nativeEvent: {} });
    bubble.props.onLongPress({ nativeEvent: {} });
  });
/** Everything a control and what is in it show and say. */
const wordsOf = (node: ReactTestInstance) =>
  [
    textOf(node),
    ...node
      .findAll((each) => typeof each.props.accessibilityLabel === "string")
      .map((each) => each.props.accessibilityLabel as string),
  ].join("\n");
/** A run the gateway starts in the task. */
const runStarts = (gateway: FakeGateway) =>
  act(async () => gateway.emit("agent", agentEvent("run-x", 1, "lifecycle", { phase: "start" })));
const CHANGED = `${COMPOSER_WORDS.notSent}${COMPOSER_WORDS.changed}`;

/** Send "Start", which starts a run that goes on until the test ends it. */
async function working(drawn: Drawn, transcript: () => { outbox: Array<{ status: string }> }) {
  await type(drawn, "Start");
  await press(one(drawn, "send"));
  await settle(() => transcript().outbox[0]?.status === "sent");
}
/** The connection drops and comes back, and says who its gateway is once the test answers. */
async function reconnecting(client: ClawtrateClient, gateway: FakeGateway, deviceId?: string) {
  const named = deferred<void>();
  gateway.handlers["gateway.identity.get"] = async () => {
    await named.promise;
    return { deviceId: deviceId ?? "gateway-test" };
  };
  gateway.dropAll();
  await settle(
    () =>
      client.state.connection.status === "connected" && client.state.connection.gatewayId === null,
  );
  return () => act(async () => named.resolve());
}

describe('F-061 F-096 F-282: the send menu\'s items (conversation.md, section 15, "The menu")', () => {
  const labels = (...args: Parameters<typeof sendMenu>) =>
    sendMenu(...args).map((item) => `${item.checked ? "✓ " : ""}${item.label}`);

  it("are the desktop's: during a run the mode marked, held while a question is pending, Send with no run; Start as new task only without files", () => {
    expect(labels({ menu: "run", mode: "steer" }, false)).toEqual([
      "✓ Request a steer",
      "Queue after this turn",
      "Start as new task",
    ]);
    expect(labels({ menu: "run", mode: "queue" }, false)).toEqual([
      "Request a steer",
      "✓ Queue after this turn",
      "Start as new task",
    ]);
    expect(labels({ menu: "hold", mode: "hold" }, false)).toEqual([
      "✓ Hold until you answer",
      "Queue after this turn",
      "Start as new task",
    ]);
    expect(labels({ menu: "idle", mode: "send" }, false)).toEqual(["Send", "Start as new task"]);
    expect(labels({ menu: "idle", mode: "send" }, true)).toEqual(["Send"]);
    expect(labels({ menu: "run", mode: "steer" }, true)).toEqual([
      "✓ Request a steer",
      "Queue after this turn",
    ]);
  });
});

describe("F-061 F-096: the mode word and the send menu", () => {
  it("during a run, with something to send, reads Steer before Stop and Send, and opens the sheet with the current mode marked; VoiceOver has the items on it and on Send", async () => {
    const { client, transcript } = await plain();
    const drawn = await draw(client);
    await type(drawn, "Hello");
    // No run: no mode word.
    expect(all(drawn, "mode-word")).toHaveLength(0);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "sent");
    // A run, nothing to send: no mode word either.
    expect(all(drawn, "mode-word")).toHaveLength(0);
    await type(drawn, "Check the logs");
    const word = one(drawn, "mode-word");
    expect(textOf(word)).toBe("Steer");
    expect(word.props.accessibilityLabel).toBe("How to send: Steer");
    const order = one(drawn, "composer")
      .findAll(
        (node) =>
          typeof node.type === "string" &&
          ["mode-word", "stop", "send"].includes(node.props.testID),
      )
      .map((node) => node.props.testID);
    expect(order).toEqual(["mode-word", "stop", "send"]);
    await press(word);
    expect(sheet()).toMatchObject({
      title: "How to send",
      options: ["✓ Request a steer", "Queue after this turn", "Start as new task", "Cancel"],
      cancelButtonIndex: 3,
    });
    const items = ["Request a steer", "Queue after this turn", "Start as new task"];
    expect(actionsOf(one(drawn, "mode-word"))).toEqual(items);
    expect(actionsOf(one(drawn, "send"))).toEqual(items);
    // Touch and hold on Send opens the same sheet.
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    expect(sheet().options).toEqual([...items.map((l, i) => (i ? l : `✓ ${l}`)), "Cancel"]);
    client.stop();
  });

  it("Queue after this turn holds for the rest of the run: each message waits, Queued, with Send now and Cancel, and the next run is Steer again", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Then the backups");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    expect(textOf(one(drawn, "mode-word"))).toBe("Queue");
    expect(one(drawn, "send").props.accessibilityLabel).toBe("Queue after this turn");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[1]?.status === "queued");
    expect(native.announced).toContain("Queued");
    // The mode holds: the next one waits too, and nothing joins the run.
    await type(drawn, "And the logs");
    expect(textOf(one(drawn, "mode-word"))).toBe("Queue");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[2]?.status === "queued");
    expect(gateway.calls("chat.send")).toHaveLength(1);
    expect(texts(drawn, "outgoing-caption")).toEqual(["Queued", "Queued"]);
    expect(all(drawn, "outgoing-sendQueuedNow").map(textOf)).toEqual(["Send now", "Send now"]);
    expect(all(drawn, "outgoing-cancelQueued").map(textOf)).toEqual(["Cancel", "Cancel"]);
    // The run ends: the first queued starts the next, where the mode is Steer again.
    gateway.emit("chat", { runId: "run-1", sessionKey: KEY, seq: 2, state: "final" });
    await settle(() => gateway.calls("chat.send").length === 2);
    await settle(() => transcript().runs.some((run) => run.id === "run-2"));
    await type(drawn, "One more");
    expect(textOf(one(drawn, "mode-word"))).toBe("Steer");
    client.stop();
  });

  it("with no run, a touch and hold on Send offers Send and Start as new task, as VoiceOver's actions do; Send sends", async () => {
    const { client, gateway } = await plain();
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    expect(all(drawn, "mode-word")).toHaveLength(0);
    expect(actionsOf(one(drawn, "send"))).toEqual(["Send", "Start as new task"]);
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    expect(sheet().options).toEqual(["Send", "Start as new task", "Cancel"]);
    await choose("Send");
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(field(drawn).props.value).toBe("");
    client.stop();
  });

  it("with files, Start as new task isn't offered, and the sheet says why", async () => {
    const { client, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "With the map");
    await attachNotes(drawn);
    await press(one(drawn, "mode-word"));
    expect(sheet().message).toBe(SEND_MENU_WORDS.noFiles);
    expect(sheet().options).toEqual(["✓ Request a steer", "Queue after this turn", "Cancel"]);
    expect(actionsOf(one(drawn, "send"))).toEqual(["Request a steer", "Queue after this turn"]);
    client.stop();
  });

  it("a choice acts only with the chat on screen and in front, and as a press would now: a sheet opened before the gateway is saying who it is again starts nothing", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Later");
    await press(one(drawn, "mode-word"));
    native.app.currentState = "background";
    await choose("Queue after this turn");
    expect(textOf(one(drawn, "mode-word"))).toBe("Steer");
    native.app.currentState = "active";
    await press(one(drawn, "mode-word"));
    const named = await reconnecting(client, gateway);
    await choose("Start as new task");
    expect(of(drawn, "createTask")).toEqual([]);
    expect(texts(drawn, "composer-notice")).toEqual([
      `${SEND_MENU_WORDS.notStarted}${COMPOSER_WORDS.naming}`,
    ]);
    expect(field(drawn).props.value).toBe("Later");
    await named();
    // Gone from the screen: a choice from its sheet does nothing.
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    act(() => drawn.renderer.unmount());
    await choose("Start as new task");
    expect(of(drawn, "createTask")).toEqual([]);
    client.stop();
  });
});

describe("F-061 F-096: a Send goes as it was pressed", () => {
  it("an idle sheet's Send, once a run has started, sends nothing and asks for a new press; the words stay", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await runStarts(gateway);
    await settle(() => transcript().runs.length === 1);
    await choose("Send");
    expect(of(drawn, "sendMessage")).toEqual([]);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("Plan Sunday");
    client.stop();
  });

  it("an idle Send with a file, a run starting while the file is read, sends nothing: the words and the file come back with why", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await type(drawn, "With the map");
    await attachNotes(drawn);
    const read = deferred<void>();
    drawn.pickers.hold = read.promise;
    await press(one(drawn, "send"));
    await runStarts(gateway);
    await settle(() => transcript().runs.length === 1);
    await act(async () => read.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "sendMessage")).toEqual([]);
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("With the map");
    expect(all(drawn, "attached-file")).toHaveLength(1);
    client.stop();
  });

  it("a steer with a file, its run ending and another starting while the file is read, sends nothing into the new run", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "With the map");
    await attachNotes(drawn);
    expect(textOf(one(drawn, "mode-word"))).toBe("Steer");
    const read = deferred<void>();
    drawn.pickers.hold = read.promise;
    await press(one(drawn, "send"));
    gateway.emit("chat", { runId: "run-1", sessionKey: KEY, seq: 2, state: "final" });
    await runStarts(gateway);
    await settle(() => transcript().runs.some((run) => run.id === "run-x"));
    await act(async () => read.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "sendMessage")).toHaveLength(1);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("With the map");
    client.stop();
  });

  it("a Queue press that waits for the gateway to say who it is goes as Queue, whatever is chosen meanwhile", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "After this");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    // The history read again after the reconnect is held, so the run still goes.
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    const named = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    expect(all(drawn, "composer-waits")).toHaveLength(1);
    await press(one(drawn, "mode-word"));
    await choose("Request a steer");
    await named();
    await settle(() => of(drawn, "sendMessage").length === 2);
    expect(of(drawn, "sendMessage")[1]).toMatchObject({ text: "After this", mode: "queue" });
    client.stop();
  });

  it("Queue chosen while a question is pending goes to core as Queue, held until the question is settled", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Then pack");
    expect(textOf(one(drawn, "mode-word"))).toBe("Hold");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    // The question still holds it, and the mode word says so.
    expect(textOf(one(drawn, "mode-word"))).toBe("Hold");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(of(drawn, "sendMessage")).toMatchObject([{ text: "Then pack", mode: "queue" }]);
    expect(transcript().outbox[0]).toMatchObject({ mode: "queue" });
    client.stop();
  });
  it("Hold until you answer, chosen after Queue, takes the Queue back: the message is held, not queued", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Then pack");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "mode-word"));
    await choose("✓ Hold until you answer");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(of(drawn, "sendMessage")).toMatchObject([{ text: "Then pack", mode: "auto" }]);
    client.stop();
  });
});

describe("F-282: Start as new task", () => {
  it("creates a task under the same bot with the message; this one stays open, its draft clears, and VoiceOver hears so", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(of(drawn, "createTask")).toEqual([
      { type: "createTask", botId: "otto", text: "Plan Sunday", label: null },
    ]);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      sessionKey: FRESH,
      message: "Plan Sunday",
    });
    // The new task runs on its own; this chat keeps no interest in it, and shows none of it.
    expect(of(drawn, "closeSession")).toEqual([{ type: "closeSession", key: FRESH }]);
    expect(transcript().outbox).toEqual([]);
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(field(drawn).props.value).toBe("");
    expect(native.announced).toContain("Started as a new task");
    client.stop();
  });

  it("during a run, from VoiceOver's action, takes the chip; refused, the words and chip come back with why, scrubbed, and the refusal waits nowhere else", async () => {
    const { client, gateway, transcript } = await plain();
    gateway.handlers["sessions.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: `No room for ${SECRET}` });
    };
    const drawn = await draw(client);
    await working(drawn, transcript);
    act(() => drawn.drafts.setChip(draftKey(client.state.connection, KEY), WEATHER));
    await type(drawn, "Rain on Sunday?");
    await voiceOver(one(drawn, "mode-word"), "new-task");
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "createTask")).toMatchObject([{ text: "/weather Rain on Sunday?" }]);
    expect(texts(drawn, "composer-notice")).toEqual([
      `${SEND_MENU_WORDS.notStarted}No room for ${REDACTED}`,
    ]);
    expect(field(drawn).props.value).toBe("Rain on Sunday?");
    expect(one(drawn, "token-chip").props.accessibilityLabel).toContain("/weather");
    await settle(() => client.state.creations.length === 0);
    expect(native.announced).not.toContain("Started as a new task");
    client.stop();
  });
});

describe("F-282: Start as new task whose answer doesn't come", () => {
  const SLOW = { requestTimeoutMs: 120, creationCheckMs: 40 };
  const CHECKING = `${SEND_MENU_WORDS.notSure}${SEND_MENU_WORDS.checking}`;

  it("keeps its words with the creation while core checks it, and says it isn't known yet and where they are; made, the task has them once and the line goes", async () => {
    const { client, gateway, transcript } = await plain(SLOW);
    const made = deferred<unknown>();
    gateway.handlers["sessions.create"] = () => made.promise;
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    await settle(() => client.state.creations[0]?.status === "checking");
    await act(() => sleep(20));
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "send")).toHaveLength(0);
    expect(texts(drawn, "composer-notice")).toEqual([CHECKING]);
    expect(native.announced).not.toContain(SEND_MENU_WORDS.started);
    await act(async () => made.resolve({ ok: true, key: FRESH, sessionId: "s-1" }));
    await settle(() => all(drawn, "composer-notice").length === 0);
    expect(native.announced).toContain(SEND_MENU_WORDS.started);
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      sessionKey: FRESH,
      message: "Plan Sunday",
    });
    await act(() => sleep(20));
    expect(field(drawn).props.value).toBe("");
    expect(transcript().outbox).toEqual([]);
    client.stop();
  });

  it("refused for certain once core has checked, brings its words and chip back, says why, and lets the refusal go", async () => {
    const { client, gateway } = await plain(SLOW);
    let asks = 0;
    gateway.handlers["sessions.create"] = () => {
      asks += 1;
      if (asks === 1) return new Promise(() => {});
      throw new GatewayError({ code: "INVALID_REQUEST", message: "No room" });
    };
    const drawn = await draw(client);
    act(() => drawn.drafts.setChip(draftKey(client.state.connection, KEY), WEATHER));
    await type(drawn, "Rain on Sunday?");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    await settle(() => client.state.creations[0]?.status === "checking");
    expect(field(drawn).props.value).toBe("");
    expect(texts(drawn, "composer-notice")).toEqual([CHECKING]);
    await settle(() => field(drawn).props.value === "Rain on Sunday?");
    await settle(() => client.state.creations.length === 0);
    expect(texts(drawn, "composer-notice")).toEqual([`${SEND_MENU_WORDS.notStarted}No room`]);
    expect(one(drawn, "token-chip").props.accessibilityLabel).toContain("/weather");
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("once made, clears only the reply chosen as it was pressed", async () => {
    const { client, gateway } = await plain();
    const made = deferred<unknown>();
    gateway.handlers["sessions.create"] = () => made.promise;
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    // A reply chosen while the task is made stays.
    await holdOn(drawn, "turn-bot");
    await choose("Reply");
    await act(async () => made.resolve({ ok: true, key: FRESH, sessionId: "s-1" }));
    await settle(() => native.announced.includes("Started as a new task"));
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    // Pressed with it, it goes with the draft.
    gateway.handlers["sessions.create"] = () => ({ ok: true, key: `${FRESH}-2`, sessionId: "s-2" });
    await type(drawn, "Also Monday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    await settle(() => all(drawn, "reply-bar").length === 0);
    client.stop();
  });
});

describe("F-280 F-281 F-421: waiting messages' buttons", () => {
  it("Send now steers a queued message into the run, once per press; it isn't offered while the run stops", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Now please");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[1]?.status === "queued");
    const now = one(drawn, "outgoing-sendQueuedNow");
    await act(async () => {
      now.props.onPress({ nativeEvent: {} });
      now.props.onPress({ nativeEvent: {} });
    });
    await settle(() => gateway.calls("chat.send").length === 2);
    expect(of(drawn, "sendQueuedNow")).toHaveLength(1);
    expect(transcript().outbox[1]).toMatchObject({ mode: "steer", runId: "run-1" });
    // Queued while the run stops: Cancel alone.
    await type(drawn, "After the stop");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[2]?.status === "queued");
    await press(one(drawn, "stop"));
    await settle(() => transcript().runs[0]?.state === "stopping");
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(1);
    client.stop();
  });

  it("Send now isn't offered on a queued message while a question is pending", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Later");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[1]?.status === "queued");
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(1);
    await act(async () => ask(gateway, "run-1"));
    await settle(() => transcript().questions[0]?.status === "pending");
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(1);
    client.stop();
  });

  it("act only on the gateway the chat was opened on and with the chat in front, once per press: Send now waits for it to say who it is, Cancel doesn't", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Later");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "send"));
    await type(drawn, "After that");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox.filter((m) => m.status === "queued").length === 2);
    // The history read again after the reconnect is held, so the run still goes.
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    const sendNow = all(drawn, "outgoing-sendQueuedNow")[0]!.props.onPress as (
      event: unknown,
    ) => void;
    const named = await reconnecting(client, gateway);
    // While it says who it is, the rows offer only what sends nothing; a press already on its way
    // sends nothing either.
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    await act(async () => sendNow({ nativeEvent: {} }));
    expect(of(drawn, "sendQueuedNow")).toEqual([]);
    expect(texts(drawn, "outgoing-note")).toEqual([COMPOSER_WORDS.naming]);
    expect(native.announced).toContain(COMPOSER_WORDS.naming);
    // Not in front: nothing.
    native.app.currentState = "background";
    await press(all(drawn, "outgoing-cancelQueued")[0]!);
    expect(of(drawn, "cancelQueued")).toEqual([]);
    native.app.currentState = "active";
    // Cancel sends nothing, so it goes while the gateway says who it is; its note goes with it.
    await press(all(drawn, "outgoing-cancelQueued")[0]!);
    await settle(() => all(drawn, "outgoing-cancelQueued").length === 1);
    expect(of(drawn, "cancelQueued")).toHaveLength(1);
    expect(all(drawn, "outgoing-note")).toHaveLength(0);
    await named();
    client.stop();
  });

  it("where another gateway answers at the address, a waiting message's buttons do nothing and say so", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await working(drawn, transcript);
    await type(drawn, "Later");
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[1]?.status === "queued");
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    const named = await reconnecting(client, gateway, "gateway-other");
    await named();
    await settle(() => client.state.connection.gatewayId === "gateway-other");
    await press(one(drawn, "outgoing-cancelQueued"));
    expect(of(drawn, "cancelQueued")).toEqual([]);
    expect(texts(drawn, "outgoing-note")).toEqual([COMPOSER_WORDS.elsewhere]);
    client.stop();
  });
});

describe('Edit on a held message (conversation.md, section 15, "The shelf")', () => {
  it("puts its words, chip, files and reply back in an empty field with the focus, and the row goes; with something in the field it says so and nothing moves", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    await act(async () => {
      const bubble = one(drawn, "turn-bot");
      bubble.props.onPressIn({ nativeEvent: {} });
      bubble.props.onLongPress({ nativeEvent: {} });
    });
    await choose("Reply");
    act(() => drawn.drafts.setChip(draftKey(client.state.connection, KEY), WEATHER));
    await type(drawn, "Take the ridge");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    // Held: Edit and Cancel, never Send now.
    expect(all(drawn, "outgoing-takeBackMessage").map(textOf)).toEqual(["Edit"]);
    expect(all(drawn, "outgoing-cancelQueued").map(textOf)).toEqual(["Cancel"]);
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    // Something in the field: nothing moves, and the row says why.
    await type(drawn, "Wait");
    await press(one(drawn, "outgoing-takeBackMessage"));
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(texts(drawn, "outgoing-note")).toEqual([SHELF_WORDS.notEmpty]);
    expect(field(drawn).props.value).toBe("Wait");
    // Emptied, Edit puts it all back, and the row goes with its note: nothing until its files are
    // copied, and then all of it at once.
    await type(drawn, "");
    input.focus.mockClear();
    const copied = deferred<void>();
    drawn.pickers.hold = copied.promise;
    await press(one(drawn, "outgoing-takeBackMessage"));
    await act(() => sleep(20));
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(all(drawn, "outgoing-takeBackMessage")).toHaveLength(1);
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "send")).toHaveLength(0);
    await act(async () => copied.resolve());
    await settle(() => field(drawn).props.value === "Take the ridge");
    expect(transcript().outbox.filter((m) => m.status === "held")).toEqual([]);
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(one(drawn, "token-chip").props.accessibilityLabel).toContain("/weather");
    expect(texts(drawn, "attached-file")).toEqual([expect.stringContaining("notes.txt")]);
    expect(drawn.pickers.written).toEqual([toBase64(NOTES)]);
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    expect(input.focus).toHaveBeenCalled();
    // Sent again, it is the same message.
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox.some((m) => m.status === "held"));
    expect(transcript().outbox.find((m) => m.status === "held")).toMatchObject({
      text: "/weather Take the ridge",
      replyToId: "b1",
      attachments: [expect.objectContaining({ fileName: "notes.txt" })],
    });
    client.stop();
  });
});

describe('Edit on a held message, its files and its reply (conversation.md, section 15, "The shelf")', () => {
  it("a copy of its files that fails leaves the message held as it was, with its files, and says why", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Take the map");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    drawn.pickers.full = true;
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => all(drawn, "outgoing-note").length === 1);
    expect(texts(drawn, "outgoing-note")).toEqual([SHELF_WORDS.notCopied]);
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(transcript().outbox[0]).toMatchObject({
      status: "held",
      attachments: [expect.objectContaining({ fileName: "notes.txt" })],
    });
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "attached-file")).toHaveLength(0);
    // With room again, Edit brings it all back.
    drawn.pickers.full = false;
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Take the map");
    expect(all(drawn, "attached-file")).toHaveLength(1);
    client.stop();
  });

  it("files copied while the app left the front take nothing back: the message stays held, and Edit in front brings it back", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Take the map");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    const copied = deferred<void>();
    drawn.pickers.hold = copied.promise;
    await press(one(drawn, "outgoing-takeBackMessage"));
    native.app.currentState = "background";
    await act(async () => copied.resolve());
    await act(() => sleep(20));
    native.app.currentState = "active";
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(transcript().outbox[0]).toMatchObject({ status: "held" });
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "attached-file")).toHaveLength(0);
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Take the map");
    expect(all(drawn, "attached-file")).toHaveLength(1);
    client.stop();
  });

  it("files copied while another gateway came to answer at the address take nothing back: the message stays held, and the row says so", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Take the map");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    const copied = deferred<void>();
    drawn.pickers.hold = copied.promise;
    await press(one(drawn, "outgoing-takeBackMessage"));
    gateway.handlers["chat.history"] = () => new Promise(() => {});
    const named = await reconnecting(client, gateway, "gateway-other");
    await named();
    await settle(() => client.state.connection.gatewayId === "gateway-other");
    await act(async () => copied.resolve());
    await settle(() => all(drawn, "outgoing-note").length === 1);
    expect(texts(drawn, "outgoing-note")).toEqual([COMPOSER_WORDS.elsewhere]);
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(transcript().outbox[0]).toMatchObject({ status: "held" });
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "attached-file")).toHaveLength(0);
    client.stop();
  });

  it("F-061: Edit leaves the message held if the gateway is still being identified after copying", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    await type(drawn, "Take the map");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    const copied = deferred<void>();
    drawn.pickers.hold = copied.promise;
    await press(one(drawn, "outgoing-takeBackMessage"));
    await reconnecting(client, gateway, "gateway-other");
    await act(async () => copied.resolve());
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(texts(drawn, "outgoing-note")).toEqual([COMPOSER_WORDS.naming]);
    expect(transcript().outbox[0]).toMatchObject({ status: "held" });
    expect(field(drawn).props.value).toBe("");
    client.stop();
  });

  it("a reply chosen while its files are copied stays the reply, and the words still come back", async () => {
    const { client, transcript } = await asked();
    const drawn = await draw(client);
    const replyTo = (id: string) =>
      act(async () => {
        const bubble = one(drawn, id);
        bubble.props.onPressIn({ nativeEvent: {} });
        bubble.props.onLongPress({ nativeEvent: {} });
      }).then(() => choose("Reply"));
    await replyTo("turn-bot");
    await type(drawn, "Take the ridge");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    const copied = deferred<void>();
    drawn.pickers.hold = copied.promise;
    await press(one(drawn, "outgoing-takeBackMessage"));
    await replyTo("turn-user");
    await settle(() => all(drawn, "reply-bar").length === 1);
    expect(textOf(one(drawn, "reply-bar"))).toContain("Plan Saturday");
    await act(async () => copied.resolve());
    await settle(() => field(drawn).props.value === "Take the ridge");
    expect(textOf(one(drawn, "reply-bar"))).toContain("Plan Saturday");
    client.stop();
  });

  it("a reply named from history, for a message this iPhone didn't send, comes back scrubbed, its id kept", async () => {
    const said = { ...HISTORY[1]!, content: [{ type: "text", text: `Sign in with ${SECRET}.` }] };
    const { client, transcript } = await asked([HISTORY[0], said]);
    const drawn = await draw(client);
    await act(async () => {
      await drawn.runtime.send({
        type: "sendMessage",
        key: KEY,
        text: "Which one?",
        mode: "auto",
        attachmentIds: [],
        replyToId: "b1",
      });
    });
    await settle(() => transcript().outbox[0]?.status === "held");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Which one?");
    const bar = wordsOf(one(drawn, "reply-bar"));
    expect(bar).toContain(REDACTED);
    expect(bar).not.toContain(SECRET);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox.some((m) => m.status === "held"));
    expect(transcript().outbox.find((m) => m.status === "held")).toMatchObject({
      text: "Which one?",
      replyToId: "b1",
    });
    client.stop();
  });
});

describe("after a relaunch", () => {
  it("a queued message's words come back with their chip, and its files, kept in memory only, are said to be gone", async () => {
    const storage = memoryStorage();
    const { client, transcript } = await plain();
    const drawn = await draw(client, storage);
    await working(drawn, transcript);
    const key = draftKey(client.state.connection, KEY);
    act(() => drawn.drafts.setChip(key, WEATHER));
    await type(drawn, "Then the forecast");
    await attachNotes(drawn);
    await press(one(drawn, "mode-word"));
    await choose("Queue after this turn");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[1]?.status === "queued");
    await act(() => sleep(20));
    client.stop();
    const again = createDrafts(storage);
    await again.ready;
    expect(again.get(key)).toBe("Then the forecast");
    expect(again.chip(key)).toMatchObject({ insert: "/weather" });
    expect(again.lostFiles(key)).toBe(true);
    expect(again.returned(key)).toBe(true);
  });
});

describe('one row (conversation.md, section 15, "Phone")', () => {
  it("at the largest text size, at 390 points and in the Duo's narrow pane, the mode word is one line that shrinks to fit a capped pill, and every control is a 44-point target", async () => {
    for (const width of [390, CHAT_MIN]) {
      native.window = { width, height: 844, fontScale: 3.12, scale: 3 };
      const { client, transcript } = await plain();
      const drawn = await draw(client);
      await working(drawn, transcript);
      await type(drawn, "Also the logs");
      const bar = one(drawn, "composer");
      expect(bar.props.style.flexDirection).toBe("row");
      expect(bar.props.style.flexWrap).toBeUndefined();
      const word = one(drawn, "mode-word");
      const box = word.props.style({ pressed: false });
      expect(box).toMatchObject({ height: TOUCH.roundButton, maxWidth: MODE_WORD_MAX });
      const slop = word.props.hitSlop as number;
      expect(box.height + 2 * slop).toBeGreaterThanOrEqual(44);
      expect(box.minWidth + 2 * slop).toBeGreaterThanOrEqual(44);
      const label = word.findAll((node) => (node.type as unknown) === "Text")[0]!;
      expect(label.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
      for (const id of ["attach", "stop", "send"]) {
        const control = one(drawn, id);
        const round = control.props.style({ pressed: false });
        expect(round.width + 2 * (control.props.hitSlop as number), id).toBeGreaterThanOrEqual(44);
      }
      // With every control at its widest, the field keeps room for a word.
      const controls = 3 * TOUCH.roundButton + MODE_WORD_MAX + 4 * S["space-1"];
      const inside = width - 2 * S["space-4"] - 2 - bar.props.style.paddingLeft - 3;
      expect(inside - controls).toBeGreaterThanOrEqual(44);
      client.stop();
    }
  });
});
