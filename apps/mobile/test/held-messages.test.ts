// Touching and holding a message on iPhone (#54), rendered: the real chat, its composer and the
// bot's markdown over the real core client and bridge session, against the in-memory gateway
// core's own tests use. React Native's components are host elements that keep their props, as in
// composer.test.ts; the system's sheet is a list of the sheets asked for, and the clipboard a list
// of what was put on it. A hold is the press-in and the long press iOS reports for it.

import {
  AttachmentStore,
  createBridgeSession,
  createStore,
  GATEWAY_CUT_NOTE,
  MAX_TEXT_BLOCK_CHARS,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement, useLayoutEffect, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_HISTORY_READ_CHARS } from "../../../packages/core/src/client.ts";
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
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import { fullDate } from "../../../packages/ui/src/format.ts";
import { messageOf } from "../../../packages/ui/src/message-words.ts";
import { NOTES, SHOT, sentRow } from "../../../packages/core/test/sent-attachments-rows.ts";
import { historyStamps } from "../src/bot-files.ts";
import { createAttached } from "../src/attached.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, draftKey, type Drafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { HeldMessage, type MessageEnv } from "../src/components/MessageActions.tsx";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";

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
      metrics: () => undefined,
    },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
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
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A credential the gateway echoes back: it is never shown, nor copied. */
const SECRET = "held-token-7f3a9c2e";
const EXCERPT_TOKEN = "synthetic-fixture-token-for-excerpt-tests-only";
const AT = 1_800_000_000_000;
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
const BOT_TEXT = "It is 91% full. See [the report](https://example.com/report).";

/** A history of your message and the bot's answer, each with the gateway's id of its row. */
const HISTORY = [
  {
    role: "user",
    content: `Is the disk full?\nMy token is ${SECRET}`,
    timestamp: AT,
    __openclaw: { id: "u1", seq: 1 },
  },
  {
    role: "assistant",
    content: [{ type: "text", text: BOT_TEXT }],
    timestamp: AT + 60_000,
    __openclaw: { id: "b1", seq: 2 },
  },
];
const summary = (emoji: string, ...who: string[]) => [
  { emoji, count: who.length, identities: who.map((id) => ({ id })) },
];

/** What the gateway counts on each message, as its list and its answers say. */
let stored: Record<string, ReturnType<typeof summary>> = {};

/** A gateway with that history, this person signed in as "me", and reactions unless told not. */
function gatewayWith(options: { reactions?: boolean; rows?: unknown[] } = {}): FakeGateway {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({
    messages: options.rows ?? HISTORY,
    hasMore: false,
  });
  gateway.handlers["users.self"] = () => ({ profile: { id: "me" } });
  if (options.reactions !== false)
    gateway.handlers["session.reactions.list"] = () => ({ reactions: stored });
  return gateway;
}
/** Someone reacts on the gateway: it counts it and says so to every client. */
function reactedElsewhere(
  gateway: FakeGateway,
  messageId: string,
  reactions: ReturnType<typeof summary>,
) {
  stored = { ...stored, [messageId]: reactions };
  gateway.emit("session.reaction", { sessionKey: KEY, messageId, action: "added", reactions });
}

async function opened(options: { reactions?: boolean; rows?: unknown[]; readOnly?: boolean } = {}) {
  const gateway = gatewayWith(options);
  const task = await openTask({
    gateway,
    ...(options.readOnly ? { held: READ_SCOPES } : {}),
  });
  live.clients.push(task.client);
  if (options.reactions !== false) await until(() => task.transcript().reactions !== undefined);
  return task;
}

beforeEach(() => {
  stored = {};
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
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
/** What each test drew and opened: put away after it, also when an assertion failed. */
const live = { renderers: [] as ReactTestRenderer[], clients: [] as ClawtrateClient[] };
afterEach(async () => {
  for (const renderer of live.renderers.splice(0)) {
    try {
      await act(async () => renderer.unmount());
    } catch {
      // A test that unmounted it already.
    }
  }
  for (const client of live.clients.splice(0)) client.stop();
  vi.unstubAllGlobals();
});

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null;

type Screen = {
  task?: Task;
  dark?: boolean;
  covered?: boolean;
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
  attached: ReturnType<typeof createAttached>;
  update: (screen: Screen) => Promise<void>;
};

/** The chat of a task, drawn from the client's state as it changes. */
async function draw(client: ClawtrateClient, screen: Screen = {}): Promise<Drawn> {
  const drafts = createDrafts(memoryStorage(), client.store);
  // Core's file store, shared by the session and the chat's chosen files.
  let ids = 0;
  const store = new AttachmentStore({ newId: () => `file-${(ids += 1)}` });
  const session = createBridgeSession(client, { attachments: store });
  const commands: BridgeCommand[] = [];
  const secrets = createSecrets();
  for (const token of [SECRET, EXCERPT_TOKEN])
    secrets.learn("connection", JSON.stringify({ token }));
  const runtime = {
    client,
    threadReads: createStore<readonly string[]>([]),
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    // Where each task history shown was read, as the app's runtime keeps it.
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(store, {
      read: async () => {
        await native.reading;
        return "aGk=";
      },
      remove: () => {},
    }),
    ...(screen.engine ? { engine: true } : {}),
  } as unknown as Runtime;
  function Live({ task, covered = false, state: shape }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(live) : live,
      bot: BOT,
      task: task ?? TASK,
      now: 0,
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
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), { createNodeMock });
  });
  live.renderers.push(renderer);
  return {
    renderer,
    commands,
    drafts,
    attached: (runtime as unknown as { attached: Drawn["attached"] }).attached,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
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
/** Your bubble, and the bot's. */
const yours = (drawn: Drawn) => one(drawn, "turn-user");
const theirs = (drawn: Drawn) => one(drawn, "turn-bot");

/** Touch and hold a bubble, the conversation still under the finger unless `scrolled`. */
async function hold(drawn: Drawn, bubble: ReactTestInstance, scrolled = false) {
  await act(async () => {
    bubble.props.onPressIn({ nativeEvent: {} });
    if (scrolled)
      one(drawn, "transcript").props.onScroll({
        nativeEvent: {
          contentOffset: { y: 40 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 700 },
        },
      });
    bubble.props.onLongPress({ nativeEvent: {} });
  });
}
/** The last sheet the system was asked for: its title and its choices but Cancel. */
function sheet() {
  const last = native.sheets.at(-1)!;
  const { options, cancelButtonIndex, title } = last.options;
  expect(options[cancelButtonIndex!]).toBe("Cancel");
  return { title, choices: options.filter((_, index) => index !== cancelButtonIndex) };
}
/** Choose in the last sheet by the words on its button, at once, outside React's act. */
function chooseNow(label: string | RegExp) {
  const last = native.sheets.at(-1)!;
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

const START = "A".repeat(MAX_TEXT_BLOCK_CHARS - 2);
const END = "The rest is here.";
const encoded = [...SECRET]
  .map((character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`)
  .join("");
const LONG = `${START}

${END} [Report](https://example.com/?token=${encoded}) ${SECRET}`;
const LONG_SHOWN = `${START}

${END} Report ${REDACTED}`;

const longRow = (text = LONG, role = "assistant", clipped = false) => ({
  role,
  content: [{ type: "text", text }],
  timestamp: AT,
  __openclaw: { id: "long", seq: 1, ...(clipped ? { truncated: true } : {}) },
});

async function longMessage(role = "assistant", rows: unknown[] = [longRow(LONG, role)]) {
  const openedTask = await opened({ rows });
  const { client, gateway } = openedTask;
  const drawn = await draw(client);
  const read = deferred<unknown>();
  const page = gateway.handlers["chat.history"]!;
  gateway.handlers["chat.history"] = (params) =>
    (params as { maxChars?: number }).maxChars === MAX_HISTORY_READ_CHARS
      ? read.promise
      : page(params);
  const reads = () => drawn.commands.filter((command) => command.type === "readHistoryItem");
  const chooseOnMessage = async (choice: string) => {
    await hold(drawn, role === "user" ? yours(drawn) : theirs(drawn));
    await choose(choice);
  };
  const requested = () =>
    settle(() =>
      gateway
        .calls("chat.history")
        .some((each) => (each as { maxChars?: number }).maxChars === MAX_HISTORY_READ_CHARS),
    );
  return { ...openedTask, drawn, read, reads, chooseOnMessage, requested };
}

describe("F-243: a shortened message on iPhone", () => {
  it.each(["assistant", "user"])(
    "reads the %s message only after Copy, reads once on a repeat press and copies the scrubbed whole",
    async (role) => {
      const { drawn, read, reads, chooseOnMessage, requested } = await longMessage(role);
      const notice = role === "assistant" ? "reply-ellipsis" : "shortened-note";
      const wording =
        role === "assistant"
          ? "…"
          : "Shortened here. Some of this message is missing from this view.";
      expect(textOf(one(drawn, notice))).toBe(wording);
      expect(reads()).toEqual([]);
      await chooseOnMessage("Copy");
      await requested();
      expect(textOf(one(drawn, "copy-reading"))).toBe("Reading…");
      expect(native.announced).toEqual(["Reading…"]);
      await chooseOnMessage("Copy");
      expect(reads()).toHaveLength(1);
      expect(reads()[0]).toMatchObject({ type: "readHistoryItem", key: KEY });
      expect(native.copied).toEqual([]);
      read.resolve({ messages: [longRow(LONG, role)] });
      await settle(() => native.copied.length > 0);
      expect(native.copied).toEqual([LONG_SHOWN]);
      expect(native.announced).toEqual(["Reading…", "Copied text"]);
      expect(all(drawn, "copy-reading")).toHaveLength(0);
      expect(textOf(one(drawn, notice))).toBe(wording);
    },
  );

  it("reads a cut reply whole from Show all", async () => {
    const { drawn, read, reads, requested } = await longMessage();
    expect(all(drawn, "shortened-note")).toHaveLength(0);
    expect(textOf(one(drawn, "reply-ellipsis"))).toBe("…");
    expect(reads()).toEqual([]);
    await press(one(drawn, "reply-show-all"));
    await requested();
    await act(async () => {
      read.resolve({ messages: [longRow(LONG)] });
      await read.promise;
    });
    expect(one(drawn, "select-text-field").props.value).toBe(LONG_SHOWN);
  });

  it("reads the held bubble when two bot bubbles share a gateway row", async () => {
    const row = longRow();
    row.content.unshift({ type: "text", text: START });
    const { drawn, read, reads, requested } = await longMessage("assistant", [row]);
    const [first, second] = all(drawn, "turn-bot");
    await hold(drawn, first!);
    await choose("Copy");
    expect(native.copied).toEqual([START]);
    expect(reads()).toEqual([]);
    await hold(drawn, second!);
    await choose("Copy");
    await requested();
    await act(async () => {
      read.resolve({ messages: [row] });
      await read.promise;
    });
    expect(native.copied).toEqual([START, LONG_SHOWN]);
  });

  it("says why Copy failed and copies the start only when chosen", async () => {
    const { read, chooseOnMessage, requested } = await longMessage();
    await chooseOnMessage("Copy");
    await requested();
    read.reject(new GatewayError({ code: "UNAVAILABLE", message: `Read failed for ${SECRET}.` }));
    const failure = `Couldn't copy: The gateway answered: Read failed for ${REDACTED}. Only the start of this message is shown.`;
    await settle(() => native.announced.includes(failure));
    expect(sheet()).toEqual({ title: failure, choices: ["Copy shown text"] });
    expect(native.copied).toEqual([]);
    await choose("Copy shown text");
    await settle(() => native.copied.length > 0);
    expect(native.copied).toEqual([START]);
    expect(native.announced).toEqual(["Reading…", failure, "Copied part of the message"]);
  });

  it("F-243: scrubs a credential split before the gateway marker from both partial text actions", async () => {
    const tokenStart = EXCERPT_TOKEN.slice(0, -10);
    const words = `${"a".repeat(8_000 - tokenStart.length - 1)} `;
    const clipped = longRow(`${words}${tokenStart}${GATEWAY_CUT_NOTE}`, "assistant", true);
    const uncut = {
      ...longRow(`Uncut text ending in ${tokenStart}`),
      __openclaw: { id: "uncut", seq: 2 },
    };
    const { drawn, read, reads, requested } = await longMessage("assistant", [clipped, uncut]);
    const [shortened, full] = all(drawn, "turn-bot");

    await hold(drawn, full!);
    await choose("Copy");
    expect(native.copied).toEqual([`Uncut text ending in ${tokenStart}`]);
    expect(reads()).toEqual([]);

    await hold(drawn, shortened!);
    await choose("Copy");
    await requested();
    await act(async () => {
      read.resolve({ messages: [clipped, uncut] });
      await read.promise;
    });
    await choose("Copy shown text");
    const expected = `${words}${REDACTED}${GATEWAY_CUT_NOTE}`;
    expect(native.copied[1] === expected, "clipboard scrubs the split credential").toBe(true);

    await hold(drawn, shortened!);
    await choose("Select Text");
    expect(textOf(one(drawn, "select-partial"))).toContain(
      "Only the start of this message is shown.",
    );
    expect(
      one(drawn, "select-text-field").props.value === expected,
      "selection scrubs the split credential",
    ).toBe(true);
    await press(one(drawn, "select-copy"));
    expect(native.copied[2] === expected, "selection copies the scrubbed start").toBe(true);
  });

  it("F-243: Copy says Not connected while the gateway is still identifying itself", async () => {
    const { drawn, reads } = await longMessage();
    await hold(drawn, theirs(drawn));
    await drawn.update({
      state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: null } }),
    });
    await choose("Copy");
    expect(native.announced).toEqual(["Not connected"]);
    expect(native.copied).toEqual([]);
    expect(reads()).toEqual([]);
  });

  it.each([
    { change: "left", label: "leaving the chat" },
    { change: "covered", label: "covering and returning to the chat" },
    { change: "task", label: "the task session changes" },
    { change: "gateway", label: "the gateway changes" },
    { change: "message", label: "the message changes" },
  ] as const)("discards a Copy read after $label", async ({ change }) => {
    const { drawn, read, chooseOnMessage, requested } = await longMessage();
    await chooseOnMessage("Copy");
    await requested();
    if (change === "left") await act(async () => drawn.renderer.unmount());
    else if (change === "covered") {
      await drawn.update({ covered: true });
      await drawn.update({});
    } else {
      await drawn.update({
        state: (state) => {
          if (change === "gateway")
            return { ...state, connection: { ...state.connection, gatewayId: "other" } };
          const transcript = state.transcripts[KEY]!;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [KEY]:
                change === "task"
                  ? { ...transcript, sessionId: "new-session" }
                  : {
                      ...transcript,
                      items: transcript.items.map((item) => ({
                        ...item,
                        blocks: item.blocks.map((block) =>
                          block.kind === "text"
                            ? { ...block, text: `B${block.text.slice(1)}` }
                            : block,
                        ),
                      })),
                    },
            },
          };
        },
      });
    }
    await act(async () => {
      read.resolve({ messages: [longRow()] });
      await read.promise;
      await sleep(0);
    });
    if (change !== "left") expect(all(drawn, "copy-reading")).toHaveLength(0);
    expect(native.copied).toEqual([]);
    expect(native.announced).toEqual(["Reading…"]);
    expect(native.sheets).toHaveLength(1);
  });

  it("waits in Select Text, labels a second gateway cut as partial, retries, and quotes the selected tail", async () => {
    const { drawn, gateway, read, reads, chooseOnMessage, requested } = await longMessage();
    await chooseOnMessage("Select Text");
    await requested();
    expect(textOf(one(drawn, "select-reading"))).toBe("Reading…");
    expect(all(drawn, "select-text-field")).toHaveLength(0);
    expect(all(drawn, "add-to-chat")).toHaveLength(0);
    await act(async () => {
      read.resolve({ messages: [longRow(`${START}${GATEWAY_CUT_NOTE}`, "assistant", true)] });
      await read.promise;
    });
    expect(textOf(one(drawn, "select-partial"))).toBe(
      "Only the start of this message is shown. Couldn't read the rest: The gateway sends only the start of this message.",
    );
    expect(one(drawn, "select-text-field").props.value).toBe(START);
    expect(one(drawn, "select-copy").props.accessibilityLabel).toBe("Copy shown text");
    await press(one(drawn, "select-copy"));
    expect(native.copied).toEqual([START]);
    const retry = deferred<unknown>();
    const page = gateway.handlers["chat.history"]!;
    gateway.handlers["chat.history"] = (params) =>
      (params as { maxChars?: number }).maxChars === MAX_HISTORY_READ_CHARS
        ? retry.promise
        : page(params);
    const retryButton = one(drawn, "select-retry");
    expect(retryButton.props.accessibilityLabel).toBe("Try again");
    await press(retryButton);
    expect(reads()).toHaveLength(2);
    expect(textOf(one(drawn, "select-reading"))).toBe("Reading…");
    await act(async () => {
      retry.resolve({ messages: [longRow()] });
      await retry.promise;
    });
    const shown = one(drawn, "select-text-field");
    expect(shown.props).toMatchObject({ value: LONG_SHOWN, scrollEnabled: true });
    expect(all(drawn, "select-partial")).toHaveLength(0);
    const start = LONG_SHOWN.indexOf(END);
    await act(async () =>
      shown.props.onSelectionChange({
        nativeEvent: { selection: { start, end: start + END.length } },
      }),
    );
    await press(one(drawn, "add-to-chat"));
    expect(field(drawn).props.value).toBe(`> ${END}

`);
  });

  it("closing Select Text while reading leaves it closed when the gateway answers", async () => {
    const { drawn, read, chooseOnMessage, requested } = await longMessage();
    await chooseOnMessage("Select Text");
    await requested();
    await press(one(drawn, "select-text-done"));
    await act(async () => {
      read.resolve({ messages: [longRow()] });
      await read.promise;
      await sleep(0);
    });
    expect(all(drawn, "select-text-done")).toHaveLength(0);
    expect(native.copied).toEqual([]);
  });

  it("F-067: a shortened parent opens on its excerpt and Show all reads only that message", async () => {
    const follow = {
      role: "user",
      content: "Continue here",
      __openclaw: { id: "follow", replyToId: "long" },
    };
    const tail = "[Archive](https://example.com/archive)";
    const row = longRow(`${LONG} ${tail}`);
    const { drawn, reads, read, requested } = await longMessage("assistant", [row, follow]);
    await press(one(drawn, "reply-quote"));
    expect(textOf(one(drawn, "thread-parent"))).toContain(START);
    expect(textOf(one(drawn, "reply-thread"))).toContain(
      "Only the start of this message is shown.",
    );
    expect(reads()).toHaveLength(0);
    await press(one(drawn, "thread-show-all"));
    await requested();
    expect(reads()).toHaveLength(1);
    await act(async () => {
      read.resolve({ messages: [row, follow] });
      await read.promise;
    });
    await settle(() => all(drawn, "thread-show-all").length === 0);
    const whole = textOf(one(drawn, "thread-parent"));
    expect(whole).toContain(tail);
    expect(one(drawn, "thread-parent").findAllByProps({ accessibilityRole: "link" })).toHaveLength(
      0,
    );
    expect(whole).toContain(END);
    expect(whole).toContain(REDACTED);
    expect(whole).not.toContain(SECRET);
    expect(textOf(one(drawn, "thread-reply"))).toBe("Continue here");
  });

  it.each(["success", "refusal"])(
    "F-067: only one Show all read runs across rows and a reopened thread until %s",
    async (outcome) => {
      const parent = longRow();
      const reply = {
        ...longRow(`${START} Second message tail.`, "user"),
        __openclaw: { id: "follow", seq: 2, replyToId: "long" },
      };
      const messages = [parent, reply];
      const { drawn, reads, gateway, read, requested } = await longMessage("assistant", messages);
      await press(one(drawn, "reply-quote"));
      const buttons = () => all(drawn, "thread-show-all");
      expect(buttons()).toHaveLength(2);
      const [first, second] = buttons();
      await act(async () => {
        first!.props.onPress({ nativeEvent: {} });
        second!.props.onPress({ nativeEvent: {} });
      });
      await requested();
      expect(reads()).toHaveLength(1);
      expect(buttons().every((button) => button.props.disabled)).toBe(true);
      await press(one(drawn, "thread-close"));
      await press(one(drawn, "reply-quote"));
      expect(buttons().every((button) => button.props.disabled)).toBe(true);
      await press(buttons()[1]!);
      expect(reads()).toHaveLength(1);
      gateway.handlers["chat.history"] = () => ({ messages });
      await act(async () => {
        if (outcome === "refusal") read.reject(new Error("Gateway busy"));
        else read.resolve({ messages });
        await read.promise.catch(() => {});
      });
      await settle(() => buttons().every((button) => !button.props.disabled));
      expect(buttons()).toHaveLength(2);
      expect(textOf(one(drawn, "thread-parent"))).not.toContain(END);
      await press(buttons()[1]!);
      await settle(() => textOf(one(drawn, "thread-reply")).includes("Second message tail."));
      expect(reads()).toHaveLength(2);
    },
  );

  it("F-067: an unfinished expansion in a closed task leaves another task free to read", async () => {
    const follow = {
      role: "user",
      content: "Continue here",
      __openclaw: { id: "follow", replyToId: "long" },
    };
    const firstRows = [longRow(), follow];
    const secondRows = [longRow(`${START} Backup task tail.`), follow];
    const { client, drawn, reads, read, requested, gateway } = await longMessage(
      "assistant",
      firstRows,
    );
    const firstTaskHistory = gateway.handlers["chat.history"]!;
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === OTHER.key
        ? { messages: secondRows }
        : firstTaskHistory(params);
    client.openSession(OTHER.key);
    await settle(() => client.state.transcripts[OTHER.key]?.status === "ready");
    await press(one(drawn, "reply-quote"));
    await press(one(drawn, "thread-show-all"));
    await requested();
    await press(one(drawn, "thread-close"));
    await drawn.update({ task: OTHER });
    await press(one(drawn, "reply-quote"));
    const expand = one(drawn, "thread-show-all");
    expect(expand.props.disabled).toBe(false);
    await press(expand);
    await settle(() => textOf(one(drawn, "thread-parent")).includes("Backup task tail."));
    expect(reads()).toMatchObject([
      { key: KEY, priority: "low" },
      { key: OTHER.key, priority: "low" },
    ]);
    await act(async () => {
      read.resolve({ messages: firstRows });
      await read.promise;
    });
    expect(textOf(one(drawn, "thread-parent"))).not.toContain(END);
  });

  it("F-067: Reply still names the shortened message and its excerpt without a whole read", async () => {
    const { drawn, reads, chooseOnMessage, gateway } = await longMessage();
    await chooseOnMessage("Reply");
    expect(one(drawn, "reply-bar-text").props.numberOfLines).toBe(2);
    expect(textOf(one(drawn, "reply-bar-text"))).toBe(START);
    await type(drawn, "A follow-up");
    await press(one(drawn, "send"));
    await settle(() => sentTexts(gateway).length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({ replyToId: "long" });
    expect(reads()).toEqual([]);
  });
});

describe("touching and holding a message on iPhone (#54)", () => {
  it("F-243: opens the system's sheet headed by when the message was stored, with Reply, React, Copy and Select Text where the connection writes and the gateway has reactions", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    await hold(drawn, yours(drawn));
    expect(sheet()).toEqual({
      title: fullDate(AT),
      choices: ["Reply", "React", "Copy", "Select Text"],
    });
    await hold(drawn, theirs(drawn));
    expect(sheet()).toEqual({
      title: fullDate(AT + 60_000),
      choices: ["Reply", "React", "Copy", "Select Text"],
    });
    client.stop();
  });

  it("F-243: offers only what applies: Copy and Select Text on a connection that reads only, and no React where the gateway has no reactions", async () => {
    const reading = await opened({ readOnly: true });
    let drawn = await draw(reading.client);
    expect(all(drawn, "read-only")).toHaveLength(1);
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["Copy", "Select Text"]);
    drawn.renderer.unmount();
    reading.client.stop();

    const plain = await opened({ reactions: false });
    drawn = await draw(plain.client);
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["Reply", "Copy", "Select Text"]);
    plain.client.stop();
  });

  it("F-243: on an engine, whose messages keep no reply's reference, the sheet has no Reply; a gateway's still has it", async () => {
    const gateway = await opened();
    let drawn = await draw(gateway.client);
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["Reply", "React", "Copy", "Select Text"]);
    drawn.renderer.unmount();
    gateway.client.stop();

    const engine = await opened();
    drawn = await draw(engine.client, { engine: true });
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["React", "Copy", "Select Text"]);
    engine.client.stop();
  });

  it("opens nothing when the conversation scrolled under the finger, and a hold never moves the conversation", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    await hold(drawn, theirs(drawn), true);
    expect(native.sheets).toEqual([]);
    await hold(drawn, theirs(drawn));
    expect(native.sheets).toHaveLength(1);
    await choose("Cancel");
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    client.stop();
  });

  it("F-243: Copy puts the message's text on the clipboard as the desktop's Copy text takes it, scrubbed as the chat shows it, and says so", async () => {
    const { client, transcript } = await opened();
    const drawn = await draw(client);
    await hold(drawn, yours(drawn));
    await choose("Copy");
    // The desktop's Copy text takes `messageOf`'s text; the chat shows it scrubbed.
    await settle(() => native.copied.length === 1);
    const desktop = messageOf(transcript(), "u1")!.text;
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
    client.stop();
  });

  it("F-243: a deleted message can't be copied from an open menu", async () => {
    const { client, drawn } = await longMessage();
    await hold(drawn, theirs(drawn));
    await act(async () => {
      client.store.update((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [KEY]: { ...state.transcripts[KEY]!, items: [] } },
      }));
      chooseNow("Copy");
    });
    expect(native.copied).toEqual([]);
    expect(native.announced).not.toContain("Copied text");
    client.stop();
  });

  it("F-243: Select Text closes when the message is deleted", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    expect(all(drawn, "select-text")).toHaveLength(1);
    await act(async () => {
      client.store.update((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [KEY]: { ...state.transcripts[KEY]!, items: [] } },
      }));
    });
    expect(all(drawn, "select-text")).toHaveLength(0);
    client.stop();
  });

  it("F-243 F-260: Select Text shows the text to select; Add to Chat puts the selection into the composer as a block quote after the draft, and Copy copies the selection", async () => {
    native.reduceMotion = true;
    const { client, gateway } = await opened();
    const drawn = await draw(client);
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
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["Half a thought\n\n> It is 91% full.\n\nIs it?"]);
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["It is 91% full."]);
    expect(drawn.commands.some((command) => command.type === "readHistoryItem")).toBe(false);
    client.stop();
  });

  it("Select Text fades in until iOS has said Reduce Motion is off, and slides once it has", async () => {
    const answer = deferred<boolean>();
    native.reduceMotionAnswer = answer.promise;
    const { client } = await opened();
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    const modal = () => drawn.renderer.root.findByType("Modal" as never);
    // The sheet is shown with the motion iOS starts it with, before the answer comes.
    expect(modal().props).toMatchObject({ visible: true, animationType: "fade" });
    await act(async () => answer.resolve(false));
    expect(modal().props.animationType).toBe("slide");
    client.stop();
  });

  it("F-243: Select Text on a connection that reads only has Copy and no Add to Chat, and Done closes it", async () => {
    const { client } = await opened({ readOnly: true });
    const drawn = await draw(client);
    await hold(drawn, yours(drawn));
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
    client.stop();
  });

  it('F-260: a line starting with ">" typed in the composer is sent as written and reads as a block quote', async () => {
    const { client, gateway, transcript } = await opened();
    const drawn = await draw(client);
    await type(drawn, "> The disk is fine.\nAre you sure?");
    await press(one(drawn, "send"));
    await settle(() => sentTexts(gateway).length === 1);
    expect(sentTexts(gateway)).toEqual(["> The disk is fine.\nAre you sure?"]);
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["The disk is fine."]);
    client.stop();
  });

  it('F-260: your history\'s ">" lines read as block quotes, the lines between as written', async () => {
    const { client } = await opened({
      rows: [
        {
          role: "user",
          content: "> The disk is fine.\n> Mostly.\n\nAre you sure?",
          timestamp: AT,
          __openclaw: { id: "u1", seq: 1 },
        },
      ],
    });
    const drawn = await draw(client);
    expect(all(drawn, "sent-quote").map(textOf)).toEqual(["The disk is fine.\nMostly."]);
    expect(textOf(yours(drawn))).toBe("The disk is fine.\nMostly.Are you sure?");
    client.stop();
  });

  it("your message with no id from the gateway, which can't be held, keeps the system's own selection", async () => {
    const { client } = await opened({
      rows: [
        { role: "user", content: "Is the disk full?", timestamp: AT, __openclaw: { seq: 1 } },
        { role: "user", content: "And now?", timestamp: AT, __openclaw: { id: "u2", seq: 2 } },
      ],
    });
    const drawn = await draw(client);
    const bubbles = all(drawn, "turn-user");
    expect(bubbles).toHaveLength(2);
    const words = (bubble: ReactTestInstance) =>
      bubble.find((node) => (node.type as unknown) === "Text");
    // No id: no hold, and the system selects it. Held: Select Text does.
    expect(bubbles[0]!.props.onLongPress).toBeUndefined();
    expect(words(bubbles[0]!).props.selectable).toBe(true);
    expect(bubbles[1]!.props.onLongPress).toBeTypeOf("function");
    expect(words(bubbles[1]!).props.selectable).toBe(false);
    client.stop();
  });

  it("on the second bubble of a row of two around a tool call, Copy, Select Text, Reply and VoiceOver take that bubble's text; the reply and the reaction still name the row", async () => {
    const first = "First I'll look at the disk.";
    const second = `It is 91% full, ${SECRET}.`;
    const { client, gateway, transcript } = await opened({
      rows: [
        {
          role: "assistant",
          content: [
            { type: "text", text: first },
            { type: "toolCall", id: "c1", name: "exec", arguments: { command: "df -h /" } },
            { type: "text", text: second },
          ],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
      ],
    });
    gateway.handlers["session.reactions.set"] = () => ({
      messageId: "b1",
      reactions: summary("👍", "me"),
    });
    const drawn = await draw(client);
    const bubbles = all(drawn, "turn-bot");
    expect(bubbles.map(textOf)).toEqual([first, second.replace(SECRET, REDACTED)]);
    const shown = `It is 91% full, ${REDACTED}.`;
    await hold(drawn, bubbles[1]!);
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([shown]);
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("Select Text");
    expect(one(drawn, "select-text-field").props.value).toBe(shown);
    await press(one(drawn, "select-text-done"));
    // VoiceOver's Copy on a part of it.
    const part = all(drawn, "turn-bot")[1]!.find(
      (node) => typeof node.type === "string" && Array.isArray(node.props.accessibilityActions),
    );
    await act(async () =>
      part.props.onAccessibilityAction({ nativeEvent: { actionName: "copy" } }),
    );
    await settle(() => native.copied.length === 2);
    expect(native.copied[1]).toBe(shown);
    // Reply: the bar and the line above the reply in the outbox say this bubble; the reply names
    // the row.
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("Reply");
    expect(one(drawn, "reply-bar-text").children.join("")).toBe(shown);
    await type(drawn, "Clean it up");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect((gateway.calls("chat.send")[0] as { replyToId?: string }).replyToId).toBe("b1");
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(`Replying to Otto: ${shown}`);
    // A reaction on it names the row.
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("React");
    await choose(/Thumbs up/);
    await settle(() => gateway.calls("session.reactions.set").length === 1);
    expect(gateway.calls("session.reactions.set")[0]).toMatchObject({ messageId: "b1" });
    client.stop();
  });

  it("keeps a reply's chosen bubble with its message from Send until it has left the outbox, and nothing of one cleared unsent", async () => {
    const first = "First I'll look at the disk.";
    const second = "It is 91% full.";
    const asked = {
      role: "assistant",
      content: [
        { type: "text", text: first },
        { type: "toolCall", id: "c1", name: "exec", arguments: { command: "df -h /" } },
        { type: "text", text: second },
      ],
      timestamp: AT,
      __openclaw: { id: "b1", seq: 1 },
    };
    const { client, gateway, transcript } = await opened({ rows: [asked] });
    const drawn = await draw(client);
    // What the chat keeps of the bubbles replies were chosen on, as its messages see it.
    const kept = () =>
      (
        drawn.renderer.root.findAll((node) => node.props.env?.quoted instanceof Map)[0]?.props.env
          .quoted as ReadonlyMap<string, unknown>
      ).size;
    // Chosen and cleared unsent: nothing is kept for it.
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("Reply");
    expect(kept()).toBe(0);
    await press(one(drawn, "reply-clear"));
    await act(async () => {});
    expect(kept()).toBe(0);
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("Reply");
    await type(drawn, "Clean it up");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(`Replying to Otto: ${second}`);
    expect(kept()).toBe(1);
    // History holds the reply: it leaves the outbox, and what was kept for it goes.
    const sent = transcript().outbox[0]!;
    gateway.handlers["chat.history"] = () => ({
      messages: [
        asked,
        {
          role: "user",
          content: "Clean it up",
          timestamp: AT + 1,
          __openclaw: { id: "u2", idempotencyKey: sent.id, seq: 2, replyToId: "b1" },
        },
      ],
      hasMore: false,
    });
    gateway.emit("chat", {
      runId: transcript().runs.at(-1)!.id,
      sessionKey: KEY,
      seq: 2,
      state: "final",
    });
    await settle(() => transcript().outbox.length === 0);
    await act(async () => {});
    expect(kept()).toBe(0);
    client.stop();
  });

  it("gives each reply in the outbox the bubble it was chosen on, two replies to one row included", async () => {
    const first = "First I'll look at the disk.";
    const second = "It is 91% full.";
    const { client, gateway, transcript } = await opened({
      rows: [
        {
          role: "assistant",
          content: [
            { type: "text", text: first },
            { type: "toolCall", id: "c1", name: "exec", arguments: { command: "df -h /" } },
            { type: "text", text: second },
          ],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
      ],
    });
    const drawn = await draw(client);
    for (const [index, words] of [
      [0, "Why look?"],
      [1, "Clean it up"],
    ] as const) {
      await hold(drawn, all(drawn, "turn-bot")[index]!);
      await choose("Reply");
      await type(drawn, words);
      await press(one(drawn, "send"));
      // Its acknowledgement starts a run and changes what the next Send means.
      await settle(() => transcript().outbox[index]?.status === "sent");
    }
    expect(all(drawn, "reply-quote").map((node) => node.props.accessibilityLabel)).toEqual([
      `Replying to Otto: ${first}`,
      `Replying to Otto: ${second}`,
    ]);
    expect(
      (gateway.calls("chat.send") as Array<{ replyToId?: string }>).map((each) => each.replyToId),
    ).toEqual(["b1", "b1"]);
    client.stop();
  });

  it("keeps a reply's chosen bubble while its files are read, when Clear is pressed meanwhile", async () => {
    const first = "First I'll look at the disk.";
    const second = "It is 91% full.";
    const { client, gateway, transcript } = await opened({
      rows: [
        {
          role: "assistant",
          content: [
            { type: "text", text: first },
            { type: "toolCall", id: "c1", name: "exec", arguments: { command: "df -h /" } },
            { type: "text", text: second },
          ],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
      ],
    });
    const drawn = await draw(client);
    await hold(drawn, all(drawn, "turn-bot")[1]!);
    await choose("Reply");
    const reading = deferred<void>();
    native.reading = reading.promise;
    await act(async () => {
      drawn.attached.add(drawn.drafts.place(client.state.connection, KEY).key, [
        { uri: "file:///cache/df.txt", name: "df.txt", mimeType: "text/plain", bytes: 2 },
      ]);
    });
    await type(drawn, "Clean it up");
    await press(one(drawn, "send"));
    await press(one(drawn, "reply-clear"));
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    await act(async () => reading.resolve());
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect((gateway.calls("chat.send")[0] as { replyToId?: string }).replyToId).toBe("b1");
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(`Replying to Otto: ${second}`);
    client.stop();
  });

  it("F-283: a reaction chosen from a sheet opened earlier acts on the reaction as it is then", async () => {
    const { client, gateway } = await opened();
    gateway.handlers["session.reactions.set"] = () => ({ reactions: [] });
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("React");
    // While the sheet is open, the same person reacts with 👍 on another device.
    reactedElsewhere(gateway, "b1", summary("👍", "me"));
    await settle(() => client.state.transcripts[KEY]?.reactions?.b1?.[0]?.mine === true);
    await choose(/Thumbs up/);
    await settle(() => gateway.calls("session.reactions.set").length === 1);
    expect(gateway.calls("session.reactions.set")[0]).toMatchObject({ emoji: "👍", remove: true });
    client.stop();
  });

  it("holds a message of files alone as any other: Reply names its files, React, and VoiceOver's actions; no Copy or Select Text, with no words", async () => {
    const { client, gateway } = await opened({ rows: [sentRow("m1", "", [SHOT, NOTES])] });
    gateway.handlers["session.reactions.set"] = () => ({ reactions: summary("👍", "me") });
    const drawn = await draw(client);
    const files = one(drawn, "turn-user-files");
    // Its files keep their own parts for VoiceOver, each with the message's actions.
    expect(files.props.accessible).toBe(false);
    await hold(drawn, files);
    expect(sheet().choices).toEqual(["Reply", "React"]);
    await choose("Reply");
    expect(one(drawn, "reply-bar-text").children.join("")).toBe("shot.png, notes.txt");
    await hold(drawn, one(drawn, "turn-user-files"));
    await choose("React");
    await choose(/Thumbs up/);
    await settle(() => gateway.calls("session.reactions.set").length === 1);
    expect(gateway.calls("session.reactions.set")[0]).toMatchObject({ messageId: "row-m1" });
    expect(badges(drawn).map((badge) => badge.text)).toEqual(["👍1"]);
    // Drawn as the app draws them, each picture and file is VoiceOver's own, with the actions.
    const env = drawn.renderer.root.findAll((node) => node.props.env?.quoted instanceof Map)[0]!
      .props.env as MessageEnv;
    const { SentFiles } = await vi.importActual<{
      SentFiles: (props: Record<string, unknown>) => ReactElement;
    }>("../src/components/SentFiles.tsx");
    let parts!: ReactTestRenderer;
    await act(async () => {
      parts = create(
        createElement(
          RuntimeContext.Provider,
          { value: { client, send: async () => ({}), redact: (text: string) => text } as never },
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            createElement(
              HeldMessage,
              {
                env,
                messageId: "row-m1",
                text: "",
                parts: true,
                side: "user",
                testID: "held",
                style: {},
                children: null,
              },
              createElement(SentFiles, {
                taskKey: KEY,
                messageKey: null,
                files: [
                  { fileName: "shot.png", mimeType: "image/png", sizeBytes: 111 },
                  { fileName: "notes.txt", mimeType: "text/plain", sizeBytes: 10 },
                ],
                onScreen: false,
              }),
            ),
          ),
        ),
      );
    });
    const named = parts.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        ["sent-picture", "sent-file"].includes(node.props.testID as string),
    );
    expect(named).toHaveLength(2);
    for (const part of named)
      expect(part.props.accessibilityActions).toEqual([
        { name: "reply", label: "Reply" },
        { name: "react", label: "React" },
      ]);
    parts.unmount();
    client.stop();
  });

  it("Reply names the message above the composer with Clear, puts the focus in the field, and the message sent carries the reply as the desktop sends it", async () => {
    const { client, gateway, transcript } = await opened();
    const drawn = await draw(client);
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    expect(textOf(one(drawn, "reply-bar"))).toBe(`Replying to Otto${BOT_TEXT}`);
    expect(native.focused).toContain(input);
    // Clear takes it away; Reply again brings it back.
    await press(one(drawn, "reply-clear"));
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    await hold(drawn, yours(drawn));
    await choose("Reply");
    expect(one(drawn, "reply-bar-text").children.join("")).toBe(
      `Is the disk full?\nMy token is ${REDACTED}`,
    );
    await type(drawn, "Never mind the token");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect((gateway.calls("chat.send")[0] as { replyToId?: string }).replyToId).toBe("u1");
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    // In the outbox, the line above it says what it answers.
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(
      `Replying to You: Is the disk full?\nMy token is ${REDACTED}`,
    );
    // The next message is no reply.
    await type(drawn, "And another thing");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 2);
    expect((gateway.calls("chat.send")[1] as { replyToId?: string }).replyToId).toBeUndefined();
    client.stop();
  });

  it("a reply's target and Select Text stay with their task on its gateway: another task's chat, or the same task on another gateway, has neither, and sends no reply", async () => {
    const { client, gateway } = await opened();
    client.openSession(OTHER.key);
    await until(() => client.state.transcripts[OTHER.key]?.status === "ready");
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    // Select Text, open when the chat moves to another task, closes: its Add to Chat was for this one.
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    expect(all(drawn, "select-text")).toHaveLength(1);
    await drawn.update({ task: OTHER });
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    expect(all(drawn, "select-text")).toHaveLength(0);
    await type(drawn, "About the backups");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect((gateway.calls("chat.send")[0] as { replyToId?: string }).replyToId).toBeUndefined();
    // Back to the task on its gateway, both open again; then only the gateway changes.
    await drawn.update({});
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    await hold(drawn, theirs(drawn));
    await choose("Select Text");
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    expect(all(drawn, "select-text")).toHaveLength(1);
    const elsewhere = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-gateway" },
    });
    await drawn.update({ state: elsewhere });
    expect(draftKey(elsewhere(client.state).connection, KEY)).not.toBe(
      draftKey(client.state.connection, KEY),
    );
    expect(all(drawn, "reply-bar")).toHaveLength(0);
    expect(all(drawn, "select-text")).toHaveLength(0);
    client.stop();
  });

  it("a reply's target stays while a reconnect waits for the gateway to say who it is again, as the composer's draft does", async () => {
    const { client, gateway } = await opened();
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    named.resolve({ deviceId: "gateway-test" });
    await settle(() => client.state.connection.gatewayId === "gateway-test");
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    client.stop();
  });

  it.each(["gateway-test", "another-gateway"])(
    "F-067: an open thread waits for the reconnect to identify %s",
    async (deviceId) => {
      const reply = "Which volume?";
      const { client, gateway } = await opened({
        rows: [
          longRow(),
          { role: "user", content: reply, __openclaw: { id: "u2", replyToId: "long" } },
        ],
      });
      const drawn = await draw(client);
      await press(one(drawn, "reply-quote"));
      expect(textOf(one(drawn, "thread-reply"))).toBe(reply);
      expect(all(drawn, "thread-show-all")).toHaveLength(1);
      const named = deferred<unknown>();
      gateway.handlers["gateway.identity.get"] = () => named.promise;
      await act(async () => gateway.dropAll());
      await settle(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.gatewayId === null,
      );
      expect(textOf(one(drawn, "thread-reply"))).toBe(reply);
      expect(all(drawn, "thread-write")).toHaveLength(0);
      expect(all(drawn, "thread-show-all")).toHaveLength(0);
      named.resolve({ deviceId });
      await settle(() => client.state.connection.gatewayId === deviceId);
      if (deviceId === "gateway-test") {
        expect(textOf(one(drawn, "thread-reply"))).toBe(reply);
        expect(all(drawn, "thread-show-all")).toHaveLength(1);
        await press(one(drawn, "thread-write"));
        expect(textOf(one(drawn, "reply-bar-text"))).toBe(START);
      } else {
        expect(all(drawn, "reply-thread")).toHaveLength(0);
      }
    },
  );

  it("F-067: the quote, the parent count and the bot's own reply open the same thread without changing the draft", async () => {
    const answer = (id: string, text: string, replyToId?: string) => ({
      role: "assistant",
      content: text,
      __openclaw: { id, runId: "one-run" },
      ...(replyToId ? { openclawDelivery: { replyToId } } : {}),
    });
    const { client, gateway } = await opened({
      rows: [
        ...HISTORY,
        { role: "user", content: "Which volume?", __openclaw: { id: "u2", replyToId: "b1" } },
        {
          ...answer("progress", `Checking both volumes.${GATEWAY_CUT_NOTE}`),
          __openclaw: { id: "progress", runId: "one-run", truncated: true },
        },
        answer("a1", "The first volume.", "b1"),
        answer("a2", "A different answer.", "u1"),
      ],
    });
    const drawn = await draw(client);
    const quote = one(drawn, "reply-quote");
    expect(quote.props.accessibilityRole).toBe("button");
    expect(quote.props.accessibilityLabel).toContain("Replying to Otto:");
    await hold(drawn, all(drawn, "turn-user")[0]!);
    await choose("Reply");
    await type(drawn, "Keep my draft");
    const bar = textOf(one(drawn, "reply-bar"));
    const showsThread = () => {
      expect(textOf(one(drawn, "thread-parent"))).toContain("It is 91% full. See the report");
      expect(
        one(drawn, "thread-parent").findAllByProps({ accessibilityRole: "link" }).length,
      ).toBeGreaterThan(0);
      expect(all(drawn, "thread-reply").map(textOf)).toEqual([
        "Which volume?",
        "The first volume.",
      ]);
      expect(textOf(one(drawn, "reply-thread"))).toContain("2 replies");
      expect(textOf(one(drawn, "reply-thread"))).not.toContain("Truncated by the gateway");
    };
    await press(quote);
    showsThread();
    const modal = drawn.renderer.root.findByType("Modal" as never);
    expect(modal.props.allowSwipeDismissal).toBe(true);
    await act(async () => modal.props.onRequestClose());
    expect(all(drawn, "reply-thread")).toHaveLength(0);
    expect(field(drawn).props.value).toBe("Keep my draft");
    expect(textOf(one(drawn, "reply-bar"))).toBe(bar);
    await press(
      all(drawn, "thread-count-link").find(
        (node) => node.props.accessibilityLabel === "2 replies",
      )!,
    );
    showsThread();
    await press(one(drawn, "thread-close"));
    await press(all(drawn, "bot-reply-thread")[0]!);
    showsThread();
    await press(one(drawn, "thread-write"));
    expect(textOf(one(drawn, "reply-bar-text"))).toBe(BOT_TEXT);
    expect(field(drawn).props.value).toBe("Keep my draft");
    // Choosing Reply again on the same parent focuses the composer after the sheet put the keyboard away.
    await press(quote);
    native.focused = [];
    await press(one(drawn, "thread-write"));
    expect(native.focused).toContain(input);
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(gateway.calls("chat.send")[0]).toMatchObject({
      message: "Keep my draft",
      replyToId: "b1",
    });
    // A reply this phone just sent opens from its outbox quote, before history holds it.
    await press(all(drawn, "reply-quote").at(-1)!);
    expect(textOf(one(drawn, "thread-parent"))).toContain("It is 91% full. See the report");
    expect(textOf(one(drawn, "thread-outgoing"))).toBe("Keep my draft");
  });

  it("F-067: an error shown as a card gains no browser link when opened from a reply", async () => {
    const reason = "Read the [status page](https://example.com/status).";
    const { client } = await opened({
      rows: [
        HISTORY[0],
        {
          role: "assistant",
          content: [{ type: "text", text: reason }],
          stopReason: "error",
          errorMessage: reason,
          __openclaw: { id: "failed", seq: 2, runId: "failed-run" },
        },
        {
          role: "user",
          content: "What happened?",
          __openclaw: { id: "follow", seq: 3, replyToId: "failed" },
        },
      ],
    });
    const drawn = await draw(client);
    expect(all(drawn, "turn-bot")).toHaveLength(0);
    await press(one(drawn, "reply-quote"));
    const parent = one(drawn, "thread-parent");
    expect(parent.findAllByProps({ accessibilityRole: "link" })).toHaveLength(0);
    expect(textOf(parent)).toContain(reason);
  });

  it("F-067: a bot reply with two text blocks counts once and replies without IDs stay separate", async () => {
    const delivery = { replyToId: "b1" };
    const { client } = await opened({
      rows: [
        ...HISTORY,
        {
          role: "assistant",
          __openclaw: { id: "report", runId: "one-run" },
          openclawDelivery: delivery,
          content: [
            { type: "text", text: "The first volume is full." },
            { type: "text", text: "The second volume has room." },
          ],
        },
        ...["Checking the backup.", "The backup is complete."].map((content) => ({
          role: "assistant",
          __openclaw: { runId: "one-run" },
          openclawDelivery: delivery,
          content,
        })),
      ],
    });
    const drawn = await draw(client);
    const count = one(drawn, "thread-count-link");
    expect(count.props.accessibilityLabel).toBe("3 replies");
    await press(count);
    expect(textOf(one(drawn, "reply-thread"))).toContain("3 replies");
    expect(all(drawn, "thread-reply").map(textOf)).toEqual([
      "The first volume is full.",
      "The second volume has room.",
      "Checking the backup.",
      "The backup is complete.",
    ]);
  });

  it("F-067: a reply on its way opens on a file-only parent and counts only once the gateway accepts it", async () => {
    const fileName = "[notes](https://example.com/notes).txt";
    const { client, gateway, transcript } = await opened({
      rows: [sentRow("m1", "", [{ ...NOTES, fileName }])],
    });
    const ack = deferred<unknown>();
    gateway.handlers["chat.send"] = () => ack.promise;
    const drawn = await draw(client);
    await hold(drawn, one(drawn, "turn-user-files"));
    await choose("Reply");
    await type(drawn, "Please read this file");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(all(drawn, "thread-count-link")).toHaveLength(0);
    await press(one(drawn, "reply-quote"));
    expect(textOf(one(drawn, "thread-parent"))).toBe(fileName);
    expect(one(drawn, "thread-parent").findAllByProps({ accessibilityRole: "link" })).toHaveLength(
      0,
    );
    expect(textOf(one(drawn, "thread-outgoing"))).toBe("Please read this file");
    expect(textOf(one(drawn, "reply-thread"))).toContain("0 replies");
    await act(async () => {
      ack.resolve({ runId: "accepted-file-reply" });
      await ack.promise;
    });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(textOf(one(drawn, "reply-thread"))).toContain("1 reply");
    await press(one(drawn, "thread-close"));
    expect(one(drawn, "thread-count-link").props.accessibilityLabel).toBe("1 reply");
  });

  it("F-067: read-only threads label missing parents, previews and shortened replies, and close on leaving the chat", async () => {
    const fragment = EXCERPT_TOKEN.slice(0, 17);
    const { client } = await opened({
      readOnly: true,
      rows: [
        {
          role: "user",
          content: "Reply with a preview",
          __openclaw: {
            id: "one",
            replyToId: "older",
            replyToPreview: { senderLabel: "Otto", text: `The reference ends with ${fragment}` },
          },
        },
        {
          role: "user",
          content: "Reply without a preview",
          __openclaw: { id: "two", replyToId: "absent" },
        },
        {
          ...longRow(`Only this start ${fragment}${GATEWAY_CUT_NOTE}`, "assistant", true),
          openclawDelivery: { replyToId: "older" },
        },
      ],
    });
    const drawn = await draw(client);
    await press(all(drawn, "reply-quote")[0]!);
    expect(all(drawn, "thread-parent")).toHaveLength(0);
    expect(all(drawn, "thread-write")).toHaveLength(0);
    expect(textOf(one(drawn, "thread-preview"))).toBe(`The reference ends with ${REDACTED}`);
    const words = textOf(one(drawn, "reply-thread"));
    expect(words).toContain("Quoted excerpt");
    expect(words).toContain("no longer in the loaded history");
    expect(words).toContain("Only the start of this message is shown.");
    expect(words).not.toContain(fragment);
    await press(one(drawn, "thread-close"));
    await press(all(drawn, "reply-quote")[1]!);
    expect(all(drawn, "thread-preview")).toHaveLength(0);
    expect(textOf(one(drawn, "thread-reply"))).toBe("Reply without a preview");
    await drawn.update({ covered: true });
    await drawn.update({});
    expect(all(drawn, "reply-thread")).toHaveLength(0);
    expect(drawn.commands.some((command) => command.type === "sendMessage")).toBe(false);
  });

  it("a reply from any device shows the message it answers above it, in the gateway's words, scrubbed", async () => {
    const { client } = await opened({
      rows: [
        ...HISTORY,
        {
          role: "user",
          content: "Are you sure?",
          timestamp: AT + 120_000,
          __openclaw: {
            id: "u3",
            seq: 3,
            replyToId: "b1",
            replyToPreview: { text: `It is 91% full, ${SECRET}`, senderLabel: "Otto" },
          },
        },
        {
          role: "user",
          content: "And that one?",
          timestamp: AT + 180_000,
          __openclaw: { id: "u4", seq: 4, replyToId: "gone" },
        },
      ],
    });
    const drawn = await draw(client);
    expect(all(drawn, "reply-quote").map((node) => node.props.accessibilityLabel)).toEqual([
      `Replying to Otto: It is 91% full, ${REDACTED}`,
      "Replying to A message: a message no longer shown",
    ]);
    client.stop();
  });

  it("F-283: React offers the desktop's reactions; the badge shows at once with its count, is counted once when the gateway's word comes, and pressing yours again removes it", async () => {
    const { client, gateway } = await opened();
    const answer = deferred<unknown>();
    gateway.handlers["session.reactions.set"] = () => answer.promise;
    const drawn = await draw(client);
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
    await choose(/Thumbs up/);
    // At once, before the gateway answers.
    expect(badges(drawn)).toEqual([
      { label: "👍 1 reaction, yours among them. Remove yours", role: "button", text: "👍1" },
    ]);
    await settle(() => gateway.calls("session.reactions.set").length === 1);
    expect(gateway.calls("session.reactions.set")[0]).toEqual({
      sessionKey: KEY,
      messageId: "b1",
      emoji: "👍",
    });
    // The gateway's own event comes first: still one.
    reactedElsewhere(gateway, "b1", summary("👍", "me"));
    await settle(() => client.state.transcripts[KEY]?.reactions?.b1 !== undefined);
    expect(badges(drawn).map((badge) => badge.text)).toEqual(["👍1"]);
    answer.resolve({ reactions: summary("👍", "me") });
    await settle(() => native.announced.includes("Reacted 👍"));
    expect(badges(drawn).map((badge) => badge.text)).toEqual(["👍1"]);
    // Pressed again, yours goes, at once.
    gateway.handlers["session.reactions.set"] = () => {
      stored = {};
      return { reactions: [] };
    };
    await press(one(drawn, "reaction"));
    expect(badges(drawn)).toEqual([]);
    await settle(() => native.announced.includes("Removed 👍"));
    expect(gateway.calls("session.reactions.set")[1]).toEqual({
      sessionKey: KEY,
      messageId: "b1",
      emoji: "👍",
      remove: true,
    });
    expect(badges(drawn)).toEqual([]);
    client.stop();
  });

  it("F-283: a reaction the gateway refuses goes back, and the chat says why in the gateway's words, scrubbed", async () => {
    const { client, gateway } = await opened();
    const answer = deferred<unknown>();
    gateway.handlers["session.reactions.set"] = () => answer.promise;
    const drawn = await draw(client);
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Party/);
    expect(badges(drawn).map((badge) => badge.text)).toEqual(["🎉1"]);
    await settle(() => gateway.calls("session.reactions.set").length === 1);
    answer.reject(
      new GatewayError({ code: "INVALID_REQUEST", message: `Not for ${SECRET} today` }),
    );
    const words = `Couldn't react: Not for ${REDACTED} today`;
    await settle(() => native.announced.includes(words));
    expect(badges(drawn)).toEqual([]);
    expect(textOf(one(drawn, "reaction-refused"))).toBe(words);
    expect(native.announced).toContain(words);
    // The next choice takes the words away.
    gateway.handlers["session.reactions.set"] = () => ({ reactions: summary("🎉", "me") });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Party/);
    expect(all(drawn, "reaction-refused")).toHaveLength(0);
    client.stop();
  });

  it("F-283: reactions made elsewhere show under their message and go live; on a connection that reads only they are not buttons", async () => {
    const writing = await opened();
    let drawn = await draw(writing.client);
    expect(badges(drawn)).toEqual([]);
    reactedElsewhere(writing.gateway, "u1", summary("👀", "someone", "another"));
    await settle(() => writing.transcript().reactions?.u1 !== undefined);
    expect(badges(drawn)).toEqual([
      { label: "👀 2 reactions. Add yours", role: "button", text: "👀2" },
    ]);
    // Under your message, on your side.
    const row = one(drawn, "reactions");
    expect(row.props.style).toMatchObject({ justifyContent: "flex-end" });
    drawn.renderer.unmount();
    writing.client.stop();

    stored = {};
    const reading = await opened({ readOnly: true });
    drawn = await draw(reading.client);
    reactedElsewhere(reading.gateway, "b1", summary("🙏", "someone"));
    await settle(() => reading.transcript().reactions?.b1 !== undefined);
    expect(badges(drawn)).toEqual([{ label: "🙏 1 reaction", role: "image", text: "🙏1" }]);
    expect(one(drawn, "reaction").props.onPress).toBeUndefined();
    reading.client.stop();
  });

  it("F-283: a badge's press writes only as a sheet's choice would: on the gateway the chat was opened on, in front", async () => {
    const { client, gateway, transcript } = await opened();
    gateway.handlers["session.reactions.set"] = () => ({
      messageId: "u1",
      reactions: summary("👀", "someone", "me"),
    });
    const drawn = await draw(client);
    reactedElsewhere(gateway, "u1", summary("👀", "someone"));
    await settle(() => transcript().reactions?.u1 !== undefined);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    // A reconnect whose gateway hasn't said who it is yet: the badge stays, and writes nothing.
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
      { type: "setReaction", key: KEY, messageId: "u1", emoji: "👀", remove: false },
    ]);
    client.stop();
  });

  it("F-283: a message whose id names a property every object has, such as constructor, shows only its own reactions", async () => {
    stored = { toString: summary("🎉", "someone") };
    const { client } = await opened({
      rows: [
        {
          role: "user",
          content: "Is the disk full?",
          timestamp: AT,
          __openclaw: { id: "constructor", seq: 1 },
        },
        {
          role: "user",
          content: "And now?",
          timestamp: AT,
          __openclaw: { id: "toString", seq: 2 },
        },
      ],
    });
    const drawn = await draw(client);
    expect(all(drawn, "turn-user")).toHaveLength(2);
    expect(badges(drawn)).toEqual([
      { label: "🎉 1 reaction. Add yours", role: "button", text: "🎉1" },
    ]);
    client.stop();
  });

  it("in a bot's bubble, each sideways scroller's content takes the hold below the scroller, so it still scrolls, and a hold there opens the menu", async () => {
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
    const { client } = await opened({
      rows: [
        {
          role: "assistant",
          content: [{ type: "text", text: wide }],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
      ],
    });
    const drawn = await draw(client);
    const bubble = theirs(drawn);
    const scrollers = bubble.findAll(
      (node) => (node.type as unknown) === "ScrollView" && node.props.horizontal === true,
    );
    expect(scrollers).toHaveLength(2);
    for (const [scroller, word] of [
      [scrollers[0]!, "61%"],
      [scrollers[1]!, "df -h /"],
    ] as const) {
      // From a word in it, the first view upward that takes the hold is below the scroller.
      let holder = scroller.find(
        (node) => (node.type as unknown) === "Text" && textOf(node) === word,
      ).parent;
      while (holder && holder !== scroller && typeof holder.props.onLongPress !== "function")
        holder = holder.parent;
      expect(holder).not.toBe(scroller);
      expect(holder!.props).toMatchObject({ accessible: false, delayLongPress: 500 });
      const asked = native.sheets.length;
      await act(async () => {
        holder!.props.onPressIn({ nativeEvent: {} });
        holder!.props.onLongPress({ nativeEvent: {} });
      });
      expect(native.sheets, word).toHaveLength(asked + 1);
      expect(sheet().choices).toEqual(["Reply", "React", "Copy", "Select Text"]);
      await choose("Cancel");
    }
    // The link in the table keeps its own presses, below the hold.
    const link = bubble.find(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
    );
    expect(link.props.onPress).toBeTypeOf("function");
    expect(link.props.onLongPress).toBeTypeOf("function");
    client.stop();
  });

  it("VoiceOver has the sheet's choices as custom actions: on your bubble, and on each part of the bot's, whose link keeps its own presses", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    const offered = [
      { name: "reply", label: "Reply" },
      { name: "react", label: "React" },
      { name: "copy", label: "Copy" },
      { name: "select", label: "Select Text" },
    ];
    expect(yours(drawn).props).toMatchObject({ accessible: true, accessibilityActions: offered });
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
      yours(drawn).props.onAccessibilityAction({ nativeEvent: { actionName: "reply" } }),
    );
    expect(all(drawn, "reply-bar")).toHaveLength(1);
    expect(native.sheets).toEqual([]);
    client.stop();
  });

  it("a sheet acts only where it was opened: a choice once the chat left its task or its gateway, was put away or left the front does nothing", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    // Another task, not open here: the same message id there is not this one's, and with no
    // history drawn the sheet is put away.
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({ task: OTHER });
    expect(native.dismissed).toBe(1);
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    await drawn.update({});
    // Another gateway at the same address, with the same task and message ids: the open sheet
    // is put away, and its choice does nothing.
    await hold(drawn, theirs(drawn));
    await choose("React");
    const replaced = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: "gateway-replacement" },
    });
    await drawn.update({ state: replaced });
    expect(native.dismissed).toBe(2);
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    await drawn.update({});
    // A reconnect whose gateway hasn't said who it is yet: the sheet stays, and nothing that
    // writes goes, until it is the same one again.
    const naming = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
    });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({ state: naming });
    expect(native.dismissed).toBe(2);
    await choose(/Thumbs up/);
    expect(reactions()).toEqual([]);
    await drawn.update({});
    // The task's history gone with the chat still drawn: the sheet is put away, as what its
    // choices act in is let go, and its choice does nothing.
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: (state) => ({ ...state, transcripts: {} }) });
    expect(native.dismissed).toBe(3);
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
    expect(native.dismissed).toBe(4);
    await choose("Copy");
    await act(() => sleep(20));
    expect(native.copied).toEqual([]);
    expect(reactions()).toEqual([]);
    client.stop();
  });

  it("a sheet's choice made in the very commit that leaves its task or gateway, before the passive effects, does nothing", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    const reactions = () => drawn.commands.filter((command) => command.type === "setReaction");
    await hold(drawn, theirs(drawn));
    await choose("React");
    await drawn.update({ task: OTHER, during: () => chooseNow(/Thumbs up/) });
    await drawn.update({});
    await hold(drawn, theirs(drawn));
    await choose("React");
    const replaced = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: "gateway-replacement" },
    });
    await drawn.update({ state: replaced, during: () => chooseNow(/Thumbs up/) });
    await act(() => sleep(20));
    expect(reactions()).toEqual([]);
    client.stop();
  });

  it("Copy still copies while a reconnect waits for the gateway to say who it is", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    const naming = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
    });
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: naming });
    expect(native.dismissed).toBe(0);
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([BOT_TEXT]);
    client.stop();
  });

  it("a choice that writes, once the connection no longer writes, does nothing; Copy still copies", async () => {
    const { client } = await opened();
    const drawn = await draw(client);
    const reading = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, canWrite: false },
    });
    await hold(drawn, theirs(drawn));
    await drawn.update({ state: reading });
    expect(all(drawn, "read-only")).toHaveLength(1);
    const asked = native.sheets.length;
    await choose("React");
    expect(native.sheets).toHaveLength(asked);
    await hold(drawn, theirs(drawn));
    expect(sheet().choices).toEqual(["Copy", "Select Text"]);
    await drawn.update({});
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([BOT_TEXT]);
    client.stop();
  });

  it("Copy, Select Text and a reply's lines hide what the bubble hides: an address carrying a credential, written percent-encoded, is its link's text", async () => {
    const encoded = [...SECRET]
      .map((character) => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`)
      .join("");
    const linked = `See [the report](https://example.com/report?key=${encoded}) now.`;
    const { client, gateway } = await opened({
      rows: [
        {
          role: "assistant",
          content: [{ type: "text", text: linked }],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
        {
          role: "user",
          content: "Which one?",
          timestamp: AT + 60_000,
          __openclaw: {
            id: "u2",
            seq: 2,
            replyToId: "b1",
            replyToPreview: { text: linked, senderLabel: "Otto" },
          },
        },
      ],
    });
    const drawn = await draw(client);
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
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    expect(one(drawn, "reply-bar-text").children.join("")).toBe(hidden);
    expect(one(drawn, "reply-quote").props.accessibilityLabel).toBe(`Replying to Otto: ${hidden}`);
    gateway.handlers["chat.send"] = () => deferred<unknown>().promise;
    await type(drawn, "That one");
    await press(one(drawn, "send"));
    await settle(() => client.state.transcripts[KEY]!.outbox.length === 1);
    expect(all(drawn, "reply-quote").map((node) => node.props.accessibilityLabel)).toEqual([
      `Replying to Otto: ${hidden}`,
      `Replying to Otto: ${hidden}`,
    ]);
    expect(shownWords(drawn)).not.toContain(encoded);
    client.stop();
  });

  describe("a Send that waits for the gateway to say who it is again", () => {
    /** Drop the connection and hold the gateway's answer to who it is, as the reconnect asks. */
    async function reconnecting(client: ClawtrateClient, gateway: FakeGateway) {
      const named = deferred<unknown>();
      gateway.handlers["gateway.identity.get"] = () => named.promise;
      gateway.dropAll();
      await settle(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.gatewayId === null,
      );
      return async () => {
        named.resolve({ deviceId: "gateway-test" });
        await settle(() => client.state.connection.gatewayId === "gateway-test");
        await act(() => sleep(30));
      };
    }

    it("goes as the reply it was pressed with", async () => {
      const { client, gateway } = await opened();
      const drawn = await draw(client);
      await hold(drawn, theirs(drawn));
      await choose("Reply");
      await type(drawn, "Which backups?");
      const named = await reconnecting(client, gateway);
      await press(one(drawn, "send"));
      expect(all(drawn, "composer-waits")).toHaveLength(1);
      expect(gateway.calls("chat.send")).toEqual([]);
      await named();
      await settle(() => gateway.calls("chat.send").length === 1);
      expect(gateway.calls("chat.send")[0]).toMatchObject({
        message: "Which backups?",
        replyToId: "b1",
      });
      client.stop();
    });

    it('"Stop now" pressed as a reply during a run goes as the reply', async () => {
      const { client, gateway, transcript } = await opened();
      const drawn = await draw(client);
      await type(drawn, "Take your time");
      await press(one(drawn, "send"));
      await settle(() => transcript().outbox[0]?.status === "sent");
      await hold(drawn, theirs(drawn));
      await choose("Reply");
      await type(drawn, "Stop now");
      // The history read again after the reconnect is held, so the run still goes when Send does.
      const reread = deferred<unknown>();
      gateway.handlers["chat.history"] = () => reread.promise;
      const named = await reconnecting(client, gateway);
      await press(one(drawn, "send"));
      expect(all(drawn, "composer-waits")).toHaveLength(1);
      await named();
      expect(transcript().runs.map((run) => run.state)).toContain("running");
      reread.resolve({ messages: HISTORY, hasMore: false });
      await settle(() => gateway.calls("chat.send").length === 2);
      expect(gateway.calls("chat.send")[1]).toMatchObject({ message: "Stop now", replyToId: "b1" });
      expect(gateway.calls("chat.abort")).toEqual([]);
      client.stop();
    });

    it('"Stop now" pressed as no reply during a run stays Stop: the run ended meanwhile, nothing goes, and the words stay', async () => {
      const { client, gateway, transcript } = await opened();
      const drawn = await draw(client);
      await type(drawn, "Take your time");
      await press(one(drawn, "send"));
      await settle(() => transcript().outbox[0]?.status === "sent");
      await type(drawn, "Stop now");
      // The history read again after the reconnect is held, so the run still goes at the press.
      const reread = deferred<unknown>();
      gateway.handlers["chat.history"] = () => reread.promise;
      const named = await reconnecting(client, gateway);
      expect(transcript().runs.map((each) => each.state)).toContain("running");
      await press(one(drawn, "send"));
      expect(all(drawn, "composer-waits")).toHaveLength(1);
      // The run ends before the gateway says who it is.
      const run = transcript().runs.at(-1)!.id;
      gateway.emit("chat", { runId: run, sessionKey: KEY, seq: 2, state: "final" });
      await settle(() => transcript().runs.every((each) => each.state !== "running"));
      await named();
      reread.resolve({ messages: HISTORY, hasMore: false });
      await act(() => sleep(30));
      expect(gateway.calls("chat.send")).toHaveLength(1);
      expect(gateway.calls("chat.abort")).toEqual([]);
      expect(field(drawn).props.value).toBe("Stop now");
      client.stop();
    });

    it("pressed as a reply to one bubble, sends nothing once another bubble of its row is chosen meanwhile", async () => {
      const { client, gateway } = await opened({
        rows: [
          {
            role: "assistant",
            content: [
              { type: "text", text: "First I'll look at the disk." },
              { type: "toolCall", id: "c1", name: "exec", arguments: { command: "df -h /" } },
              { type: "text", text: "It is 91% full." },
            ],
            timestamp: AT,
            __openclaw: { id: "b1", seq: 1 },
          },
        ],
      });
      const drawn = await draw(client);
      await hold(drawn, all(drawn, "turn-bot")[0]!);
      await choose("Reply");
      await type(drawn, "Why look?");
      const named = await reconnecting(client, gateway);
      await press(one(drawn, "send"));
      expect(all(drawn, "composer-waits")).toHaveLength(1);
      // The other bubble of the same row, chosen while it waits, as VoiceOver offers it.
      const part = all(drawn, "turn-bot")[1]!.find(
        (node) => typeof node.type === "string" && Array.isArray(node.props.accessibilityActions),
      );
      await act(async () =>
        part.props.onAccessibilityAction({ nativeEvent: { actionName: "reply" } }),
      );
      expect(one(drawn, "reply-bar-text").children.join("")).toBe("It is 91% full.");
      await named();
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(field(drawn).props.value).toBe("Why look?");
      client.stop();
    });

    it("pressed as no reply, sends nothing once a reply is chosen meanwhile, and the words stay", async () => {
      const { client, gateway } = await opened();
      const drawn = await draw(client);
      await type(drawn, "Is it done?");
      const named = await reconnecting(client, gateway);
      await press(one(drawn, "send"));
      expect(all(drawn, "composer-waits")).toHaveLength(1);
      // Reply chosen while it waits, as VoiceOver offers it.
      await act(async () =>
        yours(drawn).props.onAccessibilityAction({ nativeEvent: { actionName: "reply" } }),
      );
      expect(all(drawn, "reply-bar")).toHaveLength(1);
      await named();
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(field(drawn).props.value).toBe("Is it done?");
      client.stop();
    });
  });

  it('"Stop now" written as a reply is sent as a reply during a run, as in the desktop\'s thread', async () => {
    const { client, gateway, transcript } = await opened();
    const drawn = await draw(client);
    await type(drawn, "Take your time");
    await press(one(drawn, "send"));
    await settle(() => transcript().outbox[0]?.status === "sent");
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    await type(drawn, "Stop now");
    await press(one(drawn, "send"));
    await settle(() => gateway.calls("chat.send").length === 2);
    expect(gateway.calls("chat.send")[1]).toMatchObject({ message: "Stop now", replyToId: "b1" });
    expect(gateway.calls("chat.abort")).toEqual([]);
    client.stop();
  });

  it("in dark, the badges, the quote and the reply bar take the dark palette, and their buttons keep 44-point targets", async () => {
    const { client, gateway } = await opened();
    gateway.handlers["session.reactions.set"] = () => ({ reactions: summary("👍", "me") });
    const drawn = await draw(client, { dark: true });
    await hold(drawn, theirs(drawn));
    await choose("React");
    await choose(/Thumbs up/);
    await hold(drawn, theirs(drawn));
    await choose("Reply");
    // The button is 44 points each way around its 28-point badge, with no slop to clip.
    const badge = one(drawn, "reaction");
    expect(badge.props.style).toMatchObject({ minHeight: 44, minWidth: 44 });
    expect(badge.props.hitSlop).toBeUndefined();
    expect(badge.findByType("View" as never).props.style).toMatchObject({
      minHeight: 28,
      backgroundColor: DARK["accent-soft"],
      borderColor: DARK["accent-line"],
    });
    const clear = one(drawn, "reply-clear");
    expect(clear.props.hitSlop).toBe(6);
    expect(clear.props.style({ pressed: false })).toMatchObject({
      width: 32,
      height: 32,
      backgroundColor: DARK["bg-bubble"],
    });
    expect(DARK["accent-soft"]).not.toBe(LIGHT["accent-soft"]);
    client.stop();
  });
});

describe("F-689: a held credential the gateway shortened, on iPhone (#1944)", () => {
  it("shows as ••• in its bubble and in what Copy takes", async () => {
    // The gateway's redaction keeps 6 and 4 of a stretch that looks like a key; one that starts
    // six characters into a credential leaves its first 12, "…" and its last 4.
    const cut = `${SECRET.slice(0, 12)}…${SECRET.slice(-4)}`;
    const shown = `The setup token was ${REDACTED}.`;
    const { client } = await opened({
      rows: [
        {
          role: "assistant",
          content: [{ type: "text", text: `The setup token was ${cut}.` }],
          timestamp: AT,
          __openclaw: { id: "b1", seq: 1 },
        },
      ],
    });
    const drawn = await draw(client);
    const [bubble] = all(drawn, "turn-bot");
    expect(textOf(bubble!)).toBe(shown);
    await hold(drawn, bubble!);
    await choose("Copy");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([shown]);
  });
});
