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
  return {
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
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: native.app,
    AccessibilityInfo: {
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
async function plain() {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: HISTORY, hasMore: false });
  gateway.handlers["sessions.create"] = () => ({ ok: true, key: FRESH, sessionId: "s-1" });
  return { ...(await openTask({ gateway })), gateway };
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
async function asked() {
  const opened = await plain();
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
    read: async () => toBase64(NOTES),
    write: async (content: string) => {
      pickers.written.push(content);
      return `file:///cache/Edited/${pickers.written.length}`;
    },
    remove: () => {},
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
};

async function draw(client: ClawtrateClient): Promise<Drawn> {
  const store = new AttachmentStore({ newId: () => "held-file" });
  const session = createBridgeSession(client, { attachments: store });
  const pickers = fakePickers();
  const drafts = createDrafts(memoryStorage(), client.store);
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
  return { renderer, commands, drafts, pickers };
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
const press = (node: ReactTestInstance) => act(async () => node.props.onPress());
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
    await act(async () => one(drawn, "send").props.onLongPress());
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
    await act(async () => one(drawn, "send").props.onLongPress());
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
    await act(async () => one(drawn, "send").props.onLongPress());
    act(() => drawn.renderer.unmount());
    await choose("Start as new task");
    expect(of(drawn, "createTask")).toEqual([]);
    client.stop();
  });
});

describe("F-282: Start as new task", () => {
  it("creates a task under the same bot with the message; this one stays open, its draft clears, and VoiceOver hears so", async () => {
    const { client, gateway, transcript } = await plain();
    const drawn = await draw(client);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress());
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
      now.props.onPress();
      now.props.onPress();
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
    const sendNow = all(drawn, "outgoing-sendQueuedNow")[0]!.props.onPress as () => void;
    const named = await reconnecting(client, gateway);
    // While it says who it is, the rows offer only what sends nothing; a press already on its way
    // sends nothing either.
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    await act(async () => sendNow());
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
      bubble.props.onPressIn();
      bubble.props.onLongPress();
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
    // Emptied, Edit puts it all back, and the row goes with its note.
    await type(drawn, "");
    input.focus.mockClear();
    await press(one(drawn, "outgoing-takeBackMessage"));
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
