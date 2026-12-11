// The composer's "/" and "@" menus on iPhone (#54; F-071, F-070), rendered: the real chat, new
// task and composer over the real core client and bridge session, against the in-memory gateway
// core's own tests use, as composer.test.ts draws them. The tests find a control as VoiceOver
// does, by its role and name, or by its test id as the Simulator checks do.

import {
  createBridgeSession,
  MAX_INSERT_CHARS,
  sendFrameBytes,
  taskLinkMarkdown,
  THREAD_LINK_WORDS,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type MenuRow,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  grantingGateway,
  identifiedGateway,
  KEY,
  openTask,
  sentTexts,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { TASK_COMMAND_REFUSED } from "../../../packages/ui/src/menu-rows.ts";
import { AttachmentStore } from "@clawtrate/core";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts, draftKey, MAX_DRAFTS, returnedDraft, type Drafts } from "../src/drafts.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { homeThreadList } from "../src/lists.ts";
import { menuMaxHeight, shownRows } from "../src/presentation/composer-menus.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { TASK_LINKS_OFFLINE } from "../src/components/Composer.tsx";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { ThreadLinksContext } from "../src/thread-links.ts";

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
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

// The gateway's answers, in the shapes core's tests read (packages/core/test/composer-menus.test.ts).
const moon = {
  skillId: "e65dd9b1",
  revision: "0123456789abcdef",
  slug: "moon-phase",
  name: "s_moon_phas_e65dd9b1",
  ownerProfileId: "gateway-owner",
  enabled: true,
};
const library = (selections: unknown[], attachable: unknown[] = []) => ({
  profileId: "gateway-owner",
  session: { selections, attachable },
});
const tide = {
  skillId: "5ace502a",
  revision: "fedcba9876543210",
  slug: "tide-table",
  name: "s_tide_tabl_5ace502a",
  description: "Use when someone asks when the tide turns.",
  ownerProfileId: "gateway-owner",
  enabled: true,
};
function lists(gateway: FakeGateway) {
  gateway.handlers["skills.status"] = () => ({
    skills: [
      { name: "weather", description: "Get the weather.", userInvocable: true, eligible: true },
    ],
  });
  gateway.handlers["chat.metadata"] = () => ({
    commands: [
      { name: "status", textAliases: ["/status", "/s"], description: "Show status." },
      { name: "weather", textAliases: ["/weather"], description: "Run weather." },
    ],
  });
  gateway.handlers["skills.library.list"] = () => library([tide]);
  gateway.handlers["cron.list"] = () => ({
    jobs: [
      { displayName: "Heartbeat (main)", payload: { kind: "heartbeat" } },
      { displayName: "Morning disk check", payload: { kind: "agentTurn" } },
    ],
  });
}
const SLASH_ROWS = [
  "tide-table, Your skill, Use when someone asks when the tide turns.",
  "/weather, Bot skill, Get the weather.",
  "/status, Command, Show status.",
];

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.keyboard = 0;
  native.sheets = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  return () => vi.unstubAllGlobals();
});

const input = { focus: vi.fn(), setSelection: vi.fn() };
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };

type Screen = {
  task?: Task;
  newTask?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
  refuse?: (command: BridgeCommand) => Error | null;
  /** The host's redactor (`Secrets.redact`): none by default. */
  redact?: (text: string) => string;
  /** The app runs on an engine (`Runtime.engine`). */
  engine?: boolean;
  /** The task's bot, `BOT` unless named. */
  bot?: typeof BOT;
};
type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  runtime: Runtime;
  update: (screen: Screen) => Promise<void>;
};

async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  drafts: Drafts = createDrafts(memoryStorage(), client.store),
): Promise<Drawn> {
  // One store for files, as the app's runtime has: the composer reads into it, the send takes from it.
  const attachments = new AttachmentStore({ newId: () => "file-id" });
  const session = createBridgeSession(client, { attachments });
  const commands: BridgeCommand[] = [];
  let refuse = screen.refuse;
  const runtime = {
    ...(screen.engine && { engine: true }),
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = refuse?.(command);
      return refused ? Promise.reject(refused) : session.apply(command);
    },
    redact: screen.redact ?? ((text: string) => text),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    attached: createAttached(attachments, { read: async () => "", remove: () => {} }),
  } as unknown as Runtime;
  function Live({ task, newTask, state: shape, bot = BOT }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    const body = newTask
      ? createElement(NewTask, { state, bot, onBack: () => {}, onCreated: () => {} })
      : createElement(Chat, {
          state,
          bot,
          task: task ?? TASK,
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
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), {
      createNodeMock: (element) =>
        element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null,
    });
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

describe("F-649: task keys in the iPhone composer", () => {
  const identity = "f".repeat(64);
  const trip = { ...OTHER, key: "agent:otto:trip", title: "Travel plans" };
  const backupRow = "Backups, Task, Otto";
  const tripRow = "Travel plans, Task, Otto";

  async function taskPicker(screen: Screen = {}) {
    const gateway = identifiedGateway(identity);
    const tasks = new Map(
      [TASK, OTHER, trip].map((task) => [
        task.key,
        { key: task.key, label: task.title, agentId: task.botId, updatedAt: 10 },
      ]),
    );
    const listed = () => ({ sessions: [...tasks.values()], hasMore: false });
    gateway.handlers["agents.list"] = () => ({ agents: [{ id: BOT.id, name: BOT.name }] });
    gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: listed() });
    gateway.handlers["sessions.list"] = listed;
    gateway.handlers["sessions.describe"] = (params) => ({
      session: tasks.get((params as { key: string }).key) ?? null,
    });
    lists(gateway);
    let made = 0;
    gateway.handlers["sessions.create"] = () => ({
      ok: true,
      key: `agent:otto:fresh-${++made}`,
      sessionId: `s-${made}`,
    });
    const { client } = await openTask({ gateway });
    const store = memoryStorage();
    const drawn = await draw(client, screen, createDrafts(store, client.store));
    await focus(drawn);
    return {
      drawn,
      client,
      gateway,
      store,
      key: draftKey(client.state.connection, KEY),
      remove: (key: string) => {
        tasks.delete(key);
        gateway.emit("sessions.changed", { sessionKey: key, agentId: BOT.id, reason: "deleted" });
      },
    };
  }

  it("adds only listed keys, matches titles, and draws a lost key from the current list", async () => {
    const { drawn, client, key, remove } = await taskPicker();
    await typeAt(drawn, "@trip");
    await flush();
    expect(rows(drawn)).toEqual([]);
    await typeAt(drawn, "See @Back");
    await choose(drawn, backupRow);
    expect(field(drawn).props.value).toBe("See ");
    expect(drawn.drafts.taskKeys(key)).toEqual([OTHER.key]);
    expect(one(drawn, "composer-task-remove").props.accessibilityLabel).toBe(
      "Remove task, Backups",
    );
    await typeAt(drawn, "See @Travel");
    await flush();
    const stale = all(drawn, "composer-menu-row").find(
      (node) => node.props.accessibilityLabel === tripRow,
    )!;
    const pickStale = stale.props.onPress;
    await act(async () => {
      remove(trip.key);
      await until(() => !client.linkTasks([trip.key]).length);
      pickStale({ nativeEvent: {} });
    });
    expect(drawn.drafts.taskKeys(key)).toEqual([OTHER.key]);
    await act(async () => {
      remove(OTHER.key);
      await until(() => !client.linkTasks([OTHER.key]).length);
    });
    expect(textOf(one(drawn, "composer-task-chip"))).toBe(THREAD_LINK_WORDS.gone);
    expect(
      one(drawn, "composer-task-chip").findAll((node) => String(node.type) === "Avatar"),
    ).toHaveLength(0);
    await press(one(drawn, "composer-task-remove"));
    expect(drawn.drafts.taskKeys(key)).toEqual([]);
    client.stop();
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
    await flush();
  };

  it("names the chips' tasks on a send and on Start as new task, and only with chips", async () => {
    const { drawn, client } = await taskPicker();
    const linkBackups = async (words: string) => {
      await typeAt(drawn, "@Back");
      await flush();
      await choose(drawn, backupRow);
      await typeAt(drawn, words);
      await flush();
    };
    await typeAt(drawn, "Plain words");
    await press(one(drawn, "send"));
    await flush();
    await linkBackups("Read this");
    await press(one(drawn, "send"));
    await flush();
    expect(linkKeysOf(drawn, "sendMessage")).toEqual(["none", [OTHER.key]]);

    await typeAt(drawn, "A fresh start");
    await fromSendSheet(drawn, "Start as new task");
    await linkBackups("A fresh start with this");
    await fromSendSheet(drawn, "Start as new task");
    expect(linkKeysOf(drawn, "createTask")).toEqual(["none", [OTHER.key]]);
    client.stop();
  });

  it("names the chips' tasks on a new task's first message, and only with chips", async () => {
    const { drawn, client } = await taskPicker({ newTask: true });
    await typeAt(drawn, "Plain words");
    await press(one(drawn, "send"));
    await flush();
    await typeAt(drawn, "@Back");
    await flush();
    await choose(drawn, backupRow);
    await typeAt(drawn, "Read this");
    await flush();
    await press(one(drawn, "send"));
    await flush();
    expect(linkKeysOf(drawn, "createTask")).toEqual(["none", [OTHER.key]]);
    client.stop();
  });

  it("brings the matching row into view when the mention heading wraps at AX5", async () => {
    native.window = { ...native.window, fontScale: 3.1 };
    const { drawn, client } = await taskPicker();
    await typeAt(drawn, "@");
    await flush();
    await act(async () =>
      one(drawn, "composer-menu-label").props.onLayout({
        nativeEvent: { layout: { height: 185 } },
      }),
    );
    scroll.scrollTo.mockClear();
    await typeAt(drawn, "@Back");
    expect(rows(drawn)).toEqual([backupRow]);
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({ y: 185, animated: false });
    await typeAt(drawn, "@");
    expect(scroll.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
    client.stop();
  });

  it("keeps only the keys across launches and clears only the keys actually sent", async () => {
    const { drawn, client, gateway, store, key, remove } = await taskPicker();
    for (const [query, row] of [
      ["@Travel", tripRow],
      ["@Back", backupRow],
    ] as const) {
      await typeAt(drawn, query);
      await flush();
      await choose(drawn, row);
    }
    await typeAt(drawn, "Consult these");
    await flush();
    const restored = createDrafts(store);
    await restored.ready;
    expect(restored.get(key)).toBe("Consult these");
    expect(restored.taskKeys(key)).toEqual([trip.key, OTHER.key]);
    expect(JSON.stringify([...store.data.values()])).not.toContain(OTHER.title);
    await act(async () => {
      remove(trip.key);
      await until(() => !client.linkTasks([trip.key]).length);
    });
    await press(one(drawn, "send"));
    await flush();
    expect(sentTexts(gateway)).toEqual([`Consult these\n\n${taskLinkMarkdown(OTHER, identity)}`]);
    expect(drawn.drafts.taskKeys(key)).toEqual([trip.key]);
    expect(textOf(one(drawn, "composer-task-chip"))).toBe(THREAD_LINK_WORDS.gone);
    client.stop();
  });

  it("keeps words and tasks together offline instead of sending the words alone", async () => {
    const { drawn, client, gateway, key } = await taskPicker();
    await typeAt(drawn, "@Back");
    await flush();
    await choose(drawn, backupRow);
    await typeAt(drawn, "Read this task");
    await flush();
    gateway.refuseConnections = true;
    gateway.dropAll();
    await act(async () => {
      await until(() => client.state.connection.status !== "connected");
    });
    await press(one(drawn, "send"));
    await flush();
    expect(textOf(one(drawn, "composer-notice"))).toContain(TASK_LINKS_OFFLINE);
    expect(drawn.drafts.get(key)).toBe("Read this task");
    expect(drawn.drafts.taskKeys(key)).toEqual([OTHER.key]);
    expect(client.state.transcripts[KEY]?.outbox ?? []).toHaveLength(0);
    client.stop();
  });

  it("refuses a chosen or typed gateway command with tasks attached", async () => {
    const { drawn, client, gateway, key } = await taskPicker();
    await typeAt(drawn, "@Back");
    await flush();
    await choose(drawn, backupRow);
    // Arguments close the slash menu, so Send checks this alias with the gateway.
    await typeAt(drawn, "/s details");
    await press(one(drawn, "send"));
    await flush();
    expect(textOf(one(drawn, "composer-notice"))).toContain(TASK_COMMAND_REFUSED);
    expect(sentTexts(gateway)).toEqual([]);
    const metadata = gateway.handlers["chat.metadata"]!;
    gateway.handlers["chat.metadata"] = () => {
      throw new Error("Metadata unavailable.");
    };
    await typeAt(drawn, "/");
    await flush();
    expect(rows(drawn)).toContain(SLASH_ROWS[0]);
    expect(rows(drawn)).not.toContain(SLASH_ROWS[2]);
    await typeAt(drawn, "/status");
    const reads = menuReads(drawn).length;
    await press(one(drawn, "send"));
    await flush();
    expect(menuReads(drawn)).toHaveLength(reads + 1);
    expect(textOf(one(drawn, "composer-notice"))).toContain(TASK_COMMAND_REFUSED);
    expect(field(drawn).props.value).toBe("/status");
    expect(sentTexts(gateway)).toEqual([]);
    gateway.handlers["chat.metadata"] = metadata;
    await typeAt(drawn, "/stat");
    await flush();
    await choose(drawn, SLASH_ROWS[2]!);
    expect(textOf(one(drawn, "task-command-refusal"))).toBe(TASK_COMMAND_REFUSED);
    expect(one(drawn, "send").props.disabled).toBe(true);
    expect(drawn.drafts.taskKeys(key)).toEqual([OTHER.key]);
    client.stop();
  });

  it("counts the task link in the size preview for a message with a file", async () => {
    const { drawn, client, key } = await taskPicker();
    const file = { name: "notes.txt", mimeType: "text/plain", bytes: 80, uri: "file:///notes.txt" };
    const words = "Read it";
    const payloadBytes = sendFrameBytes({
      sessionKey: KEY,
      text: words,
      idempotencyKey: "x".repeat(36),
      queueMode: "followup",
      replyToId: null,
      files: [{ fileName: file.name, mimeType: file.mimeType, bytes: file.bytes }],
    });
    await drawn.update({
      state: (state) => ({
        ...state,
        connection: {
          ...state.connection,
          sendLimits: { ...state.connection.sendLimits!, payloadBytes },
        },
      }),
    });
    await act(async () => {
      drawn.runtime.attached.add(key, [file]);
    });
    await focus(drawn);
    await typeAt(drawn, words);
    expect(one(drawn, "send").props.disabled).toBe(false);
    await typeAt(drawn, `${words} @Back`);
    await choose(drawn, backupRow);
    expect(field(drawn).props.value.trim()).toBe(words);
    expect(one(drawn, "send").props.disabled).toBe(true);
    expect(all(drawn, "attached-note")).toHaveLength(1);
    await press(one(drawn, "composer-task-remove"));
    expect(one(drawn, "send").props.disabled).toBe(false);
    expect(drawn.runtime.attached.get(key)).toHaveLength(1);
    client.stop();
  });
});

describe('the "/" menu on iPhone (F-071)', () => {
  it("at the start of a task's message lists its skills and commands from core's read, tagged as on the desktop and filtered as typed; elsewhere, or with a chip, it doesn't open", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    expect(rows(drawn)).toEqual(SLASH_ROWS);
    expect(menuReads(drawn)).toEqual([{ type: "readComposerMenu", key: KEY, trigger: "/" }]);
    // Typing filters the one read.
    await typeAt(drawn, "/wea");
    expect(rows(drawn)).toEqual(["/weather, Bot skill, Get the weather."]);
    expect(gateway.calls("skills.status")).toHaveLength(1);
    await typeAt(drawn, "look /wea");
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "/wea");
    await flush();
    await choose(drawn, "/weather, Bot skill, Get the weather.");
    expect(chip(drawn)).toBe("Bot skill, /weather");
    // One chip per message: a second "/" opens nothing.
    await typeAt(drawn, "/");
    await flush();
    expect(open(drawn)).toBe(false);
    client.stop();
  });

  it("F-071: choosing a personal skill saved later attaches it, Undo removes only that selection, and Send uses the confirmed command", async () => {
    const { client, gateway } = await openTask({ client: PHONE_CLIENT });
    lists(gateway);
    const team = {
      ...tide,
      skillId: "team",
      name: "s_team",
      slug: "team-tide",
      ownerProfileId: "another",
    };
    const existing = [tide, team];
    const confirmed = { ...moon, name: "s_moon_confirmed" };
    let selected: Array<typeof moon> = [...existing];
    gateway.handlers["skills.library.list"] = () =>
      library(selected, selected.includes(confirmed) ? [] : [moon]);
    gateway.handlers["skills.library.activate"] = (params) => {
      const { action, skillId, revision } = params as {
        action: string;
        skillId: string;
        revision?: string;
      };
      expect(skillId).toBe(moon.skillId);
      if (action === "attach") {
        expect(revision).toBe(moon.revision);
        selected = [...selected, confirmed];
      } else selected = selected.filter((s) => s.skillId !== skillId);
      return { selections: selected };
    };
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    const label = "moon-phase, Your skill";
    expect(rows(drawn)).toEqual([
      SLASH_ROWS[0],
      "team-tide, Team skill, " + tide.description,
      label,
      ...SLASH_ROWS.slice(1),
    ]);
    await choose(drawn, label);
    await flush();
    expect(chip(drawn)).toBe("Your skill, moon-phase");
    expect(textOf(one(drawn, "skill-line"))).toBe("Attached moon-phase to this task.");
    expect(selected).toEqual([...existing, confirmed]);
    // Removing the chip leaves the skill on the task. Undo keeps a different chip and its words.
    await press(one(drawn, "token-chip-remove"));
    expect(gateway.calls("skills.library.activate")).toHaveLength(1);
    await typeAt(drawn, "/stat");
    await flush();
    await choose(drawn, SLASH_ROWS[2]!);
    await typeAt(drawn, "for tonight");
    await press(one(drawn, "skill-undo"));
    await flush();
    expect(selected).toEqual(existing);
    expect(textOf(one(drawn, "skill-line"))).toBe("Detached moon-phase from this task.");
    expect(chip(drawn)).toBe("Command, /status");
    expect(field(drawn).props.value).toBe("for tonight");
    await press(one(drawn, "token-chip-remove"));
    await typeAt(drawn, "/moon");
    await flush();
    await choose(drawn, label);
    await flush();
    await typeAt(drawn, "for tonight");
    await press(one(drawn, "send"));
    await act(() => until(() => sentTexts(gateway).length === 1));
    expect(sentTexts(gateway)).toEqual(["/skill s_moon_confirmed for tonight"]);
    expect(selected).toEqual([...existing, confirmed]);
    client.stop();
  });

  it("F-071: a read-only phone receives only selected skills and never starts an attachment or scope request", async () => {
    const { client, gateway } = await openTask({ client: PHONE_CLIENT, held: ["operator.read"] });
    lists(gateway);
    gateway.handlers["skills.library.list"] = () => library([tide], [moon]);
    const drawn = await draw(client);
    expect(all(drawn, "composer-field")).toEqual([]);
    expect((await client.readComposerMenu(KEY, "/")).filter((row) => row.attach)).toEqual([]);
    expect(gateway.calls("skills.library.activate")).toEqual([]);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("on the engine offers no library skill to attach, and a gateway still does", async () => {
    for (const engine of [false, true]) {
      const { client, gateway } = await openTask({ client: PHONE_CLIENT });
      lists(gateway);
      gateway.handlers["skills.library.list"] = () => library([tide], [moon]);
      const drawn = await draw(client, { engine });
      await focus(drawn);
      await typeAt(drawn, "/");
      await flush();
      expect(rows(drawn).includes("moon-phase, Your skill")).toBe(!engine);
      expect(rows(drawn)).toContain(SLASH_ROWS[0]);
      if (engine)
        expect(drawn.commands.map(({ type }) => type)).not.toContain("attachLibrarySkill");
      client.stop();
    }
  });

  // The engine's "/" rows (`slashRows`): the bot's own skills first, then the agent's, each saying whose.
  const ENGINE_ROWS: MenuRow[] = [
    { kind: "skill", name: "tidy", description: "Tidy the desk.", insert: "/tidy", source: "bot" },
    { kind: "skill", name: "review", description: null, insert: "/review", source: "agent" },
    { kind: "command", name: "compact", description: null, insert: "/compact", source: "agent" },
  ];
  const ownMarks = (drawn: Drawn) => all(drawn, "composer-menu-own").map(textOf);

  it("on the engine marks the bot's own skill with its name and \"'s own\", and the agent's rows not at all, in the engine's order; a gateway's rows keep their tags", async () => {
    for (const engine of [false, true]) {
      const { client, gateway } = await openTask();
      lists(gateway);
      if (engine) vi.spyOn(client, "readComposerMenu").mockResolvedValue(ENGINE_ROWS);
      const drawn = await draw(client, { engine });
      await focus(drawn);
      await typeAt(drawn, "/");
      await flush();
      if (engine) {
        expect(rows(drawn)).toEqual(["/tidy, Otto's own, Tidy the desk.", "/review", "/compact"]);
        expect(ownMarks(drawn)).toEqual(["Otto's own"]);
      } else {
        expect(rows(drawn)).toEqual(SLASH_ROWS);
        expect(ownMarks(drawn)).toEqual([]);
      }
      client.stop();
    }
  });

  it('on the engine cuts a long bot name in the middle, so "\'s own" stays attached to its end', async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    vi.spyOn(client, "readComposerMenu").mockResolvedValue(ENGINE_ROWS);
    const name = "Bartholomew the Exceedingly Thorough Quarterly Reconciler";
    const drawn = await draw(client, { engine: true, bot: { ...BOT, name } });
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    // One line, cut in the middle: its start and its end stay, "'s own" with the name's end.
    const texts = one(drawn, "composer-menu-own").findAllByType("Text" as never);
    expect(texts).toHaveLength(1);
    expect(textOf(texts[0]!)).toBe(`${name}'s own`);
    expect(texts[0]!.props).toMatchObject({ numberOfLines: 1, ellipsizeMode: "middle" });
    expect(rows(drawn)[0]).toBe(`/tidy, ${name}'s own, Tidy the desk.`);
    client.stop();
  });

  it('on the engine a chosen skill\'s chip reads "Skill", whoever\'s it is, and a command keeps "Command"; a gateway\'s skill keeps "Bot skill"', async () => {
    const chipWords = (drawn: Drawn) =>
      textOf(one(drawn, "token-chip").findAllByType("Text" as never)[0]!);
    for (const engine of [false, true]) {
      const { client, gateway } = await openTask();
      lists(gateway);
      if (engine) vi.spyOn(client, "readComposerMenu").mockResolvedValue(ENGINE_ROWS);
      const drawn = await draw(client, { engine });
      await focus(drawn);
      const picks = engine
        ? [
            ["/tidy, Otto's own, Tidy the desk.", "Skill, /tidy"],
            ["/review", "Skill, /review"],
            ["/compact", "Command, /compact"],
          ]
        : [["/weather, Bot skill, Get the weather.", "Bot skill, /weather"]];
      for (const [row, label] of picks) {
        await typeAt(drawn, "/");
        await flush();
        await choose(drawn, row!);
        expect(chip(drawn)).toBe(label);
        expect(chipWords(drawn)).toBe(label!.split(", ")[0]);
        await press(one(drawn, "token-chip-remove"));
      }
      client.stop();
    }
  });

  async function pendingSelection(redact = (value: string) => value) {
    const { client, gateway } = await openTask({ client: PHONE_CLIENT });
    lists(gateway);
    gateway.handlers["skills.library.list"] = () => library([tide], [moon]);
    const answer = deferred<unknown>();
    gateway.handlers["skills.library.activate"] = () => answer.promise;
    const drawn = await draw(client, { redact });
    await focus(drawn);
    await typeAt(drawn, "/moon");
    await flush();
    await choose(drawn, "moon-phase, Your skill");
    await act(() => until(() => gateway.calls("skills.library.activate").length === 1));
    return { drawn, answer, client, gateway, key: draftKey(client.state.connection, KEY) };
  }

  it("F-071: a pending choice cannot send or enter storage, and removing its chip lets another choice and new words survive the answer", async () => {
    const { drawn, answer, client, gateway, key } = await pendingSelection();
    expect(chip(drawn)).toBe("Your skill, moon-phase");
    expect(drawn.drafts.chip(key)).toBeNull();
    await typeAt(drawn, "while waiting");
    expect(one(drawn, "send").props.disabled).toBe(true);
    await press(one(drawn, "send"));
    await act(async () =>
      one(drawn, "send").props.onAccessibilityAction({ nativeEvent: { actionName: "new-task" } }),
    );
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(gateway.calls("sessions.create")).toEqual([]);
    await press(one(drawn, "token-chip-remove"));
    await typeAt(drawn, "/wea");
    await flush();
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "tomorrow");
    answer.resolve({ selections: [moon] });
    await flush();
    expect(chip(drawn)).toBe("Bot skill, /weather");
    expect(field(drawn).props.value).toBe("tomorrow");
    expect(textOf(one(drawn, "skill-line"))).toBe("Attached moon-phase to this task.");
    expect(gateway.calls("skills.library.activate")).toHaveLength(1);
    client.stop();
  });

  it("F-071: a second personal skill keeps its chip and Undo when the first reply arrives last", async () => {
    const { drawn, answer, client, gateway } = await pendingSelection();
    const later = { ...tide, slug: "tide", name: "s_tide" };
    gateway.handlers["skills.library.list"] = () => library([], [moon, later]);
    gateway.handlers["skills.library.activate"] = (params) => {
      const { action, skillId } = params as { action: string; skillId: string };
      expect(skillId).toBe(later.skillId);
      return { selections: action === "attach" ? [later] : [moon] };
    };
    await press(one(drawn, "token-chip-remove"));
    await typeAt(drawn, "/tide");
    await flush();
    await choose(drawn, "tide, Your skill, " + tide.description);
    await flush();
    answer.resolve({ selections: [moon] });
    await flush();
    expect(chip(drawn)).toBe("Your skill, tide");
    expect(textOf(one(drawn, "skill-line"))).toBe("Attached tide to this task.");
    const undo = one(drawn, "skill-undo").props.onPress;
    await act(async () => {
      undo();
      undo();
    });
    await flush();
    expect(gateway.calls("skills.library.activate")).toEqual([
      { sessionKey: KEY, action: "attach", skillId: moon.skillId, revision: moon.revision },
      { sessionKey: KEY, action: "attach", skillId: later.skillId, revision: later.revision },
      { sessionKey: KEY, action: "detach", skillId: later.skillId },
    ]);
    expect(chip(drawn)).toBeNull();
    expect(textOf(one(drawn, "skill-line"))).toBe("Detached tide from this task.");
    client.stop();
  });

  it.each(["task", "gateway", "hello", "grant"] as const)(
    "F-071: an attachment answer after a change of %s cannot install a chip or offer Undo",
    async (change) => {
      const { drawn, answer, client, key } = await pendingSelection();
      await typeAt(drawn, "my notes");
      if (change === "task") {
        client.openSession(OTHER.key);
        await drawn.update({ task: OTHER });
      } else {
        await drawn.update({
          state: (s) => ({
            ...s,
            connection: {
              ...s.connection,
              ...(change === "gateway"
                ? { gatewayId: "another" }
                : change === "hello"
                  ? { hello: s.connection.hello + 1 }
                  : { canWrite: false }),
            },
          }),
        });
      }
      await drawn.update({});
      answer.resolve({ selections: [moon] });
      await flush();
      expect(drawn.drafts.get(key)).toBe("my notes");
      expect(drawn.drafts.chip(key)).toBeNull();
      expect(all(drawn, "skill-line")).toEqual([]);
      expect(all(drawn, "skill-undo")).toEqual([]);
      client.stop();
    },
  );

  it("F-071: returning to the same task after a new grant cannot reuse the previous Undo", async () => {
    const { drawn, answer, gateway, client } = await pendingSelection();
    answer.resolve({ selections: [moon] });
    await flush();
    const undo = one(drawn, "skill-undo").props.onPress;
    await drawn.update({
      state: (s) => ({ ...s, connection: { ...s.connection, canWrite: false } }),
    });
    await drawn.update({});
    await act(async () => undo());
    expect(all(drawn, "skill-undo")).toEqual([]);
    expect(gateway.calls("skills.library.activate")).toHaveLength(1);
    expect(chip(drawn)).toBe("Your skill, moon-phase");
    client.stop();
  });

  it("F-071: a refusal never leaves a sendable skill or Undo", async () => {
    const { drawn, answer, client } = await pendingSelection((v) =>
      v.replaceAll("held-secret", "•••"),
    );
    answer.reject(new Error("Refused held-secret"));
    await flush();
    expect(chip(drawn)).toBeNull();
    expect(all(drawn, "skill-undo")).toEqual([]);
    expect(textOf(one(drawn, "skill-line"))).toContain("Refused •••");
    expect(native.announced.join(" ")).not.toContain("held-secret");
    client.stop();
  });

  it("F-071: a refused Undo keeps the selection and allows a retry, without restoring a chip the person replaced", async () => {
    const { drawn, answer, gateway, client } = await pendingSelection();
    answer.resolve({ selections: [moon] });
    await flush();
    const refused = deferred<unknown>();
    gateway.handlers["skills.library.activate"] = () => refused.promise;
    await press(one(drawn, "skill-undo"));
    await act(() => until(() => gateway.calls("skills.library.activate").length === 2));
    expect(chip(drawn)).toBe("Your skill, moon-phase");
    expect(one(drawn, "send").props.disabled).toBe(true);
    await press(one(drawn, "token-chip-remove"));
    expect(textOf(one(drawn, "skill-line"))).toBe("Detaching moon-phase from this task…");
    await typeAt(drawn, "/stat");
    await flush();
    await choose(drawn, SLASH_ROWS[2]!);
    refused.resolve({ selections: [moon] });
    await flush();
    expect(textOf(one(drawn, "skill-line"))).toContain(
      "The gateway's answer still lists the skill on this task.",
    );
    expect(chip(drawn)).toBe("Command, /status");
    gateway.handlers["skills.library.activate"] = () => ({ selections: [] });
    await press(one(drawn, "skill-undo"));
    await flush();
    expect(chip(drawn)).toBe("Command, /status");
    expect(textOf(one(drawn, "skill-line"))).toBe("Detached moon-phase from this task.");
    client.stop();
  });

  it("F-071: a credential in the confirmed command cannot enter the chip or its send; the confirmed selection can still be undone", async () => {
    const { drawn, answer, client, key } = await pendingSelection((v) =>
      v.replaceAll("held-secret", "•••"),
    );
    answer.resolve({ selections: [{ ...moon, name: "s_held-secret" }] });
    await flush();
    expect(drawn.drafts.chip(key)).toBeNull();
    expect(chip(drawn)).toBeNull();
    expect(all(drawn, "skill-undo")).toHaveLength(1);
    expect(textOf(one(drawn, "skill-line"))).not.toContain("held-secret");
    expect(native.announced.join(" ")).not.toContain("held-secret");
    client.stop();
  });

  it("choosing one makes it a chip, sent in front of the words as the desktop sends it, with the keyboard kept up", async () => {
    const { client, gateway, transcript } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/ti");
    await flush();
    // A tap on a row chooses it; the field keeps the keyboard.
    expect(one(drawn, "composer-menu-list").props.keyboardShouldPersistTaps).toBe("always");
    input.focus.mockClear();
    await choose(drawn, SLASH_ROWS[0]!);
    expect(input.focus).toHaveBeenCalled();
    expect(open(drawn)).toBe(false);
    expect(field(drawn).props.value).toBe("");
    expect(chip(drawn)).toBe("Your skill, tide-table");
    expect(native.announced).toContain("tide-table added");
    // Send shows for a chip alone; with words, the chip's text goes first.
    expect(all(drawn, "send")).toHaveLength(1);
    await typeAt(drawn, "for Saturday");
    await press(one(drawn, "send"));
    await act(() => until(() => transcript().outbox[0]?.status === "sent"));
    expect(sentTexts(gateway)).toEqual(["/skill s_tide_tabl_5ace502a for Saturday"]);
    expect(chip(drawn)).toBeNull();
    client.stop();
  });

  it("says it is loading, says why it couldn't load with Try again, and says No matches", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const refuse = () => {
      throw new Error("refused");
    };
    const status = deferred<unknown>();
    gateway.handlers["skills.status"] = () => status.promise;
    gateway.handlers["chat.metadata"] = refuse;
    gateway.handlers["skills.library.list"] = refuse;
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/");
    expect(textOf(one(drawn, "composer-menu-loading"))).toBe("Loading skills and commands…");
    status.reject(new Error("refused"));
    await flush();
    expect(textOf(one(drawn, "composer-menu-error"))).toBe(
      "Couldn't load the list: The gateway did not list them.",
    );
    lists(gateway);
    await press(one(drawn, "composer-menu-retry"));
    await flush();
    expect(rows(drawn)).toEqual(SLASH_ROWS);
    await typeAt(drawn, "/zzz");
    expect(textOf(one(drawn, "composer-menu-empty"))).toBe("No matches");
    client.stop();
  });

  it("drops a late answer for another task or another gateway", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    client.openSession(OTHER.key);
    const late = deferred<unknown>();
    gateway.handlers["skills.library.list"] = () => late.promise;
    const drafts = createDrafts(memoryStorage(), client.store);
    await drafts.ready;
    drafts.set(draftKey({ ...client.state.connection, gatewayId: "another" }, KEY), "/");
    let drawn = await draw(client, {}, drafts);
    await focus(drawn);
    await typeAt(drawn, "/");
    await act(() => until(() => gateway.calls("skills.library.list").length === 1));
    // Another task, a chat of its own (the app draws one per task): its own read answers first,
    // then the first task's.
    act(() => drawn.renderer.unmount());
    gateway.handlers["skills.library.list"] = () => library([]);
    drawn = await draw(client, { task: OTHER }, drafts);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    late.resolve(library([tide]));
    await flush();
    expect(rows(drawn)).toEqual(SLASH_ROWS.slice(1));
    act(() => drawn.renderer.unmount());
    // Another gateway named at the same address, in the same chat: the menu closes, and opens
    // again with a read of its own once the chat's gateway is back.
    const later = deferred<unknown>();
    gateway.handlers["skills.library.list"] = () => later.promise;
    drawn = await draw(client, {}, drafts);
    await focus(drawn);
    await typeAt(drawn, "/");
    await act(() => until(() => gateway.calls("skills.library.list").length === 3));
    gateway.handlers["skills.library.list"] = () => library([]);
    await drawn.update({
      state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: "another" } }),
    });
    await flush();
    later.resolve(library([tide]));
    await flush();
    expect(open(drawn)).toBe(false);
    await drawn.update({});
    await flush();
    expect(rows(drawn)).toEqual(SLASH_ROWS.slice(1));
    client.stop();
  });
});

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

  it("lists the bots and routines as the desktop does, and puts the name where it was typed, the caret after it", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "ask @ and @ later", 5);
    await flush();
    expect(rows(drawn)).toEqual(["@Juniper, Bot", "@Morning disk check, Routine"]);
    input.setSelection.mockClear();
    await choose(drawn, "@Morning disk check, Routine");
    expect(field(drawn).props.value).toBe("ask @Morning disk check and @ later");
    expect(input.setSelection).toHaveBeenCalledWith(24, 24);
    expect(chip(drawn)).toBeNull();
    client.stop();
  });

  it("closes on deleting the @, on a tap outside, on blur, on sending and with the chat, and opens again with the next typing", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "@");
    await flush();
    expect(open(drawn)).toBe(true);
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
    await flush();
    expect(open(drawn)).toBe(true);
    await act(async () => field(drawn).props.onBlur());
    expect(open(drawn)).toBe(false);
    await focus(drawn);
    expect(open(drawn)).toBe(true);
    await press(one(drawn, "send"));
    expect(open(drawn)).toBe(false);
    // A Send that waits keeps the words, and closes the menu all the same.
    await drawn.update({
      state: (state) => ({ ...state, discovery: { ...state.discovery, tasksRead: null } }),
    });
    await typeAt(drawn, "@J");
    await flush();
    expect(open(drawn)).toBe(true);
    await press(one(drawn, "send"));
    expect(all(drawn, "composer-waits")).toHaveLength(1);
    expect(open(drawn)).toBe(false);
    await drawn.update({});
    // Leaving the chat: a read still on its way lands nowhere.
    const late = deferred<unknown>();
    gateway.handlers["cron.list"] = () => late.promise;
    const before = gateway.calls("cron.list").length;
    await typeAt(drawn, "@");
    await act(() => until(() => gateway.calls("cron.list").length === before + 1));
    act(() => drawn.renderer.unmount());
    late.resolve({ jobs: [] });
    await sleep(10);
    client.stop();
  });
});

describe("the list and the chip, on the phone", () => {
  it("open no menu before the gateway has named itself: no list or chip lands under a name it may not keep", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    // Drafts that never saw it named: the draft is kept for the connection, by its target.
    const drawn = await draw(
      client,
      { state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: null } }) },
      createDrafts(memoryStorage()),
    );
    await focus(drawn);
    await typeAt(drawn, "@");
    await flush();
    expect(open(drawn)).toBe(false);
    expect(menuReads(drawn)).toEqual([]);
    client.stop();
  });

  it("sit on the composer above the keyboard: the list scrolls within a quarter of the window, its rows 44 points, wrapping at the largest text size", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.1, scale: 3 };
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    const avoiding = drawn.renderer.root.findByType(KeyboardPadding);
    expect(avoiding.findAll((node) => node.props.testID === "composer-menu").length).toBe(1);
    expect(one(drawn, "composer-menu-list").props.style).toEqual({
      maxHeight: menuMaxHeight(844),
    });
    expect(menuMaxHeight(844)).toBe(211);
    for (const row of all(drawn, "composer-menu-row")) {
      expect(row.props.style({ pressed: false }).minHeight).toBe(44);
      // Nothing in a row is cut to a line count: it wraps.
      expect(row.findAll((node) => node.props.numberOfLines !== undefined)).toEqual([]);
    }
    client.stop();
  });

  it("leave the keyboard, the reply bar and the files attached their room: the list takes at most half of what is left, as the keyboard changes size while up (#2265)", async () => {
    native.keyboard = 336;
    const gateway = grantingGateway();
    lists(gateway);
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "The disk is nearly full." }],
          timestamp: 1_800_000_000_000,
          __openclaw: { id: "a1", seq: 1 },
        },
      ],
      hasMore: false,
    });
    const { client } = await openTask({ gateway });
    const drawn = await draw(client);
    await act(() => until(() => all(drawn, "turn-bot").length === 1));
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    const tallest = () => one(drawn, "composer-menu-list").props.style.maxHeight as number;
    // With the keyboard up and nothing else, a quarter of the window, as before.
    expect(tallest()).toBe(menuMaxHeight(844));
    // A reply bar 200 points tall: half of what the keyboard and it leave.
    const bubble = one(drawn, "turn-bot");
    await act(async () => {
      bubble.props.onPressIn({ nativeEvent: {} });
      bubble.props.onLongPress({ nativeEvent: {} });
    });
    const sheet = native.sheets.at(-1)!;
    await act(async () => sheet.choose(sheet.options.options.indexOf("Reply")));
    const measureAttachments = (height: number) =>
      act(async () =>
        one(drawn, "attached").props.onLayout({ nativeEvent: { layout: { height } } }),
      );
    await measureAttachments(200);
    expect(tallest()).toBe((844 - 336 - 200) / 2);
    // And a file, 100 points with its line.
    const draft = drawn.drafts.place(client.state.connection, TASK.key).key;
    await act(async () => {
      drawn.runtime.attached.add(draft, [
        { uri: "file:///cache/a.txt", name: "a.txt", mimeType: "text/plain", bytes: 10 },
      ]);
    });
    await measureAttachments(300);
    expect(tallest()).toBe((844 - 336 - 200 - 100) / 2);
    // A keyboard that changes size while up, as an iPhone Duo unfolding gives it: a frame change
    // and no show.
    const frame = (height: number) =>
      act(async () =>
        native.keyboardListeners.get("keyboardWillChangeFrame")!({ endCoordinates: { height } }),
      );
    await frame(260);
    expect(tallest()).toBe((844 - 260 - 200 - 100) / 2);
    // The keyboard put away: the room comes back, to a quarter of the window.
    await act(async () =>
      native.keyboardListeners.get("keyboardWillHide")!({ endCoordinates: { height: 0 } }),
    );
    expect(tallest()).toBe(menuMaxHeight(844));
    // A frame change while it is away raises nothing.
    await frame(336);
    expect(tallest()).toBe(menuMaxHeight(844));
    client.stop();
  });

  it("VoiceOver hears how many match, and the chip is one element read with its tag, with Remove as its action", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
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
    client.stop();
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

  it("stays with its words per task and gateway, across leaving the chat and a launch", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    client.openSession(OTHER.key);
    const storage = memoryStorage();
    let drafts = createDrafts(storage, client.store);
    let drawn = await draw(client, {}, drafts);
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "for Boston");
    act(() => drawn.renderer.unmount());
    drawn = await draw(client, { task: OTHER }, drafts);
    expect(chip(drawn)).toBeNull();
    act(() => drawn.renderer.unmount());
    drawn = await draw(
      client,
      {
        state: (state) => ({ ...state, connection: { ...state.connection, gatewayId: "another" } }),
      },
      drafts,
    );
    expect(chip(drawn)).toBeNull();
    act(() => drawn.renderer.unmount());
    drawn = await draw(client, {}, drafts);
    expect(chip(drawn)).toBe("Bot skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
    act(() => drawn.renderer.unmount());
    // A launch: a new app over the same store.
    await sleep(10);
    drafts = createDrafts(storage, client.store);
    await drafts.ready;
    drawn = await draw(client, {}, drafts);
    expect(chip(drawn)).toBe("Bot skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
    client.stop();
  });

  it("comes back with its words when the send is refused, a chip chosen meanwhile after them as its text", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drawn = await draw(client, {
      refuse: (command) => (command.type === "sendMessage" ? new Error("Refused here.") : null),
    });
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "for Boston");
    await press(one(drawn, "send"));
    await flush();
    expect(chip(drawn)).toBe("Bot skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston");
    expect(textOf(one(drawn, "composer-notice"))).toContain("Refused here.");
    expect(gateway.calls("chat.send")).toEqual([]);
    const status = {
      kind: "command",
      name: "status",
      description: null,
      insert: "/status",
    } as const;
    const weather = {
      kind: "skill",
      name: "weather",
      description: null,
      insert: "/weather",
    } as const;
    expect(
      returnedDraft({ text: "later", chip: status }, [{ words: "for Boston", chip: weather }]),
    ).toEqual({ text: "for Boston\n/status later", chip: weather });
    // With no chip of its own, the one chosen meanwhile still goes after it, as text.
    expect(returnedDraft({ text: "", chip: status }, [{ words: "hi", chip: null }])).toEqual({
      text: "hi\n/status",
      chip: null,
    });
    // Several, oldest first: only the first keeps its chip.
    expect(
      returnedDraft({ text: "", chip: null }, [
        { words: "", chip: weather },
        { words: "now", chip: status },
      ]),
    ).toEqual({ text: "/status now", chip: weather });
    client.stop();
  });

  /** The bot's weather skill as the "/" menu lists it. */
  const WEATHER = {
    kind: "skill",
    name: "weather",
    description: "Get the weather.",
    insert: "/weather",
  } as const;

  it("goes with files, and during a run as a steer", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    await typeAt(drawn, "Start");
    await press(one(drawn, "send"));
    await act(() => until(() => transcript().outbox[0]?.status === "sent"));
    const key = draftKey(client.state.connection, KEY);
    act(() => {
      drawn.drafts.setChip(key, WEATHER);
      drawn.runtime.attached.add(key, [
        { name: "notes.txt", mimeType: "text/plain", bytes: 0, uri: "file:///notes.txt" },
      ]);
    });
    await typeAt(drawn, "now");
    await press(one(drawn, "send"));
    await act(() => until(() => transcript().outbox[1]?.status === "sent"));
    expect(sentTexts(gateway)).toEqual(["Start", "/weather now"]);
    expect(transcript().outbox[1]).toMatchObject({ mode: "steer", attachments: [{}] });
    client.stop();
  });

  it("with Stop now typed behind it during a run, goes as the chip's message, and the run goes on, as on the desktop", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    await typeAt(drawn, "Start");
    await press(one(drawn, "send"));
    await act(() => until(() => transcript().outbox[0]?.status === "sent"));
    act(() => drawn.drafts.setChip(draftKey(client.state.connection, KEY), WEATHER));
    await typeAt(drawn, "Stop now");
    await press(one(drawn, "send"));
    await act(() => until(() => transcript().outbox[1]?.status === "sent"));
    expect(sentTexts(gateway)).toEqual(["Start", "/weather Stop now"]);
    expect(gateway.calls("chat.abort")).toEqual([]);
    expect(transcript().runs.at(-1)?.state).toBe("running");
    expect(chip(drawn)).toBeNull();
    client.stop();
  });
  /** The gateway's status command as the "/" menu lists it. */
  const STATUS = {
    kind: "command",
    name: "status",
    description: "Show status.",
    insert: "/status",
  } as const;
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

  it("refused, its send comes back first in the field with its own chip, a chip chosen meanwhile after it as its text, all in the store change that stops holding it", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const { store, writes } = recording();
    const drafts = createDrafts(store, client.store);
    await drafts.ready;
    const drawn = await draw(client, {}, drafts);
    const key = draftKey(client.state.connection, KEY);
    // The send is refused once, after a while.
    const refusal = deferred<void>();
    let refuse = true;
    const apply = drawn.runtime.send;
    drawn.runtime.send = (async (command: BridgeCommand) => {
      if (command.type === "sendMessage" && refuse) {
        refuse = false;
        await refusal.promise;
        throw new Error("Refused here.");
      }
      return apply(command);
    }) as Runtime["send"];
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    await choose(drawn, SLASH_ROWS[1]!);
    await typeAt(drawn, "for Boston");
    await press(one(drawn, "send"));
    // While it is on its way, /status is chosen and more is typed.
    await typeAt(drawn, "/");
    await flush();
    await choose(drawn, SLASH_ROWS[2]!);
    await typeAt(drawn, "later");
    await flush();
    writes.length = 0;
    await act(async () => refusal.resolve());
    await flush();
    expect(writes[0]).toMatchObject({
      drafts: { [key]: "for Boston\n/status later" },
      chips: { [key]: { insert: "/weather" } },
      held: [],
    });
    expect(chip(drawn)).toBe("Bot skill, /weather");
    await press(one(drawn, "send"));
    await act(() => until(() => sentTexts(gateway).length === 1));
    expect(sentTexts(gateway)).toEqual(["/weather for Boston\n/status later"]);
    client.stop();
  });

  it("held when iOS ended the app, its send comes back on the next launch with its own chip, a chip chosen meanwhile after it as its text", async () => {
    const { client, gateway } = await openTask();
    const storage = memoryStorage();
    const key = draftKey(client.state.connection, KEY);
    const before = createDrafts(storage);
    await before.ready;
    before.hold(key, "for Boston", undefined, 0, WEATHER);
    before.set(key, "", STATUS);
    await sleep(10);
    const drafts = createDrafts(storage, client.store);
    await drafts.ready;
    const drawn = await draw(client, {}, drafts);
    expect(chip(drawn)).toBe("Bot skill, /weather");
    expect(field(drawn).props.value).toBe("for Boston\n/status");
    await press(one(drawn, "send"));
    await act(() => until(() => sentTexts(gateway).length === 1));
    expect(sentTexts(gateway)).toEqual(["/weather for Boston\n/status"]);
    client.stop();
  });

  it("is chosen in the store change that takes its trigger out of the words", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const { store, writes } = recording();
    const drafts = createDrafts(store, client.store);
    await drafts.ready;
    const drawn = await draw(client, {}, drafts);
    const key = draftKey(client.state.connection, KEY);
    await focus(drawn);
    await typeAt(drawn, "/wea");
    await flush();
    writes.length = 0;
    await choose(drawn, SLASH_ROWS[1]!);
    expect(writes[0]).toMatchObject({ chips: { [key]: { insert: "/weather" } } });
    // The draft is the chip alone, kept in its place with no words.
    expect(writes[0]!.drafts).toEqual({ [key]: "" });
    client.stop();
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
    expect([second.get("g|taken"), second.chip("g|taken")]).toEqual(["kept", null]);
    // One more than the most kept: the oldest of what was kept gave way.
    expect(second.get("g|kept-1")).toBe("");
  });
});

describe("a credential this device holds", () => {
  const redact = (text: string) => text.split("held-credential").join("•••");

  it("is not shown or said in a row or the chip chosen from it: rows are scrubbed before they are matched, and one that would insert it is left out", async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    gateway.handlers["skills.library.list"] = () =>
      library([{ ...tide, slug: "tide-held-credential", description: "Reads held-credential." }]);
    gateway.handlers["chat.metadata"] = () => ({
      commands: [
        { name: "status", textAliases: ["/status"], description: "Show status." },
        { name: "weather", textAliases: ["/weather"], description: "Run weather." },
        { name: "held", textAliases: ["/held-credential"], description: "Carries it." },
      ],
    });
    const drawn = await draw(client, { redact });
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    expect(rows(drawn)).toEqual([
      "tide-•••, Your skill, Reads •••.",
      "/weather, Bot skill, Get the weather.",
      "/status, Command, Show status.",
    ]);
    expect(textOf(one(drawn, "composer-menu"))).not.toContain("held");
    // Typed, it matches nothing.
    await typeAt(drawn, "/held");
    expect(all(drawn, "composer-menu-empty")).toHaveLength(1);
    await typeAt(drawn, "/");
    await choose(drawn, "tide-•••, Your skill, Reads •••.");
    expect(chip(drawn)).toBe("Your skill, tide-•••");
    expect(native.announced).toContain("tide-••• added");
    expect(drawn.drafts.chip(draftKey(client.state.connection, KEY))?.name).toBe("tide-•••");
    client.stop();
  });

  it("is not shown or said in a chip kept from before it was known", async () => {
    const { client } = await openTask();
    const key = draftKey(client.state.connection, KEY);
    const kept = { kind: "command", name: "held-credential", insert: "/held-credential" };
    const drafts = createDrafts(
      memoryStorage({ drafts: JSON.stringify({ drafts: {}, chips: { [key]: kept } }) }),
      client.store,
    );
    await drafts.ready;
    const drawn = await draw(client, { redact }, drafts);
    const token = one(drawn, "token-chip");
    expect(token.props.accessibilityLabel).toBe("Command, /•••");
    expect(token.props.accessibilityActions).toEqual([{ name: "remove", label: "Remove /•••" }]);
    expect(textOf(token)).not.toContain("held");
    await act(async () =>
      token.props.onAccessibilityAction({ nativeEvent: { actionName: "remove" } }),
    );
    expect(native.announced.at(-1)).toBe("••• removed");
    client.stop();
  });
});

describe("the menu closes", () => {
  it('on "+", and while the connection is on another gateway than the one the chat was opened on', async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    const drafts = createDrafts(memoryStorage(), client.store);
    await drafts.ready;
    const another = { ...client.state.connection, gatewayId: "another" };
    drafts.set(draftKey(another, KEY), "@J");
    const drawn = await draw(client, {}, drafts);
    await focus(drawn);
    await typeAt(drawn, "@J");
    await flush();
    expect(open(drawn)).toBe(true);
    await press(one(drawn, "attach"));
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "@J");
    await flush();
    expect(open(drawn)).toBe(true);
    await drawn.update({ state: (state) => ({ ...state, connection: another }) });
    await flush();
    expect(open(drawn)).toBe(false);
    client.stop();
  });
});

describe("a new task's composer", () => {
  it("rides the keyboard as a task's composer does (#2060)", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { newTask: true });
    const padding = drawn.renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === field(drawn))).toHaveLength(1);
    client.stop();
  });

  it('has "@" as a task\'s does, and not "/", which lists a task\'s own; its first message carries the mention', async () => {
    const { client, gateway } = await openTask();
    lists(gateway);
    gateway.handlers["sessions.create"] = () => ({
      ok: true,
      key: "agent:otto:fresh",
      sessionId: "s-1",
    });
    const drawn = await draw(client, { newTask: true });
    await focus(drawn);
    await typeAt(drawn, "/");
    await flush();
    expect(open(drawn)).toBe(false);
    await typeAt(drawn, "@");
    await flush();
    expect(menuReads(drawn)).toEqual([{ type: "readComposerMenu", key: null, trigger: "@" }]);
    await choose(drawn, "@Juniper, Bot");
    expect(field(drawn).props.value).toBe("@Juniper ");
    await typeAt(drawn, "@Juniper check the disk");
    await press(one(drawn, "send"));
    await act(() => until(() => sentTexts(gateway).length === 1));
    expect(sentTexts(gateway)).toEqual(["@Juniper check the disk"]);
    client.stop();
  });
});
