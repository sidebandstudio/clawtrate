// A long chat on iPhone while a reply streams (#55), rendered: the real chat and the bot's
// markdown drawn from core's state, its rows and runs written as core keeps them
// (fixtures/plain-state.ts), the run's updates written into it as they come. Each message, card and markdown drawn is counted, so a
// test can say what a streaming update drew again. kept.test.ts covers what is kept, apart from
// how it is drawn. Every name and text is invented.

import {
  AttachmentStore,
  type BridgeCommand,
  type ClawtrateState,
  type Run,
  type Step,
  type Task,
  type Transcript,
  type TranscriptBlock,
  type TranscriptItem,
} from "@clawtrate/core";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connected, plainClient } from "./fixtures/plain-state.ts";
import { run, said, stepText, toolStep, transcript } from "./fixtures/run-model.ts";
import { memoryStorage, sleep, until } from "./fixtures/waits.ts";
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
import { ENGINE_READ_ONLY } from "../src/presentation/access.ts";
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
  /** What core answers, and the alerts shown. */
  answer: undefined as unknown,
  alerts: [] as string[],
  /** The files opened in the native preview. */
  previewed: [] as string[],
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
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    Linking: {
      openURL: async (url: string) => {
        native.opened.push(url);
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    Alert: { alert: (title: string) => native.alerts.push(title) },
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibility: () => {},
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

/** Which of `refs` still point to something once nothing else holds what they point to. */
async function kept(refs: WeakRef<object>[]): Promise<number> {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  for (let tries = 0; tries < 10 && refs.some((ref) => ref.deref() !== undefined); tries += 1) {
    // A WeakRef holds its target until the job that read it ends.
    await new Promise<void>((done) => setTimeout(() => done(), 0));
    gc();
  }
  return refs.filter((ref) => ref.deref() !== undefined).length;
}

/** A credential this device learns only after the chat has drawn the rows that carry it. */
const TOKEN = "held-token-4b8e1d07";
const KEY = "agent:otto:disk-space";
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

/** A message of yours, its `seq`th row. */
const user = (id: string, seq: number, text: string, fields: Partial<TranscriptItem> = {}) =>
  said("user", `${id}:${seq - 1}`, text, { timestamp: AT + seq * 1000, messageId: id, ...fields });
/** The bot's words in a message of `messageId`. */
const words = (text: string, messageId?: string): TranscriptBlock => ({
  kind: "text",
  text,
  ...(messageId ? { messageId } : {}),
});
/** A call in the bot's message, with its result once it has one. */
const call = (
  callId: string,
  name: string,
  args: Record<string, unknown>,
  result: string | null = null,
): TranscriptBlock => ({
  kind: "tool-call",
  callId,
  name,
  argumentsText: JSON.stringify(args, null, 2),
  result: result === null ? null : { isError: false, text: result },
});
/** A message of the bot's, its `seq`th row, from `runId`'s run. */
const assistant = (
  id: string,
  seq: number,
  blocks: TranscriptBlock[],
  fields: Partial<TranscriptItem> = {},
) => said("assistant", id, blocks, { timestamp: AT + seq * 1000, runId: "run-0", ...fields });
/** The step of a call in a finished turn, as its history row gave it. */
const ran = (
  runId: string,
  callId: string,
  tool: string,
  args: Record<string, unknown>,
  result: string | null,
  fields: Partial<Step> = {},
) =>
  toolStep(callId, tool, {
    status: result === null ? "unknown" : "done",
    argsText: stepText(JSON.stringify(args, null, 2)),
    args,
    result: result === null ? null : stepText(result),
    raw: {
      source: "history",
      runId,
      call: { type: "toolCall", id: callId, name: tool, arguments: args },
      result:
        result === null
          ? null
          : {
              role: "toolResult",
              toolCallId: callId,
              toolName: tool,
              content: [{ type: "text", text: result }],
            },
    },
    ...fields,
  });
/** A finished turn of `id`, which began at `anchor`, with its steps. */
const finished = (id: string, anchor: string, steps: Step[]) =>
  run(id, { state: "completed", origin: "history", anchorItemId: anchor, steps });

/** What the read of the token's note returned. */
const READ_RESULT = `first line\nThe token is ${TOKEN}`;
/**
 * Earlier turns: your message, the bot's answer with a link and a read, the read's result, and
 * more; the credential in your words, the link's address, the read's file and its result. The
 * bot's two messages of the turn are one row, as core keeps them.
 */
const HISTORY: Earlier = {
  items: [
    user("u1", 1, `Is the disk full?\nMy token is ${TOKEN}`),
    assistant(
      "a1:1",
      2,
      [
        words(`It is 91% full. See [the report](https://example.com/report?t=${TOKEN}).`, "a1"),
        call("c1", "read", { path: `notes/${TOKEN}.md` }, READ_RESULT),
        words("The **library** is the largest. Shall I look at the backups?", "a2"),
      ],
      { messageId: "a2" },
    ),
    user("u2", 5, "Yes, the backups."),
  ],
  runs: [
    finished("run-0", "u1:0", [
      ran("run-0", "c1", "read", { path: `notes/${TOKEN}.md` }, READ_RESULT),
    ]),
  ],
};
/** A task's history as core holds it: its rows and its finished turns. */
type Earlier = { items: TranscriptItem[]; runs: Run[] };

beforeEach(() => {
  native.sheets = [];
  native.copied = [];
  native.drew = [];
  native.opened = [];
  native.sent = [];
  native.answer = undefined;
  native.alerts = [];
  native.previewed = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
/**
 * Each chat a test opened, closed when the test ends, as leaving it closes it in the app. One left
 * open still draws when its timers fire (a quick step's words fade a second later), and every chat
 * counts what it draws in the one `native.drew`, so a later test would count its rows.
 */
const mounted: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  vi.unstubAllGlobals();
});

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? { scrollTo: () => {}, scrollToEnd: () => {} } : null;

/** The bot the chat is with, its task, and the state as the chat is given it. */
type Screen = {
  bot?: typeof BOT;
  task?: Task;
  state?: (state: ClawtrateState) => ClawtrateState;
  onTasks?: () => void;
  covered?: boolean;
};

/**
 * The chat open on a task with this history, whose run streams its reply, drawn from core's
 * state, first as `first` says.
 */
async function opened(history: Earlier = HISTORY, first: Screen = {}, engine = false) {
  const client = plainClient(
    connected({
      bots: [BOT],
      tasksByBot: { otto: [TASK] },
      transcripts: { [KEY]: transcript(KEY, history.items, { runs: history.runs }) },
    }),
  );
  const secrets = createSecrets();
  const runtime = {
    client,
    send: async (command: BridgeCommand) => {
      native.sent.push(command);
      return native.answer;
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    previews: {
      open: async (name: string) => {
        native.previewed.push(name);
        return "closed";
      },
    },
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
    ...(engine && { engine: true }),
  } as unknown as Runtime;
  const theme = themeFor("light");
  function Live({ bot = BOT, task = TASK, state: shape, onTasks, covered = false }: Screen) {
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
      covered,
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
  mounted.push(renderer);
  for (const line of all(renderer, "run-line"))
    if (line.props.accessibilityState?.expanded === false) await press(line);
  /** The chat drawn again, with this bot and state. */
  const redraw = (screen: Screen) => act(async () => renderer.update(tree(screen)));
  /** The run changes as `change` says. */
  const emit = (change: (live: Run) => Run) =>
    act(async () => {
      client.run(KEY, RUN, change);
      await sleep(20);
    });
  /** The run writes `more`: one update of the streaming reply. */
  const stream = (more: string) =>
    emit((live) => ({ ...live, text: live.text + more, textSource: "agent" }));
  /** The run starts a call of `tool`. */
  const start = (callId: string, tool: string, args: Record<string, unknown>) =>
    emit((live) => ({
      ...live,
      steps: [
        ...live.steps,
        toolStep(callId, tool, {
          argsText: stepText(JSON.stringify(args, null, 2)),
          args,
          raw: {
            source: "live",
            runId: RUN,
            call: { phase: "start", name: tool, toolCallId: callId, args },
            result: null,
          },
        }),
      ],
    }));
  /** The run's call `callId` changes as `change` says. */
  const step = (callId: string, change: (step: Step) => Step) =>
    emit((live) => ({
      ...live,
      steps: live.steps.map((each) => (each.toolCallId === callId ? change(each) : each)),
    }));
  // The run starts.
  await act(async () => {
    client.transcript(KEY, (now) => ({
      ...now,
      runs: [...now.runs, run(RUN)],
      live: { runId: RUN, text: "" },
    }));
    await sleep(20);
  });
  return { client, renderer, secrets, emit, stream, start, step, redraw };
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

/** A task with no history yet. */
const NOTHING: Earlier = { items: [], runs: [] };

const LONG_BOT = {
  ...BOT,
  name: "The caretaker of the media box, backups and certificates. ".repeat(5).trim(),
};

describe("a bot conversation's bounds on iPhone", () => {
  it("F-427: reserves room for Back and More and keeps the whole accessible title", async () => {
    const { client, renderer } = await opened(NOTHING, { bot: LONG_BOT, onTasks: vi.fn() });
    try {
      const title = one(renderer, "title-pill");
      const row = one(renderer, "chat-header");
      const back = one(renderer, "back", row);
      const more = one(renderer, "chat-more", row);
      expect(back.props.onPress).toBeTypeOf("function");
      expect(title.props.accessibilityLabel).toBe(LONG_BOT.name);
      expect(title.props.style({ pressed: false })).toMatchObject({ maxWidth: "100%" });
      // Each round control sits in a box placed at the header's edge.
      const placed = (node: ReactTestInstance) => {
        for (let at = node.parent; at; at = at.parent) {
          const style = Object.assign({}, ...[at.props.style].flat());
          if (typeof at.type === "string" && style.position === "absolute") return style;
        }
        throw new Error("no placed box");
      };
      const backBox = placed(back);
      const moreBox = placed(more);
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

  it("on an engine that lets this phone only read, bounds the read-only notice and scrolls it below the chat", async () => {
    // As the engine's client folds a connection without `operate`: it reads, and writes nothing.
    const { client, renderer } = await opened(
      NOTHING,
      {
        bot: LONG_BOT,
        state: (state) => ({
          ...state,
          connection: { ...state.connection, engine: true, scopes: ["read"], canOperate: false },
        }),
      },
      true,
    );
    try {
      const viewport = one(renderer, "read-only-scroll");
      expect(viewport.type).toBe("ScrollView");
      expect(viewport.props.style).toMatchObject({ flexGrow: 0, maxHeight: "35%" });
      const screen = renderer.root.find((node) => String(node.type) === "SafeAreaView");
      expect(screen.children.at(-1)).toBe(viewport);
      // The engine's words, which name no bot and ask for nothing.
      expect(one(renderer, "read-only", viewport).props.accessibilityLabel).toBe(
        `${ENGINE_READ_ONLY.lead}${ENGINE_READ_ONLY.rest}`,
      );
    } finally {
      await act(async () => renderer.unmount());
      client.stop();
    }
  });
});

/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** The context menu the last hold opened: a message's (#3417), not a card's sheet. */
let held: HeldMenuShown | undefined;
/** Touch and hold, the conversation still under the finger. */
async function hold(node: ReactTestInstance) {
  held = typeof node.props.onLongPress === "function" ? undefined : heldMenu(node);
  if (!held)
    await act(async () => {
      node.props.onPressIn({ nativeEvent: {} });
      node.props.onLongPress({ nativeEvent: {} });
    });
}
/** Choose in the last menu, or sheet, by its words. */
async function choose(label: string) {
  if (held) return held.choose(label);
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
    const { client, renderer, stream, start, step } = await opened();
    await start("live-read", "read", { path: "backups.md" });
    await press(one(renderer, "running"));
    expect(native.drew).toContain("card live-read");
    await step("live-read", (each) => ({
      ...each,
      status: "done",
      result: stepText("Two backups."),
    }));
    await stream("Looking at");
    native.drew = [];
    await stream(" the backups.");
    expect(native.drew).toEqual(["message live", "markdown Looking at the backups."]);
    await press(one(renderer, "running"));
    client.stop();
  });

  it("F-439: draws again only the Messaged card whose recipient's run changed, and none while the reply streams", async () => {
    /** A message to `agentId`, accepted as its run `runId`. */
    const args = (agentId: string) => ({
      agentId,
      message: `Have a look, ${agentId}.`,
      timeoutSeconds: 0,
    });
    const accepted = (agentId: string, runId: string) =>
      JSON.stringify({ status: "accepted", runId, sessionKey: `agent:${agentId}:main` });
    const sent = (id: string, agentId: string, runId: string) =>
      ran("run-0", id, "sessions_send", args(agentId), accepted(agentId, runId), {
        title: "Sessions Send",
        details: { sessionKey: `agent:${agentId}:main` },
      });
    const history: Earlier = {
      items: [
        ...HISTORY.items,
        assistant("s6:5", 6, [
          call("m1", "sessions_send", args("marlow"), accepted("marlow", "run-m")),
          call("m2", "sessions_send", args("pip"), accepted("pip", "run-p")),
        ]),
      ],
      runs: [
        finished("run-0", "u1:0", [
          ...HISTORY.runs[0]!.steps,
          sent("m1", "marlow", "run-m"),
          sent("m2", "pip", "run-p"),
        ]),
      ],
    };
    const { client, renderer, stream } = await opened(history);
    await until(() => all(renderer, "messaged-card").length === 2);
    await stream("Looking");
    await until(() => all(renderer, "turn-bot").some((node) => textOf(node) === "Looking"));
    native.drew = [];
    await stream(" again.");
    expect(native.drew).toEqual(["message live", "markdown Looking again."]);
    native.drew = [];
    // Pip's run starts: its card alone is drawn again, Working.
    await act(async () => {
      client.transcript(KEY, (now) => ({
        ...now,
        linkedRuns: {
          "run-p": {
            id: "run-p",
            sessionKey: "agent:pip:main",
            state: "running",
            outcomeKnown: true,
            hasAnswer: false,
            startedAt: AT + 10_000,
            endedAt: null,
          },
        },
      }));
      await sleep(20);
    });
    expect(native.drew).toEqual(['messaged call:["run-0","m2"]']);
    expect(
      all(renderer, "messaged-toggle").map((node) => node.props.accessibilityLabel as string),
      // No bots are listed here: each is named by its id, as on the desktop.
    ).toEqual([
      "Messaged marlow: Have a look, marlow. Sent.",
      "Messaged pip: Have a look, pip. Working.",
    ]);
    client.stop();
  });

  it("draws the status line again only when its phrase changes, and nothing else for it", async () => {
    const { client, renderer, stream, start } = await opened();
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
    await start("c9", "exec", { command: "ls" });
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
    const history: Earlier = {
      items: [
        user("u1", 1, "Here is the shelf.", {
          attachments: [{ fileName: "shelf.png", mimeType: "image/png", sizeBytes: 10 }],
        }),
        assistant(
          "a1:1",
          2,
          [words("Two looks.", "a1"), call("c1", "read", { path: "notes/shelf.md" })],
          { messageId: "a1" },
        ),
        // A turn of its own, from another run.
        assistant("a2:2", 3, [call("c2", "exec", { command: "ls /srv" })], {
          runId: "run-1",
          files: [
            {
              artifactId: "artifact-1",
              name: "report.pdf",
              mimeType: "application/pdf",
              sizeBytes: 10,
              messageId: "a2",
              sentAt: AT + 3000,
            },
          ],
        }),
      ],
      runs: [
        finished("run-0", "u1:0", [ran("run-0", "c1", "read", { path: "notes/shelf.md" }, null)]),
        finished("run-1", "u1:0", [ran("run-1", "c2", "exec", { command: "ls /srv" }, null)]),
      ],
    };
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
    const items = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0
        ? user(`u${i}`, i + 1, `Question ${i}`)
        : assistant(`a${i}:${i}`, i + 1, [words(`Answer ${i}`, `a${i}`)], {
            messageId: `a${i}`,
          }),
    );
    const { client, renderer } = await opened({ items, runs: [finished("run-0", "u0:0", [])] });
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
    const history: Earlier = {
      items: [
        user("u1", 1, "Where is the report?"),
        assistant(
          "a1:1",
          2,
          [words(`Here: [the report](https://example.com/report?t=${encoded}).`, "a1")],
          { messageId: "a1" },
        ),
      ],
      runs: [finished("run-0", "u1:0", [])],
    };
    const { client, renderer, secrets, stream } = await opened(history);
    await stream("Looking.");
    const [link] = links(renderer);
    expect(link).toBeDefined();
    // Its address held open in its sheet, and the link as the reader last saw it.
    await act(async () => link!.props.onLongPress({ nativeEvent: {} }));
    expect(native.sheets).toHaveLength(1);
    held = undefined;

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

  it("#3417: a menu opened on a kept message acts on it as it is when chosen: a reaction taken and a credential learned since", async () => {
    const { fix, shape } = shaping();
    fix.reactions = {};
    const { client, renderer, secrets, stream, redraw } = await opened(HISTORY, { state: shape });
    await stream("Looking.");
    const yours = () =>
      all(renderer, "turn-user").find((node) => textOf(node).startsWith("Is the disk"))!;
    const theirs = () =>
      all(renderer, "turn-bot").find((node) => textOf(node).startsWith("The library"))!;
    await hold(theirs());
    const before = held!.menu.title;

    // History corrects when it was written; the message itself, and the menu's title with it,
    // are drawn as they were until the row is drawn again.
    fix.at.set("a2", AT + 3_600_000);
    native.drew = [];
    await redraw({ state: shape });
    expect(native.drew).not.toContain("message a2");
    await hold(theirs());
    expect(held!.menu.title).toBe(before);

    // React, and the gateway takes your 👍 from elsewhere while its choices are open.
    await hold(yours());
    await choose("React");
    fix.reactions = { u1: [{ emoji: "👍", count: 1, mine: true }] };
    await redraw({ state: shape });
    await choose(held!.all.find((label) => label.startsWith("👍"))!);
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

  it("#8926: on iPhone, a reply's link opens the file or picture the bot handed while its card is off screen, and an alert says why it can't", async () => {
    const { gatewayId, target } = connected().connection;
    const url = (file: string) =>
      `clawtrate://file/${encodeURIComponent(gatewayId!)}/${encodeURIComponent(KEY)}/${file}`;
    // `BotFiles` is a stand-in here, so no card offers its open, as when its row is unmounted.
    const { renderer } = await opened(
      {
        items: [
          user("u1", 1, "Make the report."),
          assistant("a1:1", 2, [words("Here it is.", "a1")], {
            files: [{ artifactId: "report", name: "Report.pdf", mimeType: null, sizeBytes: 4 }],
            pictures: [
              {
                artifactId: "chart",
                alt: "Chart.png",
                prompt: null,
                mimeType: "image/png",
                width: null,
                height: null,
                sizeBytes: 4,
              },
            ],
          }),
          assistant("a2:1", 3, [
            words(
              `See [the report](${url("report")}), [the chart](${url("chart")}) and [another](${url("unknown")}).`,
              "a2",
            ),
          ]),
        ],
        runs: [finished("run-0", "u1:0", [])],
      },
      {},
      true,
    );
    const links = renderer.root.findAll(
      (node) => (node.type as unknown) === "Text" && node.props.accessibilityRole === "link",
    );
    expect(links.map(textOf)).toEqual(["the report", "the chart"]);
    native.answer = { status: "failed", message: "The file is gone.", retryable: false };
    for (const link of links) await press(link);
    expect(native.sent.filter((command) => command.type === "readChatFile")).toEqual(
      ["report", "chart"].map((artifactId) => ({
        type: "readChatFile",
        key: KEY,
        artifactId,
        stamp: { gatewayId, target },
      })),
    );
    expect(native.alerts).toHaveLength(2);
    expect(native.alerts[0]).toContain("The file is gone.");
  });

  it("#8926: a file still being read when another chat covers this one is neither opened nor said to have failed there", async () => {
    const { gatewayId } = connected().connection;
    const { renderer, redraw } = await opened(
      {
        items: [
          user("u1", 1, "Make the report."),
          assistant("a1:1", 2, [words("Here it is.", "a1")], {
            files: [{ artifactId: "report", name: "Report.pdf", mimeType: null, sizeBytes: 4 }],
          }),
          assistant("a2:1", 3, [
            words(
              `See [the report](clawtrate://file/${encodeURIComponent(gatewayId!)}/${encodeURIComponent(KEY)}/report).`,
              "a2",
            ),
          ]),
        ],
        runs: [finished("run-0", "u1:0", [])],
      },
      {},
      true,
    );
    const link = () =>
      renderer.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.accessibilityRole === "link",
      );
    const read = {
      status: "content",
      mimeType: "",
      bytes: 4,
      transfer: { id: null, chunks: 1, data: "AAAAAA==" },
    };
    for (const answer of [{ status: "failed", message: "The file is gone." }, read]) {
      const late = Promise.withResolvers<unknown>();
      native.answer = late.promise;
      await press(link());
      await redraw({ covered: true });
      await act(async () => late.resolve(answer));
      await redraw({});
    }
    expect(native.alerts).toEqual([]);
    expect(native.previewed).toEqual([]);
    // Back in front, it opens again, also while the read let go of is still under way.
    native.answer = new Promise(() => {});
    await press(link());
    await redraw({ covered: true });
    await redraw({});
    native.answer = read;
    await press(link());
    expect(native.previewed).toEqual(["Report.pdf"]);
  });

  it("a kept card's Raw names the task's session as it is now", async () => {
    const { fix, shape } = shaping();
    // A call of its own: how the reader left an earlier test's card is kept with its id.
    const history = JSON.parse(
      JSON.stringify(HISTORY).replaceAll('"c1"', '"c7"').replaceAll('"tool:c1"', '"tool:c7"'),
    ) as Earlier;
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
      const { client, renderer, stream, redraw } = await opened(
        { ...HISTORY, items: [...HISTORY.items, ...corrected] },
        { state: shape },
      );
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
      const history: Earlier = {
        items: [
          user("u1", 1, "Is the disk full?"),
          assistant("a1:1", 2, [
            call("c1", "exec", { command: "du -sh /srv" }),
            call("c2", "exec", { command: "ls /srv" }),
          ]),
        ],
        runs: [
          finished("run-0", "u1:0", [
            ran("run-0", "c1", "exec", { command: "du -sh /srv" }, null),
            ran("run-0", "c2", "exec", { command: "ls /srv" }, null),
          ]),
        ],
      };
      const { client, start, step: output } = await opened(history);
      // The live run's step for the call: history's run has one of its own.
      const step = (id: string) =>
        client.store
          .get()
          .transcripts[KEY]!.runs.find((run) => run.id === RUN)!
          .steps.find((each) => each.kind === "tool" && each.toolCallId === id)!;
      // The run takes up both calls; then only the first runs on, its output growing.
      await start("c1", "exec", {});
      const first = [new WeakRef(step("c1"))];
      await start("c2", "exec", {});
      for (let i = 1; i <= 4; i += 1) {
        await output("c1", (each) => ({ ...each, output: stepText(`${i * 10}G\t/srv`) }));
        first.push(new WeakRef(step("c1")));
      }
      expect(new Set(first.map((ref) => ref.deref())).size).toBe(5);
      // Only the step as the last draw drew it, and as React keeps the draw before, are held.
      expect(await kept(first.slice(0, -2))).toBe(0);
      client.stop();
    });
  });
});
