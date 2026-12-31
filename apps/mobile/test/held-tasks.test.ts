// Touching and holding a task on iPhone (#53), rendered: a bot's real task list over a real engine
// in this process (fixtures/engine-chat.ts), whose agent plays the test's script, paced where a
// check needs a run going. React Native's components are host elements that keep their props, as
// in composer.test.ts; the system's sheet and its alert are lists of what was asked of them, and a
// hold is the press-in and the long press iOS reports for it, and a swipe is a horizontal
// pan. Beside the list, the chat's real read of the open task (`useGatewayRead`), as on
// iPhone Duo unfolded; or, in its place, the list of every bot the open Duo shows beside a chat.
// Rename, Settle and Reopen are in engine-held-tasks.test.ts. Every name and text is invented.

import { swipeRow } from "./row-gestures.ts";
import {
  ACTIVE_RUN_MESSAGE,
  taskLinkMarkdown,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { act, createElement, useState } from "react";
import { type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connected, peer, stamp, type Peer } from "../../../packages/engine-client/test/engine.ts";
import type * as TaskMenu from "../../../packages/ui/src/task-menu.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { createArrangements } from "../src/arrangements.ts";
import type { Route } from "../src/navigation.ts";
import { TaskVisit, useGatewayRead, useTaskVisit } from "../src/gateway-read.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { BotTasks } from "../src/screens/BotTasks.tsx";
import { ConversationList } from "../src/screens/ConversationList.tsx";
import { DARK } from "../src/theme/tokens.ts";
import { LIST_WORDS, TASK_WORDS } from "../src/presentation/summary.ts";
import { TASK_ACTION_WORDS } from "../src/presentation/task-actions.ts";
import {
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { deferred, memoryStorage, sleep } from "./fixtures/waits.ts";

type Sheet = {
  options: {
    title?: string;
    message?: string;
    options: string[];
    cancelButtonIndex?: number;
    destructiveButtonIndex?: number;
    disabledButtonIndices?: number[];
    userInterfaceStyle?: string;
  };
  choose: (index: number) => void;
};
type Asked = {
  title: string;
  message: string;
  buttons: Array<{ text: string; style?: string; onPress?: () => void }>;
  options?: { userInterfaceStyle?: string } | undefined;
};
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  /** The rows VoiceOver was sent to, by test id. */
  focused: [] as string[],
  copied: [] as string[],
  sheets: [] as Sheet[],
  /** Times the app put an open sheet away. */
  dismissed: 0,
  alerts: [] as Asked[],
  reduceMotion: false,
  animationStarts: 0,
  animationStops: 0,
  /** The app in front, or not, as iOS reports it. */
  appState: "active",
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    FlatList: (await import("./flat-list-native.ts")).FlatList,
    StyleSheet: { hairlineWidth: 0.5, absoluteFill: {} },
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    Animated: {
      View: "Animated.View",
      Value: class {
        setValue() {}
      },
      timing: () => ({}),
      spring: () => ({ start: () => {} }),
      sequence: () => ({}),
      loop: () => ({
        start: () => void (native.animationStarts += 1),
        stop: () => void (native.animationStops += 1),
      }),
    },
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => void (native.dismissed += 1),
    },
    Alert: {
      alert: (
        title: string,
        message: string,
        buttons: Asked["buttons"],
        options: Asked["options"],
      ) => native.alerts.push({ title, message, buttons, options }),
    },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: (node: { testID: string }) => native.focused.push(node.testID),
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => native.reduceMotion,
    },
    // In the foreground: the open chat reads its task.
    AppState: {
      get currentState() {
        return native.appState;
      },
      addEventListener: () => ({ remove: () => {} }),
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
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
    return true;
  },
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The line after an action goes after the desktop's time, shorter here so a check can see it go.
vi.mock("../../../packages/ui/src/task-menu.ts", async (load) => ({
  ...(await load<typeof TaskMenu>()),
  NOTICE_MS: 1500,
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** A credential the runtime's answer echoes back: it is never shown. */
const SECRET = "device-token-7f3a9c2e";
/** A turn that stays running until the test lets it go. */
const WORKING: ScriptStep[] = [PAUSE];

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  native.copied = [];
  native.sheets = [];
  native.appState = "active";
  native.dismissed = 0;
  native.alerts = [];
  native.reduceMotion = false;
  native.animationStarts = 0;
  native.animationStops = 0;
});

type Phone = {
  chat: EngineChat;
  pace: ReturnType<typeof paced>;
  /** Otto's Disk space task. */
  disk: string;
  /** Otto's Backups task, unless the test made none. */
  backups: string;
  /** Otto's main conversation, outside his task list. */
  main: string;
  gatewayId: string;
  /** How many of the frames that change a task this phone sent while the test set it up. */
  setUp: number;
};

/** A message sent in `key`, from this phone or `other`: its turn stays running. */
async function working(made: Phone, key: string, other?: Peer) {
  const message = {
    type: "sendMessage" as const,
    key,
    text: "Check the disk",
    mode: "auto" as const,
    attachmentIds: [] as string[],
  };
  const apply = (command: BridgeCommand) =>
    other === undefined ? made.chat.session.apply(command) : other.apply(command);
  if (key !== made.disk || other !== undefined) await apply({ type: "openSession", key });
  return apply(message);
}

/** Another device of the person's on the same engine, connected. */
async function another(made: Phone): Promise<Peer> {
  const other = await peer(made.chat.address);
  await connected(other.client);
  return other;
}

/**
 * Otto's tasks Disk space and Backups on an engine, titled as `disk` and `backups` say, or no
 * Backups for `backups: null`; those in `running` with a run going, and Backups archived when
 * `archived` says.
 */
async function phone(
  options: {
    disk?: string;
    backups?: string | null;
    reply?: string;
    running?: Array<"disk" | "backups">;
    archived?: boolean;
  } = {},
): Promise<Phone> {
  const pace = paced();
  const chat = await engineChat(
    [options.reply ? [PAUSE, { type: "say", pieces: [options.reply] }] : WORKING],
    {
      label: options.disk ?? "Disk space",
      agent: { clock: pace.clock },
    },
  );
  const client = chat.me.client;
  const backups =
    options.backups === null
      ? ""
      : (
          await chat.session.apply({
            type: "newTask",
            botId: chat.botId,
            label: options.backups ?? "Backups",
          })
        ).key;
  const tasks = () => client.state.tasksByBot[chat.botId] ?? [];
  await settle(() => backups === "" || tasks().some((task) => task.key === backups));
  const made: Phone = {
    chat,
    pace,
    disk: chat.key,
    backups,
    main: tasks().find((task) => task.isMain)!.key,
    gatewayId: client.state.connection.gatewayId!,
    setUp: 0,
  };
  for (const which of options.running ?? []) {
    const key = which === "disk" ? made.disk : made.backups;
    await working(made, key);
    await settle(() => tasks().find((task) => task.key === key)?.status === "running");
  }
  if (options.archived) {
    await chat.session.apply({
      type: "archiveTask",
      key: backups,
      stop: false,
      stamp: stamp(client),
    });
    await settle(() => !tasks().some((task) => task.key === backups));
  }
  made.setUp = writes(made, 0).length;
  return made;
}

type Drawn = {
  renderer: ReactTestRenderer;
  /** What a task row's test id starts with: its bot's list's, or the list beside a chat's. */
  prefix: string;
  commands: BridgeCommand[];
  drafts: Drafts;
  /** Tasks whose open chat went back to the list. */
  gone: string[];
  /** Tasks the list opened. */
  opened: string[];
};

/** Otto's task list, drawn from the engine's state; `openKey`'s chat beside it reads its task. */
async function draw(
  made: Phone,
  screen: {
    openKey?: string;
    split?: boolean;
    dark?: boolean;
    refuse?: (c: BridgeCommand) => Error | null;
    /** A command whose answer never comes. */
    hang?: (c: BridgeCommand) => boolean;
    /** What the app's runtime answers in place of the engine's, given the engine's answer. */
    answer?: (command: BridgeCommand, result: unknown) => unknown;
    redact?: (text: string) => string;
    /** The list beside a chat, with `openKey` the chat's task, in place of Otto's list. */
    list?: boolean;
    /** As the open Duo does: the open task gone, its chat closes and Otto's list takes the pane. */
    closesToTasks?: boolean;
  } = {},
  drafts: Drafts = createDrafts(memoryStorage(), made.chat.me.client.store),
): Promise<Drawn> {
  const commands: BridgeCommand[] = [];
  const send = (command: BridgeCommand) => {
    commands.push(command);
    const refused = screen.refuse?.(command);
    if (refused) return Promise.reject(refused);
    if (screen.hang?.(command)) return new Promise(() => {});
    const applied = made.chat.session.apply(command);
    return screen.answer ? applied.then((result) => screen.answer!(command, result)) : applied;
  };
  const runtime = made.chat.runtime({
    send,
    redact: screen.redact ?? ((text: string) => text.replaceAll(SECRET, REDACTED)),
    readOn: () => null,
    drafts,
    arrangements: createArrangements({ get: () => null, set: () => {} }),
  } as never);
  const gone: string[] = [];
  const opened: string[] = [];
  const botId = made.chat.botId;
  function ChatReads({ state, taskKey }: { state: ClawtrateState; taskKey: string }) {
    const task = state.tasksByBot[botId]?.find((each) => each.key === taskKey);
    if (!task) return null;
    return createElement(Reads, { state, task });
  }
  function Reads({
    state,
    task,
  }: {
    state: ClawtrateState;
    task: NonNullable<ClawtrateState["tasksByBot"][string]>[number];
  }) {
    useGatewayRead(state.connection, task, true, send);
    return null;
  }
  function Live({ state }: { state: ClawtrateState }) {
    const [route, setRoute] = useState<Route>(
      screen.openKey ? { name: "task", botId, key: screen.openKey } : { name: "bot", botId },
    );
    const visit = useTaskVisit(route);
    const openKey = visit?.key ?? null;
    const [list, setList] = useState(screen.list === true);
    const bot = state.bots.find((each) => each.id === botId)!;
    return createElement(
      TaskVisit.Provider,
      { value: visit },
      list
        ? createElement(ConversationList, {
            state,
            seen: {},
            now: Date.now(),
            kept: null,
            selectedKey: screen.openKey ?? null,
            onOpen: (target: { key: string }) => void opened.push(target.key),
            onSearch: () => {},
            onNewTask: () => {},
            onProfile: () => {},
            onTaskGone: (key: string) => {
              gone.push(key);
              if (screen.closesToTasks && key === screen.openKey) setList(false);
            },
          })
        : createElement(BotTasks, {
            state,
            bot,
            seen: {},
            now: Date.now(),
            openKey,
            onBack: () => {},
            onProfile: () => {},
            onOpenTask: (key: string) => {
              opened.push(key);
              setRoute({ name: "task", botId, key });
            },
            onOpenMain: screen.split ? () => {} : undefined,
            onTaskGone: (key: string) => void gone.push(key),
          }),
      openKey ? createElement(ChatReads, { key: openKey, state, taskKey: openKey }) : null,
    );
  }
  const renderer = await drawOver(made.chat, (state) => createElement(Live, { state }), {
    runtime,
    dark: screen.dark === true,
    // A settled row stands for itself where VoiceOver is sent to it.
    createNodeMock: ({ props }) => {
      const { testID } = props as { testID?: string };
      return testID?.startsWith("archived-task-") ? { testID } : null;
    },
  });
  return { renderer, prefix: screen.list ? "pane-task-" : "task-", commands, drafts, gone, opened };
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
const row = (drawn: Drawn, key: string) => one(drawn, `${drawn.prefix}${key}`);
/** The time a row shows, which VoiceOver reads after its title and state (#1901). */
const timeOf = (drawn: Drawn, key: string) => textOf(one(drawn, `task-time-${key}`));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));

/** Touch and hold a row: the system's context menu it opens, if any. */
const hold = async (drawn: Drawn, key: string) => heldMenu(row(drawn, key));
/** Choose a sheet's option, or a menu's row, by its words. */
async function choose(shown: HeldMenuShown | Sheet, words: string) {
  if ("titles" in shown) {
    const before = native.alerts.length;
    await shown.choose(words);
    if (words === "Delete…") await settle(() => native.alerts.length > before);
  } else
    await act(async () => {
      const index = shown.options.options.indexOf(words);
      expect(index, words).toBeGreaterThanOrEqual(0);
      shown.choose(index);
    });
}
/** Answer the last alert with the button of these words. */
const answer = (words: string) =>
  act(async () => {
    const asked = native.alerts.at(-1)!;
    const button = asked.buttons.find((each) => each.text === words);
    expect(button, words).toBeDefined();
    button!.onPress?.();
  });
/** What this phone asked the engine to change of a task, in order. */
const WRITES = [
  "task.rename",
  "task.mark",
  "task.archive",
  "task.restore",
  "task.delete",
  "turn.stop",
];
const writes = (made: Phone, from = made.setUp) =>
  made.chat.me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => WRITES.includes(frame.kind as string))
    .map((frame) => ({ kind: frame.kind, payload: frame.payload }))
    .slice(from);
const notice = (drawn: Drawn) => textOf(one(drawn, "task-notice-text"));
const draftOf = (made: Phone, key: string) => draftKey(made.chat.me.client.state.connection, key);

describe("touching and holding a task on iPhone", () => {
  it("#8301: Pin and Mark as unread in an open task menu never undo another device's change", async () => {
    const made = await phone();
    const { disk } = made;
    const drawn = await draw(made);
    const menu = (await hold(drawn, disk))!;
    const other = await another(made);
    await act(async () => {
      const at = stamp(other.client);
      await other.apply({ type: "pinTask", key: disk, pinned: true, stamp: at });
      await other.apply({ type: "markTask", key: disk, unread: true, opened: false, stamp: at });
    });
    await settle(() => {
      const titles = heldMenu(row(drawn, disk))?.titles;
      return !!titles?.includes("Unpin") && titles.includes("Mark as read");
    });
    await choose(menu, "Pin");
    await choose(menu, "Mark as unread");
    expect(drawn.commands.filter(({ type }) => type === "pinTask" || type === "markTask")).toEqual(
      [],
    );
  });

  it("F-056 F-022 F-277 F-278 F-648 F-715 #3417: the context menu and VoiceOver actions offer Rename, Regenerate name, Pin, Mark as unread, Copy link, Archive and Delete", async () => {
    const made = await phone();
    const drawn = await draw(made, { dark: true });
    const sheet = await hold(drawn, made.disk);
    expect(sheet?.menu).toEqual({
      offer: expect.any(Number),
      title: "Disk space",
      rows: [
        { id: "task:rename", title: "Rename", symbol: "pencil" },
        { id: "task:regenerate", title: "Regenerate name", symbol: "arrow.triangle.2.circlepath" },
        { id: "task:pin", title: "Pin", symbol: "pin" },
        { id: "task:mark-unread", title: "Mark as unread", symbol: "message.badge" },
        { id: "task:copy", title: "Copy link", symbol: "link" },
        {
          id: "task:archive",
          title: "Settle",
          symbol: "checkmark.circle",
          subtitle: "Find it again under Settled.",
        },
        { id: "task:delete", title: "Delete…", symbol: "trash", destructive: true },
      ],
    });
    expect(row(drawn, made.disk).props.accessibilityActions).toEqual([
      { name: "rename", label: "Rename" },
      { name: "regenerate", label: "Regenerate name" },
      { name: "pin", label: "Pin" },
      { name: "mark", label: "Mark as unread" },
      { name: "copy", label: "Copy link" },
      { name: "archive", label: "Settle: find it again under Settled." },
      { name: "delete", label: "Delete…" },
    ]);
    // A row's target is the 44-point task row, as before.
    expect(row(drawn, made.disk).props.style({ pressed: false }).minHeight).toBe(44);
    // Holding sends nothing.
    expect(drawn.commands).toEqual([]);
  });

  it("F-670: a listed task's sheet copies its Markdown link", async () => {
    const made = await phone({ disk: "Disk [check] | `logs`" });
    const drawn = await draw(made);
    expect(row(drawn, made.disk).props.accessibilityActions).toContainEqual({
      name: "copy",
      label: "Copy link",
    });
    await choose((await hold(drawn, made.disk))!, "Copy link");
    await settle(() => native.announced.includes("Copied link"));
    expect(native.copied).toEqual([taskLinkMarkdown(made.chat.task(), made.gatewayId)]);
    expect(drawn.commands).toEqual([]);
  });

  it("F-424 F-670: the bot's own row offers only Copy link when listed", async () => {
    const made = await phone();
    const drawn = await draw(made, { split: true });
    // The page's creature is drawn large on the centre line; the main task row's stays as cropped.
    const faces = drawn.renderer.root
      .findAll((node) => (node.type as unknown) === "Avatar")
      .map((node) => [node.props.size, node.props.centred === true]);
    expect(faces).toEqual([
      [64, true],
      [22, false],
    ]);
    expect(row(drawn, made.main).props.accessibilityLabel).toBe(
      `Otto, ${timeOf(drawn, made.main)}`,
    );
    expect((await hold(drawn, made.main))?.titles).toEqual(["Copy link"]);
    expect(row(drawn, made.main).props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy link" },
    ]);
  });

  it("F-670: Copy link checks a title for credentials before Markdown changes punctuation", async () => {
    const secret = "device_token_for_copy_test";
    const made = await phone({ disk: `Report ${secret}` });
    const drawn = await draw(made, { redact: (text) => text.replaceAll(secret, REDACTED) });
    await choose((await hold(drawn, made.disk))!, "Copy link");
    await settle(() => native.announced.includes("Couldn't copy."));
    expect(native.copied).toEqual([]);
  });
});

describe("swiping a task, and holding one beside a chat (F-696)", () => {
  it("F-696: a swipe left on a task in its bot's list shows Archive; it archives, and the line after offers Restore, which brings it back", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const { disk } = made;
    expect(all(drawn, `swipe-settle-${disk}`)).toHaveLength(0);
    await swipeRow(drawn.renderer, `${drawn.prefix}${disk}`, 120);
    expect(textOf(one(drawn, `swipe-settle-${disk}`))).toBe("Settle");
    await press(one(drawn, `swipe-settle-${disk}`));
    await settle(() => all(drawn, `task-${disk}`).length === 0);
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: disk, stop: false }]);
    expect(notice(drawn)).toBe("Settled “Disk space”");
    expect(native.announced.filter((words) => words === "Settled “Disk space”")).toHaveLength(1);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${disk}`).length === 1);
    expect(made.chat.sent("task.restore")).toEqual([{ taskId: disk }]);
  });

  it("F-696: a swipe's Archive on a task with a run going asks Stop and archive first, and Cancel sends nothing", async () => {
    const made = await phone({ running: ["disk"] });
    const drawn = await draw(made);
    await swipeRow(drawn.renderer, `${drawn.prefix}${made.disk}`, 120);
    await press(one(drawn, `swipe-settle-${made.disk}`));
    await settle(() => native.alerts.length === 1);
    expect(native.alerts.map((asked) => asked.title)).toEqual(["Stop and settle “Disk space”?"]);
    await answer("Cancel");
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
    expect(all(drawn, `task-${made.disk}`)).toHaveLength(1);
  });

  it("F-696: beside a chat, holding a task opens the sheet its bot's list has, and a swipe archives the open one and closes its chat", async () => {
    const made = await phone();
    const own = (await hold(await draw(made), made.backups))!;
    const drawn = await draw(made, { list: true, openKey: made.disk });
    const beside = (await hold(drawn, made.backups))!;
    expect(beside.menu.rows).toEqual(own.menu.rows);
    expect(row(drawn, made.backups).props.accessibilityActions).toEqual(
      expect.arrayContaining([{ name: "archive", label: "Settle: find it again under Settled." }]),
    );
    await swipeRow(drawn.renderer, `${drawn.prefix}${made.disk}`, 120);
    await press(one(drawn, `swipe-settle-${made.disk}`));
    await settle(() => all(drawn, `pane-task-${made.disk}`).length === 0);
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: made.disk, stop: false }]);
    expect(drawn.gone).toEqual([made.disk]);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(notice(drawn)).toBe("Settled “Disk space”");
  });

  it("F-696: beside a chat, a tap on the open task's swiped row closes the swipe and opens nothing", async () => {
    const made = await phone();
    const drawn = await draw(made, { list: true, openKey: made.disk });
    await swipeRow(drawn.renderer, `${drawn.prefix}${made.disk}`, 120);
    expect(all(drawn, `swipe-settle-${made.disk}`)).toHaveLength(1);
    await press(row(drawn, made.disk));
    expect(all(drawn, `swipe-settle-${made.disk}`)).toHaveLength(0);
    expect(drawn.opened).toEqual([]);
  });

  it("F-696: on the open Duo, Stop and archive on the open task closes its chat, and the bot's list shown in its place keeps the line, whose Restore brings the task back", async () => {
    const made = await phone({ running: ["disk"] });
    const drawn = await draw(made, { list: true, openKey: made.disk, closesToTasks: true });
    await swipeRow(drawn.renderer, `${drawn.prefix}${made.disk}`, 120);
    await press(one(drawn, `swipe-settle-${made.disk}`));
    await settle(() => native.alerts.length === 1);
    await answer("Stop and settle");
    // The list beside the chat went with the chat: Otto's own list is drawn now.
    await settle(() => all(drawn, `task-${made.backups}`).length === 1);
    expect(all(drawn, "conversation-list")).toHaveLength(0);
    expect(drawn.gone).toEqual([made.disk]);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${made.disk}`).length === 1);
    expect(made.chat.sent("task.restore")).toEqual([{ taskId: made.disk }]);
  });
});

describe("the circle at a task's left (#3602)", () => {
  it("#3602: a tap checks it, a second tap takes it back; left alone it settles, and Undo reopens it", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const { disk } = made;
    const circle = () => one(drawn, `settle-${disk}`);
    expect(circle().props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "Settle Disk space",
      accessibilityState: { checked: false },
    });
    expect(circle().props.style.width).toBe(44);
    // The bot's Main has none.
    expect(all(drawn, `settle-${made.main}`)).toHaveLength(0);
    await press(circle());
    expect(circle().props.accessibilityState).toEqual({ checked: true });
    await press(circle());
    expect(circle().props.accessibilityState).toEqual({ checked: false });
    await act(() => sleep(1700));
    expect(writes(made)).toEqual([]);
    await press(circle());
    await act(() => sleep(1000));
    expect(made.chat.sent("task.archive")).toEqual([]);
    await settle(() => all(drawn, `task-${disk}`).length === 0);
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: disk, stop: false }]);
    expect(notice(drawn)).toBe("Settled “Disk space”");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(textOf(one(drawn, "task-notice-restore"))).toBe("Undo");
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${disk}`).length === 1);
    expect(made.chat.sent("task.restore")).toEqual([{ taskId: disk }]);
  });

  it("#8882: Undo puts a settled chat back unread when it was, and read when it was read", async () => {
    const made = await phone();
    const { client } = made.chat.me;
    const task = (key: string) =>
      client.state.tasksByBot[made.chat.botId]?.find((each) => each.key === key);
    const drawn = await draw(made);
    await act(() =>
      made.chat.me.apply({
        ...{ type: "markTask", key: made.disk, unread: true, opened: false },
        stamp: stamp(client),
      }),
    );
    await settle(() => task(made.disk)?.unread === true);
    expect(task(made.backups)?.unread).toBe(false);
    for (const key of [made.backups, made.disk]) {
      await press(one(drawn, `settle-${key}`));
      await settle(() => all(drawn, `task-${key}`).length === 0);
      await settle(() => all(drawn, "task-notice-restore").length === 1);
      await press(one(drawn, "task-notice-restore"));
      await settle(() => all(drawn, `task-${key}`).length === 1);
    }
    await settle(() => task(made.disk)?.unread === true);
    expect(task(made.backups)?.unread).toBe(false);
  });

  it("#3602: on a task with a run going it is the working ring, and a tap settles and stops nothing", async () => {
    const made = await phone({ running: ["disk"] });
    const drawn = await draw(made);
    const circle = one(drawn, `settle-${made.disk}`);
    expect(circle.findAll((node) => node.props.testID === "state-working").length).toBeGreaterThan(
      0,
    );
    expect(circle.props.accessibilityHint).toBe("This task is still working. Stop it first.");
    await press(circle);
    expect(notice(drawn)).toBe("This task is still working. Stop it first.");
    await act(() => sleep(1700));
    expect(native.alerts).toEqual([]);
    expect(writes(made)).toEqual([]);
  });

  it("#3602: a list that goes while its circle is checked settles the task then, as the desktop's circle does at once", async () => {
    const made = await phone();
    const drawn = await draw(made);
    await press(one(drawn, `settle-${made.disk}`));
    await act(async () => drawn.renderer.unmount());
    await act(() => sleep(100));
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: made.disk, stop: false }]);
  });
});

describe("the circle's moment, ended by another way (#3602)", () => {
  it("#3602: a task settled by a swipe while its circle waited, then reopened, is not settled again", async () => {
    const made = await phone();
    const drawn = await draw(made);
    await press(one(drawn, `settle-${made.disk}`));
    await swipeRow(drawn.renderer, `${drawn.prefix}${made.disk}`, 120);
    await press(one(drawn, `swipe-settle-${made.disk}`));
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${made.disk}`).length === 1);
    await act(() => sleep(1700));
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: made.disk, stop: false }]);
    expect(one(drawn, `settle-${made.disk}`).props.accessibilityState).toEqual({ checked: false });
  });

  it("#3602: the folded Settled group counts a task settled after it was opened and closed", async () => {
    const made = await phone({ archived: true });
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, "archived-list").length === 1);
    await act(() => sleep(50));
    await press(one(drawn, "archived-toggle"));
    expect(textOf(one(drawn, "archived-count"))).toBe("1");
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => textOf(one(drawn, "archived-count")) === "2");
  });
});

describe("the line after a settle, floating over the bot's list (#4820)", () => {
  it("#4820: the line takes no room in the bot's list, so the open Settled group's rows stay where they are as it comes and goes, and the list keeps room to scroll its last row clear of it", async () => {
    const made = await phone({ archived: true });
    const drawn = await draw(made);
    const list = () => one(drawn, `bot-tasks-${made.chat.botId}`);
    // Everything with an id in the bot's list, in the order the list draws it.
    const ids = () =>
      list()
        .findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string")
        .map((node) => node.props.testID as string);
    const room = () => list().props.contentContainerStyle.paddingBottom as number;
    const bare = room();
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
    await swipeRow(drawn.renderer, `task-${made.disk}`, 120);
    await press(one(drawn, `swipe-settle-${made.disk}`));
    await settle(
      () =>
        all(drawn, "task-notice-restore").length === 1 &&
        all(drawn, `archived-task-${made.disk}`).length === 1,
    );
    const shown = ids();
    expect(shown.filter((id) => id.startsWith("task-notice"))).toEqual([]);
    // Laid out over the list's foot, the line makes room at the list's end, and only there.
    await act(async () =>
      one(drawn, "task-notice-float").props.onLayout({
        nativeEvent: { layout: { x: 0, y: 700, width: 390, height: 96 } },
      }),
    );
    expect(ids()).toEqual(shown);
    expect(room()).toBe(bare + 96);
    await settle(() => all(drawn, "task-notice").length === 0);
    expect(ids()).toEqual(shown);
    expect(room()).toBe(bare + 96);
  });
});

describe("Delete (F-278)", () => {
  it.each(["failed read", "older read", "no apps"])(
    "#7853: Delete warns only when apps are possible and their count is unknown (%s)",
    async (why) => {
      const made = await phone();
      if (why === "no apps")
        made.chat.me.client.store.update((state) => ({
          ...state,
          connection: { ...state.connection, apps: false, appsStay: false },
        }));
      const drawn = await draw(made, {
        answer: (command, result) => {
          if (command.type !== "waitingToSettle") return result;
          if (why === "older read") return { count: 0, last: null, older: true };
          throw new Error("Read failed.");
        },
      });
      await choose((await hold(drawn, made.disk))!, "Delete…");
      const message = native.alerts[0]!.message;
      if (why === "no apps") expect(message).not.toContain("app");
      else
        expect(message).toContain(
          "Apps made here that you haven't saved may go too. Saved apps stay in Apps.",
        );
      await answer("Delete");
      await settle(() => made.chat.sent("task.delete").length === 1);
      expect(made.chat.sent("task.delete")[0]).not.toHaveProperty("reviewedApps");
    },
  );

  it.each(["starts", "ends"])(
    "#7853: Delete describes the run as it is when the count arrives (run %s)",
    async (change) => {
      const made = await phone({ running: change === "ends" ? ["disk"] : [], reply: "Done." });
      const drawn = await draw(made);
      const { chat, disk } = made;
      chat.held.hold((frame) => frame.t === "answer");
      await (await hold(drawn, disk))!.choose("Delete…");
      await settle(() => chat.held.waiting().length > 0);
      if (change === "ends") await act(() => made.pace.next());
      else await act(() => working(made, disk));
      await settle(() => chat.task().status === (change === "ends" ? "done" : "running"));
      await act(() => chat.held.release());
      expect(native.alerts).toHaveLength(1);
      expect(native.alerts[0]!.message.includes("Its run is stopped first.")).toBe(
        change === "starts",
      );
      expect(chat.sent("task.delete")).toEqual([]);
    },
  );

  it.each(["task", "connection"])(
    "#7853: Delete explains a changed %s while counting apps",
    async (change) => {
      const made = await phone();
      const drawn = await draw(made);
      const { chat, disk } = made;
      chat.held.hold((frame) => frame.t === "answer");
      await (await hold(drawn, disk))!.choose("Delete…");
      await settle(() => chat.held.waiting().length > 0);
      if (change === "task") {
        const other = await another(made);
        await act(() => other.apply({ type: "deleteTask", key: disk, stamp: stamp(other.client) }));
        await settle(() => all(drawn, `task-${disk}`).length === 0);
      } else {
        await act(async () =>
          chat.me.client.store.update((state) => ({
            ...state,
            connection: { ...state.connection, gatewayId: "another-computer" },
          })),
        );
      }
      await act(() => chat.held.release());
      expect(native.alerts).toEqual([]);
      expect(notice(drawn)).toBe(change === "task" ? CHANGED : CONNECTION);
      expect(chat.sent("task.delete")).toEqual([]);
    },
  );

  it("#7853: a late Stop and settle read leaves a newer Delete question in charge", async () => {
    const made = await phone({ running: ["disk"] });
    const drawn = await draw(made);
    const { chat, disk, backups } = made;
    chat.held.hold((frame) => frame.t === "answer" && chat.held.waiting().length === 0);
    await choose((await hold(drawn, disk))!, "Stop and settle…");
    await settle(() => chat.held.waiting().length === 1);
    await choose((await hold(drawn, backups))!, "Delete…");
    await act(() => chat.held.release());
    expect(native.alerts.map((question) => question.title)).toEqual(["Delete “Backups”?"]);
    await answer("Delete");
    await settle(() => chat.sent("task.delete").length === 1);
    expect(chat.sent("task.delete")[0]).toMatchObject({ taskId: backups });
    expect(chat.sent("task.archive")).toEqual([]);
  });

  it("#7842: a message from another device keeps the chat until a second Delete", async () => {
    const made = await phone({ reply: "Done." });
    const other = await another(made);
    const drawn = await draw(made);
    const { chat, disk } = made;
    const seen = chat.me.client.seen();
    await choose((await hold(drawn, disk))!, "Delete…");
    await act(async () => {
      await working(made, disk, other);
      await made.pace.next();
      await other.apply({
        type: "renameTask",
        key: disk,
        label: "Storage",
        stamp: stamp(other.client),
      });
    });
    await settle(() => chat.task().status === "done" && chat.task().title === "Storage");
    const now = chat.me.client.seen();
    await answer("Delete");
    await settle(() => native.alerts.length === 2);
    expect(native.alerts[1]).toMatchObject({
      title: "Delete “Storage”?",
      message: expect.stringContaining("This chat has new messages."),
    });
    expect(chat.sent("task.delete")).toEqual([{ taskId: disk, seen }]);
    expect(chat.task().preview).toBe("Done.");
    await answer("Delete");
    await settle(() => all(drawn, `task-${disk}`).length === 0);
    expect(chat.sent("task.delete")[1]).toEqual({ taskId: disk, seen: now });
  });

  it("F-278: asks first in the desktop's words; Cancel sends nothing; Delete deletes, and takes the task's draft and held words with it", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const disk = draftOf(made, made.disk);
    const backups = draftOf(made, made.backups);
    await drawn.drafts.ready;
    // Words on their way to the engine, then a new draft typed after them.
    drawn.drafts.hold(disk, "Words on their way");
    drawn.drafts.set(disk, "Unsent words about the disk");
    drawn.drafts.set(backups, "A draft for the backups");
    expect(drawn.drafts.get(disk)).toBe("Unsent words about the disk");
    await choose((await hold(drawn, made.disk))!, "Delete…");
    expect(native.alerts).toEqual([
      {
        title: "Delete “Disk space”?",
        message:
          "This removes the task, its conversation and Otto's notes on it from your computer, with Clawtrate's copies of the files sent in it. It can't be undone. Anything else Otto saved to its memory or folder stays.",
        buttons: [
          { text: "Cancel", style: "cancel", onPress: expect.any(Function) },
          { text: "Delete", style: "destructive", onPress: expect.any(Function) },
        ],
        options: { userInterfaceStyle: "light" },
      },
    ]);
    await answer("Cancel");
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
    expect(drawn.drafts.get(disk)).toBe("Unsent words about the disk");
    const seen = made.chat.me.client.seen();
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, `task-${made.disk}`).length === 0 && native.announced.length > 0);
    expect(writes(made)).toEqual([{ kind: "task.delete", payload: { taskId: made.disk, seen } }]);
    expect(native.announced).toContain("Deleted Disk space.");
    expect(drawn.drafts.get(disk)).toBe("");
    expect(drawn.drafts.get(backups)).toBe("A draft for the backups");
  });

  it("F-278: a working task's question says its run is stopped first, and it is", async () => {
    const made = await phone({ running: ["disk"] });
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    expect(native.alerts[0]!.message).toBe(
      "This removes the task, its conversation and Otto's notes on it from your computer, with Clawtrate's copies of the files sent in it. It can't be undone. Anything else Otto saved to its memory or folder stays.\n\nIts run is stopped first.",
    );
    await answer("Delete");
    await settle(() => all(drawn, `task-${made.disk}`).length === 0);
    expect(writes(made).map((each) => each.kind)).toEqual(["task.delete"]);
  });

  it("F-278: the open chat of a task deleted here goes back to the list, with a line saying so", async () => {
    const made = await phone();
    const drawn = await draw(made, { openKey: made.disk });
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    expect(drawn.gone).toEqual([made.disk]);
    expect(notice(drawn)).toBe("Deleted Disk space.");
  });

  it("F-278: a task deleted here whose chat the list already hid has its chat closed for good, with no line about a chat not shown", async () => {
    const made = await phone();
    // No chat beside the list: the task's route may still name it, as when the list left first.
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    expect(drawn.gone).toEqual([made.disk]);
    expect(all(drawn, "task-notice-text")).toHaveLength(0);
  });

  it("F-278: a task deleted before this launch has read the drafts kept from the last takes its draft and held words with it", async () => {
    const made = await phone();
    const client = made.chat.me.client;
    const disk = draftOf(made, made.disk);
    // The last launch: words on their way, and a draft typed after them, kept on this iPhone.
    const storage = memoryStorage();
    const last = createDrafts(storage, client.store);
    await last.ready;
    last.hold(disk, "Words on their way");
    last.set(disk, "Unsent words about the disk");
    const kept = () => [...storage.data.values()].join("\n");
    await settle(() => kept().includes("Words on their way") && kept().includes("Unsent words"));
    // This launch reads them only after the Delete is answered and done on the engine.
    const reading = deferred<void>();
    const drafts = createDrafts(
      { ...storage, get: (key) => reading.promise.then(() => storage.get(key)) },
      client.store,
    );
    const drawn = await draw(made, {}, drafts);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(
      () =>
        made.chat.sent("task.delete").length === 1 &&
        native.announced.includes("Deleted Disk space."),
    );
    reading.resolve();
    await act(async () => {
      await drafts.ready;
      await sleep(20);
    });
    expect(drafts.get(disk)).toBe("");
    expect(kept()).not.toContain("Words on their way");
    expect(kept()).not.toContain("Unsent words");
  });

  it("F-424: deleting the last task keeps the bot's main conversation available outside the task list", async () => {
    const made = await phone({ backups: null });
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, `task-${made.disk}`).length === 0);
    const tasks = made.chat.me.client.state.tasksByBot[made.chat.botId]!;
    expect(tasks.map((task) => task.key)).toEqual([made.main]);
    expect(all(drawn, `task-${made.main}`)).toHaveLength(0);
  });
});

describe("what a removal leaves, and what it says (#1282)", () => {
  it("F-277: Restore from the line right after an archive goes, though the open Archived group was read before it", async () => {
    const made = await phone({ archived: true });
    let reads = 0;
    const drawn = await draw(made, {
      // The group's next read doesn't come before Restore is pressed.
      hang: (command) => command.type === "listArchived" && (reads += 1) > 1,
      answer: (command, result) => (command.type === "archiveTask" ? { stoppedRun: true } : result),
    });
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${made.disk}`).length === 1);
    expect(made.chat.sent("task.restore").at(-1)).toEqual({ taskId: made.disk });
  });

  it("F-277: an archive refused late because its task works opens no question over a newer one: the line says it", async () => {
    const made = await phone();
    const other = await another(made);
    const drawn = await draw(made);
    // Another device starts a run the list doesn't show yet: what the engine says waits.
    made.chat.held.hold();
    await working(made, made.disk, other);
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => made.chat.sent("task.archive").length === 1);
    const seen = made.chat.me.client.seen();
    await choose((await hold(drawn, made.backups))!, "Delete…");
    expect(native.alerts[0]!.message).toContain(
      "Apps made here that you haven't saved may go too. Saved apps stay in Apps.",
    );
    await act(() => made.chat.held.release());
    await settle(() => native.announced.some((said) => said.includes(ACTIVE_RUN_MESSAGE)));
    expect(native.alerts).toHaveLength(1);
    expect(notice(drawn)).toBe(`Couldn't settle Disk space. ${ACTIVE_RUN_MESSAGE}`);
    // The newer question still acts.
    await answer("Delete");
    await settle(() => made.chat.sent("task.delete").length === 1);
    expect(made.chat.sent("task.delete")).toEqual([{ taskId: made.backups, seen }]);
  });

  it("F-278: a Delete the engine refuses says Couldn't delete with why, and the task stays listed", async () => {
    const made = await phone();
    // The engine refuses the next delete this phone sends: it names no task it has.
    made.chat.held.rewrite = (frame) => {
      if (frame.kind !== "task.delete") return;
      made.chat.held.rewrite = null;
      (frame.payload as Record<string, unknown>).taskId = "no-such-task";
    };
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-text").length === 1);
    expect(notice(drawn)).toBe("Couldn't delete Disk space. That task does not exist.");
    expect(native.announced).toContain(notice(drawn));
    expect(native.announced).not.toContain("Deleted Disk space.");
    expect(all(drawn, `task-${made.disk}`)).toHaveLength(1);
    expect(made.chat.task().title).toBe("Disk space");
    expect(drawn.gone).toEqual([]);
  });

  it("F-278: a deleted task's draft whose store write fails is said and tried again", async () => {
    const made = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, made.chat.me.client.store);
    await drafts.ready;
    drafts.set(draftOf(made, made.disk), "Half a thought");
    await act(() => sleep(10));
    let tries = 0;
    storage.set = async () => {
      tries += 1;
      throw new Error("Keychain unavailable");
    };
    storage.delete = async () => {
      tries += 1;
      throw new Error("Keychain unavailable");
    };
    const drawn = await draw(made, {}, drafts);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => tries === 2);
    await act(() => sleep(10));
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
  });

  it("F-278: deleting the open task keeps the line that its draft couldn't be cleared, with Try again, which clears it", async () => {
    const made = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, made.chat.me.client.store);
    await drafts.ready;
    drafts.set(draftOf(made, made.disk), "Half a thought");
    await act(() => sleep(10));
    const set = storage.set.bind(storage);
    const remove = storage.delete.bind(storage);
    let broken = true;
    storage.set = async (key, value) => {
      if (broken) throw new Error("Keychain unavailable");
      return set(key, value);
    };
    storage.delete = async (key) => {
      if (broken) throw new Error("Keychain unavailable");
      return remove(key);
    };
    const drawn = await draw(made, { openKey: made.disk }, drafts);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    await act(() => sleep(10));
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
    broken = false;
    await press(one(drawn, "task-notice-retry"));
    await act(() => sleep(10));
    expect(all(drawn, "task-notice")).toHaveLength(0);
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
  });

  /** Disk space deleted while the store lets go of nothing: the line offers Try again. */
  async function draftKept(drawnWith: Parameters<typeof draw>[1] = {}) {
    const made = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, made.chat.me.client.store);
    await drafts.ready;
    const disk = draftOf(made, made.disk);
    drafts.set(disk, "Half a thought");
    await act(() => sleep(10));
    const [set, remove] = [storage.set.bind(storage), storage.delete.bind(storage)];
    const store = { write: (): Promise<void> => Promise.reject(new Error("Keychain unavailable")) };
    storage.set = (key, value) => store.write().then(() => set(key, value));
    storage.delete = (key) => store.write().then(() => remove(key));
    const drawn = await draw(made, drawnWith, drafts);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-retry").length === 1);
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
    return { ...made, made, drawn, drafts, disk, store };
  }

  it("F-278: Try again once the app is behind other apps clears nothing and can be pressed again", async () => {
    const { drawn, drafts, disk, store } = await draftKept();
    store.write = async () => {};
    drafts.set(disk, "Words since");
    native.appState = "background";
    await press(one(drawn, "task-notice-retry"));
    await act(() => sleep(10));
    expect(drafts.get(disk)).toBe("Words since");
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.connectionChanged);
    native.appState = "active";
    await press(one(drawn, "task-notice-retry"));
    await act(() => sleep(10));
    expect(drafts.get(disk)).toBe("");
    expect(all(drawn, "task-notice")).toHaveLength(0);
  });

  it("F-278: a Try again that settles late leaves a newer line, whether it cleared the draft or not", async () => {
    for (const cleared of [true, false]) {
      const { made, drawn, store } = await draftKept({
        answer: (command, result) =>
          command.type === "archiveTask" ? { stoppedRun: true } : result,
      });
      const wrote = deferred<void>();
      store.write = () => wrote.promise;
      await press(one(drawn, "task-notice-retry"));
      await choose((await hold(drawn, made.backups))!, "Settle");
      await settle(() => all(drawn, "task-notice-restore").length === 1);
      if (cleared) wrote.resolve();
      else wrote.reject(new Error("Keychain unavailable"));
      await act(() => sleep(10));
      expect(all(drawn, "task-notice-restore")).toHaveLength(1);
    }
  });
});

const CHANGED =
  "This task changed since it was shown, so nothing was sent. Look again, then try again.";
const CONNECTION =
  "The connection changed since this screen was read, so nothing was sent. Look again, then try again.";

describe("bound to the screen and task it was opened for", () => {
  it("a choice that arrives once the app is behind other apps sends nothing and says why", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const sheet = (await hold(drawn, made.disk))!;
    native.appState = "background";
    await choose(sheet, "Settle");
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
    expect(notice(drawn)).toBe(CONNECTION);
  });

  it("a choice made once the list has gone sends nothing", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const sheet = (await hold(drawn, made.disk))!;
    await act(async () => drawn.renderer.unmount());
    await choose(sheet, "Settle");
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
  });

  it("F-277: a task restored from Archived and archived again shows there", async () => {
    const made = await phone({ archived: true });
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
    // A tap on a settled row reopens it and opens its chat, as the desktop's does.
    await press(one(drawn, `archived-task-${made.backups}`));
    await settle(() => all(drawn, `task-${made.backups}`).length === 1);
    expect(all(drawn, `archived-task-${made.backups}`)).toHaveLength(0);
    expect(drawn.opened).toEqual([made.backups]);
    await choose((await hold(drawn, made.backups))!, "Settle");
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
  });
});

/** `count` more of Otto's tasks settled, the newest first as the engine lists them. */
async function settledMany(made: Phone, count: number): Promise<string[]> {
  const { client } = made.chat.me;
  const keys: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const { made: ids } = await client.command("task.create", {
      botId: made.chat.botId,
      title: `Check ${n + 1} of the disks`,
    });
    const taskId = (ids as string[])[0]!;
    made.chat.clock.step(1);
    await client.command("task.archive", { taskId, stop: false });
    keys.unshift(taskId);
  }
  await settle(() => made.chat.bot().archivedTasks === count);
  return keys;
}

describe("settled tasks past the newest 50 (#5574)", () => {
  const settledRows = (drawn: Drawn) =>
    all(drawn, "archived-list")[0]!
      .findAll((node) => String(node.props.testID).startsWith("archived-task-"))
      .filter((node) => typeof node.type === "string")
      .map((node) => (node.props.testID as string).slice("archived-task-".length));

  it("#8327: Settled keeps both pages in view while it reads again after a deletion on another device", async () => {
    const made = await phone({ backups: null });
    const keys = await settledMany(made, 53);
    const other = await another(made);
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => settledRows(drawn).length === 50);
    await press(one(drawn, "archived-older"));
    await settle(() => settledRows(drawn).length === 53);
    const { held } = made.chat;
    held.hold((frame) => frame.t === "answer");
    await act(() => other.apply({ type: "deleteTask", key: keys[0]!, stamp: stamp(other.client) }));
    await settle(() => held.waiting().length > 0);
    expect(settledRows(drawn)).toEqual(keys);
    await act(() => held.release());
    await settle(() => settledRows(drawn).length === 52);
    expect(settledRows(drawn)).toEqual(keys.slice(1));
    expect(textOf(one(drawn, "archived-count"))).toBe("52");
    expect(native.focused).toEqual([`archived-task-${keys[50]}`]);
  });

  it("#8327: a second page that comes back by itself leaves VoiceOver where it is", async () => {
    const made = await phone({ backups: null });
    const keys = await settledMany(made, 51);
    const other = await another(made);
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => settledRows(drawn).length === 50);
    await press(one(drawn, "archived-older"));
    await settle(() => settledRows(drawn).length === 51);
    await act(() => other.apply({ type: "deleteTask", key: keys[0]!, stamp: stamp(other.client) }));
    await settle(() => settledRows(drawn).length === 50);
    const { made: ids } = await other.client.command("task.create", {
      botId: made.chat.botId,
      title: "Another check",
    });
    await act(() =>
      other.client.command("task.archive", { taskId: (ids as string[])[0]!, stop: false }),
    );
    await settle(() => settledRows(drawn).length === 51);
    expect(native.focused).toEqual([`archived-task-${keys[50]}`]);
  });

  it("#5574: the row at the end says how many come next, and a press puts them under the ones shown, with VoiceOver on the first new one", async () => {
    const made = await phone({ backups: null });
    const keys = await settledMany(made, 103);
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => settledRows(drawn).length === 50);
    expect(textOf(one(drawn, "archived-list"))).not.toContain("Showing the 50 most recent.");
    const older = () => one(drawn, "archived-older");
    expect(textOf(older())).toBe("Show 50 more");
    expect(older().props.accessibilityRole).toBe("button");
    const first = settledRows(drawn);
    await press(older());
    await settle(() => settledRows(drawn).length === 100);
    expect(settledRows(drawn).slice(0, 50)).toEqual(first);
    expect(native.focused).toEqual([`archived-task-${keys[50]}`]);
    expect(textOf(older())).toBe("Show 3 more");
    await press(older());
    await settle(() => settledRows(drawn).length === 103);
    expect(settledRows(drawn)).toEqual(keys);
    expect(all(drawn, "archived-older")).toHaveLength(0);
    expect(native.focused.at(-1)).toBe(`archived-task-${keys[100]}`);
    // Each press read its page alone, after the last row shown.
    const reads = drawn.commands.filter((command) => command.type === "listArchived");
    expect(reads.map((read) => read.type === "listArchived" && read.after?.key)).toEqual([
      undefined,
      keys[49],
      keys[99],
    ]);
  });

  it("#5574: older tasks that can't be read say why under the list, which stays with its row, and a second press brings them", async () => {
    const made = await phone({ backups: null });
    const keys = await settledMany(made, 53);
    let fails = true;
    const drawn = await draw(made, {
      refuse: (command) =>
        fails && command.type === "listArchived" && command.after
          ? new Error(`Clawtrate isn't connected. ${SECRET}`)
          : null,
    });
    await press(one(drawn, "archived-toggle"));
    await settle(() => settledRows(drawn).length === 50);
    await press(one(drawn, "archived-older"));
    await settle(() => all(drawn, "archived-older-note").length === 1);
    const note = one(drawn, "archived-older-note");
    expect(textOf(note)).toBe(
      `Couldn't read the settled tasks. Clawtrate isn't connected. ${REDACTED}`,
    );
    expect(note.props.accessibilityRole).toBe("alert");
    expect(settledRows(drawn)).toEqual(keys.slice(0, 50));
    expect(textOf(one(drawn, "archived-older"))).toBe("Show 3 more");
    fails = false;
    await press(one(drawn, "archived-older"));
    await settle(() => settledRows(drawn).length === 53);
    expect(all(drawn, "archived-older-note")).toHaveLength(0);
    expect(all(drawn, "archived-older")).toHaveLength(0);
  });
});

describe("at the largest text size, in dark, and with Reduce Motion", () => {
  it("rows keep their whole titles and their actions, the rename sheet's controls wrap and keep 44-point targets, and the archived rows wrap", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const made = await phone({
      disk: "A long title that takes more than one line at this size",
      archived: true,
    });
    const drawn = await draw(made);
    expect(one(drawn, `task-title-${made.disk}`).props.numberOfLines).toBeUndefined();
    expect(row(drawn, made.disk).props.accessibilityActions).toHaveLength(7);
    await choose((await hold(drawn, made.disk))!, "Rename");
    expect(one(drawn, "rename-header").props.style).toMatchObject({
      flexDirection: "row",
      flexWrap: "wrap",
    });
    for (const id of ["rename-save", "rename-cancel"])
      expect(Object.assign({}, ...one(drawn, id).props.style({ pressed: false })).minHeight).toBe(
        44,
      );
    await press(one(drawn, "rename-cancel"));
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
    expect(
      one(drawn, `archived-task-${made.backups}`).props.style({ pressed: false }),
    ).toMatchObject({
      minHeight: 44,
      flexWrap: "wrap",
    });
  });

  it("in dark, the rename sheet and the field take the dark palette", async () => {
    const made = await phone();
    const drawn = await draw(made, { dark: true });
    await choose((await hold(drawn, made.disk))!, "Rename");
    const field = one(drawn, "rename-field");
    expect(field.props.style).toMatchObject({
      backgroundColor: DARK["bg-raised"],
      color: DARK.text,
    });
    expect(
      drawn.renderer.root.findByType("Modal" as never).findByType("SafeAreaView" as never).props
        .style,
    ).toMatchObject({ backgroundColor: DARK.bg });
  });

  it("with Reduce Motion, the rename sheet fades in; without it, it slides", async () => {
    const made = await phone();
    native.reduceMotion = true;
    const still = await draw(made);
    await choose((await hold(still, made.disk))!, "Rename");
    await act(() => sleep(0));
    expect(still.renderer.root.findByType("Modal" as never).props.animationType).toBe("fade");
    // Closed, nothing listens for Reduce Motion: the next sheet asks iOS again.
    await act(async () => still.renderer.unmount());
    native.reduceMotion = false;
    const moving = await draw(made);
    await choose((await hold(moving, made.disk))!, "Rename");
    await settle(
      () => moving.renderer.root.findByType("Modal" as never).props.animationType === "slide",
    );
  });
});

describe("acting only on the task as a choice saw it", () => {
  it("each question acts once", async () => {
    const made = await phone();
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    const asked = native.alerts.at(-1)!;
    await act(async () => {
      asked.buttons[1]!.onPress!();
      asked.buttons[1]!.onPress!();
    });
    await settle(() => made.chat.sent("task.delete").length === 1);
    await act(() => sleep(50));
    expect(made.chat.sent("task.delete")).toHaveLength(1);
  });

  it("a question answered Cancel acts on nothing after, and a second press says nothing", async () => {
    const made = await phone();
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Delete…");
    const asked = native.alerts.at(-1)!;
    await act(async () => {
      asked.buttons[0]!.onPress!();
      asked.buttons[1]!.onPress!();
    });
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
    expect(all(drawn, "task-notice")).toHaveLength(0);
  });

  it("F-056: Save once the app is behind other apps keeps the words and says the connection changed", async () => {
    const made = await phone();
    const drawn = await draw(made);
    await choose((await hold(drawn, made.disk))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Disk check"));
    native.appState = "background";
    await press(one(drawn, "rename-save"));
    expect(textOf(one(drawn, "rename-error"))).toBe(CONNECTION);
    expect(one(drawn, "rename-field").props.value).toBe("Disk check");
    await act(() => sleep(50));
    expect(writes(made)).toEqual([]);
  });

  it("F-277 F-278: an archived task restored elsewhere is neither deleted nor stopped from its old sheet", async () => {
    const made = await phone({ archived: true });
    const other = await another(made);
    const drawn = await draw(made);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${made.backups}`).length === 1);
    await act(async () =>
      one(drawn, `archived-task-${made.backups}`).props.onLongPress({ nativeEvent: {} }),
    );
    const sheet = native.sheets.at(-1)!;
    // Restored on another device, and a run started there.
    await act(async () => {
      await other.apply({ type: "restoreTask", key: made.backups, stamp: stamp(other.client) });
      await working(made, made.backups, other);
    });
    await settle(() => all(drawn, `task-${made.backups}`).length === 1);
    await choose(sheet, "Delete…");
    await act(() => sleep(50));
    expect(native.alerts).toEqual([]);
    expect(writes(made)).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
  });
});

describe("every word handed to the system is scrubbed", () => {
  it("a task whose title holds a credential shows none in the sheet, the questions, VoiceOver's actions, the rename field or what is announced", async () => {
    const made = await phone({
      disk: `Disk ${SECRET}`,
      backups: `Backups ${SECRET}`,
      running: ["backups"],
    });
    const drawn = await draw(made);
    const sheet = (await hold(drawn, made.disk))!;
    expect(sheet.menu.title).toBe(`Disk ${REDACTED}`);
    expect(JSON.stringify(row(drawn, made.disk).props.accessibilityActions)).not.toContain(SECRET);
    await choose(sheet, "Delete…");
    await choose((await hold(drawn, made.backups))!, "Stop and settle…");
    await settle(() => native.alerts.length === 2);
    expect(native.alerts.map((each) => each.title)).toEqual([
      `Delete “Disk ${REDACTED}”?`,
      `Stop and settle “Backups ${REDACTED}”?`,
    ]);
    expect(JSON.stringify(native.alerts)).not.toContain(SECRET);
    await choose((await hold(drawn, made.disk))!, "Rename");
    expect(one(drawn, "rename-field").props).toMatchObject({
      value: `Disk ${REDACTED}`,
      placeholder: `Disk ${REDACTED}`,
    });
    // Unchanged as shown, it sends nothing: the scrubbed title is never sent as a name.
    await press(one(drawn, "rename-save"));
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => native.announced.length > 0);
    expect(native.announced).toEqual([`Settled “Disk ${REDACTED}”`]);
  });

  it("an Archived group that can't be read says so in the composer's bounded, scrubbed words", async () => {
    const made = await phone({ archived: true });
    const drawn = await draw(made, {
      refuse: (command) =>
        command.type === "listArchived"
          ? new Error(`no list for ${SECRET} ${"x".repeat(9000)}`)
          : null,
    });
    await press(one(drawn, "archived-toggle"));
    await settle(
      () =>
        all(drawn, "archived-note").length === 1 &&
        textOf(one(drawn, "archived-note")).startsWith("Couldn't"),
    );
    const words = textOf(one(drawn, "archived-note"));
    expect(words).toMatch(
      new RegExp(`^Couldn't read the settled tasks\\. no list for ${REDACTED} x+$`),
    );
    expect(words).not.toContain(SECRET);
    expect(words.length).toBeLessThan(9000);
  });
});

describe("nothing a person presses does nothing without saying so", () => {
  it("F-277: the Restore line after an archive that stopped a run goes once the task is listed again, and after the desktop's time", async () => {
    const made = await phone();
    const other = await another(made);
    const drawn = await draw(made, {
      answer: (command, result) => (command.type === "archiveTask" ? { stoppedRun: true } : result),
    });
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(notice(drawn)).toBe("Settled. A run that had just started was stopped.");
    // Restored on another device: the line goes, and its Restore with it.
    await act(() =>
      other.apply({ type: "restoreTask", key: made.disk, stamp: stamp(other.client) }),
    );
    await settle(() => all(drawn, "task-notice").length === 0);

    // Archived again: the line goes by itself after the desktop's time.
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await act(() => sleep(1700));
    expect(all(drawn, "task-notice")).toHaveLength(0);
  });

  it("#8744: a refused rename's line stays, in full width at the largest text sizes, and its Try again opens Rename with the name typed", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const made = await phone();
    let refused = true;
    const drawn = await draw(made, {
      refuse: (command) =>
        command.type === "renameTask" && refused ? new Error("The disk is full.") : null,
    });
    await choose((await hold(drawn, made.disk))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Tomatoes"));
    await press(one(drawn, "rename-save"));
    await settle(() => all(drawn, "task-notice").length === 1);
    expect(notice(drawn)).toContain("The disk is full.");
    expect(one(drawn, "task-notice-words").props.style).toMatchObject({
      ...{ width: "100%", maxHeight: 844 / 3 },
    });
    await act(() => sleep(1700));
    await press(one(drawn, "task-notice-retry"));
    expect(all(drawn, "task-notice")).toHaveLength(0);
    expect(one(drawn, "rename-field").props.value).toBe("Tomatoes");
    refused = false;
    await press(one(drawn, "rename-save"));
    await settle(() => made.chat.sent("task.rename").length === 1);
    expect(made.chat.sent("task.rename")).toMatchObject([{ taskId: made.disk, title: "Tomatoes" }]);
  });

  it("F-277: Restore from the line restores that archive", async () => {
    const made = await phone();
    const drawn = await draw(made, {
      answer: (command, result) => (command.type === "archiveTask" ? { stoppedRun: true } : result),
    });
    await choose((await hold(drawn, made.disk))!, "Settle");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(one(drawn, "task-notice-restore").props.accessibilityLabel).toBe("Reopen Disk space");
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${made.disk}`).length === 1);
    expect(made.chat.sent("task.restore")).toEqual([{ taskId: made.disk }]);
  });
});

it("F-022: the open engine task stays unread through a reply and a re-render", async () => {
  const made = await phone({ running: ["disk"], reply: "Plenty of space." });
  const { chat, disk } = made;
  const drawn = await draw(made, { openKey: disk });
  await choose((await hold(drawn, disk))!, "Mark as unread");
  await settle(() => chat.task().unread === true);
  await made.pace.next();
  await settle(() => chat.task().status === "done");
  expect(chat.sent("task.mark")).toEqual([{ taskId: disk, unread: true }]);
  expect(chat.task().unread).toBe(true);
  expect((await hold(drawn, disk))?.titles).toContain("Mark as read");
});

it("F-022: leaving an engine task keeps it unread until the person opens it again", async () => {
  const made = await phone();
  const { chat, disk, backups } = made;
  const drawn = await draw(made, { openKey: disk });
  await choose((await hold(drawn, disk))!, "Mark as unread");
  await settle(() => chat.task().unread === true || chat.sent("task.mark").length > 1);
  await press(row(drawn, backups));
  expect(chat.sent("task.mark")).toEqual([{ taskId: disk, unread: true }]);
  expect(chat.task().unread).toBe(true);
  const ifMarkedAt = chat.task().unreadMarker;
  await press(row(drawn, disk));
  await settle(() => chat.task().unread === false);
  expect(chat.sent("task.mark")).toEqual([
    { taskId: disk, unread: true },
    { taskId: disk, unread: false, ifMarkedAt, readThrough: expect.any(Number) },
  ]);
});

it("F-022: another device's Mark as unread stays on the engine task open on the phone", async () => {
  const made = await phone();
  const { chat, disk } = made;
  await draw(made, { openKey: disk });
  await act(() => sleep(100));
  const before = chat.sent("task.mark").length;
  const other = await another(made);
  await other.apply({
    type: "markTask",
    key: disk,
    unread: true,
    opened: false,
    stamp: stamp(other.client),
  });
  const listed = () =>
    chat.me.client.state.tasksByBot[chat.botId]?.find((task) => task.key === disk)?.unread;
  await settle(() => listed() === true);
  await act(() => sleep(200));
  expect(chat.sent("task.mark").slice(before)).toEqual([]);
  expect(chat.task().unread).toBe(true);
  expect(listed()).toBe(true);
});

/** Only the newest tasks came, on a connection that then broke or didn't. */
const partly = (made: Phone, status: ClawtrateState["connection"]["status"]) =>
  act(async () =>
    made.chat.me.client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status },
      discovery: { ...state.discovery, status: "loading", partial: true, tasksRead: null },
    })),
  );

it("#8767: with only the newest tasks here, a bot's tasks say that the others load while connected, and offline that these are the most recent", async () => {
  const made = await phone();
  const drawn = await draw(made);
  const says = (words: string) =>
    drawn.renderer.root.findAll((node) => String(node.type) === "Text" && textOf(node) === words)
      .length;
  await partly(made, "connected");
  expect([says(TASK_WORDS.loading), says(LIST_WORDS.partial)]).toEqual([1, 0]);
  await partly(made, "reconnecting");
  expect([says(TASK_WORDS.loading), says(LIST_WORDS.partial)]).toEqual([0, 1]);
});
