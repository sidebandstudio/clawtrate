// An action's card in a task's chat on iPhone (#55), rendered: the real chat over the real core
// client and bridge session, against the in-memory gateway core's own tests use. React Native's
// components are host elements that keep their props, as in held-messages.test.ts; the system's
// sheet is a list of the sheets asked for, and the clipboard a list of what was put on it.
// action-details.test.ts covers what the card says, apart from how it is drawn. Every name and
// text is invented.

import {
  AttachmentStore,
  createBridgeSession,
  type BridgeCommand,
  type ClawtrateClient,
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
import {
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { truncatedWords } from "../../../packages/ui/src/cards/raw-format.ts";
import { readableShown } from "../src/presentation/action-details.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import { chatRows } from "../src/transcript.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  sheets: [] as Sheet[],
  copied: [] as string[],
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
    useWindowDimensions: () => native.window,
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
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

/** A credential the gateway echoes back: it is never shown, nor copied. */
const SECRET = "device-token-7f3a9c2e";
const AT = 1_800_000_000_000;
const RUN = "run-0";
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

const lines = (n: number, line: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => line(i + 1)).join("\n");
/** What the read of notes/space.md returned: thirteen lines, the token in its second. */
const SPACE = lines(13, (i) =>
  i === 2 ? `My token is ${SECRET}` : `${i * 10}G /srv/media/part-${i}`,
);
/** The sizes the command printed: longer than a step carries with the snapshot. */
const SIZES = lines(120, (i) => `${i}.0G\t/srv/media/library/collection-${i}/season`);

const meta = (id: string, seq: number, more: object = {}) => ({
  __openclaw: { id, seq, runId: RUN, ...more },
});
const toolCall = (id: string, name: string, args: object) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
const result = (id: string, name: string, seq: number, text: string, more: object = {}) => ({
  role: "toolResult",
  toolCallId: id,
  toolName: name,
  content: [{ type: "text", text }],
  isError: false,
  timestamp: AT + seq * 1000,
  ...meta(`r${seq}`, seq),
  ...more,
});
const assistant = (id: string, seq: number, content: unknown[]) => ({
  role: "assistant",
  content,
  timestamp: AT + seq * 1000,
  ...meta(id, seq),
});

/**
 * A finished turn: a read; text, then two reads in a row, which fold, the second failed; text,
 * then a command whose output is too long for the snapshot, cut by the gateway as it stored it.
 */
const HISTORY = [
  {
    role: "user",
    content: "What is eating the space?",
    timestamp: AT,
    __openclaw: { id: "u1", seq: 1 },
  },
  assistant("a1", 2, [toolCall("c1", "read", { path: "notes/space.md" })]),
  result("c1", "read", 3, SPACE),
  assistant("a2", 4, [
    { type: "text", text: "Now the logs." },
    toolCall("c2", "read", { path: "logs/a.log" }),
    toolCall("c3", "read", { path: "logs/b.log" }),
  ]),
  result("c2", "read", 5, "rotated at noon"),
  result("c3", "read", 6, "File not found.", { isError: true }),
  assistant("a3", 7, [
    { type: "text", text: "And the sizes." },
    toolCall("c4", "exec", { command: "du -sh /srv/media/*" }),
  ]),
  result("c4", "exec", 8, SIZES, { __openclaw: { id: "r8", seq: 8, runId: RUN, truncated: true } }),
  assistant("a4", 9, [{ type: "text", text: "The library is the largest." }]),
];

/** A gateway with this history, and the run it says is in flight, if any, as its history does. */
function gatewayWith(
  rows: (params: { sessionKey?: string }) => unknown[],
  inFlight: () => string | null = () => null,
): FakeGateway {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = (params) => {
    const runId = inFlight();
    return {
      messages: rows(params as { sessionKey?: string }),
      hasMore: false,
      ...(runId ? { inFlightRun: { runId } } : {}),
    };
  };
  return gateway;
}

let tasks = 0;
/**
 * A task of its own, open on a gateway with that history. Each test has its own task: what a
 * reader opened is kept per task for as long as the app runs, as the desktop keeps it.
 */
async function opened(
  options: {
    rows?: (params: { sessionKey?: string }) => unknown[];
    inFlight?: () => string | null;
    readOnly?: boolean;
  } = {},
) {
  const task: Task = { ...TASK, key: `${KEY}-${(tasks += 1)}` };
  const gateway = gatewayWith(options.rows ?? (() => HISTORY), options.inFlight);
  const open = await openTask({
    gateway,
    key: task.key,
    ...(options.readOnly ? { held: READ_SCOPES } : {}),
  });
  return { ...open, task };
}
const LINK = { connected: true, closed: false };

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.sheets = [];
  native.copied = [];
  scroll.scrollTo.mockClear();
  scroll.scrollToEnd.mockClear();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? scroll
    : element.type === "TextInput"
      ? { focus: () => {} }
      : null;

type Screen = { task?: Task; dark?: boolean; state?: (state: ClawtrateState) => ClawtrateState };
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  update: (screen: Screen) => Promise<void>;
};

/** The chat of a task, drawn from the client's state as it changes. */
async function draw(client: ClawtrateClient, screen: Screen = {}): Promise<Drawn> {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const runtime = {
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    // Files have checks of their own (attachments.test.ts).
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  function Live({ task, state: shape }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape ? shape(live) : live,
      bot: BOT,
      task: task ?? TASK,
      now: 0,
      onBack: () => {},
      onRead: () => {},
    });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light") },
        createElement(Live, each),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), { createNodeMock });
  });
  return { renderer, commands, update: (next) => act(async () => renderer.update(tree(next))) };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string, within: ReactTestInstance = drawn.renderer.root) =>
  within.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string, within?: ReactTestInstance) => {
  const found = all(drawn, id, within);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const press = (node: ReactTestInstance) => act(async () => node.props.onPress());
const settle = (check: () => boolean) => act(() => until(check));
/** The line of the card, or fold, VoiceOver reads starting with these words. */
const card = (drawn: Drawn, words: string) => {
  const found = all(drawn, "action-line").filter((node) =>
    (node.props.accessibilityLabel as string).startsWith(words),
  );
  expect(found, words).toHaveLength(1);
  return found[0]!;
};
/** The card's own host element around its line. */
const shell = (line: ReactTestInstance) => {
  let node: ReactTestInstance | null = line;
  while (node && !["action-card", "action-fold"].includes(node.props.testID as string))
    node = node.parent;
  return node!;
};
const isOpen = (line: ReactTestInstance) =>
  (line.props.accessibilityState as { expanded: boolean }).expanded;
/** Touch and hold a line, the conversation still under the finger unless `scrolled`. */
async function hold(drawn: Drawn, line: ReactTestInstance, scrolled = false) {
  await act(async () => {
    line.props.onPressIn();
    if (scrolled)
      one(drawn, "transcript").props.onScroll({
        nativeEvent: {
          contentOffset: { y: 40 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 700 },
        },
      });
    line.props.onLongPress();
  });
}
/** Choose in the last sheet by the words on its button. */
async function choose(label: string) {
  const last = native.sheets.at(-1)!;
  const index = last.options.options.indexOf(label);
  expect(index, label).toBeGreaterThanOrEqual(0);
  await act(async () => last.choose(index));
}
/** Everything drawn that a person can read or hear: text and accessible names. */
function shownWords(drawn: Drawn): string {
  const labels = drawn.renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  return [textOf(drawn.renderer.root), ...labels].join("\n");
}
/** The colour a text is drawn in, from its host element's style. */
const colorOf = (node: ReactTestInstance) =>
  ([node.props.style] as unknown[])
    .flat(4)
    .reduce<string | undefined>(
      (color, each) => (each as { color?: string } | null)?.color ?? color,
      undefined,
    );
/** A style as drawn: Pressable's function form unpressed. */
const styleOf = (node: ReactTestInstance) => {
  const style = node.props.style as object | ((state: { pressed: boolean }) => object);
  return (typeof style === "function" ? style({ pressed: false }) : style) as Record<
    string,
    unknown
  >;
};
/** The transcript's scroller reports its size, where the reader is, and how tall its content is. */
async function scrolled(drawn: Drawn, y: number, content: number) {
  await act(async () => {
    const view = one(drawn, "transcript");
    view.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
    view.props.onContentSizeChange(390, content);
    view.props.onScroll({
      nativeEvent: {
        contentOffset: { y },
        contentSize: { height: content },
        layoutMeasurement: { height: 700 },
      },
    });
  });
}
async function grows(drawn: Drawn, content: number) {
  await act(async () => {
    one(drawn, "transcript").props.onContentSizeChange(390, content);
    await sleep(5);
  });
}

describe("an action's card in a task's chat on iPhone (#55)", () => {
  it("F-091 F-430: each action is a card with the engine's sentence, detail and state, and a fold is one card for reads in a row", async () => {
    const { client, transcript, task } = await opened();
    const drawn = await draw(client, { task });
    const rows = chatRows(task, transcript(), "Otto", 0, LINK);
    const actions = rows.filter((row) => row.kind === "action");
    expect(actions.map((row) => row.calls.map((call) => call.id))).toEqual([
      ["c1"],
      ["c2", "c3"],
      ["c4"],
    ]);
    // VoiceOver reads each closed line as one sentence, and that it is collapsed.
    const lines = all(drawn, "action-line");
    expect(lines.map((line) => line.props.accessibilityLabel)).toEqual(
      actions.map((row) => row.spoken),
    );
    for (const line of lines) {
      expect(line.props.accessibilityState).toEqual({ expanded: false });
      expect(line.props.accessibilityValue).toEqual({ text: "collapsed" });
    }
    // The verb, the kind's icon and the object; the icon has no words.
    const read = card(drawn, "Read space.md");
    const sentence = one(drawn, "action-sentence", read);
    expect(textOf(sentence).replace(/\s+/g, " ")).toBe("Read space.md");
    expect(sentence.findAll((node) => (node.type as string) === "Svg")).toHaveLength(1);
    const fold = card(drawn, "Read 1 file");
    expect(textOf(one(drawn, "action-state", fold))).toBe("1 failed");
    expect(colorOf(one(drawn, "action-state", fold))).toBe(LIGHT.danger);
    expect(all(drawn, "action-fold")).toHaveLength(1);
    // Nothing is opened yet: no readable view, no Raw.
    expect(all(drawn, "action-body")).toHaveLength(0);
    expect(all(drawn, "action-rows")).toHaveLength(0);
    expect(shownWords(drawn)).not.toContain(SECRET);
    client.stop();
  });

  it("F-293: a tap opens a card in place to its readable view in the desktop's words, and a second tap closes it; only that card opens", async () => {
    const { client, transcript, task } = await opened();
    const drawn = await draw(client, { task });
    const read = card(drawn, "Read space.md");
    await press(read);
    expect(isOpen(read)).toBe(true);
    expect(read.props.accessibilityValue).toBeUndefined();
    const body = one(drawn, "action-body");
    expect(one(drawn, "action-tab-readable", body).props.accessibilityState).toEqual({
      selected: true,
    });
    const readable = one(drawn, "action-readable", body);
    expect(textOf(readable)).toContain("File");
    expect(textOf(readable)).toContain("notes/space.md");
    // The result, as the desktop's view reads it: eight lines, then Show all 13 lines, scrubbed.
    const row = chatRows(task, transcript(), "Otto", 0, LINK).find((each) => each.id === "c1");
    if (row?.kind !== "action") throw new Error("no card for c1");
    const shown = readableShown(row.calls[0]!, {}, false, (text) =>
      text.replaceAll(SECRET, REDACTED),
    );
    expect(shown.block!.label).toBe("Result");
    const result = () => one(drawn, "action-result", body);
    expect(textOf(result())).toBe(shown.block!.text.split("\n").slice(0, 8).join("\n"));
    expect(result().props.numberOfLines).toBe(8);
    expect(textOf(one(drawn, "action-more", body))).toBe("Show all 13 lines");
    await press(one(drawn, "action-more", body));
    expect(textOf(result())).toBe(shown.block!.text);
    expect(result().props.numberOfLines).toBeUndefined();
    expect(textOf(one(drawn, "action-more", body))).toBe("Show fewer");
    expect(shownWords(drawn)).not.toContain(SECRET);
    // Only this card opened.
    expect(all(drawn, "action-body")).toHaveLength(1);
    expect(isOpen(card(drawn, "Read 1 file"))).toBe(false);
    await press(read);
    expect(isOpen(read)).toBe(false);
    expect(all(drawn, "action-body")).toHaveLength(0);
    client.stop();
  });

  it("F-293: opening holds the reader's place: the tapped line stays under the finger, the end isn't followed, and new cards still arrive", async () => {
    let rows = HISTORY;
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    // A reader at the end follows it: more content is followed.
    await scrolled(drawn, 300, 1000);
    await grows(drawn, 1100);
    expect(scroll.scrollToEnd).toHaveBeenCalled();
    await scrolled(drawn, 400, 1100);
    scroll.scrollToEnd.mockClear();
    scroll.scrollTo.mockClear();
    await press(card(drawn, "Ran du"));
    await grows(drawn, 1500);
    // Nothing scrolled: the line is where it was, and what opened grows below it.
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    // Jump to latest says there is more below.
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
    // A new action arrives while it is open: drawn, the open one stays open, and nothing scrolls.
    rows = [
      ...HISTORY,
      assistant("a5", 10, [toolCall("c5", "read", { path: "notes/after.md" })]),
      result("c5", "read", 11, "after"),
    ];
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-line").length === 4);
    await grows(drawn, 1600);
    expect(isOpen(card(drawn, "Ran du"))).toBe(true);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    client.stop();
  });

  it("F-293 F-294: a fold opens to its actions, each opening to its own, the failed one with its error; a result the gateway cut says so", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task });
    await press(card(drawn, "Read 1 file"));
    const rows = one(drawn, "action-rows");
    const each = all(drawn, "action-row", rows);
    expect(each.map((row) => row.props.accessibilityLabel)).toEqual([
      expect.stringMatching(/^Read a\.log/),
      expect.stringMatching(/^Couldn't read b\.log.*failed$/),
    ]);
    expect(each.every((row) => !isOpen(row))).toBe(true);
    await press(each[1]!);
    expect(isOpen(each[1]!)).toBe(true);
    expect(isOpen(each[0]!)).toBe(false);
    const failed = one(drawn, "action-readable", rows);
    expect(textOf(failed)).toContain("Error");
    expect(colorOf(one(drawn, "action-result", failed))).toBe(LIGHT.danger);
    expect(textOf(one(drawn, "action-result", failed))).toBe("File not found.");
    await press(each[0]!);
    expect(all(drawn, "action-readable", rows)).toHaveLength(2);
    // The gateway cut what it stored of the command's output: the view says so, with the size
    // received, and Copy says it copied what was received.
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    const body = shell(sizes);
    await press(one(drawn, "action-more", body));
    const received = textOf(one(drawn, "action-result", body));
    expect(textOf(one(drawn, "action-truncated", body))).toBe(truncatedWords("text", received));
    await act(async () =>
      sizes.props.onAccessibilityAction({ nativeEvent: { actionName: "copy" } }),
    );
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([received]);
    expect(native.announced).toContain("Copied what was received");
    client.stop();
  });

  it("F-093: Raw shows what the gateway sent for the call, in monospace and selectable, scrubbed, read whole only once Raw shows", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task });
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const read = card(drawn, "Read space.md");
    await press(read);
    await press(one(drawn, "action-tab-raw", shell(read)));
    expect(one(drawn, "action-tab-raw", shell(read)).props.accessibilityState).toEqual({
      selected: true,
    });
    const raw = one(drawn, "action-raw", shell(read));
    const words = textOf(raw);
    for (const part of ["Tool", "read", "Arguments", "Result", "Timing", "Identifiers", "c1"])
      expect(words).toContain(part);
    expect(words).toContain(task.key);
    expect(words).toContain('"path": "notes/space.md"');
    expect(words).toContain(REDACTED);
    expect(shownWords(drawn)).not.toContain(SECRET);
    const parts = [...all(drawn, "action-raw-block", raw), ...all(drawn, "action-raw-value", raw)];
    expect(parts.length).toBeGreaterThan(4);
    for (const part of parts) {
      expect(part.props.selectable).toBe(true);
      expect(JSON.stringify(part.props.style)).toContain("JetBrainsMono");
    }
    // Its payload came with the snapshot: nothing was asked of the gateway.
    expect(reads()).toEqual([]);
    // The command's output is too long for the snapshot: asked for whole once Raw shows, not before.
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    expect(reads()).toEqual([]);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    expect(reads()).toEqual([{ type: "readStepRaw", key: task.key, stepId: "tool:c4" }]);
    const whole = () => one(drawn, "action-raw", shell(sizes));
    await settle(() => textOf(whole()).includes("collection-120"));
    // Long, it shows eight lines with Show all, as the desktop bounds it, and says it was cut.
    expect(all(drawn, "action-more", whole()).map(textOf)).toContainEqual(
      expect.stringMatching(/^Show all \d+ lines$/),
    );
    expect(all(drawn, "action-truncated", whole()).map(textOf)).toContain(
      "Truncated by the gateway. The rest was not sent.",
    );
    // Back to Readable and to Raw again: read once.
    await press(one(drawn, "action-tab-readable", shell(sizes)));
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    expect(reads()).toHaveLength(1);
    client.stop();
  });

  it("F-431: touch and hold offers Copy result, which copies exactly the result the readable view shows, scrubbed; a fold offers Copy list; a scroll under the finger opens nothing", async () => {
    const { client, transcript, task } = await opened();
    const drawn = await draw(client, { task });
    const read = card(drawn, "Read space.md");
    await hold(drawn, read, true);
    expect(native.sheets).toEqual([]);
    await hold(drawn, read);
    const row = chatRows(task, transcript(), "Otto", 0, LINK).find((each) => each.id === "c1");
    if (row?.kind !== "action") throw new Error("no card for c1");
    // Headed by the whole line, untruncated.
    expect(native.sheets.at(-1)!.options.title).toBe(row.text);
    expect(native.sheets.at(-1)!.options.options).toEqual(["Copy result", "Cancel"]);
    await choose("Copy result");
    await settle(() => native.copied.length === 1);
    // Every line the view shows once Show all is pressed: the result, scrubbed.
    await press(read);
    await press(one(drawn, "action-more"));
    expect(native.copied).toEqual([textOf(one(drawn, "action-result"))]);
    expect(native.copied[0]).toContain(`My token is ${REDACTED}`);
    expect(native.copied[0]).not.toContain(SECRET);
    expect(native.announced).toContain("Copied result");
    // A fold: its actions, one per line.
    await hold(drawn, card(drawn, "Read 1 file"));
    expect(native.sheets.at(-1)!.options.options).toEqual(["Copy list", "Cancel"]);
    await choose("Copy list");
    await settle(() => native.copied.length === 2);
    expect(native.copied[1]!.split("\n")).toEqual([
      expect.stringMatching(/^Read a\.log/),
      expect.stringMatching(/^Couldn't read b\.log/),
    ]);
    expect(native.announced).toContain("Copied list");
    // VoiceOver has the same choice as a custom action on each line.
    expect(card(drawn, "Read 1 file").props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy list" },
    ]);
    expect(card(drawn, "Ran du").props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy result" },
    ]);
    // A hold never moves the conversation.
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    client.stop();
  });

  it("F-429: what was opened stays open after scrolling away and back, another task and back, and a reconnect, in its view", async () => {
    let other = "";
    const { client, gateway, task } = await opened({
      rows: ({ sessionKey }) =>
        sessionKey === other
          ? [{ role: "user", content: "Did the backups run?", __openclaw: { id: "o1", seq: 1 } }]
          : HISTORY,
    });
    other = `${task.key}:backups`;
    const drawn = await draw(client, { task });
    await press(card(drawn, "Read space.md"));
    await press(one(drawn, "action-tab-raw"));
    await press(card(drawn, "Read 1 file"));
    await press(all(drawn, "action-row")[1]!);
    const shownNow = () => ({
      read: isOpen(card(drawn, "Read space.md")),
      raw: all(drawn, "action-raw").length,
      fold: isOpen(card(drawn, "Read 1 file")),
      rows: all(drawn, "action-row").map(isOpen),
      sizes: isOpen(card(drawn, "Ran du")),
    });
    const was = { read: true, raw: 1, fold: true, rows: [false, true], sizes: false };
    expect(shownNow()).toEqual(was);
    await scrolled(drawn, 1200, 2400);
    await scrolled(drawn, 0, 2400);
    expect(shownNow()).toEqual(was);
    // Another task: its chat has none of these cards. Back again, they are as they were.
    client.openSession(other);
    await settle(() => client.state.transcripts[other]?.status === "ready");
    await drawn.update({ task: { ...task, key: other, title: "Backups" } });
    expect(all(drawn, "action-line")).toHaveLength(0);
    await drawn.update({ task });
    await settle(() => all(drawn, "action-line").length === 3);
    expect(shownNow()).toEqual(was);
    // A reconnect reads the history again: nothing closes.
    const before = gateway.calls("chat.history").length;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        gateway.calls("chat.history").length > before &&
        client.state.transcripts[task.key]?.status === "ready",
    );
    expect(shownNow()).toEqual(was);
    client.stop();
  });

  it("F-432: an open running step shows its output as the gateway streams it, asking the gateway for nothing more", async () => {
    const user = {
      role: "user",
      content: "How big is the media folder?",
      timestamp: AT,
      __openclaw: { id: "u1", seq: 1 },
    };
    let rows: unknown[] = [user];
    const run = "run-9";
    let inFlight: string | null = null;
    const { client, gateway, task } = await opened({ rows: () => rows, inFlight: () => inFlight });
    const drawn = await draw(client, { task: { ...task, status: "running" } });
    const event = (seq: number, stream: string, data: Record<string, unknown>) =>
      act(async () => {
        gateway.emit("agent", agentEvent(run, seq, stream, data, task.key));
        await sleep(20);
      });
    inFlight = run;
    await event(1, "lifecycle", { phase: "start", startedAt: 1_001 });
    await event(2, "tool", {
      phase: "start",
      name: "exec",
      toolCallId: "c9",
      args: { command: "du -sh /srv/media" },
    });
    rows = [
      user,
      {
        role: "assistant",
        content: [toolCall("c9", "exec", { command: "du -sh /srv/media" })],
        timestamp: AT + 1000,
        __openclaw: { id: "a9", seq: 2, runId: run },
      },
    ];
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-line").length === 1);
    const line = () => one(drawn, "action-line");
    expect(line().props.accessibilityLabel).toMatch(/^Running du/);
    expect(all(drawn, "action-working", line())).toHaveLength(1);
    const stream = (seq: number, text: string) =>
      event(seq, "tool", {
        phase: "update",
        name: "exec",
        toolCallId: "c9",
        partialResult: { content: [{ type: "text", text }] },
      });
    // Closed, it shows nothing of its output.
    await stream(3, "12G\t/srv/media/films");
    expect(all(drawn, "action-result")).toHaveLength(0);
    const asked = () => ({
      history: gateway.calls("chat.history").length,
      raw: drawn.commands.filter((command) => command.type === "readStepRaw").length,
    });
    const before = asked();
    await press(line());
    const body = one(drawn, "action-body");
    expect(textOf(body)).toContain("Output so far");
    expect(textOf(one(drawn, "action-result", body))).toBe("12G\t/srv/media/films");
    await stream(4, "12G\t/srv/media/films\n3G\t/srv/media/music");
    expect(textOf(one(drawn, "action-result"))).toBe("12G\t/srv/media/films\n3G\t/srv/media/music");
    // While it runs there is no result to copy.
    expect(line().props.accessibilityActions).toEqual([]);
    // Opening and streaming asked the gateway for nothing.
    expect(asked()).toEqual(before);
    // The connection lost: what was running is last seen running, and stays open.
    await drawn.update({
      task: { ...task, status: "running" },
      state: (live) => ({ ...live, connection: { ...live.connection, status: "disconnected" } }),
    });
    expect(textOf(one(drawn, "action-state", line()))).toBe("Last seen running");
    expect(line().props.accessibilityLabel).toContain("last seen running");
    expect(isOpen(line())).toBe(true);
    client.stop();
  });

  it("in dark, at the largest text size and on a connection that reads only: the dark palette, the state on a line of its own, 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.1, scale: 3 };
    const { client, task } = await opened({ readOnly: true });
    const drawn = await draw(client, { task, dark: true });
    expect(all(drawn, "read-only")).toHaveLength(1);
    const read = card(drawn, "Read space.md");
    expect(styleOf(shell(read)).backgroundColor).toBe(DARK["bg-bubble"]);
    expect(DARK["bg-bubble"]).not.toBe(LIGHT["bg-bubble"]);
    expect(styleOf(read).minHeight).toBeGreaterThanOrEqual(44);
    // The sentence keeps its row; the state comes under it.
    const fold = card(drawn, "Read 1 file");
    const sentence = one(drawn, "action-sentence", fold);
    expect(all(drawn, "action-state", sentence.parent!)).toHaveLength(0);
    expect(all(drawn, "action-state", fold)).toHaveLength(1);
    // Opening, Raw and the fold's rows on a read-only connection, every target 44 points.
    await press(read);
    for (const tab of ["action-tab-readable", "action-tab-raw"]) {
      const node = one(drawn, tab);
      expect((styleOf(node).minHeight as number) + 2 * (node.props.hitSlop as number)).toBe(44);
    }
    expect(styleOf(one(drawn, "action-more")).minHeight).toBeGreaterThanOrEqual(44);
    await press(fold);
    for (const row of all(drawn, "action-row")) expect(styleOf(row).minHeight).toBe(44);
    await press(one(drawn, "action-tab-raw"));
    expect(textOf(one(drawn, "action-raw"))).toContain("Arguments");
    client.stop();
  });
});
