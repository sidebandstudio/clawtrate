// The composer's "/" and "@" menus on iPhone (#54; F-071, F-070, F-649), rendered: the real chat,
// new task and composer, drawn over a real engine in this process (fixtures/engine-chat.ts). The
// tests find a control as VoiceOver does, by its role and name, or by its test id as the Simulator
// checks do.

import {
  atMenuRows,
  MAX_INSERT_CHARS,
  MAX_SHOWN,
  mentionRows,
  type AttachmentStore,
  THREAD_LINK_WORDS,
  threadLinkHref,
  threadLinkMarkdown,
  withThreadLinks,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, useSyncExternalStore } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { mount, waitForScreen as waitFor, stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, draftKey, MAX_DRAFTS, returnedDraft, type Drafts } from "../src/drafts.ts";
import { linkedOn } from "../src/engine.ts";
import { homeThreadList } from "../src/lists.ts";
import { menuMaxHeight, shownRows } from "../src/presentation/composer-menus.ts";
import { TASK_WORDS } from "../src/presentation/summary.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { ThreadLinksContext } from "../src/thread-links.ts";
import { bot } from "../../../packages/engine-client/test/engine.ts";
import { engineChat, PAUSE, type EngineChat, type ScriptStep } from "./fixtures/engine-chat.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";

/** What an agent offers by name, as a turn of the scripted agent reports it. */
type AgentCommand = Extract<ScriptStep, { type: "commands" }>["commands"][number];

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  /** How tall the screen's keyboard is, and who listens for it to move. */
  keyboard: 0,
  keyboardListeners: new Map<string, (event: { endCoordinates: { height: number } }) => void>(),
  sheets: [] as Array<{ options: { options: string[] }; choose: (index: number) => void }>,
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
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
    },
    ActionSheetIOS: {
      showActionSheetWithOptions: (
        options: { options: string[] },
        choose: (index: number) => void,
      ) => native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    Keyboard: {
      metrics: () => (native.keyboard > 0 ? { height: native.keyboard } : undefined),
      addListener: (
        event: string,
        listener: (event: { endCoordinates: { height: number } }) => void,
      ) => {
        native.keyboardListeners.set(event, listener);
        return { remove: () => native.keyboardListeners.delete(event) };
      },
    },
  };
});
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
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.keyboard = 0;
  native.sheets = [];
  stubAnimationFrames();
});

const input = { focus: vi.fn(), setSelection: vi.fn() };
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };

type Screen = {
  task?: Task;
  newTask?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
  refuse?: (command: BridgeCommand) => Promise<never> | null;
  /** The host's redactor (`Secrets.redact`): none by default. */
  redact?: (text: string) => string;
  /** The app runs on an engine (`Runtime.engine`). */
  engine?: boolean;
  /** The task's bot, `BOT` unless named. */
  bot?: typeof BOT;
  /** The task of this key as the client lists it now, unless `task` is given. */
  live?: string;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  runtime: Runtime;
  update: (screen: Screen) => Promise<void>;
  /**
   * Every command sent so far answered, and the screens done with the answers. The composer
   * takes no Send while its last one waits for an answer, so a second Send waits for this.
   */
  answered: () => Promise<void>;
};

async function draw(
  client: EngineChat["me"]["client"],
  screen: Screen,
  drafts: Drafts,
  /** The session that answers the screens' commands: the engine's. */
  session: { apply: (command: BridgeCommand) => Promise<unknown> },
  /** One store for files, as the app's runtime has: the composer reads into it, the send takes from it. */
  attachments: AttachmentStore,
): Promise<Drawn> {
  const commands: BridgeCommand[] = [];
  const answers: Promise<unknown>[] = [];
  let refuse = screen.refuse;
  const runtime = {
    ...(screen.engine && { engine: true }),
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const answer = refuse?.(command) ?? session.apply(command);
      answers.push(answer);
      return answer;
    },
    redact: screen.redact ?? ((text: string) => text),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    attached: createAttached(attachments, { read: async () => "", remove: () => {} }),
    questions: createQuestionDrafts(client.store),
    pickers: { pasted: () => () => {} },
  } as unknown as Runtime;
  function Live({ task, newTask, state: shape, bot = BOT, live: key }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    const body = newTask
      ? createElement(NewTask, { state, bot, onBack: () => {}, onCreated: () => {} })
      : createElement(Chat, {
          state,
          bot,
          task:
            task ??
            Object.values(live.tasksByBot)
              .flat()
              .find((each) => each.key === key)!,
          now: 0,
          onBack: () => {},
          onRead: () => {},
        });
    return createElement(
      ThreadLinksContext.Provider,
      { value: { ...homeThreadList(state, null), open: () => {} } },
      body,
    );
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live, each)),
    );
  const renderer = await mount(tree(screen), {
    createNodeMock: (element) =>
      element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null,
  });
  return {
    renderer,
    commands,
    drafts,
    runtime,
    update: (next) => {
      refuse = next.refuse;
      return act(async () => renderer.update(tree(next)));
    },
    answered: () => act(async () => void (await Promise.allSettled(answers))),
  };
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const field = (drawn: Drawn) => one(drawn, "composer-field");
/** The field has the focus, as a tap on it gives. */
const focus = (drawn: Drawn) => act(async () => field(drawn).props.onFocus());
/** Words typed, the caret after them or at `caret`, as iOS reports each. */
const typeAt = (drawn: Drawn, text: string, caret = text.length) =>
  act(async () => {
    field(drawn).props.onChangeText(text);
    field(drawn).props.onSelectionChange({
      nativeEvent: { selection: { start: caret, end: caret } },
    });
  });
/** Answers on their way land, and React draws them. */
const flush = () => act(() => sleep(10));
const rows = (drawn: Drawn) =>
  all(drawn, "composer-menu-row").map((node) => node.props.accessibilityLabel as string);
const open = (drawn: Drawn) => all(drawn, "composer-menu").length === 1;
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const choose = (drawn: Drawn, label: string) =>
  press(all(drawn, "composer-menu-row").find((node) => node.props.accessibilityLabel === label)!);
const chip = (drawn: Drawn) => all(drawn, "token-chip")[0]?.props.accessibilityLabel ?? null;
const menuReads = (drawn: Drawn) =>
  drawn.commands.filter((command) => command.type === "readComposerMenu");

describe('the "@" menu on iPhone (F-070)', () => {
  it("leaves out a bot whose name is too long to put in the words whole, as core does a routine", () => {
    const named = (name: string) => ({
      kind: "bot" as const,
      name: name.slice(0, 120),
      description: null,
      insert: `@${name}`,
    });
    const long = named("B".repeat(MAX_INSERT_CHARS));
    const fits = named("B".repeat(MAX_INSERT_CHARS - 1));
    expect(shownRows([long, fits], "", (text) => text)).toEqual([fits]);
  });

  it("F-070: a bare @ with 60 bots shows the bot's 3 tasks in the last 3 rows the phone shows", () => {
    const bots = [
      { id: "ada", name: "Ada" },
      ...Array.from({ length: 59 }, (_, n) => ({ id: `bot-${n}`, name: `Bot ${n}` })),
    ];
    const tasks = ["Trip", "Budget", "Garden"].map((title, n) => ({
      key: `agent:ada:${n}`,
      botId: "ada",
      title,
      updatedAt: n,
    }));
    const menu = atMenuRows(mentionRows(bots, null), "ada", tasks, "a".repeat(64), "", () => "Ada");
    const shown = shownRows(menu, "", (text) => text);
    expect(shown).toHaveLength(MAX_SHOWN);
    expect(shown.slice(MAX_SHOWN - 3).map((row) => [row.kind, row.name])).toEqual([
      ["thread", "Garden"],
      ["thread", "Budget"],
      ["thread", "Trip"],
    ]);
  });
});

describe("a chip in the draft (F-073)", () => {
  it("is kept only as a skill or command the menu could give", async () => {
    const drafts = createDrafts(
      memoryStorage({
        drafts: JSON.stringify({
          drafts: {},
          chips: {
            "g|mention": { kind: "bot", name: "Otto", insert: "@Otto" },
            "g|words": { kind: "command", name: "status", insert: "status" },
            "g|command": { kind: "command", name: "status", insert: "/status", description: 3 },
          },
        }),
      }),
    );
    await drafts.ready;
    expect(drafts.chip("g|mention")).toBeNull();
    expect(drafts.chip("g|words")).toBeNull();
    expect(drafts.chip("g|command")).toEqual({
      kind: "command",
      name: "status",
      description: null,
      insert: "/status",
    });
  });

  it("gives way with its words, as one draft: past the most kept, the oldest goes whole", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    drafts.set("g|old", "for Boston", WEATHER);
    for (let each = 0; each < MAX_DRAFTS; each++) drafts.set(`g|words-${each}`, "newer");
    expect([drafts.get("g|old"), drafts.chip("g|old")]).toEqual(["", null]);
    drafts.set("g|old", "for Boston", WEATHER);
    for (let each = 0; each < MAX_DRAFTS; each++) drafts.setChip(`g|chip-${each}`, STATUS);
    expect([drafts.get("g|old"), drafts.chip("g|old")]).toEqual(["", null]);
  });

  /** Drafts written to the store, once every write on its way has landed. */
  const landed = () => act(() => sleep(20));

  it("taken away, moves its draft to the newest in what is kept as in memory: after a launch, the oldest still gives way first", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    await first.ready;
    first.set("g|old", "for Boston", WEATHER);
    for (let each = 1; each < MAX_DRAFTS; each++) first.set(`g|words-${each}`, "newer");
    first.setChip("g|old", null);
    await landed();
    const second = createDrafts(storage);
    await second.ready;
    second.set("g|newest", "one more");
    expect(second.get("g|old")).toBe("for Boston");
    expect(second.get("g|words-1")).toBe("");
  });

  it("chosen before the kept drafts were read, comes back with its words though what was kept fills the drafts; one chosen and taken away stays away", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    await first.ready;
    for (let each = 1; each < MAX_DRAFTS; each++) first.set(`g|kept-${each}`, "kept");
    first.set("g|taken", "kept", STATUS);
    await landed();
    const second = createDrafts(storage);
    second.set("g|early", "for Boston", WEATHER);
    second.setChip("g|taken", WEATHER);
    second.setChip("g|taken", null);
    await second.ready;
    expect([second.get("g|early"), second.chip("g|early")?.insert]).toEqual([
      "for Boston",
      WEATHER.insert,
    ]);
    // What was kept stays, with its own chip (#5919).
    expect([second.get("g|taken"), second.chip("g|taken")?.insert]).toEqual([
      "kept",
      STATUS.insert,
    ]);
    // One more than the most kept: the oldest of what was kept gave way.
    expect(second.get("g|kept-1")).toBe("");
  });
});

// On the engine ---------------------------------------------------------------------------------

// The menus over a real engine in this process (fixtures/engine-chat.ts): Otto's task "Disk space",
// whose first turn's agent reports what it offers by name ("/"), Juniper, another bot of the
// engine's, to mention ("@"), and Otto's other tasks, Backups and Travel plans, to link. The chat is
// drawn over the engine's client as the app wraps it (`linkTasks` from `linkedOn`, src/engine.ts)
// and its session.

/** Otto's own skill (a skill of his folder's own `skills/`), his agent's skill, and a command. */
const TIDY: AgentCommand = { name: "tidy", kind: "skill", description: "Tidy the desk." };
const WEATHER_SKILL: AgentCommand = {
  name: "weather",
  kind: "skill",
  description: "Get the weather.",
};
const STATUS_COMMAND: AgentCommand = {
  name: "status",
  kind: "command",
  description: "Show status.",
};
const REPORTED = [STATUS_COMMAND, WEATHER_SKILL, TIDY];
/** The "/" rows of `REPORTED`, in the engine's order: the bot's own skills, the agent's, commands. */
const SLASH_ROWS = [
  "/tidy, Otto's own, Tidy the desk.",
  "/weather, Get the weather.",
  "/status, Show status.",
];
const backupRow = "Backups, Task, Otto";
const tripRow = "Travel plans, Task, Otto";

/** The agent's weather skill as the "/" menu lists it. */
const WEATHER = {
  kind: "skill",
  name: "weather",
  description: "Get the weather.",
  insert: "/weather",
} as const;
/** The status command as the "/" menu lists it. */
const STATUS = {
  kind: "command",
  name: "status",
  description: "Show status.",
  insert: "/status",
} as const;

/**
 * A clock for the scripted agent whose `PAUSE` (one millisecond) waits until the test lets the
 * turn go on, as `paced` does; any other wait of the agent's is none, so the first turn ends.
 */
function gated() {
  const waiting: Array<() => void> = [];
  return {
    clock: {
      sleep: (ms: number) =>
        ms === 1 ? new Promise<void>((go) => waiting.push(go)) : Promise.resolve(),
    },
    async next() {
      await until(() => waiting.length > 0);
      waiting.shift()!();
    },
  };
}

/** The engine's client as the app hands it to the screens: chips' links from its own list. */
const phoneClient = (chat: EngineChat) =>
  Object.create(chat.me.client, {
    linkTasks: { value: (keys: readonly string[]) => linkedOn(chat.me.client, keys) },
  }) as EngineChat["me"]["client"];

type EngineOptions = {
  commands?: readonly AgentCommand[];
  /** The turns after the first. */
  turns?: ScriptStep[][];
  name?: string;
  agent?: Record<string, unknown>;
  drafts?: (chat: EngineChat) => Drafts | Promise<Drafts>;
};

/**
 * Otto's task on an engine whose first turn reports `commands` (Tidy written as his own first),
 * with Juniper beside him and his tasks Backups and Travel plans, drawn as the app draws it.
 */
async function onEngine(screen: Screen = {}, options: EngineOptions = {}) {
  const first: ScriptStep[] = [
    { type: "commands", commands: options.commands ?? REPORTED },
    { type: "say", pieces: ["Ready."] },
  ];
  const chat = await engineChat([first, ...(options.turns ?? [])], {
    ...(options.name ? { name: options.name } : {}),
    ...(options.agent ? { agent: options.agent as never } : {}),
  });
  const own = join(chat.home, "bots", chat.botId, "skills", "tidy");
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, "SKILL.md"), "---\nname: tidy\n---\nTidy the desk.\n");
  await chat.session.apply({
    type: "sendMessage",
    key: chat.key,
    text: "Hi",
    mode: "auto",
    attachmentIds: [],
  });
  await until(() => (chat.me.client.bot(chat.botId)?.commandsRev ?? 0) > 0);
  await until(() => chat.me.client.state.transcripts[chat.key]?.runs[0]?.state === "completed");
  await bot(chat.me, "Juniper", "Looks after the other bots.");
  const made = async (label: string) =>
    (await chat.session.apply({ type: "newTask", botId: chat.botId, label })).key;
  const backups = await made("Backups");
  const trip = await made("Travel plans");
  const listed = (key: string) => linkedOn(chat.me.client, [key]).length === 1;
  await until(
    () =>
      chat.me.client.state.bots.some((each) => each.name === "Juniper") &&
      listed(backups) &&
      listed(trip),
  );
  const client = phoneClient(chat);
  const drafts = options.drafts
    ? await options.drafts(chat)
    : createDrafts(memoryStorage(), chat.me.client.store);
  const drawn = await draw(
    client,
    { live: chat.key, bot: chat.bot() as typeof BOT, engine: true, ...screen },
    drafts,
    chat.session,
    chat.files,
  );
  /** What this phone asked the engine to send since the chat was drawn, in order. */
  const before = chat.sent("message.send").length;
  const sent = () =>
    chat.sent("message.send").slice(before) as Array<{
      text: string;
      links?: string[];
      files?: string[];
    }>;
  /** A task of Otto's deleted, by another device, and gone from the list here. */
  const remove = async (key: string) => {
    await chat.me.client.command("task.delete", { taskId: key });
    await until(() => !listed(key));
  };
  return {
    chat,
    client,
    drawn,
    backups,
    trip,
    /** The draft key of a task here, as the composer keeps it. */
    keyOf: (task: string) => draftKey(chat.me.client.state.connection, task),
    mine: () => draftKey(chat.me.client.state.connection, chat.key),
    sent,
    remove,
  };
}
/** The state with the connection named as another engine, at the same address. */
const elsewhere = (state: ClawtrateState): ClawtrateState => ({
  ...state,
  connection: { ...state.connection, gatewayId: "another-engine" },
});
/** "/" typed in a focused field, and the menu's answer drawn. */
async function slash(drawn: Drawn) {
  await typeAt(drawn, "/");
  await waitFor(() => rows(drawn).length > 0);
}

describe("pasted chat links on iPhone", () => {
  const away = threadLinkHref({ gateway: "22222222-2222-4222-8222-222222222222", key: "trip" })!;

  it("#8190: pasting over a selection offers the same chat whether the selection arrives before or after the edit", async () => {
    const store = memoryStorage();
    const { chat, drawn, backups, mine, sent } = await onEngine(
      {},
      { drafts: (chat) => createDrafts(store, chat.me.client.store) },
    );
    const link = { gateway: chat.me.client.state.connection.gatewayId!, key: backups };
    const words = `See ${threadLinkMarkdown(link, "Old title")} now`;
    await focus(drawn);
    for (const selectionFirst of [false, true]) {
      await typeAt(drawn, "See this now");
      if (selectionFirst)
        await act(async () =>
          field(drawn).props.onSelectionChange({
            nativeEvent: { selection: { start: 4, end: 8 } },
          }),
        );
      await typeAt(drawn, words, words.length - 4);
      expect(field(drawn).props.value).toBe(words);
      expect(drawn.drafts.taskKeys(mine())).toEqual([]);
      expect(textOf(one(drawn, "link-offer"))).toBe("Link “Backups” for Otto to read?");
    }
    await press(one(drawn, "link-chat"));
    expect(one(drawn, "composer-task-remove").props.accessibilityLabel).toBe(
      "Remove task, Backups",
    );
    expect(native.announced).toContain("Backups added");
    await flush();
    const restored = createDrafts(store);
    await restored.ready;
    expect(restored.get(mine())).toBe(words);
    expect(restored.taskKeys(mine())).toEqual([backups]);
    await press(one(drawn, "send"));
    await drawn.answered();
    expect(sent()).toMatchObject([
      { links: [backups], text: withThreadLinks(words, [{ link, title: "Backups" }]) },
    ]);
  });

  it("#8190: a lone address waits for Link chat, then becomes the chip, also when the message is full", async () => {
    const { chat, drawn, backups, trip, mine } = await onEngine();
    const gateway = chat.me.client.state.connection.gatewayId!;
    const address = threadLinkHref({ gateway, key: backups })!;
    await focus(drawn);
    await typeAt(drawn, address);
    expect(field(drawn).props.value).toBe(address);
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    await press(one(drawn, "link-chat"));
    expect(field(drawn).props.value).toBe("");
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
    await press(one(drawn, "composer-task-remove"));
    await typeAt(drawn, "Read  later", 5);
    await typeAt(drawn, `Read ${address} later`);
    expect(field(drawn).props.value).toBe(`Read ${address} later`);
    await press(one(drawn, "link-chat"));
    await typeAt(drawn, `Read later ${address}`);
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
    expect(field(drawn).props.value).toBe(`Read later ${address}`);
    expect(all(drawn, "link-offer")).toHaveLength(0);
    const full = [backups, ...Array.from({ length: 7 }, (_, i) => `chat-${i}`)];
    await act(async () => drawn.drafts.set(mine(), "", undefined, full));
    const ninth = threadLinkHref({ gateway, key: trip })!;
    await typeAt(drawn, ninth);
    expect(drawn.drafts.taskKeys(mine())).toEqual(full);
    expect(field(drawn).props.value).toBe(ninth);
    await press(one(drawn, "link-chat"));
    expect(field(drawn).props.value).toBe("");
    expect(one(drawn, "send").props.disabled).toBe(true);
    expect(textOf(one(drawn, "task-command-refusal"))).toBe(
      "One message can link 8 chats. Remove 1 to send it.",
    );
  });

  it("#8190: undoing a deletion restores the dismissed address as words without granting access", async () => {
    const { chat, drawn, backups, mine, sent } = await onEngine();
    const address = threadLinkHref({
      gateway: chat.me.client.state.connection.gatewayId!,
      key: backups,
    })!;
    const words = `See ${address}`;
    await focus(drawn);
    await typeAt(drawn, words);
    await press(one(drawn, "link-dismiss"));
    await typeAt(drawn, "See ");
    await typeAt(drawn, words);
    expect(field(drawn).props.value).toBe(words);
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    expect(one(drawn, "link-chat").props.accessibilityLabel).toBe("Link chat");
    await press(one(drawn, "send"));
    await drawn.answered();
    expect(sent()[0]?.text).toBe(words);
    expect(sent()[0]?.links).toBeUndefined();
  });

  it("#8190: a stale selection and one typed space never link a chat", async () => {
    const { chat, drawn, backups, mine } = await onEngine();
    const address = threadLinkHref({
      gateway: chat.me.client.state.connection.gatewayId!,
      key: backups,
    })!;
    const words = `See ${address}`;
    await focus(drawn);
    await typeAt(drawn, words);
    await press(one(drawn, "link-dismiss"));
    await act(async () =>
      field(drawn).props.onSelectionChange({
        nativeEvent: { selection: { start: 4, end: words.length } },
      }),
    );
    await typeAt(drawn, `${words} `);
    expect(field(drawn).props.value).toBe(`${words} `);
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    expect(all(drawn, "link-offer")).toHaveLength(0);
  });

  it("#8190: reconnecting and reloading the chat list keep a dismissal until the address leaves the draft", async () => {
    const { chat, drawn, backups } = await onEngine();
    const address = threadLinkHref({
      gateway: chat.me.client.state.connection.gatewayId!,
      key: backups,
    })!;
    const words = `See ${address}`;
    const screen = { live: chat.key, bot: chat.bot() as typeof BOT, engine: true };
    await focus(drawn);
    await typeAt(drawn, words);
    await press(one(drawn, "link-dismiss"));
    await drawn.update({
      ...screen,
      state: (state) => ({ ...state, connection: { ...state.connection, status: "reconnecting" } }),
    });
    await drawn.update({
      ...screen,
      state: (state) => ({ ...state, discovery: { ...state.discovery, tasksRead: null } }),
    });
    await drawn.update(screen);
    expect(all(drawn, "link-offer")).toHaveLength(0);
    await typeAt(drawn, "");
    await typeAt(drawn, words);
    expect(textOf(one(drawn, "link-offer"))).toBe("Link “Backups” for Otto to read?");
  });

  it("#8190: an address taken out of the draft while offline is offered again once it is back", async () => {
    const { chat, drawn, backups } = await onEngine();
    const address = threadLinkHref({
      gateway: chat.me.client.state.connection.gatewayId!,
      key: backups,
    })!;
    const words = `See ${address}`;
    const screen = { live: chat.key, bot: chat.bot() as typeof BOT, engine: true };
    await focus(drawn);
    await typeAt(drawn, words);
    await press(one(drawn, "link-dismiss"));
    await drawn.update({
      ...screen,
      state: (state) => ({ ...state, connection: { ...state.connection, status: "reconnecting" } }),
    });
    await typeAt(drawn, "See ");
    await typeAt(drawn, words);
    await drawn.update(screen);
    expect(textOf(one(drawn, "link-offer"))).toBe("Link “Backups” for Otto to read?");
  });

  it("#8190: typing offers a chat without taking the words, and dismissal lasts until the link leaves the draft", async () => {
    native.window = { ...native.window, fontScale: 3.1 };
    const { chat, drawn, backups, trip, mine } = await onEngine();
    const gateway = chat.me.client.state.connection.gatewayId!;
    const address = threadLinkHref({ gateway, key: backups })!;
    await focus(drawn);
    const most = () => field(drawn).props.style.maxHeight as number;
    const before = most();
    for (let end = 1; end <= address.length; end++) await typeAt(drawn, address.slice(0, end));
    expect(most()).toBeLessThan(before / 2);
    expect(field(drawn).props.value).toBe(address);
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    expect(textOf(one(drawn, "link-offer"))).toBe("Link “Backups” for Otto to read?");
    expect(one(drawn, "link-chat").props.accessibilityLabel).toBe("Link chat");
    expect(one(drawn, "link-dismiss").props.accessibilityLabel).toBe("Dismiss");
    await press(one(drawn, "link-dismiss"));
    await typeAt(drawn, `${address}. More`);
    expect(all(drawn, "link-offer")).toHaveLength(0);
    await typeAt(drawn, "");
    const words = `Read ${address}, ${threadLinkMarkdown({ gateway, key: trip }, "Old")} and ${address}.`;
    await typeAt(drawn, words);
    expect(textOf(one(drawn, "link-offer"))).toBe("Link these 2 chats for Otto to read?");
    expect(one(drawn, "link-chat").props.accessibilityLabel).toBe("Link chats");
    await press(one(drawn, "link-chat"));
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups, trip]);
    expect(field(drawn).props.value).toBe(words);
    expect(all(drawn, "link-offer")).toHaveLength(0);
  });

  it("#8190: explains another computer and never links the open chat, a missing chat or a stale offer", async () => {
    const { chat, drawn, backups, mine, remove } = await onEngine();
    const gateway = chat.me.client.state.connection.gatewayId!;
    const address = threadLinkHref({ gateway, key: backups })!;
    await focus(drawn);
    await typeAt(drawn, away);
    expect(textOf(one(drawn, "link-away"))).toBe(
      "That chat is on another computer, so Otto can't read it.",
    );
    expect(field(drawn).props.value).toBe(away);
    const screen = { live: chat.key, bot: chat.bot() as typeof BOT, engine: true };
    await drawn.update({
      ...screen,
      state: (state) => ({ ...state, tasksByBot: {} }),
    });
    await typeAt(drawn, "");
    await typeAt(drawn, address);
    expect(field(drawn).props.value).toBe(address);
    expect(all(drawn, "link-offer")).toHaveLength(0);
    await drawn.update(screen);
    expect(all(drawn, "link-away")).toHaveLength(0);
    const stale = one(drawn, "link-chat").props.onPress;
    await act(async () => {
      await remove(backups);
      stale({ nativeEvent: {} });
    });
    for (const key of [backups, chat.key, "missing"]) {
      await typeAt(drawn, "");
      const words = threadLinkHref({ gateway, key })!;
      await typeAt(drawn, words);
      expect(field(drawn).props.value).toBe(words);
      expect(all(drawn, "link-offer")).toHaveLength(0);
      expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    }
  });

  it("#8190: answers, secrets and offline drafts keep the words until a message can offer them", async () => {
    const { chat, drawn, backups, mine } = await onEngine();
    const address = threadLinkHref({
      gateway: chat.me.client.state.connection.gatewayId!,
      key: backups,
    })!;
    await focus(drawn);
    for (const question of ["answer", { answer: "private", secret: true } as const]) {
      await act(async () => drawn.drafts.set(mine(), "See ", undefined, undefined, question));
      await typeAt(drawn, `See ${address}`);
      expect(field(drawn).props.value).toBe(`See ${address}`);
      await typeAt(drawn, `See ${address} ${away}`);
      expect(all(drawn, "link-offer")).toHaveLength(0);
      expect(all(drawn, "link-away")).toHaveLength(0);
      expect(drawn.drafts.taskKeys(mine())).toEqual([]);
    }
    await act(async () => drawn.drafts.set(mine(), "", undefined, undefined, null));
    const screen = { live: chat.key, bot: chat.bot() as typeof BOT, engine: true };
    await drawn.update({
      ...screen,
      state: (state) => ({ ...state, connection: { ...state.connection, status: "connecting" } }),
    });
    await typeAt(drawn, address);
    expect(field(drawn).props.value).toBe(address);
    expect(all(drawn, "link-offer")).toHaveLength(0);
    await drawn.update(screen);
    expect(textOf(one(drawn, "link-offer"))).toBe("Link “Backups” for Otto to read?");
  });
});

describe("F-649: task keys in the iPhone composer, on the engine", () => {
  it("F-649: adds only listed keys, matches titles, and draws a lost key from the current list", async () => {
    const { drawn, backups, trip, mine, remove } = await onEngine();
    await focus(drawn);
    // A key typed is no title: it matches no task.
    await typeAt(drawn, `@${trip}`);
    await flush();
    expect(rows(drawn)).toEqual([]);
    await typeAt(drawn, "See @Back");
    await waitFor(() => rows(drawn).includes(backupRow));
    await choose(drawn, backupRow);
    expect(field(drawn).props.value).toBe("See ");
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
    expect(one(drawn, "composer-task-remove").props.accessibilityLabel).toBe(
      "Remove task, Backups",
    );
    await typeAt(drawn, "See @Travel");
    await waitFor(() => rows(drawn).includes(tripRow));
    const stale = all(drawn, "composer-menu-row").find(
      (node) => node.props.accessibilityLabel === tripRow,
    )!;
    const pickStale = stale.props.onPress;
    await act(async () => {
      await remove(trip);
      pickStale({ nativeEvent: {} });
    });
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
    await act(() => remove(backups));
    expect(textOf(one(drawn, "composer-task-chip"))).toBe(THREAD_LINK_WORDS.gone);
    expect(
      one(drawn, "composer-task-chip").findAll((node) => String(node.type) === "Avatar"),
    ).toHaveLength(0);
    await press(one(drawn, "composer-task-remove"));
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
  });

  /** Each command of this type that was sent, by the tasks it links: "none" without the field. */
  const linkKeysOf = (drawn: Drawn, type: "sendMessage" | "createTask") =>
    drawn.commands.flatMap((command) =>
      command.type === type ? ["linkKeys" in command ? command.linkKeys : "none"] : [],
    );
  /** Send's sheet, opened with a long press, and the choice made from it. */
  const fromSendSheet = async (drawn: Drawn, choice: string) => {
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    const sheet = native.sheets.at(-1)!;
    await act(async () => sheet.choose(sheet.options.options.indexOf(choice)));
    await drawn.answered();
  };
  /** "@Back" chosen, and `words` typed after it. */
  const linkBackups = async (drawn: Drawn, words: string) => {
    await typeAt(drawn, "@Back");
    await waitFor(() => rows(drawn).includes(backupRow));
    await choose(drawn, backupRow);
    await typeAt(drawn, words);
    await flush();
  };

  it("F-649: names the chips' tasks on a send and on Start as new task, and only with chips; the engine is sent them as the message's links", async () => {
    const { chat, drawn, backups, sent } = await onEngine();
    await focus(drawn);
    await typeAt(drawn, "Plain words");
    await press(one(drawn, "send"));
    await drawn.answered();
    await linkBackups(drawn, "Read this");
    await press(one(drawn, "send"));
    await drawn.answered();
    expect(sent()).toHaveLength(2);
    expect(linkKeysOf(drawn, "sendMessage")).toEqual(["none", [backups]]);
    expect(sent().map((each) => each.links)).toEqual([undefined, [backups]]);

    await typeAt(drawn, "A fresh start");
    await fromSendSheet(drawn, "Start as new task");
    await linkBackups(drawn, "A fresh start with this");
    await fromSendSheet(drawn, "Start as new task");
    expect(linkKeysOf(drawn, "createTask")).toEqual(["none", [backups]]);
    const made = () => chat.sent("task.create") as Array<{ text?: string; links?: string[] }>;
    await waitFor(() => made().length >= 1);
    expect(made().flatMap((each) => each.links ?? [])).toEqual([backups]);
  });

  it("F-649: names the chips' tasks on a new task's first message, and only with chips", async () => {
    const { drawn, backups } = await onEngine({ newTask: true });
    await focus(drawn);
    await typeAt(drawn, "Plain words");
    await press(one(drawn, "send"));
    await drawn.answered();
    await typeAt(drawn, "@Back");
    await waitFor(() => rows(drawn).includes(backupRow));
    await choose(drawn, backupRow);
    await typeAt(drawn, "Read this");
    await flush();
    await press(one(drawn, "send"));
    await drawn.answered();
    expect(linkKeysOf(drawn, "createTask")).toEqual(["none", [backups]]);
  });

  it("brings the matching row into view when the mention heading wraps at AX5", async () => {
    native.window = { ...native.window, fontScale: 3.1 };
    const { drawn } = await onEngine();
    await focus(drawn);
    await typeAt(drawn, "@");
    await waitFor(() => rows(drawn).length > 0);
    await act(async () =>
      one(drawn, "composer-menu-label").props.onLayout({
        nativeEvent: { layout: { height: 185 } },
      }),
    );
    scroll.scrollTo.mockClear();
    await typeAt(drawn, "@Back");
    await waitFor(() => rows(drawn).includes(backupRow));
    expect(rows(drawn)).toEqual([backupRow]);
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({ y: 185, animated: false });
    await typeAt(drawn, "@");
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  });

  it("F-649: keeps only the keys across launches and clears only the keys actually sent", async () => {
    const store = memoryStorage();
    const { chat, drawn, backups, trip, mine, sent, remove } = await onEngine(
      {},
      { drafts: (chat) => createDrafts(store, chat.me.client.store) },
    );
    await focus(drawn);
    for (const [query, row] of [
      ["@Travel", tripRow],
      ["@Back", backupRow],
    ] as const) {
      await typeAt(drawn, query);
      await waitFor(() => rows(drawn).includes(row));
      await choose(drawn, row);
    }
    await typeAt(drawn, "Consult these");
    await flush();
    const restored = createDrafts(store);
    await restored.ready;
    expect(restored.get(mine())).toBe("Consult these");
    expect(restored.taskKeys(mine())).toEqual([trip, backups]);
    expect(JSON.stringify([...store.data.values()])).not.toContain("Backups");
    await act(() => remove(trip));
    expect(textOf(all(drawn, "composer-task-chip")[0]!)).toBe(THREAD_LINK_WORDS.gone);
    await press(all(drawn, "composer-task-remove")[0]!);
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    const backupsTask = {
      title: "Backups",
      link: { gateway: chat.me.client.state.connection.gatewayId!, key: backups },
    };
    expect(sent()[0]).toMatchObject({
      text: withThreadLinks("Consult these", [backupsTask]),
      links: [backups],
    });
    expect(drawn.drafts.taskKeys(mine())).toEqual([]);
  });

  it("#8429: a message whose linked chat is gone stays in the box with its chip, and says to remove it", async () => {
    const { drawn, backups, mine, sent, remove } = await onEngine();
    await focus(drawn);
    await linkBackups(drawn, "Read this");
    await act(() => remove(backups));
    await press(one(drawn, "send"));
    await waitFor(() => all(drawn, "composer-notice").length > 0);
    expect(textOf(one(drawn, "composer-notice"))).toContain("Remove the unavailable link to send.");
    expect(sent()).toEqual([]);
    expect(field(drawn).props.value).toBe("Read this");
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
    await press(one(drawn, "composer-task-remove"));
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    expect(sent()[0]).toMatchObject({ text: "Read this" });
    expect(sent()[0]).not.toHaveProperty("links");
  });

  it("#8767: a message whose linked chat is still to come says that it loads, not that the phone is offline", async () => {
    const { chat, drawn, backups, mine, sent } = await onEngine();
    await focus(drawn);
    await linkBackups(drawn, "Read this");
    const { store } = chat.me.client;
    await act(async () =>
      store.update((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          [chat.botId]: state.tasksByBot[chat.botId]!.filter(({ key }) => key !== backups),
        },
        discovery: { ...state.discovery, status: "loading", partial: true, tasksRead: null },
      })),
    );
    await press(one(drawn, "send"));
    await waitFor(() => all(drawn, "composer-notice").length > 0);
    expect(textOf(one(drawn, "composer-notice"))).toContain(TASK_WORDS.stillLoading);
    expect(sent()).toEqual([]);
    expect(drawn.drafts.taskKeys(mine())).toEqual([backups]);
  });

  it("#1894: a linked task renamed to hold a credential this device holds goes with it hidden, as its chip shows it", async () => {
    const redact = (text: string) => text.split("held-credential").join("•••");
    const { chat, drawn, backups, sent } = await onEngine({ redact });
    await focus(drawn);
    await linkBackups(drawn, "Read this");
    await act(async () => {
      await chat.me.client.command("task.rename", {
        taskId: backups,
        title: "Backups held-credential",
      });
      await until(
        () => linkedOn(chat.me.client, [backups])[0]?.title === "Backups held-credential",
      );
    });
    expect(one(drawn, "composer-task-remove").props.accessibilityLabel).toBe(
      "Remove task, Backups •••",
    );
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    const link = { gateway: chat.me.client.state.connection.gatewayId!, key: backups };
    expect(sent()[0]).toMatchObject({
      text: withThreadLinks("Read this", [{ title: "Backups •••", link }]),
      links: [backups],
    });
    expect(sent()[0]!.text).not.toContain("held-credential");
  });

  it("#1894: a message that starts with a path, not a command the bot lists, goes with its tasks", async () => {
    const { chat, drawn, backups, sent } = await onEngine();
    const words = "/tmp/notes.txt is the file to compare";
    await focus(drawn);
    await linkBackups(drawn, words);
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1 || all(drawn, "composer-notice").length > 0);
    expect(all(drawn, "composer-notice").map(textOf)).toEqual([]);
    const link = { gateway: chat.me.client.state.connection.gatewayId!, key: backups };
    expect(sent()).toMatchObject([
      { text: withThreadLinks(words, [{ title: "Backups", link }]), links: [backups] },
    ]);
  });

  it('#1894: a "/" word goes with its tasks when the bot\'s "/" list can\'t be read', async () => {
    const { chat, drawn, backups, sent } = await onEngine();
    const words = "/review the notes in this task";
    await focus(drawn);
    await linkBackups(drawn, words);
    // The engine refuses the read: it names a bot it doesn't have.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "bot.commands") (frame.payload as { botId: string }).botId = "nobody";
    };
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1 || all(drawn, "composer-notice").length > 0);
    chat.held.rewrite = null;
    expect(all(drawn, "composer-notice").map(textOf)).toEqual([]);
    const link = { gateway: chat.me.client.state.connection.gatewayId!, key: backups };
    expect(sent()).toMatchObject([
      { text: withThreadLinks(words, [{ title: "Backups", link }]), links: [backups] },
    ]);
  });
});

describe('the "/" menu on iPhone, on the engine (F-071)', () => {
  const ownMarks = (drawn: Drawn) => all(drawn, "composer-menu-own").map(textOf);

  it("F-071: offers the bot's own skills, its agent's and its commands, and no library skill to attach", async () => {
    const { drawn } = await onEngine();
    await focus(drawn);
    await slash(drawn);
    expect(rows(drawn)).toEqual(SLASH_ROWS);
    expect(rows(drawn).some((row) => row.includes("Your skill"))).toBe(false);
    expect(drawn.commands.map(({ type }) => type)).not.toContain("attachLibrarySkill");
  });

  it("F-071: marks the bot's own skill with its name and \"'s own\", and the agent's rows not at all, in the engine's order", async () => {
    const { drawn } = await onEngine();
    await focus(drawn);
    await slash(drawn);
    expect(rows(drawn)).toEqual(SLASH_ROWS);
    expect(ownMarks(drawn)).toEqual(["Otto's own"]);
  });

  it('cuts a long bot name in the middle, so "\'s own" stays attached to its end', async () => {
    const name = "Bartholomew the Exceedingly Thorough Quarterly Reconciler";
    const { drawn } = await onEngine({}, { name });
    await focus(drawn);
    await slash(drawn);
    // One line, cut in the middle: its start and its end stay, "'s own" with the name's end.
    const texts = one(drawn, "composer-menu-own").findAllByType("Text" as never);
    expect(texts).toHaveLength(1);
    expect(textOf(texts[0]!)).toBe(`${name}'s own`);
    expect(texts[0]!.props).toMatchObject({ numberOfLines: 1, ellipsizeMode: "middle" });
    expect(rows(drawn)[0]).toBe(`/tidy, ${name}'s own, Tidy the desk.`);
  });

  it('a chosen skill\'s chip reads "Skill", whoever\'s it is, and a command keeps "Command"', async () => {
    const chipWords = (drawn: Drawn) =>
      textOf(one(drawn, "token-chip").findAllByType("Text" as never)[0]!);
    const { drawn } = await onEngine();
    await focus(drawn);
    for (const [row, label] of [
      [SLASH_ROWS[0], "Skill, /tidy"],
      [SLASH_ROWS[1], "Skill, /weather"],
      [SLASH_ROWS[2], "Command, /status"],
    ]) {
      await slash(drawn);
      await choose(drawn, row!);
      expect(chip(drawn)).toBe(label);
      expect(chipWords(drawn)).toBe(label!.split(", ")[0]);
      await press(one(drawn, "token-chip-remove"));
    }
  });

  it("choosing one makes it a chip, sent in front of the words as the desktop sends it, with the keyboard kept up", async () => {
    const { drawn, sent } = await onEngine({}, { turns: [[{ type: "say", pieces: ["Done."] }]] });
    await focus(drawn);
    await typeAt(drawn, "/ti");
    await waitFor(() => rows(drawn).length === 1);
    // A tap on a row chooses it; the field keeps the keyboard.
    expect(one(drawn, "composer-menu-list").props.keyboardShouldPersistTaps).toBe("always");
    input.focus.mockClear();
    await choose(drawn, SLASH_ROWS[0]!);
    expect(input.focus).toHaveBeenCalled();
    expect(open(drawn)).toBe(false);
    expect(field(drawn).props.value).toBe("");
    expect(chip(drawn)).toBe("Skill, /tidy");
    expect(native.announced).toContain("/tidy added");
    // Send shows for a chip alone; with words, the chip's text goes first.
    expect(all(drawn, "send")).toHaveLength(1);
    await typeAt(drawn, "for Saturday");
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    expect(sent()[0]!.text).toBe("/tidy for Saturday");
    expect(chip(drawn)).toBeNull();
  });

  it("says it is loading, says why it couldn't load with Try again, and says No matches", async () => {
    const { chat, drawn } = await onEngine();
    await focus(drawn);
    // The engine's answer waits, then the engine refuses the read: it names a bot it doesn't have.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "bot.commands") (frame.payload as { botId: string }).botId = "nobody";
    };
    chat.held.hold();
    await typeAt(drawn, "/");
    expect(textOf(one(drawn, "composer-menu-loading"))).toBe("Loading skills and commands…");
    await act(() => chat.held.release());
    await waitFor(() => all(drawn, "composer-menu-error").length === 1);
    expect(textOf(one(drawn, "composer-menu-error"))).toMatch(/^Couldn't load the list: /);
    chat.held.rewrite = null;
    await press(one(drawn, "composer-menu-retry"));
    await waitFor(() => rows(drawn).length > 0);
    expect(rows(drawn)).toEqual(SLASH_ROWS);
    await typeAt(drawn, "/zzz");
    expect(textOf(one(drawn, "composer-menu-empty"))).toBe("No matches");
  });

  it("#8857: says a typed name has no match only once the bot's files were searched, and why when they weren't", async () => {
    let search = Promise.withResolvers<unknown>();
    const { drawn } = await onEngine({
      refuse: (command) =>
        command.type === "readComposerMenu" && command.trigger === "@"
          ? ((command.query
              ? search.promise
              : Promise.resolve({ rows: [], partial: true })) as Promise<never>)
          : null,
    });
    const searched = () =>
      waitFor(() => menuReads(drawn).some((read) => "query" in read && read.query === "ledger"));
    const said = () => native.announced.join("|");
    await focus(drawn);
    await typeAt(drawn, "@");
    await flush();
    native.announced = [];
    await typeAt(drawn, "@ledger");
    // Typing hasn't rested, then the search is out.
    expect(all(drawn, "composer-menu-loading")).toHaveLength(1);
    await searched();
    expect(all(drawn, "composer-menu-empty")).toHaveLength(0);
    expect(said()).not.toContain("No matches");

    await act(async () => search.reject(new Error("No answer.")));
    await flush();
    expect(textOf(one(drawn, "composer-menu-error"))).toContain("No answer.");
    expect(said()).not.toContain("No matches");

    search = Promise.withResolvers();
    drawn.commands.length = 0;
    await press(one(drawn, "composer-menu-retry"));
    await searched();
    await act(async () => search.resolve({ rows: [], partial: true }));
    await flush();
    expect(textOf(one(drawn, "composer-menu-empty"))).toBe("No matches");
    expect(textOf(one(drawn, "composer-menu-partial"))).toContain("weren't searched");
    expect(said()).toContain("No matches. Some of the bot's files weren't searched");
  });

  it("drops a late answer for another bot's task or another engine", async () => {
    const { chat, client, drawn: first } = await onEngine();
    // Juniper's task, whose agent has reported nothing: its "/" lists nothing.
    const juniper = chat.me.client.state.bots.find((each) => each.name === "Juniper")!;
    const { key: hers } = await act(() =>
      chat.session.apply({
        type: "newTask",
        botId: juniper.id,
        label: "Rounds",
      }),
    );
    await until(() => linkedOn(chat.me.client, [hers]).length === 1);
    const task = (key: string) =>
      Object.values(chat.me.client.state.tasksByBot)
        .flat()
        .find((each) => each.key === key)!;
    // Otto's read is answered only once the test lets it go.
    const reads = () =>
      chat.me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "bot.commands");
    const ottoReads = () =>
      reads()
        .filter((frame) => (frame.payload as { botId: string }).botId === chat.botId)
        .map((frame) => frame.id);
    chat.me.hold.when = (frame) => ottoReads().includes(frame.id as string);
    await focus(first);
    await typeAt(first, "/");
    await waitFor(() => ottoReads().length === 1);
    // Another task, a chat of its own (the app draws one per task): its own read answers first,
    // then the first task's.
    act(() => first.renderer.unmount());
    let drawn = await draw(
      client,
      { task: task(hers), bot: juniper as typeof BOT, engine: true },
      first.drafts,
      chat.session,
      chat.files,
    );
    await focus(drawn);
    await typeAt(drawn, "/");
    await waitFor(() => reads().length === 2);
    // Her read's answer comes from the engine: in its own time, not in a fixed one.
    await waitFor(() => all(drawn, "composer-menu-empty").length === 1);
    expect(textOf(one(drawn, "composer-menu-empty"))).toBe("No matches");
    for (const each of chat.me.hold.frames.splice(0)) each.deliver();
    chat.me.hold.when = null;
    await flush();
    expect(rows(drawn)).toEqual([]);
    expect(textOf(one(drawn, "composer-menu-empty"))).toBe("No matches");
    act(() => drawn.renderer.unmount());
    // Another engine named at the same address, in the same chat: the menu closes, and opens
    // again with a read of its own once the chat's engine is back.
    const otto = chat.bot() as typeof BOT;
    drawn = await draw(
      client,
      { live: chat.key, bot: otto, engine: true },
      first.drafts,
      chat.session,
      chat.files,
    );
    await focus(drawn);
    await slash(drawn);
    await drawn.update({ live: chat.key, bot: otto, engine: true, state: elsewhere });
    await flush();
    expect(open(drawn)).toBe(false);
    await drawn.update({ live: chat.key, bot: otto, engine: true });
    await waitFor(() => rows(drawn).length > 0);
    expect(rows(drawn)).toEqual(SLASH_ROWS);
  });
});

describe("the list and the chip, on the phone, on the engine", () => {
  it("open no menu before the engine has named itself: no list or chip lands under a name it may not keep", async () => {
    // Drafts that never saw it named: the draft is kept for the connection, by its target.
    const { drawn } = await onEngine(
      { state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: null } }) },
      { drafts: () => createDrafts(memoryStorage()) },
    );
    await focus(drawn);
    await typeAt(drawn, "@");
    await flush();
    expect(open(drawn)).toBe(false);
    expect(menuReads(drawn)).toEqual([]);
  });

  it("sit on the composer above the keyboard: the list scrolls within a quarter of the window, its rows 44 points, wrapping at the largest text size", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.1, scale: 3 };
    const { drawn } = await onEngine();
    await focus(drawn);
    await slash(drawn);
    const [riding] = drawn.renderer.root.findAll(
      (node) =>
        (node.type as string) === "KeyboardStickyView" &&
        node.findAll((inside) => inside === field(drawn)).length > 0,
    );
    expect(riding!.findAll((node) => node.props.testID === "composer-menu").length).toBe(1);
    expect(one(drawn, "composer-menu-list").props.style).toEqual({
      maxHeight: menuMaxHeight(844),
    });
    expect(menuMaxHeight(844)).toBe(211);
    expect(all(drawn, "composer-menu-row")).toHaveLength(3);
    for (const row of all(drawn, "composer-menu-row")) {
      expect(row.props.style({ pressed: false }).minHeight).toBe(44);
      // Nothing in a row is cut to a line count but a bot's name: it wraps.
      expect(
        row.findAll(
          (node) => node.props.numberOfLines !== undefined && node.props.ellipsizeMode !== "middle",
        ),
      ).toEqual([]);
    }
  });

  it("leave the keyboard and the files attached their room: the list takes at most half of what is left, as the keyboard changes size while up (#2265)", async () => {
    native.keyboard = 336;
    const { drawn, mine } = await onEngine();
    await focus(drawn);
    await slash(drawn);
    const tallest = () => one(drawn, "composer-menu-list").props.style.maxHeight as number;
    // With the keyboard up and nothing else, a quarter of the window, as before.
    expect(tallest()).toBe(menuMaxHeight(844));
    // Files, 300 points with their line.
    await act(async () => {
      drawn.runtime.attached.add(mine(), [
        { uri: "file:///cache/a.txt", name: "a.txt", mimeType: "text/plain", bytes: 10 },
      ]);
    });
    await act(async () =>
      one(drawn, "attached").props.onLayout({ nativeEvent: { layout: { height: 300 } } }),
    );
    expect(tallest()).toBe((844 - 336 - 300) / 2);
    // A keyboard that changes size while up, as an iPhone Duo unfolding gives it: a frame change
    // and no show.
    const frame = (height: number) =>
      act(async () =>
        native.keyboardListeners.get("keyboardWillChangeFrame")!({ endCoordinates: { height } }),
      );
    await frame(260);
    expect(tallest()).toBe((844 - 260 - 300) / 2);
    // The keyboard put away: the room comes back, to a quarter of the window.
    await act(async () =>
      native.keyboardListeners.get("keyboardWillHide")!({ endCoordinates: { height: 0 } }),
    );
    expect(tallest()).toBe(menuMaxHeight(844));
    // A frame change while it is away raises nothing.
    await frame(336);
    expect(tallest()).toBe(menuMaxHeight(844));
  });

  it("VoiceOver hears how many match, and the chip is one element read with its tag, with Remove as its action", async () => {
    const { drawn } = await onEngine();
    await focus(drawn);
    await slash(drawn);
    expect(native.announced).toEqual(["3 matches"]);
    expect(one(drawn, "composer-menu-label").props.accessibilityLabel).toBe(
      "Skills and commands, 3 matches",
    );
    await typeAt(drawn, "/stat");
    await typeAt(drawn, "/zzz");
    expect(native.announced).toEqual(["3 matches", "1 match", "No matches"]);
    await typeAt(drawn, "/");
    await choose(drawn, SLASH_ROWS[2]!);
    const token = one(drawn, "token-chip");
    expect(token.props).toMatchObject({
      accessible: true,
      accessibilityLabel: "Command, /status",
      accessibilityActions: [{ name: "remove", label: "Remove /status" }],
    });
    await act(async () =>
      token.props.onAccessibilityAction({ nativeEvent: { actionName: "remove" } }),
    );
    expect(chip(drawn)).toBeNull();
    expect(native.announced.at(-1)).toBe("status removed");
    // Backspace at the start of the words takes it away too, as on the desktop.
    await typeAt(drawn, "/");
    await choose(drawn, SLASH_ROWS[2]!);
    await typeAt(drawn, "now", 0);
    await act(async () => field(drawn).props.onKeyPress({ nativeEvent: { key: "Backspace" } }));
    expect(chip(drawn)).toBeNull();
    expect(field(drawn).props.value).toBe("now");
  });
});

describe("a chip in the draft on the engine (F-073)", () => {
  it("F-073: stays with its words per task and engine, across leaving the chat and a launch", async () => {
    const storage = memoryStorage();
    const {
      chat,
      client,
      drawn: first,
      backups,
    } = await onEngine({}, { drafts: (chat) => createDrafts(storage, chat.me.client.store) });
    const bot = chat.bot() as typeof BOT;
    const task = (key: string) =>
      chat.me.client.state.tasksByBot[chat.botId]!.find((each) => each.key === key)!;
    let drafts = first.drafts;
    await focus(first);
    await slash(first);
    await choose(first, SLASH_ROWS[1]!);
    await typeAt(first, "for Boston");
    act(() => first.renderer.unmount());
    let drawn = await draw(
      client,
      { task: task(backups), bot, engine: true },
      drafts,
      chat.session,
      chat.files,
    );
    expect(chip(drawn)).toBeNull();
    act(() => drawn.renderer.unmount());
    drawn = await draw(
      client,
      { live: chat.key, bot, engine: true, state: elsewhere },
      drafts,
      chat.session,
      chat.files,
    );
    expect(chip(drawn)).toBeNull();
    act(() => drawn.renderer.unmount());
    drawn = await draw(
      client,
      { live: chat.key, bot, engine: true },
      drafts,
      chat.session,
      chat.files,
    );
    expect(chip(drawn)).toBe("Skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
    act(() => drawn.renderer.unmount());
    // A launch: a new app over the same store.
    await sleep(10);
    drafts = createDrafts(storage, chat.me.client.store);
    await drafts.ready;
    drawn = await draw(
      client,
      { live: chat.key, bot, engine: true },
      drafts,
      chat.session,
      chat.files,
    );
    expect(chip(drawn)).toBe("Skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
  });

  it("F-073: comes back with its words when the send is refused, a chip chosen meanwhile after them as its text", async () => {
    const { drawn, sent } = await onEngine({
      refuse: (command) =>
        command.type === "sendMessage" ? Promise.reject(new Error("Refused here.")) : null,
    });
    await focus(drawn);
    await slash(drawn);
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "for Boston");
    await press(one(drawn, "send"));
    await flush();
    expect(chip(drawn)).toBe("Skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
    expect(textOf(one(drawn, "composer-notice"))).toContain("Refused here.");
    expect(sent()).toEqual([]);
    expect(
      returnedDraft({ text: "later", chip: STATUS }, [{ words: "for Boston", chip: WEATHER }]),
    ).toEqual({ text: "for Boston\n/status later", chip: WEATHER });
    // With no chip of its own, the one chosen meanwhile still goes after it, as text.
    expect(returnedDraft({ text: "", chip: STATUS }, [{ words: "hi", chip: null }])).toEqual({
      text: "hi\n/status",
      chip: null,
    });
    // Several, oldest first: only the first keeps its chip.
    expect(
      returnedDraft({ text: "", chip: null }, [
        { words: "", chip: WEATHER },
        { words: "now", chip: STATUS },
      ]),
    ).toEqual({ text: "/status now", chip: WEATHER });
  });

  it("F-073: goes with files, and during a run into it as a steer", async () => {
    const clock = gated();
    const { chat, drawn, mine, sent } = await onEngine(
      {},
      {
        turns: [[PAUSE, { type: "heed", saying: "Heard: " }]],
        agent: { clock: clock.clock, capabilities: { canSteer: true } },
      },
    );
    await typeAt(drawn, "Start");
    await press(one(drawn, "send"));
    await waitFor(
      () => chat.me.client.state.transcripts[chat.key]!.runs.at(-1)?.state === "running",
    );
    await clock.next();
    act(() => {
      drawn.drafts.setChip(mine(), WEATHER);
      drawn.runtime.attached.add(mine(), [
        { name: "notes.txt", mimeType: "text/plain", bytes: 0, uri: "file:///notes.txt" },
      ]);
    });
    await typeAt(drawn, "now");
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 2);
    expect(sent().map((each) => each.text)).toEqual(["Start", "/weather now"]);
    expect(sent()[1]!.files).toHaveLength(1);
    // The engine gave it to the running turn.
    const messages = () => chat.me.client.record(chat.key)?.messages ?? [];
    await waitFor(() => messages().some((each) => each.text === "/weather now"));
    expect(messages().find((each) => each.text === "/weather now")).toMatchObject({
      status: "steered",
      files: [{ name: "notes.txt" }],
    });
  });

  it("F-073: with Stop now typed behind it during a run, goes as the chip's message, and the run goes on, as on the desktop", async () => {
    const clock = gated();
    const { chat, drawn, mine, sent } = await onEngine(
      {},
      { turns: [[PAUSE, { type: "say", pieces: ["Done."] }]], agent: { clock: clock.clock } },
    );
    await typeAt(drawn, "Start");
    await press(one(drawn, "send"));
    await waitFor(
      () => chat.me.client.state.transcripts[chat.key]!.runs.at(-1)?.state === "running",
    );
    act(() => drawn.drafts.setChip(mine(), WEATHER));
    await typeAt(drawn, "Stop now");
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 2);
    expect(sent().map((each) => each.text)).toEqual(["Start", "/weather Stop now"]);
    expect(chat.sent("turn.stop")).toEqual([]);
    expect(
      chat.me.client.state.transcripts[chat.key]!.runs.some((run) => run.state === "running"),
    ).toBe(true);
    expect(chip(drawn)).toBeNull();
  });

  /** Writes to the store, each as the drafts it kept: none when it deleted them. */
  function recording() {
    const storage = memoryStorage();
    const writes: Array<Record<string, unknown>> = [];
    const store: typeof storage = {
      ...storage,
      set: (key, value) => {
        writes.push(JSON.parse(value) as Record<string, unknown>);
        return storage.set(key, value);
      },
      delete: (key) => {
        writes.push({});
        return storage.delete(key);
      },
    };
    return { store, writes };
  }

  it("F-073: refused, its send comes back first in the field with its own chip, a chip chosen meanwhile after it as its text, all in the store change that stops holding it", async () => {
    const { store, writes } = recording();
    // Replacing send after mount would close the session on Chat's next render.
    const refusal = deferred<never>();
    let refuse = true;
    const { drawn, mine, sent } = await onEngine(
      {
        refuse: (command) => {
          if (command.type !== "sendMessage" || !refuse) return null;
          refuse = false;
          return refusal.promise;
        },
      },
      {
        turns: [[{ type: "say", pieces: ["Done."] }]],
        drafts: async (chat) => {
          const drafts = createDrafts(store, chat.me.client.store);
          await drafts.ready;
          return drafts;
        },
      },
    );
    await focus(drawn);
    await slash(drawn);
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "for Boston");
    await press(one(drawn, "send"));
    // While it is on its way, /status is chosen and more is typed.
    await slash(drawn);
    await choose(drawn, SLASH_ROWS[2]!);
    await typeAt(drawn, "later");
    await flush();
    writes.length = 0;
    await act(async () => refusal.reject(new Error("Refused here.")));
    await flush();
    expect(writes[0]).toMatchObject({
      drafts: { [mine()]: "for Boston\n/status later" },
      chips: { [mine()]: { insert: "/weather" } },
      held: [],
    });
    expect(chip(drawn)).toBe("Skill, /weather");
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    expect(sent()[0]!.text).toBe("/weather for Boston\n/status later");
  });

  it("F-073: held when iOS ended the app, its send comes back on the next launch with its own chip, a chip chosen meanwhile after it as its text", async () => {
    const { drawn, sent } = await onEngine(
      {},
      {
        turns: [[{ type: "say", pieces: ["Done."] }]],
        drafts: async (chat) => {
          const storage = memoryStorage();
          const key = draftKey(chat.me.client.state.connection, chat.key);
          const before = createDrafts(storage);
          await before.ready;
          before.hold(key, "for Boston", undefined, 0, WEATHER);
          before.set(key, "", STATUS);
          await sleep(10);
          const drafts = createDrafts(storage, chat.me.client.store);
          await drafts.ready;
          return drafts;
        },
      },
    );
    expect(chip(drawn)).toBe("Skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston\n/status");
    await press(one(drawn, "send"));
    await waitFor(() => sent().length === 1);
    expect(sent()[0]!.text).toBe("/weather for Boston\n/status");
  });

  it("F-073: is chosen in the store change that takes its trigger out of the words", async () => {
    const { store, writes } = recording();
    const { drawn, mine } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const drafts = createDrafts(store, chat.me.client.store);
          await drafts.ready;
          return drafts;
        },
      },
    );
    await focus(drawn);
    await typeAt(drawn, "/wea");
    await waitFor(() => rows(drawn).length === 1);
    writes.length = 0;
    await choose(drawn, SLASH_ROWS[1]!);
    expect(writes[0]).toMatchObject({ chips: { [mine()]: { insert: "/weather" } } });
    // The draft is the chip alone, kept in its place with no words.
    expect(writes[0]!.drafts).toEqual({ [mine()]: "" });
  });
});

describe("#5864: Message taken back, on the engine", () => {
  it("#5864: with no reason, draws its title alone, on a send and on Start as new task", async () => {
    const { drawn } = await onEngine({
      refuse: (command) =>
        command.type === "sendMessage" || command.type === "createTask"
          ? Promise.reject(Object.assign(new Error(""), { kind: "send-taken-back" }))
          : null,
    });
    const lines = () =>
      one(drawn, "composer-notice")
        .findAll((node) => node.type === ("Text" as never))
        .map(textOf);
    await focus(drawn);
    await typeAt(drawn, "Check the disk");
    await press(one(drawn, "send"));
    await drawn.answered();
    expect(lines()).toEqual(["Message taken back."]);
    expect(field(drawn).props.value).toBe("Check the disk");
    await act(async () => one(drawn, "send").props.onLongPress({ nativeEvent: {} }));
    const sheet = native.sheets.at(-1)!;
    await act(async () => sheet.choose(sheet.options.options.indexOf("Start as new task")));
    await drawn.answered();
    expect(drawn.commands.filter((each) => each.type === "createTask")).toHaveLength(1);
    expect(lines()).toEqual(["Message taken back."]);
  });
});

describe("a credential this device holds, on the engine", () => {
  const redact = (text: string) => text.split("held-credential").join("•••");

  it("is not shown or said in a row or the chip chosen from it: rows are scrubbed before they are matched, and one that would insert it is left out", async () => {
    const { drawn, mine } = await onEngine(
      { redact },
      {
        commands: [
          STATUS_COMMAND,
          WEATHER_SKILL,
          { name: "tide", kind: "skill", description: "Reads held-credential." },
          // On the engine a row inserts its name: these would put it in the words.
          { name: "tide-held-credential", kind: "skill", description: "Its own." },
          { name: "held-credential", kind: "command", description: "Carries it." },
        ],
      },
    );
    await focus(drawn);
    await slash(drawn);
    expect(rows(drawn)).toEqual([
      "/weather, Get the weather.",
      "/tide, Reads •••.",
      "/status, Show status.",
    ]);
    expect(textOf(one(drawn, "composer-menu"))).not.toContain("held");
    // Typed, it matches nothing.
    await typeAt(drawn, "/held");
    expect(all(drawn, "composer-menu-empty")).toHaveLength(1);
    await typeAt(drawn, "/");
    await choose(drawn, "/tide, Reads •••.");
    expect(chip(drawn)).toBe("Skill, /tide");
    expect(native.announced).toContain("/tide added");
    expect(drawn.drafts.chip(mine())).toMatchObject({ name: "tide", description: "Reads •••." });
  });

  it("is not shown or said in a chip kept from before it was known", async () => {
    const { drawn } = await onEngine(
      { redact },
      {
        drafts: async (chat) => {
          const key = draftKey(chat.me.client.state.connection, chat.key);
          const kept = { kind: "command", name: "held-credential", insert: "/held-credential" };
          const drafts = createDrafts(
            memoryStorage({ drafts: JSON.stringify({ drafts: {}, chips: { [key]: kept } }) }),
            chat.me.client.store,
          );
          await drafts.ready;
          return drafts;
        },
      },
    );
    const token = one(drawn, "token-chip");
    expect(token.props.accessibilityLabel).toBe("Command, /•••");
    expect(token.props.accessibilityActions).toEqual([{ name: "remove", label: "Remove /•••" }]);
    expect(textOf(token)).not.toContain("held");
    await act(async () =>
      token.props.onAccessibilityAction({ nativeEvent: { actionName: "remove" } }),
    );
    expect(native.announced.at(-1)).toBe("••• removed");
  });
});

describe("the menu closes, on the engine", () => {
  it('on "+", and while the connection is on another engine than the one the chat was opened on', async () => {
    const { drawn, chat } = await onEngine(
      {},
      {
        drafts: async (chat) => {
          const drafts = createDrafts(memoryStorage(), chat.me.client.store);
          await drafts.ready;
          drafts.set(draftKey(elsewhere(chat.me.client.state).connection, chat.key), "@J");
          return drafts;
        },
      },
    );
    const bot = chat.bot() as typeof BOT;
    await focus(drawn);
    await typeAt(drawn, "@J");
    await waitFor(() => open(drawn));
    await act(async () =>
      one(drawn, "attach").props.onChoose({ nativeEvent: { id: "attach:photos", offer: 0 } }),
    );
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "@J");
    await waitFor(() => open(drawn));
    await drawn.update({ live: chat.key, bot, engine: true, state: elsewhere });
    await flush();
    expect(open(drawn)).toBe(false);
  });
});

describe('the "@" menu on iPhone, on the engine (F-070)', () => {
  it("lists the engine's other bots, and puts the name where it was typed, the caret after it", async () => {
    const { drawn } = await onEngine();
    await focus(drawn);
    await typeAt(drawn, "ask @ and @ later", 5);
    await waitFor(() => rows(drawn).length > 0);
    expect(rows(drawn)).toContain("@Juniper, Bot");
    input.setSelection.mockClear();
    await choose(drawn, "@Juniper, Bot");
    expect(field(drawn).props.value).toBe("ask @Juniper and @ later");
    expect(input.setSelection).toHaveBeenCalledWith(13, 13);
    expect(chip(drawn)).toBeNull();
  });

  it("closes on deleting the @, on a tap outside, on blur, on sending and with the chat, and opens again with the next typing", async () => {
    const { drawn } = await onEngine();
    await focus(drawn);
    await typeAt(drawn, "@");
    await waitFor(() => open(drawn));
    await typeAt(drawn, "");
    expect(open(drawn)).toBe(false);
    // A tap anywhere above the composer.
    await typeAt(drawn, "@");
    const above = drawn.renderer.root.find(
      (node) => typeof node.type === "string" && typeof node.props.onTouchStart === "function",
    );
    await act(async () => above.props.onTouchStart());
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "@J");
    await waitFor(() => open(drawn));
    await act(async () => field(drawn).props.onBlur());
    expect(open(drawn)).toBe(false);
    await focus(drawn);
    expect(open(drawn)).toBe(true);
    await press(one(drawn, "send"));
    expect(open(drawn)).toBe(false);
    // Leaving the chat: a read still on its way lands nowhere.
    await typeAt(drawn, "@");
    act(() => drawn.renderer.unmount());
    await sleep(20);
  });
});

describe("a new task's composer on the engine", () => {
  it("rides the keyboard as a task's composer does (#2060)", async () => {
    const { drawn } = await onEngine({ newTask: true });
    const padding = drawn.renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === field(drawn))).toHaveLength(1);
  });

  it('has "@" as a task\'s does, and not "/", which lists a task\'s own; its first message carries the mention', async () => {
    const { chat, drawn } = await onEngine({ newTask: true });
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "@");
    await waitFor(() => rows(drawn).length > 0);
    expect(menuReads(drawn)).toEqual([{ type: "readComposerMenu", key: null, trigger: "@" }]);
    await choose(drawn, "@Juniper, Bot");
    expect(field(drawn).props.value).toBe("@Juniper ");
    await typeAt(drawn, "@Juniper check the disk");
    await press(one(drawn, "send"));
    const created = () =>
      (chat.sent("task.create") as Array<{ text?: string }>).flatMap((each) =>
        each.text ? [each.text] : [],
      );
    const sentText = () => [
      ...created(),
      ...(chat.sent("message.send") as Array<{ text: string }>)
        .map((each) => each.text)
        .filter((text) => text !== "Hi"),
    ];
    await waitFor(() => sentText().length === 1);
    expect(sentText()).toEqual(["@Juniper check the disk"]);
  });
});
