// Notifications off for a while where they are switched (#5081): what each switch shows, what a choice
// sends and what is said of it. The looks and the keyboard are in visual/off-for-a-while.visual.spec.ts.

import {
  initialState,
  OFF_FOR_A_WHILE,
  offUntil,
  QUIET_HOURS_DEFAULT,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type DesktopNotifications,
  type NotificationsSnapshot,
  type OffForAWhile,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, useReducer, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsRow, TaskNotificationsRow } from "../src/bots/NotificationsRow.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { listenTaskSaves, saveTaskChoice, type TaskSaveEnd } from "../src/notify.ts";
import { NotificationsPage } from "../src/settings/NotificationsPage.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { onClick(event?: unknown): void };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const NOW = new Date(2026, 11, 23, 17, 40);
const MORNING = offUntil("morning", NOW, QUIET_HOURS_DEFAULT);
const TOMORROW = OFF_FOR_A_WHILE.off(MORNING, NOW);
const TASK = { gatewayId: "g1", taskKey: "agent:otto:disk", sessionId: "s-1" };
const bot = (id: string, name: string) => ({ id, name }) as Bot;
const OTTO = bot("otto", "Otto");

const NONE: OffForAWhile = { device: null, bots: [], tasks: [] };
const snapshot = (
  forAWhile: Partial<OffForAWhile> = {},
  rest: Partial<NotificationsSnapshot> = {},
): NotificationsSnapshot => ({
  ...{ enabled: true, off: [], system: "on", platform: "darwin", quiet: QUIET_HOURS_DEFAULT },
  ...{ tasks: [], forAWhile: { ...NONE, ...forAWhile }, ...rest },
});

/** A host that has `now` and keeps nothing: each call is noted, and answered with `after`. */
function hostOf(now: NotificationsSnapshot, after = now) {
  const sent: unknown[][] = [];
  let tell: (next: NotificationsSnapshot) => void = () => {};
  const answer =
    (name: string) =>
    async (...args: unknown[]) => {
      sent.push([name, ...args]);
      return after;
    };
  const host = {
    ...{ get: async () => now, showing: () => {}, onOpen: () => {} },
    subscribe(listener: typeof tell) {
      tell = listener;
      return () => {};
    },
    ...{ setEnabled: answer("setEnabled"), setBot: answer("setBot"), setTask: answer("setTask") },
    setOffFor: answer("setOffFor"),
  } as unknown as DesktopNotifications;
  return { host, sent, tell: (next: NotificationsSnapshot) => act(() => tell(next)) };
}

/** Chooses one of the three rows of the menu that `button` opens. */
async function choose(shown: Awaited<ReturnType<typeof draw>>, button: Instance, row: number) {
  const currentTarget = {
    getBoundingClientRect: () => ({ top: 100, bottom: 136, left: 40, width: 200 }),
    closest: () => null,
    focus: () => {},
  };
  await act(() => button.props.onClick({ currentTarget }));
  const rows = shown.menu();
  await act(async () => rows[row]!.props.onClick());
}

const words = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");

let open: Renderer | null = null;
async function draw(
  host: DesktopNotifications,
  child: ReactNode,
  { start = initialState, answer = null }: { start?: ClawtrateState; answer?: unknown } = {},
) {
  let state = start;
  const watching = new Set<() => void>();
  const bridge = {
    ...{ notifications: host, info: { platform: "desktop", version: "0" } },
    getState: () => state,
    subscribe: (listener: () => void) => {
      watching.add(listener);
      return () => void watching.delete(listener);
    },
    invoke: async () => answer,
  } as unknown as ClawtrateBridge;
  await act(async () => {
    open = create(createElement(BridgeProvider, { bridge, children: child }));
  });
  const { root } = open!;
  const all = (test: (props: Record<string, unknown>) => boolean) =>
    root.findAll((node) => typeof node.type === "string" && test(node.props));
  return {
    text: () => words(root),
    switches: () => all((props) => props["role"] === "switch"),
    choices: () => all((props) => props["data-testid"] === "off-for-a-while"),
    byId: (id: string) => all((props) => props["data-testid"] === id),
    menu: () => all((props) => props["role"] === "menuitem"),
    now: (next: ClawtrateState) =>
      act(() => {
        state = next;
        for (const heard of watching) heard();
      }),
  };
}
const page = (
  announce: (text: string) => void = () => {},
  connection: ConnectionState = initialState.connection,
) =>
  createElement(NotificationsPage, {
    ...{ bots: [OTTO, bot("pip", "Pip")], connection, announce },
  });

beforeEach(() => {
  vi.stubGlobal("innerHeight", 900);
  // The avatar's own style is there already.
  vi.stubGlobal("document", {
    ...{ activeElement: null, getElementById: () => ({}) },
    ...{ addEventListener: () => {}, removeEventListener: () => {} },
  });
  vi.stubGlobal("innerWidth", 1440);
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
});
afterEach(async () => {
  await act(() => open?.unmount());
  open = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("#7235: an unread file replaces the switches with Try again until the read succeeds", async () => {
  const unread = snapshot({}, { enabled: false, unread: true });
  const { host, tell, sent } = hostOf(unread);
  const get = vi.fn(async (_retry?: boolean) => unread);
  const shown = await draw({ ...host, get }, page());
  expect(shown.switches()).toHaveLength(0);
  expect(shown.text()).toContain(
    "The notification settings saved on this device couldn't be read.",
  );
  const retry = shown.byId("retry-notifications")[0]!;
  await act(() => retry.props.onClick());
  expect(get).toHaveBeenLastCalledWith(true);
  expect(sent).toEqual([]);
  expect(shown.switches()).toHaveLength(0);
  await tell(snapshot({}, { enabled: false }));
  expect(shown.text()).not.toContain("Try again");
  expect(shown.switches()[0]!.props["aria-checked"]).toBe(false);
});

describe("a switch that is off for a while", () => {
  it("#5081: Settings: a bot off for a while is off and says until when, and the choice stands beside what is off alone", async () => {
    const { host, sent } = hostOf(snapshot({ bots: [{ id: "otto", until: MORNING }] }));
    const shown = await draw(host, page());
    const [device, , otto, pip] = shown.switches();
    expect([device, otto, pip].map((each) => each!.props["aria-checked"])).toEqual([
      ...[true, false, true],
    ]);
    expect(shown.text()).toContain(TOMORROW);
    expect(shown.choices().map((each) => each.props["aria-label"])).toEqual([
      "Otto: Off for a while",
    ]);
    await act(() => otto!.props.onClick());
    expect(sent).toEqual([["setBot", "otto", true]]);
  });

  it("#5081: Settings: this Mac off for a while says so in its own row, and every bot shows as while it is off", async () => {
    const bots = [{ id: "otto", until: MORNING }];
    const { host, sent } = hostOf(snapshot({ device: MORNING, bots }));
    const shown = await draw(host, page());
    const [device, ...others] = shown.switches();
    expect(device!.props["aria-checked"]).toBe(false);
    expect(others.every((each) => each.props["disabled"] === true)).toBe(true);
    expect(shown.text().split(TOMORROW)).toHaveLength(2);
    expect(shown.text()).toContain("Notifications are off on this Mac.");
    expect(shown.choices()).toHaveLength(1);
    await act(() => device!.props.onClick());
    expect(sent).toEqual([["setEnabled", true]]);
  });

  it("#5081: a bot's own settings show the same, with the choice only while its switch is off", async () => {
    const row = createElement(NotificationsRow, {
      botId: "otto",
      name: "Otto",
      announce: () => {},
    });
    const on = await draw(hostOf(snapshot()).host, row);
    expect(on.choices()).toHaveLength(0);
    await act(() => open!.unmount());
    const off = await draw(hostOf(snapshot({}, { off: ["otto"] })).host, row);
    expect(off.choices()).toHaveLength(1);
    expect(off.text()).not.toContain("Off until");
    await act(() => open!.unmount());
    const paused = await draw(
      hostOf(snapshot({ bots: [{ id: "otto", until: MORNING }] })).host,
      row,
    );
    expect(paused.text()).toContain(TOMORROW);
    expect(paused.switches()[0]!.props["aria-checked"]).toBe(false);
  });

  it.each([
    ["follows its bot", {}, "bot"],
    ["was On", { tasks: [{ ...TASK, on: true }] }, "on"],
    ["follows a bot that is off", { off: ["otto"] }, "on"],
  ] as const)(
    "#5081: a task's Details: until when, and one press on again for one that %s",
    async (_name, rest, choice) => {
      const { host, sent } = hostOf(
        snapshot({ tasks: [{ ...TASK, until: MORNING }] }, rest as Partial<NotificationsSnapshot>),
      );
      const row = { bot: OTTO, target: TASK, announce: () => {} };
      const shown = await draw(host, createElement(TaskNotificationsRow, row));
      expect(shown.byId("task-notify-select")[0]!.props["aria-label"]).toBe(
        `Notifications: ${TOMORROW}`,
      );
      await act(() => shown.byId("task-notify-turn-on")[0]!.props.onClick());
      expect(sent).toEqual([["setTask", TASK, choice]]);
    },
  );

  it("#5081: a task turned off for a while goes to the host as that, and its end says what the host then has", async () => {
    const after = snapshot({ tasks: [{ ...TASK, until: MORNING }] });
    const { host, sent } = hostOf(snapshot(), after);
    const ends: (TaskSaveEnd | null)[] = [];
    listenTaskSaves(host, (end) => ends.push(end));
    const choice = { offFor: "morning", timed: false } as const;
    saveTaskChoice(host, TASK, choice);
    await vi.waitFor(() => expect(ends).toHaveLength(2));
    expect(sent).toEqual([["setOffFor", { task: TASK }, "morning"]]);
    expect(ends[1]).toMatchObject({ choice, refused: null, kept: after });
  });

  it("#5081: the time field's end is said on leaving it, and again only once it is another", async () => {
    const said: string[] = [];
    const at = (hour: number) => new Date(2026, 11, 23, hour).getTime();
    const off = (until: number) => snapshot({ bots: [{ id: "otto", until }] });
    const { host, tell } = hostOf(snapshot({}, { off: ["otto"] }), off(at(19)));
    const shown = await draw(
      host,
      page((text) => said.push(text)),
    );
    await choose(shown, shown.choices()[0]!, 2);
    await tell(off(at(19)));
    const leave = () =>
      act(() => (shown.byId("off-until-time")[0]!.props["onBlur"] as () => void)());
    expect(said).toEqual([]);
    await leave();
    await leave();
    expect(said).toEqual(["Notifications off for Otto until 7 PM"]);
    await tell(off(at(21)));
    await leave();
    await leave();
    expect(said.slice(1)).toEqual(["Notifications off for Otto until 9 PM"]);
  });

  it("#5081: a time field goes with its end, and doesn't come back with a later one", async () => {
    const off = snapshot({ bots: [{ id: "otto", until: MORNING }] });
    const { host, tell } = hostOf(snapshot({}, { off: ["otto"] }), off);
    const shown = await draw(host, page());
    await choose(shown, shown.choices()[0]!, 2);
    await tell(off);
    expect(shown.byId("off-until-time")).toHaveLength(1);
    await tell(snapshot());
    expect(shown.byId("off-until-time")).toHaveLength(0);
    await tell(off);
    expect(shown.text()).toContain(TOMORROW);
    expect(shown.byId("off-until-time")).toHaveLength(0);
  });

  const home = (id: string, target: number): ClawtrateState => ({
    ...initialState,
    botHomeId: id,
    connection: { ...initialState.connection, gatewayId: id, target },
  });

  it("#8106: a bot's Until field and late error stay off another computer's bot row", async () => {
    const off = snapshot({ bots: [{ id: "otto", until: MORNING }] });
    const { host } = hostOf(off);
    const first = Promise.withResolvers<NotificationsSnapshot>();
    host.setOffFor = () => first.promise;
    const shown = await draw(host, page(), { start: home("first", 1) });
    await choose(shown, shown.choices()[0]!, 2);
    expect(shown.byId("off-until-time")).toHaveLength(1);

    await shown.now(home("second", 2));
    expect(shown.byId("off-until-time")).toHaveLength(0);
    await act(() => first.reject(new Error("not kept")));
    expect(shown.text()).not.toContain("Couldn't keep this for Otto.");
    expect(shown.text()).toContain(TOMORROW);

    await shown.now(home("first", 3));
    expect(shown.byId("off-until-time")).toHaveLength(0);
    expect(shown.text()).toContain("Couldn't keep this for Otto.");
  });

  const botViews = [
    ["Settings", (announce: (text: string) => void) => page(announce), 2],
    [
      "the bot's row",
      (announce: (text: string) => void) =>
        createElement(NotificationsRow, { botId: "otto", name: "Otto", announce }),
      0,
    ],
  ] as const;

  it.each(botViews)(
    "#8106: a late switch save in %s stays quiet after switching computers",
    async (_where, render, switchIndex) => {
      const off = snapshot({}, { off: ["otto"] });
      const { host } = hostOf(off);
      const first = Promise.withResolvers<NotificationsSnapshot>();
      host.setBot = () => first.promise;
      const said: string[] = [];
      const shown = await draw(
        host,
        render((text) => said.push(text)),
        { start: home("first", 1) },
      );
      await act(() => shown.switches()[switchIndex]!.props.onClick());

      await shown.now(home("second", 2));
      await act(() => first.resolve(snapshot()));
      expect(said).toEqual([]);
    },
  );

  it.each(botViews)(
    "#8106: a late pause in %s stays quiet after the same-ID bot on another computer is turned on",
    async (_where, render, switchIndex) => {
      const off = snapshot({ bots: [{ id: "otto", until: MORNING }] });
      const { host } = hostOf(off);
      const first = Promise.withResolvers<NotificationsSnapshot>();
      host.setOffFor = () => first.promise;
      const said: string[] = [];
      const shown = await draw(
        host,
        render((text) => said.push(text)),
        { start: home("first", 1) },
      );
      await choose(shown, shown.choices()[0]!, 0);

      await shown.now(home("second", 2));
      await act(() => shown.switches()[switchIndex]!.props.onClick());
      await act(() => first.resolve(off));
      expect(said).toEqual(["Notifications on for Otto"]);
    },
  );

  it("#5081: a time field goes with its task, and doesn't come back with it", async () => {
    const off = snapshot({ tasks: [{ ...TASK, until: MORNING }] });
    const { host, tell } = hostOf(snapshot(), off);
    let target: typeof TASK | null = TASK;
    let drawAgain = () => {};
    const Row = () => {
      const [, again] = useReducer((n: number) => n + 1, 0);
      drawAgain = again;
      return createElement(TaskNotificationsRow, { bot: OTTO, target, announce: () => {} });
    };
    const shown = await draw(host, createElement(Row));
    await choose(shown, shown.byId("task-notify-select")[0]!, 2);
    await tell(off);
    expect(shown.byId("off-until-time")).toHaveLength(1);
    for (const next of [null, TASK]) {
      target = next;
      await act(() => drawAgain());
      expect(shown.byId("off-until-time")).toHaveLength(0);
    }
    expect(shown.byId("task-notify-select")[0]!.props["aria-label"]).toBe(
      `Notifications: ${TOMORROW}`,
    );
  });

  it.each([
    ["For an hour", 0],
    ["Until…", 2],
  ])(
    "#5081: %s that this device couldn't keep leaves a bot as it was, says so, and opens no time field",
    async (_name, row) => {
      const { host, tell } = hostOf(snapshot({}, { off: ["otto"] }));
      host.setOffFor = () => Promise.reject(new Error("the disk is full"));
      const said: string[] = [];
      const shown = await draw(
        host,
        page((text) => said.push(text)),
      );
      await choose(shown, shown.choices()[0]!, row);
      expect(shown.text()).toContain("Couldn't keep this for Otto.");
      expect(shown.text()).not.toContain("the disk is full");
      expect(shown.text()).not.toContain("Off until");
      expect(said).toEqual([]);
      // Turned off for a while by something else later: still no field.
      await tell(snapshot({ bots: [{ id: "otto", until: MORNING }] }));
      expect(shown.byId("off-until-time")).toHaveLength(0);
    },
  );

  it("#1414: a late pause failure stays quiet after the bot's switch succeeds", async () => {
    const { host, tell } = hostOf(snapshot({}, { off: ["otto"] }), snapshot());
    const first = Promise.withResolvers<NotificationsSnapshot>();
    host.setOffFor = () => first.promise;
    const said: string[] = [];
    const shown = await draw(
      host,
      page((text) => said.push(text)),
    );
    await choose(shown, shown.choices()[0]!, 0);
    await act(() => shown.switches()[2]!.props.onClick());
    await tell(snapshot());
    await act(() => first.reject(new Error("not kept")));
    expect(shown.text()).not.toContain("Couldn't keep");
    expect(said).toEqual(["Notifications on for Otto"]);
  });

  it("#5081: a row, its menu and what is said write a time as this device does", async () => {
    const until = new Date(2026, 11, 23, 21, 30).getTime();
    const clock = { locale: "en-US", hour12: false };
    const off = snapshot({ bots: [{ id: "otto", until }] }, { clock });
    const said: string[] = [];
    const announce = (text: string) => void said.push(text);
    const { host } = hostOf(off);
    const shown = await draw(host, page(announce));
    expect(shown.text()).toContain("Off until 21:30");
    const button = shown.choices()[0]!;
    await act(() =>
      button.props.onClick({
        currentTarget: {
          getBoundingClientRect: () => ({ top: 100, bottom: 136, left: 40, width: 200 }),
          closest: () => null,
        },
      }),
    );
    expect(shown.menu()[1]!.props["aria-description"]).toBe("Tomorrow, 08:00");
    await act(() => button.props.onClick());
    await choose(shown, button, 0);
    expect(said).toEqual(["Notifications off for Otto until 21:30"]);
    await act(() => open!.unmount());

    const row = await draw(
      host,
      createElement(NotificationsRow, { botId: "otto", name: "Otto", announce }),
    );
    expect(row.text()).toContain("Off until 21:30");
    await act(() => open!.unmount());
    const task = snapshot({ tasks: [{ ...TASK, until }] }, { clock });
    const details = await draw(
      hostOf(task).host,
      createElement(TaskNotificationsRow, { bot: OTTO, target: TASK, announce }),
    );
    expect(details.text()).toContain("Off until 21:30");
  });

  it("#5081: this Mac's switch is described by until when it is off, as the bots' are", async () => {
    const { host, tell } = hostOf(snapshot({ device: MORNING }));
    const shown = await draw(host, page());
    const described = () => String(shown.switches()[0]!.props["aria-describedby"]).split(" ");
    expect(described()).toEqual(["device-notify-until", "device-notify-note"]);
    await tell(snapshot());
    expect(described()).toEqual(["device-notify-note"]);
  });
});

it.each<[string, object[], boolean]>([
  [
    "renamed, as the engine tells it",
    [{ name: "Studio" }, { name: "Kitchen", iphone: true }],
    true,
  ],
  ["by its name, from an engine that doesn't tell", [{ name: "iPhone 17 Pro" }], true],
  ["none, only a computer", [{ name: "Studio" }], false],
])("#7085: Notifications knows a paired iPhone: %s", async (_, devices, known) => {
  const connection: ConnectionState = {
    ...{ ...initialState.connection, engine: true, status: "connected", canManage: true },
  };
  const { host } = hostOf(snapshot({}, { quiet: { ...QUIET_HOURS_DEFAULT, on: true } }));
  const shown = await draw(host, page(undefined, connection), {
    answer: { kind: "listed", devices },
  });
  for (const words of ["Phone notifications", "Quiet hours here don't apply to your iPhone."])
    expect(shown.text().includes(words), words).toBe(known);
});
