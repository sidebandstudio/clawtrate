// A long chat on iPhone while a reply streams (#55), rendered: the real chat and the bot's
// markdown over the real core client and bridge session, against the in-memory gateway core's own
// tests use, as in held-messages.test.ts. Each message, card and markdown drawn is counted, so a
// test can say what a streaming update drew again. kept.test.ts covers what is kept, apart from
// how it is drawn. Every name and text is invented.

import {
  AttachmentStore,
  createBridgeSession,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
  type Transcript,
  type TranscriptItem,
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
import { memoryStorage, sleep, until } from "../../../packages/core/test/fake-gateway.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as ActionCardModule from "../src/components/ActionCard.tsx";
import type * as MarkdownModule from "../src/components/Markdown.tsx";
import type * as MessagedCardModule from "../src/components/MessagedCard.tsx";
import type * as MessageActionsModule from "../src/components/MessageActions.tsx";
import type * as StatusLineModule from "../src/components/StatusLine.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { LINK_WORDS } from "../src/markdown.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  copied: [] as string[],
  /**
   * What was drawn, in order: a message, its markdown, your words, an action's card, a message
   * between bots, the status line.
   */
  drew: [] as string[],
  /** The addresses handed to the system to open. */
  opened: [] as string[],
  /** What the chat asked core to do. */
  sent: [] as { type: string }[],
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
    Linking: {
      openURL: async (url: string) => {
        native.opened.push(url);
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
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
// Each drawn as it is, and counted.
vi.mock("../src/components/Markdown.tsx", async (load) => {
  const real = await load<typeof MarkdownModule>();
  return {
    Markdown: (props: { text: string }) => {
      native.drew.push(`markdown ${props.text}`);
      return real.Markdown(props);
    },
  };
});
vi.mock("../src/components/MessageActions.tsx", async (load) => {
  const { createElement } = await import("react");
  const real = await load<typeof MessageActionsModule>();
  return {
    ...real,
    HeldMessage: (props: Parameters<typeof real.HeldMessage>[0]) => {
      native.drew.push(`message ${props.messageId ?? "live"}`);
      return createElement(real.HeldMessage, props);
    },
    SentText: (props: Parameters<typeof real.SentText>[0]) => {
      native.drew.push(`yours ${props.text}`);
      return createElement(real.SentText, props);
    },
  };
});
vi.mock("../src/components/StatusLine.tsx", async (load) => {
  const { createElement } = await import("react");
  const real = await load<typeof StatusLineModule>();
  return {
    ...real,
    StatusLine: (props: Parameters<typeof real.StatusLine>[0]) => {
      native.drew.push(`line ${props.line.text}`);
      return createElement(real.StatusLine, props);
    },
  };
});
vi.mock("../src/components/ActionCard.tsx", async (load) => {
  const { createElement } = await import("react");
  const real = await load<typeof ActionCardModule>();
  return {
    ...real,
    ActionCard: (props: Parameters<typeof real.ActionCard>[0]) => {
      native.drew.push(`card ${props.row.id}`);
      return createElement(real.ActionCard, props);
    },
  };
});

vi.mock("../src/components/MessagedCard.tsx", async (load) => {
  const { createElement } = await import("react");
  const real = await load<typeof MessagedCardModule>();
  return {
    ...real,
    MessagedCard: (props: Parameters<typeof real.MessagedCard>[0]) => {
      native.drew.push(`messaged ${props.viewKey}`);
      return createElement(real.MessagedCard, props);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Which of `refs` still point to something once nothing else holds what they point to. */
async function kept(refs: WeakRef<object>[]): Promise<number> {
  // Node's own, read as the test runs: React Native's types are this file's (tsconfig.render.json).
  const v8 = await vi.importActual<{ setFlagsFromString: (flags: string) => void }>("node:v8");
  const vm = await vi.importActual<{ runInNewContext: (code: string) => unknown }>("node:vm");
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  for (let tries = 0; tries < 10 && refs.some((ref) => ref.deref() !== undefined); tries += 1) {
    // A WeakRef holds its target until the job that read it ends.
    await new Promise<void>((done) => setTimeout(() => done(), 0));
    gc();
  }
  return refs.filter((ref) => ref.deref() !== undefined).length;
}

/** A credential this device learns only after the chat has drawn the rows that carry it. */
const TOKEN = "device-token-4b8e1d07";
const AT = 1_800_000_000_000;
const RUN = "run-live";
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
  status: "running",
  unread: false,
};

const user = (id: string, seq: number, content: string) => ({
  role: "user",
  content,
  timestamp: AT + seq * 1000,
  __openclaw: { id, seq },
});
const assistant = (id: string, seq: number, content: unknown[]) => ({
  role: "assistant",
  content,
  timestamp: AT + seq * 1000,
  __openclaw: { id, seq, runId: "run-0" },
});
const words = (text: string) => ({ type: "text", text });
/**
 * Earlier turns: your message, the bot's answer with a link and a read, the read's result, and
 * more; the credential in your words, the link's address, the read's file and its result.
 */
const HISTORY = [
  user("u1", 1, `Is the disk full?\nMy token is ${TOKEN}`),
  assistant("a1", 2, [
    words(`It is 91% full. See [the report](https://example.com/report?t=${TOKEN}).`),
    { type: "toolCall", id: "c1", name: "read", arguments: { path: `notes/${TOKEN}.md` } },
  ]),
  {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "read",
    content: [{ type: "text", text: `first line\nThe token is ${TOKEN}` }],
    isError: false,
    timestamp: AT + 3000,
    __openclaw: { id: "r1", seq: 3, runId: "run-0" },
  },
  assistant("a2", 4, [words("The **library** is the largest. Shall I look at the backups?")]),
  user("u2", 5, "Yes, the backups."),
];

beforeEach(() => {
  native.sheets = [];
  native.copied = [];
  native.drew = [];
  native.opened = [];
  native.sent = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? { scrollTo: () => {}, scrollToEnd: () => {} } : null;

/** The bot the chat is with, its task, and the state as the chat is given it. */
type Screen = {
  bot?: typeof BOT;
  task?: Task;
  state?: (state: ClawtrateState) => ClawtrateState;
  onTasks?: () => void;
};

/**
 * The chat open on a task with this history, whose run streams its reply, drawn from the client's
 * state, first as `first` says.
 */
async function opened(history: unknown[] = HISTORY, first: Screen = {}) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  const { client } = await openTask({ gateway });
  const secrets = createSecrets();
  const session = createBridgeSession(client);
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      native.sent.push(command);
      return session.apply(command);
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  const theme = themeFor("light");
  function Live({ bot = BOT, task = TASK, state: shape, onTasks }: Screen) {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    // Keyed by task, as the app draws it.
    return createElement(Chat, {
      key: task.key,
      state: shape ? shape(state) : state,
      bot,
      task,
      now: AT + 600_000,
      onBack: () => {},
      onRead: () => {},
      onTasks,
    });
  }
  const tree = (screen: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: theme }, createElement(Live, screen)),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(first), { createNodeMock });
  });
  for (const line of all(renderer, "run-line"))
    if (line.props.accessibilityState?.expanded === false) await press(line);
  /** The chat drawn again, with this bot and state. */
  const redraw = (screen: Screen) => act(async () => renderer.update(tree(screen)));
  let seq = 0;
  let written = "";
  /** The run says what it did. */
  const emit = (kind: string, data: Record<string, unknown>) =>
    act(async () => {
      gateway.emit("agent", agentEvent(RUN, (seq += 1), kind, data, KEY));
      await sleep(20);
    });
  /** The run writes `more`: one update of the streaming reply. */
  const stream = (more: string) => {
    written += more;
    return emit("assistant", { text: written, delta: more });
  };
  await emit("lifecycle", { phase: "start" });
  return { client, gateway, renderer, secrets, emit, stream, redraw };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string, within?: ReactTestInstance) => {
  const found = (within ?? renderer.root).findAll(
    (node) => typeof node.type === "string" && node.props.testID === id,
  );
  expect(found, id).toHaveLength(1);
  return found[0]!;
};

const LONG_BOT = {
  ...BOT,
  name: "The caretaker of the media box, backups and certificates. ".repeat(5).trim(),
};

describe("a bot conversation's bounds on iPhone", () => {
  it("F-427: reserves room for Back and More and keeps the whole accessible title", async () => {
    const { client, renderer } = await opened([], { bot: LONG_BOT, onTasks: vi.fn() });
    try {
      const title = one(renderer, "title-pill");
      const row = one(renderer, "chat-header");
      const back = one(renderer, "back", row);
      const more = one(renderer, "chat-more", row);
      expect(back.props.onPress).toBeTypeOf("function");
      expect(title.props.accessibilityLabel).toBe(LONG_BOT.name);
      expect(title.props.style({ pressed: false })).toMatchObject({ maxWidth: "100%" });
      const backBox = back.props.style({ pressed: false });
      const moreBox = more.props.style;
      expect(row.props.style.paddingHorizontal).toBeGreaterThanOrEqual(
        backBox.left + backBox.width,
      );
      expect(row.props.style.paddingHorizontal).toBeGreaterThanOrEqual(
        moreBox.right + moreBox.width,
      );
      expect(title.find((node) => String(node.type) === "Text").props).toMatchObject({
        numberOfLines: 1,
        maxFontSizeMultiplier: 2,
      });
      expect(more.props.accessibilityLabel).toBe("More chat actions");
      expect(more.props.onChoose).toBeTypeOf("function");
    } finally {
      await act(async () => renderer.unmount());
      client.stop();
    }
  });

  it("bounds the read-only notice and scrolls its text and action together below the chat", async () => {
    const { client, renderer } = await opened([], {
      bot: LONG_BOT,
      state: (state) => ({ ...state, connection: { ...state.connection, canWrite: false } }),
    });
    try {
      const viewport = one(renderer, "read-only-scroll");
      expect(viewport.type).toBe("ScrollView");
      expect(viewport.props.style).toMatchObject({ flexGrow: 0, maxHeight: "35%" });
      const screen = renderer.root.find((node) => String(node.type) === "SafeAreaView");
      expect(screen.children.at(-1)).toBe(viewport);
      expect(one(renderer, "read-only", viewport).props.accessibilityLabel).toContain(
        LONG_BOT.name,
      );
      expect(one(renderer, "read-only-ask", viewport).props.accessibilityLabel).toBe(
        "Request access",
      );
    } finally {
      await act(async () => renderer.unmount());
      client.stop();
    }
  });
});

/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** Touch and hold, the conversation still under the finger. */
const hold = (node: ReactTestInstance) =>
  act(async () => {
    node.props.onPressIn({ nativeEvent: {} });
    node.props.onLongPress({ nativeEvent: {} });
  });
/** Choose in the last sheet by the words on its button. */
async function choose(label: string) {
  const last = native.sheets.at(-1)!;
  const index = last.options.options.indexOf(label);
  expect(index, label).toBeGreaterThanOrEqual(0);
  await act(async () => last.choose(index));
}
/** Everything drawn that a person can read or hear: text, accessible names and fields. */
function shownWords(renderer: ReactTestRenderer): string {
  const labels = renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  const values = renderer.root
    .findAll((node) => typeof node.props.value === "string")
    .map((node) => node.props.value as string);
  return [textOf(renderer.root), ...labels, ...values].join("\n");
}
/**
 * `run` with no stack kept by any error made meanwhile. React's development build keeps with each
 * element the stack it was made on, and with that stack the draw's functions and what they hold;
 * the app's release build keeps none. V8 takes a stack only while the limit is a number of its own.
 */
async function withoutStacks(run: () => Promise<void>) {
  const limit = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit")!;
  Object.defineProperty(Error, "stackTraceLimit", {
    configurable: true,
    get: () => 0,
    set: () => {},
  });
  try {
    await run();
  } finally {
    Object.defineProperty(Error, "stackTraceLimit", limit);
  }
}

/**
 * The state as the chat is given it, with what a test changes of the task's transcript: an
 * item's words or time corrected, its reactions, or the transcript gone. Each item is the same
 * object while nothing of it changes, and each transcript given is watched (`given`).
 */
function shaping() {
  const fix = {
    texts: new Map<string, string>(),
    at: new Map<string, number>(),
    reactions: undefined as Transcript["reactions"],
    session: undefined as string | undefined,
    gone: false,
  };
  const copies = new WeakMap<TranscriptItem, { as: string; item: TranscriptItem }>();
  const given: WeakRef<object>[] = [];
  const copy = (item: TranscriptItem) => {
    const id = item.messageId ?? item.id;
    const [text, at] = [fix.texts.get(id), fix.at.get(id)];
    const as = `${text}|${at}`;
    const found = copies.get(item);
    if (found?.as === as) return found.item;
    const made = {
      ...item,
      ...(at === undefined ? {} : { timestamp: at }),
      blocks: item.blocks.map((block) =>
        block.kind === "text" && text !== undefined ? { ...block, text } : block,
      ),
    };
    copies.set(item, { as, item: made });
    return made;
  };
  const shape = (state: ClawtrateState): ClawtrateState => {
    const { [KEY]: transcript, ...others } = state.transcripts;
    if (!transcript || fix.gone) return { ...state, transcripts: others };
    const shown = {
      ...transcript,
      items: transcript.items.map(copy),
      ...(fix.reactions ? { reactions: fix.reactions } : {}),
      ...(fix.session ? { sessionKey: fix.session } : {}),
    };
    given.push(new WeakRef(shown));
    return { ...state, transcripts: { ...others, [KEY]: shown } };
  };
  return { fix, shape, given };
}

/** Links the bot's markdown hands to the system. */
const links = (renderer: ReactTestRenderer) =>
  renderer.root.findAll(
    (node) => typeof node.type === "string" && node.props.accessibilityRole === "link",
  );

describe("#55: a long chat while a reply streams", () => {
  it("draws again only the streaming reply: every message, its markdown and every card stay as drawn", async () => {
    const { client, renderer, stream } = await opened();
    await stream("Looking at");
    await until(() => all(renderer, "turn-bot").some((node) => textOf(node) === "Looking at"));
    // From opening through the run's start and its first words, each was drawn once.
    expect(native.drew).toEqual(
      expect.arrayContaining(["message u1", "message a1", "card c1", "message a2", "message u2"]),
    );
    expect(new Set(native.drew).size).toBe(native.drew.length);

    native.drew = [];
    await stream(" the backups.");
    // The streaming reply is drawn again, with what it wrote; nothing else is.
    expect(native.drew).toEqual(["message live", "markdown Looking at the backups."]);
    expect(all(renderer, "turn-bot").map(textOf)).toContain("Looking at the backups.");
    client.stop();
  });

  it("keeps an opened live action as drawn while the reply streams", async () => {
    const { client, renderer, stream, emit } = await opened();
    await emit("tool", {
      phase: "start",
      name: "read",
      toolCallId: "live-read",
      args: { path: "backups.md" },
    });
    await press(one(renderer, "running"));
    expect(native.drew).toContain("card live-read");
    await emit("tool", {
      phase: "result",
      name: "read",
      toolCallId: "live-read",
      result: "Two backups.",
    });
    await stream("Looking at");
    native.drew = [];
    await stream(" the backups.");
    expect(native.drew).toEqual(["message live", "markdown Looking at the backups."]);
    await press(one(renderer, "running"));
    client.stop();
  });

  it("F-439: draws again only the Messaged card whose recipient's run changed, and none while the reply streams", async () => {
    const send = (id: string, agentId: string, runId: string, seq: number) => [
      assistant(`s${seq}`, seq, [
        {
          type: "toolCall",
          id,
          name: "sessions_send",
          arguments: { agentId, message: `Have a look, ${agentId}.`, timeoutSeconds: 0 },
        },
      ]),
      {
        role: "toolResult",
        toolCallId: id,
        toolName: "sessions_send",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "accepted",
              runId,
              sessionKey: `agent:${agentId}:main`,
            }),
          },
        ],
        details: { sessionKey: `agent:${agentId}:main` },
        isError: false,
        timestamp: AT + (seq + 1) * 1000,
        __openclaw: { id: `t${seq}`, seq: seq + 1, runId: "run-0" },
      },
    ];
    const history = [
      ...HISTORY,
      ...send("m1", "marlow", "run-m", 6),
      ...send("m2", "pip", "run-p", 8),
    ];
    const { client, gateway, renderer, stream } = await opened(history);
    await until(() => all(renderer, "messaged-card").length === 2);
    await stream("Looking");
    await until(() => all(renderer, "turn-bot").some((node) => textOf(node) === "Looking"));
    native.drew = [];
    await stream(" again.");
    expect(native.drew).toEqual(["message live", "markdown Looking again."]);
    native.drew = [];
    // Pip's run starts: its card alone is drawn again, Working.
    await act(async () => {
      gateway.emit(
        "agent",
        agentEvent("run-p", 1, "lifecycle", { phase: "start" }, "agent:pip:main"),
      );
      await sleep(20);
    });
    expect(native.drew).toEqual(["messaged call:m2"]);
    expect(
      all(renderer, "messaged-toggle").map((node) => node.props.accessibilityLabel as string),
      // The gateway listed no bots here: each is named by its id, as on the desktop.
    ).toEqual([
      "Messaged marlow: Have a look, marlow. Sent.",
      "Messaged pip: Have a look, pip. Working.",
    ]);
    client.stop();
  });

  it("draws the status line again only when its phrase changes, and nothing else for it", async () => {
    const { client, renderer, stream, emit } = await opened();
    await stream("Looking at");
    await until(() => all(renderer, "turn-bot").some((node) => textOf(node) === "Looking at"));
    // Drawn once for each phrase it has said.
    const said = native.drew.filter((each) => each.startsWith("line"));
    expect(said.slice(-2)).toEqual(["line Thinking", "line Writing"]);
    expect(new Set(said).size).toBe(said.length);
    native.drew = [];
    // The reply streams on, the phrase the same: the line isn't drawn again.
    await stream(" the backups.");
    expect(native.drew).toEqual(["message live", "markdown Looking at the backups."]);
    native.drew = [];
    // An action starts: the line alone is drawn again, with its words.
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c9", args: { command: "ls" } });
    expect(native.drew).toEqual([`line ${textOf(one(renderer, "running-text"))}`]);
    expect(native.drew).not.toEqual(["line Writing"]);
    client.stop();
  });

  it("a credential learned after its rows were drawn is gone from them at the next draw, though they didn't change: text, names, links, Copy, Copy result, Raw and Select Text", async () => {
    const { client, renderer, secrets, stream } = await opened();
    await stream("Looking.");
    const line = () =>
      all(renderer, "action-line").find((node) =>
        (node.props.accessibilityLabel as string).startsWith("Read"),
      )!;
    // Drawn before this device knows it: the credential shows, as any other words.
    expect(shownWords(renderer)).toContain(TOKEN);
    expect(line().props.accessibilityLabel).toContain(TOKEN);
    expect(links(renderer)).toHaveLength(1);
    // Raw open on the read, as the reader left it.
    await press(line());
    await press(one(renderer, "action-tab-raw"));
    await until(() => textOf(one(renderer, "action-raw")).includes(TOKEN));

    // The device learns it, and the reply streams on: none of those rows changed.
    secrets.learn("connection", JSON.stringify({ token: TOKEN }));
    native.drew = [];
    await stream(" Still looking.");
    expect(native.drew).toContain("message u1");

    const shown = shownWords(renderer);
    expect(shown).not.toContain(TOKEN);
    expect(shown).toContain(`My token is ${REDACTED}`);
    expect(line().props.accessibilityLabel).not.toContain(TOKEN);
    expect(textOf(one(renderer, "action-raw"))).not.toContain(TOKEN);
    expect(links(renderer)).toHaveLength(0);
    // Copy result, on the read's card.
    await hold(line());
    await choose("Copy result");
    // Copy, on the bot's message; Select Text, on yours.
    const bubble = all(renderer, "turn-bot").find((node) => textOf(node).startsWith("It is 91%"))!;
    await hold(bubble);
    await choose("Copy");
    await hold(all(renderer, "turn-user").find((node) => textOf(node).startsWith("Is the disk"))!);
    await choose("Select Text");
    expect(native.copied).toHaveLength(2);
    for (const copied of native.copied) expect(copied).not.toContain(TOKEN);
    expect(native.copied[0]).toContain(REDACTED);
    expect(one(renderer, "select-text-field").props.value).toBe(
      `Is the disk full?\nMy token is ${REDACTED}`,
    );
    client.stop();
  });

  it("draws a kept row again when pictures come on screen, the files' connection or the bot's name changes", async () => {
    const shelf = {
      kind: "image",
      fileName: "shelf.png",
      contentType: "image/png",
      sizeBytes: 10,
      url: "media://inbound/shelf-1",
    };
    const report = {
      artifactId: "artifact-1",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 10,
    };
    const history = [
      { ...user("u1", 1, "Here is the shelf."), __openclaw: { id: "u1", seq: 1, media: [shelf] } },
      assistant("a1", 2, [
        words("Two looks."),
        { type: "toolCall", id: "c1", name: "read", arguments: { path: "notes/shelf.md" } },
      ]),
      // A turn of its own, from another run.
      {
        ...assistant("a2", 3, [
          { type: "toolCall", id: "c2", name: "exec", arguments: { command: "ls /srv" } },
          { type: "attachment", attachment: report },
        ]),
        __openclaw: { id: "a2", seq: 3, runId: "run-1" },
      },
    ];
    const { client, renderer, redraw } = await opened(history);
    const host = (type: string) => renderer.root.findAll((node) => (node.type as unknown) === type);
    // Your picture is read once its message is on screen.
    const pictures = () => host("SentFiles")[0]!;
    expect(pictures().props.onScreen).toBe(false);
    const lay = (node: ReactTestInstance, y: number, height: number) =>
      act(async () =>
        node.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height } } }),
      );
    await lay(one(renderer, "transcript"), 0, 700);
    let row = pictures();
    while (!row.props.onLayout) row = row.parent!;
    await lay(row, 40, 160);
    expect(pictures().props.onScreen).toBe(true);

    // The bot's files load only on an https gateway.
    expect(host("BotFiles")[0]!.props.canLoad).toBe(false);
    const secure = (state: ClawtrateState) => ({
      ...state,
      connection: { ...state.connection, gatewayUrl: "wss://gateway.example" },
    });
    await redraw({ state: secure });
    expect(host("BotFiles")[0]!.props.canLoad).toBe(true);

    // Its files say which read of the history they come from: a copy of the items no read gave
    // comes from none.
    const read0 = host("BotFiles")[0]!.props.drawnOn;
    const copied = (state: ClawtrateState) => {
      const transcript = state.transcripts[KEY]!;
      const items = [...transcript.items];
      return { ...secure(state), transcripts: { [KEY]: { ...transcript, items } } };
    };
    await redraw({ state: copied });
    expect(host("BotFiles")[0]!.props.drawnOn).not.toBe(read0);

    // Actions from separate runs have separate disclosures and keep their own corners.
    const read = () =>
      all(renderer, "action-card").find((node) =>
        (
          node.findAllByProps({ testID: "action-line" })[0]!.props.accessibilityLabel as string
        ).includes("shelf.md"),
      )!;
    const corner = () =>
      (read().props.style as { borderBottomLeftRadius: number }).borderBottomLeftRadius;
    const rounded = corner();
    const without = (state: ClawtrateState) => {
      const transcript = state.transcripts[KEY]!;
      const items = transcript.items.filter((item) => !item.id.startsWith("a2"));
      return { ...secure(state), transcripts: { [KEY]: { ...transcript, items } } };
    };
    await redraw({ state: without });
    expect(corner()).toBe(rounded);

    // The bot is renamed: a reply to its message names it as it is called now.
    await redraw({ state: without, bot: { ...BOT, name: "Pip" } });
    await hold(all(renderer, "turn-bot").find((node) => textOf(node) === "Two looks.")!);
    await choose("Reply");
    expect(textOf(one(renderer, "reply-bar"))).toContain("Replying to Pip");
    client.stop();
  });
  it("reads the rows' order only for a row whose height changed while a reader's place can be returned to, not for each row's first layout", async () => {
    const history = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0
        ? user(`u${i}`, i + 1, `Question ${i}`)
        : assistant(`a${i}`, i + 1, [words(`Answer ${i}`)]),
    );
    const { client, renderer } = await opened(history);
    // Each time the rows' order is made: the rows mapped to their keys (`rowKey`).
    let reads = 0;
    const map = Array.prototype.map;
    const spy = vi.spyOn(Array.prototype, "map").mockImplementation(function (
      this: unknown[],
      ...args: Parameters<typeof map>
    ) {
      if (args[0].name === "rowKey") reads += 1;
      return map.apply(this, args);
    });
    try {
      // Every view that reports its layout but the conversation's own, not measured yet.
      const rows = renderer.root.findAll(
        (node) =>
          typeof node.type === "string" &&
          typeof node.props.onLayout === "function" &&
          node.props.testID !== "transcript",
      );
      expect(rows.length).toBeGreaterThan(20);
      let y = 0;
      await act(async () => {
        for (const row of rows) {
          row.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height: 40 } } });
          y += 40;
        }
      });
      expect(reads).toBe(0);
    } finally {
      spy.mockRestore();
      client.stop();
    }
  });

  it("a link whose address carries a credential only encoded stops being one once it is learned: at the next draw, and pressed or held before it", async () => {
    const encoded = TOKEN.replace("-", "%2D");
    const history = [
      user("u1", 1, "Where is the report?"),
      assistant("a1", 2, [words(`Here: [the report](https://example.com/report?t=${encoded}).`)]),
    ];
    const { client, renderer, secrets, stream } = await opened(history);
    await stream("Looking.");
    const [link] = links(renderer);
    expect(link).toBeDefined();
    // Its address held open in its sheet, and the link as the reader last saw it.
    await act(async () => link!.props.onLongPress({ nativeEvent: {} }));
    expect(native.sheets).toHaveLength(1);

    // The device learns it: the bot's words don't carry it as written, so they don't change.
    secrets.learn("connection", JSON.stringify({ token: TOKEN }));
    await choose(LINK_WORDS.copy);
    await act(async () => link!.props.onPress({ nativeEvent: {} }));
    await act(async () => link!.props.onLongPress({ nativeEvent: {} }));
    expect(native.copied).toEqual([]);
    expect(native.opened).toEqual([]);
    expect(native.sheets).toHaveLength(1);

    // At the next draw, it is its words only.
    native.drew = [];
    await stream(" Still looking.");
    expect(native.drew).toContain("message a1");
    expect(links(renderer)).toHaveLength(0);
    expect(shownWords(renderer)).toContain("Here: the report.");
    client.stop();
  });

  it("a sheet opened on a kept message acts on it as it is when chosen: its time corrected, a reaction taken and a credential learned since", async () => {
    const { fix, shape } = shaping();
    fix.reactions = {};
    const { client, renderer, secrets, stream, redraw } = await opened(HISTORY, { state: shape });
    await stream("Looking.");
    const yours = () =>
      all(renderer, "turn-user").find((node) => textOf(node).startsWith("Is the disk"))!;
    const theirs = () =>
      all(renderer, "turn-bot").find((node) => textOf(node).startsWith("The library"))!;
    await hold(theirs());
    const before = native.sheets.at(-1)!.options.title;
    await choose("Cancel");

    // History corrects when it was written; the message itself is drawn as it was.
    fix.at.set("a2", AT + 3_600_000);
    native.drew = [];
    await redraw({ state: shape });
    expect(native.drew).not.toContain("message a2");
    await hold(theirs());
    expect(native.sheets.at(-1)!.options.title).not.toBe(before);
    await choose("Cancel");

    // React, and the gateway takes your 👍 from elsewhere while its choices are open.
    await hold(yours());
    await choose("React");
    fix.reactions = { u1: [{ emoji: "👍", count: 1, mine: true }] };
    await redraw({ state: shape });
    await choose(native.sheets.at(-1)!.options.options.find((label) => label.startsWith("👍"))!);
    expect(native.sent).toContainEqual(
      expect.objectContaining({ type: "setReaction", messageId: "u1", emoji: "👍", remove: true }),
    );

    // Its menu open, history corrects its words: Copy takes them as corrected.
    await hold(yours());
    fix.texts.set("u1", `Is the disk full yet?\nMy token is ${TOKEN}`);
    await redraw({ state: shape });
    await choose("Copy");
    // Its menu open, the device learns the credential in it.
    await hold(yours());
    secrets.learn("connection", JSON.stringify({ token: TOKEN }));
    await choose("Copy");
    expect(native.copied).toEqual([
      `Is the disk full yet?\nMy token is ${TOKEN}`,
      `Is the disk full yet?\nMy token is ${REDACTED}`,
    ]);
    client.stop();
  });

  it("a kept card's Raw names the task's session as it is now", async () => {
    const { fix, shape } = shaping();
    // A call of its own: how the reader left an earlier test's card is kept with its id.
    const history = HISTORY.map(
      (each) => JSON.parse(JSON.stringify(each).replaceAll('"c1"', '"c7"')) as unknown,
    );
    const { client, renderer, stream, redraw } = await opened(history, { state: shape });
    await stream("Looking.");
    const line = all(renderer, "action-line").find((node) =>
      (node.props.accessibilityLabel as string).startsWith("Read"),
    )!;
    await press(line);
    await press(one(renderer, "action-tab-raw"));
    await until(() => textOf(one(renderer, "action-raw")).includes(KEY));
    fix.session = `${KEY}:again`;
    native.drew = [];
    await redraw({ state: shape });
    expect(native.drew).not.toContain("message a1");
    expect(textOf(one(renderer, "action-raw"))).toContain(`${KEY}:again`);
    client.stop();
  });

  it("keeps nothing of an earlier draw: what rows changed one at a time were drawn with, the rows a chat no longer shows, nor the chat once another task is open", async () => {
    await withoutStacks(async () => {
      const corrected = Array.from({ length: 8 }, (_, i) => user(`m${i}`, 10 + i, `Note ${i}`));
      const { fix, shape, given } = shaping();
      const { client, renderer, stream, redraw } = await opened([...HISTORY, ...corrected], {
        state: shape,
      });
      await stream("Looking.");
      // Eight messages corrected one at a time: each draw draws again only the one corrected.
      for (let i = 0; i < 8; i += 1) {
        fix.texts.set(`m${i}`, `Note ${i}, corrected`);
        native.drew = [];
        await redraw({ state: shape });
        expect(native.drew.filter((each) => each.startsWith("message"))).toEqual([`message m${i}`]);
      }
      // Of the transcripts drawn, only the last and the one React keeps before it are held, and
      // the first, as it was before rows were kept.
      expect(await kept(given.slice(1, -2))).toBe(0);

      // The transcript gone, the chat shows none of its rows, and holds none of what they were
      // drawn with.
      const drawnWith = renderer.root
        .findAll((node) => node.props.row?.messageId === "m0" && node.props.column)
        .map((node) => new WeakRef(node.props.column as object));
      expect(drawnWith).toHaveLength(1);
      fix.gone = true;
      // Drawn three times: React keeps the draw before the last, and what that draw held.
      for (let i = 0; i < 3; i += 1) await redraw({ state: shape });
      expect(all(renderer, "turn-user")).toHaveLength(0);
      expect(await kept(drawnWith)).toBe(0);

      // Back, then another task open: nothing of this one's chat is held.
      fix.gone = false;
      await redraw({ state: shape });
      expect(all(renderer, "turn-user").length).toBeGreaterThan(0);
      fix.gone = true;
      await redraw({ state: shape, task: { ...TASK, key: "agent:otto:other", title: "Other" } });
      expect(await kept(given)).toBe(0);
      client.stop();
    });
  });

  it("a card kept from draw to draw holds no step of an earlier draw", async () => {
    await withoutStacks(async () => {
      const history = [
        user("u1", 1, "Is the disk full?"),
        assistant("a1", 2, [
          { type: "toolCall", id: "c1", name: "exec", arguments: { command: "du -sh /srv" } },
          { type: "toolCall", id: "c2", name: "exec", arguments: { command: "ls /srv" } },
        ]),
      ];
      const { client, emit } = await opened(history);
      // The live run's step for the call: history's run has one of its own.
      const step = (id: string) =>
        client.store
          .get()
          .transcripts[KEY]!.runs.find((run) => run.id === RUN)!
          .steps.find((each) => each.kind === "tool" && each.toolCallId === id)!;
      // The run takes up both calls; then only the first runs on, its output growing.
      await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
      const first = [new WeakRef(step("c1"))];
      await emit("tool", { phase: "start", name: "exec", toolCallId: "c2", args: {} });
      for (let i = 1; i <= 4; i += 1) {
        const partialResult = { content: [{ type: "text", text: `${i * 10}G\t/srv` }] };
        await emit("tool", { phase: "update", toolCallId: "c1", partialResult });
        first.push(new WeakRef(step("c1")));
      }
      expect(new Set(first.map((ref) => ref.deref())).size).toBe(5);
      // Only the step as the last draw drew it, and as React keeps the draw before, are held.
      expect(await kept(first.slice(0, -2))).toBe(0);
      client.stop();
    });
  });
});
