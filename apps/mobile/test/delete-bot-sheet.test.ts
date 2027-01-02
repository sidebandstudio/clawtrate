// Delete bot… on the iPhone (F-050, F-276, F-464): the sheet's words are the desktop's, the folder
// switch follows the folder rule, and one delete is sent only once the name is typed. Bots are
// made up.
import {
  initialState,
  type Bot,
  type BotDeleteRead,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  ROUTINES_STOP,
  routinesUndoLine,
  TEAM_ROUTINES_PAUSE,
} from "../../../packages/ui/src/bots/delete-words.ts";
import { DeleteBotSheet } from "../src/components/DeleteBotSheet.tsx";
import { createSecrets } from "../src/host/secrets.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), dismiss: vi.fn() },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  Modal: "Modal",
  Text: "Text",
  TextInput: "TextInput",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Switch: "Switch",
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({ send, redact: secrets.redact, engine: true, work }),
}));

const work = { bot: vi.fn() };
const secrets = createSecrets();
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
const onClose = vi.fn();
const pip = { id: "pip", name: "Pip", isDefault: false } as Bot;
const stamp = { gatewayId: "engine-a", target: 7 };
const state: ClawtrateState = {
  ...initialState,
  bots: [pip],
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    computer: "this Mac",
    canManage: true,
    ...stamp,
  },
};
/** What the engine client reads of a bot: its folder is its own, with no path. */
const engineRead = (over: Partial<BotDeleteRead> = {}): BotDeleteRead => ({
  stamp,
  botId: "pip",
  listed: true,
  main: false,
  name: "Pip",
  nameDigest: "0".repeat(64),
  confirm: { text: "Pip", by: "name" },
  createdAt: 2,
  workspace: null,
  folder: "own",
  sharedWith: [],
  sharedOmitted: 0,
  ...over,
});

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  send.mockReset();
  work.bot.mockReset();
  onClose.mockReset();
});

async function open(read: BotDeleteRead, deleted?: () => void) {
  send.mockImplementation(async (command) =>
    command.type === "readBotDelete"
      ? read
      : {
          kind: "answered",
          deleteFiles: command.type === "deleteBot" && command.deleteFiles,
          removedBindings: 0,
          removed: [],
          removedOmitted: 0,
          missingOmitted: 0,
          failed: [],
          failedOmitted: 0,
          purgeFailed: false,
          listed: false,
        },
  );
  const sheet = (current: ClawtrateState) =>
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      createElement(DeleteBotSheet, {
        bot: pip,
        name: "Pip",
        state: current,
        onClose,
        ...(deleted && { onStack: { short: vi.fn(), deleted } }),
      }),
    );
  await act(async () => {
    view = create(sheet(state));
  });
  return (next: ClawtrateState) => act(async () => view!.update(sheet(next)));
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const byId = (testID: string) =>
  view!.root.find((node) => typeof node.type === "string" && node.props.testID === testID);
const button = (testID: string) =>
  view!.root.find(
    (node) =>
      node.type === ("Pressable" as ReactTestInstance["type"]) && node.props.testID === testID,
  );
const folder = () => byId("bot-delete-folder");
const type = (value: string) => act(async () => byId("bot-delete-type").props.onChangeText(value));
const deletes = () => send.mock.calls.filter(([command]) => command.type === "deleteBot");

it("F-050 F-276: the sheet lists what goes and what stays in the desktop's words, and deletes once the name is typed, with the folder when the switch is on", async () => {
  await open(engineRead());
  expect(textOf(byId("bot-delete-title"))).toBe("Delete Pip?");
  expect(textOf(byId("bot-delete-lead"))).toBe("Deleting Pip can't be undone.");
  expect(textOf(byId("bot-delete-goes"))).toBe(
    ["This Mac removes", "• Pip, with its settings and its place in your sidebar"].join(""),
  );
  expect(textOf(byId("bot-delete-stays"))).toBe(
    [
      "Clawtrate asks this Mac to keep",
      "• Its tasks, with the files sent in them, and its routines; the app can't bring them back",
      "• Its folder, with its job, instructions, memory, skills and files",
      "• What Pip said in other bots' tasks",
    ].join(""),
  );
  expect(folder().props).toMatchObject({
    value: false,
    disabled: false,
    accessibilityLabel: "Also remove this bot's folder",
  });
  // Said once, in the lead.
  expect(textOf(byId("bot-delete-final"))).toBe("Pip and its tasks won't come back.");
  expect(textOf(byId("bot-delete-stops"))).toBe(
    "Clawtrate will cancel this bot's queued work and ask it to stop any work in progress. Other bots can keep working.",
  );
  // Only what doesn't come back is red; what happens to the work is in the sheet's grey.
  const { c } = themeFor("dark");
  expect(byId("bot-delete-final").props.style[0].color).toBe(c.danger);
  expect(byId("bot-delete-stops").props.style[0].color).toBe(c["text-muted"]);

  // The name typed exactly, or Delete does nothing.
  await type("pip");
  expect(button("bot-delete-confirm").props.disabled).toBe(true);
  await act(async () => folder().props.onValueChange(true));
  expect(textOf(byId("bot-delete-goes"))).toBe(
    [
      "This Mac removes",
      "• Pip, with its settings and its place in your sidebar",
      "• Its tasks, with the files sent in them",
      "• Its routines",
      "• Its folder, with its job, instructions, memory, skills and files",
    ].join(""),
  );
  expect(textOf(byId("bot-delete-stays"))).not.toContain("Its folder");
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toEqual([
    [
      expect.objectContaining({
        type: "deleteBot",
        botId: "pip",
        stamp,
        deleteFiles: true,
        typed: "Pip",
      }),
    ],
  ]);
});

it("F-464: a folder another bot uses has the switch off and turned off, says who uses it, and is kept", async () => {
  await open(engineRead({ folder: "shared", sharedWith: ["Otto"] }));
  expect(folder().props).toMatchObject({ value: false, disabled: true });
  expect(textOf(byId("bot-delete-folder-line"))).toBe("Also used by Otto");
  expect(textOf(byId("bot-delete-stays"))).toContain(
    "• Its folder, with its job, instructions, memory, skills and files. Also used by Otto.",
  );
  // Even a switch turned on behind the rule's back sends the folder kept.
  await act(async () => folder().props.onValueChange(true));
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toEqual([[expect.objectContaining({ deleteFiles: false })]]);
});

it("#4746: the sheet names each team the bot leads and the chats that go with it, in the Mac's words", async () => {
  await open(
    engineRead({
      leads: [
        { team: "Homes", chats: 2 },
        { team: "Flats", chats: 0 },
      ],
    }),
  );
  expect(textOf(byId("bot-delete-teams"))).toBe(
    [
      "Pip leads the team Homes. The team stays and needs a new lead, but its 2 chats go with Pip.",
      "Pip leads the team Flats. The team stays and needs a new lead.",
    ].join(""),
  );
});

it("#7853: a bot with only saved apps keeps them in Apps without reviewing any loss", async () => {
  await open(engineRead({ apps: { count: 1, names: ["Workouts"], stay: true } }));
  await act(async () => folder().props.onValueChange(true));
  expect(textOf(byId("bot-delete-stays"))).toContain("Your saved app stays in Apps (Workouts).");
  expect(textOf(byId("bot-delete-goes"))).not.toContain("app");
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toMatchObject([
    [{ reviewed: expect.not.objectContaining({ reviewedApps: expect.anything() }) }],
  ]);
});

it("#7853: the folder switch changes hidden apps to deleted ones and a new count needs fresh consent", async () => {
  const apps = { count: 1, names: ["Workouts"], stay: true };
  await open(engineRead({ apps, unsavedApps: 2 }));
  expect(textOf(byId("bot-delete-goes"))).toContain(
    "2 unsaved apps and their entries will be hidden.",
  );
  await act(async () => folder().props.onValueChange(true));
  expect(textOf(byId("bot-delete-goes"))).toContain(
    "2 unsaved apps and all entries in them will be deleted.",
  );
  expect(textOf(byId("bot-delete-stays"))).toContain("Your saved app stays in Apps (Workouts).");
  send.mockResolvedValueOnce({
    kind: "changed",
    reason: "apps",
    read: engineRead({ apps, unsavedApps: 1 }),
  });
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toMatchObject([[{ deleteFiles: true, reviewed: { reviewedApps: 2 } }]]);
  expect(textOf(byId("bot-delete-note"))).toBe(
    "Pip's apps have changed since you looked. Nothing was deleted. Check what goes, then delete again.",
  );
  expect(byId("bot-delete-type").props.value).toBe("");
  expect(folder().props.value).toBe(false);
  expect(textOf(byId("bot-delete-goes"))).toContain(
    "1 unsaved app and its entries will be hidden.",
  );
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()[1]).toMatchObject([{ deleteFiles: false, reviewed: { reviewedApps: 1 } }]);
});

it("#7842: new messages clear the name and a second confirmation uses the new bot read", async () => {
  await open(engineRead({ seen: 0 }));
  send.mockResolvedValueOnce({
    kind: "changed",
    reason: "messages",
    read: engineRead({ seen: 3 }),
  });
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toMatchObject([[{ seen: 0 }]]);
  expect(textOf(byId("bot-delete-note"))).toBe("This bot has new messages.");
  expect(byId("bot-delete-type").props.value).toBe("");
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deletes()).toMatchObject([[{ seen: 0 }], [{ seen: 3 }]]);
});

it("F-050: a delete the engine refused keeps the sheet, says why, and asks for the name again", async () => {
  await open(engineRead());
  send.mockImplementation(async () => ({ kind: "not-sent", message: "Pip is busy." }));
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(textOf(byId("bot-delete-note"))).toBe("Couldn't delete Pip: Pip is busy.");
  expect(byId("bot-delete-type").props.value).toBe("");
  expect(onClose).not.toHaveBeenCalled();
});

it("F-050: a delete the engine answered ends on a short sheet, as tall as what it says, whose Close closes it", async () => {
  await open(engineRead());
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  const modals = () => view!.root.findAll((node) => node.type === ("Modal" as never));
  const [confirm, result] = modals();
  // The confirmation's sheet goes first: iOS presents one sheet at a time.
  expect(confirm!.props).toMatchObject({ presentationStyle: "pageSheet", visible: false });
  expect(result!.props).toMatchObject({ transparent: true, visible: false });
  await act(async () => confirm!.props.onDismiss());
  expect(modals()[1]!.props.visible).toBe(true);

  const card = byId("bot-delete-result");
  expect(textOf(byId("bot-delete-title"))).toBe("Pip was deleted");
  // Sized to its content at the foot of the screen, not stretched over it.
  expect(card.props.style).not.toHaveProperty("flex");
  expect(card.props.style).not.toHaveProperty("height");
  expect(card.parent!.props.style).toMatchObject({ justifyContent: "flex-end" });
  const close = button("bot-delete-cancel");
  expect(textOf(close)).toBe("Close");
  expect(card.findAll((node) => node === close)).toHaveLength(1);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => close.props.onPress({ nativeEvent: {} }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("#9372: the sheet names who waits for the bot's answer and each routine that stops, with what Undo does for them, in the Mac's words", async () => {
  const at = { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null } as const;
  const routines = {
    on: [
      { id: "r1", name: "Morning rounds", schedule: { ...at, name: null }, nextRunAt: null },
      { id: "r2", name: "Tour", schedule: { ...at, name: null }, nextRunAt: null, lead: "Marlow" },
    ],
    paused: 0,
  };
  const waiting = [{ bot: "Marlow", by: "bot" as const, team: "Homes" }];
  await open(engineRead({ routines, waiting, restorable: true }), vi.fn());
  expect(textOf(byId("bot-delete-teams"))).toBe(
    "Marlow is waiting for Pip's answer in the team Homes, and won't get it.",
  );
  expect(textOf(byId("bot-delete-routines"))).toBe(
    `${ROUTINES_STOP}• Morning rounds• Marlow’s team routine Tour`,
  );
  const said = () => textOf(byId("bot-delete-sheet"));
  expect(said()).toContain(TEAM_ROUTINES_PAUSE);
  expect(said()).toContain(routinesUndoLine(routines));
  // Without Undo nothing puts them back, and with none on there is nothing to list.
  await open(engineRead({ routines }));
  expect(said()).not.toContain("Undo puts");
  await open(engineRead({ routines: { on: [], paused: 2 } }));
  expect(said()).not.toContain(ROUTINES_STOP);
  expect(said()).not.toContain("is waiting for");
});

it("#9372: a routine due tomorrow is due today once midnight has passed on an open sheet", async () => {
  const late = new Date(2026, 9, 5, 23, 59, 50).getTime();
  vi.useFakeTimers({ now: late, toFake: ["Date", "setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  const schedule = { kind: "cron", expr: "0 8 * * *", everyMs: null, tz: null, at: null } as const;
  const nextRunAt = new Date(2026, 9, 6, 8).getTime();
  const on = [{ id: "r1", name: "Rounds", schedule: { ...schedule, name: null }, nextRunAt }];
  await open(engineRead({ routines: { on, paused: 0 } }));
  expect(textOf(byId("bot-delete-routines"))).toContain("due tomorrow");
  await act(async () => void vi.advanceTimersByTime(30_000));
  expect(textOf(byId("bot-delete-routines"))).toContain("due today");
});

it("#8229: keeping the folder offers Undo and hands the confirmed delete to the screen under the sheet", async () => {
  const deleted = vi.fn();
  await open(engineRead({ restorable: true }), deleted);
  expect(textOf(byId("bot-delete-lead"))).toContain("You can undo");
  expect(textOf(byId("bot-delete-goes"))).toContain("Undo doesn't bring");
  expect(textOf(byId("bot-delete-stays"))).not.toContain("can't bring them back");
  expect(textOf(byId("bot-delete-final"))).toContain("Once Undo is gone");
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deleted).toHaveBeenCalledWith(stamp);
});

it("#8229: removing the folder withdraws Undo before confirmation and keeps the result sheet", async () => {
  const deleted = vi.fn();
  await open(engineRead({ restorable: true }), deleted);
  expect(textOf(byId("bot-delete-lead"))).toContain("You can undo");
  await act(async () => folder().props.onValueChange(true));
  expect(textOf(byId("bot-delete-lead"))).toBe("Deleting Pip can't be undone.");
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deleted).not.toHaveBeenCalled();
  expect(byId("bot-delete-result")).toBeDefined();
});

it("#8229: a lost delete answer offers Undo only once the engine confirms the bot is removed", async () => {
  const deleted = vi.fn();
  const update = await open(engineRead({ restorable: true }), deleted);
  send.mockRejectedValueOnce(new Error("Connection lost."));
  await type("Pip");
  await act(async () => button("bot-delete-confirm").props.onPress({ nativeEvent: {} }));
  expect(deleted).not.toHaveBeenCalled();
  expect(textOf(byId("bot-delete-title"))).toContain("didn't confirm");
  work.bot.mockReturnValue({ status: "removed" });
  await update({ ...state, bots: [] });
  expect(deleted).toHaveBeenCalledWith(stamp);
});
