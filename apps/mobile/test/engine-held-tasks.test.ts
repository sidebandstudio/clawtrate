// Renaming a task from a bot's task list on iPhone on the engine (F-056), rendered: the real list
// over a real engine in this process (fixtures/engine-chat.ts), its answers held where a check needs
// the time before the engine answers. Save shows the new name at once and the engine gets it; a
// refusal brings the old name back with why, scrubbed of a credential; a rename sent while an
// earlier one is on its way keeps its name when the earlier one is refused; an empty name, the same
// name and Cancel send nothing; and a rename made on another device shows live. Settle and Reopen
// (F-277), and a Delete or Stop and settle answered as the engine changes the task, which acts on
// the task as the engine lists it then. The rest of the list's touch and hold is in
// held-tasks.test.ts. Every name and text is invented.

import "./row-gestures.ts";
import { REGENERATE_FAILED } from "@clawtrate/core";
import type { Task } from "@clawtrate/core";
import { NotAvailable, OutcomeUnknownError, RETRY_FIRST_MS } from "@clawtrate/engine-client";
import type * as TaskMenu from "../../../packages/ui/src/task-menu.ts";
import { bringBack, quotesAt } from "../../../packages/ui/src/quotes.ts";
import { isActive } from "../../../packages/ui/src/task-menu.ts";
import { act, createElement, Fragment } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connected, peer, stamp, type Peer } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { TASK_ACTION_WORDS as W } from "../src/presentation/task-actions.ts";
import type { Runtime } from "../src/runtime.ts";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";
import { BotTasks } from "../src/screens/BotTasks.tsx";
import { NOT_KEPT } from "../src/take-out.ts";
import {
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { memoryStorage } from "./fixtures/waits.ts";

vi.mock("../../../packages/engine/src/tools/app-check.ts", () => ({
  checkApp: async () => ({ problems: [] }),
}));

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
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    FlatList: (await import("./flat-list-native.ts")).FlatList,
    Pressable: "Pressable",
    Modal: "Modal",
    StyleSheet: { absoluteFill: {} },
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
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaListener: "SafeAreaListener",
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
const CREDENTIAL = "device-token-7f3a9c2e";

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.appState = "active";
  native.dismissed = 0;
  native.alerts = [];
  native.reduceMotion = false;
});

const Guide = () => null;

/**
 * Otto's task "Disk space" on an engine, and its list drawn. `send` stands in for the runtime's;
 * the agent plays `turns`, paced by `pace` when given (fixtures/engine-chat.ts).
 */
async function listed(
  options: {
    onOpenBeside?: (task: Task) => void;
    send?: (chat: EngineChat) => Runtime["send"];
    turns?: ScriptStep[][];
    pace?: ReturnType<typeof paced>;
    /** How the bot's agent names a task (`nameTask`); without it, it has none. */
    nameTask?: () => Promise<string>;
    shape?: WindowShape;
    /** What keeps the drafts. */
    storage?: ReturnType<typeof memoryStorage>;
  } = {},
) {
  const { send } = options;
  const chat = await engineChat(options.turns ?? [], {
    agent: {
      ...(options.pace ? { clock: options.pace.clock } : {}),
      ...(options.nameTask ? { nameTask: options.nameTask } : {}),
    },
  });
  const runtime = chat.runtime({
    redact: (text: string) => text.replaceAll(CREDENTIAL, REDACTED),
    ...(send ? { send: send(chat) } : {}),
    ...(options.storage && { drafts: createDrafts(options.storage, chat.me.client.store) }),
  });
  const renderer = await drawOver(
    chat,
    (state) =>
      createElement(
        VerticalBarHost.Provider,
        {
          value: options.shape
            ? { shape: options.shape, BarView: () => null, ScrollHeaderGuide: Guide }
            : null,
        },
        createElement(BotTasks, {
          state,
          bot: state.bots.find((each) => each.id === chat.botId)!,
          seen: {},
          now: Date.now(),
          openKey: null,
          onOpenBeside: options.onOpenBeside,
          onBack: () => {},
          onProfile: () => {},
          onOpenTask: () => {},
          onTaskGone: () => {},
        }),
      ),
    { runtime },
  );
  const title = () => chat.task().title;
  return { chat, renderer, title, runtime };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const titleOf = (renderer: ReactTestRenderer, key: string) =>
  textOf(one(renderer, `task-title-${key}`));
const timeOf = (renderer: ReactTestRenderer, key: string) =>
  textOf(one(renderer, `task-time-${key}`));
const notice = (renderer: ReactTestRenderer) => textOf(one(renderer, "task-notice-text"));

/** Touch and hold a row, then choose Rename in its sheet. */
async function rename(renderer: ReactTestRenderer, key: string, label?: string) {
  await (await hold(renderer, key)).choose("Rename");
  if (label === undefined) return;
  await act(async () => one(renderer, "rename-field").props.onChangeText(label));
  await press(one(renderer, "rename-save"));
}
/** Touch and hold a row, then choose Regenerate name in its sheet, which offers it after Rename. */
async function regenerate(renderer: ReactTestRenderer, key: string) {
  const menu = await hold(renderer, key);
  expect(menu.titles.slice(0, 2)).toEqual(["Rename", "Regenerate name"]);
  await menu.choose("Regenerate name");
}
/** A person's message in the chat, and the bot's reply to it. */
async function talk(chat: EngineChat) {
  await act(() =>
    chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "How much space is left on the disk?",
      mode: "auto",
      attachmentIds: [],
    }),
  );
  await settle(() => chat.me.client.state.transcripts[chat.key]?.runs[0]?.state === "completed");
}
/** The engine refuses the next rename this phone sends: it names no task it has. */
function refuseNextRename(chat: EngineChat) {
  chat.held.rewrite = (frame) => {
    if (frame.kind !== "task.rename") return;
    chat.held.rewrite = null;
    (frame.payload as Record<string, unknown>).taskId = "no-such-task";
  };
}

describe("Rename on the engine (F-056)", () => {
  it("F-056: opens a sheet with the title in the field, focused and selected; Save shows the new name at once and the engine gets it", async () => {
    const { chat, renderer, title } = await listed();
    const key = chat.key;
    await rename(renderer, key);
    expect(one(renderer, "rename-field").props).toMatchObject({
      value: "Disk space",
      autoFocus: true,
      selectTextOnFocus: true,
      maxLength: 512,
    });
    for (const id of ["rename-save", "rename-cancel"])
      expect(
        Object.assign({}, ...one(renderer, id).props.style({ pressed: false })).minHeight,
      ).toBe(44);
    // Nothing the engine says reaches the phone until the check lets it.
    chat.held.hold();
    await act(async () => one(renderer, "rename-field").props.onChangeText("  Disk\n check "));
    await press(one(renderer, "rename-save"));
    await settle(() => chat.sent("task.rename").length === 1);
    // At once, before the engine answers, and the sheet is gone.
    expect(title()).toBe("Disk space");
    expect(all(renderer, "rename-sheet")).toHaveLength(0);
    expect(titleOf(renderer, key)).toBe("Disk check");
    expect(one(renderer, `task-${key}`).props.accessibilityLabel).toBe(
      `Disk check, ${timeOf(renderer, key)}`,
    );
    expect(chat.sent("task.rename")).toEqual([
      { taskId: key, title: "Disk check", seen: "Disk space" },
    ]);
    await act(() => chat.held.release());
    await settle(() => title() === "Disk check");
    expect(titleOf(renderer, key)).toBe("Disk check");
    expect(native.announced).toContain("Renamed to Disk check.");
  });

  it("F-056: refused, the old name comes back with why, scrubbed of a credential", async () => {
    const { chat, renderer } = await listed();
    refuseNextRename(chat);
    await rename(renderer, chat.key, "Backups");
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(titleOf(renderer, chat.key)).toBe("Disk space");
    // The engine's own words for what it refused.
    expect(notice(renderer)).toBe("Couldn't rename Disk space. That task does not exist.");

    // The answer's words carry this device's token: it is not shown.
    const leaky = await listed({
      send: (chat) => (command) =>
        command.type === "renameTask"
          ? Promise.reject(new Error(`rejected for ${CREDENTIAL}`))
          : chat.session.apply(command),
    });
    await rename(leaky.renderer, leaky.chat.key, "Disk check");
    await settle(() => all(leaky.renderer, "task-notice-text").length === 1);
    expect(titleOf(leaky.renderer, leaky.chat.key)).toBe("Disk space");
    expect(notice(leaky.renderer)).toBe(`Couldn't rename Disk space. rejected for ${REDACTED}`);
  });

  it("#8274: Done sends the last chat name typed before redraw and keeps it on refusal", async () => {
    const { chat, renderer } = await listed();
    refuseNextRename(chat);
    await rename(renderer, chat.key);
    const field = () => one(renderer, "rename-field").props;
    await act(async () => field().onChangeText("Disk"));
    const draft = "Disk  report ";
    await act(async () => {
      field().onChangeText(draft);
      field().onSubmitEditing({ nativeEvent: { text: draft } });
    });
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(chat.sent("task.rename")).toMatchObject([{ title: "Disk report" }]);
    await rename(renderer, chat.key);
    expect(field().value).toBe(draft);
  });

  it("#8274: Rename offers the refused chat name again until it is discarded", async () => {
    const { chat, renderer } = await listed();
    refuseNextRename(chat);
    const draft = "Disk  report ";
    await rename(renderer, chat.key, draft);
    await settle(() => all(renderer, "task-notice-text").length === 1);
    await rename(renderer, chat.key);
    expect(one(renderer, "rename-field").props.value).toBe(draft);
    await press(one(renderer, "rename-cancel"));
    await rename(renderer, chat.key);
    expect(one(renderer, "rename-field").props.value).toBe("Disk space");
  });

  it("F-056: a rename sent while an earlier one is on its way keeps its name when the earlier one is refused", async () => {
    const { chat, renderer, title } = await listed();
    const key = chat.key;
    refuseNextRename(chat);
    chat.held.hold();
    await rename(renderer, key, "Disk check");
    await settle(() => chat.sent("task.rename").length === 1);
    await rename(renderer, key, "Disk report");
    await settle(() => chat.sent("task.rename").length === 2);
    expect(titleOf(renderer, key)).toBe("Disk report");
    // The first is refused, the second still on its way: it keeps its name.
    await act(() => chat.held.release());
    await settle(() => title() === "Disk report");
    expect(titleOf(renderer, key)).toBe("Disk report");
  });

  it("#8744: a refused name that a newer one replaced says nothing, and leaves no Try again once the newer one is kept", async () => {
    const { chat, renderer, title } = await listed();
    const first = Promise.withResolvers<never>();
    const apply = chat.session.apply;
    chat.session.apply = ((command) =>
      command.type === "renameTask" && command.label === "Disk check"
        ? first.promise
        : apply(command)) as typeof apply;
    await rename(renderer, chat.key, "Disk check");
    await rename(renderer, chat.key, "Disk report");
    await act(async () => first.reject(new Error("The disk is full.")));
    expect(all(renderer, "task-notice")).toHaveLength(0);
    await settle(() => title() === "Disk report");
    expect(all(renderer, "task-notice")).toHaveLength(0);
    expect(native.announced.filter((words) => words.startsWith("Couldn't"))).toEqual([]);
  });

  it("#8481: a name changed on the Mac while Rename is open stays, and Save works once it was seen", async () => {
    const { chat, renderer, title } = await listed();
    const key = chat.key;
    const mac = await peer(chat.address);
    await connected(mac.client);
    await rename(renderer, key);
    await act(() =>
      mac.apply({
        type: "renameTask",
        key,
        label: "Disk space on the server",
        stamp: stamp(mac.client),
      }),
    );
    await settle(() => titleOf(renderer, key) === "Disk space on the server");
    await act(async () => one(renderer, "rename-field").props.onChangeText("Disk check"));
    await press(one(renderer, "rename-save"));
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(
      "Couldn't rename Disk space. The chat name changed elsewhere. Check the new name before renaming it.",
    );
    expect(title()).toBe("Disk space on the server");
    expect(titleOf(renderer, key)).toBe("Disk space on the server");

    await rename(renderer, key);
    expect(one(renderer, "rename-field").props.value).toBe("Disk check");
    await press(one(renderer, "rename-save"));
    await settle(() => title() === "Disk check");
  });

  it("#8481: a name of one's own that was refused after Rename opened doesn't stop the next one", async () => {
    const { chat, renderer, title } = await listed();
    const key = chat.key;
    const answer = Promise.withResolvers<never>();
    const apply = chat.session.apply;
    const sent: unknown[] = [];
    chat.session.apply = ((command: { type: string }) => {
      if (command.type !== "renameTask") return apply(command as never);
      sent.push(command);
      return sent.length === 1 ? answer.promise : apply(command as never);
    }) as typeof apply;
    await rename(renderer, key);
    await act(async () => one(renderer, "rename-field").props.onChangeText("Disk check"));
    await press(one(renderer, "rename-save"));
    await rename(renderer, key);
    await act(async () => answer.reject(new Error("No.")));
    await act(async () => one(renderer, "rename-field").props.onChangeText("Disk plan"));
    await press(one(renderer, "rename-save"));
    await settle(() => title() === "Disk plan");
    expect(sent[1]).not.toHaveProperty("seen");
  });

  it("F-678: on a folded Duo the field starts below the clock and connection mark, not under them", async () => {
    const { chat, renderer } = await listed({
      shape: {
        width: 466,
        height: 678,
        hasHinge: true,
        sizeClass: "compact",
        verticalBarEdge: "right",
        nativeBar: true,
        safeArea: { left: 8, right: 84, top: 0, bottom: 8 },
        regions: [],
      },
    });
    await rename(renderer, chat.key);
    const guide = renderer.root.find((node) => node.type === Guide);
    expect(guide.props.bodyID).toBe("rename-sheet");
    await act(async () => guide.props.onClearanceChange({ nativeEvent: { height: 72 } }));
    // The header holds the clock's height, so the field below it starts at the clock's foot.
    const header = guide.parent!;
    expect(header.props.style).toEqual({ minHeight: 72 });
    expect(header.findAll((node) => node.props.testID === "rename-field")).toHaveLength(0);
    // Cancel and Save share the top row; the title takes its own row under them.
    const row = one(renderer, "rename-header");
    expect(textOf(row)).not.toContain(W.renameTitle);
    for (const id of ["rename-cancel", "rename-save"])
      expect(row.findAll((node) => node.props.testID === id).length).toBeGreaterThan(0);
    expect(textOf(header)).toContain(W.renameTitle);

    // On the regular iPhone, the one row keeps the title between Cancel and Save.
    const phone = await listed();
    await rename(phone.renderer, phone.chat.key);
    expect(textOf(one(phone.renderer, "rename-header"))).toContain(W.renameTitle);
  });

  it("an empty name says so and sends nothing; the same name, or Cancel, closes it and sends nothing", async () => {
    const { chat, renderer } = await listed();
    await rename(renderer, chat.key, "   ");
    expect(textOf(one(renderer, "rename-error"))).toBe("Name is empty.");
    await act(async () => one(renderer, "rename-field").props.onChangeText("Disk space "));
    await press(one(renderer, "rename-save"));
    expect(all(renderer, "rename-sheet")).toHaveLength(0);
    await rename(renderer, chat.key);
    await press(one(renderer, "rename-cancel"));
    expect(all(renderer, "rename-sheet")).toHaveLength(0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(chat.sent("task.rename")).toEqual([]);
  });

  it("F-056: a rename made on another device shows live", async () => {
    const { chat, renderer } = await listed();
    const other = await peer(chat.address);
    await connected(other.client);
    await other.apply({
      type: "renameTask",
      key: chat.key,
      label: "Renamed on the desktop",
      stamp: stamp(other.client),
    });
    await settle(() => titleOf(renderer, chat.key) === "Renamed on the desktop");
    expect(chat.sent("task.rename")).toEqual([]);
  });
});

/** The agent's turn of a message: it works, holding at its pause, until the test lets it go. */
const WORKING: ScriptStep[] = [PAUSE];
/** Answer the last alert with the button of these words. */
const answer = (words: string) =>
  act(async () => {
    const asked = native.alerts.at(-1)!;
    const button = asked.buttons.find((each) => each.text === words);
    expect(button, words).toBeDefined();
    button!.onPress?.();
  });
/** Touch and hold a row, and the system's context menu it opened. */
async function hold(renderer: ReactTestRenderer, key: string): Promise<HeldMenuShown> {
  const menu = heldMenu(one(renderer, `task-${key}`));
  expect(menu).toBeDefined();
  return menu!;
}
/** Choose a sheet's option, or a menu's row, by its words. */
const choose = (shown: HeldMenuShown | Sheet, words: string) =>
  "titles" in shown
    ? shown.choose(words)
    : act(async () => {
        const index = shown.options.options.indexOf(words);
        expect(index, words).toBeGreaterThanOrEqual(0);
        shown.choose(index);
      });
it("F-553: holding a task offers Open beside and sends no edit", async () => {
  const onOpenBeside = vi.fn();
  const { chat, renderer } = await listed({ onOpenBeside });
  const row = one(renderer, `task-${chat.key}`);
  expect(row.props.accessibilityActions).toContainEqual({ name: "beside", label: "Open beside" });
  const sheet = await hold(renderer, chat.key);
  const before = chat.commands.length;
  await choose(sheet, "Open beside");
  expect(chat.commands).toHaveLength(before);
  expect(onOpenBeside).toHaveBeenCalledExactlyOnceWith(chat.task());
});

/** A message sent to the task: from this phone's session, or another device's, which opens it. */
async function working(chat: EngineChat, other?: Peer) {
  const message = {
    type: "sendMessage" as const,
    key: chat.key,
    text: "Check the disk",
    mode: "auto" as const,
    attachmentIds: [] as string[],
  };
  if (other === undefined) return chat.session.apply(message);
  await other.apply({ type: "openSession", key: chat.key });
  return other.apply(message);
}

describe("Archive and Restore on the engine (F-277)", () => {
  it("F-277: a bot with nothing settled shows no Settled group", async () => {
    const { chat, renderer } = await listed();
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);
    expect(all(renderer, "archived-group")).toHaveLength(0);
  });

  it("F-277: archives an idle task at once into the bot's Archived group, which opens on the phone, and Restore brings it back", async () => {
    const { chat, renderer } = await listed();
    const key = chat.key;
    await choose(await hold(renderer, key), "Settle");
    await settle(() => all(renderer, `task-${key}`).length === 0);
    expect(native.alerts).toEqual([]);
    expect(chat.sent("task.archive")).toEqual([{ taskId: key, stop: false }]);
    expect(native.announced).toContain("Settled “Disk space”");
    // The group, folded, then open: the task with its time.
    const toggle = one(renderer, "archived-toggle");
    expect(toggle.props).toMatchObject({
      accessibilityLabel: "Settled, 1 settled",
      accessibilityState: { expanded: false },
    });
    expect(toggle.props.style({ pressed: false }).minHeight).toBe(44);
    await press(toggle);
    await settle(() => all(renderer, `archived-task-${key}`).length === 1);
    const archived = one(renderer, `archived-task-${key}`);
    expect(archived.props.accessibilityLabel).toBe("Reopen Disk space");
    expect(archived.props.accessibilityActions).toEqual([
      { name: "restore", label: "Reopen" },
      { name: "delete", label: "Delete…" },
    ]);
    // Held, its sheet: Reopen and Delete.
    await act(async () => archived.props.onLongPress({ nativeEvent: {} }));
    expect(native.sheets.at(-1)!.options.options).toEqual(["Reopen", "Delete…", "Cancel"]);
    // Tapped, it reopens.
    await press(archived);
    await settle(() => all(renderer, `task-${key}`).length === 1);
    // Named for the engine the group was read on, as Archive and Delete are.
    expect(chat.commands.filter((command) => command.type === "restoreTask")).toEqual([
      { type: "restoreTask", key, stamp: stamp(chat.me.client) },
    ]);
    expect(chat.sent("task.restore")).toEqual([{ taskId: key }]);
    expect(all(renderer, `archived-task-${key}`)).toHaveLength(0);
    expect(native.announced).toContain("Reopened Disk space.");
  });

  it("F-277: a task with a run going asks Stop and archive or Cancel in the desktop's words; Cancel sends nothing, Stop and archive stops it as it archives", async () => {
    const pace = paced();
    const { chat, renderer } = await listed({ turns: [WORKING], pace });
    await act(() => working(chat));
    await settle(() => chat.task().status === "running");
    const sheet = await hold(renderer, chat.key);
    expect(sheet.titles).toContain("Stop and settle…");
    // Under it, the desktop's note: settling ends the run.
    expect(sheet.menu.rows.find((row) => row.id === "task:stop-archive")?.subtitle).toBe(
      "Ends anything running in this task.",
    );
    await choose(sheet, "Stop and settle…");
    // Asked as the desktop asks, once the engine said what waits, before anything is settled.
    await settle(() => native.alerts.length === 1);
    expect(chat.sent("task.archive")).toEqual([]);
    expect(native.alerts).toEqual([
      {
        title: "Stop and settle “Disk space”?",
        message: "Otto is still working on this task. Settling it will stop this run.",
        buttons: [
          { text: "Cancel", style: "cancel", onPress: expect.any(Function) },
          { text: "Stop and settle", style: "default", onPress: expect.any(Function) },
        ],
        options: { userInterfaceStyle: "light" },
      },
    ]);
    await answer("Cancel");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(chat.sent("task.archive")).toEqual([]);
    expect(chat.sent("turn.stop")).toEqual([]);

    await choose(await hold(renderer, chat.key), "Stop and settle…");
    await settle(() => native.alerts.length === 2);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(chat.sent("task.archive")).toEqual([{ taskId: chat.key, stop: true }]);
    // The archive stops the run itself: no stop of its own goes first.
    expect(chat.sent("turn.stop")).toEqual([]);
  });

  it("a task that started working since its row was drawn gets the same question, and nothing is archived until it is answered", async () => {
    const pace = paced();
    const { chat, renderer } = await listed({ turns: [WORKING], pace });
    const other = await peer(chat.address);
    await connected(other.client);
    // The engine starts a run the list doesn't show yet: what it says waits.
    chat.held.hold();
    await working(chat, other);
    await choose(await hold(renderer, chat.key), "Settle");
    await settle(() => chat.sent("task.archive").length === 1);
    expect(chat.task().status).not.toBe("running");
    // The engine refuses: the task works. The phone asks, as for a run it shows.
    await act(() => chat.held.releaseUntil(() => native.alerts.length === 1));
    expect(native.alerts[0]!.title).toBe("Stop and settle “Disk space”?");
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);
    await act(() => chat.held.release());
    await settle(() => chat.task().status === "running");
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(chat.sent("task.archive")).toEqual([
      { taskId: chat.key, stop: false },
      { taskId: chat.key, stop: true },
    ]);
    expect(chat.sent("turn.stop")).toEqual([]);
  });
});

describe("Regenerate name on the engine (F-648)", () => {
  const REPLY: ScriptStep[][] = [[{ type: "say", pieces: ["About 40 GB is free."] }]];

  it("F-648: names a task with a typed name again from its messages, with the bot's agent: the engine keeps the new name and the list shows it, with no notice", async () => {
    const { chat, renderer, title } = await listed({
      turns: REPLY,
      nameTask: async () => "Free disk space check",
    });
    await talk(chat);
    expect(title()).toBe("Disk space");
    await regenerate(renderer, chat.key);
    await settle(() => title() === "Free disk space check");
    await settle(() => titleOf(renderer, chat.key) === "Free disk space check");
    expect(chat.task().key).toBe(chat.key);
    expect(all(renderer, "task-notice-text")).toEqual([]);
    expect(chat.commands.filter((command) => command.type === "regenerateTaskName")).toEqual([
      expect.objectContaining({ key: chat.key, sessionId: chat.key }),
    ]);
  });

  it("F-648: while a name is on its way, a second press sends nothing, the sheet greys Regenerate name out and VoiceOver doesn't offer it", async () => {
    const { chat, renderer, title } = await listed({
      turns: REPLY,
      nameTask: async () => "Free disk space check",
    });
    await talk(chat);
    const spoken = () =>
      (one(renderer, `task-${chat.key}`).props.accessibilityActions as { name: string }[]).map(
        (action) => action.name,
      );
    expect(spoken()).toContain("regenerate");
    // The engine's answer waits until the check lets it go.
    chat.held.hold();
    await regenerate(renderer, chat.key);
    await settle(() => chat.sent("task.name.again").length === 1);
    expect(spoken()).not.toContain("regenerate");
    const menu = await hold(renderer, chat.key);
    expect(menu.menu.rows.find((row) => row.title === "Regenerate name")?.disabled).toBe(true);
    // iOS sends nothing for a dimmed row; one sent all the same acts once.
    await menu.choose("Regenerate name");
    expect(chat.sent("task.name.again")).toHaveLength(1);
    await act(() => chat.held.release());
    await settle(() => title() === "Free disk space check");
    await settle(() => spoken().includes("regenerate"));
    expect(chat.sent("task.name.again")).toHaveLength(1);
    expect(all(renderer, "task-notice-text")).toEqual([]);
  });

  it("F-648: a task with no messages yet keeps its name and says why in the app's words", async () => {
    const { chat, renderer, title } = await listed({ nameTask: async () => "Never used" });
    await regenerate(renderer, chat.key);
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(REGENERATE_FAILED.empty);
    expect(title()).toBe("Disk space");
  });

  it("F-648: a bot whose agent can't name a task keeps its name and says why in the app's words", async () => {
    const { chat, renderer, title } = await listed({ turns: REPLY });
    await talk(chat);
    await regenerate(renderer, chat.key);
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(REGENERATE_FAILED.noModel);
    expect(title()).toBe("Disk space");
  });
});

/**
 * Presses the last alert's button of these words from inside the store's notice of the change
 * `now` sees in the task: the store has it, and the list hasn't drawn it or run its effects yet.
 */
function answerAsItChanges(
  chat: EngineChat,
  words: string,
  now: (task: Pick<Task, "status">) => boolean,
): Promise<void> {
  const button = native.alerts.at(-1)!.buttons.find((each) => each.text === words);
  expect(button, words).toBeDefined();
  const store = chat.me.client.store;
  return new Promise((pressed) => {
    const stop = store.subscribe(() => {
      const task = store.get().tasksByBot[chat.botId]?.find((each) => each.key === chat.key);
      if (!task || !now(task)) return;
      stop();
      button!.onPress?.();
      pressed();
    });
  });
}

describe("Delete and Stop and archive act on the task as the engine lists it now", () => {
  it.each(["listed", "settled"])(
    "#7853: saving one of two apps asks again before Delete removes the %s chat and just the unsaved app",
    async (where) => {
      const make = (name: string): ScriptStep => ({
        type: "tool",
        id: name,
        tool: "make_app",
        input: { name, icon: "dumbbell", tint: "green", html: `<p>${name}</p>` },
      });
      const { chat, renderer } = await listed({
        turns: [[make("Lifts"), make("Steps"), { type: "say", pieces: ["Done."] }]],
      });
      await talk(chat);
      const other = await peer(chat.address);
      await connected(other.client);
      const apps = () => other.client.state.apps;
      await settle(() => apps()?.length === 2);
      const row = where === "settled" ? `archived-task-${chat.key}` : `task-${chat.key}`;
      if (where === "settled") {
        await choose(await hold(renderer, chat.key), "Settle");
        await settle(() => all(renderer, "archived-toggle").length === 1);
        await press(one(renderer, "archived-toggle"));
        await settle(() => all(renderer, row).length === 1);
        await act(async () => one(renderer, row).props.onLongPress({ nativeEvent: {} }));
        await choose(native.sheets.at(-1)!, "Delete…");
      } else await choose(await hold(renderer, chat.key), "Delete…");
      await settle(() => native.alerts.length === 1);
      expect(native.alerts[0]!.message).toContain(
        "2 apps made here that you haven't saved go too, with everything kept in them. Saved apps stay in Apps.",
      );
      const [appId, kept] = apps()!.map((each) => each.id) as [string, string];
      await act(() => other.apply({ type: "saveApp", appId, stamp: stamp(other.client) }));
      await answer("Delete");
      await settle(() => native.alerts.length === 2);
      expect(native.alerts[1]!.message).toContain(
        "The apps made here have changed since you looked.",
      );
      expect(native.alerts[1]!.message).toContain(
        "1 app made here that you haven't saved goes too, with everything kept in it. Saved apps stay in Apps.",
      );
      // By their ids too: another app in one's place is another question (#9375).
      const first = {
        reviewedApps: 2,
        reviewedAppIds: expect.arrayContaining([appId, kept]) as string[],
      };
      expect(chat.sent("task.delete")).toMatchObject([first]);
      expect(apps()).toHaveLength(2);
      await answer("Delete");
      await settle(() => all(renderer, row).length === 0 && apps()?.length === 1);
      expect(chat.sent("task.delete")).toMatchObject([
        first,
        { reviewedApps: 1, reviewedAppIds: [kept] },
      ]);
      expect(apps()).toMatchObject([{ id: appId, saved: true }]);
    },
  );

  it("a Delete whose question said nothing of a run, answered as the engine starts one, sends nothing and says the task changed", async () => {
    const pace = paced();
    const { chat, renderer } = await listed({ turns: [WORKING], pace });
    const other = await peer(chat.address);
    await connected(other.client);
    await choose(await hold(renderer, chat.key), "Delete…");
    await settle(() => native.alerts.length === 1);
    expect(native.alerts.at(-1)!.message).not.toContain("Its run is stopped first.");
    await act(async () => {
      const pressed = answerAsItChanges(chat, "Delete", isActive);
      await working(chat, other);
      await pressed;
    });
    await settle(
      () => all(renderer, "task-notice-text").length === 1 || chat.sent("task.delete").length > 0,
    );
    expect(chat.sent("task.delete")).toEqual([]);
    expect(notice(renderer)).toBe(W.taskChanged);
    // The answer came as the run was queued: the engine says that it began in a word of its own.
    await settle(() => chat.task().status === "running");
    expect(chat.sent("task.delete")).toEqual([]);
  });

  it("a Stop and archive answered as the run ends sends nothing and says the task changed", async () => {
    const pace = paced();
    const { chat, renderer } = await listed({ turns: [WORKING], pace });
    await act(() => working(chat));
    await settle(() => chat.task().status === "running");
    await choose(await hold(renderer, chat.key), "Stop and settle…");
    await settle(() => native.alerts.length === 1);
    await act(async () => {
      const pressed = answerAsItChanges(chat, "Stop and settle", (task) => !isActive(task));
      await pace.next();
      await pressed;
    });
    await settle(
      () => all(renderer, "task-notice-text").length === 1 || chat.sent("task.archive").length > 0,
    );
    expect(chat.sent("task.archive")).toEqual([]);
    expect(notice(renderer)).toBe(W.taskChanged);
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);
  });

  it("an unchanged idle task's Delete sends one delete", async () => {
    const { chat, renderer } = await listed();
    await choose(await hold(renderer, chat.key), "Delete…");
    await settle(() => native.alerts.length === 1);
    await answer("Delete");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(chat.sent("task.delete")).toHaveLength(1);
    expect(chat.sent("task.delete")[0]).toMatchObject({ taskId: chat.key });
  });

  it("#9399: a quote not sent goes with the chat it was made in", async () => {
    const { chat, renderer } = await listed();
    const place = { gatewayId: chat.me.client.state.connection.gatewayId!, taskKey: chat.key };
    bringBack(place, [], [{ messageId: "m1", at: 0, text: "Two beds", comment: "Three?" }]);
    expect(quotesAt(place)).toHaveLength(1);
    await choose(await hold(renderer, chat.key), "Delete…");
    await settle(() => native.alerts.length === 1);
    await answer("Delete");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    await settle(() => quotesAt(place).length === 0);
  });

  it("an unchanged working task's Stop and archive sends one archive that stops it", async () => {
    const pace = paced();
    const { chat, renderer } = await listed({ turns: [WORKING], pace });
    await act(() => working(chat));
    await settle(() => chat.task().status === "running");
    await choose(await hold(renderer, chat.key), "Stop and settle…");
    await settle(() => native.alerts.length === 1);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(chat.sent("task.archive")).toEqual([{ taskId: chat.key, stop: true }]);
  });
});

describe("#6319: Stop and settle puts your waiting messages back in the box", () => {
  const REPLY: ScriptStep[] = [{ type: "say", pieces: ["About 40 GB is free."] }];

  /**
   * Otto replied, then works on "Check the disk", and the person's own `texts` wait behind it: the
   * first with a file, a linked task and a quote of the reply. The box holds "Typed since".
   */
  async function waiting(...texts: string[]) {
    const pace = paced();
    const storage = memoryStorage();
    const at = await listed({ turns: [REPLY, WORKING, [], [], [], []], pace, storage });
    const { chat, runtime } = at;
    const { session, botId, key } = chat;
    await talk(chat);
    const reply = chat.me.client.state.transcripts[key]!.items.find(
      (item) => item.role === "assistant",
    )!.messageId!;
    await act(() => working(chat));
    await settle(() => chat.task().status === "running");
    const other = await act(() => session.apply({ type: "newTask", botId, label: "Trail map" }));
    const file = chat.files.add({ fileName: "notes.txt", mimeType: "text/plain" }, 5, () =>
      Buffer.from("notes").toString("base64"),
    ).id;
    for (const [index, text] of texts.entries())
      await queue(chat, text, {
        ...(index === 0 && {
          attachmentIds: [file],
          linkKeys: [other.key],
          quotes: [{ messageId: reply, at: 0, text: "About 40 GB", comment: "Is it enough?" }],
        }),
      });
    const draft = draftKey(chat.me.client.state.connection, key);
    await act(async () => runtime.drafts.set(draft, "Typed since"));
    const box = () => ({
      text: runtime.drafts.get(draft),
      links: runtime.drafts.taskKeys(draft),
      files: runtime.attached.get(draft).map((chip) => [chip.name, chip.engine?.id]),
      quotes: quotesAt({ gatewayId: chat.me.client.state.connection.gatewayId, taskKey: key }).map(
        (quote) => [quote.text, quote.reply?.comment],
      ),
    });
    const engineFile = () =>
      chat.me.client.record(key)?.messages.find((each) => each.text === texts[0])?.files[0]?.id;
    return { ...at, other, box, draft, storage, engineFile: engineFile() };
  }
  /** One of the person's own messages, waiting behind the run. */
  async function queue(chat: EngineChat, text: string, more: object = {}) {
    const { messageId } = await act(() =>
      chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text,
        mode: "queue",
        attachmentIds: [],
        ...more,
      }),
    );
    await settle(() => !!chat.me.client.record(chat.key)?.messages.some((m) => m.id === messageId));
  }
  /** Stop and settle chosen from the row, and the question it asks once the engine said what waits. */
  async function stopAndSettle(renderer: ReactTestRenderer, key: string) {
    const before = native.alerts.length;
    await choose(await hold(renderer, key), "Stop and settle…");
    await settle(() => native.alerts.length > before);
    return native.alerts.at(-1)!;
  }

  it("#6319: the question counts them; after yes they are in the box in the order sent, with the file, linked task and quote, above what was typed since, and the task settles", async () => {
    const { chat, renderer, other, box, engineFile } = await waiting("First of all", "And this");
    const asked = await stopAndSettle(renderer, chat.key);
    expect(asked.message).toBe(
      "Otto is still working on this task. Settling it will stop this run.\n\n" +
        "Your 2 waiting messages go back into this chat's message box.",
    );
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box()).toEqual({
      text: "First of all\nAnd this\nTyped since",
      links: [other.key],
      files: [["notes.txt", engineFile]],
      quotes: [["About 40 GB", "Is it enough?"]],
    });
    expect(chat.sent("queued.take-back")).toHaveLength(2);
    expect(chat.sent("task.archive")).toEqual([{ taskId: chat.key, stop: true }]);
    expect(all(renderer, "task-notice-text").map(textOf)).not.toContainEqual(
      expect.stringContaining("Couldn't"),
    );
  });

  it("#8366: Stop and settle whose answer is lost goes once, keeps the messages once, asks nothing more and doesn't say it failed", async () => {
    const { chat, renderer, box } = await waiting("First of all", "And this");
    await stopAndSettle(renderer, chat.key);
    chat.held.hold((frame) => frame.t === "result" && chat.sent("task.archive").length > 0);
    await answer("Stop and settle");
    await settle(() => chat.held.waiting().length === 1);
    chat.held.drop();
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => chat.me.client.state.connection.status === "reconnecting");
    await reconnected(chat);
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toMatch(/^Couldn't confirm the change\. Showing what .+ has\.$/);
    expect(chat.sent("task.archive")).toHaveLength(1);
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(0);
    expect(box().text).toBe("First of all\nAnd this\nTyped since");
    expect(native.alerts).toHaveLength(1);
  });

  it("#6319: over an emptied answer they go, in the order sent, in front of the words it set aside, and none is its answer", async () => {
    const { chat, runtime, renderer, box, draft } = await waiting("First of all", "And this");
    const aside = { answer: "ask_1", aside: "Typed since" };
    await act(async () => runtime.drafts.set(draft, "", undefined, undefined, aside));
    await stopAndSettle(renderer, chat.key);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box().text).toBe("");
    expect(runtime.drafts.aside(draft)).toBe("First of all\nAnd this\nTyped since");
  });

  it("#6319: one that can't be taken back leaves the task as it is, says why, and asks again", async () => {
    const { chat, renderer, box } = await waiting("First of all");
    const asked = await stopAndSettle(renderer, chat.key);
    expect(asked.message).toContain("Your waiting message goes back into this chat's message box.");
    chat.held.rewrite = (frame) => {
      if (frame.kind !== "queued.take-back") return;
      chat.held.rewrite = null;
      (frame.payload as Record<string, unknown>).messageId = "no-such-message";
    };
    await answer("Stop and settle");
    await settle(
      () => native.alerts.length === 2 && all(renderer, "task-notice-text").length === 1,
    );
    expect(notice(renderer)).toBe("Couldn't settle Disk space. That message is not waiting.");
    expect(native.alerts[1]!.message).toContain(
      "Your waiting message goes back into this chat's message box.",
    );
    expect(chat.sent("task.archive")).toEqual([]);
    expect(box().text).toBe("Typed since");
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);

    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box().text).toBe("First of all\nTyped since");
    expect(chat.sent("task.archive")).toEqual([{ taskId: chat.key, stop: true }]);
  });

  it("#6319: one that arrives after the question leaves the task as it is and asks again, counting it", async () => {
    const { chat, renderer, box } = await waiting("First of all");
    await stopAndSettle(renderer, chat.key);
    await queue(chat, "One more thing");
    await answer("Stop and settle");
    await settle(() => native.alerts.length === 2);
    expect(native.alerts[1]!.message).toContain(
      "Your 2 waiting messages go back into this chat's message box.",
    );
    expect(chat.sent("task.archive")).toEqual([]);
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);

    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box().text).toBe("First of all\nOne more thing\nTyped since");
  });

  it("#6319: with the answer to a take-back lost, nothing is settled, and its copy stays with its file, linked task and quote for the chat to ask for", async () => {
    const { chat, runtime, renderer, other, box, draft, engineFile } =
      await waiting("First of all");
    await stopAndSettle(renderer, chat.key);
    chat.held.hold((frame) => frame.t === "result");
    await answer("Stop and settle");
    await settle(() => chat.held.waiting().length === 1);
    chat.held.drop();
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => runtime.drafts.lostEdits(draft).length === 1);
    expect(runtime.drafts.lostEdits(draft)).toMatchObject([
      {
        text: "First of all",
        taskKeys: [other.key],
        files: [{ copy: engineFile, name: "notes.txt" }],
        quotes: [{ text: "About 40 GB", comment: "Is it enough?" }],
      },
    ]);
    expect(box().text).toBe("Typed since");
    expect(chat.sent("task.archive")).toEqual([]);
  });

  /** The connection is back after an answer was lost. */
  async function reconnected({ me, held }: EngineChat) {
    await act(() => held.release());
    await act(async () => me.clock.advance(2 * RETRY_FIRST_MS));
    await settle(() => me.client.state.connection.status === "connected");
  }

  it("#6319: Stop and settle again after a take-back that never arrived takes the message out under the same id, once", async () => {
    const { chat, runtime, renderer, box, draft } = await waiting("First of all");
    await stopAndSettle(renderer, chat.key);
    // The connection dies but still looks open: the take-back itself reaches nothing.
    const { socket } = chat.me.sockets.at(-1)!;
    const send = socket.send.bind(socket);
    let tried = false;
    socket.send = ((data: string) =>
      data.includes('"queued.take-back"') ? void (tried = true) : send(data)) as typeof socket.send;
    await answer("Stop and settle");
    await settle(() => tried);
    socket.terminate();
    await settle(() => runtime.drafts.lostEdits(draft).length === 1);
    const { id } = runtime.drafts.lostEdits(draft)[0]!;
    await reconnected(chat);
    await stopAndSettle(renderer, chat.key);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box().text).toBe("First of all\nTyped since");
    expect(runtime.drafts.lostEdits(draft)).toEqual([]);
    expect(runtime.drafts.editEnded(id, true)).toBeNull();
  });

  it("#6319: a message taken out after one whose answer was lost waits with it, so the chat has them back in the order sent", async () => {
    const { chat, runtime, renderer, box, draft } = await waiting("First of all", "And this");
    await stopAndSettle(renderer, chat.key);
    chat.held.hold((frame) => frame.t === "result");
    await answer("Stop and settle");
    await settle(() => chat.held.waiting().length === 1);
    chat.held.drop();
    chat.me.sockets.at(-1)!.socket.terminate();
    await settle(() => runtime.drafts.lostEdits(draft).length === 1);
    await reconnected(chat);
    await stopAndSettle(renderer, chat.key);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(box().text).toBe("Typed since");
    const lost = runtime.drafts.lostEdits(draft);
    expect(lost.map(({ text }) => text)).toEqual(["And this", "First of all"]);
    // As the composer has them back, one after the other.
    await act(async () => lost.forEach(({ id }) => runtime.drafts.editEnded(id, true)));
    expect(box().text).toBe("First of all\nAnd this\nTyped since");
  });

  it("#6319: with no room to keep a copy, nothing is taken out or settled, and the line says why", async () => {
    const { chat, renderer, storage } = await waiting("First of all");
    const { set } = storage;
    storage.set = (key, value) =>
      value.includes('"edits"') ? Promise.reject(new Error("full")) : set(key, value);
    await stopAndSettle(renderer, chat.key);
    await answer("Stop and settle");
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(`Couldn't settle Disk space. ${NOT_KEPT}`);
    expect(chat.sent("queued.take-back")).toEqual([]);
    expect(chat.sent("task.archive")).toEqual([]);
  });

  /** An engine from before the read. */
  const older = ({ me: { client } }: EngineChat) => {
    const read = client.read.bind(client);
    client.read = (kind, payload) =>
      kind === "task.waiting" ? Promise.reject(new NotAvailable()) : read(kind, payload);
  };
  const REFUSED = "Couldn't settle Disk space. This task is still working. Stop it first.";

  it("#6319: on an engine from before the read, one that waits leaves the task as it is, and the line says why", async () => {
    const { chat, renderer, box } = await waiting("First of all");
    older(chat);
    await choose(await hold(renderer, chat.key), "Stop and settle…");
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(REFUSED);
    expect(native.alerts).toEqual([]);
    expect(chat.sent("task.archive")).toEqual([]);
    expect(chat.sent("queued.take-back")).toEqual([]);
    expect(box().text).toBe("Typed since");
  });

  it("#6319: on an engine from before the read, with none waiting it asks as before, and one that arrives before the answer leaves the task as it is", async () => {
    const { chat, renderer } = await waiting();
    older(chat);
    const asked = await stopAndSettle(renderer, chat.key);
    expect(asked.message).toBe(
      "Otto is still working on this task. Settling it will stop this run.",
    );
    await queue(chat, "One more thing");
    await answer("Stop and settle");
    await settle(() => all(renderer, "task-notice-text").length === 1);
    expect(notice(renderer)).toBe(REFUSED);
    expect(chat.sent("task.archive")).toEqual([]);
    expect(all(renderer, `task-${chat.key}`)).toHaveLength(1);
  });

  it("#6319: on an engine from before the read, with none waiting it settles", async () => {
    const { chat, renderer } = await waiting();
    older(chat);
    await stopAndSettle(renderer, chat.key);
    await answer("Stop and settle");
    await settle(() => all(renderer, `task-${chat.key}`).length === 0);
    expect(chat.sent("task.archive")).toEqual([{ taskId: chat.key, stop: true }]);
  });
});

describe("Pin and Unpin on the engine (F-715)", () => {
  const rowKeys = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll(
        (node) =>
          typeof node.type === "string" &&
          typeof node.props.testID === "string" &&
          node.props.testID.startsWith("task-") &&
          !node.props.testID.startsWith("task-title-") &&
          !node.props.testID.startsWith("task-time-") &&
          !node.props.testID.startsWith("task-pin-") &&
          !node.props.testID.startsWith("task-notice"),
      )
      .map((node) => (node.props.testID as string).slice("task-".length));

  it("F-715: pinning an older task moves it first with its pin and accessible label, unpinning puts it back, and a pin from another device shows live", async () => {
    const { chat, renderer } = await listed();
    const older = chat.key;
    let newer = "";
    await act(async () => {
      newer = (
        await chat.session.apply({
          type: "newTask",
          botId: chat.botId,
          label: "Water the beds",
        })
      ).key;
    });
    await settle(() => rowKeys(renderer).length === 2);
    expect(rowKeys(renderer)).toEqual([newer, older]);
    expect(all(renderer, `task-pin-${older}`)).toHaveLength(0);
    expect(one(renderer, `task-${older}`).props.accessibilityLabel).not.toContain(", pinned");

    // Pin from the hold menu: moves first, shows pin icon, announces and reads ", pinned".
    const pinSheet = await hold(renderer, older);
    expect(pinSheet.titles).toContain("Pin");
    await choose(pinSheet, "Pin");
    await settle(() => all(renderer, `task-pin-${older}`).length === 1);
    expect(chat.sent("task.pin")).toEqual([{ taskId: older, pinned: true }]);
    expect(rowKeys(renderer)).toEqual([older, newer]);
    expect(one(renderer, `task-${older}`).props.accessibilityLabel).toContain(", pinned");
    expect(native.announced).toContain("Pinned Disk space.");

    // Unpin from the hold menu: offers Unpin, removes pin icon, restores recency order.
    const unpinSheet = await hold(renderer, older);
    expect(unpinSheet.titles).toContain("Unpin");
    await choose(unpinSheet, "Unpin");
    await settle(() => all(renderer, `task-pin-${older}`).length === 0);
    expect(chat.sent("task.pin")).toEqual([
      { taskId: older, pinned: true },
      { taskId: older, pinned: false },
    ]);
    expect(rowKeys(renderer)).toEqual([newer, older]);
    expect(one(renderer, `task-${older}`).props.accessibilityLabel).not.toContain(", pinned");
    expect(native.announced).toContain("Unpinned Disk space.");

    // Pinned on another device: updates live on the iPhone without sending from this device.
    const other = await peer(chat.address);
    await connected(other.client);
    await act(async () => {
      await other.apply({
        type: "pinTask",
        key: older,
        pinned: true,
        stamp: stamp(other.client),
      });
    });
    await settle(() => all(renderer, `task-pin-${older}`).length === 1);
    expect(rowKeys(renderer)).toEqual([older, newer]);
    expect(one(renderer, `task-${older}`).props.accessibilityLabel).toContain(", pinned");
    expect(chat.sent("task.pin")).toHaveLength(2);
  });

  it("F-715: a refused pin says why scrubbed of credentials, and a lost answer says it couldn't confirm the change", async () => {
    const refused = await listed({
      send: (chat) => (command) =>
        command.type === "pinTask"
          ? Promise.reject(new Error(`rejected for ${CREDENTIAL}`))
          : chat.session.apply(command),
    });
    await choose(await hold(refused.renderer, refused.chat.key), "Pin");
    await settle(() => all(refused.renderer, "task-notice-text").length === 1);
    expect(notice(refused.renderer)).toBe(`Couldn't pin it. rejected for ${REDACTED}`);
    expect(all(refused.renderer, `task-pin-${refused.chat.key}`)).toHaveLength(0);

    const lost = await listed({
      send: (chat) => (command) =>
        command.type === "pinTask"
          ? Promise.reject(new OutcomeUnknownError())
          : chat.session.apply(command),
    });
    await choose(await hold(lost.renderer, lost.chat.key), "Pin");
    await settle(() => all(lost.renderer, "task-notice-text").length === 1);
    expect(notice(lost.renderer)).toMatch(/^Couldn't confirm the change\. Showing what .+ has\.$/);
  });
});

it("#3321: an open rename sheet stays open, with the words typed in it, when the bot's tasks move to another list, as folding the Duo moves them", async () => {
  const chat = await engineChat([]);
  let lists = ["folded"];
  const renderer = await drawOver(
    chat,
    (state) =>
      createElement(
        Fragment,
        null,
        ...lists.map((key) =>
          createElement(BotTasks, {
            key,
            state,
            bot: state.bots.find((each) => each.id === chat.botId)!,
            seen: {},
            now: Date.now(),
            openKey: null,
            onBack: () => {},
            onProfile: () => {},
            onOpenTask: () => {},
            onTaskGone: () => {},
          }),
        ),
      ),
    { runtime: chat.runtime() },
  );
  const show = (next: string[]) =>
    act(async () => {
      lists = next;
      chat.me.client.store.set({ ...chat.me.client.store.get() });
    });
  await rename(renderer, chat.key);
  await act(async () => one(renderer, "rename-field").props.onChangeText("Disk"));
  // Unfolding: the folded list goes and the open pane's list starts.
  await show(["open"]);
  expect(one(renderer, "rename-field").props.value).toBe("Disk");
  await act(async () => one(renderer, "rename-field").props.onChangeText("Disk check"));
  // Folding back: the folded list starts again while the open pane's stays, out of sight.
  await show(["open", "folded"]);
  expect(one(renderer, "rename-field").props.value).toBe("Disk check");
  await show(["folded"]);
  expect(one(renderer, "rename-field").props.value).toBe("Disk check");
  await press(one(renderer, "rename-save"));
  await settle(() => chat.task().title === "Disk check");
  expect(all(renderer, "rename-field")).toHaveLength(0);
});
