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
import type * as MessageActionsModule from "../src/components/MessageActions.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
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
  /** What was drawn, in order: a message, its markdown, your words, an action's card. */
  drew: [] as string[],
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? { scrollTo: () => {}, scrollToEnd: () => {} } : null;

/** The bot the chat is with, and the state as the chat is given it. */
type Screen = { bot?: typeof BOT; state?: (state: ClawtrateState) => ClawtrateState };

/** The chat open on a task with this history, whose run streams its reply, drawn from the client's state. */
async function opened(history: unknown[] = HISTORY) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  const { client } = await openTask({ gateway });
  const secrets = createSecrets();
  const session = createBridgeSession(client);
  const runtime = {
    client,
    send: (command: BridgeCommand) => session.apply(command),
    redact: secrets.redact,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  const theme = themeFor("light");
  function Live({ bot = BOT, state: shape }: Screen) {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(state) : state,
      bot,
      task: TASK,
      now: AT + 600_000,
      onBack: () => {},
      onRead: () => {},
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
    renderer = create(tree({}), { createNodeMock });
  });
  /** The chat drawn again, with this bot and state. */
  const redraw = (screen: Screen) => act(async () => renderer.update(tree(screen)));
  let seq = 0;
  let written = "";
  /** The run writes `more`: one update of the streaming reply. */
  const stream = (more: string) =>
    act(async () => {
      written += more;
      const data = { text: written, delta: more };
      gateway.emit("agent", agentEvent(RUN, (seq += 1), "assistant", data, KEY));
      await sleep(20);
    });
  await act(async () => {
    gateway.emit("agent", agentEvent(RUN, (seq += 1), "lifecycle", { phase: "start" }, KEY));
    await sleep(20);
  });
  return { client, renderer, secrets, stream, redraw };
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
const press = (node: ReactTestInstance) => act(async () => node.props.onPress());
/** Touch and hold, the conversation still under the finger. */
const hold = (node: ReactTestInstance) =>
  act(async () => {
    node.props.onPressIn();
    node.props.onLongPress();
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

  it("draws a kept row again when what it draws beside itself changes: your pictures coming on screen, the card under it, the connection its bot's files load on, and the bot's name", async () => {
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

    // The read's card touches the command's under it; without it, it has its own corners.
    const read = () =>
      all(renderer, "action-card").find((node) =>
        (
          node.findAllByProps({ testID: "action-line" })[0]!.props.accessibilityLabel as string
        ).includes("shelf.md"),
      )!;
    const corner = () =>
      (read().props.style as { borderBottomLeftRadius: number }).borderBottomLeftRadius;
    const touching = corner();
    const without = (state: ClawtrateState) => {
      const transcript = state.transcripts[KEY]!;
      const items = transcript.items.filter((item) => !item.id.startsWith("a2"));
      return { ...secure(state), transcripts: { [KEY]: { ...transcript, items } } };
    };
    await redraw({ state: without });
    expect(corner()).not.toBe(touching);

    // The bot is renamed: a reply to its message names it as it is called now.
    await redraw({ state: without, bot: { ...BOT, name: "Pip" } });
    await hold(all(renderer, "turn-bot").find((node) => textOf(node) === "Two looks.")!);
    await choose("Reply");
    expect(textOf(one(renderer, "reply-bar"))).toContain("Replying to Pip");
    client.stop();
  });
});
