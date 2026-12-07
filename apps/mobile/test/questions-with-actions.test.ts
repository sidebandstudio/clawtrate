// A bot's question card and touch and hold in one chat on iPhone (#57, #54), rendered: the real
// chat, its composer, the card and the message actions over the real core client and bridge
// session, against the in-memory gateway, as held-messages.test.ts and question-card.test.ts draw
// each. A hold on a message above the card, a reply while the question is open, a Send with a
// reply waiting beside a press in the card, and the card's field with the reply bar showing. And
// files from "+" with them (attachments.test.ts has the files' own checks): with a reply, held
// while the question is open, and in a Send that waits with words, reply and files.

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
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { askUserQuestionId } from "../../../packages/core/src/action-feed.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type { Picked, Pickers } from "../src/host/pickers.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { S, ThemeContext, themeFor } from "../src/theme/index.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  announced: [] as string[],
  /** Where the chat and the card's own field are in the window. */
  chat: [0, 0, 390, 700] as number[],
  field: [0, 300, 390, 48] as number[],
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
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Keyboard: { addListener: () => ({ remove: () => {} }) },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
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
const RUN = "run-q";
const ASKED = askUserQuestionId(RUN, "call_ask");
const BOT_TEXT = "Saturday looks dry.";
const HISTORY = [
  { role: "user", content: "Plan Saturday", __openclaw: { id: "u1", seq: 1 } },
  {
    role: "assistant",
    content: [{ type: "text", text: BOT_TEXT }],
    __openclaw: { id: "b1", seq: 2 },
  },
];
const ROUTE = {
  questionId: "route",
  header: "Route",
  question: "Which route should I plan for Saturday?",
  options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
  isOther: true,
};
const record = {
  id: ASKED,
  questions: [ROUTE],
  agentId: "otto",
  sessionKey: KEY,
  runId: RUN,
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
  status: "pending",
};

/** A task whose history has your message and the bot's, and whose run then asks; no reactions. */
async function asked() {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: HISTORY, hasMore: false });
  const open = new Map<string, unknown>([[ASKED, record]]);
  gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
  gateway.handlers["question.resolve"] = (params) => {
    const sent = params as { id: string; answers?: unknown };
    open.delete(sent.id);
    return { status: "answered", answers: sent.answers };
  };
  const opened = await openTask({ gateway });
  gateway.emit("agent", agentEvent(RUN, 1, "lifecycle", { phase: "start" }));
  gateway.emit("question.requested", record);
  await until(() => opened.transcript().questions[0]?.status === "pending");
  return { ...opened, open };
}

beforeEach(() => {
  native.sheets = [];
  native.announced = [];
  native.chat = [0, 0, 390, 700];
  native.field = [0, 300, 390, 48];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const measured = (at: () => number[]) => ({
  measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) =>
    done(...(at() as [number, number, number, number])),
});
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn(), ...measured(() => native.chat) };
const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? scroll
    : element.type === "TextInput"
      ? input
      : (element.props as { testID?: string }).testID === "question-own-row"
        ? measured(() => native.field)
        : null;

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  pickers: { next: Picked; asked: string[] };
};

/**
 * The system's pickers: Files gives what the test sets, Photos and Camera nothing, and a copy
 * reads as its content. Each says when it was asked.
 */
const NOTES = Uint8Array.from("Trail map notes\n", (char) => char.charCodeAt(0));
const NOTES_URI = "file:///cache/DocumentPicker/notes.txt";
function fakePickers() {
  const pickers = {
    next: { status: "cancelled" } as Picked,
    asked: [] as string[],
    files: async () => (pickers.asked.push("files"), pickers.next),
    photos: async (): Promise<Picked> => (pickers.asked.push("photos"), { status: "cancelled" }),
    camera: async (): Promise<Picked> => (pickers.asked.push("camera"), { status: "cancelled" }),
    read: async () => toBase64(NOTES),
    write: async () => "file:///cache/Edited/notes",
    remove: () => {},
    sweep: () => {},
  };
  return pickers;
}

async function draw(client: ClawtrateClient): Promise<Drawn> {
  const store = new AttachmentStore({ newId: () => "held-file" });
  const session = createBridgeSession(client, { attachments: store });
  const pickers = fakePickers();
  const commands: BridgeCommand[] = [];
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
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
  return { renderer, commands, pickers };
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
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
/** Touch and hold a bubble, then choose in the system's sheet by the words on its button. */
async function holdAndChoose(bubble: ReactTestInstance, label: string) {
  await act(async () => {
    bubble.props.onPressIn({ nativeEvent: {} });
    bubble.props.onLongPress({ nativeEvent: {} });
  });
  const last = native.sheets.at(-1)!;
  const index = last.options.options.indexOf(label);
  expect(index, label).toBeGreaterThanOrEqual(0);
  await act(async () => last.choose(index));
}
/** Choose a file with "+" → Files, by its name, and only Files is asked. */
async function attachNotes(drawn: Drawn) {
  drawn.pickers.next = {
    status: "picked",
    files: [{ uri: NOTES_URI, name: "notes.txt", mimeType: "text/plain", bytes: NOTES.length }],
  };
  const asked = drawn.pickers.asked.length;
  await press(one(drawn, "attach"));
  const files = native.sheets.at(-1)!.options.options.indexOf("Files");
  expect(files).toBeGreaterThanOrEqual(0);
  await act(async () => {
    native.sheets.at(-1)!.choose(files);
    await sleep(0);
  });
  expect(drawn.pickers.asked.slice(asked)).toEqual(["files"]);
}
const NOTES_SENT = [
  { type: "file", mimeType: "text/plain", fileName: "notes.txt", content: toBase64(NOTES) },
];
/** A task whose history has your message and the bot's, and no question. */
async function plain() {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: HISTORY, hasMore: false });
  return { ...(await openTask({ gateway })), gateway };
}
/** The connection drops and comes back, and says who its gateway is once the test answers. */
async function reconnecting(client: ClawtrateClient, gateway: FakeGateway) {
  const named = deferred<void>();
  gateway.handlers["gateway.identity.get"] = async () => {
    await named.promise;
    return { deviceId: "gateway-test" };
  };
  gateway.dropAll();
  await settle(
    () =>
      client.state.connection.status === "connected" && client.state.connection.gatewayId === null,
  );
  return named.resolve;
}

/** The order of the bubbles and the card down the chat. */
const order = (drawn: Drawn) =>
  drawn.renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["turn-user", "turn-bot", "question-card"].includes(node.props.testID as string),
    )
    .map((node) => node.props.testID as string);

describe("a question card and touch and hold in one chat (#57, #54)", () => {
  it("a hold on a message above the card offers the message's actions and leaves the card as it is", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    expect(order(drawn)).toEqual(["turn-user", "turn-bot", "question-card"]);
    await holdAndChoose(one(drawn, "turn-bot"), "Cancel");
    const sheet = native.sheets.at(-1)!.options;
    expect(sheet.options.filter((_, i) => i !== sheet.cancelButtonIndex)).toEqual([
      "Reply",
      "Copy",
      "Select Text",
    ]);
    expect(all(drawn, "question-card")).toHaveLength(1);
    expect(transcript().questions[0]).toMatchObject({ status: "pending", submitting: false });
    expect(one(drawn, "question-option-A").props.accessibilityState).toMatchObject({
      selected: false,
      disabled: false,
    });
    await sleep(20);
    expect(gateway.calls("question.resolve")).toEqual([]);
    client.stop();
  });

  it("a reply while the question is open shows the reply bar, the composer says Answer above, and the message is held as the reply, pointing at the card, until it is answered", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    await holdAndChoose(one(drawn, "turn-bot"), "Reply");
    expect(textOf(one(drawn, "reply-bar"))).toContain(BOT_TEXT);
    expect(one(drawn, "composer-field").props.placeholder).toBe("Answer above, or ask Otto");
    await act(async () => one(drawn, "composer-field").props.onChangeText("Dry is good"));
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(all(drawn, "outgoing-reason").map(textOf)).toEqual(["Answer the question above."]);
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    expect(gateway.calls("chat.send")).toEqual([]);
    await press(one(drawn, "question-option-B"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Dry is good",
      replyToId: "b1",
    });
    expect(gateway.calls("question.resolve")).toHaveLength(1);
    client.stop();
  });

  it("while the gateway says who it is, a Send with a reply and a press in the card wait with the same line, and both go once it has", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    await holdAndChoose(one(drawn, "turn-bot"), "Reply");
    const named = deferred<void>();
    gateway.handlers["gateway.identity.get"] = async () => {
      await named.promise;
      return { deviceId: "gateway-test" };
    };
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    await act(async () => one(drawn, "composer-field").props.onChangeText("Dry is good"));
    await press(one(drawn, "send"));
    await press(one(drawn, "question-option-A"));
    expect(textOf(one(drawn, "composer-waits"))).toContain(COMPOSER_WORDS.naming);
    expect(textOf(one(drawn, "question-waits"))).toContain(COMPOSER_WORDS.naming);
    // The reply stays with the Send it was pressed with.
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(gateway.calls("question.resolve")).toEqual([]);
    named.resolve();
    await settle(
      () =>
        transcript().questions[0]?.status === "answered" && gateway.calls("chat.send").length === 1,
    );
    expect(gateway.calls("question.resolve")).toEqual([
      { id: ASKED, answers: { answers: { route: ["Lake loop"] } } },
    ]);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Dry is good",
      replyToId: "b1",
    });
    client.stop();
  });

  it("with the reply bar showing, the card's own field is still brought above the keyboard", async () => {
    scroll.scrollTo.mockClear();
    const { client } = await asked();
    const drawn = await draw(client);
    await holdAndChoose(one(drawn, "turn-bot"), "Reply");
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    const scroller = one(drawn, "transcript");
    await act(async () =>
      scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } }),
    );
    scroll.scrollTo.mockClear();
    await act(async () => one(drawn, "question-own").props.onFocus());
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    // The keyboard, the reply bar and the composer take the foot: the chat is 360 tall.
    native.chat = [0, 0, 390, 360];
    native.field = [0, 400, 390, 48];
    await act(async () =>
      scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 360 } } }),
    );
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({
      y: 448 + S["space-2"] - 360,
      animated: true,
    });
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    client.stop();
  });
});

describe("files with a reply and a question (#54, #57)", () => {
  it("files go with a reply: one message with the reply's id, the words and the files, drawn with the reply's quote and the files under it", async () => {
    const { client, gateway } = await plain();
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    const drawn = await draw(client);
    await holdAndChoose(one(drawn, "turn-bot"), "Reply");
    await act(async () => one(drawn, "composer-field").props.onChangeText("Here are my notes"));
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Here are my notes",
      replyToId: "b1",
      attachments: NOTES_SENT,
    });
    // The chat's row of your message: its quote, its words, then its files.
    let row = one(drawn, "outgoing");
    while (!row.props.onLayout) row = row.parent!;
    const parts = row.findAll(
      (node) =>
        node.props.testID === "reply-quote" ||
        node.props.testID === "outgoing-waiting" ||
        node.type === ("SentFiles" as never),
    );
    expect(parts.map((node) => (node.props.testID as string) ?? "files")).toEqual([
      "reply-quote",
      "outgoing-waiting",
      "files",
    ]);
    client.stop();
  });

  it("files while the question is open are held with the message, which says to answer above, and go with it once the card is answered", async () => {
    const { client, gateway, transcript } = await asked();
    const drawn = await draw(client);
    await act(async () => one(drawn, "composer-field").props.onChangeText("Take these too"));
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(all(drawn, "outgoing-reason").map(textOf)).toEqual(["Answer the question above."]);
    expect(
      one(drawn, "outgoing").findAll((node) => node.type === ("SentFiles" as never)),
    ).toHaveLength(1);
    expect(gateway.calls("chat.send")).toEqual([]);
    await press(one(drawn, "question-option-B"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Take these too",
      attachments: NOTES_SENT,
    });
    client.stop();
  });

  it("a Send that waits for the gateway to say who it is goes with its words, its reply and its files, once it has", async () => {
    const { client, gateway } = await plain();
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    const drawn = await draw(client);
    await holdAndChoose(one(drawn, "turn-bot"), "Reply");
    await act(async () => one(drawn, "composer-field").props.onChangeText("Waited for"));
    await attachNotes(drawn);
    const named = await reconnecting(client, gateway);
    await press(one(drawn, "send"));
    expect(textOf(one(drawn, "composer-waits"))).toContain(COMPOSER_WORDS.naming);
    expect(gateway.calls("chat.send")).toEqual([]);
    named();
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Waited for",
      replyToId: "b1",
      attachments: NOTES_SENT,
    });
    client.stop();
  });
});
