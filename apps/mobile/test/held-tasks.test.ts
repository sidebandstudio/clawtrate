// Touching and holding a task on iPhone (#53), rendered: a bot's real task list over the real
// core client and bridge session, against the in-memory gateway core's own tests use, which here
// keeps its task rows and says each change with `sessions.changed`, as a gateway does. React
// Native's components are host elements that keep their props, as in composer.test.ts; the
// system's sheet and its alert are lists of what was asked of them, and a hold is the press-in
// and the long press iOS reports for it, and a swipe is what React Native's responder hears.
// Beside the list, the chat's real read of the open task (`useGatewayRead`), as on iPhone Duo
// unfolded; or, in its place, the list of every bot the open Duo shows beside a chat.

import {
  ACTIVE_RUN_MESSAGE,
  ARCHIVED_NOT_DELETED,
  DELETE_NOT_CONFIRMED,
  AttachmentStore,
  createBridgeSession,
  gatewayStamp,
  taskLinkMarkdown,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type TaskNameOutcome,
} from "@clawtrate/core";
import { createElement, Fragment, useState, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grantingGateway, openTask } from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import type * as TaskMenu from "../../../packages/ui/src/task-menu.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { createAttached } from "../src/attached.ts";
import { createArrangements } from "../src/arrangements.ts";
import { useGatewayRead } from "../src/gateway-read.ts";
import { REGENERATE_NAME_WAIT_MS } from "../src/components/TaskActions.tsx";
import { REDACTED } from "../src/host/secrets.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { BotTasks } from "../src/screens/BotTasks.tsx";
import { ConversationList } from "../src/screens/ConversationList.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK } from "../src/theme/tokens.ts";
import { TASK_ACTION_WORDS } from "../src/presentation/task-actions.ts";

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
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A credential the gateway echoes back: it is never shown. */
const SECRET = "device-token-7f3a9c2e";
const DISK = "agent:otto:disk";
const DASHBOARD = "agent:otto:dashboard:disk";
const BACKUPS = "agent:otto:backups";
const MAIN = "agent:otto:main";

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.appState = "active";
  native.dismissed = 0;
  native.alerts = [];
  native.reduceMotion = false;
  native.animationStarts = 0;
  native.animationStops = 0;
});
/** Screens drawn in a test, taken down after it so no read of theirs lands later. */
const shown: ReactTestRenderer[] = [];
/** Clients a test connected, stopped after it however it ended. */
const clients: ClawtrateClient[] = [];
afterEach(async () => {
  try {
    await act(async () => {
      for (const renderer of shown.splice(0)) renderer.unmount();
    });
  } finally {
    for (const client of clients.splice(0)) client.stop();
  }
});

type Row = Record<string, unknown> & { key: string };

/**
 * A gateway with Otto's tasks that keeps its rows as a gateway does: a patch, a delete or a create
 * changes them and says so with `sessions.changed`; a label in use is refused in the gateway's
 * words. `id` is the identity it names, which a test changes to stand in for another gateway
 * answering at the same address.
 */
function tasksGateway(initial: Row[], id = { value: "gateway-a" }) {
  const gateway = grantingGateway();
  gateway.handlers["gateway.identity.get"] = () => ({ deviceId: id.value });
  const rows = new Map<string, Row>(initial.map((row) => [row.key, { agentId: "otto", ...row }]));
  let at = 1_000;
  const listed = () => [...rows.values()].filter((row) => row.archived !== true);
  const changed = (row: Row) => gateway.emit("sessions.changed", { ...row, sessionKey: row.key });
  gateway.handlers["agents.list"] = () => ({
    defaultId: "main",
    agents: [
      { id: "main", identity: { name: "Juniper" } },
      { id: "otto", identity: { name: "Otto" } },
    ],
  });
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: listed(), hasMore: false },
  });
  gateway.handlers["sessions.list"] = (params) => {
    const { archived, agentId } = params as { archived?: boolean; agentId?: string };
    return {
      sessions: archived
        ? [...rows.values()].filter((row) => row.archived === true && row.agentId === agentId)
        : listed(),
      hasMore: false,
    };
  };
  gateway.handlers["sessions.describe"] = (params) => ({
    session: rows.get((params as { key: string }).key) ?? null,
  });
  gateway.handlers["sessions.patch"] = (params) => {
    const asked = params as Record<string, unknown> & { key: string };
    const row = rows.get(asked.key);
    if (!row) throw new GatewayError({ code: "INVALID_REQUEST", message: "no such session" });
    const next: Row = { ...row, updatedAt: (at += 1) };
    if (typeof asked.label === "string") {
      if ([...rows.values()].some((other) => other.key !== row.key && other.label === asked.label))
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: `label already in use: ${asked.label}`,
        });
      next.label = asked.label;
    }
    if (asked.unread === true) Object.assign(next, { unread: true, markedUnreadAt: at });
    if (asked.unread === false) {
      // A read that names the marker it saw leaves a later "Mark as unread" alone.
      if (
        "expectedMarkedUnreadAt" in asked &&
        (row.markedUnreadAt ?? null) !== asked.expectedMarkedUnreadAt
      )
        return { ok: true };
      Object.assign(next, { unread: false, markedUnreadAt: null });
    }
    if (typeof asked.archived === "boolean")
      Object.assign(next, {
        archived: asked.archived,
        archivedAt: asked.archived ? at : null,
        hasActiveRun: false,
      });
    rows.set(row.key, next);
    changed(next);
    return { ok: true };
  };
  gateway.handlers["sessions.delete"] = (params) => {
    const { key } = params as { key: string };
    rows.delete(key);
    gateway.emit("sessions.changed", { sessionKey: key, agentId: "otto", reason: "deleted" });
    return { ok: true };
  };
  gateway.handlers["sessions.create"] = (params) => {
    const { key } = params as { key: string };
    const row: Row = { key, agentId: "otto", sessionId: "s-main", updatedAt: (at += 1) };
    rows.set(key, row);
    changed(row);
    return { ok: true, key, sessionId: "s-main", entry: { sessionId: "s-main", updatedAt: at } };
  };
  // The gateway's own Stop of a task's runs, which no run this phone follows.
  gateway.handlers["chat.abort"] = (params) => {
    const { sessionKey } = params as { sessionKey: string };
    const row = rows.get(sessionKey);
    if (row) rows.set(sessionKey, { ...row, hasActiveRun: false });
    return { ok: true, aborted: true, runIds: [] };
  };
  return { gateway, rows, id };
}

const DISK_ROW: Row = { key: DISK, sessionId: "s-disk", label: "Disk space", updatedAt: 20 };
const DASHBOARD_ROW: Row = { ...DISK_ROW, key: DASHBOARD };
const BACKUPS_ROW: Row = { key: BACKUPS, sessionId: "s-backups", label: "Backups", updatedAt: 10 };

/** A phone paired with write (or only read) and Otto's tasks listed, the gateway named. */
async function phone(
  rows: Row[] = [DISK_ROW, BACKUPS_ROW],
  options: { read?: boolean; id?: { value: string }; requestTimeoutMs?: number } = {},
) {
  const made = tasksGateway(rows, options.id);
  const { client } = await openTask({
    gateway: made.gateway,
    key: rows[0]?.key ?? DISK,
    ...(options.read ? { held: READ_SCOPES } : {}),
    ...(options.requestTimeoutMs ? { client: { requestTimeoutMs: options.requestTimeoutMs } } : {}),
  });
  clients.push(client);
  await until(
    () =>
      client.state.connection.gatewayId === made.id.value &&
      (client.state.tasksByBot.otto?.length ?? 0) ===
        rows.filter((row) => row.archived !== true).length,
  );
  return { client, ...made };
}

type Drawn = {
  renderer: ReactTestRenderer;
  /** What a task row's test id starts with: its bot's list's, or the list beside a chat's. */
  prefix: string;
  commands: BridgeCommand[];
  drafts: Drafts;
  /** Tasks whose open chat went back to the list. */
  gone: string[];
  /** Tasks the list beside a chat opened. */
  opened: string[];
};

/** Otto's task list, drawn from the client's state; `openKey`'s chat beside it reads its task. */
async function draw(
  client: ClawtrateClient,
  screen: {
    openKey?: string;
    split?: boolean;
    dark?: boolean;
    refuse?: (c: BridgeCommand) => Error | null;
    /** What the app's runtime answers in place of core's, given core's answer. */
    answer?: (command: BridgeCommand, result: unknown) => unknown;
    regenerate?: () => Promise<TaskNameOutcome>;
    redact?: (text: string) => string;
    /** The list beside a chat, with `openKey` the chat's task, in place of Otto's list. */
    list?: boolean;
    /** As the open Duo does: the open task gone, its chat closes and Otto's list takes the pane. */
    closesToTasks?: boolean;
  } = {},
  drafts: Drafts = createDrafts(memoryStorage(), client.store),
): Promise<Drawn> {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const send = (command: BridgeCommand) => {
    commands.push(command);
    const refused = screen.refuse?.(command);
    if (refused) return Promise.reject(refused);
    if (command.type === "regenerateTaskName" && screen.regenerate) return screen.regenerate();
    const applied = session.apply(command);
    return screen.answer ? applied.then((result) => screen.answer!(command, result)) : applied;
  };
  const runtime = {
    client,
    send,
    redact: screen.redact ?? ((text: string) => text.replaceAll(SECRET, REDACTED)),
    readOn: () => null,
    drafts,
    questions: createQuestionDrafts(client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
    arrangements: createArrangements({ get: () => null, set: () => {} }),
  } as unknown as Runtime;
  const gone: string[] = [];
  const opened: string[] = [];
  function ChatReads({ state, taskKey }: { state: ClawtrateState; taskKey: string }) {
    const task = state.tasksByBot.otto?.find((each) => each.key === taskKey);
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
  function Live() {
    const [list, setList] = useState(screen.list === true);
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    const bot = state.bots.find((each) => each.id === "otto")!;
    return createElement(
      Fragment,
      null,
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
            openKey: screen.openKey ?? null,
            onBack: () => {},
            onProfile: () => {},
            onOpenTask: () => {},
            onOpenMain: screen.split ? () => {} : undefined,
            onTaskGone: (key: string) => void gone.push(key),
          }),
      screen.openKey ? createElement(ChatReads, { state, taskKey: screen.openKey }) : null,
    );
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor(screen.dark ? "dark" : "light") },
          createElement(Live),
        ),
      ),
    );
  });
  shown.push(renderer);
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
const titleOf = (drawn: Drawn, key: string) => textOf(one(drawn, `task-title-${key}`));
/** The time a row shows, which VoiceOver reads after its title and state (#1901). */
const timeOf = (drawn: Drawn, key: string) => textOf(one(drawn, `task-time-${key}`));
const settle = (check: () => boolean) => act(() => until(check));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));

/** Touch and hold a row: the press-in, then iOS's long press. The sheet it opened, if any. */
async function hold(drawn: Drawn, key: string): Promise<Sheet | undefined> {
  const before = native.sheets.length;
  await act(async () => {
    const target = row(drawn, key);
    target.props.onPressIn?.({ nativeEvent: {} });
    target.props.onLongPress?.({ nativeEvent: {} });
  });
  return native.sheets.length > before ? native.sheets.at(-1) : undefined;
}
/** Choose a sheet's option by its words. */
const choose = (sheet: Sheet, words: string) =>
  act(async () => {
    const index = sheet.options.options.indexOf(words);
    expect(index, words).toBeGreaterThanOrEqual(0);
    sheet.choose(index);
  });
/** Answer the last alert with the button of these words. */
const answer = (words: string) =>
  act(async () => {
    const asked = native.alerts.at(-1)!;
    const button = asked.buttons.find((each) => each.text === words);
    expect(button, words).toBeDefined();
    button!.onPress?.();
  });
/** The gateway's patches and deletes, as it was asked them. */
const writes = (gateway: FakeGateway) =>
  gateway.requests
    .filter((each) =>
      ["sessions.patch", "sessions.delete", "sessions.create"].includes(each.method),
    )
    .map((each) => ({ method: each.method, params: each.params }));
const notice = (drawn: Drawn) => textOf(one(drawn, "task-notice-text"));
type Responder = Record<
  | "onStartShouldSetResponderCapture"
  | "onMoveShouldSetResponder"
  | "onResponderGrant"
  | "onResponderMove"
  | "onResponderRelease",
  (touch: { nativeEvent: { pageX: number; pageY: number; timestamp: number } }) => boolean | void
>;
/** A swipe left across a task's row, as the responder of the row's swipeable wrapper hears it. */
async function swipeLeft(drawn: Drawn, key: string) {
  const handlers = drawn.renderer.root.find(
    (node) =>
      (node.type as unknown) === "Animated.View" &&
      node.findAll((inner) => inner.props.testID === `${drawn.prefix}${key}`).length > 0,
  ).props as Responder;
  const at = (pageX: number, timestamp: number) => ({
    nativeEvent: { pageX, pageY: 100, timestamp },
  });
  handlers.onStartShouldSetResponderCapture(at(300, 0));
  expect(handlers.onMoveShouldSetResponder(at(180, 50))).toBe(true);
  await act(async () => {
    handlers.onResponderGrant(at(180, 50));
    handlers.onResponderMove(at(180, 100));
    handlers.onResponderRelease(at(180, 150));
  });
}

describe("touching and holding a task on iPhone", () => {
  it("F-056 F-022 F-277 F-278: the sheet and VoiceOver actions offer Regenerate name after Rename for a task Clawtrate made", async () => {
    const { client } = await phone([DASHBOARD_ROW, BACKUPS_ROW]);
    const drawn = await draw(client, { dark: true });
    const sheet = await hold(drawn, DASHBOARD);
    expect(sheet?.options).toEqual({
      title: "Disk space",
      message: "Archive: ends anything running in this task.",
      options: [
        "Rename",
        "Regenerate name",
        "Mark as unread",
        "Copy link",
        "Archive",
        "Delete…",
        "Cancel",
      ],
      cancelButtonIndex: 6,
      destructiveButtonIndex: 5,
      userInterfaceStyle: "dark",
    });
    expect(row(drawn, DASHBOARD).props.accessibilityActions).toEqual([
      { name: "rename", label: "Rename" },
      { name: "regenerate", label: "Regenerate name" },
      { name: "mark", label: "Mark as unread" },
      { name: "copy", label: "Copy link" },
      { name: "archive", label: "Archive: ends anything running in this task." },
      { name: "delete", label: "Delete…" },
    ]);
    // A row's target is the 44-point task row, as before.
    expect(row(drawn, DASHBOARD).props.style({ pressed: false }).minHeight).toBe(44);
    // Cancel does nothing.
    await choose(sheet!, "Cancel");
    expect(drawn.commands).toEqual([]);
    expect((await hold(drawn, BACKUPS))?.options.options).not.toContain("Regenerate name");
    expect(row(drawn, BACKUPS).props.accessibilityActions).not.toContainEqual({
      name: "regenerate",
      label: "Regenerate name",
    });
    client.stop();
  });

  it("F-670: read access copies a listed task's Markdown link from its sheet", async () => {
    const value = "a".repeat(64);
    const { client } = await phone([{ ...DASHBOARD_ROW, label: "Disk [check] | `logs`" }], {
      read: true,
      id: { value },
    });
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DASHBOARD))!;
    expect(sheet.options.options).toEqual(["Copy link", "Cancel"]);
    expect(row(drawn, DASHBOARD).props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy link" },
    ]);
    await choose(sheet, "Copy link");
    await settle(() => native.announced.includes("Copied link"));
    expect(native.copied).toEqual([taskLinkMarkdown(client.state.tasksByBot.otto![0]!, value)]);
    expect(native.announced).toContain("Copied link");
    expect(drawn.commands).toEqual([]);
    expect(all(drawn, "archived-group")).toHaveLength(0);
    client.stop();
  });

  it("F-424 F-670: the bot's own row offers only Copy link when listed", async () => {
    const { client } = await phone([{ key: MAIN, sessionId: "s-main", updatedAt: 5 }]);
    const drawn = await draw(client, { split: true });
    // The page's creature is drawn large on the centre line; the main task row's stays as cropped.
    const faces = drawn.renderer.root
      .findAll((node) => (node.type as unknown) === "Avatar")
      .map((node) => [node.props.size, node.props.centred === true]);
    expect(faces).toEqual([
      [64, true],
      [22, false],
    ]);
    expect(row(drawn, MAIN).props.accessibilityLabel).toBe(`Otto, ${timeOf(drawn, MAIN)}`);
    expect((await hold(drawn, MAIN))?.options.options).toEqual(["Copy link", "Cancel"]);
    expect(row(drawn, MAIN).props.accessibilityActions).toEqual([
      { name: "copy", label: "Copy link" },
    ]);
    client.stop();
  });

  it("F-670: Copy link checks a title for credentials before Markdown changes punctuation", async () => {
    const secret = "device_token_for_copy_test";
    const { client } = await phone([{ ...DASHBOARD_ROW, label: `Report ${secret}` }], {
      read: true,
      id: { value: "a".repeat(64) },
    });
    const drawn = await draw(client, { redact: (text) => text.replaceAll(secret, REDACTED) });
    await choose((await hold(drawn, DASHBOARD))!, "Copy link");
    await settle(() => native.announced.includes("Couldn't copy."));
    expect(native.copied).toEqual([]);
    client.stop();
  });

  it("a hold during which the list scrolled opens nothing", async () => {
    const { client } = await phone();
    const drawn = await draw(client);
    await act(async () => {
      const target = row(drawn, DISK);
      target.props.onPressIn({ nativeEvent: {} });
      one(drawn, "bot-tasks-otto").props.onScroll();
      target.props.onLongPress({ nativeEvent: {} });
    });
    expect(native.sheets).toEqual([]);
    client.stop();
  });
});

describe("Rename (F-056)", () => {
  it("F-056: opens a sheet with the title in the field, focused and selected; Save shows the new name at once and the gateway gets it", async () => {
    const { client, gateway } = await phone();
    const reply = deferred<unknown>();
    const patch = gateway.handlers["sessions.patch"]!;
    gateway.handlers["sessions.patch"] = (params) => reply.promise.then(() => patch(params));
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    expect(one(drawn, "rename-field").props).toMatchObject({
      value: "Disk space",
      autoFocus: true,
      selectTextOnFocus: true,
      maxLength: 512,
    });
    for (const id of ["rename-save", "rename-cancel"])
      expect(Object.assign({}, ...one(drawn, id).props.style({ pressed: false })).minHeight).toBe(
        44,
      );
    await act(async () => one(drawn, "rename-field").props.onChangeText("  Disk\n check "));
    await press(one(drawn, "rename-save"));
    // At once, before the gateway answers, and the sheet is gone.
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    expect(titleOf(drawn, DISK)).toBe("Disk check");
    expect(row(drawn, DISK).props.accessibilityLabel).toBe(`Disk check, ${timeOf(drawn, DISK)}`);
    reply.resolve(null);
    await settle(
      () => client.state.tasksByBot.otto?.find((t) => t.key === DISK)?.title === "Disk check",
    );
    expect(gateway.calls("sessions.patch")).toEqual([{ key: DISK, label: "Disk check" }]);
    expect(titleOf(drawn, DISK)).toBe("Disk check");
    expect(native.announced).toContain("Renamed to Disk check.");
    client.stop();
  });

  it("F-056: refused, the old name comes back with the gateway's words, scrubbed of a credential", async () => {
    const { client } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Backups"));
    await press(one(drawn, "rename-save"));
    await settle(() => all(drawn, "task-notice-text").length === 1);
    expect(titleOf(drawn, DISK)).toBe("Disk space");
    expect(notice(drawn)).toBe(
      'Couldn\'t rename Disk space. Another task of this bot is already called "Backups".',
    );

    // The gateway's words carry this device's token: it is not shown.
    const leaky = await draw(client, {
      refuse: (command) =>
        command.type === "renameTask" ? new Error(`rejected for ${SECRET}`) : null,
    });
    await choose((await hold(leaky, DISK))!, "Rename");
    await act(async () => one(leaky, "rename-field").props.onChangeText("Disk check"));
    await press(one(leaky, "rename-save"));
    await settle(() => all(leaky, "task-notice-text").length === 1);
    expect(titleOf(leaky, DISK)).toBe("Disk space");
    expect(notice(leaky)).toBe(`Couldn't rename Disk space. rejected for ${REDACTED}`);
    client.stop();
  });

  it("F-056: a rename sent while an earlier one is on its way keeps its name when the earlier one is refused", async () => {
    const { client, gateway } = await phone();
    const first = deferred<void>();
    const second = deferred<void>();
    const patch = gateway.handlers["sessions.patch"]!;
    let patches = 0;
    gateway.handlers["sessions.patch"] = (params) => {
      patches += 1;
      if (patches === 1)
        return first.promise.then(() => {
          throw new GatewayError({ code: "INVALID_REQUEST", message: "refused just now" });
        });
      return second.promise.then(() => patch(params));
    };
    const drawn = await draw(client);
    const rename = async (label: string) => {
      await choose((await hold(drawn, DISK))!, "Rename");
      await act(async () => one(drawn, "rename-field").props.onChangeText(label));
      await press(one(drawn, "rename-save"));
    };
    await rename("Disk check");
    await settle(() => patches === 1);
    await rename("Disk report");
    expect(titleOf(drawn, DISK)).toBe("Disk report");
    // The first is refused: the second, still on its way, keeps its name.
    first.resolve();
    await settle(() => native.announced.some((words) => words.startsWith("Couldn't rename")));
    expect(notice(drawn)).toBe("Couldn't rename Disk space. refused just now");
    expect(titleOf(drawn, DISK)).toBe("Disk report");
    second.resolve();
    await settle(
      () => client.state.tasksByBot.otto?.find((t) => t.key === DISK)?.title === "Disk report",
    );
    expect(titleOf(drawn, DISK)).toBe("Disk report");
    client.stop();
  });

  it("an empty name says so and sends nothing; the same name, or Cancel, closes it and sends nothing", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("   "));
    await press(one(drawn, "rename-save"));
    expect(textOf(one(drawn, "rename-error"))).toBe("Name is empty.");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Disk space "));
    await press(one(drawn, "rename-save"));
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    await choose((await hold(drawn, DISK))!, "Rename");
    await press(one(drawn, "rename-cancel"));
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    expect(gateway.calls("sessions.patch")).toEqual([]);
    client.stop();
  });

  it("F-056: a rename made elsewhere shows live", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    const renamed = { ...rows.get(DISK)!, label: "Renamed on the desktop", updatedAt: 30 };
    rows.set(DISK, renamed);
    gateway.emit("sessions.changed", { ...renamed, sessionKey: DISK });
    await settle(() => titleOf(drawn, DISK) === "Renamed on the desktop");
    client.stop();
  });
});

describe("Regenerate name", () => {
  it.each([false, true])("shows the working row with Reduce Motion set to %s", async (reduce) => {
    native.reduceMotion = reduce;
    const key = DASHBOARD;
    const { client, gateway, rows } = await phone([DASHBOARD_ROW, BACKUPS_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { dark: !reduce, regenerate: () => pending.promise });
    const staleAction = row(drawn, key).props.onAccessibilityAction;

    expect(titleOf(drawn, key)).toBe("Disk space");
    expect(drawn.commands).toEqual([]);
    const menu = (await hold(drawn, key))!;
    expect(menu.options.userInterfaceStyle).toBe(reduce ? "light" : "dark");
    await choose(menu, "Regenerate name");
    expect(drawn.commands).toEqual([
      {
        type: "regenerateTaskName",
        key,
        sessionId: "s-disk",
        stamp: gatewayStamp(client.state.connection),
      },
    ]);
    expect(native.announced).toEqual(["Regenerating name"]);
    expect(titleOf(drawn, key)).toBe("Disk space");
    expect(row(drawn, key).props.accessibilityState.busy).toBe(true);
    expect(row(drawn, key).props.accessibilityLabel).toBe(
      `Disk space, working, ${timeOf(drawn, key)}`,
    );
    expect(row(drawn, BACKUPS).props.accessibilityState.busy).toBe(false);
    expect(all(drawn, "state-working")).toHaveLength(1);
    expect(native.animationStarts).toBe(reduce ? 0 : 1);
    const sheet = (await hold(drawn, key))!;
    expect(sheet.options.disabledButtonIndices).toEqual([1]);
    await choose(sheet, "Cancel");
    await act(async () => staleAction({ nativeEvent: { actionName: "regenerate" } }));
    expect(drawn.commands).toHaveLength(1);
    expect(native.announced).toEqual(["Regenerating name"]);

    await act(async () => pending.resolve({ status: "renamed", name: "Disk capacity report" }));
    expect(row(drawn, key).props.accessibilityState.busy).toBe(false);
    expect(all(drawn, "state-working")).toHaveLength(0);
    expect(native.animationStops).toBe(reduce ? 0 : 1);
    expect(all(drawn, "task-notice-text")).toHaveLength(0);
    expect(titleOf(drawn, key)).toBe("Disk space");

    const renamed = { ...rows.get(key)!, label: null, autoLabel: "Disk capacity report" };
    rows.set(key, renamed);
    gateway.emit("sessions.changed", { ...renamed, sessionKey: key });
    await settle(() => titleOf(drawn, key) === "Disk capacity report");
    expect(all(drawn, "task-notice-text")).toHaveLength(0);
  });

  it.each([
    [{ status: "unchanged", name: "Disk space" }, "The name already fits this task."],
    [
      { status: "failed", reason: "The task has no messages to name." },
      "The task has no messages to name.",
    ],
  ] as const)("shows the outcome %j once and stops working", async (outcome, line) => {
    const { client } = await phone([DASHBOARD_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { regenerate: () => pending.promise });
    await choose((await hold(drawn, DASHBOARD))!, "Regenerate name");
    expect(row(drawn, DASHBOARD).props.accessibilityState.busy).toBe(true);

    await act(async () => pending.resolve(outcome));
    expect(notice(drawn)).toBe(line);
    expect(native.announced).toEqual(["Regenerating name", line]);
    expect(row(drawn, DASHBOARD).props.accessibilityState.busy).toBe(false);
    expect(titleOf(drawn, DASHBOARD)).toBe("Disk space");
    expect((await hold(drawn, DASHBOARD))?.options.disabledButtonIndices).toBeUndefined();
  });

  it("shows the rejection once and stops working", async () => {
    const { client } = await phone([DASHBOARD_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { regenerate: () => pending.promise });
    await choose((await hold(drawn, DASHBOARD))!, "Regenerate name");
    expect(row(drawn, DASHBOARD).props.accessibilityState.busy).toBe(true);

    const reason = `The gateway refused the write for ${SECRET}.`;
    await act(async () => pending.reject(new Error(reason)));
    const safe = reason.replace(SECRET, REDACTED);
    expect(notice(drawn)).toBe(safe);
    expect(native.announced).toEqual(["Regenerating name", safe]);
    expect(row(drawn, DASHBOARD).props.accessibilityState.busy).toBe(false);
    expect(titleOf(drawn, DASHBOARD)).toBe("Disk space");
  });

  it("takes Regenerate name out during reconnect and refuses the option from an older sheet", async () => {
    const { client } = await phone([DASHBOARD_ROW]);
    const drawn = await draw(client);
    const menu = (await hold(drawn, DASHBOARD))!;
    expect(menu.options.options).toContain("Regenerate name");

    await act(async () => {
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, status: "reconnecting", canWrite: false },
      }));
    });
    await choose(menu, "Regenerate name");
    expect(drawn.commands).toEqual([]);
    expect(native.announced).toEqual([TASK_ACTION_WORDS.connectionChanged]);
    const offlineMenu = (await hold(drawn, DASHBOARD))!;
    expect(offlineMenu.options.options).toContain("Rename");
    expect(offlineMenu.options.options).not.toContain("Regenerate name");
  });

  it("clears the working row at the deadline and ignores a late failure", async () => {
    const { client } = await phone([DASHBOARD_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { regenerate: () => pending.promise });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await choose((await hold(drawn, DASHBOARD))!, "Regenerate name");
      await act(async () => drawn.renderer.unmount());
      const reopened = await draw(client);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REGENERATE_NAME_WAIT_MS - 1);
      });
      expect(row(reopened, DASHBOARD).props.accessibilityState.busy).toBe(true);
      expect(all(reopened, "task-notice-text")).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(row(reopened, DASHBOARD).props.accessibilityState.busy).toBe(false);
      expect(notice(reopened)).toBe(TASK_ACTION_WORDS.nameTimedOut);
      await act(async () => pending.resolve({ status: "failed", reason: "A late failure." }));
      expect(notice(reopened)).toBe(TASK_ACTION_WORDS.nameTimedOut);
      expect(native.announced).toEqual(["Regenerating name", TASK_ACTION_WORDS.nameTimedOut]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [{ status: "unchanged", name: "Disk space" }, "The name already fits this task."],
    [{ status: "failed", reason: "The name couldn't be saved." }, "The name couldn't be saved."],
  ] as const)("shows %j once on the matching list after it reopens", async (outcome, line) => {
    const { client } = await phone([DASHBOARD_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { regenerate: () => pending.promise });
    await choose((await hold(drawn, DASHBOARD))!, "Regenerate name");
    await act(async () => drawn.renderer.unmount());

    const reopened = await draw(client);
    expect(row(reopened, DASHBOARD).props.accessibilityState.busy).toBe(true);
    await act(async () => pending.resolve(outcome));
    expect(row(reopened, DASHBOARD).props.accessibilityState.busy).toBe(false);
    expect(notice(reopened)).toBe(line);
    await act(async () => reopened.renderer.unmount());
    expect(all(await draw(client), "task-notice-text")).toHaveLength(0);
    expect(native.announced).toEqual(["Regenerating name", line]);
  });

  it("keeps a result received while the list is closed", async () => {
    const { client } = await phone([DASHBOARD_ROW]);
    const pending = deferred<TaskNameOutcome>();
    const drawn = await draw(client, { regenerate: () => pending.promise });
    await choose((await hold(drawn, DASHBOARD))!, "Regenerate name");
    await act(async () => drawn.renderer.unmount());
    await act(async () => pending.resolve({ status: "unchanged", name: "Disk space" }));
    expect(native.announced).toEqual(["Regenerating name"]);
    expect(notice(await draw(client))).toBe(TASK_ACTION_WORDS.nameUnchanged);
    expect(native.announced).toEqual(["Regenerating name", TASK_ACTION_WORDS.nameUnchanged]);
  });
});

describe("Mark as unread and as read (F-022)", () => {
  it("F-022: marking the open chat's task unread from the list is not undone by the chat's own read", async () => {
    const { client, gateway } = await phone([{ ...DISK_ROW, unread: true, markedUnreadAt: null }]);
    const drawn = await draw(client, { openKey: DISK });
    // The chat beside the list read its task on opening.
    await settle(() => client.state.tasksByBot.otto?.[0]?.unread === false);
    expect(gateway.calls("sessions.patch")).toEqual([
      { key: DISK, unread: false, expectedMarkedUnreadAt: null },
    ]);
    await choose((await hold(drawn, DISK))!, "Mark as unread");
    await settle(() => client.state.tasksByBot.otto?.[0]?.unread === true);
    // A refresh of the row while the chat stays open reads nothing more.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(gateway.calls("sessions.patch")).toEqual([
      { key: DISK, unread: false, expectedMarkedUnreadAt: null },
      { key: DISK, unread: true },
    ]);
    expect(client.state.tasksByBot.otto?.[0]?.unread).toBe(true);
    // The row says so, and its sheet now offers Mark as read.
    expect(row(drawn, DISK).props.accessibilityLabel).toBe(
      `Disk space, unread, ${timeOf(drawn, DISK)}`,
    );
    const sheet = await hold(drawn, DISK);
    expect(sheet?.options.options).toContain("Mark as read");
    await choose(sheet!, "Mark as read");
    await settle(() => client.state.tasksByBot.otto?.[0]?.unread === false);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({ key: DISK, unread: false });
    client.stop();
  });
});

describe("Archive and Restore (F-277)", () => {
  it("F-277: archives an idle task at once into the bot's Archived group, which opens on the phone, and Restore brings it back", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => all(drawn, `task-${DISK}`).length === 0);
    expect(native.alerts).toEqual([]);
    expect(gateway.calls("sessions.patch")).toEqual([
      { key: DISK, archived: true, expectedSessionId: "s-disk" },
    ]);
    expect(native.announced).toContain("Archived Disk space.");
    // The group, folded, then open: the task with its time.
    const toggle = one(drawn, "archived-toggle");
    expect(toggle.props).toMatchObject({
      accessibilityLabel: "Archived",
      accessibilityState: { expanded: false },
    });
    expect(toggle.props.style({ pressed: false }).minHeight).toBe(44);
    await press(toggle);
    await settle(() => all(drawn, `archived-task-${DISK}`).length === 1);
    const archived = one(drawn, `archived-task-${DISK}`);
    expect(archived.props.accessibilityLabel).toBe("Disk space, archived");
    expect(archived.props.accessibilityActions).toEqual([
      { name: "restore", label: "Restore" },
      { name: "delete", label: "Delete…" },
    ]);
    // Tapped, its sheet: Restore and Delete.
    await press(archived);
    const sheet = native.sheets.at(-1)!;
    expect(sheet.options.options).toEqual(["Restore", "Delete…", "Cancel"]);
    await choose(sheet, "Restore");
    await settle(() => all(drawn, `task-${DISK}`).length === 1);
    // Named for the gateway the group was read on, as Archive and Delete are.
    expect(drawn.commands.filter((command) => command.type === "restoreTask")).toEqual([
      {
        type: "restoreTask",
        key: DISK,
        stamp: { gatewayId: "gateway-a", target: client.state.connection.target },
      },
    ]);
    expect(all(drawn, `archived-task-${DISK}`)).toHaveLength(0);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({
      key: DISK,
      archived: false,
      expectedSessionId: "s-disk",
    });
    expect(native.announced).toContain("Restored Disk space.");
    client.stop();
  });

  it("F-277: a task with a run going asks Stop and archive or Cancel in the desktop's words; Cancel sends nothing, Stop and archive stops it, then archives", async () => {
    const { client, gateway } = await phone([{ ...DISK_ROW, hasActiveRun: true }, BACKUPS_ROW]);
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    expect(sheet.options.options).toContain("Stop and archive…");
    expect(sheet.options.message).toBeUndefined();
    const read = gateway.calls("sessions.describe").length;
    await choose(sheet, "Stop and archive…");
    // Asked at once, as the desktop asks, before anything is asked of the gateway.
    expect(gateway.calls("sessions.describe")).toHaveLength(read);
    expect(native.alerts).toEqual([
      {
        title: "Stop and archive “Disk space”?",
        message: "Otto is still working on this task. Archiving it stops its run first.",
        buttons: [
          { text: "Cancel", style: "cancel", onPress: expect.any(Function) },
          { text: "Stop and archive", style: "default", onPress: expect.any(Function) },
        ],
        options: { userInterfaceStyle: "light" },
      },
    ]);
    await answer("Cancel");
    expect(writes(gateway)).toEqual([]);
    expect(gateway.calls("chat.abort")).toEqual([]);

    await choose((await hold(drawn, DISK))!, "Stop and archive…");
    await answer("Stop and archive");
    await settle(() => all(drawn, `task-${DISK}`).length === 0);
    expect(gateway.calls("chat.abort")).toEqual([{ sessionKey: DISK }]);
    expect(writes(gateway)).toEqual([
      {
        method: "sessions.patch",
        params: { key: DISK, archived: true, expectedSessionId: "s-disk" },
      },
    ]);
    client.stop();
  });

  it("a task that started working since its row was drawn gets the same question, and nothing is archived until it is answered", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    // The gateway knows of a run the list doesn't show yet.
    const working = { ...rows.get(DISK)!, hasActiveRun: true };
    rows.set(DISK, working);
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => native.alerts.length === 1);
    expect(native.alerts[0]!.title).toBe("Stop and archive “Disk space”?");
    expect(writes(gateway)).toEqual([]);
    // The list learns of the run, as the question said: Stop and archive goes.
    gateway.emit("sessions.changed", { ...working, sessionKey: DISK });
    await settle(() => client.state.tasksByBot.otto?.[0]?.status === "running");
    await answer("Stop and archive");
    await settle(() => gateway.calls("sessions.patch").length === 1);
    expect(gateway.calls("chat.abort")).toEqual([{ sessionKey: DISK }]);
    client.stop();
  });
});

describe("swiping a task, and holding one beside a chat (F-696)", () => {
  it("F-696: a swipe left on a task in its bot's list shows Archive; it archives, and the line after offers Restore, which brings it back", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    expect(all(drawn, `swipe-archive-${DISK}`)).toHaveLength(0);
    await swipeLeft(drawn, DISK);
    expect(textOf(one(drawn, `swipe-archive-${DISK}`))).toBe("Archive");
    await press(one(drawn, `swipe-archive-${DISK}`));
    await settle(() => all(drawn, `task-${DISK}`).length === 0);
    expect(gateway.calls("sessions.patch")).toEqual([
      { key: DISK, archived: true, expectedSessionId: "s-disk" },
    ]);
    expect(notice(drawn)).toBe("Archived Disk space.");
    expect(native.announced.filter((words) => words === "Archived Disk space.")).toHaveLength(1);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${DISK}`).length === 1);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({
      key: DISK,
      archived: false,
      expectedSessionId: "s-disk",
    });
  });

  it("F-696: a swipe's Archive on a task with a run going asks Stop and archive first, and Cancel sends nothing", async () => {
    const { client, gateway } = await phone([{ ...DISK_ROW, hasActiveRun: true }, BACKUPS_ROW]);
    const drawn = await draw(client);
    await swipeLeft(drawn, DISK);
    await press(one(drawn, `swipe-archive-${DISK}`));
    expect(native.alerts.map((asked) => asked.title)).toEqual(["Stop and archive “Disk space”?"]);
    expect(gateway.calls("sessions.patch")).toEqual([]);
    await answer("Cancel");
    expect(gateway.calls("sessions.patch")).toEqual([]);
    expect(all(drawn, `task-${DISK}`)).toHaveLength(1);
  });

  it("F-696: beside a chat, holding a task opens the sheet its bot's list has, and a swipe archives the open one and closes its chat", async () => {
    const { client, gateway } = await phone();
    const own = (await hold(await draw(client), BACKUPS))!;
    const drawn = await draw(client, { list: true, openKey: DISK });
    const beside = (await hold(drawn, BACKUPS))!;
    expect(beside.options).toEqual(own.options);
    expect(row(drawn, BACKUPS).props.accessibilityActions).toEqual(
      expect.arrayContaining([
        { name: "archive", label: "Archive: ends anything running in this task." },
      ]),
    );
    await act(async () => beside.choose(beside.options.cancelButtonIndex!));
    await swipeLeft(drawn, DISK);
    await press(one(drawn, `swipe-archive-${DISK}`));
    await settle(() => all(drawn, `pane-task-${DISK}`).length === 0);
    expect(gateway.calls("sessions.patch")).toEqual([
      { key: DISK, archived: true, expectedSessionId: "s-disk" },
    ]);
    expect(drawn.gone).toEqual([DISK]);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(notice(drawn)).toBe("Archived Disk space.");
  });

  it("F-696: beside a chat, a tap on the open task's swiped row closes the swipe and opens nothing", async () => {
    const { client } = await phone();
    const drawn = await draw(client, { list: true, openKey: DISK });
    await swipeLeft(drawn, DISK);
    expect(all(drawn, `swipe-archive-${DISK}`)).toHaveLength(1);
    await press(row(drawn, DISK));
    expect(all(drawn, `swipe-archive-${DISK}`)).toHaveLength(0);
    expect(drawn.opened).toEqual([]);
  });

  it("F-696: on the open Duo, Stop and archive on the open task closes its chat, and the bot's list shown in its place keeps the line, whose Restore brings the task back", async () => {
    const { client, gateway } = await phone([{ ...DISK_ROW, hasActiveRun: true }, BACKUPS_ROW]);
    const drawn = await draw(client, { list: true, openKey: DISK, closesToTasks: true });
    await swipeLeft(drawn, DISK);
    await press(one(drawn, `swipe-archive-${DISK}`));
    await answer("Stop and archive");
    // The list beside the chat went with the chat: Otto's own list is drawn now.
    await settle(() => all(drawn, `task-${BACKUPS}`).length === 1);
    expect(all(drawn, "conversation-list")).toHaveLength(0);
    expect(drawn.gone).toEqual([DISK]);
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${DISK}`).length === 1);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({
      key: DISK,
      archived: false,
      expectedSessionId: "s-disk",
    });
  });
});

describe("Delete (F-278)", () => {
  it("F-278: asks first in the desktop's words; Cancel sends nothing; Delete archives, deletes, and takes the task's draft and held words with it", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    const disk = draftKey({ gatewayId: "gateway-a", target: client.state.connection.target }, DISK);
    const backups = draftKey(
      { gatewayId: "gateway-a", target: client.state.connection.target },
      BACKUPS,
    );
    await drawn.drafts.ready;
    // Words on their way to the gateway, then a new draft typed after them.
    drawn.drafts.hold(disk, "Words on their way");
    drawn.drafts.set(disk, "Unsent words about the disk");
    drawn.drafts.set(backups, "A draft for the backups");
    expect(drawn.drafts.get(disk)).toBe("Unsent words about the disk");
    await choose((await hold(drawn, DISK))!, "Delete…");
    expect(native.alerts).toEqual([
      {
        title: "Delete “Disk space”?",
        message:
          "This removes the task and its conversation from the gateway. It can't be undone. What Otto saved to memory during it stays.",
        buttons: [
          { text: "Cancel", style: "cancel", onPress: expect.any(Function) },
          { text: "Delete", style: "destructive", onPress: expect.any(Function) },
        ],
        options: { userInterfaceStyle: "light" },
      },
    ]);
    await answer("Cancel");
    expect(writes(gateway)).toEqual([]);
    expect(drawn.drafts.get(disk)).toBe("Unsent words about the disk");
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, `task-${DISK}`).length === 0 && native.announced.length > 0);
    expect(writes(gateway)).toEqual([
      {
        method: "sessions.patch",
        params: { key: DISK, archived: true, expectedSessionId: "s-disk" },
      },
      {
        method: "sessions.delete",
        params: {
          key: DISK,
          archivedOnly: true,
          deleteTranscript: true,
          expectedSessionId: "s-disk",
        },
      },
    ]);
    expect(native.announced).toContain("Deleted Disk space.");
    expect(drawn.drafts.get(disk)).toBe("");
    expect(drawn.drafts.get(backups)).toBe("A draft for the backups");
    client.stop();
  });

  it("F-278: a working task's question says its run is stopped first, and it is", async () => {
    const { client, gateway } = await phone([{ ...DISK_ROW, hasActiveRun: true }, BACKUPS_ROW]);
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    expect(native.alerts[0]!.message).toBe(
      "This removes the task and its conversation from the gateway. It can't be undone. What Otto saved to memory during it stays.\n\nIts run is stopped first.",
    );
    await answer("Delete");
    await settle(() => gateway.calls("sessions.delete").length === 1);
    // Its run stopped first, then the task archived, then deleted with its transcript.
    expect(
      gateway.requests
        .filter((each) => ["chat.abort", "sessions.patch", "sessions.delete"].includes(each.method))
        .map((each) => [each.method, each.params]),
    ).toEqual([
      ["chat.abort", { sessionKey: DISK }],
      ["sessions.patch", { key: DISK, archived: true, expectedSessionId: "s-disk" }],
      [
        "sessions.delete",
        { key: DISK, archivedOnly: true, deleteTranscript: true, expectedSessionId: "s-disk" },
      ],
    ]);
    await settle(() => all(drawn, `task-${DISK}`).length === 0);
    client.stop();
  });

  it("F-278: the open chat of a task deleted here goes back to the list, with a line saying so", async () => {
    const { client } = await phone();
    const drawn = await draw(client, { openKey: DISK });
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    expect(drawn.gone).toEqual([DISK]);
    expect(notice(drawn)).toBe("Deleted Disk space.");
    client.stop();
  });

  it("F-278: a task deleted here whose chat the list already hid has its chat closed for good, with no line about a chat not shown", async () => {
    const { client } = await phone();
    // No chat beside the list: the task's route may still name it, as when the list left first.
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    expect(drawn.gone).toEqual([DISK]);
    expect(all(drawn, "task-notice-text")).toHaveLength(0);
    client.stop();
  });

  it("F-278: a task deleted before this launch has read the drafts kept from the last takes its draft and held words with it", async () => {
    const { client, gateway } = await phone();
    const disk = draftKey({ gatewayId: "gateway-a", target: client.state.connection.target }, DISK);
    // The last launch: words on their way, and a draft typed after them, kept on this iPhone.
    const storage = memoryStorage();
    const last = createDrafts(storage, client.store);
    await last.ready;
    last.hold(disk, "Words on their way");
    last.set(disk, "Unsent words about the disk");
    const kept = () => [...storage.data.values()].join("\n");
    await settle(() => kept().includes("Words on their way") && kept().includes("Unsent words"));
    // This launch reads them only after the Delete is answered and done on the gateway.
    const reading = deferred<void>();
    const drafts = createDrafts(
      { ...storage, get: (key) => reading.promise.then(() => storage.get(key)) },
      client.store,
    );
    const drawn = await draw(client, {}, drafts);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(
      () =>
        gateway.calls("sessions.delete").length === 1 &&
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
    client.stop();
  });

  it("F-424: deleting the last task keeps the bot's main conversation available outside the task list", async () => {
    const { client, gateway } = await phone([DISK_ROW]);
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => client.state.tasksByBot.otto?.some((task) => task.key === MAIN) === true);
    expect(gateway.calls("sessions.create")).toEqual([{ agentId: "otto", key: MAIN }]);
    expect(all(drawn, `task-${MAIN}`)).toHaveLength(0);
    expect(all(drawn, `task-${DISK}`)).toHaveLength(0);
    client.stop();
  });
});

describe("what a removal leaves, and what it says (#1282)", () => {
  it("F-278: a Delete that lands once another gateway is named closes no chat of that one", async () => {
    const { client, gateway, id } = await phone();
    // The drafts kept from the last launch are read late: the deletion waits for them.
    const read = deferred<void>();
    const storage = memoryStorage();
    const drafts = createDrafts(
      {
        ...storage,
        get: async (key) => {
          await read.promise;
          return storage.get(key);
        },
      },
      client.store,
    );
    const drawn = await draw(client, { openKey: DISK }, drafts);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => gateway.calls("sessions.delete").length === 1);
    // Meanwhile another gateway answers at the address, where the same key may be open.
    id.value = "gateway-b";
    gateway.dropAll();
    await settle(() => client.state.connection.gatewayId === "gateway-b");
    await act(async () => read.resolve());
    await act(() => sleep(20));
    expect(drawn.gone).toEqual([]);
    client.stop();
  });

  it("F-278: a Delete the gateway refuses after the archive step says the task is archived now and where to try again", async () => {
    const { client, gateway } = await phone();
    gateway.handlers["sessions.delete"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
    };
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => native.announced.some((said) => said.includes(ARCHIVED_NOT_DELETED)));
    expect(notice(drawn)).toBe(`Couldn't delete Disk space. ${ARCHIVED_NOT_DELETED} busy`);
    client.stop();
  });

  it("F-278: a Delete applied whose answer was lost is a Delete: the gateway's row is gone", async () => {
    const { client, gateway, rows } = await phone(undefined, { requestTimeoutMs: 1_000 });
    // Applied, and its answer never comes.
    gateway.handlers["sessions.delete"] = (params) => {
      rows.delete((params as { key: string }).key);
      return new Promise(() => {});
    };
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => native.announced.includes("Deleted Disk space."));
    expect(drawn.gone).toEqual([DISK]);
    expect(native.announced.some((said) => said.startsWith("Couldn't delete"))).toBe(false);
    client.stop();
  });

  it("F-278: a Delete refused once another session is archived under its key says it wasn't confirmed", async () => {
    const { client, gateway, rows } = await phone();
    gateway.handlers["sessions.delete"] = (params) => {
      const { key } = params as { key: string };
      rows.set(key, { ...rows.get(key)!, sessionId: "s-other", archived: true });
      throw new GatewayError({ code: "CONFLICT", message: "session changed" });
    };
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => native.announced.some((said) => said.includes(DELETE_NOT_CONFIRMED)));
    expect(notice(drawn)).toBe(
      `Couldn't delete Disk space. ${DELETE_NOT_CONFIRMED} session changed`,
    );
    client.stop();
  });

  it("F-277: Restore from the line right after an archive goes, though the open Archived group was read before it", async () => {
    const { client, gateway } = await phone([
      DISK_ROW,
      { ...BACKUPS_ROW, archived: true, archivedAt: 5 },
    ]);
    const list = gateway.handlers["sessions.list"]!;
    let later: Promise<unknown> | null = null;
    gateway.handlers["sessions.list"] = (params) =>
      (params as { archived?: boolean }).archived && later ? later : list(params);
    const drawn = await draw(client, {
      answer: (command, result) => (command.type === "archiveTask" ? { stoppedRun: true } : result),
    });
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    // The group's next read doesn't come before Restore is pressed.
    later = new Promise(() => {});
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${DISK}`).length === 1);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({
      key: DISK,
      archived: false,
      expectedSessionId: "s-disk",
    });
    client.stop();
  });

  it("F-277: an archive refused late because its task works opens no question over a newer one: the line says it", async () => {
    const { client, gateway, rows } = await phone();
    const described = deferred<unknown>();
    const describeRow = gateway.handlers["sessions.describe"]!;
    gateway.handlers["sessions.describe"] = (params) =>
      (params as { key: string }).key === DISK && gateway.calls("sessions.patch").length === 0
        ? described.promise
        : describeRow(params);
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Archive");
    await choose((await hold(drawn, BACKUPS))!, "Delete…");
    expect(native.alerts).toHaveLength(1);
    described.resolve({ session: { ...rows.get(DISK)!, hasActiveRun: true } });
    await settle(() => native.announced.some((said) => said.includes(ACTIVE_RUN_MESSAGE)));
    expect(native.alerts).toHaveLength(1);
    expect(notice(drawn)).toBe(`Couldn't archive Disk space. ${ACTIVE_RUN_MESSAGE}`);
    // The newer question still acts.
    await answer("Delete");
    await settle(() => gateway.calls("sessions.delete").length === 1);
    client.stop();
  });

  it("F-278: a deleted task's draft whose store write fails is said and tried again", async () => {
    const { client } = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, client.store);
    await drafts.ready;
    drafts.set(draftKey(client.state.connection, DISK), "Half a thought");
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
    const drawn = await draw(client, {}, drafts);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => tries === 2);
    await act(() => sleep(10));
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
    client.stop();
  });

  it("F-278: deleting the open task keeps the line that its draft couldn't be cleared, with Try again, which clears it", async () => {
    const { client } = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, client.store);
    await drafts.ready;
    drafts.set(draftKey(client.state.connection, DISK), "Half a thought");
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
    const drawn = await draw(client, { openKey: DISK }, drafts);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => drawn.gone.length === 1);
    await act(() => sleep(10));
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
    broken = false;
    await press(one(drawn, "task-notice-retry"));
    await act(() => sleep(10));
    expect(all(drawn, "task-notice")).toHaveLength(0);
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
    client.stop();
  });

  /** Disk space deleted while the store lets go of nothing: the line offers Try again. */
  async function draftKept(drawnWith: Parameters<typeof draw>[1] = {}) {
    const made = await phone();
    const storage = memoryStorage();
    const drafts = createDrafts(storage, made.client.store);
    await drafts.ready;
    const disk = draftKey(made.client.state.connection, DISK);
    drafts.set(disk, "Half a thought");
    await act(() => sleep(10));
    const [set, remove] = [storage.set.bind(storage), storage.delete.bind(storage)];
    const store = { write: (): Promise<void> => Promise.reject(new Error("Keychain unavailable")) };
    storage.set = (key, value) => store.write().then(() => set(key, value));
    storage.delete = (key) => store.write().then(() => remove(key));
    const drawn = await draw(made.client, drawnWith, drafts);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-retry").length === 1);
    expect(notice(drawn)).toBe(TASK_ACTION_WORDS.draftKeptAgain("Disk space"));
    return { ...made, drawn, drafts, disk, store };
  }

  it("F-278: Try again after the key was made again leaves the new session's draft, and its line goes", async () => {
    const { client, gateway, rows, drawn, drafts, disk, store } = await draftKept();
    const again: Row = { ...DISK_ROW, agentId: "otto", sessionId: "s-again", updatedAt: 50 };
    rows.set(DISK, again);
    gateway.emit("sessions.changed", { ...again, sessionKey: DISK });
    await settle(
      () => client.state.tasksByBot.otto?.find((t) => t.key === DISK)?.sessionId === "s-again",
    );
    store.write = async () => {};
    drafts.set(disk, "Words for the new task");
    await press(one(drawn, "task-notice-retry"));
    await act(() => sleep(10));
    expect(drafts.get(disk)).toBe("Words for the new task");
    expect(all(drawn, "task-notice")).toHaveLength(0);
    client.stop();
  });

  it("F-278: Try again once the app is behind other apps clears nothing and can be pressed again", async () => {
    const { client, drawn, drafts, disk, store } = await draftKept();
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
    client.stop();
  });

  it("F-278: a Try again that settles late leaves a newer line, whether it cleared the draft or not", async () => {
    for (const cleared of [true, false]) {
      const { client, drawn, store } = await draftKept({
        answer: (command, result) =>
          command.type === "archiveTask" ? { stoppedRun: true } : result,
      });
      const wrote = deferred<void>();
      store.write = () => wrote.promise;
      await press(one(drawn, "task-notice-retry"));
      await choose((await hold(drawn, BACKUPS))!, "Archive");
      await settle(() => all(drawn, "task-notice-restore").length === 1);
      if (cleared) wrote.resolve();
      else wrote.reject(new Error("Keychain unavailable"));
      await act(() => sleep(10));
      expect(all(drawn, "task-notice-restore")).toHaveLength(1);
      client.stop();
    }
  });
});

describe("bound to the gateway and task it was opened for", () => {
  /** Another gateway answers at the same address: the connection drops, and it names itself. */
  async function anotherAnswers(
    client: ClawtrateClient,
    gateway: FakeGateway,
    id: { value: string },
  ) {
    id.value = "gateway-b";
    gateway.dropAll();
    await settle(() => client.state.connection.gatewayId === "gateway-b");
  }

  it("a reconnect to the same gateway keeps an open task sheet", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(undefined, { id });
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    expect(native.dismissed).toBe(0);
    named.resolve({ deviceId: "gateway-a" });
    await settle(
      () =>
        client.state.discovery.tasksRead?.gatewayId === "gateway-a" &&
        client.state.connection.gatewayId === "gateway-a",
    );
    expect(native.dismissed).toBe(0);
    await choose(sheet, "Mark as unread");
    await settle(() => gateway.calls("sessions.patch").length === 1);
    client.stop();
  });

  it("another gateway answering puts an open sheet away, and a choice made on it anyway sends that gateway nothing", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(undefined, { id });
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    expect(native.dismissed).toBe(0);
    await anotherAnswers(client, gateway, id);
    expect(native.dismissed).toBe(1);
    const before = gateway.requests.length;
    await choose(sheet, "Archive");
    expect(writes(gateway)).toEqual([]);
    expect(gateway.requests.slice(before).map((each) => each.method)).not.toContain(
      "sessions.describe",
    );
    // The list stays the one opened on the first gateway: no hold offers anything there.
    expect(await hold(drawn, DISK)).toBeUndefined();
    expect(row(drawn, DISK).props.accessibilityActions).toBeUndefined();
    client.stop();
  });

  it("a choice that arrives once the app is behind other apps sends nothing and says why", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    native.appState = "background";
    await choose(sheet, "Archive");
    expect(writes(gateway)).toEqual([]);
    expect(notice(drawn)).toBe(
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    );
    client.stop();
  });

  it("a choice made once the list has gone sends nothing, and leaving puts the sheet away", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    await act(async () => drawn.renderer.unmount());
    expect(native.dismissed).toBe(1);
    await choose(sheet, "Archive");
    expect(writes(gateway)).toEqual([]);
    client.stop();
  });

  it("a hold while the gateway is saying who it is again opens nothing until it has, on the same gateway", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(undefined, { id });
    const drawn = await draw(client);
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    expect(await hold(drawn, DISK)).toBeUndefined();
    named.resolve({ deviceId: "gateway-a" });
    await settle(
      () =>
        client.state.discovery.tasksRead?.gatewayId === "gateway-a" &&
        client.state.connection.gatewayId === "gateway-a",
    );
    expect((await hold(drawn, DISK))?.options.title).toBe("Disk space");
    client.stop();
  });

  it("a question answered after another gateway answered sends it nothing, and says so", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(undefined, { id });
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await anotherAnswers(client, gateway, id);
    await answer("Delete");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(writes(gateway)).toEqual([]);
    expect(notice(drawn)).toBe(
      "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
    );
    client.stop();
  });

  it("Save in a rename sheet while the gateway is saying who it is again keeps the words, as Send does, and sends once it has", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Disk check"));
    const named = deferred<unknown>();
    gateway.handlers["gateway.identity.get"] = () => named.promise;
    gateway.dropAll();
    await settle(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId === null,
    );
    await press(one(drawn, "rename-save"));
    expect(textOf(one(drawn, "rename-error"))).toBe(
      "Waiting for the gateway to say who it is. Your words stay here.",
    );
    expect(one(drawn, "rename-field").props.value).toBe("Disk check");
    expect(writes(gateway)).toEqual([]);
    named.resolve({ deviceId: "gateway-a" });
    await settle(
      () =>
        client.state.discovery.tasksRead?.gatewayId === "gateway-a" &&
        client.state.connection.gatewayId === "gateway-a",
    );
    await press(one(drawn, "rename-save"));
    await settle(() => gateway.calls("sessions.patch").length === 1);
    expect(gateway.calls("sessions.patch")).toEqual([{ key: DISK, label: "Disk check" }]);
    client.stop();
  });

  it("a rename sheet left open across another gateway answering closes and sends nothing", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(undefined, { id });
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    expect(all(drawn, "rename-sheet")).toHaveLength(1);
    await anotherAnswers(client, gateway, id);
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    expect(writes(gateway)).toEqual([]);
    client.stop();
  });

  it("F-277: a task restored from Archived and archived again shows there, also on a gateway that gives no archive time", async () => {
    const { client, gateway, rows } = await phone([
      DISK_ROW,
      { ...BACKUPS_ROW, archived: true, archivedAt: null },
    ]);
    const patch = gateway.handlers["sessions.patch"]!;
    gateway.handlers["sessions.patch"] = (params) => {
      const answer = patch(params);
      const { key } = params as { key: string };
      rows.set(key, { ...rows.get(key)!, archivedAt: null });
      return answer;
    };
    const drawn = await draw(client);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    await press(one(drawn, `archived-task-${BACKUPS}`));
    await choose(native.sheets.at(-1)!, "Restore");
    await settle(() => all(drawn, `task-${BACKUPS}`).length === 1);
    expect(all(drawn, `archived-task-${BACKUPS}`)).toHaveLength(0);
    await choose((await hold(drawn, BACKUPS))!, "Archive");
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    client.stop();
  });

  it("an archived task read on one gateway is not restored on another", async () => {
    const id = { value: "gateway-a" };
    const { client, gateway } = await phone(
      [DISK_ROW, { ...BACKUPS_ROW, archived: true, archivedAt: 5 }],
      { id },
    );
    const drawn = await draw(client);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    await press(one(drawn, `archived-task-${BACKUPS}`));
    const sheet = native.sheets.at(-1)!;
    await anotherAnswers(client, gateway, id);
    await choose(sheet, "Restore");
    expect(writes(gateway)).toEqual([]);
    client.stop();
  });
});

describe("at the largest text size, in dark, and with Reduce Motion", () => {
  it("rows keep their whole titles and their actions, the rename sheet's controls wrap and keep 44-point targets, and the archived rows wrap", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const { client } = await phone([
      { ...DISK_ROW, label: "A long title that takes more than one line at this size" },
      { ...BACKUPS_ROW, archived: true, archivedAt: 5 },
    ]);
    const drawn = await draw(client);
    expect(one(drawn, `task-title-${DISK}`).props.numberOfLines).toBeUndefined();
    expect(row(drawn, DISK).props.accessibilityActions).toHaveLength(5);
    await choose((await hold(drawn, DISK))!, "Rename");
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
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    expect(one(drawn, `archived-task-${BACKUPS}`).props.style({ pressed: false })).toMatchObject({
      minHeight: 44,
      flexWrap: "wrap",
    });
    client.stop();
  });

  it("in dark, the rename sheet and the field take the dark palette and keyboard", async () => {
    const { client } = await phone();
    const drawn = await draw(client, { dark: true });
    await choose((await hold(drawn, DISK))!, "Rename");
    const field = one(drawn, "rename-field");
    expect(field.props.keyboardAppearance).toBe("dark");
    expect(field.props.style).toMatchObject({
      backgroundColor: DARK["bg-raised"],
      color: DARK.text,
    });
    expect(
      drawn.renderer.root.findByType("Modal" as never).findByType("SafeAreaView" as never).props
        .style,
    ).toMatchObject({ backgroundColor: DARK.bg });
    client.stop();
  });

  it("with Reduce Motion, the rename sheet fades in; without it, it slides", async () => {
    const { client } = await phone();
    native.reduceMotion = true;
    const still = await draw(client);
    await choose((await hold(still, DISK))!, "Rename");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(still.renderer.root.findByType("Modal" as never).props.animationType).toBe("fade");
    // Closed, nothing listens for Reduce Motion: the next sheet asks iOS again.
    act(() => still.renderer.unmount());
    native.reduceMotion = false;
    const moving = await draw(client);
    await choose((await hold(moving, DISK))!, "Rename");
    await settle(
      () => moving.renderer.root.findByType("Modal" as never).props.animationType === "slide",
    );
    client.stop();
  });
});

const CHANGED =
  "This task changed since it was shown, so nothing was sent. Look again, then try again.";
const CONNECTION =
  "The connection changed since this screen was read, so nothing was sent. Look again, then try again.";

describe("acting only on the session a choice was made on", () => {
  /** The key's row is another session now: the task was deleted and made again under it. */
  async function replaced(client: ClawtrateClient, gateway: FakeGateway, rows: Map<string, Row>) {
    const next = { ...rows.get(DISK)!, sessionId: "s-new", updatedAt: 40 };
    rows.set(DISK, next);
    gateway.emit("sessions.changed", { ...next, sessionKey: DISK });
    await settle(
      () => client.state.tasksByBot.otto?.find((t) => t.key === DISK)?.sessionId === "s-new",
    );
  }

  it("F-278: a Delete answered once the key is another session's sends nothing and says the task changed", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    await replaced(client, gateway, rows);
    await answer("Delete");
    expect(writes(gateway)).toEqual([]);
    expect(gateway.calls("chat.abort")).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
    client.stop();
  });

  it("F-278: a Delete whose question said nothing of a run sends nothing once a run has started", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    expect(native.alerts[0]!.message).not.toContain("Its run is stopped first.");
    const working = { ...rows.get(DISK)!, hasActiveRun: true };
    rows.set(DISK, working);
    gateway.emit("sessions.changed", { ...working, sessionKey: DISK });
    await settle(() => client.state.tasksByBot.otto?.[0]?.status === "running");
    await answer("Delete");
    expect(writes(gateway)).toEqual([]);
    expect(gateway.calls("chat.abort")).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
    client.stop();
  });

  it("F-277: a Stop and archive answered once the run has ended sends nothing and says the task changed", async () => {
    const { client, gateway, rows } = await phone([
      { ...DISK_ROW, hasActiveRun: true },
      BACKUPS_ROW,
    ]);
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Stop and archive…");
    const idle = { ...rows.get(DISK)!, hasActiveRun: false };
    rows.set(DISK, idle);
    gateway.emit("sessions.changed", { ...idle, sessionKey: DISK });
    await settle(() => client.state.tasksByBot.otto?.[0]?.status !== "running");
    await answer("Stop and archive");
    expect(writes(gateway)).toEqual([]);
    expect(gateway.calls("chat.abort")).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
    client.stop();
  });

  it("each question acts once", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    const asked = native.alerts.at(-1)!;
    await act(async () => {
      asked.buttons[1]!.onPress!();
      asked.buttons[1]!.onPress!();
    });
    await settle(() => gateway.calls("sessions.delete").length === 1);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(gateway.calls("sessions.delete")).toHaveLength(1);
    client.stop();
  });

  it("a question answered Cancel acts on nothing after, and a second press says nothing", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Delete…");
    const asked = native.alerts.at(-1)!;
    await act(async () => {
      asked.buttons[0]!.onPress!();
      asked.buttons[1]!.onPress!();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(writes(gateway)).toEqual([]);
    expect(all(drawn, "task-notice")).toHaveLength(0);
    client.stop();
  });

  it("a newer sheet puts the older one away, and nothing comes of the older", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client);
    const older = (await hold(drawn, DISK))!;
    await hold(drawn, BACKUPS);
    expect(native.dismissed).toBe(1);
    await choose(older, "Archive");
    expect(writes(gateway)).toEqual([]);
    client.stop();
  });

  it("F-022: Mark chosen once the key is another session's sends nothing and says the task changed", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    await replaced(client, gateway, rows);
    await choose(sheet, "Mark as unread");
    expect(writes(gateway)).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
    client.stop();
  });

  it("F-056: Save once the key is another session's keeps the words and says the task changed; behind or reading only, the same, with the connection's words", async () => {
    const { client, gateway, rows } = await phone();
    const drawn = await draw(client);
    await choose((await hold(drawn, DISK))!, "Rename");
    await act(async () => one(drawn, "rename-field").props.onChangeText("Disk check"));
    // The app behind other apps: nothing goes.
    native.appState = "background";
    await press(one(drawn, "rename-save"));
    expect(textOf(one(drawn, "rename-error"))).toBe(CONNECTION);
    native.appState = "active";
    await replaced(client, gateway, rows);
    await press(one(drawn, "rename-save"));
    expect(textOf(one(drawn, "rename-error"))).toBe(CHANGED);
    expect(one(drawn, "rename-field").props.value).toBe("Disk check");
    expect(writes(gateway)).toEqual([]);
    client.stop();
  });

  it("F-277 F-278: an archived task restored elsewhere is neither deleted nor stopped from its old sheet", async () => {
    const { client, gateway, rows } = await phone([
      DISK_ROW,
      { ...BACKUPS_ROW, archived: true, archivedAt: 5 },
    ]);
    const drawn = await draw(client);
    await press(one(drawn, "archived-toggle"));
    await settle(() => all(drawn, `archived-task-${BACKUPS}`).length === 1);
    await press(one(drawn, `archived-task-${BACKUPS}`));
    const sheet = native.sheets.at(-1)!;
    // Restored on another device, and a run started there.
    const back = { ...rows.get(BACKUPS)!, archived: false, archivedAt: null, hasActiveRun: true };
    rows.set(BACKUPS, back);
    gateway.emit("sessions.changed", { ...back, sessionKey: BACKUPS });
    await settle(() => all(drawn, `task-${BACKUPS}`).length === 1);
    await choose(sheet, "Delete…");
    expect(native.alerts).toEqual([]);
    expect(writes(gateway)).toEqual([]);
    expect(gateway.calls("chat.abort")).toEqual([]);
    expect(notice(drawn)).toBe(CHANGED);
    client.stop();
  });

  it("F-278: a delete answered after the key was made again keeps the new session's draft and its open chat", async () => {
    const { client, gateway, rows } = await phone();
    // The gateway deletes at once; its answer arrives late.
    const reply = deferred<void>();
    const remove = gateway.handlers["sessions.delete"]!;
    gateway.handlers["sessions.delete"] = (params) => {
      const done = remove(params);
      return reply.promise.then(() => done);
    };
    const drawn = await draw(client, { openKey: DISK });
    const disk = draftKey({ gatewayId: "gateway-a", target: client.state.connection.target }, DISK);
    await drawn.drafts.ready;
    await choose((await hold(drawn, DISK))!, "Delete…");
    await answer("Delete");
    await settle(() => gateway.calls("sessions.delete").length === 1);
    // Before the answer, the task is made again under the key, and a draft written in it.
    const again: Row = {
      key: DISK,
      agentId: "otto",
      sessionId: "s-again",
      label: "Disk space",
      updatedAt: 50,
    };
    rows.set(DISK, again);
    gateway.emit("sessions.changed", { ...again, sessionKey: DISK });
    await settle(
      () => client.state.tasksByBot.otto?.find((t) => t.key === DISK)?.sessionId === "s-again",
    );
    drawn.drafts.set(disk, "Words for the new task");
    reply.resolve();
    await settle(() => native.announced.includes("Deleted Disk space."));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(drawn.drafts.get(disk)).toBe("Words for the new task");
    expect(drawn.gone).toEqual([]);
    client.stop();
  });
});

describe("every word handed to the system is scrubbed", () => {
  it("a task whose title holds a credential shows none in the sheet, the questions, VoiceOver's actions, the rename field or what is announced", async () => {
    const { client } = await phone([
      { ...DISK_ROW, label: `Disk ${SECRET}` },
      { ...BACKUPS_ROW, hasActiveRun: true, label: `Backups ${SECRET}` },
    ]);
    const drawn = await draw(client);
    const sheet = (await hold(drawn, DISK))!;
    expect(sheet.options.title).toBe(`Disk ${REDACTED}`);
    expect(JSON.stringify(row(drawn, DISK).props.accessibilityActions)).not.toContain(SECRET);
    await choose(sheet, "Delete…");
    await choose((await hold(drawn, BACKUPS))!, "Stop and archive…");
    expect(native.alerts.map((each) => each.title)).toEqual([
      `Delete “Disk ${REDACTED}”?`,
      `Stop and archive “Backups ${REDACTED}”?`,
    ]);
    expect(JSON.stringify(native.alerts)).not.toContain(SECRET);
    await choose((await hold(drawn, DISK))!, "Rename");
    expect(one(drawn, "rename-field").props).toMatchObject({
      value: `Disk ${REDACTED}`,
      placeholder: `Disk ${REDACTED}`,
    });
    // Unchanged as shown, it sends nothing: the scrubbed title is never sent as a name.
    await press(one(drawn, "rename-save"));
    expect(all(drawn, "rename-sheet")).toHaveLength(0);
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => native.announced.length > 0);
    expect(native.announced).toEqual([`Archived Disk ${REDACTED}.`]);
    client.stop();
  });

  it("an Archived group that can't be read says so in the composer's bounded, scrubbed words", async () => {
    const { client } = await phone();
    const drawn = await draw(client, {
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
      new RegExp(`^Couldn't read the archived tasks\\. no list for ${REDACTED} x+$`),
    );
    expect(words).not.toContain(SECRET);
    expect(words.length).toBeLessThan(9000);
    client.stop();
  });
});

describe("nothing a person presses does nothing without saying so", () => {
  it("F-277: the Restore line after an archive that stopped a run goes once the task is listed again, and after the desktop's time", async () => {
    const { client, gateway, rows } = await phone();
    const stopped = { stoppedRun: true };
    const drawn = await draw(client, {
      answer: (command, result) => (command.type === "archiveTask" ? stopped : result),
    });
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(notice(drawn)).toBe("Archived. A run that had just started was stopped.");
    // Restored on another device: the line goes, and its Restore with it.
    const back = { ...rows.get(DISK)!, archived: false, archivedAt: null };
    rows.set(DISK, back);
    gateway.emit("sessions.changed", { ...back, sessionKey: DISK });
    await settle(() => all(drawn, "task-notice").length === 0);

    // Archived again: the line goes by itself after the desktop's time.
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    await act(() => new Promise((resolve) => setTimeout(resolve, 1700)));
    expect(all(drawn, "task-notice")).toHaveLength(0);
    client.stop();
  });

  it("F-277: Restore from the line restores that archive", async () => {
    const { client, gateway } = await phone();
    const drawn = await draw(client, {
      answer: (command, result) => (command.type === "archiveTask" ? { stoppedRun: true } : result),
    });
    await choose((await hold(drawn, DISK))!, "Archive");
    await settle(() => all(drawn, "task-notice-restore").length === 1);
    expect(one(drawn, "task-notice-restore").props.accessibilityLabel).toBe("Restore Disk space");
    await press(one(drawn, "task-notice-restore"));
    await settle(() => all(drawn, `task-${DISK}`).length === 1);
    expect(gateway.calls("sessions.patch").at(-1)).toEqual({
      key: DISK,
      archived: false,
      expectedSessionId: "s-disk",
    });
    client.stop();
  });

  it("a hold while the app is behind other apps says why, and opens nothing", async () => {
    const { client } = await phone();
    const drawn = await draw(client);
    native.appState = "background";
    expect(await hold(drawn, DISK)).toBeUndefined();
    expect(notice(drawn)).toBe(CONNECTION);
    client.stop();
  });
});
