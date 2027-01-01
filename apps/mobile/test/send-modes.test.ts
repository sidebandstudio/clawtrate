// Send modes and waiting messages on iPhone on the engine (#56, #2588; F-061, F-096, F-280,
// F-281, F-282, F-421), rendered: the real chat, its composer and its waiting rows over a real
// engine in this process whose agent plays the test's script (fixtures/engine-chat.ts). It can't
// steer unless a test asks, so a message sent while its turn runs waits, queued, behind it, as the
// engine queues it. The mode word and its sheet, offering only what the engine will do, touch and
// hold on Send, VoiceOver's actions, Edit and Cancel, Start as new task, where a choice acts, and
// the composer's one row at the largest text size. Tell it now, and a waiting message's buttons
// where another engine answers, are drawn over the engine client's fold of a task
// (`fromSnapshot`, `transcriptOf`), whose turn the test says can steer or not. What the engine
// does with a message sent into a running turn is in packages/engine-client and
// e2e-engine/send-modes.spec.ts.

import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  AttachmentStore,
  gatewayStamp,
  toBase64,
  UNSURE_MS,
  type AppSummary,
  type BridgeCommand,
  type OutgoingMessage,
} from "@clawtrate/core";
import { act, createElement, useState, useSyncExternalStore, type ReactElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { RETRY_MAX_MS } from "@clawtrate/engine-client";
import { fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { peer } from "../../../packages/engine-client/test/engine.ts";
import { queuedWords } from "../../../packages/ui/src/live.ts";
import { addQuote, quotesAt } from "../../../packages/ui/src/quotes.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import {
  chatScreen,
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { connected, plainClient } from "./fixtures/plain-chat.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { SHELF_WORDS } from "../src/components/Shelf.ts";
import { linkedOn } from "../src/engine.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import type { Picked } from "../src/host/pickers.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { COMPOSER_WORDS, waitWords } from "../src/presentation/composer.ts";
import { CHAT_MIN } from "../src/presentation/panes.ts";
import {
  MODE_WORD_MAX,
  SEND_MENU_WORDS,
  sendMenu,
  sendMenuNote,
} from "../src/presentation/send-menu.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NOT_KEPT, takeOut } from "../src/take-out.ts";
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
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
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
vi.mock("../src/components/Markdown.tsx", () => ({
  Markdown: "Markdown",
  QuestionText: ({ text }: { text: string }) => text,
}));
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

const SECRET = "device-token-7f3a9c2e";
/** The bot's weather skill as the "/" menu lists it. */
const WEATHER = {
  kind: "skill",
  name: "weather",
  description: "Get the weather.",
  insert: "/weather",
} as const;
const NOTES = Uint8Array.from("Trail map notes\n", (char) => char.charCodeAt(0));
const NOTES_URI = "file:///cache/DocumentPicker/notes.txt";

/** Your first message's turn: the bot answers it. */
const ANSWERED: ScriptStep[] = [{ type: "say", pieces: ["Saturday looks dry."] }];
/** A turn that goes on until the test lets it end (`pace.next`). */
const WORKING: ScriptStep[] = [PAUSE, { type: "say", pieces: ["Done."] }];

beforeEach(() => {
  native.sheets = [];
  native.announced = [];
  native.app.currentState = "active";
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  stubAnimationFrames();
});

/**
 * A task on an engine in this process whose history has your message, "Plan Saturday", and the
 * bot's answer. Each later message's turn plays the next of `turns`: by default each goes on until
 * the test lets it end (`pace.next`). Unless `steers`, the agent can't steer, so a message sent
 * while a turn runs is queued behind it. `answers` answers a command in the engine client's place,
 * as a test needs.
 */
async function opened(
  turns: ScriptStep[][] = [WORKING, WORKING, WORKING, WORKING],
  steers = false,
) {
  const pace = paced();
  const agent = { clock: pace.clock, ...(steers && { capabilities: { canSteer: true } }) };
  const chat = await engineChat([ANSWERED, ...turns], { agent });
  const transcript = () => chat.me.client.state.transcripts[chat.key]!;
  await chat.session.apply({
    type: "sendMessage",
    key: chat.key,
    text: "Plan Saturday",
    mode: "auto",
    attachmentIds: [],
  });
  await until(() => transcript().runs[0]?.state === "completed");
  await until(() => transcript().items.some((item) => item.role === "assistant"));
  const answers: Partial<
    Record<BridgeCommand["type"], (command: BridgeCommand) => Promise<unknown>>
  > = {};
  /** A turn the test starts in the task by sending from this client's own session. */
  const start = (text: string) =>
    act(async () => {
      await chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text,
        mode: "auto",
        attachmentIds: [],
      });
    });
  return { chat, pace, transcript, answers, start };
}
type Opened = Awaited<ReturnType<typeof opened>>;

/** The system's pickers: Files gives the notes, and a copy written back is kept (`write`). */
function fakePickers() {
  const pickers = {
    next: { status: "cancelled" } as Picked,
    written: [] as string[],
    files: async () => pickers.next,
    pasted: () => () => {},
    photos: async (): Promise<Picked> => ({ status: "cancelled" }),
    camera: async (): Promise<Picked> => ({ status: "cancelled" }),
    /** A read waits for this, when the test sets it. */
    hold: null as Promise<void> | null,
    removed: [] as string[],
    read: async () => {
      if (pickers.hold) await pickers.hold;
      return toBase64(NOTES);
    },
    write: async (content: string) => {
      pickers.written.push(content);
      return `file:///cache/Edited/${pickers.written.length}`;
    },
    remove: (uri: string) => void pickers.removed.push(uri),
    sweep: () => {},
    // Kept where they are, for the app's own folder.
    keep: (uri: string) => uri,
    swept: [] as Array<[string, readonly string[]]>,
    kept: (folder: string, names: readonly string[]) => {
      pickers.swept.push([folder, names]);
      return names.map((name) => `file:///cache/DocumentPicker/${name}`);
    },
    keptFolders: () => {},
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

/**
 * The task's chat over the engine, as the app draws it, with `storage` for the drafts, and `extra`
 * in its runtime.
 */
async function draw(
  opened: Opened,
  storage = memoryStorage(),
  dark = false,
  extra: Partial<Runtime> = {},
): Promise<Drawn> {
  const { chat, answers } = opened;
  const pickers = fakePickers();
  const drafts = createDrafts(storage, chat.me.client.store);
  const runtime = chat.runtime({
    // As the app wraps the engine's client: chips' links from its own list.
    client: Object.create(chat.me.client, {
      linkTasks: { value: (keys: readonly string[]) => linkedOn(chat.me.client, keys) },
    }) as Runtime["client"],
    send: ((command: BridgeCommand) => {
      chat.commands.push(command);
      return answers[command.type]?.(command) ?? chat.session.apply(command);
    }) as Runtime["send"],
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    drafts,
    questions: createQuestionDrafts(chat.me.client.store),
    pickers,
    attached: createAttached(chat.files, pickers, {
      drafts,
      pickers,
      folder: "f",
      device: "iPhone",
    }),
    ...extra,
  });
  const renderer = await drawOver(chat, chatScreen(chat), { runtime, createNodeMock, dark });
  return { renderer, commands: chat.commands, drafts, pickers, runtime };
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
  await act(async () =>
    one(drawn, "attach").props.onChoose({ nativeEvent: { id: "attach:files", offer: 0 } }),
  );
  await settle(() => all(drawn, "attached-file").length === 1);
}
const CHANGED = `${COMPOSER_WORDS.notSent}${COMPOSER_WORDS.changed}`;
/** What the composer says of a message the engine refused for naming a task it doesn't hold. */
const REFUSED = `${COMPOSER_WORDS.notSent}That task does not exist.`;
/** The engine refuses the message of these words: it names a task the engine doesn't hold. */
const refuse = (task: Opened, text: string) => {
  task.chat.held.rewrite = (frame) => {
    const payload = frame.payload as { taskId: string; text: string };
    if (frame.kind === "message.send" && payload.text === text) payload.taskId = "gone";
  };
};
/** The words of each message this client sent the engine, in order. */
const engineSent = (task: Opened) =>
  task.chat.sent("message.send").map((payload) => (payload as { text: string }).text);

/** The turn the task runs now, if any. */
const running = (opened: Opened) =>
  opened.transcript().runs.find((run) => run.state === "running" || run.state === "waiting");
/** The messages waiting, queued behind the turn, by their words. */
const queued = (opened: Opened) =>
  opened
    .transcript()
    .outbox.filter((message) => message.status === "queued")
    .map((message) => message.text);

/** Send "Start", whose turn goes on until the test ends it. */
async function working(drawn: Drawn, opened: Opened) {
  await type(drawn, "Start");
  await press(one(drawn, "send"));
  await settle(() => running(opened) !== undefined);
}

const lifts = { id: "lifts", name: "Lifts", icon: "dumbbell", tint: "green" } as AppSummary;

/**
 * A task on an engine whose turn runs with your message "Later" queued behind it, as the engine
 * serves it and its client folds it (`fromSnapshot`, `transcriptOf`), drawn with no engine behind
 * it: the store is the test's, so it can say another engine answers at the address. The running
 * turn takes a message when it `canSteer`, and a Stop was asked of it when `stopRequested`; it asks
 * a question when `asking`. With `reply`, "Later" replies to "Start".
 */
async function waitingOnEngine({
  canSteer = false,
  stopRequested = false,
  asking = false,
  reply = false,
  editing = false,
  tagged = false,
} = {}) {
  const key = "task-saturday";
  const message = (id: string, text: string, ordinal: number) => ({
    id,
    taskId: key,
    role: "person",
    text,
    status: "sent",
    turnId: null,
    fromBot: null,
    file: null,
    files: [],
    links: [],
    checkInId: null,
    line: null,
    reactions: [],
    commandId: null,
    createdAt: ordinal,
    ordinal,
  });
  const turn = (id: string, messageId: string, status: string) => ({
    id,
    taskId: key,
    messageId,
    status,
    canSteer: status === "running" && canSteer,
    stopRequested: status === "running" && stopRequested,
    createdAt: 1,
    startedAt: status === "running" ? 2 : null,
    endedAt: null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: status === "running",
  });
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: key,
    sequence: 1,
    task: {
      id: key,
      botId: "otto",
      title: "Saturday",
      status: "running",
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
      createdAt: 1,
      updatedAt: 1,
      lastSequence: 1,
    },
    messages: [
      message("m1", "Start", 1),
      {
        ...message("m2", "Later", 2),
        ...(reply && { replyTo: { messageId: "m1", text: "Start", from: null } }),
      },
    ],
    turns: [turn("t1", "m1", "running"), turn("t2", "m2", "queued")],
    items: [],
    requests: asking
      ? [
          {
            id: "route",
            turnId: "t1",
            taskId: key,
            kind: "question",
            prompt: "Which route should I plan for Saturday?",
            options: [{ id: "lake", label: "Lake loop" }],
            status: "open",
            answer: null,
            createdAt: 2,
          },
        ]
      : [],
    earlier: false,
  } as unknown as Parameters<typeof fromSnapshot>[0]);
  const client = plainClient(
    connected(
      { apps: [lifts], transcripts: { [key]: transcriptOf(key, record, 1) } },
      { engine: true, computer: "Garden Mac", gatewayId: "engine-test" },
    ),
  );
  const commands: BridgeCommand[] = [];
  const pickers = fakePickers();
  const runtime = {
    client,
    engine: true,
    work: { record: () => record },
    send: async (command: BridgeCommand) => {
      commands.push(command);
      if (command.type === "takeBackMessage")
        return { text: "Later", attachments: [], ...(tagged && { app: lifts.id }) };
      if (command.type === "sendMessage") return { messageId: "again" };
    },
    redact: (text: string) => text,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    pickers,
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), pickers),
  } as unknown as Runtime;
  const bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const task = {
    key,
    botId: "otto",
    sessionId: null,
    title: "Saturday",
    preview: null,
    updatedAt: null,
    status: "running" as const,
    unread: false,
  };
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    const [tag, setTag] = useState(editing);
    const edit = tag ? { id: lifts.id, remove: () => setTag(false) } : undefined;
    return createElement(Chat, {
      state,
      bot,
      task,
      edit,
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
  return { client, commands, renderer };
}

describe('F-061 F-096 F-282: the send menu\'s items (conversation.md, section 15, "The menu")', () => {
  const labels = (...args: Parameters<typeof sendMenu>) =>
    sendMenu(...args).map((item) => `${item.checked ? "✓ " : ""}${item.label}`);

  it("are the desktop's: during a run the mode marked, held while a question is pending, Send with no run; Start as new task only without files", () => {
    expect(labels({ menu: "run", mode: "steer" }, false)).toEqual([
      "✓ Tell it now",
      "Send when it's done",
      "Start as new task",
    ]);
    expect(labels({ menu: "run", mode: "queue" }, false)).toEqual([
      "Tell it now",
      "✓ Send when it's done",
      "Start as new task",
    ]);
    expect(labels({ menu: "hold", mode: "hold" }, false)).toEqual([
      "✓ Wait for my answer",
      "Send when it's done",
      "Start as new task",
    ]);
    expect(labels({ menu: "idle", mode: "send" }, false)).toEqual(["Send", "Start as new task"]);
    expect(labels({ menu: "idle", mode: "send" }, true)).toEqual(["Send"]);
    expect(labels({ menu: "run", mode: "steer" }, true)).toEqual([
      "✓ Tell it now",
      "Send when it's done",
    ]);
  });

  it("on the engine, offer only what the engine will do with the message: a steer into a turn that takes one, else a queue", () => {
    expect(labels({ menu: "run", mode: "steer" }, false, "steer")).toEqual([
      "✓ Tell it now",
      "Start as new task",
    ]);
    expect(labels({ menu: "run", mode: "queue" }, false, "queue")).toEqual([
      "✓ Send when it's done",
      "Start as new task",
    ]);
    expect(labels({ menu: "hold", mode: "hold" }, false, "steer")).toEqual([
      "✓ Wait for my answer",
      "Start as new task",
    ]);
    expect(labels({ menu: "hold", mode: "hold" }, true, "queue")).toEqual([
      "✓ Wait for my answer",
      "Send when it's done",
    ]);
    expect(labels({ menu: "idle", mode: "send" }, false, null)).toEqual([
      "Send",
      "Start as new task",
    ]);
  });

  it("#4635: say why one of Tell it now and Send when it's done is left out", () => {
    const M = SEND_MENU_WORDS;
    const run = { menu: "run", stopping: false } as const;
    expect(sendMenuNote(run, null, false, "Otto")).toBeNull();
    expect(sendMenuNote(run, "queue", false, "Otto")).toBe(M.noSteer("Otto"));
    expect(sendMenuNote({ ...run, stopping: true }, "queue", false, "Otto")).toBe(
      M.stopping("Otto"),
    );
    expect(sendMenuNote(run, "steer", false, "Otto")).toBe(M.noQueue);
    expect(sendMenuNote({ menu: "hold", stopping: false }, "queue", false, "Otto")).toBeNull();
    expect(sendMenuNote({ menu: "idle", stopping: false }, null, false, "Otto")).toBeNull();
    for (const view of [run, { menu: "idle", stopping: false } as const])
      expect(sendMenuNote(view, "queue", true, "Otto")).toBe(M.behind);
  });
});

describe("F-061 F-096: the mode word and the send menu", () => {
  it("keeps the mode word's size in dark, its line drawn outside layout (#2817)", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task, memoryStorage(), true);
    await type(drawn, "Hello");
    await press(one(drawn, "send"));
    await settle(() => running(task) !== undefined);
    await type(drawn, "Check the logs");
    const box = one(drawn, "mode-word").props.style({ pressed: false });
    expect(box).toMatchObject({ paddingHorizontal: S["space-3"], outlineColor: "transparent" });
    expect(box.borderWidth).toBeUndefined();
  });

  it("during a run whose turn takes a message, with something to send, reads Now before Stop and Send, and opens the sheet with Tell it now marked and Send when it's done; VoiceOver has the items on it and on Send; Send steers the turn", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await type(drawn, "Hello");
    // No run: no mode word.
    expect(all(drawn, "mode-word")).toHaveLength(0);
    await press(one(drawn, "send"));
    await settle(() => running(task) !== undefined);
    // A run, nothing to send: no mode word either.
    expect(all(drawn, "mode-word")).toHaveLength(0);
    await type(drawn, "Check the logs");
    const word = one(drawn, "mode-word");
    expect(textOf(word)).toBe("Now");
    expect(word.props.accessibilityLabel).toBe("How to send: Now");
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
      options: ["✓ Tell it now", "Send when it's done", "Start as new task", "Cancel"],
      cancelButtonIndex: 3,
    });
    expect(sheet().message).toBeUndefined();
    const items = ["Tell it now", "Send when it's done", "Start as new task"];
    expect(actionsOf(one(drawn, "mode-word"))).toEqual(items);
    expect(actionsOf(one(drawn, "send"))).toEqual(items);
    // Touch and hold on Send opens the same sheet.
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    expect(sheet().options).toEqual([
      "✓ Tell it now",
      "Send when it's done",
      "Start as new task",
      "Cancel",
    ]);
    await choose("Cancel");
    await press(one(drawn, "send"));
    const sent = () =>
      task.chat.me.client.record(task.chat.key)!.messages.find((m) => m.text === "Check the logs");
    await settle(() => sent() !== undefined);
    expect(sent()!.status).toBe("steered");
    expect(queued(task)).toEqual([]);
    // Taken into the run, it is your message like any other: no "Steer" under it.
    await settle(() => texts(drawn, "turn-user").includes("Check the logs"));
    expect(all(drawn, "turn-steer")).toHaveLength(0);
    expect(texts(drawn, "outgoing-caption")).toEqual([]);
  });

  it("during a run whose turn takes no message, reads After, and its sheet offers Send when it's done marked and no Tell it now: each message waits, Sends when it's done, with Edit and Cancel; the next turn takes the first, and is After again", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Then the backups");
    expect(textOf(one(drawn, "mode-word"))).toBe("After");
    expect(one(drawn, "send").props.accessibilityLabel).toBe("Send when it's done");
    await press(one(drawn, "mode-word"));
    expect(sheet().options).toEqual(["✓ Send when it's done", "Start as new task", "Cancel"]);
    expect(actionsOf(one(drawn, "send"))).toEqual(["Send when it's done", "Start as new task"]);
    await choose("Cancel");
    await press(one(drawn, "send"));
    // VoiceOver says Sends when it's done once the engine answers the send, after the queue's own change or
    // before it.
    await settle(
      () => queued(task).length === 1 && native.announced.includes("Sends when it's done"),
    );
    await type(drawn, "And the logs");
    expect(textOf(one(drawn, "mode-word"))).toBe("After");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 2);
    expect(of(drawn, "sendMessage")).toMatchObject([
      { text: "Start" },
      { text: "Then the backups", mode: "queue" },
      { text: "And the logs", mode: "queue" },
    ]);
    expect(texts(drawn, "outgoing-caption")).toEqual([
      "Sends when it's done",
      "Sends when it's done",
    ]);
    expect(all(drawn, "outgoing-takeBackMessage").map(textOf)).toEqual(["Edit", "Edit"]);
    expect(all(drawn, "outgoing-cancelQueued").map(textOf)).toEqual(["Cancel", "Cancel"]);
    // The engine would refuse Tell it now next to a turn that takes no message.
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    // The turn ends: the engine starts the first queued, and the mode is After again.
    await act(() => task.pace.next());
    await settle(() => queued(task).length === 1 && running(task) !== undefined);
    expect(queued(task)).toEqual(["And the logs"]);
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sends when it's done"]);
    await type(drawn, "One more");
    expect(textOf(one(drawn, "mode-word"))).toBe("After");
  });

  it("with no run, a touch and hold on Send offers Send and Start as new task, as VoiceOver's actions do; Send sends", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await type(drawn, "Plan Sunday");
    expect(all(drawn, "mode-word")).toHaveLength(0);
    expect(actionsOf(one(drawn, "send"))).toEqual(["Send", "Start as new task"]);
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    expect(sheet().options).toEqual(["Send", "Start as new task", "Cancel"]);
    await choose("Send");
    await settle(() => running(task) !== undefined);
    expect(of(drawn, "sendMessage")).toMatchObject([{ text: "Plan Sunday", mode: "auto" }]);
    expect(field(drawn).props.value).toBe("");
  });

  it("with files, Start as new task isn't offered, and the sheet says why, after why Tell it now isn't", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "With the map");
    await attachNotes(drawn);
    await press(one(drawn, "mode-word"));
    expect(sheet().message).toBe(`${SEND_MENU_WORDS.noSteer("Otto")}\n${SEND_MENU_WORDS.noFiles}`);
    expect(sheet().options).toEqual(["✓ Send when it's done", "Cancel"]);
    expect(actionsOf(one(drawn, "send"))).toEqual(["Send when it's done"]);
  });

  it("a choice acts only with the chat on screen and in front", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "mode-word"));
    native.app.currentState = "background";
    await choose("Start as new task");
    expect(of(drawn, "createTask")).toEqual([]);
    native.app.currentState = "active";
    expect(field(drawn).props.value).toBe("Later");
    // Gone from the screen: a choice from its sheet does nothing.
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await act(async () => drawn.renderer.unmount());
    await choose("Start as new task");
    expect(of(drawn, "createTask")).toEqual([]);
  });
});

describe("F-061 F-096: a Send goes as it was pressed", () => {
  it("an idle sheet's Send, once a run has started, sends nothing and asks for a new press; the words stay", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await task.start("From elsewhere");
    await settle(() => running(task) !== undefined);
    await choose("Send");
    expect(of(drawn, "sendMessage")).toEqual([]);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("Plan Sunday");
  });

  it("an idle Send with a file, a run starting while the file is read, sends nothing: the words and the file come back with why", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await type(drawn, "With the map");
    await attachNotes(drawn);
    const read = deferred<void>();
    drawn.pickers.hold = read.promise;
    await press(one(drawn, "send"));
    await task.start("From elsewhere");
    await settle(() => running(task) !== undefined);
    await act(async () => read.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "sendMessage")).toEqual([]);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("With the map");
    expect(all(drawn, "attached-file")).toHaveLength(1);
  });

  it("a steer with a file, its run ending and another starting while the file is read, sends nothing into the new run", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await working(drawn, task);
    const first = running(task)!.id;
    await type(drawn, "With the map");
    await attachNotes(drawn);
    expect(textOf(one(drawn, "mode-word"))).toBe("Now");
    const read = deferred<void>();
    drawn.pickers.hold = read.promise;
    await press(one(drawn, "send"));
    await act(() => task.pace.next());
    await settle(() => running(task) === undefined);
    await task.start("Again");
    await settle(() => running(task) !== undefined && running(task)!.id !== first);
    await act(async () => read.resolve());
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "sendMessage")).toHaveLength(1);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("With the map");
  });
});

describe("#4635: touch and hold on Send sends this message now or when it's done", () => {
  const hold = (drawn: Drawn) =>
    act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
  const sentRecord = (task: Opened, text: string) =>
    task.chat.me.client.record(task.chat.key)!.messages.find((m) => m.text === text);

  it("#4635: beside a turn that takes a message, opening and dismissing sends nothing and keeps the words, file and reply; Send when it's done sends this one to wait, with Tell it now and Cancel, and the mode stays Now", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await working(drawn, task);
    const parent = task.transcript().items.find((item) => item.role === "user")!.messageId!;
    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    await type(drawn, "Then the backups");
    await attachNotes(drawn);
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);

    await hold(drawn);
    expect(sheet().options).toEqual(["✓ Tell it now", "Send when it's done", "Cancel"]);
    await choose("Cancel");
    expect(of(drawn, "sendMessage")).toHaveLength(1);
    expect(field(drawn).props.value).toBe("Then the backups");
    expect(all(drawn, "attached-file")).toHaveLength(1);
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);

    await hold(drawn);
    await choose("Send when it's done");
    await settle(() => queued(task).length === 1);
    expect(of(drawn, "sendMessage").at(-1)).toMatchObject({
      text: "Then the backups",
      mode: "queue",
      replyToId: parent,
      attachmentIds: [expect.any(String)],
    });
    expect(sentRecord(task, "Then the backups")?.status).not.toBe("steered");
    expect(field(drawn).props.value).toBe("");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sends when it's done"]);
    // A file and a reply offer no Edit; the turn takes a message, so it can still go now.
    expect(all(drawn, "outgoing-sendQueuedNow").map(textOf)).toEqual(["Tell it now"]);
    expect(all(drawn, "outgoing-cancelQueued").map(textOf)).toEqual(["Cancel"]);

    // The mode is as it was: a plain Send steers.
    await type(drawn, "Use the new date");
    expect(textOf(one(drawn, "mode-word"))).toBe("Now");
    await press(one(drawn, "send"));
    await settle(() => sentRecord(task, "Use the new date") !== undefined);
    expect(sentRecord(task, "Use the new date")!.status).toBe("steered");
    expect(queued(task)).toEqual(["Then the backups"]);
  });

  it("#4635: from VoiceOver's action on Send, Send when it's done sends this one to wait and says so; Edit brings it back", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "And the logs");
    await voiceOver(one(drawn, "send"), "queue");
    await settle(() => queued(task).length === 1);
    expect(of(drawn, "sendMessage").at(-1)).toMatchObject({ text: "And the logs", mode: "queue" });
    expect(native.announced).toContain("Sends when it's done");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => queued(task).length === 0 && field(drawn).props.value !== "");
    expect(field(drawn).props.value).toBe("And the logs");
  });

  it("#4635: on an engine from before `queue`, beside a turn that takes a message, Send's sheet offers Tell it now alone and says why", async () => {
    const { commands, renderer } = await waitingOnEngine({ canSteer: true });
    const drawn = { renderer, commands } as unknown as Drawn;
    await type(drawn, "Also the logs");
    await hold(drawn);
    expect(sheet()).toMatchObject({
      options: ["✓ Tell it now", "Start as new task", "Cancel"],
      message: SEND_MENU_WORDS.noQueue,
    });
    await choose("Cancel");
    expect(of(drawn, "sendMessage")).toEqual([]);
  });

  it("#4635: with a question open, Send when it's done from Send, or from VoiceOver's action on it, sends a message with a file to wait for the turn, never into it", async () => {
    const asking: ScriptStep[] = [
      {
        type: "ask",
        id: "route",
        kind: "question",
        prompt: "Which route should I plan?",
        options: [{ id: "lake", label: "Lake loop" }],
      },
      { type: "say", pieces: ["Lake it is."] },
    ];
    const task = await opened([asking, WORKING, WORKING], true);
    const drawn = await draw(task);
    await working(drawn, task);
    await settle(() => task.transcript().questions.some((card) => card.status === "pending"));
    // A file makes it a message, not the answer.
    await type(drawn, "Then the logs");
    await attachNotes(drawn);
    expect(one(drawn, "send").props.accessibilityLabel).toBe("Wait for my answer");
    await hold(drawn);
    expect(sheet().options).toEqual(["✓ Wait for my answer", "Send when it's done", "Cancel"]);
    await choose("Send when it's done");
    await settle(() => queued(task).length === 1);
    await type(drawn, "And the backups");
    await attachNotes(drawn);
    await voiceOver(one(drawn, "send"), "queue");
    await settle(() => queued(task).length === 2);
    expect(of(drawn, "sendMessage").slice(-2)).toMatchObject([
      { text: "Then the logs", mode: "queue" },
      { text: "And the backups", mode: "queue" },
    ]);
    expect(all(drawn, "composer-notice")).toHaveLength(0);
    for (const text of ["Then the logs", "And the backups"])
      expect(sentRecord(task, text)?.status).not.toBe("steered");
    expect(task.transcript().questions.some((card) => card.status === "pending")).toBe(true);
  });

  it("#4635: a run ending while Send's sheet is open: Send when it's done sends nothing, and the words stay with why", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Later");
    await hold(drawn);
    await act(() => task.pace.next());
    await settle(() => running(task) === undefined);
    await choose("Send when it's done");
    expect(of(drawn, "sendMessage")).toHaveLength(1);
    expect(texts(drawn, "composer-notice")).toEqual([CHANGED]);
    expect(field(drawn).props.value).toBe("Later");
  });

  it("#4635: a message sent while the last one's file is still sending goes after it, to wait, never into its turn, from Sending to Working, and the sheet says why", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await type(drawn, "Here are the notes");
    await attachNotes(drawn);
    task.chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => texts(drawn, "outgoing-caption").includes("Sending"));

    await type(drawn, "Read them first");
    await hold(drawn);
    expect(sheet()).toMatchObject({
      options: ["Send", "Start as new task", "Cancel"],
      message: SEND_MENU_WORDS.behind,
    });
    await choose("Cancel");
    await press(one(drawn, "send"));
    expect(field(drawn).props.value).toBe("");
    await act(() => sleep(50));
    expect(engineSent(task)).toEqual(["Plan Saturday"]);

    await act(() => task.chat.held.release());
    await settle(() => running(task) !== undefined && queued(task).length === 1);
    expect(of(drawn, "sendMessage").slice(-2)).toMatchObject([
      { text: "Here are the notes", mode: "auto" },
      { text: "Read them first", mode: "queue" },
    ]);
    expect(queued(task)).toEqual(["Read them first"]);
    expect(sentRecord(task, "Read them first")?.status).not.toBe("steered");
    // Its turn ends, and the one behind runs in a turn of its own.
    await act(() => task.pace.next());
    await settle(() => queued(task).length === 0 && running(task) !== undefined);
    expect(sentRecord(task, "Read them first")?.status).not.toBe("steered");
  });

  it("#4635: a task linked to a message behind one still sending leaves the field at Send and goes with that message", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    const { session, botId, key } = task.chat;
    const other = await act(() => session.apply({ type: "newTask", botId, label: "Trail map" }));
    const draft = draftKey(task.chat.me.client.state.connection, key);
    await type(drawn, "Here are the notes");
    await attachNotes(drawn);
    task.chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => texts(drawn, "outgoing-caption").includes("Sending"));

    await act(async () => drawn.drafts.set(draft, "With the map", null, [other.key]));
    await press(one(drawn, "send"));
    expect(drawn.drafts.taskKeys(draft)).toEqual([]);

    await act(() => task.chat.held.release());
    await settle(() => queued(task).length === 1);
    expect(of(drawn, "sendMessage").at(-1)).toMatchObject({
      mode: "queue",
      linkKeys: [other.key],
    });
    expect(drawn.drafts.taskKeys(draft)).toEqual([]);
  });

  it("#4635: when the message ahead fails to send, the ones behind it don't go: all come back to the field in their order, with the files, and the first one's why", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    refuse(task, "Here are the notes");
    await type(drawn, "Here are the notes");
    await attachNotes(drawn);
    task.chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => texts(drawn, "outgoing-caption").includes("Sending"));
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));
    await type(drawn, "Then the summary");
    await press(one(drawn, "send"));
    expect(field(drawn).props.value).toBe("");

    await act(() => task.chat.held.release());
    await settle(() => field(drawn).props.value !== "");
    await act(() => sleep(50));
    expect(field(drawn).props.value).toBe("Here are the notes\nRead them first\nThen the summary");
    expect(all(drawn, "attached-file")).toHaveLength(1);
    expect(texts(drawn, "composer-notice")).toEqual([REFUSED]);
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
    expect(task.transcript().outbox).toEqual([]);
  });
});

describe("#4719: a message pressed while the last one is still sending", () => {
  /** "Here are the notes" with a file, sent while the engine's answers wait, so it stays Sending. */
  async function stillSending(task: Opened, drawn: Drawn) {
    await type(drawn, "Here are the notes");
    await attachNotes(drawn);
    task.chat.held.hold();
    await press(one(drawn, "send"));
    await settle(() => texts(drawn, "outgoing-caption").includes("Sending"));
  }
  /** Quote `text` from Otto's answer, "Saturday looks dry.", where the composer keeps quotes. */
  const quote = (task: Opened, text: string) =>
    act(async () => {
      const answer = task.transcript().items.find((item) => item.role === "assistant")!;
      const at = "Saturday looks dry.".indexOf(text);
      const added = addQuote(quotePlace(task), {
        title: "Otto",
        where: null,
        text,
        cut: false,
        reply: { messageId: answer.messageId!, at, comment: "" },
      });
      expect(added).toBe("added");
    });
  const quotePlace = (task: Opened) => ({
    gatewayId: task.chat.me.client.state.connection.gatewayId,
    taskKey: task.chat.key,
  });

  it("#6634: Edit takes the app back from a message still waiting on the phone", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    const { me, session } = task.chat;
    task.answers.sendMessage = async (command) =>
      command.type === "sendMessage" && session.apply({ ...command, app: lifts.id });
    await type(drawn, "Taller labels");
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-takeBackMessage").length === 1);
    await act(async () => me.client.store.update((state) => ({ ...state, apps: [lifts] })));
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Taller labels");
    expect(texts(drawn, "composer-app")).toEqual(["Lifts"]);
    await act(() => task.chat.held.release());
  });

  it("#4719: shows at once as waiting, Sends when it's done, with Edit, Tell it now and Cancel; Edit brings its words back, Cancel takes it away, and neither reaches the engine", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));
    await settle(() => texts(drawn, "outgoing-caption").includes("Sends when it's done"));
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sending", "Sends when it's done"]);
    expect(texts(drawn, "outgoing-takeBackMessage")).toEqual(["Edit"]);
    expect(texts(drawn, "outgoing-sendQueuedNow")).toEqual(["Tell it now"]);
    expect(texts(drawn, "outgoing-cancelQueued")).toEqual(["Cancel"]);

    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Read them first");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sending"]);
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-cancelQueued").length === 1);
    await press(one(drawn, "outgoing-cancelQueued"));

    await settle(() => texts(drawn, "outgoing-caption").length === 1);

    await act(() => task.chat.held.release());
    await settle(() => running(task) !== undefined);
    await act(() => sleep(50));
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "composer-notice")).toHaveLength(0);
  });

  it("#4719: Tell it now on it sends it at once, without waiting for the one ahead", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-sendQueuedNow").length === 1);
    await press(one(drawn, "outgoing-sendQueuedNow"));
    await settle(() => engineSent(task).includes("Read them first"));
    expect(engineSent(task)).toEqual(["Plan Saturday", "Read them first"]);
    expect(task.chat.sent("message.send").at(-1)).not.toHaveProperty("queue");

    await act(() => task.chat.held.release());
    await settle(() => engineSent(task).length === 3);
    expect(all(drawn, "composer-notice")).toHaveLength(0);
  });

  it("#4719: a reply goes only with the message it was chosen for: its bar goes as that message leaves the field, and the one pressed next replies to none", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    const parent = task.transcript().items.find((item) => item.role === "user")!.messageId!;
    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);
    await stillSending(task, drawn);
    expect(all(drawn, "reply-bar-text")).toHaveLength(0);
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));

    await act(() => task.chat.held.release());
    await settle(() => engineSent(task).length === 3);
    const [notes, next] = task.chat.sent("message.send").slice(-2);
    expect(notes).toMatchObject({ text: "Here are the notes", replyTo: parent });
    expect(next).toMatchObject({ text: "Read them first", queue: true });
    expect(next).not.toHaveProperty("replyTo");
  });

  it("#4719: it goes with its own reply, quotes and linked task, though the one ahead has quotes too", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    const { session, botId, key } = task.chat;
    const other = await act(() => session.apply({ type: "newTask", botId, label: "Trail map" }));
    const draft = draftKey(task.chat.me.client.state.connection, key);
    const parent = task.transcript().items.find((item) => item.role === "user")!.messageId!;
    await quote(task, "Saturday");
    await stillSending(task, drawn);

    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    await quote(task, "looks dry");
    await act(async () => drawn.drafts.set(draft, "Read them first", null, [other.key]));
    await press(one(drawn, "send"));
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "reply-bar-text")).toHaveLength(0);
    expect(quotesAt(quotePlace(task))).toEqual([]);
    expect(drawn.drafts.taskKeys(draft)).toEqual([]);
    expect(all(drawn, "composer-notice")).toHaveLength(0);

    await act(() => task.chat.held.release());
    await settle(() => engineSent(task).length === 3);
    expect(task.chat.sent("message.send").slice(-2)).toMatchObject([
      { text: "Here are the notes", quotes: [{ text: "Saturday" }] },
      {
        text: expect.stringMatching(/^Read them first\n\n\[/),
        queue: true,
        replyTo: parent,
        quotes: [{ text: "looks dry" }],
        links: [other.key],
      },
    ]);
  });

  it("#4719: the one ahead refused, its reply, quotes and linked task come back with its words, after the one ahead's", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    const { session, botId, key } = task.chat;
    const other = await act(() => session.apply({ type: "newTask", botId, label: "Trail map" }));
    const draft = draftKey(task.chat.me.client.state.connection, key);
    refuse(task, "Here are the notes");
    await quote(task, "Saturday");
    await stillSending(task, drawn);

    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    await quote(task, "looks dry");
    await act(async () => drawn.drafts.set(draft, "Read them first", null, [other.key]));
    await press(one(drawn, "send"));
    expect(field(drawn).props.value).toBe("");

    await act(() => task.chat.held.release());
    await settle(() => field(drawn).props.value !== "");
    await act(() => sleep(50));
    expect(field(drawn).props.value).toBe("Here are the notes\nRead them first");
    expect(texts(drawn, "composer-notice")).toEqual([REFUSED]);
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);
    expect(quotesAt(quotePlace(task)).map((each) => each.text)).toEqual(["Saturday", "looks dry"]);
    expect(drawn.drafts.taskKeys(draft)).toEqual([other.key]);
    expect(all(drawn, "attached-file")).toHaveLength(1);
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
  });

  it("#4719: a lost connection while the one ahead sends its file brings both back to the field, in their order, with its why", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-cancelQueued").length === 1);

    task.chat.held.drop();
    await act(async () => task.chat.me.sockets.at(-1)!.socket.terminate());
    await act(() => task.chat.held.release());
    await settle(() => field(drawn).props.value !== "");
    await act(() => sleep(50));
    expect(field(drawn).props.value).toBe("Here are the notes\nRead them first");
    expect(texts(drawn, "composer-notice")).toHaveLength(1);
    expect(all(drawn, "attached-file")).toHaveLength(1);
    expect(engineSent(task)).toEqual(["Plan Saturday"]);
    expect(task.transcript().outbox).toEqual([]);
  });

  it("#4719: the one ahead refused while its own file is still read, it never reaches the engine and comes back after the one ahead's words", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    refuse(task, "Here are the notes");
    await stillSending(task, drawn);
    await type(drawn, "Read them first");
    await attachNotes(drawn);
    const read = deferred<void>();
    drawn.pickers.hold = read.promise;
    await press(one(drawn, "send"));

    await act(() => task.chat.held.release());
    await settle(() => task.transcript().outbox.length === 0);
    await act(() => sleep(50));
    await act(async () => read.resolve());
    await settle(() => field(drawn).props.value !== "");
    await act(() => sleep(50));
    expect(field(drawn).props.value).toBe("Here are the notes\nRead them first");
    expect(texts(drawn, "composer-notice")).toEqual([REFUSED]);
    expect(all(drawn, "attached-file")).toHaveLength(2);
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
  });

  it("#4719: Cancel on it takes its file away with its words", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    await type(drawn, "Read them first");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-cancelQueued").length === 1);
    await press(one(drawn, "outgoing-cancelQueued"));
    await settle(() => texts(drawn, "outgoing-caption").length === 1);
    await act(() => sleep(50));
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "attached-file")).toHaveLength(0);

    await act(() => task.chat.held.release());
    await settle(() => running(task) !== undefined);
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
  });

  it("#9368: Edit on it with passages gives back its words and its passages, and it doesn't go", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await stillSending(task, drawn);
    await quote(task, "looks dry");
    await type(drawn, "Read them first");
    await press(one(drawn, "send"));
    await settle(() => all(drawn, "outgoing-takeBackMessage").length === 1);
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Read them first");
    expect(all(drawn, "outgoing-note")).toHaveLength(0);
    const { gatewayId } = task.chat.me.client.state.connection;
    expect(quotesAt({ gatewayId, taskKey: task.chat.key }).map((each) => each.text)).toEqual([
      "looks dry",
    ]);

    await act(() => task.chat.held.release());
    await settle(() => task.transcript().outbox.length === 0);
    await act(() => sleep(50));
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
  });

  it("#4719: a reply chosen again while the last one still sends stays once that one went", async () => {
    const task = await opened(undefined, true);
    const drawn = await draw(task);
    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    await stillSending(task, drawn);
    await voiceOver(all(drawn, "turn-user")[0]!, "reply");
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);

    await act(() => task.chat.held.release());
    await settle(() => task.transcript().outbox.length === 0);
    await act(() => sleep(50));
    expect(engineSent(task)).toEqual(["Plan Saturday", "Here are the notes"]);
    expect(all(drawn, "reply-bar-text")).toHaveLength(1);
  });
});

describe("F-282: Start as new task", () => {
  it("creates a task under the same bot with the message; this one stays open, its draft clears, and VoiceOver hears so", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await type(drawn, "Plan Sunday");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    await choose("Start as new task");
    await settle(() => of(drawn, "closeSession").length === 1);
    expect(of(drawn, "createTask")).toEqual([
      { type: "createTask", botId: task.chat.botId, text: "Plan Sunday", label: null },
    ]);
    // The engine made it under the same bot; this chat keeps no interest in it.
    const made = task.chat.me.client.state.tasksByBot[task.chat.botId]!.find(
      (each) => each.key !== task.chat.key,
    );
    expect(of(drawn, "closeSession")).toEqual([{ type: "closeSession", key: made!.key }]);
    expect(task.transcript().outbox).toEqual([]);
    expect(all(drawn, "outgoing")).toHaveLength(0);
    expect(field(drawn).props.value).toBe("");
    expect(native.announced).toContain("Started as a new task");
  });

  it("during a run, from VoiceOver's action, takes the chip; refused, the words and chip come back with why, scrubbed, and the refusal waits nowhere else", async () => {
    const task = await opened();
    task.answers.createTask = async () => {
      throw new Error(`No room for ${SECRET}`);
    };
    const drawn = await draw(task);
    await working(drawn, task);
    act(() =>
      drawn.drafts.setChip(draftKey(task.chat.me.client.state.connection, task.chat.key), WEATHER),
    );
    await type(drawn, "Rain on Sunday?");
    await voiceOver(one(drawn, "mode-word"), "new-task");
    await settle(() => all(drawn, "composer-notice").length === 1);
    expect(of(drawn, "createTask")).toMatchObject([{ text: "/weather Rain on Sunday?" }]);
    expect(texts(drawn, "composer-notice")).toEqual([
      `${SEND_MENU_WORDS.notStarted}No room for ${REDACTED}`,
    ]);
    expect(field(drawn).props.value).toBe("Rain on Sunday?");
    expect(one(drawn, "token-chip").props.accessibilityLabel).toContain("/weather");
    expect(native.announced).not.toContain("Started as a new task");
  });
});

describe("#1282: the line about files that weren't kept, once its message is sent", () => {
  const unanswered = async () => {
    throw Object.assign(new Error("No answer"), { unanswered: true });
  };
  const refused = async () => {
    throw new Error("No room");
  };
  it.each([
    ["Send, with no answer,", "Send", { sendMessage: unanswered }, false],
    ["Send, refused,", "Send", { sendMessage: refused }, true],
    ["Start as new task", "Start as new task", {}, false],
    ["Start as new task, with no answer,", "Start as new task", { createTask: unanswered }, false],
    ["Start as new task, refused,", "Start as new task", { createTask: refused }, true],
  ] as const)(
    "#1282: %s leaves the line only with words that came back",
    async (_, way, answers, back) => {
      const task = await opened();
      Object.assign(task.answers, answers);
      const key = draftKey(task.chat.me.client.state.connection, task.chat.key);
      const kept = { drafts: { [key]: "Plan Sunday" }, held: [], returned: [], lost: [key] };
      const drawn = await draw(task, memoryStorage({ [DRAFTS_KEY]: JSON.stringify(kept) }));
      await settle(() => all(drawn, "composer-files-lost").length === 1);
      await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
      await choose(way);
      const sent = way === "Send" ? "sendMessage" : "createTask";
      await settle(() => of(drawn, sent).length === 1);
      await act(() => sleep(50));
      expect(field(drawn).props.value).toBe(back ? "Plan Sunday" : "");
      expect(all(drawn, "composer-files-lost")).toHaveLength(back ? 1 : 0);
    },
  );
});

describe("#4175: Send while the engine is away", () => {
  it("#4175: a writable engine connection that dropped turns Send off with why; a press sends nothing and the words stay", async () => {
    const { client, commands, renderer } = await waitingOnEngine();
    const drawn = { renderer, commands } as unknown as Drawn;
    // What the engine's welcome granted a paired phone that may operate.
    await act(async () =>
      client.set((now) => ({
        ...now,
        connection: { ...now.connection, scopes: ["read", "operate"] },
      })),
    );
    await type(drawn, "Also the logs");
    expect(one(drawn, "send").props.accessibilityState).toBeUndefined();
    await act(async () =>
      client.set((now) => ({ ...now, connection: { ...now.connection, status: "reconnecting" } })),
    );
    const send = one(drawn, "send");
    expect(send.props.accessibilityState).toEqual({ disabled: true });
    expect(send.props.accessibilityHint).toBe("Waiting for Garden Mac. Your words stay here.");
    // Nothing typed while it is away goes later: the field keeps its own words.
    expect(field(drawn).props.placeholder).toBe("Ask Otto");
    await press(send);
    await act(() => sleep(50));
    expect(of(drawn, "sendMessage")).toEqual([]);
    expect(field(drawn).props.value).toBe("Also the logs");
  });
});

describe("F-280 F-281 F-421: waiting messages' buttons", () => {
  it("Tell it now goes once per press, next to a running turn that takes a message", async () => {
    const { commands, renderer } = await waitingOnEngine({ canSteer: true });
    const drawn = { renderer, commands } as unknown as Drawn;
    const now = one(drawn, "outgoing-sendQueuedNow");
    await act(async () => {
      now.props.onPress({ nativeEvent: {} });
      now.props.onPress({ nativeEvent: {} });
    });
    await act(() => sleep(50));
    expect(of(drawn, "sendQueuedNow")).toEqual([
      { type: "sendQueuedNow", key: "task-saturday", messageId: "m2" },
    ]);
  });

  it("Tell it now isn't offered where the engine would refuse it: the running turn takes no message, or it stops; Edit and Cancel stay", async () => {
    for (const turn of [{ canSteer: false }, { canSteer: true, stopRequested: true }]) {
      const { commands, renderer } = await waitingOnEngine(turn);
      const drawn = { renderer, commands } as unknown as Drawn;
      expect(all(drawn, "outgoing-sendQueuedNow"), JSON.stringify(turn)).toHaveLength(0);
      expect(all(drawn, "outgoing-takeBackMessage")).toHaveLength(1);
      expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(1);
      await act(async () => renderer.unmount());
    }
  });

  it("Tell it now isn't offered on a queued message while a question is pending", async () => {
    const { commands, renderer } = await waitingOnEngine({ canSteer: true, asking: true });
    const drawn = { renderer, commands } as unknown as Drawn;
    expect(all(drawn, "outgoing-sendQueuedNow")).toHaveLength(0);
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(1);
  });

  it("Cancel acts only with the chat in front: in the background it sends nothing; in front, the message goes", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    native.app.currentState = "background";
    await press(one(drawn, "outgoing-cancelQueued"));
    expect(of(drawn, "cancelQueued")).toEqual([]);
    native.app.currentState = "active";
    await press(one(drawn, "outgoing-cancelQueued"));
    await settle(() => queued(task).length === 0);
    expect(of(drawn, "cancelQueued")).toHaveLength(1);
    expect(all(drawn, "outgoing")).toHaveLength(0);
  });

  it("where another engine answers at the address, a waiting message's buttons do nothing and say so", async () => {
    const { client, commands, renderer } = await waitingOnEngine();
    const drawn = { renderer, commands } as unknown as Drawn;
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(1);
    await act(async () => client.reconnect("engine-other"));
    await press(one(drawn, "outgoing-cancelQueued"));
    expect(of(drawn, "cancelQueued")).toEqual([]);
    expect(texts(drawn, "outgoing-note")).toEqual([
      waitWords("elsewhere", { engine: true, computer: "Garden Mac" }),
    ]);
  });

  it("#6527: on a connection dead but open, a message on its way says Still sending… with Take back after 5 seconds; pressed, Taking it back… with no second Take back; after a reconnect, Sending again…", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { client, commands, renderer } = await waitingOnEngine();
      const drawn = { renderer, commands } as unknown as Drawn;
      const key = "task-saturday";
      const going: OutgoingMessage = {
        ...{ id: "sending:1", text: "Bring the tent", mode: "new", status: "sending" },
        ...{ runId: null, messageSeq: null, leftAt: null, createdAt: 3, error: null },
        ...{ attachments: [], onItsWay: true },
      };
      /** Its row as the engine client changes it. */
      const put = (extra: Partial<OutgoingMessage> = {}) =>
        act(async () =>
          client.set((now) => {
            const transcript = now.transcripts[key]!;
            const outbox = transcript.outbox.filter((each) => each.id !== going.id);
            return {
              ...now,
              transcripts: {
                ...now.transcripts,
                [key]: { ...transcript, outbox: [...outbox, { ...going, ...extra }] },
              },
            };
          }),
        );
      const inRow = (id: string) =>
        all(drawn, "outgoing")
          .find((each) => textOf(each).includes(going.text))!
          .findAll((each) => typeof each.type === "string" && each.props.testID === id);
      /** Its line, and whether it offers Take back. */
      const shown = () => [
        inRow("outgoing-caption").map(textOf).join(),
        inRow("outgoing-cancelQueued").length > 0,
      ];
      const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

      await put();
      expect(shown()).toEqual(["Sending", false]);
      await wait(4_999);
      expect(shown()).toEqual(["Sending", false]);
      await wait(1);
      expect(shown()).toEqual(["Still sending…", true]);

      await press(inRow("outgoing-cancelQueued")[0]!);
      expect(of(drawn, "cancelQueued")).toEqual([
        { type: "cancelQueued", key, messageId: going.id },
      ]);
      await put({ takingBack: true });
      expect(shown()).toEqual(["Taking it back…", false]);

      await put({ carried: "waiting" });
      expect(shown()).toEqual(["Sends when reconnected", true]);
      await put({ carried: "again" });
      expect(shown()).toEqual(["Sending again…", false]);
      await wait(5_000);
      expect(shown()).toEqual(["Sending again…", false]);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** The take-backs this client sent the engine, each with the id it went under. */
const takes = (task: Opened) =>
  task.chat.me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "queued.take-back");
/** The engine's answer to the take-back `at` came and is held from the client. */
const answerHeld = (task: Opened, at: number) =>
  task.chat.held
    .waiting()
    .some((frame) => frame.t === "result" && frame.id === takes(task)[at]?.id);
/** The connection ends, with what the engine still had to answer. */
async function cut(task: Opened) {
  task.chat.held.drop();
  task.chat.me.sockets.at(-1)!.socket.terminate();
  await settle(() => task.chat.me.client.state.connection.status === "reconnecting");
}
async function reconnect(task: Opened) {
  await act(async () => task.chat.me.clock.advance(RETRY_MAX_MS));
  await settle(() => task.chat.me.client.state.connection.status === "connected");
}
/** iOS ends the app; the next launch opens the task's chat over what the store kept. */
async function relaunch(task: Opened, storage: ReturnType<typeof memoryStorage>, drawn: Drawn) {
  const kept = memoryStorage(Object.fromEntries(storage.data));
  await act(async () => drawn.renderer.unmount());
  task.chat.me.client.stop();
  const { address, botId, key } = task.chat;
  const me = await peer(address);
  const readOn = historyStamps({
    getState: me.client.store.get,
    subscribe: me.client.store.subscribe,
  });
  onTestFinished(() => readOn.stop());
  await me.apply({ type: "openSession", key });
  await settle(() => me.client.state.transcripts[key]?.status === "ready");
  await settle(() => !!me.client.state.tasksByBot[botId]?.some((each) => each.key === key));
  const bot = () => me.client.state.bots.find((each) => each.id === botId)!;
  const chat = { ...task.chat, me, session: me.session, commands: [], bot };
  return draw({ ...task, chat }, kept, false, { work: me.client, readOn: readOn.of });
}

describe("F-061: Edit on a queued message, on the engine (#2588)", () => {
  it.each(["send", "remove", "delete", "plain"])(
    "#6634: Edit restores only the waiting message's app (%s)",
    async (action) => {
      const result = await waitingOnEngine({
        editing: action === "plain",
        tagged: action !== "plain",
      });
      const drawn = result as unknown as Drawn;
      await press(one(drawn, "outgoing-takeBackMessage"));
      await settle(() => field(drawn).props.value === "Later");
      if (action !== "plain")
        expect(one(drawn, "composer-app").props.accessibilityLabel).toBe(
          "Remove Lifts from message",
        );
      if (action === "remove") await press(one(drawn, "composer-app"));
      if (action === "delete")
        await act(async () => result.client.store.update((state) => ({ ...state, apps: [] })));
      if (action !== "send") expect(all(drawn, "composer-app")).toHaveLength(0);
      await type(drawn, "Edited");
      await press(one(drawn, "send"));
      const sent = of(drawn, "sendMessage").at(-1);
      expect(sent).toMatchObject({ text: "Edited" });
      if (action === "send") expect(sent).toMatchObject({ app: lifts.id });
      else expect(sent).not.toHaveProperty("app");
    },
  );

  it("#6634: an app stays with its words across launches, but two apps never share a tag", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    const key = "garden|task";
    drafts.set(key, "First", null, [], undefined, "lifts");
    const read = async () => {
      const next = createDrafts(storage);
      await next.ready;
      return next;
    };
    const again = await read();
    expect(again.app(key)).toBe("lifts");
    const first = again.hold(key, "First");
    expect((await read()).app(key)).toBe("lifts");
    again.set(key, "Second", null, [], undefined, "notes");
    expect((await read()).app(key)).toBeNull();
    first.back();
    expect(again.get(key)).toBe("First\nSecond");
    expect(again.app(key)).toBeNull();
  });

  it("takes it back by the engine client: its words into the empty field, with the tasks it links, and it leaves the queue; a message with files offers no Edit", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    const { session, botId, key } = task.chat;
    const other = await act(() => session.apply({ type: "newTask", botId, label: "Trail map" }));
    // Sent from another device, with a task it links.
    await act(async () => {
      await session.apply({
        type: "sendMessage",
        key,
        text: "Then the backups",
        mode: "auto",
        attachmentIds: [],
        linkKeys: [other.key],
      });
    });
    await type(drawn, "With the map");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 2);
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(2);
    await press(one(drawn, "outgoing-takeBackMessage"));
    const draft = draftKey(task.chat.me.client.state.connection, key);
    // The words come back with the engine's answer, after the queue's own change or before it.
    await settle(() => queued(task).length === 1 && drawn.drafts.get(draft) !== "");
    expect(queued(task)).toEqual(["With the map"]);
    // Read first, then taken out under an id of its own (#5884), and nothing is asked after.
    expect(of(drawn, "takeBackMessage")).toMatchObject([
      { look: true },
      { editId: expect.any(String) },
    ]);
    expect(of(drawn, "findSent")).toEqual([]);
    expect(field(drawn).props.value).toBe("Then the backups");
    expect(drawn.drafts.taskKeys(draft)).toEqual([other.key]);
    expect(all(drawn, "outgoing-note")).toHaveLength(0);
  });

  it("with something in the field, moves nothing and says so under the message", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    await type(drawn, "Draft");
    await press(one(drawn, "outgoing-takeBackMessage"));
    expect(texts(drawn, "outgoing-note")).toEqual([SHELF_WORDS.notEmpty]);
    expect(of(drawn, "takeBackMessage")).toEqual([]);
    expect(queued(task)).toEqual(["Later"]);
    expect(field(drawn).props.value).toBe("Draft");
  });

  it("once the engine has started the message, the engine refuses it, and nothing comes back", async () => {
    const task = await opened();
    const asked: Promise<unknown>[] = [];
    task.answers.takeBackMessage = (command) => {
      const answer = task.chat.session.apply(command);
      // Only the one that takes it out, not the read before it.
      if (!(command as { look?: true }).look) asked.push(answer);
      return answer;
    };
    const drawn = await draw(task);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    // Pressed as the row goes.
    const edit = one(drawn, "outgoing-takeBackMessage").props.onPress;
    await act(() => task.pace.next());
    await settle(() => queued(task).length === 0 && running(task) !== undefined);
    await act(async () => edit({ nativeEvent: {} }));
    await settle(() => asked.length === 1);
    await act(async () => {
      await expect(asked[0]).rejects.toThrow("That message is not waiting.");
    });
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "outgoing")).toHaveLength(0);
  });

  it("#6526: with its answer lost on this connection and the next, its words reach the box once the chat is back, once, and it never runs", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    // Sent from another device: nothing of it is held here.
    await task.start("Then the backups");
    await settle(() => queued(task).length === 1);
    task.chat.held.hold((frame) => frame.t === "result");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => answerHeld(task, 0));
    await cut(task);
    // A take-back that only went again would lose its answer here too.
    await reconnect(task);
    await settle(() => answerHeld(task, 1));
    await cut(task);
    expect(field(drawn).props.value).toBe("");
    expect(all(drawn, "outgoing-note")).toHaveLength(0);
    await act(() => task.chat.held.release());
    await reconnect(task);
    await settle(() => texts(drawn, "composer-notice").length === 1);
    expect(texts(drawn, "composer-notice")).toEqual([COMPOSER_WORDS.takenBack]);
    expect(field(drawn).props.value).toBe("Then the backups");
    // Each time under the one id, so the engine took it out once.
    expect(new Set(takes(task).map((frame) => frame.id)).size).toBe(1);
    expect(queued(task)).toEqual([]);
    await act(() => task.pace.next());
    await settle(() => running(task) === undefined);
    expect(task.transcript().runs).toHaveLength(2);
    expect(field(drawn).props.value).toBe("Then the backups");
  });

  it("#6319: with two answers lost, the newer message is asked for alone first, so both are back in the order they were written", async () => {
    const task = await opened();
    const drawn = await draw(task);
    await working(drawn, task);
    await task.start("First of all");
    await task.start("And this");
    await settle(() => queued(task).length === 2);
    const draft = draftKey(task.chat.me.client.state.connection, task.chat.key);
    task.chat.held.hold((frame) => frame.t === "result");
    await act(async () => {
      for (const [at, { id, text }] of task.transcript().outbox.entries()) {
        const none = { chip: null, taskKeys: [], files: [], quotes: [] };
        await drawn.drafts.keepEdit(draft, {
          ...none,
          id: `e-${id}`,
          message: id,
          text,
          at,
        });
      }
    });
    const [older, newer] = task.transcript().outbox.map(({ id }) => id);
    await act(async () => [newer, older].forEach((id) => drawn.drafts.editLost(`e-${id}`)));
    await settle(() => task.chat.held.waiting().length > 0);
    expect(of(drawn, "findSent")).toMatchObject([{ edit: newer }]);
    await act(() => task.chat.held.release());
    await settle(() => drawn.drafts.lostEdits(draft).length === 0);
    expect(field(drawn).props.value).toBe("First of all\nAnd this");
    expect(queued(task)).toEqual([]);
  });

  it("#6526: unanswered for two minutes with a connection, its words come back once as one that may have arrived, and are asked for no more; a late answer puts nothing back again", async () => {
    const task = await opened();
    const asked: Promise<unknown>[] = [];
    task.answers.findSent = (command) => {
      const answer = task.chat.session.apply(command);
      asked.push(answer);
      return answer;
    };
    const drawn = await draw(task);
    await working(drawn, task);
    await task.start("Then the backups");
    await settle(() => queued(task).length === 1);
    task.chat.held.hold((frame) => frame.t === "result");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => answerHeld(task, 0));
    await cut(task);
    await reconnect(task);
    await settle(() => answerHeld(task, 1));
    await cut(task);
    // Only its answers wait from now on.
    const id = takes(task)[0]!.id;
    task.chat.held.hold((frame) => frame.t === "result" && frame.id === id);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"], shouldClearNativeTimers: true });
    onTestFinished(() => void vi.useRealTimers());
    await reconnect(task);
    await settle(() => answerHeld(task, 2));
    await act(async () => vi.advanceTimersByTime(UNSURE_MS - 1_000));
    expect(field(drawn).props.value).toBe("");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(texts(drawn, "composer-notice")).toEqual([
      `${COMPOSER_WORDS.unsure}${COMPOSER_WORDS.mayHaveArrived}`,
    ]);
    expect(field(drawn).props.value).toBe("Then the backups");
    vi.useRealTimers();
    const asks = { app: asked.length, engine: takes(task).length };
    // The engine took it out, and says so late.
    await act(() => task.chat.held.let((frame) => frame.id === id));
    await act(async () => void (await Promise.allSettled(asked)));
    expect(texts(drawn, "composer-notice")).toEqual([
      `${COMPOSER_WORDS.unsure}${COMPOSER_WORDS.mayHaveArrived}`,
    ]);
    expect(field(drawn).props.value).toBe("Then the backups");
    await cut(task);
    await reconnect(task);
    await act(() => sleep(50));
    expect({ app: asked.length, engine: takes(task).length }).toEqual(asks);
    expect(field(drawn).props.value).toBe("Then the backups");
  });

  it("#6526: with iOS ending the app before its answer, its words are back in the box once the chat opens again, once, and it never runs", async () => {
    const storage = memoryStorage();
    const task = await opened();
    const drawn = await draw(task, storage);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    task.chat.held.hold((frame) => frame.t === "result");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => answerHeld(task, 0));
    const back = await relaunch(task, storage, drawn);
    await settle(() => texts(back, "composer-notice").length === 1);
    expect(texts(back, "composer-notice")).toEqual([COMPOSER_WORDS.takenBack]);
    expect(field(back).props.value).toBe("Later");
    expect(all(back, "composer-returned")).toHaveLength(0);
    const now = () => back.runtime.client.state.transcripts[task.chat.key]!;
    expect(now().outbox).toEqual([]);
    await act(() => task.pace.next());
    await settle(() => now().runs.every((run) => run.state === "completed"));
    expect(now().runs).toHaveLength(2);
  });

  it("#6319: one Stop and settle took out, with iOS ending the app before its answer, is back in the box once the chat opens, with its file and its quote, once", async () => {
    const storage = memoryStorage();
    const task = await opened();
    const drawn = await draw(task, storage);
    const { me, session, key, files } = task.chat;
    const answer = task.transcript().items.find((item) => item.role === "assistant")!.messageId!;
    await working(drawn, task);
    const file = files.add({ fileName: "notes.txt", mimeType: "text/plain" }, 5, () =>
      Buffer.from("notes").toString("base64"),
    ).id;
    const { messageId } = await act(() =>
      session.apply({
        ...{ type: "sendMessage", key, text: "Is it", mode: "queue", attachmentIds: [file] },
        quotes: [{ messageId: answer, text: "looks dry", at: 9, comment: "Sure?" }],
      } as const),
    );
    await settle(() => queued(task).length === 1);
    const connection = me.client.state.connection;
    const draft = draftKey(connection, key);
    const settling = gatewayStamp(connection);
    task.chat.held.hold((frame) => frame.t === "result");
    const taking = takeOut(drawn.runtime, draft, {
      ...{ type: "takeBackMessage", key, messageId, replyQuotes: true, settling },
    }).catch(() => {});
    await settle(() => answerHeld(task, 0));
    const back = await relaunch(task, storage, drawn);
    await taking;
    await settle(() => texts(back, "composer-notice").length === 1);
    expect(texts(back, "composer-notice")).toEqual([COMPOSER_WORDS.takenBack]);
    expect(field(back).props.value).toBe("Is it");
    expect(back.runtime.attached.get(draft).map((chip) => chip.name)).toEqual(["notes.txt"]);
    expect(
      quotesAt({ gatewayId: connection.gatewayId, taskKey: key }).map((each) => [
        each.text,
        each.reply?.comment,
      ]),
    ).toEqual([["looks dry", "Sure?"]]);
    expect(back.runtime.client.state.transcripts[key]!.outbox).toEqual([]);
    expect(back.drafts.lostEdits(draft)).toEqual([]);
  });

  it("#6526: with no room to keep its copy, Edit takes nothing out and says so under the message, and no copy is left to take it out later", async () => {
    const storage = memoryStorage();
    const { set } = storage;
    storage.set = (key, value) =>
      value.includes('"edits"') ? Promise.reject(new Error("full")) : set(key, value);
    const task = await opened();
    const drawn = await draw(task, storage);
    await working(drawn, task);
    await task.start("Then the backups");
    await settle(() => queued(task).length === 1);
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => all(drawn, "outgoing-note").length === 1);
    expect(texts(drawn, "outgoing-note")).toEqual([NOT_KEPT]);
    expect(takes(task)).toEqual([]);
    expect(queued(task)).toEqual(["Then the backups"]);
    expect(field(drawn).props.value).toBe("");
    // The store takes the next draft, so nothing of the Edit is still being written.
    await type(drawn, "Draft");
    await settle(() => [...storage.data.values()].some((each) => each.includes("Draft")));
  });

  it("#6526: its words land and its copy goes in one write, so the app ending at any moment brings them back once", async () => {
    const storage = memoryStorage();
    const { set } = storage;
    const written: string[] = [];
    storage.set = (key, value) => {
      written.push(value);
      return set(key, value);
    };
    const task = await opened();
    const drawn = await draw(task, storage);
    await working(drawn, task);
    await type(drawn, "Later");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    // The engine's answer comes before the chat says the message left it.
    task.chat.held.hold((frame) => frame.t === "task.events");
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Later");
    await act(() => task.chat.held.release());
    await settle(() => queued(task).length === 0);
    await act(() => sleep(20));
    expect(written.some((each) => each.includes('"edits"'))).toBe(true);
    expect(written.at(-1)).not.toContain('"edits"');
    expect(written.filter((each) => each.split("Later").length > 2)).toEqual([]);
  });

  it("#9368: one with passages, also from another device, is kept with them before it leaves the chat, and comes back with them", async () => {
    const storage = memoryStorage();
    const { set } = storage;
    const written: string[] = [];
    storage.set = (key, value) => {
      written.push(value);
      return set(key, value);
    };
    const task = await opened();
    const drawn = await draw(task, storage);
    const answer = task.transcript().items.find((item) => item.role === "assistant")!.messageId!;
    await working(drawn, task);
    // Sent from another device.
    await act(async () => {
      await task.chat.session.apply({
        type: "sendMessage",
        key: task.chat.key,
        text: "Is it",
        mode: "auto",
        attachmentIds: [],
        quotes: [{ messageId: answer, text: "looks dry", at: 9, comment: "Sure?" }],
      });
    });
    await settle(() => queued(task).length === 1);
    await press(one(drawn, "outgoing-takeBackMessage"));
    await settle(() => field(drawn).props.value === "Is it");
    expect(all(drawn, "outgoing-note")).toHaveLength(0);
    expect(written.find((each) => each.includes('"edits"'))).toContain("looks dry");
    expect(takes(task)).toHaveLength(1);
    const { gatewayId } = task.chat.me.client.state.connection;
    expect(
      quotesAt({ gatewayId, taskKey: task.chat.key }).map(({ text, reply }) => [
        text,
        reply?.comment,
      ]),
    ).toEqual([["looks dry", "Sure?"]]);
    await settle(() => queued(task).length === 0);
  });

  it("F-067: a queued reply offers no Edit, which would lose the message it answers, and goes with its parent; Edit still takes back a queued message that replies to none", async () => {
    const task = await opened();
    const drawn = await draw(task);
    const answer = task.transcript().items.find((item) => item.role === "assistant")!.messageId!;
    await working(drawn, task);
    const { session, key } = task.chat;
    // A reply in the answer's thread, sent from another device.
    await act(async () => {
      await session.apply({
        type: "sendMessage",
        key,
        text: "Which part?",
        mode: "auto",
        attachmentIds: [],
        replyToId: answer,
      });
    });
    await type(drawn, "And the logs");
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 2);
    expect(task.transcript().outbox).toMatchObject([
      { text: "Which part?", replyToId: answer },
      { text: "And the logs" },
    ]);
    expect(texts(drawn, "reply-quote")).toHaveLength(1);
    expect(texts(drawn, "reply-quote")[0]).toContain("Saturday looks dry.");
    expect(all(drawn, "outgoing-cancelQueued")).toHaveLength(2);
    // The one Edit is the plain message's.
    await press(one(drawn, "outgoing-takeBackMessage"));
    const draft = draftKey(task.chat.me.client.state.connection, key);
    // The words come back with the engine's answer, after the queue's own change or before it.
    await settle(() => queued(task).length === 1 && drawn.drafts.get(draft) !== "");
    expect(queued(task)).toEqual(["Which part?"]);
    expect(field(drawn).props.value).toBe("And the logs");
    expect(of(drawn, "takeBackMessage")).toMatchObject([
      { look: true },
      { editId: expect.any(String) },
    ]);
    // The turn ends: the reply runs, still answering its parent.
    await act(() => task.pace.next());
    await settle(() => queued(task).length === 0 && running(task) !== undefined);
    const sent = task.chat.me.client.record(key)!.messages.find((m) => m.text === "Which part?");
    expect(sent!.replyTo?.messageId).toBe(answer);
  });

  it("F-067 F-280 F-281: on a queued reply, Tell it now and Cancel work, with no Edit", async () => {
    const { client, commands, renderer } = await waitingOnEngine({ canSteer: true, reply: true });
    const drawn = { renderer, commands } as unknown as Drawn;
    expect(client.state.transcripts["task-saturday"]!.outbox).toMatchObject([
      { id: "m2", replyToId: "m1" },
    ]);
    expect(all(drawn, "outgoing-takeBackMessage")).toHaveLength(0);
    await press(one(drawn, "outgoing-sendQueuedNow"));
    await press(one(drawn, "outgoing-cancelQueued"));
    expect(of(drawn, "sendQueuedNow")).toEqual([
      { type: "sendQueuedNow", key: "task-saturday", messageId: "m2" },
    ]);
    expect(of(drawn, "cancelQueued")).toEqual([
      { type: "cancelQueued", key: "task-saturday", messageId: "m2" },
    ]);
    expect(of(drawn, "takeBackMessage")).toEqual([]);
  });
});

describe("after a relaunch", () => {
  it("#6052: a queued message's words come back with their chip, and its files, which the engine has, are no longer kept here and said to be gone", async () => {
    const storage = memoryStorage();
    const task = await opened();
    const drawn = await draw(task, storage);
    await working(drawn, task);
    const key = draftKey(task.chat.me.client.state.connection, task.chat.key);
    act(() => drawn.drafts.setChip(key, WEATHER));
    await type(drawn, "Then the forecast");
    await attachNotes(drawn);
    await press(one(drawn, "send"));
    await settle(() => queued(task).length === 1);
    await act(() => sleep(20));
    const again = createDrafts(storage);
    const pickers = fakePickers();
    const files = createAttached(task.chat.files, pickers, {
      drafts: again,
      pickers,
      folder: "f",
      device: "iPhone",
    });
    await again.ready;
    expect(again.get(key)).toBe("Then the forecast");
    expect(again.chip(key)).toMatchObject({ insert: "/weather" });
    expect(files.get(key)).toEqual([]);
    expect(pickers.swept).toEqual([["f", []]]);
    expect(again.lostFiles(key)).toBe(true);
    expect(again.returned(key)).toBe(true);
  });
});

describe('one row (conversation.md, section 15, "Phone")', () => {
  it("at the largest text size, at 390 points and in the Duo's narrow pane, the mode word is one line that shrinks to fit a capped pill, and every control is a 44-point target", async () => {
    for (const width of [390, CHAT_MIN]) {
      native.window = { width, height: 844, fontScale: 3.12, scale: 3 };
      const task = await opened();
      const drawn = await draw(task);
      await working(drawn, task);
      await type(drawn, "Also the logs");
      const bar = one(drawn, "composer-row");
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
      // "+" is the system's menu button, its whole view the 44-point target.
      expect(one(drawn, "attach").props.style.width).toBe(44);
      for (const id of ["stop", "send"]) {
        const control = one(drawn, id);
        const round = control.props.style({ pressed: false });
        expect(round.width + 2 * (control.props.hitSlop as number), id).toBeGreaterThanOrEqual(44);
      }
      // With every control at its widest, the field keeps room for a word.
      const controls = 3 * TOUCH.roundButton + MODE_WORD_MAX + 4 * S["space-1"];
      const inside = width - 2 * S["space-4"] - 2 - bar.props.style.paddingLeft - 3;
      expect(inside - controls).toBeGreaterThanOrEqual(44);
      await act(async () => drawn.renderer.unmount());
    }
  });
});

describe("#9374: what a waiting message waits for", () => {
  const withTwo = async (script: ScriptStep[][]) => {
    const pace = paced();
    const chat = await engineChat(script, {
      agent: { clock: pace.clock },
      look: async () => ({ found: true, signedIn: true }),
    });
    const waiting = () => chat.me.client.state.transcripts[chat.key]!.outbox.at(-1);
    const say = (text: string, mode: "auto" | "queue") =>
      chat.session.apply({
        ...{ type: "sendMessage", key: chat.key, text, mode, attachmentIds: [] },
      } as BridgeCommand);
    return { pace, chat, waiting, say };
  };
  const shown = (renderer: ReactTestRenderer) => {
    const named = (test: (id: string) => boolean) =>
      renderer.root.findAll(
        (node) => typeof node.type === "string" && test(String(node.props.testID ?? "")),
      );
    return {
      caption: named((id) => id === "outgoing-caption")
        .map((node) => node.props.children)
        .join(),
      buttons: named((id) => /^outgoing-[a-z]+[A-Z]/u.test(id)),
    };
  };

  it("#9374: one whose subscription was removed asks whether to go with the bot's own now, and Send sends it there", async () => {
    const { pace, chat, waiting, say } = await withTwo([WORKING, WORKING]);
    const { client } = chat.me;
    const plan = async (name: string) => {
      const home = join(realpathSync(join(chat.home, "..")), name);
      mkdirSync(home);
      const added = await client.command("subscription.add", {
        agent: "codex",
        name,
        home,
      } as never);
      const id = (added as { made: string[] }).made[0]!;
      await client.call("agents.look", { subscription: id } as never);
      return id;
    };
    const work = await plan("Work");
    const spare = await plan("Spare");
    await client.command("bot.update", { botId: chat.botId, subscription: work } as never);
    await say("Water the beds.", "auto");
    await say("Which bed is dry?", "queue");
    await until(() => waiting()?.status === "queued");
    await client.command("subscription.remove", {
      subscriptionId: work,
      moveBotsTo: spare,
    } as never);
    await pace.next();
    await until(() => waiting()?.meantFor !== undefined);
    const renderer = await drawOver(chat, chatScreen(chat), { createNodeMock });
    const { caption, buttons } = shown(renderer);
    expect(caption).toMatch(/This was meant for .*Work\. Send it with .*Spare instead\?/u);
    expect(buttons.map((each) => each.props.testID)).toEqual([
      "outgoing-sendQueuedWith",
      "outgoing-takeBackMessage",
      "outgoing-cancelQueued",
    ]);
    const latest = () => client.state.transcripts[chat.key]!.runs.at(-1)?.state;
    expect(latest()).toBe("queued");
    await act(async () => buttons[0]!.props.onPress({ nativeEvent: {} }));
    await act(() => until(() => latest() === "running"));
    expect(shown(renderer).buttons).toEqual([]);
  });

  it("#9374: a bot paused on its team, and an update, each say so under the waiting message", async () => {
    const { chat, waiting, say } = await withTwo([WORKING, WORKING]);
    await say("Water the beds.", "auto");
    await say("Which bed is dry?", "queue");
    await until(() => waiting()?.status === "queued");
    const renderer = await drawOver(chat, chatScreen(chat), { createNodeMock });
    expect(shown(renderer).caption).toBe(queuedWords(false));
    const { store } = chat.me.client;
    await act(async () => store.update((state) => ({ ...state, runsHeld: true as const })));
    expect(shown(renderer).caption).toBe(queuedWords(true));
    await act(async () =>
      store.update((state) => ({
        ...state,
        tasksByBot: {
          [chat.botId]: state.tasksByBot[chat.botId]!.map((task) => ({
            ...task,
            teamHeld: true as const,
          })),
        },
      })),
    );
    expect(shown(renderer).caption).toContain("is paused on this team. Sends after Resume.");
  });
});
