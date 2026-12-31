// A bot or a chat quieted from its menu in the sidebar (#7234), through the real Rail: what the menu
// offers and does, and what a quiet row says. The fixture's stand-in keeps what is chosen. The looks
// and the keyboard are in visual/quiet-menu.visual.spec.ts.
import {
  initialState,
  type Bot,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fixtureNotifications,
  type FixtureNotifications,
} from "../../../apps/desktop/src/fixture/notifications.ts";
import { NotificationsRow, TaskNotificationsRow } from "../src/bots/NotificationsRow.tsx";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { saveTaskChoice } from "../src/notify.ts";
import { Rail } from "../src/Rail.tsx";
import { useSelection } from "../src/selection.ts";
import {
  act,
  create,
  setUpRailWorld,
  storage,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

// A question is drawn over the whole app: here in its place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: ReactNode) => children,
}));
setUpRailWorld();

/** 5:40 PM: an hour ends at 6:40, and the first whole hour to offer is 7. */
const NOW = new Date(2026, 11, 28, 17, 40);
const ENGINE = "11111111-1111-4111-8111-111111111111";
const AWAY = "22222222-2222-4222-8222-222222222222";
const DISK = "agent:otto:disk";
const bot = (id: string, name: string): Bot => ({
  ...{ id, name, emoji: null, avatarUrl: null, theme: null, model: null, isDefault: false },
});
const task = (key: string, title: string, isMain = false): Task => ({
  ...{ key, title, isMain, botId: "otto", sessionId: `s-${key}`, preview: null },
  ...{ updatedAt: NOW.getTime(), status: "idle", unread: false },
});
const OTTO = bot("otto", "Otto");
const tasks = { otto: [task("agent:otto:main", "Main", true), task(DISK, "Disk space")] };
const read = { gatewayId: ENGINE, target: 1, connectedAt: 1 };
const state = (over: Partial<ClawtrateState> = {}): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", ...read, canOperate: true },
  },
  discovery: { ...initialState.discovery, status: "ready", botsRead: read, tasksRead: read },
  bots: [OTTO],
  tasksByBot: tasks,
  ...over,
});

beforeEach(() => {
  storage.clear();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => void vi.useRealTimers());

/** What a row's menu opens at. */
const rect = { left: 0, right: 200, top: 0, bottom: 30, width: 200, height: 30 };
const row = {
  ...{ getBoundingClientRect: () => rect, closest: () => null, querySelector: () => null },
  ...{ focus: () => {}, isConnected: true },
};
const at = {
  currentTarget: row,
  clientX: 1,
  clientY: 1,
  preventDefault() {},
  stopPropagation() {},
};

async function open(
  host: FixtureNotifications | undefined,
  first = state(),
  more: Partial<Parameters<typeof Rail>[0]> = {},
  /** What is open beside the sidebar. */
  beside: ReactNode = null,
) {
  let now = first;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const bridge = {
    ...{ getState: () => now, info: { kind: "desktop", version: "0.0.0-test" } },
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ...{ send: async () => {}, invoke: async () => undefined },
    ...(host && { notifications: host }),
  } as unknown as ClawtrateBridge;
  function Shown() {
    const state = useClawtrateState();
    const selection = useSelection(state, true);
    return createElement(Rail, {
      ...{ botHomes: state.botHomes, botHomeId: state.botHomeId },
      ...{ bots: selection.listed, knownBotIds: state.bots.map(({ id }) => id) },
      ...{ tasksByBot: state.tasksByBot, discovery: state.discovery },
      ...{ connection: state.connection, sidebar: state.sidebar, selection },
      ...{ catchingUp: false, onePane: false, inert: false, interactive: true },
      ...{ onOpen: () => {}, onShowList: () => {}, onShowWaiting: () => false },
      onShowCard: () => {},
      ...{ onOpenSettings: () => {}, onNewBot: () => {} },
      ...more,
    });
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: [createElement(Shown, { key: 0 }), beside],
      }),
    );
  });
  const all = (test: (node: Instance) => boolean) =>
    tree.root.findAll((node) => typeof node.type === "string" && test(node));
  const rowOf = (testId: string, key: string, value: string) =>
    all((node) => node.props["data-testid"] === testId && node.props[key] === value)[0]!;
  const otto = () => rowOf("bot", "data-bot", "otto");
  const ottos = () =>
    all((node) => node.props["data-testid"] === "bot" && node.props["data-bot"] === "otto");
  const disk = () => rowOf("task", "data-key", DISK);
  const items = () => all((node) => node.props["role"] === "menuitem");
  const item = (name: string) => items().find((node) => textOf(node).startsWith(name));
  const dialog = () => all((node) => node.props["role"] === "dialog")[0];
  const press = async (name: string) => {
    const button =
      item(name) ?? all((node) => node.type === "button" && textOf(node) === name).at(-1);
    await act(async () => (button!.props.onClick as (event: unknown) => void)(at));
  };
  return {
    ...{ otto, ottos, disk, items, item, press },
    set: (next: ClawtrateState) =>
      act(async () => {
        now = next;
        for (const listener of listeners) listener(now);
      }),
    /** Opens a row's menu, and its Notifications. */
    menu: async (of: () => Instance) => {
      await act(async () => (of().props.onContextMenu as (event: unknown) => void)(at));
    },
    choices: () => items().map((node) => textOf(node)),
    menuText: () => all((node) => node.props["role"] === "menu").map((node) => textOf(node))[0],
    dialog,
    // UntilField renders its own hint. Read the rendered span, not the dialog's input props.
    untilHint: () => textOf(dialog()!.findAllByProps({ id: "quiet-until" })[0]!),
    time: (text: string) =>
      act(async () => {
        const field = all((node) => node.props["data-testid"] === "quiet-until-time")[0]!;
        const event = { target: { value: text } };
        (field.props.onChange as (event: unknown) => void)(event);
      }),
    notice: () =>
      all((node) => node.props["data-testid"] === "rail-notice").map((node) => textOf(node))[0],
    said: () => all((node) => node.props["role"] === "status").map((node) => textOf(node)),
    alerts: () => all((node) => node.props["role"] === "alert").map((node) => textOf(node)),
    toggle: () => all((node) => node.props["aria-labelledby"] === "bot-notify-label")[0]!,
    says: (node: Instance) => node.props["aria-label"] as string,
    bells: () => all((node) => /\b(bot|task)-quiet\b/.test(String(node.props["className"]))).length,
    close: () => act(async () => tree.unmount()),
  };
}
const stand = (param = "on") => fixtureNotifications(param)!;
const OFF = ["For an hour", "Until tomorrow morningTomorrow, 8 AM", "Until…"];
const FOR_GOOD = "Until I turn them on";

it("#7234: a bot's menu turns its notifications off for an hour; its row says until when, until they are on again", async () => {
  const host = stand();
  const shown = await open(host);
  expect(shown.bells()).toBe(0);
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  expect(shown.choices()).toEqual([...OFF, FOR_GOOD]);
  await shown.press("For an hour");
  expect(shown.items()).toEqual([]);
  expect(shown.says(shown.otto())).toMatch(/, notifications off until 6:40 PM$/);
  expect(shown.otto().props["title"]).toBe("Notifications off until 6:40 PM");
  expect(shown.bells()).toBe(1);
  // Its chats have no mark of their own: the bot's says it.
  expect(shown.says(shown.disk())).toBe("Disk space");

  await shown.menu(shown.otto);
  expect(textOf(shown.item("Notifications")!)).toBe("NotificationsOff until 6:40 PM");
  await shown.press("Notifications");
  expect(shown.choices()).toEqual(["Turn on now", ...OFF, FOR_GOOD]);
  // The time is over while the menu is open, as the host tells the window: every row stays where it
  // is under the keyboard, and the one that is over presses nothing but the menu closed.
  await act(async () => void (await host.setBot("otto", true)));
  expect(shown.choices()).toEqual(["Turn on now", ...OFF, FOR_GOOD]);
  expect(shown.item("Turn on now")!.props["aria-disabled"]).toBe(true);
  expect(shown.item("For an hour")!.props["aria-disabled"]).toBeUndefined();
  const kept = vi.spyOn(host, "setBot");
  await shown.press("Turn on now");
  expect(kept).not.toHaveBeenCalled();
  expect(shown.items()).toEqual([]);
  expect(shown.bells()).toBe(0);
  expect(shown.otto().props["title"]).toBeUndefined();
  await shown.close();
});

it("#7234: until turned on: the row says off with no end, and one press turns them on", async () => {
  const host = stand();
  const shown = await open(host);
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  await shown.press(FOR_GOOD);
  expect((await host.get()).off).toEqual(["otto"]);
  expect(shown.says(shown.otto())).toMatch(/, notifications off$/);
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  expect(shown.choices()).toEqual(["Turn on now", ...OFF]);
  await shown.press("Turn on now");
  expect((await host.get()).off).toEqual([]);
  expect(shown.bells()).toBe(0);
  await shown.close();
});

it("#7234: a chat's own go off and follow its bot's again, or on by themselves while the bot's are off", async () => {
  const host = stand();
  const shown = await open(host);
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press("Until tomorrow morning");
  expect(shown.says(shown.disk())).toBe("Disk space, notifications off until tomorrow, 8 AM");
  expect(shown.says(shown.otto())).not.toContain("notifications off");
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press("Turn on now");
  expect(shown.says(shown.disk())).toBe("Disk space");
  expect((await host.get()).tasks).toEqual([]);

  // Quiet for good and on again: as its bot's, so turning the bot off later quiets it too.
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press(FOR_GOOD);
  expect((await host.get()).tasks).toMatchObject([{ taskKey: DISK, on: false }]);
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press("Turn on now");
  expect((await host.get()).tasks).toEqual([]);

  await act(async () => void (await host.setBot("otto", false)));
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  expect(shown.menuText()).toContain("Otto's own (Off)");
  await shown.press("Turn on now");
  expect((await host.get()).tasks).toMatchObject([{ taskKey: DISK, on: true }]);
  await shown.close();
});

it("#7234: Until closes if the bot is replaced under the same id", async () => {
  const host = stand();
  const listed = (createdAt: number) => state({ bots: [{ ...OTTO, createdAt }] });
  const shown = await open(host, listed(10));
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  await shown.press("Until…");
  await shown.time("20:30");
  await shown.set(listed(10));
  expect(shown.dialog()).toBeDefined();
  await shown.set(listed(20));
  expect(shown.dialog()).toBeUndefined();
  expect(shown.bells()).toBe(0);
  await shown.close();
});

it("#7234: an old Until save leaves the replacement bot's new time alone", async () => {
  const host = stand();
  const save = Promise.withResolvers<NotificationsSnapshot>();
  const write = vi.spyOn(host, "setOffFor").mockImplementationOnce(() => save.promise);
  const listed = (createdAt: number) => state({ bots: [{ ...OTTO, createdAt }] });
  const shown = await open(host, listed(10));
  const ask = async (time: string) => {
    await shown.menu(shown.otto);
    await shown.press("Notifications");
    await shown.press("Until…");
    await shown.time(time);
  };
  await ask("20:30");
  await shown.press("Turn off");
  expect(write).toHaveBeenCalledOnce();
  await shown.set(listed(20));
  expect(shown.dialog()).toBeUndefined();
  await ask("21:15");
  await act(async () => save.resolve(await host.get()));
  expect(shown.dialog()).toBeDefined();
  expect(shown.untilHint()).toBe("Off until 9:15 PM");
  await shown.close();
});

it("#7234: Until… asks for a time, says when that is, and turns nothing off before it is confirmed", async () => {
  const host = stand();
  const shown = await open(host);
  const ask = async () => {
    await shown.menu(shown.otto);
    await shown.press("Notifications");
    await shown.press("Until…");
  };
  await ask();
  expect(textOf(shown.dialog()!)).toContain("Turn off notifications for Otto");
  expect(shown.untilHint()).toBe("Off until 7 PM");
  await shown.press("Cancel");
  expect(shown.bells()).toBe(0);
  await ask();
  await shown.time("");
  await shown.press("Turn off");
  expect(textOf(shown.dialog()!)).toContain("Choose a time.");
  expect(shown.bells()).toBe(0);
  await shown.time("17:00");
  expect(shown.untilHint()).toBe("Off until tomorrow, 5 PM");
  await shown.press("Turn off");
  expect(shown.dialog()).toBeUndefined();
  expect(shown.says(shown.otto())).toMatch(/, notifications off until tomorrow, 5 PM$/);
  await shown.close();
});

it("#7234: the end that was read is the one that is kept, and one that has passed by the press asks again", async () => {
  const host = stand();
  const shown = await open(host);
  const kept = vi.spyOn(host, "setOffFor");
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  await shown.press("Until…");
  await shown.time("17:45");
  expect(shown.untilHint()).toBe("Off until 5:45 PM");
  vi.setSystemTime(new Date(2026, 11, 28, 17, 46));
  await shown.press("Turn off");
  expect(kept).not.toHaveBeenCalled();
  expect(textOf(shown.dialog()!)).toContain("That time has passed. Choose again.");
  expect(shown.untilHint()).toBe("Off until tomorrow, 5:45 PM");
  await shown.press("Turn off");
  const until = new Date(2026, 11, 29, 17, 45).getTime();
  expect(kept.mock.calls).toEqual([[{ botId: "otto" }, { until }]]);
  await shown.close();
});

it("#7234: a chat quiet for less long than its bot says its bot's end, on its row and in its menu", async () => {
  const host = stand();
  await host.setOffFor({ botId: "otto" }, "morning");
  const shown = await open(host);
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press("For an hour");
  expect(shown.says(shown.disk())).toBe("Disk space, notifications off until tomorrow, 8 AM");
  await shown.menu(shown.disk);
  expect(textOf(shown.item("Notifications")!)).toBe(
    "NotificationsOtto's own (Off until tomorrow, 8 AM)",
  );
  await shown.press("Notifications");
  await shown.press("Turn on now");
  expect((await host.get()).tasks).toMatchObject([{ taskKey: DISK, on: true }]);
  // On by itself afterwards, only its own end counts.
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press("For an hour");
  expect(shown.says(shown.disk())).toBe("Disk space, notifications off until 6:40 PM");
  await shown.close();
});

it("#7234: a choice this device couldn't keep says so and leaves the row as it was", async () => {
  const shown = await open(stand("failing"));
  for (const choice of ["For an hour", FOR_GOOD]) {
    await shown.menu(shown.otto);
    await shown.press("Notifications");
    await shown.press(choice);
    expect(shown.notice()).toContain("Couldn't keep this for Otto.");
    expect(shown.bells()).toBe(0);
  }
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  await shown.press("Until…");
  await shown.press("Turn off");
  expect(textOf(shown.dialog()!)).toContain("Couldn't keep this for Otto.");
  await shown.close();
});

it("#7234: with this device's notifications off the item says so and opens nothing, and a host without any has none", async () => {
  const shown = await open(stand("off"));
  for (const of of [shown.otto, shown.disk]) {
    await shown.menu(of);
    const item = shown.item("Notifications")!;
    expect(textOf(item)).toBe("NotificationsNotifications are off on this Mac.");
    expect(item.props["aria-disabled"]).toBe(true);
    expect(item.props["onClick"]).toBeUndefined();
  }
  await shown.close();
  const none = await open(undefined);
  await none.menu(none.otto);
  expect(none.items().length).toBeGreaterThan(0);
  expect(none.item("Notifications")).toBeUndefined();
  await none.close();
});

it("#7234: a connection that drops while a chat's choices are open leaves none to press", async () => {
  const shown = await open(stand());
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  const { connection } = state();
  await shown.set(state({ connection: { ...connection, status: "reconnecting" } }));
  for (const item of shown.items()) expect(item.props["aria-disabled"]).toBe(true);
  await shown.close();
});

it("#7234: a quiet bot on another computer has its bell too, until its end", async () => {
  const home = (id: string, gatewayId: string, current: boolean): BotHome => ({
    ...{ id, name: id === "here" ? "This Mac" : "Studio", kind: id === "here" ? "here" : "code" },
    ...{ current, connected: true, gatewayId, bots: [bot("otto", "Otto")], tasksByBot: tasks },
  });
  const homes = [home("here", ENGINE, true), home("studio", AWAY, false)];
  const host = stand();
  const snapshot = await host.get();
  const listeners = new Set<(next: NotificationsSnapshot) => void>();
  const until = NOW.getTime() + 3_600_000;
  let elsewhere: NonNullable<NotificationsSnapshot["elsewhere"]> = [
    { homeId: "studio", id: "otto", until },
  ];
  host.get = async () => ({ ...snapshot, elsewhere });
  host.subscribe = (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const shown = await open(
    host,
    state({ bots: [homes[0]!.bots[0]!], botHomes: homes, botHomeId: "here" }),
  );
  // The other computer's row alone, not the bot of the same id here.
  const quiet = () => shown.ottos().filter((row) => /notifications off/.test(shown.says(row)));
  const tell = (next: NotificationsSnapshot) =>
    act(async () => {
      for (const listener of listeners) listener(next);
    });
  expect(quiet().map((row) => shown.says(row))).toEqual([
    expect.stringMatching(/, notifications off until 6:40 PM, .*Studio/),
  ]);
  await tell(snapshot);
  expect(quiet()).toEqual([]);
  // One kept before computers were told apart is off on each of them.
  elsewhere = [{ homeId: null, id: "otto", until: null }];
  await tell({ ...snapshot, off: ["otto"], elsewhere });
  expect(quiet()).toHaveLength(2);
  await shown.close();
});

it("#8438: a time kept after a change of computer is said as it ends for the bot it was chosen for", async () => {
  const host = stand();
  const on = await host.get();
  const save = Promise.withResolvers<NotificationsSnapshot>();
  host.setOffFor = () => save.promise;
  const shown = await open(host, state({ botHomeId: "here" }));
  await shown.menu(shown.otto);
  await shown.press("Notifications");
  await shown.press("For an hour");
  await shown.set(state({ botHomeId: "studio" }));
  // The studio's Otto is off until later: the host answers for the computer on screen by then.
  const until = NOW.getTime() + 3_600_000;
  await act(async () =>
    save.resolve({
      ...on,
      forAWhile: { device: null, bots: [{ id: "otto", until: until + 7_200_000 }], tasks: [] },
      elsewhere: [{ homeId: "here", id: "otto", until }],
    }),
  );
  expect(shown.said()).toContain("Notifications off for Otto until 6:40 PM");
  await shown.close();
});

it.each(["For an hour", FOR_GOOD])(
  "#8439: a refusal on a bot's page goes once the sidebar keeps the choice: %s",
  async (choice) => {
    const host = stand();
    const page = createElement(NotificationsRow, {
      ...{ key: 1, botId: "otto", name: "Otto", announce: () => {} },
    });
    const shown = await open(host, state(), {}, page);
    const refused = () => Promise.reject(new Error("not kept"));
    vi.spyOn(host, "setBot").mockImplementationOnce(refused);
    await act(async () => (shown.toggle().props.onClick as () => void)());
    const line = ["Couldn't keep this on this device."];
    expect(shown.alerts()).toEqual(line);

    // Refused in the sidebar too: it stays.
    vi.spyOn(host, "setOffFor").mockImplementationOnce(refused);
    await shown.menu(shown.otto);
    await shown.press("Notifications");
    await shown.press("For an hour");
    expect(shown.alerts()).toEqual(expect.arrayContaining(line));

    await shown.menu(shown.otto);
    await shown.press("Notifications");
    await shown.press(choice);
    expect(shown.alerts()).not.toContain(line[0]);
    expect(shown.toggle().props["aria-checked"]).toBe(false);
    await shown.close();
  },
);

it("#8439: a refusal in a chat's Details goes once the sidebar keeps the choice", async () => {
  const host = stand();
  const target = { gatewayId: ENGINE, taskKey: DISK, sessionId: `s-${DISK}` };
  const details = createElement(TaskNotificationsRow, {
    ...{ key: 1, bot: OTTO, target, announce: () => {} },
  });
  const shown = await open(host, state(), {}, details);
  vi.spyOn(host, "setTask").mockImplementationOnce(() => Promise.reject(new Error("not kept")));
  await act(async () => saveTaskChoice(host, target, "off"));
  const line = "Couldn't keep this on this device.";
  expect(shown.alerts()).toContain(line);
  await shown.menu(shown.disk);
  await shown.press("Notifications");
  await shown.press(FOR_GOOD);
  expect(shown.alerts()).not.toContain(line);
  await shown.close();
});

it("#7234: in the sidebar of pictures a quiet bot has its bell on its picture", async () => {
  const host = stand();
  const shown = await open(host, state(), { pictures: true });
  const bell = () =>
    shown.otto().findAll((node) => node.props["className"] === "rail-quiet").length > 0;
  expect(bell()).toBe(false);
  await act(async () => void (await host.setBot("otto", false)));
  expect(bell()).toBe(true);
  await shown.close();
});
