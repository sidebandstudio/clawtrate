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
  MAX_FULL_READS,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { NotAvailable } from "@clawtrate/engine-client";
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
import { MAX_READS } from "../../../packages/ui/src/cards/raw-reads.ts";
import { readableShown, redactCall } from "../src/presentation/action-details.ts";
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
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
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

/** Two credentials the gateway echoes back, one with a quote JSON escapes: never shown, nor copied. */
const SECRET = "device-token-7f3a9c2e";
const QUOTED = 'pass"word-91b2';
const redact = (text: string) => text.replaceAll(SECRET, REDACTED).replaceAll(QUOTED, REDACTED);
/** Every character percent-encoded, as an address can carry it. */
const encoded = (text: string) =>
  [...text].map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
/** Whether a text shows either credential in any form: as written, JSON-escaped or encoded. */
const leaks = (text: string) =>
  [SECRET, QUOTED, JSON.stringify(QUOTED).slice(1, -1), encoded(SECRET)].some((form) =>
    text.includes(form),
  );
/** What a result's details carry: a key with a credential, and an address that encodes one. */
const CARRIES = {
  [`${QUOTED} key`]: SECRET,
  report: `https://example.com/report?t=${encoded(SECRET)}`,
};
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
  assistant("a1", 2, [toolCall("c1", "read", { path: "notes/space.md", [QUOTED]: SECRET })]),
  result("c1", "read", 3, SPACE, { details: CARRIES }),
  assistant("a2", 4, [
    { type: "text", text: "Now the logs." },
    toolCall("c2", "read", { path: "logs/a.log" }),
    toolCall("c3", "read", { path: "logs/b.log" }),
  ]),
  result("c2", "read", 5, "rotated at noon"),
  result("c3", "read", 6, "File not found.", { isError: true }),
  assistant("a3", 7, [
    { type: "text", text: "And the sizes." },
    toolCall("c4", "exec", { command: "du -sh /srv/media/*", [QUOTED]: SECRET }),
  ]),
  result("c4", "exec", 8, SIZES, {
    details: CARRIES,
    __openclaw: { id: "r8", seq: 8, runId: RUN, truncated: true },
  }),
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

type Screen = {
  task?: Task;
  dark?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
};
/** A command whose answer waits until the test lets it go, fails it, or answers it itself. */
type Held = {
  command: BridgeCommand;
  release: () => Promise<void>;
  fail: () => Promise<void>;
  /** The engine's answer to a read it doesn't answer yet. */
  refuse: () => Promise<void>;
  answer: (value: unknown) => Promise<void>;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  /** The commands held back, in order (`draw`'s `hold`). */
  held: Held[];
  update: (screen: Screen) => Promise<void>;
};

/**
 * The chat of a task, drawn from the client's state as it changes. A command `hold` names waits
 * for its answer until the test lets it go.
 */
async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  hold: (command: BridgeCommand) => boolean = () => false,
): Promise<Drawn> {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const held: Held[] = [];
  const runtime = {
    send: (command: BridgeCommand) => {
      commands.push(command);
      // A chat that asks for the same thing again and again fails here rather than looping.
      if (commands.filter((each) => each.type === "readStepRaw").length > 60)
        throw new Error("Raw was asked for again and again");
      if (!hold(command)) return session.apply(command);
      return new Promise((resolve, reject) => {
        held.push({
          command,
          release: () => act(async () => resolve(await session.apply(command))),
          fail: () => act(async () => reject(new Error("The gateway didn't answer."))),
          refuse: () => act(async () => reject(new NotAvailable())),
          answer: (value) => act(async () => resolve(value)),
        });
      });
    },
    redact,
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
  const drawn: Drawn = {
    renderer,
    commands,
    held,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
  await openActivity(drawn);
  return drawn;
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
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** These checks exercise individual cards after their activity line is open. */
async function openActivity(drawn: Drawn) {
  for (const id of ["run-line", "running"]) {
    for (const line of all(drawn, id))
      if (line.props.accessibilityState?.expanded === false) await press(line);
  }
}
const settle = (check: () => boolean) => act(() => until(check));
/** The line of the card, or fold, VoiceOver reads starting with these words. */
const card = (drawn: Drawn, words: string) => {
  const found = all(drawn, "action-line").filter((node) =>
    (node.props.accessibilityLabel as string | undefined)?.startsWith(words),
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
    line.props.onPressIn({ nativeEvent: {} });
    if (scrolled)
      one(drawn, "transcript").props.onScroll({
        nativeEvent: {
          contentOffset: { y: 40 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 700 },
        },
      });
    line.props.onLongPress({ nativeEvent: {} });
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
/** A style as drawn: Pressable's function form unpressed, its layers flattened. */
const styleOf = (node: ReactTestInstance): Record<string, unknown> => {
  const style = node.props.style as unknown;
  const drawn =
    typeof style === "function" ? (style as (s: object) => unknown)({ pressed: false }) : style;
  return Object.assign({}, ...([drawn] as unknown[]).flat(4).filter(Boolean)) as Record<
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
    expect(leaks(shownWords(drawn))).toBe(false);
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
    const shown = readableShown(redactCall(row.calls[0]!, redact), {}, false);
    expect(shown.block!.label).toBe("Result");
    const result = () => one(drawn, "action-result", body);
    expect(textOf(result())).toBe(shown.block!.text.split("\n").slice(0, 8).join("\n"));
    const lines = () => one(drawn, "action-result-text", body);
    expect(lines().props.numberOfLines).toBe(8);
    expect(textOf(one(drawn, "action-more", body))).toBe("Show all 13 lines");
    await press(one(drawn, "action-more", body));
    expect(textOf(result())).toBe(shown.block!.text);
    expect(lines().props.numberOfLines).toBeUndefined();
    expect(textOf(one(drawn, "action-more", body))).toBe("Show fewer");
    expect(leaks(shownWords(drawn))).toBe(false);
    // Only this card opened.
    expect(all(drawn, "action-body")).toHaveLength(1);
    expect(isOpen(card(drawn, "Read 1 file"))).toBe(false);
    await press(read);
    expect(isOpen(read)).toBe(false);
    expect(all(drawn, "action-body")).toHaveLength(0);
    client.stop();
  });

  it("F-293: an open command card shows its command once, whole, and no sentence over the output that answers it (#2428)", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task });
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    const box = shell(sizes);
    // "Ran du" and "-sh /srv/media/*": the line says the command once, and Readable doesn't again.
    const args = "-sh /srv/media/*";
    const leaves = box.findAll(
      (node) =>
        typeof node.type === "string" &&
        node.children.length > 0 &&
        node.children.every((child) => typeof child === "string") &&
        node.children.join("").includes(args),
    );
    expect(leaves).toHaveLength(1);
    expect(one(drawn, "action-detail", box).props.numberOfLines).toBeUndefined();
    const readable = textOf(one(drawn, "action-readable", box));
    expect(readable).toContain("Runs on");
    expect(readable).not.toContain("Command");
    expect(textOf(box)).not.toContain("does not say whether the work was done");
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
    expect(colorOf(one(drawn, "action-result-text", failed))).toBe(LIGHT.danger);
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

  it("F-293: opening a failed action shows the whole scrubbed reason and lets VoiceOver read it", async () => {
    const reason = `${"The operation could not finish. ".repeat(5)}Details: ${SECRET}.`;
    const rows = HISTORY.map((row) =>
      "toolCallId" in row && (row.toolCallId === "c1" || row.toolCallId === "c3")
        ? { ...row, content: [{ type: "text", text: reason }], isError: true }
        : row,
    );
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    try {
      const single = card(drawn, "Couldn't read space.md");
      expect(single.props.accessibilityLabel).toContain("…");
      await press(single);
      expect(textOf(one(drawn, "action-detail", single))).toBe(redact(reason));
      expect(single.props.accessibilityLabel).toBeUndefined();

      await press(card(drawn, "Read 1 file"));
      const row = all(drawn, "action-row", one(drawn, "action-rows"))[1]!;
      const detail = () => one(drawn, "action-detail", row);
      expect(textOf(detail())).toMatch(/…$/);
      expect(detail().props.numberOfLines).toBe(1);
      expect(row.props.accessibilityLabel).toContain("…");
      await press(row);
      expect(row.props.accessibilityLabel).toBeUndefined();
      expect(textOf(detail())).toBe(redact(reason));
      expect(detail().props.numberOfLines).toBeUndefined();
    } finally {
      await act(async () => drawn.renderer.unmount());
      client.stop();
    }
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
    expect(leaks(shownWords(drawn))).toBe(false);
    const parts = [
      ...all(drawn, "action-raw-block-text", raw),
      ...all(drawn, "action-raw-value", raw),
    ];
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

  it('F-429: a fold whose call ids hold any character, "|" included, splits into parts that open as it was', async () => {
    const user = {
      role: "user",
      content: "What do the logs say?",
      timestamp: AT,
      __openclaw: { id: "u1", seq: 1 },
    };
    const ids = ["log|1", "log|2", "log|3"];
    const reads = ids.map((id, i) => toolCall(id, "read", { path: `logs/${"abc"[i]}.log` }));
    const results = ids.map((id, i) => result(id, "read", 3 + i, `line ${i + 1}`));
    // Three reads in a row, one fold; then the gateway's history has words after the first.
    let rows: unknown[] = [user, assistant("a1", 2, reads), ...results];
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    const fold = card(drawn, "Read 3 files");
    await press(fold);
    expect(isOpen(fold)).toBe(true);
    rows = [
      user,
      assistant("a1", 2, [
        reads[0],
        { type: "text", text: "Then the other two." },
        ...reads.slice(1),
      ]),
      ...results,
    ];
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(
      () => all(drawn, "action-fold").length === 1 && all(drawn, "action-card").length === 1,
    );
    // The part after the split names the fold it was in, and opens as that fold was left.
    expect(isOpen(card(drawn, "Read 2 files"))).toBe(true);
    client.stop();
  });

  /** Four reads in a row, words after the first `split` of them, if any; each test's own ids. */
  const splits = (prefix: string) => {
    const user = {
      role: "user",
      content: "What do the logs say?",
      timestamp: AT,
      __openclaw: { id: "u1", seq: 1 },
    };
    const ids = [1, 2, 3, 4].map((n) => `${prefix}${n}`);
    const reads = ids.map((id, i) => toolCall(id, "read", { path: `logs/${"abcd"[i]}.log` }));
    const results = ids.map((id, i) => result(id, "read", 3 + i, `line ${i + 1}`));
    const words = (n: number) => ({ type: "text", text: `After read ${n}.` });
    return (...after: number[]) => [
      user,
      assistant(
        "a1",
        2,
        reads.flatMap((read, i) => (after.includes(i + 1) ? [read, words(i + 1)] : [read])),
      ),
      ...results,
    ];
  };

  it("F-429: the part after a split opens as the fold was left, closed included, though its first row was open in it", async () => {
    const rowsAfter = splits("closed-");
    let rows = rowsAfter();
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    await press(card(drawn, "Read 4 files"));
    await press(all(drawn, "action-row", one(drawn, "action-rows"))[1]!);
    await press(card(drawn, "Read 4 files"));
    expect(isOpen(card(drawn, "Read 4 files"))).toBe(false);
    rows = rowsAfter(1);
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-card").length === 1);
    expect(isOpen(card(drawn, "Read 3 files"))).toBe(false);
    client.stop();
  });

  it("F-429: a fold that opened as the one it split from keeps that for the next split", async () => {
    const rowsAfter = splits("kept-");
    let rows = rowsAfter();
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    await press(card(drawn, "Read 4 files"));
    rows = rowsAfter(1);
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-card").length === 1);
    expect(isOpen(card(drawn, "Read 3 files"))).toBe(true);
    rows = rowsAfter(1, 2);
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-card").length === 2);
    expect(isOpen(card(drawn, "Read 2 files"))).toBe(true);
    client.stop();
  });

  it("F-429: a card on its own after a split starts a fold later as the card was left, not as its old fold", async () => {
    const rowsAfter = splits("alone-");
    let rows = rowsAfter();
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    rows = rowsAfter(1, 2);
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-card").length === 2);
    await press(card(drawn, "Read b.log"));
    rows = rowsAfter(1);
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => all(drawn, "action-card").length === 1);
    expect(isOpen(card(drawn, "Read 3 files"))).toBe(true);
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
      { name: "copyCommand", label: "Copy command" },
    ]);
    // A hold never moves the conversation.
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    client.stop();
  });

  it("F-431: a command card's touch and hold offers Copy command, which copies the whole command as the line shows it, scrubbed (#2428)", async () => {
    const command = `rsync -a --password-file=${SECRET} /srv/media/films/ /mnt/backup/media/films/ --exclude '*.part' --delete-after`;
    const rows = [
      {
        role: "user",
        content: "Back up the films.",
        timestamp: AT,
        __openclaw: { id: "u1", seq: 1 },
      },
      assistant("a1", 2, [toolCall("c1", "exec", { command })]),
      result("c1", "exec", 3, "sent 12G"),
    ];
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    const ran = card(drawn, "Ran rsync");
    await hold(drawn, ran);
    expect(native.sheets.at(-1)!.options.options).toEqual([
      "Copy result",
      "Copy command",
      "Cancel",
    ]);
    await choose("Copy command");
    await settle(() => native.copied.length === 1);
    const shown = command.replaceAll(SECRET, REDACTED);
    expect(native.copied).toEqual([shown]);
    expect(textOf(one(drawn, "action-detail", shell(ran)))).toBe(shown.slice("rsync ".length));
    expect(native.announced).toContain("Copied command");
    expect(ran.props.accessibilityActions).toContainEqual({
      name: "copyCommand",
      label: "Copy command",
    });
    client.stop();
  });

  it("F-431: a row of a fold of commands offers Copy command too, by touch and hold and to VoiceOver (#2428)", async () => {
    const rows = [
      {
        role: "user",
        content: "Check the disks.",
        timestamp: AT,
        __openclaw: { id: "u1", seq: 1 },
      },
      assistant("a1", 2, [
        toolCall("c1", "exec", { command: "df -h /srv/media" }),
        toolCall("c2", "exec", { command: `du -sh /srv/media/* --exclude=${SECRET}` }),
      ]),
      result("c1", "exec", 3, "84% used"),
      result("c2", "exec", 4, "12G films"),
    ];
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    const fold = card(drawn, "Commands · 2 calls");
    if (!isOpen(fold)) await press(fold);
    const row = all(drawn, "action-row").find((each) =>
      (each.props.accessibilityLabel as string).startsWith("Ran du"),
    )!;
    const shown = `du -sh /srv/media/* --exclude=${REDACTED}`;
    expect(row.props.accessibilityActions).toEqual([
      { name: "copyCommand", label: "Copy command" },
    ]);
    await act(async () => {
      row.props.onPressIn({ nativeEvent: {} });
      row.props.onLongPress({ nativeEvent: {} });
    });
    expect(native.sheets.at(-1)!.options.options).toEqual(["Copy command", "Cancel"]);
    await choose("Copy command");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([shown]);
    await act(async () =>
      row.props.onAccessibilityAction({ nativeEvent: { actionName: "copyCommand" } }),
    );
    await settle(() => native.copied.length === 2);
    expect(native.copied[1]).toBe(shown);
    client.stop();
  });

  it("F-423 F-090: exposed reasoning and a reply have one Thought row and no action or run line", async () => {
    const rows = [
      { role: "user", content: "Read the forecast.", ...meta("u1", 1) },
      assistant("a1", 2, [
        { type: "thinking", thinking: "Check the date first." },
        { type: "text", text: "Rain on Monday." },
      ]),
    ];
    const { client, task } = await opened({ rows: () => rows });
    const transcript = client.state.transcripts[task.key]!;
    const projected = chatRows(task, transcript, BOT.name, AT, LINK, redact, {
      showThinking: true,
    });
    expect(projected.filter((row) => row.kind !== "stamp").map((row) => row.kind)).toEqual([
      "user",
      "thought",
      "bot",
    ]);
    client.stop();
  });

  it("F-423: a run that only thought draws one Thought line", async () => {
    const rows = [
      { role: "user", content: "Read the forecast.", ...meta("u1", 1) },
      assistant("a1", 2, [
        { type: "thinking", thinking: "Check the date first." },
        { type: "text", text: "Rain on Monday." },
      ]),
    ];
    const { client, task } = await opened({ rows: () => rows });
    try {
      const drawn = await draw(client, { task });
      const lines = drawn.renderer.root.findAll(
        (node) => (node.type as string) === "Text" && textOf(node).startsWith("Thought"),
      );
      expect(lines).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("F-423 F-090: the live Thought keeps its gateway duration and exact Raw through history, inside run activity", async () => {
    const text = "Check the forecast date.";
    const reply = "Rain on Monday.";
    const user = {
      role: "user",
      content: "What is the forecast?",
      timestamp: AT,
      ...meta("u1", 1),
    };
    let rows: unknown[] = [user];
    const { client, gateway, task } = await opened({ rows: () => rows });
    try {
      const drawn = await draw(client, { task });
      const frame = (seq: number, stream: string, data: Record<string, unknown>, ms: number) => ({
        ...agentEvent(RUN, seq, stream, data, task.key),
        ts: AT + ms,
      });
      const thought = frame(
        2,
        "thinking",
        { text, delta: text, itemId: "forecast-thought" },
        1_000,
      );
      await act(async () => {
        gateway.emit("agent", frame(1, "lifecycle", { phase: "start", startedAt: AT }, 0));
        gateway.emit("agent", thought);
        gateway.emit("agent", frame(3, "assistant", { text: reply }, 5_000));
        await sleep(30);
      });
      expect(all(drawn, "turn-bot")).toHaveLength(1);
      const line = () => one(drawn, "thought-line");
      expect(all(drawn, "thought-line")).toHaveLength(0);
      expect(shownWords(drawn)).not.toContain(text);
      await openActivity(drawn);
      expect(line().props.accessibilityLabel).toBe("Thought for 4s");
      expect(isOpen(line())).toBe(false);
      expect(all(drawn, "thought-text")).toHaveLength(0);
      await press(line());
      expect(textOf(one(drawn, "thought-text"))).toBe(text);
      expect(drawn.commands.some((c) => c.type === "readStepRaw")).toBe(false);
      await press(one(drawn, "thought-raw-toggle"));
      await settle(() => all(drawn, "action-raw-block").length === 1);
      await press(one(drawn, "action-more"));
      expect(JSON.parse(textOf(one(drawn, "action-raw-block-text")))).toEqual(thought);
      rows = [
        user,
        assistant("a1", 2, [
          { type: "thinking", thinking: text },
          { type: "text", text: reply },
        ]),
      ];
      await act(async () => {
        gateway.emit("agent", frame(4, "lifecycle", { phase: "end", endedAt: AT + 6000 }, 6000));
        gateway.emit("session.message", { sessionKey: task.key });
      });
      await settle(() => client.state.transcripts[task.key]?.items.length === 2);
      expect(line().props.accessibilityLabel).toBe("Thought for 4s");
      expect(isOpen(line())).toBe(true);
      expect(JSON.parse(textOf(one(drawn, "action-raw-block-text")))).toEqual(thought);
      expect(all(drawn, "action-line")).toHaveLength(0);
      // Ended, the run has no line of its own: its Thought line is the only one.
      expect(all(drawn, "run-line")).toHaveLength(0);
      await press(line());
      expect(all(drawn, "thought-text")).toHaveLength(0);
      expect(shownWords(drawn)).not.toContain(text);
    } finally {
      client.stop();
    }
  });

  it("F-423: a whole Raw read belongs to the reasoning the gateway still holds at that place", async () => {
    const common = "Check the date. ".repeat(220);
    let words = common + "Monday";
    const rows = () => [
      { role: "user", content: "Forecast?", ...meta("u1", 1) },
      assistant("a1", 2, [
        { type: "thinking", thinking: words },
        { type: "text", text: "Rain." },
      ]),
    ];
    const { client, gateway, task } = await opened({ rows });
    try {
      const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
      await press(one(drawn, "thought-line"));
      await press(one(drawn, "thought-raw-toggle"));
      expect(drawn.held).toHaveLength(1);
      const before = words;
      const beforeStep = client.state.transcripts[task.key]!.runs[0]!.steps[0]!;
      words = common + "Friday";
      await act(async () => {
        gateway.emit("session.message", { sessionKey: task.key });
        await until(
          () =>
            client.state.transcripts[task.key]!.runs[0]!.steps[0]!.continuation?.a !==
            beforeStep.continuation?.a,
        );
      });
      expect(drawn.held).toHaveLength(2);
      await drawn.held[0]!.answer({
        status: "available",
        raw: {
          source: "history",
          runId: RUN,
          call: { type: "thinking", thinking: before },
          result: null,
        },
      });
      expect(textOf(one(drawn, "action-raw"))).not.toContain("Monday");
      await drawn.held[1]!.release();
      expect(textOf(one(drawn, "action-raw"))).toContain(
        "Reasoning as the gateway's history returned it",
      );
      expect(JSON.parse(textOf(one(drawn, "action-raw-block-text")))).toEqual({
        type: "thinking",
        thinking: words,
      });
    } finally {
      client.stop();
    }
  });

  it("F-429 F-423: a Thought stays open through scrolling, task navigation and reconnect until core revises its reasoning", async () => {
    const other = "agent:fern:forecast";
    const text = "Read the date first.";
    const changed = "Use the new date.";
    const user = { role: "user", content: "What day?", ...meta("u1", 1) };
    const blocks = (thoughts: string[]) =>
      assistant("a1", 2, [
        ...thoughts.map((thinking) => ({ type: "thinking", thinking })),
        { type: "text", text: "Monday." },
      ]);
    let thoughts = [text];
    const rows = ({ sessionKey }: { sessionKey?: string }) => [
      user,
      blocks(sessionKey === other ? ["Check a different calendar."] : thoughts),
    ];
    const { client, gateway, task } = await opened({ rows });
    const both = { task };
    try {
      const drawn = await draw(client, both);
      const line = () => one(drawn, "thought-line");
      expect(line().props.accessibilityLabel).toBe("Thought"); // History has no segment times.
      await press(line());
      await scrolled(drawn, 1500, 2400);
      await scrolled(drawn, 0, 2400);
      expect(textOf(one(drawn, "thought-text"))).toBe(text);
      client.openSession(other);
      await settle(() => client.state.transcripts[other]?.status === "ready");
      await drawn.update({ ...both, task: { ...task, key: other, botId: "fern" } });
      expect(isOpen(line())).toBe(false);
      expect(shownWords(drawn)).not.toContain(text);
      await drawn.update(both);
      expect(isOpen(line())).toBe(true);
      const reads = gateway.calls("chat.history").length;
      gateway.dropAll();
      await settle(
        () =>
          client.state.connection.status === "connected" &&
          gateway.calls("chat.history").length > reads &&
          client.state.transcripts[task.key]?.status === "ready",
      );
      expect(textOf(one(drawn, "thought-text"))).toBe(text);
      const twin = gatewayWith(rows);
      twin.handlers["gateway.identity.get"] = () => ({ deviceId: "other-test-gateway" });
      const another = await openTask({ gateway: twin, key: task.key });
      try {
        const there = await draw(another.client, both);
        expect(isOpen(one(there, "thought-line"))).toBe(false);
        expect(all(there, "thought-text")).toHaveLength(0);
      } finally {
        another.client.stop();
      }
      await drawn.update({
        ...both,
        state: (live) => ({
          ...live,
          connection: {
            ...live.connection,
            gatewayId: "other-test-gateway",
            target: live.connection.target + 1,
          },
        }),
      });
      expect(all(drawn, "thought-line")).toHaveLength(0);
      expect(shownWords(drawn)).not.toContain(text);
      await drawn.update(both);
      const revision = client.state.transcripts[task.key]!.runs[0]!.reasoningRevision;
      thoughts = [changed, text];
      gateway.emit("session.message", { sessionKey: task.key });
      await settle(() => client.state.transcripts[task.key]!.runs[0]!.reasoningRevision > revision);
      expect(isOpen(line())).toBe(false);
      expect(all(drawn, "thought-text")).toHaveLength(0);
      await press(line());
      expect(all(drawn, "thought-text").map(textOf)).toEqual([changed, text]);
    } finally {
      client.stop();
    }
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
    const historyReads = gateway.calls("chat.history").length;
    gateway.emit("session.message", { sessionKey: task.key });
    await settle(() => gateway.calls("chat.history").length > historyReads);
    await openActivity(drawn);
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
    // While it runs there is no result to copy; its command is there.
    expect(line().props.accessibilityActions).toEqual([
      { name: "copyCommand", label: "Copy command" },
    ]);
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
      expect(styleOf(node).minHeight).toBe(44);
      expect(node.props.hitSlop).toBeUndefined();
    }
    expect(styleOf(one(drawn, "action-more")).minHeight).toBeGreaterThanOrEqual(44);
    await press(fold);
    for (const row of all(drawn, "action-row")) expect(styleOf(row).minHeight).toBe(44);
    await press(one(drawn, "action-tab-raw"));
    expect(textOf(one(drawn, "action-raw"))).toContain("Arguments");
    client.stop();
  });

  it('F-093: a "not yet" answered while the step ran gives way once it has ended, and Raw asks for its result once', async () => {
    const { client, task } = await opened();
    // The command's step as it was while it ran, its whole payload not here.
    const running = (live: ClawtrateState) => {
      const transcript = live.transcripts[task.key]!;
      return {
        ...live,
        transcripts: {
          ...live.transcripts,
          [task.key]: {
            ...transcript,
            runs: transcript.runs.map((run) => ({
              ...run,
              steps: run.steps.map((step) =>
                step.id === "tool:c4"
                  ? { ...step, status: "running" as const, endedAt: null, raw: null }
                  : step,
              ),
            })),
          },
        },
      };
    };
    const drawn = await draw(
      client,
      { task, state: running },
      (command) => command.type === "readStepRaw",
    );
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    const raw = () => textOf(one(drawn, "action-raw", shell(sizes)));
    const NOT_YET = { status: "not-available-yet", reason: "Not in the gateway's history yet." };
    await drawn.held[0]!.answer(NOT_YET);
    expect(raw()).toBe("Not in the gateway's history yet.");
    // The step ends: what was said while it ran isn't kept for its result, and Raw asks again.
    await drawn.update({ task });
    expect(reads()).toHaveLength(2);
    expect(raw()).toBe("Loading what the gateway sent…");
    // A "not yet" for the ended step is its answer: shown, and not asked for again by itself.
    await drawn.held[1]!.answer(NOT_YET);
    await act(async () => sleep(20));
    expect(raw()).toBe("Not in the gateway's history yet.");
    expect(reads()).toHaveLength(2);
    client.stop();
  });

  it("a Raw read the engine doesn't answer yet is one quiet line with no Try again", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    await drawn.held[0]!.refuse();
    expect(textOf(one(drawn, "action-raw", shell(sizes)))).toBe("Raw isn't available yet.");
    expect(all(drawn, "action-raw-retry")).toHaveLength(0);
    client.stop();
  });

  it("F-093 F-429: a Raw read is this step's result on this gateway: an answer that comes once the chat is elsewhere or the result changed isn't shown, and Raw asks again", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    const raw = () => textOf(one(drawn, "action-raw", shell(sizes)));
    expect(reads()).toHaveLength(1);
    expect(raw()).toBe("Loading what the gateway sent…");
    // The connection moves to another gateway while the read is on its way: the answer that comes
    // is that gateway's chat's no longer, and nothing of it shows.
    const away = (live: ClawtrateState) => ({
      ...live,
      connection: { ...live.connection, gatewayId: "gateway-elsewhere" },
    });
    await drawn.update({ task, state: away });
    expect(raw()).toBe(
      "This chat was opened on another gateway. What it sent is read only from that one.",
    );
    await drawn.held[0]!.release();
    expect(raw()).not.toContain("collection-120");
    expect(reads()).toHaveLength(1);
    // Back on the gateway it was opened on, nothing is kept for it: Raw asks again, and shows it.
    await drawn.update({ task });
    expect(reads()).toHaveLength(2);
    await drawn.held[1]!.release();
    expect(raw()).toContain("collection-120");
    // The step's result changes: what was read of the earlier one isn't this one's.
    const corrected = (live: ClawtrateState) => {
      const transcript = live.transcripts[task.key]!;
      return {
        ...live,
        transcripts: {
          ...live.transcripts,
          [task.key]: {
            ...transcript,
            runs: transcript.runs.map((run) => ({
              ...run,
              steps: run.steps.map((step) =>
                step.id === "tool:c4" ? { ...step, correction: step.correction + 1 } : step,
              ),
            })),
          },
        },
      };
    };
    await drawn.update({ task, state: corrected });
    expect(raw()).toBe("Loading what the gateway sent…");
    expect(reads()).toHaveLength(3);
    // A read that fails says so, with Try again on a 44-point target, which asks again.
    await drawn.held[2]!.fail();
    const retry = one(drawn, "action-raw-retry", shell(sizes));
    expect(raw()).toContain("Couldn't load what the gateway sent.");
    expect(styleOf(retry).minHeight).toBeGreaterThanOrEqual(44);
    await press(retry);
    expect(reads()).toHaveLength(4);
    await drawn.held[3]!.release();
    expect(raw()).toContain("collection-120");
    expect(leaks(shownWords(drawn))).toBe(false);
    client.stop();
  });

  it("F-093: Raw never sits on Loading: a payload the snapshot no longer carries is read, a read on its way isn't asked twice, and a kept answer isn't asked again", async () => {
    const { client, task } = await opened();
    let drop = false;
    // A later snapshot no longer carries the inline payload of the first read.
    const later = (live: ClawtrateState) => {
      if (!drop) return live;
      const transcript = live.transcripts[task.key]!;
      return {
        ...live,
        transcripts: {
          ...live.transcripts,
          [task.key]: {
            ...transcript,
            runs: transcript.runs.map((run) => ({
              ...run,
              steps: run.steps.map((step) =>
                step.id === "tool:c1" ? { ...step, raw: null } : step,
              ),
            })),
          },
        },
      };
    };
    const drawn = await draw(
      client,
      { task, state: later },
      (command) => command.type === "readStepRaw",
    );
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const read = card(drawn, "Read space.md");
    await press(read);
    await press(one(drawn, "action-tab-raw", shell(read)));
    const raw = () => textOf(one(drawn, "action-raw", shell(read)));
    expect(raw()).toContain("notes/space.md");
    expect(reads()).toEqual([]);
    drop = true;
    await drawn.update({ task, state: later });
    expect(reads()).toEqual([{ type: "readStepRaw", key: task.key, stepId: "tool:c1" }]);
    // On its way: switching tabs and drawing again asks nothing more.
    await press(one(drawn, "action-tab-readable", shell(read)));
    await press(one(drawn, "action-tab-raw", shell(read)));
    await drawn.update({ task, state: later });
    expect(reads()).toHaveLength(1);
    await drawn.held[0]!.release();
    expect(raw()).toContain("notes/space.md");
    expect(raw()).not.toContain("Loading");
    // Closed and opened again, the answer is kept: nothing is asked.
    await press(read);
    await press(read);
    expect(raw()).toContain("notes/space.md");
    expect(reads()).toHaveLength(1);
    expect(leaks(shownWords(drawn))).toBe(false);
    client.stop();
  });

  it("Show all draws a long block in pieces, so no one text is too tall to draw", async () => {
    const wide = `${"9.0G\t/srv/media/".repeat(1_600)}end`;
    const { client, task } = await opened({
      rows: () => [
        HISTORY[0],
        assistant("a1", 2, [toolCall("c1", "exec", { command: "du -sh /srv/media/*" })]),
        result("c1", "exec", 3, wide),
      ],
    });
    const drawn = await draw(client, { task });
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    const raw = () => one(drawn, "action-raw", shell(sizes));
    await settle(() => all(drawn, "action-more", raw()).length > 0);
    await press(all(drawn, "action-more", raw()).at(-1)!);
    // In full, inside its own scroll, so it is drawn again there.
    const block = all(drawn, "action-raw-block", raw()).at(-1)!;
    const pieces = all(drawn, "action-raw-block-text", block);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) expect(textOf(piece).length).toBeLessThanOrEqual(8_000);
    // All of it, as JSON writes it, across the pieces.
    expect(textOf(block)).toContain(JSON.stringify(wide).slice(1, -1));
    client.stop();
  });

  it("F-293: a card that grows above the reader's place, as late Raw or streaming output does, keeps that place, and so does one that closes there, whichever row reports first; one below it moves nothing", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task });
    const wrapperOf = (line: ReactTestInstance) => {
      let node = shell(line).parent;
      while (
        node &&
        !((node.type as string) === "View" && typeof node.props.onLayout === "function")
      )
        node = node.parent;
      return node!;
    };
    const first = wrapperOf(card(drawn, "Read space.md"));
    const body = first.parent!;
    const rows = body.children as ReactTestInstance[];
    const at = (row: ReactTestInstance) => rows.indexOf(row);
    const place = at(wrapperOf(card(drawn, "Ran du")));
    expect(at(first)).toBeLessThan(place);
    // Each row 96 points tall, 100 apart, under a body 60 points down; `up`, the last row first.
    const layOut = (grown: number, from: number, up = false) =>
      act(async () => {
        (up ? [...rows].reverse() : rows).forEach((row) => {
          const i = rows.indexOf(row);
          if (i < from) return;
          const height = i === from ? 96 + grown : 96;
          row.props.onLayout({
            nativeEvent: {
              layout: { x: 0, y: i * 100 + (i > from ? grown : 0), width: 358, height },
            },
          });
        });
      });
    await act(async () => {
      body.props.onLayout({ nativeEvent: { layout: { x: 0, y: 60, width: 358, height: 1000 } } });
    });
    await layOut(0, 0);
    // The reader reads the command's card, 10 points into it, far from the end.
    await scrolled(drawn, 60 + place * 100 + 10, 60 + rows.length * 100 + 2_000);
    scroll.scrollTo.mockClear();
    // The first card, above, grows by 200: the reader goes back to where they were.
    await layOut(200, at(first));
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({
      y: 60 + place * 100 + 200 + 10,
      animated: false,
    });
    await act(async () => sleep(5));
    // A card below the place grows: nothing moves.
    scroll.scrollTo.mockClear();
    await layOut(200, place + 1);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    // The first card opens to 1,096 points, then closes: the rows under it report where they moved
    // before it does, and the reader still goes back to where they were.
    await layOut(1000, at(first));
    await act(async () => sleep(5));
    scroll.scrollTo.mockClear();
    await layOut(0, at(first), true);
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({
      y: 60 + place * 100 + 10,
      animated: false,
    });
    client.stop();
  });

  it("a long block's own scroll has nothing above it that takes the touch: the card's tap and hold are on its line alone", async () => {
    const { client, task } = await opened();
    const drawn = await draw(client, { task });
    const read = card(drawn, "Read space.md");
    await press(read);
    await press(one(drawn, "action-more", shell(read)));
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    await settle(() => all(drawn, "action-more", shell(sizes)).length > 0);
    for (const more of all(drawn, "action-more", shell(sizes))) await press(more);
    const scrollers = drawn.renderer.root
      .findAll(
        (node) => (node.type as string) === "ScrollView" && node.props.testID !== "transcript",
      )
      .filter((node) => {
        for (let up = node.parent; up; up = up.parent)
          if (["action-card", "action-fold"].includes(up.props.testID as string)) return true;
        return false;
      });
    expect(scrollers.length).toBeGreaterThanOrEqual(2);
    // React Native's iOS scroll view doesn't scroll while an ancestor holds the touch.
    for (const scroller of scrollers)
      for (let up = scroller.parent; up; up = up.parent)
        expect(
          (up.type as string) === "Pressable" &&
            (typeof up.props.onPress === "function" || typeof up.props.onLongPress === "function"),
          `a ${String(up.props.testID ?? up.type)} above a block's scroll takes the touch`,
        ).toBe(false);
    client.stop();
  });

  it("F-093: with more Raw panels open than reads are kept, and than were ever tracked together, each asks once and the chat settles; every one whose answer gave way offers Try again, which asks once", async () => {
    // Twice the reads kept and one more: no shared record of who asked can hold them all.
    const OPEN = 2 * MAX_READS + 1;
    const label = (i: number) => `n${String(i).padStart(2, "0")}.md`;
    const name = (i: number) => `notes/${label(i)}`;
    // Each a read whose payload is too long to travel with the snapshot, between the bot's words.
    const rows = [
      HISTORY[0],
      ...Array.from({ length: OPEN }, (_, i) => [
        assistant(`a${i}`, 2 + i * 2, [
          { type: "text", text: `Note ${i + 1}.` },
          toolCall(`c${i}`, "read", { path: name(i + 1) }),
        ]),
        result(`c${i}`, "read", 3 + i * 2, `${"line of the note ".repeat(200)}${i + 1}`),
      ]).flat(),
    ];
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task });
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const raw = (i: number) =>
      textOf(one(drawn, "action-raw", shell(card(drawn, `Read ${label(i)}`))));
    const gaveWay = (i: number) => raw(i).includes("Couldn't load what the gateway sent.");
    for (let i = 1; i <= OPEN; i += 1) {
      const line = card(drawn, `Read ${label(i)}`);
      await press(line);
      await press(one(drawn, "action-tab-raw", shell(line)));
      await settle(() => !raw(i).startsWith("Loading"));
    }
    // One read each. The newest MAX_READS answers are kept; every older panel offers Try again,
    // and none asks again by itself, however long the chat is left.
    const evicted = OPEN - MAX_READS;
    await settle(() => Array.from({ length: evicted }, (_, i) => gaveWay(i + 1)).every(Boolean));
    await act(async () => sleep(50));
    expect(reads()).toHaveLength(OPEN);
    for (let i = 1; i <= evicted; i += 1) expect(gaveWay(i), label(i)).toBe(true);
    for (let i = evicted + 1; i <= OPEN; i += 1) expect(raw(i)).toContain(name(i));
    // Try again asks once, and its answer pushes out the oldest kept one, which asks nothing.
    await press(one(drawn, "action-raw-retry", shell(card(drawn, `Read ${label(1)}`))));
    await settle(() => raw(1).includes(name(1)));
    expect(reads()).toHaveLength(OPEN + 1);
    expect(gaveWay(evicted + 1)).toBe(true);
    client.stop();
    // 49 cards opened one by one: some seconds alone, many more on a loaded machine.
  }, 120_000);

  /** `count` reads whose payloads are too long for the snapshot, each a card of its own. */
  const notes = (prefix: string, count: number) => ({
    label: (i: number) => `${prefix}${String(i).padStart(2, "0")}.md`,
    rows: [
      HISTORY[0],
      ...Array.from({ length: count }, (_, i) => [
        assistant(`${prefix}a${i}`, 2 + i * 2, [
          { type: "text", text: `Note ${i + 1}.` },
          toolCall(`${prefix}c${i}`, "read", {
            path: `q/${prefix}${String(i + 1).padStart(2, "0")}.md`,
          }),
        ]),
        result(`${prefix}c${i}`, "read", 3 + i * 2, `${"line of the note ".repeat(200)}${i + 1}`),
      ]).flat(),
    ],
  });
  /** Open card `i` and its Raw tab. */
  const openRaw = async (drawn: Drawn, label: string) => {
    const line = card(drawn, `Read ${label}`);
    await press(line);
    await press(one(drawn, "action-tab-raw", shell(line)));
  };

  it("F-093: reads waiting their turn are kept apart from the answers kept, so none still going offers Try again, and each is asked once", async () => {
    const OPEN = MAX_READS + 2;
    const { label, rows } = notes("w", OPEN);
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    await act(() => sleep(30));
    const raw = (i: number) =>
      textOf(one(drawn, "action-raw", shell(card(drawn, `Read ${label(i)}`))));
    for (let i = 1; i <= OPEN; i += 1) expect(raw(i), label(i)).not.toContain("Couldn't load");
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    client.stop();
  }, 60_000);

  it("F-093: a read waiting its turn goes unasked once its panel shows Readable, or its chat is left", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const { label, rows } = notes("x", OPEN);
    const { client, task } = await opened({ rows: () => rows });
    let drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    // The fifth, waiting, shows Readable: once a read ends, it isn't asked.
    await press(one(drawn, "action-tab-readable", shell(card(drawn, `Read ${label(OPEN)}`))));
    await drawn.held[0]!.release();
    await act(() => sleep(30));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    // Shown again, it asks.
    await press(one(drawn, "action-tab-raw", shell(card(drawn, `Read ${label(OPEN)}`))));
    await settle(() => drawn.held.length === MAX_FULL_READS + 1);
    for (const each of drawn.held) await each.release();
    // Left with one waiting: it isn't asked.
    await act(async () => drawn.renderer.unmount());
    const more = notes("y", OPEN);
    const second = await opened({ rows: () => more.rows });
    drawn = await draw(
      second.client,
      { task: second.task },
      (command) => command.type === "readStepRaw",
    );
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, more.label(i));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    await act(async () => drawn.renderer.unmount());
    await drawn.held[0]!.fail();
    await act(() => sleep(30));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    client.stop();
    second.client.stop();
  }, 60_000);

  it("F-093: a Raw panel that shows Readable again before its task's opening settles isn't asked for once it does", async () => {
    const { label, rows } = notes("o", 2);
    const { client, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task }, (command) => command.type === "openSession");
    await openRaw(drawn, label(1));
    await openRaw(drawn, label(2));
    await press(one(drawn, "action-tab-readable", shell(card(drawn, `Read ${label(1)}`))));
    const asked = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    expect(asked()).toEqual([]);
    await drawn.held[0]!.release();
    // Only the panel still showing Raw asks.
    await settle(() => asked().length === 1);
    await act(() => sleep(30));
    expect(asked()).toEqual([{ type: "readStepRaw", key: task.key, stepId: "tool:oc1" }]);
    client.stop();
  });

  it("F-093: a read waiting its turn goes unasked once another gateway is named at the address", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const { label, rows } = notes("z", OPEN);
    const { client, gateway, task } = await opened({ rows: () => rows });
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "another-gateway" });
    gateway.dropAll();
    await settle(() => client.state.connection.gatewayId === "another-gateway");
    await drawn.held[0]!.fail();
    await act(() => sleep(30));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    client.stop();
  });

  it("F-093: Raw panels left open read once their task is open again, five of them too: none is refused", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const label = (i: number) => `r${String(i).padStart(2, "0")}.md`;
    const name = (i: number) => `again/${label(i)}`;
    const rows = [
      HISTORY[0],
      ...Array.from({ length: OPEN }, (_, i) => [
        assistant(`ra${i}`, 2 + i * 2, [
          { type: "text", text: `Again ${i + 1}.` },
          toolCall(`rc${i}`, "read", { path: name(i + 1) }),
        ]),
        result(`rc${i}`, "read", 3 + i * 2, `${"line of the note ".repeat(200)}${i + 1}`),
      ]).flat(),
    ];
    const { client, task } = await opened({ rows: () => rows });
    let drawn = await draw(client, { task });
    const raw = (i: number) =>
      textOf(one(drawn, "action-raw", shell(card(drawn, `Read ${label(i)}`))));
    for (let i = 1; i <= OPEN; i += 1) {
      const line = card(drawn, `Read ${label(i)}`);
      await press(line);
      await press(one(drawn, "action-tab-raw", shell(line)));
      await settle(() => raw(i).includes(name(i)));
    }
    // Left and opened again: the panels are open as they were, and each reads its result. At
    // most core's whole reads go at once; the fifth goes once one of them has its answer.
    await act(async () => drawn.renderer.unmount());
    drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const asked = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    await settle(() => asked().length === MAX_FULL_READS);
    await act(async () => sleep(30));
    expect(asked()).toHaveLength(MAX_FULL_READS);
    // None before the task is open on this session.
    const order = drawn.commands
      .map((command) => command.type)
      .filter((each) => each === "openSession" || each === "readStepRaw");
    expect(order[0]).toBe("openSession");
    await drawn.held[0]!.release();
    await settle(() => asked().length === OPEN);
    for (const each of drawn.held.slice(1)) await each.release();
    await settle(() =>
      Array.from({ length: OPEN }, (_, i) => raw(i + 1).includes(name(i + 1))).every(Boolean),
    );
    for (let i = 1; i <= OPEN; i += 1) expect(raw(i)).not.toContain("Couldn't load");
    client.stop();
  });
});
