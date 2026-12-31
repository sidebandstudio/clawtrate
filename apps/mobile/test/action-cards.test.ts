// An action's card in a task's chat on iPhone on the engine (#55), rendered: the real chat over a
// task as the engine serves it, folded by the engine client (`fromSnapshot`, `transcriptOf`), its
// work items the steps, and the commands the chat sends answered as the engine client answers
// them: a step's Raw by the client's own `readStepRaw`, over the engine's `task.item` read of it.
// React Native's components are host elements that keep their props, as in
// held-messages.test.ts; the system's sheet is a list of the sheets asked for, and the clipboard a
// list of what was put on it. action-details.test.ts covers what the card says, apart from how it
// is drawn. Every name and text is invented.

import {
  AttachmentStore,
  MAX_FULL_READS,
  showWidget,
  widgetsByRun,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { NotAvailable } from "@clawtrate/engine-client";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTRA_COMMANDS } from "../../../packages/engine-client/src/commands/extras.ts";
import { fromSnapshot, withoutOwn } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { SAMPLES } from "../../../packages/core/test/widget-samples.ts";
import { connected, plainClient, type PlainClient } from "./fixtures/plain-chat.ts";
import { memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { MAX_READS } from "../../../packages/ui/src/cards/raw-reads.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import type { ConversationRow } from "../src/presentation/run-activity.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, FONTS, LIGHT } from "../src/theme/tokens.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  sheets: [] as Sheet[],
  copied: [] as string[],
  alert: vi.fn(),
  widgets: true,
  placed: [] as string[],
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
    Alert: { alert: native.alert },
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
  get widgetPreview() {
    return native.widgets ? { Face: "WidgetFace", placed: async () => native.placed } : null;
  },
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** Two credentials a call carries, one with a quote JSON escapes: never shown, nor copied. */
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
const AT = 1_800_000_000_000;
const TURN = "turn-0";
const LATER = "turn-1";
const KEY = "task-disk-space";
/** The machine the engine runs on, as the screens name it. */
const MACHINE = "Garden Mac";
/** The phone on an engine: the engine's id is the connection's. */
const ENGINE = { engine: true as const, computer: MACHINE, gatewayId: "engine-test" };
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
/** What `cat notes/space.md` printed: thirteen lines, the token in its second. */
const SPACE = lines(13, (i) =>
  i === 2 ? `My token is ${SECRET}` : `${i * 10}G /srv/media/part-${i}`,
);
/** The sizes `du` printed: a hundred and twenty lines. */
const SIZES = lines(120, (i) => `${i}.0G\t/srv/media/library/collection-${i}/season`);

type Snapshot = Parameters<typeof fromSnapshot>[0];
type EngineRecord = ReturnType<typeof fromSnapshot>;
type Turn = EngineRecord["turns"][number];

/**
 * One work item of the bot's turn as the engine records it: its kind and title, its detail (a
 * command's output, a search's answer, the reasoning's text), and the input its program gave,
 * which the engine keeps for `task.item` alone (`inputCut` when it was too long to keep).
 */
type Work = {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  status?: string;
  input?: unknown;
  inputCut?: true;
  engineTool?: string;
  engineTitle?: string;
};
const work = (id: string, kind: string, title: string, detail = "", more: Partial<Work> = {}) => ({
  id,
  kind,
  title,
  detail,
  ...more,
});

/** Each task's record as the engine served it last, with its items' inputs by turn, for Raw's reads. */
const HELD = new Map<string, { record: EngineRecord; inputs: Map<string, Work> }>();
const inputKey = (turnId: string, itemId: string) => `${turnId}\0${itemId}`;

const message = (
  key: string,
  id: string,
  role: string,
  text: string,
  ordinal: number,
  turnId: string | null,
  status = role === "bot" ? "whole" : "sent",
) => ({
  id,
  taskId: key,
  role,
  text,
  status,
  turnId,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  createdAt: AT + ordinal,
  ordinal,
});

/**
 * The task `key` as the engine serves it, folded by the engine client (`fromSnapshot`,
 * `transcriptOf`): your `ask`, the bot's turn `TURN` with `works` as its items, in order, and its
 * `reply`. The turn has finished unless `turn` says otherwise. With `later`, a second message and
 * finished turn `LATER` follow, with those items.
 */
function served(
  key: string,
  ask: string,
  works: readonly Work[],
  options: {
    turn?: Partial<Turn>;
    reply?: string | null;
    replyStatus?: string;
    later?: readonly Work[];
  } = {},
): Transcript {
  const reply = options.reply === undefined ? "The library is the largest." : options.reply;
  const later = options.later ?? [];
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: key,
    sequence: 1,
    task: {
      id: key,
      botId: "otto",
      title: "Disk space",
      status: "idle",
      waitingFor: null,
      agentSessionId: null,
      agentSubscription: null,
      titleSource: "person",
      pinned: false,
      unread: false,
      archivedAt: null,
      startedBy: null,
      isMain: false,
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
      createdAt: AT,
      updatedAt: AT,
      lastSequence: 1,
    },
    messages: [
      message(key, "m1", "person", ask, 1, null),
      ...(reply === null ? [] : [message(key, "r1", "bot", reply, 2, TURN, options.replyStatus)]),
      ...(options.later
        ? [
            message(key, "m2", "person", "And now?", 3, null),
            message(key, "r2", "bot", "Done.", 4, LATER),
          ]
        : []),
    ],
    turns: [
      {
        id: TURN,
        taskId: key,
        messageId: "m1",
        status: "finished",
        canSteer: false,
        stopRequested: false,
        createdAt: AT,
        startedAt: AT + 1_000,
        endedAt: AT + 9_000,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
        ...options.turn,
      },
      ...(options.later
        ? [
            {
              id: LATER,
              taskId: key,
              messageId: "m2",
              status: "finished",
              canSteer: false,
              stopRequested: false,
              createdAt: AT + 10_000,
              startedAt: AT + 11_000,
              endedAt: AT + 19_000,
              failureKind: null,
              failureMessage: null,
              resetsAt: null,
              stopReason: null,
              handed: true,
            },
          ]
        : []),
    ],
    items: [
      ...works.map((each) => ({ each, turnId: TURN })),
      ...later.map((each) => ({ each, turnId: LATER })),
    ].map(({ each, turnId }, i) => ({
      id: each.id,
      turnId,
      taskId: key,
      kind: each.kind,
      status: each.status ?? "completed",
      title: each.title,
      engineTool: each.engineTool,
      engineTitle: each.engineTitle,
      detail: each.detail ?? "",
      ordinal: i + 1,
    })),
    requests: [],
    earlier: false,
  } as unknown as Snapshot);
  const inputs = [
    ...works.map((each) => [inputKey(TURN, each.id), each] as const),
    ...later.map((each) => [inputKey(LATER, each.id), each] as const),
  ];
  HELD.set(key, { record, inputs: new Map(inputs) });
  return transcriptOf(key, record, 1);
}

/**
 * A step's whole call and result, as the engine client answers `readStepRaw`: its own handler,
 * over the record the engine served last and the engine's `task.item` read of that item, which
 * gives its input as kept, or says it was cut.
 */
function readStepRaw(command: Extract<BridgeCommand, { type: "readStepRaw" }>) {
  const held = HELD.get(command.key)!;
  const client = {
    record: () => held.record,
    // The device's own token is the one credential the engine client hides itself.
    hideOwn: (text: string) => withoutOwn(text, SECRET),
    read: async (_kind: string, at: { turnId: string; itemId: string }) => {
      const item = held.record.items.find(
        (each) => each.id === at.itemId && each.turnId === at.turnId,
      )!;
      const { input, inputCut } = held.inputs.get(inputKey(at.turnId, at.itemId)) ?? {};
      return {
        item: { ...item, ...(input === undefined ? {} : { input }) },
        cut: false,
        ...(inputCut ? { inputCut } : {}),
      };
    },
  };
  return EXTRA_COMMANDS.readStepRaw(command, { client, mine: (key: string) => key } as never);
}

/**
 * The finished turn most tests read: a command whose output has a credential in it; two web
 * searches in a row, which fold, the second failed; then a command whose output is long. Each
 * command's input carries both credentials.
 */
const ASK = "What is eating the space?";
const HISTORY: readonly Work[] = [
  work("c1", "command", "cat notes/space.md", SPACE, {
    input: { command: "cat notes/space.md", [QUOTED]: SECRET },
  }),
  work("c2", "search", "rotated logs", "rotated at noon"),
  work("c3", "search", "missing logs", "File not found.", { status: "failed" }),
  work("c4", "command", "du -sh /srv/media/*", SIZES, {
    input: { command: "du -sh /srv/media/*", [QUOTED]: SECRET },
  }),
];

let tasks = 0;
/**
 * A task of its own as the engine serves it, the turn `works` gives for its key, on a connection
 * to the engine that writes or, `readOnly`, only reads. Each test has its own task: what a reader
 * opened is kept per task for as long as the app runs, as the desktop keeps it. `again` serves the
 * task once more, as the engine does when it changes.
 */
function opened(
  options: {
    works?: (key: string) => readonly Work[];
    readOnly?: boolean;
    ask?: string;
    later?: readonly Work[];
  } = {},
) {
  const task: Task = { ...TASK, key: `${KEY}-${(tasks += 1)}` };
  const works = options.works ?? (() => HISTORY);
  const read = (key: string) =>
    served(key, options.ask ?? ASK, works(key), options.later ? { later: options.later } : {});
  const client = plainClient(
    connected(
      { transcripts: { [task.key]: read(task.key) } },
      {
        ...ENGINE,
        ...(options.readOnly
          ? { scopes: ["operator.read"], canOperate: false, canAnswer: false, canApprove: false }
          : {}),
      },
    ),
  );
  return {
    client,
    task,
    transcript: () => client.state.transcripts[task.key]!,
    again: (key = task.key) => act(async () => client.put(read(key))),
  };
}

/** Frames asked for and not yet run, so a check waits for the chat's frames and not for a time. */
let frames = new Set<unknown>();
/** A frame asked for inside another joins in the same tick the outer one leaves, so this waits for both. */
const framesRun = () => until(() => frames.size === 0);
beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.sheets = [];
  native.copied = [];
  native.alert.mockClear();
  native.widgets = true;
  native.placed = [];
  scroll.scrollTo.mockClear();
  scroll.scrollToEnd.mockClear();
  scroll.setVisibleContentAnchorOffset.mockClear();
  const pending = (frames = new Set());
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    const id = setTimeout(() => {
      pending.delete(id);
      run();
    }, 0);
    pending.add(id);
    return id;
  });
});
afterEach(() => vi.unstubAllGlobals());

const scroll = {
  scrollTo: vi.fn(),
  scrollToEnd: vi.fn(),
  setVisibleContentAnchorOffset: vi.fn<(change: (offset: number) => number) => void>(),
};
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
 * What the engine client answers a command the chat sends: a step's whole Raw (`readStepRaw`);
 * every other command the chat sends here (opening its task, marking it read) is taken, with
 * nothing to give back.
 */
async function answer(command: BridgeCommand): Promise<unknown> {
  if (command.type === "readStepRaw") return readStepRaw(command);
  if (["openSession", "closeSession", "markRead", "keepPlace"].includes(command.type))
    return undefined;
  throw new Error(`${command.type} isn't answered here`);
}

/**
 * The chat of a task, drawn from the client's state as it changes. A command `hold` names waits
 * for its answer until the test lets it go. `named` false draws it without the runtime saying it
 * is on the engine, so no card asks for the machine's name.
 */
async function draw(
  client: PlainClient,
  screen: Screen = {},
  hold: (command: BridgeCommand) => boolean = () => false,
  named = true,
): Promise<Drawn> {
  const session = { apply: answer };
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
          fail: () => act(async () => reject(new Error("The engine didn't answer."))),
          refuse: () => act(async () => reject(new NotAvailable())),
          answer: (value) => act(async () => resolve(value)),
        });
      });
    },
    client,
    engine: named,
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
    await framesRun();
  });
}

describe("an action's card in a task's chat on iPhone on the engine (#55)", () => {
  it("F-091 F-430: each action is a card with the engine's sentence, detail and state, and searches in a row are one card", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    // VoiceOver reads each closed line as one sentence, and that it is collapsed.
    const lines = all(drawn, "action-line");
    expect(lines.map((line) => line.props.accessibilityLabel)).toEqual([
      expect.stringMatching(/^Ran cat notes\/space\.md/),
      expect.stringMatching(/^Web search · 2 calls.*1 failed/),
      expect.stringMatching(/^Ran du -sh/),
    ]);
    for (const line of lines) {
      expect(line.props.accessibilityState).toEqual({ expanded: false });
      expect(line.props.accessibilityValue).toEqual({ text: "collapsed" });
    }
    // The verb, the kind's icon and the object; the icon has no words.
    const ran = card(drawn, "Ran cat");
    const sentence = one(drawn, "action-sentence", ran);
    // A command line is the object, whole and in one typeface, with no detail line under it.
    expect(textOf(sentence).replace(/\s+/g, " ")).toBe("Ran cat notes/space.md");
    expect(all(drawn, "action-detail", ran)).toHaveLength(0);
    const object = sentence.findAll(
      (node) => typeof node.type === "string" && node.children.join("") === " cat notes/space.md",
    );
    expect(styleOf(object[0]!).fontFamily).toBe(FONTS.mono);
    expect(sentence.findAll((node) => (node.type as string) === "SymbolView")).toHaveLength(1);
    // A command that returned, with no time recorded, has nothing at its right: no "Call made".
    expect(all(drawn, "action-state", ran)).toHaveLength(0);
    const fold = card(drawn, "Web search");
    expect(textOf(one(drawn, "action-state", fold))).toBe("1 failed");
    expect(colorOf(one(drawn, "action-state", fold))).toBe(LIGHT.danger);
    expect(all(drawn, "action-fold")).toHaveLength(1);
    // Nothing is opened yet: no readable view, no Raw.
    expect(all(drawn, "action-body")).toHaveLength(0);
    expect(all(drawn, "action-rows")).toHaveLength(0);
    expect(leaks(shownWords(drawn))).toBe(false);
  });

  it("F-293: a tap opens a card in place to its readable view in the desktop's words, and a second tap closes it; only that card opens", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const ran = card(drawn, "Ran cat");
    await press(ran);
    expect(isOpen(ran)).toBe(true);
    expect(ran.props.accessibilityValue).toBeUndefined();
    const body = one(drawn, "action-body");
    expect(one(drawn, "action-tab-readable", body).props.accessibilityState).toEqual({
      selected: true,
    });
    expect(textOf(one(drawn, "action-readable", body))).toContain("Output");
    // The output, as the desktop's view reads it: eight lines, then Show all 13 lines, scrubbed.
    const shown = redact(SPACE);
    const result = () => one(drawn, "action-result", body);
    expect(textOf(result())).toBe(shown.split("\n").slice(0, 8).join("\n"));
    const lines = () => one(drawn, "action-result-text", body);
    expect(lines().props.numberOfLines).toBe(8);
    expect(textOf(one(drawn, "action-more", body))).toBe("Show all 13 lines");
    await press(one(drawn, "action-more", body));
    expect(textOf(result())).toBe(shown);
    expect(lines().props.numberOfLines).toBeUndefined();
    expect(textOf(one(drawn, "action-more", body))).toBe("Show fewer");
    expect(leaks(shownWords(drawn))).toBe(false);
    // Only this card opened.
    expect(all(drawn, "action-body")).toHaveLength(1);
    expect(isOpen(card(drawn, "Web search"))).toBe(false);
    await press(ran);
    expect(isOpen(ran)).toBe(false);
    expect(all(drawn, "action-body")).toHaveLength(0);
    await press(ran);
    expect(textOf(one(drawn, "action-result"))).toBe(shown);
  });

  it("F-293: an open command card shows its command once, whole, and no sentence over the output that answers it (#2428)", async () => {
    const { client, task } = opened();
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
    expect(one(drawn, "action-sentence", box).props.numberOfLines).toBeUndefined();
    const readable = textOf(one(drawn, "action-readable", box));
    expect(readable).toContain("Runs on");
    expect(readable).not.toContain("Command");
    expect(textOf(box)).not.toContain("does not say whether the work was done");
  });

  it("F-293: opening holds the reader's place: the tapped line stays under the finger, the end isn't followed, and new cards still arrive", async () => {
    let works: readonly Work[] = HISTORY;
    const { client, again, task } = opened({ works: () => works });
    const drawn = await draw(client, { task });
    // A reader at the end follows it: the list keeps them there as more comes.
    await scrolled(drawn, 300, 1000);
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(true);
    scroll.scrollToEnd.mockClear();
    scroll.scrollTo.mockClear();
    await press(card(drawn, "Ran du"));
    await grows(drawn, 1500);
    // Nothing scrolled: the line is where it was, and what opened grows below it.
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(false);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    // Jump to latest says there is more below.
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
    // A new action arrives while it is open: drawn, the open one stays open, and nothing scrolls.
    works = [...HISTORY, work("c5", "file_change", "notes/after.md")];
    await again();
    await settle(() => all(drawn, "action-line").length === 4);
    await grows(drawn, 1600);
    expect(isOpen(card(drawn, "Ran du"))).toBe(true);
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(false);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    expect(scroll.scrollTo).not.toHaveBeenCalled();
  });

  it("F-293 F-294: a fold opens to its actions, each opening to its own, the failed one with its error", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    await press(card(drawn, "Web search"));
    const rows = one(drawn, "action-rows");
    const each = all(drawn, "action-row", rows);
    expect(each.map((row) => row.props.accessibilityLabel)).toEqual([
      expect.stringMatching(/rotated logs/),
      expect.stringMatching(/^Couldn't search the web for "missing logs".*failed$/),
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
  });

  it("F-293: opening a failed action shows the whole scrubbed reason and lets VoiceOver read it", async () => {
    const reason = `${"The operation could not finish. ".repeat(5)}Details: ${SECRET}.`;
    const works = HISTORY.map((each) =>
      each.id === "c1" || each.id === "c3" ? { ...each, detail: reason, status: "failed" } : each,
    );
    const { client, task } = opened({ works: () => works });
    const drawn = await draw(client, { task });
    const single = card(drawn, "Couldn't run cat");
    expect(single.props.accessibilityLabel).toContain("…");
    await press(single);
    expect(textOf(one(drawn, "action-detail", single))).toBe(redact(reason));
    expect(single.props.accessibilityLabel).toBeUndefined();

    await press(card(drawn, "Web search"));
    const row = all(drawn, "action-row", one(drawn, "action-rows"))[1]!;
    const detail = () => one(drawn, "action-detail", row);
    expect(textOf(detail())).toMatch(/…$/);
    expect(detail().props.numberOfLines).toBe(1);
    expect(row.props.accessibilityLabel).toContain("…");
    await press(row);
    expect(row.props.accessibilityLabel).toBeUndefined();
    expect(textOf(detail())).toBe(redact(reason));
    expect(detail().props.numberOfLines).toBeUndefined();
    await act(async () => drawn.renderer.unmount());
  });

  it("F-689: the engine client's own Raw answer hides this device's token before the chat gets it", async () => {
    const { task } = opened();
    const read = await readStepRaw({ type: "readStepRaw", key: task.key, stepId: "tool:c1" });
    expect(read?.status).toBe("available");
    expect(JSON.stringify(read)).not.toContain(SECRET);
    expect(JSON.stringify(read)).toContain(REDACTED);
  });

  it("F-093: Raw shows what the engine kept of the call, in monospace and selectable, scrubbed, read only once Raw shows", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const ran = card(drawn, "Ran cat");
    await press(ran);
    // Readable needs nothing more than the step: nothing is asked until Raw shows.
    expect(reads()).toEqual([]);
    await press(one(drawn, "action-tab-raw", shell(ran)));
    expect(one(drawn, "action-tab-raw", shell(ran)).props.accessibilityState).toEqual({
      selected: true,
    });
    expect(reads()).toEqual([
      { type: "readStepRaw", key: task.key, stepId: "tool:c1", runId: TURN },
    ]);
    const raw = () => one(drawn, "action-raw", shell(ran));
    await settle(() => textOf(raw()).includes("Arguments"));
    const words = textOf(raw());
    for (const part of ["Tool", "Arguments", "Result", "Timing", "Identifiers", "c1"])
      expect(words).toContain(part);
    expect(words).toContain(task.key);
    expect(words).toContain('"command": "cat notes/space.md"');
    expect(words).toContain(REDACTED);
    expect(leaks(shownWords(drawn))).toBe(false);
    const parts = [
      ...all(drawn, "action-raw-block-text", raw()),
      ...all(drawn, "action-raw-value", raw()),
    ];
    expect(parts.length).toBeGreaterThan(4);
    for (const part of parts) {
      expect(part.props.selectable).toBe(true);
      expect(JSON.stringify(part.props.style)).toContain("JetBrainsMono");
    }
    // The long output: asked for once Raw shows, not before.
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    expect(reads()).toHaveLength(1);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    expect(reads().at(-1)).toEqual({
      type: "readStepRaw",
      key: task.key,
      stepId: "tool:c4",
      runId: TURN,
    });
    const whole = () => one(drawn, "action-raw", shell(sizes));
    await settle(() => textOf(whole()).includes("collection-1/"));
    // Long, it shows eight lines with Show all, as the desktop bounds it.
    expect(textOf(whole())).not.toContain("collection-120");
    const more = all(drawn, "action-more", whole()).filter((each) =>
      /^Show all 120 lines$/.test(textOf(each)),
    );
    expect(more).toHaveLength(1);
    await press(more[0]!);
    expect(textOf(whole())).toContain("collection-120");
    // Back to Readable and to Raw again: read once.
    await press(one(drawn, "action-tab-readable", shell(sizes)));
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    expect(reads()).toHaveLength(2);
  });

  it("F-093: a call whose input the engine cut says so in Raw, with what it kept", async () => {
    const works = HISTORY.map((each) =>
      each.id === "c4" ? { ...each, inputCut: true as const } : each,
    );
    const { client, task } = opened({ works: () => works });
    const drawn = await draw(client, { task });
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    const raw = () => textOf(one(drawn, "action-raw", shell(sizes)));
    await settle(() => raw().includes("Result"));
    expect(raw()).toContain("The engine keeps a call's input up to 64 KB.");
    expect(raw()).toContain("collection-1/");
  });

  it("#1322: the older of two turns that reuse a call id opens Raw on its own turn's call", async () => {
    const { client, task } = opened({
      works: () => [HISTORY[0]!],
      later: [{ ...HISTORY[3]!, id: HISTORY[0]!.id }],
    });
    const drawn = await draw(client, { task });
    const older = card(drawn, "Ran cat");
    await press(older);
    await press(one(drawn, "action-tab-raw", shell(older)));
    const raw = () => textOf(one(drawn, "action-raw", shell(older)));
    await settle(() => raw().includes("Arguments"));
    expect(raw()).toContain('"command": "cat notes/space.md"');
    expect(raw()).toContain(TURN);
    expect(raw()).not.toContain(LATER);
    expect(raw()).not.toContain("du -sh");
  });

  it("#5781: each of two turns that reuse a call id reads Raw of its own turn's call, whichever opens first", async () => {
    const { client, task } = opened({
      works: () => [HISTORY[0]!],
      later: [{ ...HISTORY[3]!, id: HISTORY[0]!.id }],
    });
    const drawn = await draw(client, { task });
    const rawOf = async (words: string) => {
      const line = card(drawn, words);
      await press(line);
      await press(one(drawn, "action-tab-raw", shell(line)));
      const raw = () => textOf(one(drawn, "action-raw", shell(line)));
      await settle(() => raw().includes("Arguments"));
      return raw();
    };
    const later = await rawOf("Ran du");
    expect(later).toContain('"command": "du -sh /srv/media/*"');
    expect(later).toContain(LATER);
    expect(later).not.toContain("cat notes/space.md");
    const older = await rawOf("Ran cat");
    expect(older).toContain('"command": "cat notes/space.md"');
    expect(older).not.toContain(LATER);
    expect(drawn.commands.filter((command) => command.type === "readStepRaw")).toEqual([
      { type: "readStepRaw", key: task.key, stepId: "tool:c1", runId: LATER },
      { type: "readStepRaw", key: task.key, stepId: "tool:c1", runId: TURN },
    ]);
  });

  it("#5781 #5802: two turns that reuse a call id each draw their action as a row of its own, under its own turn", async () => {
    const { client, task } = opened({
      works: () => [HISTORY[0]!],
      later: [{ ...HISTORY[3]!, id: HISTORY[0]!.id }],
    });
    const drawn = await draw(client, { task });
    const list = one(drawn, "transcript");
    const rows = list.props.data as ConversationRow[];
    const keys = rows.map((row, index) => list.props.keyExtractor(row, index) as string);
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      rows.flatMap((row) =>
        row.kind === "action" ? [[row.activityId, row.calls[0]!.runId, row.text]] : [],
      ),
    ).toEqual([
      [TURN, TURN, expect.stringMatching(/^Ran cat/)],
      [LATER, LATER, expect.stringMatching(/^Ran du/)],
    ]);
  });

  it("#5802: opening an action of one of two turns that reuse a call id leaves the other turn's closed, and on Readable", async () => {
    const { client, task } = opened({
      works: () => [HISTORY[0]!],
      later: [{ ...HISTORY[3]!, id: HISTORY[0]!.id }],
    });
    const drawn = await draw(client, { task });
    const older = () => card(drawn, "Ran cat");
    const later = () => card(drawn, "Ran du");
    const tab = (line: ReactTestInstance, view: string) =>
      one(drawn, `action-tab-${view}`, shell(line)).props.accessibilityState;
    await press(older());
    expect(isOpen(older())).toBe(true);
    expect(isOpen(later())).toBe(false);
    expect(all(drawn, "action-body")).toHaveLength(1);
    await press(one(drawn, "action-tab-raw", shell(older())));
    await press(later());
    expect(isOpen(later())).toBe(true);
    expect(tab(later(), "readable")).toEqual({ selected: true });
    expect(tab(older(), "raw")).toEqual({ selected: true });
    await press(older());
    expect(isOpen(older())).toBe(false);
    expect(isOpen(later())).toBe(true);
  });

  it("F-431: touch and hold offers Copy result, which copies exactly the result the readable view shows, scrubbed; a fold offers Copy list; a scroll under the finger opens nothing", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const ran = card(drawn, "Ran cat");
    await hold(drawn, ran, true);
    expect(native.sheets).toEqual([]);
    await hold(drawn, ran);
    // Headed by the whole line, untruncated.
    expect(native.sheets.at(-1)!.options.title).toBe("Ran cat notes/space.md");
    expect(native.sheets.at(-1)!.options.options).toEqual([
      "Copy result",
      "Copy command",
      "Cancel",
    ]);
    await choose("Copy result");
    await settle(() => native.copied.length === 1);
    // Every line the view shows once Show all is pressed: the output, scrubbed.
    await press(ran);
    await press(one(drawn, "action-more"));
    expect(native.copied).toEqual([textOf(one(drawn, "action-result"))]);
    expect(native.copied[0]).toContain(`My token is ${REDACTED}`);
    expect(native.copied[0]).not.toContain(SECRET);
    expect(native.announced).toContain("Copied result");
    // A fold: its actions, one per line.
    await hold(drawn, card(drawn, "Web search"));
    expect(native.sheets.at(-1)!.options.options).toEqual(["Copy list", "Cancel"]);
    await choose("Copy list");
    await settle(() => native.copied.length === 2);
    expect(native.copied[1]!.split("\n")).toEqual([
      expect.stringMatching(/rotated logs/),
      expect.stringMatching(/^Couldn't search the web for "missing logs"/),
    ]);
    expect(native.announced).toContain("Copied list");
    // VoiceOver has the same choice as a custom action on each line.
    expect(card(drawn, "Web search").props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy list" },
    ]);
    expect(card(drawn, "Ran du").props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy result" },
      { name: "copyCommand", label: "Copy command" },
    ]);
    // A hold never moves the conversation.
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
  });

  it("F-431: a command card's touch and hold offers Copy command, which copies the whole command as the line shows it, scrubbed (#2428)", async () => {
    const command = `rsync -a --password-file=${SECRET} /srv/media/films/ /mnt/backup/media/films/ --exclude '*.part' --delete-after`;
    const { client, task } = opened({
      ask: "Back up the films.",
      works: () => [work("c1", "command", command, "sent 12G")],
    });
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
    expect(textOf(one(drawn, "action-sentence", shell(ran)))).toContain(shown);
    expect(native.announced).toContain("Copied command");
    expect(ran.props.accessibilityActions).toContainEqual({
      name: "copyCommand",
      label: "Copy command",
    });
  });

  it("F-431: a row of a fold of commands offers Copy command too, by touch and hold and to VoiceOver (#2428)", async () => {
    const { client, task } = opened({
      ask: "Check the disks.",
      works: () => [
        work("c1", "command", "df -h /srv/media", "84% used"),
        work("c2", "command", `du -sh /srv/media/* --exclude=${SECRET}`, "12G films"),
      ],
    });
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
  });

  /** A turn that only reasoned, then replied. */
  const thoughtOnly = (thought: string, reply = "Rain on Monday.") => ({
    ask: "Read the forecast.",
    works: () => [work("r1", "thinking", "Thinking", thought)],
    reply,
  });

  it("F-423 F-090: reasoning and a reply have one Thought line over the reply, and no action or run line", async () => {
    const { client, task } = opened(thoughtOnly("Check the date first."));
    const drawn = await draw(client, { task });
    const order = drawn.renderer.root
      .findAll(
        (node) =>
          typeof node.type === "string" &&
          ["turn-user", "thought-line", "turn-bot", "action-line", "run-line"].includes(
            node.props.testID as string,
          ),
      )
      .map((node) => node.props.testID as string);
    expect(order).toEqual(["turn-user", "thought-line", "turn-bot"]);
  });

  it("F-423: a turn that only thought draws one Thought line, which opens to its reasoning", async () => {
    const { client, task } = opened(thoughtOnly("Check the date first."));
    const drawn = await draw(client, { task });
    const lines = drawn.renderer.root.findAll(
      (node) => (node.type as string) === "Text" && textOf(node).startsWith("Thought"),
    );
    expect(lines).toHaveLength(1);
    // The engine keeps no times for a step: the line says no duration.
    expect(one(drawn, "thought-line").props.accessibilityLabel).toBe("Thought");
    await press(one(drawn, "thought-line"));
    expect(textOf(one(drawn, "thought-text"))).toBe("Check the date first.");
  });

  it("F-423 F-090: the Thought of a running turn stays open with its Raw as the engine keeps it once the turn ends, inside run activity", async () => {
    const text = "Check the forecast date.";
    const reply = "Rain on Monday.";
    const ask = "What is the forecast?";
    const thinking = [work("r1", "thinking", "Thinking", text)];
    const { client, task } = opened({ ask, works: () => [] });
    try {
      const drawn = await draw(client, { task });
      // The turn runs: it has thought and replied, and hasn't ended.
      await act(async () =>
        client.put(
          served(task.key, ask, thinking, {
            reply,
            turn: { status: "running", endedAt: null },
          }),
        ),
      );
      expect(all(drawn, "turn-bot")).toHaveLength(1);
      const line = () => one(drawn, "thought-line");
      expect(all(drawn, "thought-line")).toHaveLength(0);
      expect(shownWords(drawn)).not.toContain(text);
      await openActivity(drawn);
      expect(line().props.accessibilityLabel).toBe("Thought");
      expect(isOpen(line())).toBe(false);
      expect(all(drawn, "thought-text")).toHaveLength(0);
      await press(line());
      expect(textOf(one(drawn, "thought-text"))).toBe(text);
      expect(drawn.commands.some((c) => c.type === "readStepRaw")).toBe(false);
      await press(one(drawn, "thought-raw-toggle"));
      await settle(() => all(drawn, "action-raw-block").length === 1);
      expect(drawn.commands.filter((c) => c.type === "readStepRaw")).toEqual([
        { type: "readStepRaw", key: task.key, stepId: "reasoning:r1", runId: TURN },
      ]);
      const kept = { kind: "thinking", title: "Thinking" };
      expect(textOf(one(drawn, "action-raw"))).toContain("history returned it");
      expect(JSON.parse(textOf(one(drawn, "action-raw-block-text")))).toEqual(kept);
      // The turn ends.
      await act(async () => client.put(served(task.key, ask, thinking, { reply })));
      expect(line().props.accessibilityLabel).toBe("Thought");
      expect(isOpen(line())).toBe(true);
      expect(JSON.parse(textOf(one(drawn, "action-raw-block-text")))).toEqual(kept);
      expect(all(drawn, "action-line")).toHaveLength(0);
      // Ended, the turn has no line of its own: its Thought line is the only one.
      expect(all(drawn, "run-line")).toHaveLength(0);
      await press(line());
      expect(all(drawn, "thought-text")).toHaveLength(0);
      expect(shownWords(drawn)).not.toContain(text);
    } finally {
      client.stop();
    }
  });

  it("#1755: a thought's Raw names the machine its bot runs on, not the gateway", async () => {
    const { client, task } = opened(thoughtOnly("Check the date first."));
    const drawn = await draw(client, { task });
    await press(one(drawn, "thought-line"));
    await press(one(drawn, "thought-raw-toggle"));
    await settle(() => all(drawn, "action-raw-block").length === 1);
    const raw = textOf(one(drawn, "action-raw"));
    expect(raw).toContain(`Reasoning as ${MACHINE}'s history returned it`);
    expect(raw).not.toContain("gateway");
  });

  it("#2318: a thought's Raw, on its way, says it is loading what the machine sent", async () => {
    const { client, task } = opened(thoughtOnly("Check the date first."));
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    await press(one(drawn, "thought-line"));
    await press(one(drawn, "thought-raw-toggle"));
    expect(textOf(one(drawn, "action-raw"))).toBe(`Loading what ${MACHINE} sent…`);
    await drawn.held[0]!.release();
    await settle(() => all(drawn, "action-raw-block").length === 1);
  });

  it("#2318: an action's Raw names its region for VoiceOver after the machine, not the gateway", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const ran = card(drawn, "Ran cat");
    await press(ran);
    await press(one(drawn, "action-tab-raw", shell(ran)));
    await settle(() => textOf(one(drawn, "action-raw", shell(ran))).includes("Arguments"));
    expect(one(drawn, "action-raw", shell(ran)).props.accessibilityLabel).toBe(
      `What ${MACHINE} sent`,
    );
  });

  it("#1755: Raw opens and closes with its thought where it was on screen, also when the Raw arrives late", async () => {
    const { client, task } = opened(thoughtOnly("Check the date first."));
    const drawn = await draw(client, { task });
    await press(one(drawn, "thought-line"));
    // The thought's top is 100 points above the screen, and the reader is near the end.
    await scrolled(drawn, 300, 1000);
    const view = one(drawn, "transcript");
    const thought = (view.children.slice(1) as ReactTestInstance[]).find(
      (cell) => all(drawn, "thought-raw-toggle", cell).length > 0,
    )!;
    await act(async () =>
      thought.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 200, width: 358, height: 400 } },
      }),
    );
    /** The list moves the reader by `by` as the content becomes `content`, as it does to keep the reply in place. */
    const moves = async (y: number, content: number) => {
      await act(async () => {
        view.props.onContentSizeChange(390, content);
        view.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: content },
            layoutMeasurement: { height: 700 },
          },
        });
        await framesRun();
      });
    };
    const backBy = () =>
      scroll.setVisibleContentAnchorOffset.mock.calls.map(([change]) => change(0));
    await press(one(drawn, "thought-raw-toggle"));
    // "Loading…" first: the list keeps the reply in place, so the thought moves up 40 points.
    await moves(340, 1040);
    expect(backBy()).toEqual([-40]);
    // Left at the end by that move, the chat still holds: it doesn't follow the end.
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(false);
    await moves(300, 1040);
    // The Raw arrives past the second a page's pin lasts, and grows the row again.
    await act(() => sleep(1100));
    await moves(900, 1600);
    expect(backBy()).toEqual([-40, -600]);
    await moves(300, 1600);
    // Closed, it shrinks, and the list keeps the reply in place again.
    scroll.setVisibleContentAnchorOffset.mockClear();
    await press(one(drawn, "thought-raw-toggle"));
    await moves(0, 1000);
    expect(backBy()).toEqual([300]);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
  });

  it("F-429 F-423: a Thought stays open through scrolling, task navigation and a reconnect, on the engine it was opened on", async () => {
    const other = "task-forecast-other";
    const text = "Read the date first.";
    const { client, again, task } = opened({
      ask: "What day?",
      works: (key) => [
        work("r1", "thinking", "Thinking", key === other ? "Check a different calendar." : text),
      ],
    });
    const both = { task };
    const drawn = await draw(client, both);
    const line = () => one(drawn, "thought-line");
    await press(line());
    await press(one(drawn, "thought-raw-toggle"));
    await scrolled(drawn, 1500, 2400);
    await scrolled(drawn, 0, 2400);
    expect(textOf(one(drawn, "thought-text"))).toBe(text);
    await again(other);
    await drawn.update({ ...both, task: { ...task, key: other, botId: "fern" } });
    expect(isOpen(line())).toBe(false);
    expect(shownWords(drawn)).not.toContain(text);
    await drawn.update(both);
    expect(isOpen(line())).toBe(true);
    expect(isOpen(one(drawn, "thought-raw-toggle"))).toBe(true);
    // A reconnect serves the task again.
    await act(async () => client.reconnect());
    expect(textOf(one(drawn, "thought-text"))).toBe(text);
    // The same task on another engine: nothing of it was opened there.
    const another = plainClient(
      connected(
        { transcripts: { [task.key]: client.state.transcripts[task.key]! } },
        { ...ENGINE, gatewayId: "engine-other" },
      ),
    );
    const there = await draw(another, both);
    expect(isOpen(one(there, "thought-line"))).toBe(false);
    expect(all(there, "thought-text")).toHaveLength(0);
    await act(async () => there.renderer.unmount());
    await drawn.update({
      ...both,
      state: (live) => ({
        ...live,
        connection: {
          ...live.connection,
          gatewayId: "engine-other",
          target: live.connection.target + 1,
        },
      }),
    });
    expect(all(drawn, "thought-line")).toHaveLength(0);
    expect(shownWords(drawn)).not.toContain(text);
    await drawn.update(both);
    expect(isOpen(line())).toBe(true);
  });

  it("F-429: what was opened stays open after scrolling away and back, another task and back, and a reconnect, in its view", async () => {
    let other = "";
    const { client, again, task } = opened({ works: (key) => (key === other ? [] : HISTORY) });
    other = `${task.key}:backups`;
    const drawn = await draw(client, { task });
    await press(card(drawn, "Ran cat"));
    await press(one(drawn, "action-tab-raw"));
    await press(card(drawn, "Web search"));
    await press(all(drawn, "action-row")[1]!);
    const shownNow = () => ({
      ran: isOpen(card(drawn, "Ran cat")),
      raw: all(drawn, "action-raw").length,
      fold: isOpen(card(drawn, "Web search")),
      rows: all(drawn, "action-row").map(isOpen),
      sizes: isOpen(card(drawn, "Ran du")),
    });
    const was = { ran: true, raw: 1, fold: true, rows: [false, true], sizes: false };
    expect(shownNow()).toEqual(was);
    await scrolled(drawn, 1200, 2400);
    await scrolled(drawn, 0, 2400);
    expect(shownNow()).toEqual(was);
    // Another task: its chat has none of these cards. Back again, they are as they were.
    await again(other);
    await drawn.update({ task: { ...task, key: other, title: "Backups" } });
    expect(all(drawn, "action-line")).toHaveLength(0);
    await drawn.update({ task });
    await settle(() => all(drawn, "action-line").length === 3);
    expect(shownNow()).toEqual(was);
    // A reconnect serves the task again: nothing closes.
    await act(async () => client.reconnect());
    expect(shownNow()).toEqual(was);
  });

  it("F-432: an open running step shows its output as the engine streams it, asking for nothing more", async () => {
    const ask = "How big is the media folder?";
    const { client, task } = opened({ ask, works: () => [] });
    const drawn = await draw(client, { task: { ...task, status: "running" } });
    // The turn runs its command, whose output the engine gives as it comes.
    const going = (output: string) =>
      act(async () => {
        client.put(
          served(
            task.key,
            ask,
            [work("c9", "command", "du -sh /srv/media", output, { status: "running" })],
            { reply: null, turn: { status: "running", endedAt: null } },
          ),
        );
        await sleep(20);
      });
    await going("");
    await openActivity(drawn);
    await settle(() => all(drawn, "action-line").length === 1);
    const line = () => one(drawn, "action-line");
    expect(line().props.accessibilityLabel).toMatch(/^Running du/);
    expect(all(drawn, "action-working", line())).toHaveLength(1);
    // Closed, it shows nothing of its output.
    await going("12G\t/srv/media/films");
    expect(all(drawn, "action-result")).toHaveLength(0);
    const asked = () => drawn.commands.length;
    const before = asked();
    await press(line());
    const body = one(drawn, "action-body");
    expect(textOf(body)).toContain("Output so far");
    expect(textOf(one(drawn, "action-result", body))).toBe("12G\t/srv/media/films");
    await going("12G\t/srv/media/films\n3G\t/srv/media/music");
    expect(textOf(one(drawn, "action-result"))).toBe("12G\t/srv/media/films\n3G\t/srv/media/music");
    // While it runs there is no result to copy; its command is there.
    expect(line().props.accessibilityActions).toEqual([
      { name: "copyCommand", label: "Copy command" },
    ]);
    // Opening and streaming asked for nothing.
    expect(asked()).toEqual(before);
    // The connection lost: what was running is last seen running, and stays open.
    await drawn.update({
      task: { ...task, status: "running" },
      state: (live) => ({ ...live, connection: { ...live.connection, status: "disconnected" } }),
    });
    expect(textOf(one(drawn, "action-state", line()))).toBe("Last seen running");
    expect(line().props.accessibilityLabel).toContain("last seen running");
    expect(isOpen(line())).toBe(true);
  });

  it("in dark, at the largest text size and on a connection that reads only: the dark palette, the state on a line of its own, 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.1, scale: 3 };
    const { client, task } = opened({ readOnly: true });
    const drawn = await draw(client, { task, dark: true });
    expect(all(drawn, "read-only")).toHaveLength(1);
    const ran = card(drawn, "Ran cat");
    expect(styleOf(shell(ran)).backgroundColor).toBe(DARK["bg-bubble"]);
    expect(DARK["bg-bubble"]).not.toBe(LIGHT["bg-bubble"]);
    expect(styleOf(ran).minHeight).toBeGreaterThanOrEqual(44);
    // The sentence keeps its row; the state comes under it.
    const fold = card(drawn, "Web search");
    const sentence = one(drawn, "action-sentence", fold);
    expect(all(drawn, "action-state", sentence.parent!)).toHaveLength(0);
    expect(all(drawn, "action-state", fold)).toHaveLength(1);
    // Opening, Raw and the fold's rows on a read-only connection, every target 44 points.
    await press(ran);
    for (const tab of ["action-tab-readable", "action-tab-raw"]) {
      const node = one(drawn, tab);
      expect(styleOf(node).minHeight).toBe(44);
      expect(node.props.hitSlop).toBeUndefined();
    }
    expect(styleOf(one(drawn, "action-more")).minHeight).toBeGreaterThanOrEqual(44);
    await press(fold);
    for (const row of all(drawn, "action-row")) expect(styleOf(row).minHeight).toBe(44);
    await press(one(drawn, "action-tab-raw"));
    await settle(() => textOf(one(drawn, "action-raw")).includes("Arguments"));
  });

  it("a Raw read the engine doesn't answer yet is one quiet line with no Try again", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    await drawn.held[0]!.refuse();
    expect(textOf(one(drawn, "action-raw", shell(sizes)))).toBe("Raw isn't available yet.");
    expect(all(drawn, "action-raw-retry")).toHaveLength(0);
  });

  it("F-093 F-429: a Raw read is this step's on this engine: an answer that comes once the chat is elsewhere isn't shown, and Raw asks again; one that fails offers Try again", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const sizes = card(drawn, "Ran du");
    await press(sizes);
    await press(one(drawn, "action-tab-raw", shell(sizes)));
    const raw = () => textOf(one(drawn, "action-raw", shell(sizes)));
    expect(reads()).toHaveLength(1);
    const loading = raw();
    expect(loading).toMatch(/^Loading/);
    // The connection moves to another engine while the read is on its way: the answer that comes
    // is that chat's no longer, and nothing of it shows.
    const away = (live: ClawtrateState) => ({
      ...live,
      connection: { ...live.connection, gatewayId: "engine-elsewhere" },
    });
    await drawn.update({ task, state: away });
    const elsewhere = raw();
    expect(elsewhere).not.toBe(loading);
    await drawn.held[0]!.release();
    expect(raw()).toBe(elsewhere);
    expect(reads()).toHaveLength(1);
    // Back on the engine it was opened on, nothing is kept for it: Raw asks again, and shows it.
    await drawn.update({ task });
    expect(reads()).toHaveLength(2);
    await drawn.held[1]!.release();
    expect(raw()).toContain("collection-1/");
    // A read that fails says so, with Try again on a 44-point target, which asks again.
    await press(one(drawn, "action-tab-readable", shell(sizes)));
    await press(sizes);
    await press(sizes);
    expect(reads()).toHaveLength(2);
    const failing = opened();
    const second = await draw(
      failing.client,
      { task: failing.task },
      (command) => command.type === "readStepRaw",
    );
    const theirs = card(second, "Ran du");
    await press(theirs);
    await press(one(second, "action-tab-raw", shell(theirs)));
    await second.held[0]!.fail();
    const retry = one(second, "action-raw-retry", shell(theirs));
    expect(textOf(one(second, "action-raw", shell(theirs)))).toMatch(/^Couldn't load/);
    expect(styleOf(retry).minHeight).toBeGreaterThanOrEqual(44);
    await press(retry);
    expect(second.commands.filter((command) => command.type === "readStepRaw")).toHaveLength(2);
    await second.held[1]!.release();
    expect(textOf(one(second, "action-raw", shell(theirs)))).toContain("collection-1/");
    expect(leaks(shownWords(drawn))).toBe(false);
  });

  it("F-093: Raw never sits on Loading: a read on its way isn't asked twice, and a kept answer isn't asked again", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const ran = card(drawn, "Ran cat");
    await press(ran);
    await press(one(drawn, "action-tab-raw", shell(ran)));
    const raw = () => textOf(one(drawn, "action-raw", shell(ran)));
    expect(reads()).toEqual([
      { type: "readStepRaw", key: task.key, stepId: "tool:c1", runId: TURN },
    ]);
    // On its way: switching tabs and drawing again asks nothing more.
    await press(one(drawn, "action-tab-readable", shell(ran)));
    await press(one(drawn, "action-tab-raw", shell(ran)));
    await drawn.update({ task });
    expect(reads()).toHaveLength(1);
    await drawn.held[0]!.release();
    expect(raw()).toContain("cat notes/space.md");
    expect(raw()).not.toMatch(/^Loading/);
    // Closed and opened again, the answer is kept: nothing is asked.
    await press(ran);
    await press(ran);
    expect(raw()).toContain("cat notes/space.md");
    expect(reads()).toHaveLength(1);
    expect(leaks(shownWords(drawn))).toBe(false);
  });

  it("Show all draws a long block in pieces, so no one text is too tall to draw", async () => {
    const wide = `${"9.0G\t/srv/media/\n".repeat(1_600)}end`;
    const { client, task } = opened({
      works: () => [work("c1", "command", "du -sh /srv/media/*", wide)],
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
    // All of it, every line, across the pieces.
    expect(textOf(block).replaceAll("\n", "")).toBe(wide.replaceAll("\n", ""));
  });

  it("F-293: a card that grows or closes above the reader's place keeps that place: the list holds the row in view, and the chat scrolls nothing of its own", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const transcript = () => one(drawn, "transcript");
    expect(transcript().props.maintainVisibleContentPosition).toBe(true);
    await scrolled(drawn, 400, 3_000);
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    const read = card(drawn, "Ran cat");
    await press(read);
    await grows(drawn, 3_400);
    await press(read);
    await grows(drawn, 3_000);
    expect(transcript().props.maintainVisibleContentPosition).toBe(true);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    client.stop();
  });

  it("a long block's own scroll has nothing above it that takes the touch: the card's tap and hold are on its line alone", async () => {
    const { client, task } = opened();
    const drawn = await draw(client, { task });
    const read = card(drawn, "Ran cat");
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

  /** The line of the card that opens note `i` of `prefix`. */
  const opener = (prefix: string, i: number) =>
    `Call to open ${prefix}${String(i).padStart(2, "0")}`;
  /**
   * `count` calls of the bot's own tools, each opening the note `path` gives and a card of its own
   * (calls of tools by other names never fold), each with long output.
   */
  const cards = (prefix: string, count: number, path: (i: number) => string): Work[] =>
    Array.from({ length: count }, (_, i) =>
      work(
        `${prefix}${i + 1}`,
        "tool_call",
        `open_${prefix}${String(i + 1).padStart(2, "0")}`,
        `${"line of the note\n".repeat(20)}${i + 1}`,
        { input: { path: path(i + 1) } },
      ),
    );

  it("F-093: with more Raw panels open than reads are kept, and than were ever tracked together, each asks once and the chat settles; every one whose answer gave way offers Try again, which asks once", async () => {
    // Twice the reads kept and one more: no shared record of who asked can hold them all.
    const OPEN = 2 * MAX_READS + 1;
    const label = (i: number) => opener("n", i);
    const name = (i: number) => `notes/n${String(i).padStart(2, "0")}.md`;
    // Each a call of a tool by its own name, so no two fold.
    const rows = cards("n", OPEN, name);
    const { client, task } = opened({ works: () => rows });
    // On the engine, each card asks the store for the machine's name, and seventeen open panels
    // pass the 32 listeners a store holds: drawn without it here.
    const drawn = await draw(client, { task }, () => false, false);
    const reads = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    const raw = (i: number) => textOf(one(drawn, "action-raw", shell(card(drawn, label(i)))));
    const gaveWay = (i: number) => raw(i).includes("Couldn't load");
    for (let i = 1; i <= OPEN; i += 1) {
      const line = card(drawn, label(i));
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
    await press(one(drawn, "action-raw-retry", shell(card(drawn, label(1)))));
    await settle(() => raw(1).includes(name(1)));
    expect(reads()).toHaveLength(OPEN + 1);
    expect(gaveWay(evicted + 1)).toBe(true);
    client.stop();
    // 49 cards opened one by one: some seconds alone, many more on a loaded machine.
  }, 120_000);

  /** `count` commands that read notes, each a card of its own, the notes' names prefixed. */
  const notes = (prefix: string, count: number) => ({
    label: (i: number) => opener(prefix, i),
    rows: cards(prefix, count, (i) => `q/${prefix}${String(i).padStart(2, "0")}.md`),
  });
  /** Open card `i` and its Raw tab. */
  const openRaw = async (drawn: Drawn, label: string) => {
    const line = card(drawn, label);
    await press(line);
    await press(one(drawn, "action-tab-raw", shell(line)));
  };

  it("F-093: reads waiting their turn are kept apart from the answers kept, so none still going offers Try again, and each is asked once", async () => {
    const OPEN = MAX_READS + 2;
    const { label, rows } = notes("w", OPEN);
    const { client, task } = opened({ works: () => rows });
    // Drawn without the machine's name, as above: ten open panels pass the store's listeners.
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw", false);
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    await act(() => sleep(30));
    const raw = (i: number) => textOf(one(drawn, "action-raw", shell(card(drawn, label(i)))));
    for (let i = 1; i <= OPEN; i += 1) expect(raw(i), label(i)).not.toContain("Couldn't load");
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    client.stop();
  }, 60_000);

  it("F-093: a read waiting its turn goes unasked once its panel shows Readable, or its chat is left", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const { label, rows } = notes("x", OPEN);
    const { client, task } = opened({ works: () => rows });
    let drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    // The fifth, waiting, shows Readable: once a read ends, it isn't asked.
    await press(one(drawn, "action-tab-readable", shell(card(drawn, label(OPEN)))));
    await drawn.held[0]!.release();
    await act(() => sleep(30));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    // Shown again, it asks.
    await press(one(drawn, "action-tab-raw", shell(card(drawn, label(OPEN)))));
    await settle(() => drawn.held.length === MAX_FULL_READS + 1);
    for (const each of drawn.held) await each.release();
    // Left with one waiting: it isn't asked.
    await act(async () => drawn.renderer.unmount());
    const more = notes("y", OPEN);
    const second = opened({ works: () => more.rows });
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
    const { client, task } = opened({ works: () => rows });
    const drawn = await draw(client, { task }, (command) => command.type === "openSession");
    await openRaw(drawn, label(1));
    await openRaw(drawn, label(2));
    await press(one(drawn, "action-tab-readable", shell(card(drawn, label(1)))));
    const asked = () => drawn.commands.filter((command) => command.type === "readStepRaw");
    expect(asked()).toEqual([]);
    await drawn.held[0]!.release();
    // Only the panel still showing Raw asks.
    await settle(() => asked().length === 1);
    await act(() => sleep(30));
    expect(asked()).toEqual([
      { type: "readStepRaw", key: task.key, stepId: "tool:o2", runId: TURN },
    ]);
    client.stop();
  });

  it("F-093: a read waiting its turn goes unasked once another engine answers at the address", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const { label, rows } = notes("z", OPEN);
    const { client, task } = opened({ works: () => rows });
    const drawn = await draw(client, { task }, (command) => command.type === "readStepRaw");
    for (let i = 1; i <= OPEN; i += 1) await openRaw(drawn, label(i));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    // The connection drops, and another engine answers at the address.
    await act(async () => client.reconnect("engine-another"));
    await drawn.held[0]!.fail();
    await act(() => sleep(30));
    expect(drawn.held).toHaveLength(MAX_FULL_READS);
    client.stop();
  });

  it("F-093: Raw panels left open read once their task is open again, five of them too: none is refused", async () => {
    const OPEN = MAX_FULL_READS + 1;
    const label = (i: number) => opener("r", i);
    const name = (i: number) => `again/r${String(i).padStart(2, "0")}.md`;
    const rows = cards("r", OPEN, name);
    const { client, task } = opened({ works: () => rows });
    let drawn = await draw(client, { task });
    const raw = (i: number) => textOf(one(drawn, "action-raw", shell(card(drawn, label(i)))));
    for (let i = 1; i <= OPEN; i += 1) {
      const line = card(drawn, label(i));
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

async function widgetChat() {
  const { design, data } = SAMPLES.meeting!;
  const widget = showWidget(design, data, AT);
  const change = (engineTool: string) =>
    work(engineTool, "tool", engineTool, "", { engineTool, engineTitle: `[next] ${widget.name}` });
  const { client, task, transcript } = opened({
    works: () => [change("make_widget")],
    later: [change("update_widget")],
  });
  client.set((state) => ({
    ...state,
    widgets: [{ id: "next", taskId: task.key, botId: BOT.id, madeAt: AT, widget }],
    connection: { ...state.connection, widgets: true, canManage: true },
  }));
  const drawn = await draw(client, { task }, (command) => command.type === "removeWidget");
  return { client, drawn, transcript };
}

it("#7457: only the newest finished run shows the widget, small first, with the steps to add it", async () => {
  const { drawn, transcript } = await widgetChat();
  expect([...widgetsByRun(transcript().runs)]).toEqual([[LATER, ["next"]]]);
  const view = one(drawn, "widget-card");
  expect(textOf(view)).toContain(
    "Touch and hold your Home Screen, tap Edit, then Add Widget, and pick Clawtrate",
  );
  expect(
    view.findAll((node) => String(node.type) === "WidgetFace").map((node) => node.props.size),
  ).toEqual(["small", "medium", "rectangular", "inline"]);
  await act(async () => drawn.renderer.unmount());
});

it("#8743: at the largest text sizes a widget's Remove stands under its name", async () => {
  for (const [fontScale, direction] of [
    [1, "row"],
    [3.1, "column"],
  ] as const) {
    native.window = { width: 390, height: 844, fontScale, scale: 3 };
    const { drawn } = await widgetChat();
    const row = one(drawn, "widget-card").children[0] as ReactTestInstance;
    expect(textOf(row)).toContain("Remove");
    expect(styleOf(row).flexDirection).toBe(direction);
    await act(async () => drawn.renderer.unmount());
  }
});

it("#7457: a Lock Screen widget gives the steps for that screen", async () => {
  const { client, drawn } = await widgetChat();
  await act(async () =>
    client.set((state) => {
      const entry = state.widgets![0]!;
      const moments = entry.widget.moments.map(({ at, sizes }) => ({
        at,
        sizes: { rectangular: sizes.rectangular! },
      }));
      return { ...state, widgets: [{ ...entry, widget: { ...entry.widget, moments } }] };
    }),
  );
  const words = textOf(one(drawn, "widget-card"));
  expect(words).toContain("Touch and hold your Lock Screen");
  expect(words).not.toContain("Home Screen");
  await act(async () => drawn.renderer.unmount());
});

it("#7457: the card offers a size even when it first appears in a later moment", async () => {
  const { client, drawn } = await widgetChat();
  await act(async () =>
    client.set((state) => {
      const entry = state.widgets![0]!;
      const first = entry.widget.moments[0]!;
      const moments = [
        { at: first.at, sizes: { medium: first.sizes.medium! } },
        { at: first.at + 60_000, sizes: { small: first.sizes.small! } },
      ];
      return { ...state, widgets: [{ ...entry, widget: { ...entry.widget, moments } }] };
    }),
  );
  expect(
    one(drawn, "widget-card")
      .findAll((node) => String(node.type) === "WidgetFace")
      .map((node) => node.props.size),
  ).toEqual(["small", "medium"]);
  await act(async () => drawn.renderer.unmount());
});

it.each([BOT.id, "other-bot"])(
  "#7457: a replacement widget of the same name by %s leaves the old card hidden",
  async (botId) => {
    const { client, drawn } = await widgetChat();
    await act(async () =>
      client.set((state) => ({
        ...state,
        widgets: [{ ...state.widgets![0]!, id: "other", taskId: "another", botId }],
      })),
    );
    expect(all(drawn, "widget-card")).toHaveLength(0);
    await act(async () => drawn.renderer.unmount());
  },
);

it("#7457: a placed widget says so and Remove confirms before showing the engine’s refusal", async () => {
  native.placed = ["engine-test/next"];
  const { drawn } = await widgetChat();
  const view = one(drawn, "widget-card");
  expect(textOf(view)).toContain("On your iPhone");
  await press(one(drawn, "widget-remove"));
  expect(drawn.held).toHaveLength(0);
  const [title, , buttons] = native.alert.mock.calls[0]!;
  expect(title).toBe("Remove Next up?");
  expect(buttons).toMatchObject([{ style: "cancel" }, { style: "destructive", text: "Remove" }]);
  await act(async () => buttons[1].onPress());
  expect(drawn.held[0]?.command).toMatchObject({
    type: "removeWidget",
    widgetId: "next",
    stamp: { gatewayId: ENGINE.gatewayId },
  });
  await drawn.held[0]!.fail();
  expect(textOf(view)).toContain("The engine didn't answer.");
  await act(async () => drawn.renderer.unmount());
});

it("#7457: Remove is disabled offline and absent for a reader", async () => {
  const { client, drawn } = await widgetChat();
  await act(async () =>
    client.set((state) => ({
      ...state,
      connection: { ...state.connection, status: "disconnected" },
    })),
  );
  expect(one(drawn, "widget-remove").props.disabled).toBe(true);
  await act(async () =>
    client.set((state) => ({
      ...state,
      connection: { ...state.connection, status: "connected", canManage: false },
    })),
  );
  expect(all(drawn, "widget-remove")).toHaveLength(0);
  await act(async () => drawn.renderer.unmount());
});

it("#7457: a build without the module shows no widget card", async () => {
  native.widgets = false;
  const { drawn } = await widgetChat();
  expect(all(drawn, "widget-card")).toHaveLength(0);
  await act(async () => drawn.renderer.unmount());
});
