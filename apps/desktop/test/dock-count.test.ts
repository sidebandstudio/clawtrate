// The Dock's number while no window counts it (#7266), over the state the app gives a window.
import {
  appBadge,
  initialState,
  type BotHome,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botHome } from "../src/host/other-computer.ts";
import { dockCount } from "../src/main/dock-count.ts";

const chat = (key: string, more: Partial<Task> = {}): Task => ({
  ...{ key, botId: "ada", sessionId: null, title: key, preview: null, updatedAt: 1 },
  ...{ status: "idle", unread: false, ...more },
});
const unread = (key: string) => chat(key, { unread: true });
const waits = (key: string) => chat(key, { status: "waiting" });

/** The app on its own engine, whose list is read. */
function connected(...tasks: Task[]): ClawtrateState {
  const stamp = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  return {
    ...initialState,
    connection: { ...initialState.connection, ...stamp, status: "connected", canOperate: true },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: stamp },
    tasksByBot: { ada: tasks },
  };
}
const home = (id: string, current: boolean, ...tasks: Task[]): BotHome => ({
  ...{ id, name: id, current, connected: true, tasksRead: true, bots: [] },
  tasksByBot: { ada: tasks },
});
/** What a window that has `open` on screen gives for `state`. */
const inWindow = (state: ClawtrateState, open: string | null) =>
  appBadge(state, { kept: null, seen: {}, onScreenKey: open, atHide: null, calling: null });

/** The count over `state`, with each number set on the icon. */
function counted(state: ClawtrateState, hasWindow = false) {
  let now = state;
  const set: number[] = [];
  const dock = dockCount(
    () => now,
    (count) => set.push(count),
    hasWindow,
  );
  const becomes = (next: ClawtrateState) => {
    now = next;
    dock.look();
  };
  return { set, dock, becomes };
}

describe("#7266: the Dock's number with no window", () => {
  it("#7266: it counts what waits and what is unread as it comes, and sets a number only when it is another", () => {
    const { set, becomes } = counted(connected(waits("a"), unread("b"), chat("c")));
    expect(set).toEqual([2]);
    becomes(connected(waits("a"), unread("b"), chat("c", { title: "Named" })));
    expect(set).toEqual([2]);
    becomes(connected(waits("a"), unread("b"), waits("c")));
    becomes(connected());
    expect(set).toEqual([2, 3, 0]);
  });

  it("#7266: a window takes over with no other number between, and gives it back once it has gone", () => {
    const state = connected(waits("a"), unread("b"));
    const { set, dock, becomes } = counted(state);
    // It is there and hasn't counted yet.
    becomes({ ...state });
    dock.page(inWindow(state, null));
    expect(set).toEqual([2, 2]);
    // From here the page alone says: the chat it has open counts for nothing.
    becomes({ ...state });
    dock.page(inWindow(state, "b"));
    expect(set).toEqual([2, 2, 1]);
    dock.windowGone();
    expect(set).toEqual([2, 2, 1, 2]);
  });

  it("#7266: a start with a window leaves the number to it", () => {
    const { set, dock, becomes } = counted(connected(unread("a")), true);
    becomes(connected(unread("a"), unread("b")));
    expect(set).toEqual([]);
    dock.page(1);
    expect(set).toEqual([1]);
  });

  it("#7266: with no connection, a list kept from before or one still being read, no number is set", () => {
    const live = connected(unread("a"));
    const { connection, discovery } = live;
    const kept = { at: 1, tasks: [], url: null };
    const untold: ClawtrateState[] = [
      { ...live, connection: { ...connection, target: 2 } },
      { ...live, connection: { ...connection, status: "connecting" } },
      { ...live, connection: { ...connection, status: "reconnecting" } },
      {
        ...live,
        connection: { ...connection, saved: kept },
        discovery: { ...discovery, tasksRead: null },
      },
      { ...live, discovery: { ...discovery, tasksRead: null } },
      // What this device read there, only a window keeps.
      { ...live, connection: { ...connection, canOperate: false } },
    ];
    const { set, becomes } = counted(untold[0]!);
    for (const state of untold) becomes(state);
    expect(set).toEqual([]);
    becomes(live);
    // Lost again, the number stays.
    for (const state of untold) becomes(state);
    expect(set).toEqual([1]);
  });

  it("#7266: the last count survives a reconnect but goes when the session ends or the computer is removed", () => {
    const live = connected(waits("a"));
    const only = home("studio", true, waits("a"));
    const away = { ...only, connected: false };
    const { set, becomes } = counted({ ...live, botHomes: [only] });
    const lost: ClawtrateState = {
      ...live,
      connection: { ...live.connection, status: "reconnecting" },
      botHomes: [away],
    };
    becomes(lost);
    expect(set).toEqual([1]);
    becomes({ ...lost, botHomes: [{ ...away, ended: true }] });
    expect(set).toEqual([1, 0]);
    becomes({ ...live, botHomes: [only] });
    becomes(lost);
    // Another computer still trying to connect cannot inherit Studio's count.
    becomes({ ...lost, botHomes: [{ ...away, id: "here" }] });
    expect(set).toEqual([1, 0, 1, 0]);
  });

  it("#7266: only the reconnecting computer keeps its part of the count when another is removed", () => {
    const live = connected(waits("a"));
    const here = home("here", true, waits("a"));
    const studio = home("studio", false, waits("b"), unread("c"));
    const { set, becomes } = counted({ ...live, botHomeId: here.id, botHomes: [here, studio] });
    const lost: ClawtrateState = {
      ...live,
      botHomeId: here.id,
      connection: { ...live.connection, status: "reconnecting" },
    };
    becomes({ ...lost, botHomes: [here, studio].map((each) => ({ ...each, connected: false })) });
    expect(set).toEqual([3]);
    // The host omits botHomes when only this Mac remains.
    becomes(lost);
    expect(set).toEqual([3, 1]);
  });

  it("#7266: ending a single session clears the badge even without a list of computers", () => {
    const live = connected(waits("a"));
    const { set, becomes } = counted(live);
    const error = { code: "DEVICE_SESSION_ENDED", message: "Session ended.", hint: null };
    becomes({ ...live, connection: { ...live.connection, status: "reconnecting" } });
    becomes({ ...live, connection: { ...live.connection, status: "error", error } });
    expect(set).toEqual([1, 0]);
  });

  it("#7266: a reply read on a read-only computer stays quiet after switching away, with or without a window", () => {
    const live = connected(unread("a"));
    const readOnly = { ...live, connection: { ...live.connection, canOperate: false } };
    const studio = botHome("studio", "Studio", "code", true, readOnly);
    const here = home("here", false);
    const before = { ...readOnly, botHomes: [studio, here] };
    expect(inWindow(before, null)).toBe(1);
    const seen = { kept: null, seen: { a: 1 }, onScreenKey: null, atHide: null, calling: null };
    expect(appBadge(before, seen)).toBe(0);
    const { set, dock, becomes } = counted(before, true);
    dock.page(0);
    const away = { ...studio, current: false };
    const after = { ...connected(), botHomes: [away, { ...here, current: true }] };
    expect(inWindow(after, null)).toBe(0);
    becomes(after);
    dock.windowGone();
    expect(set).toEqual([0]);
    // A request still counts, even though its unread mark cannot be checked.
    becomes({
      ...after,
      botHomes: [{ ...away, tasksByBot: { ada: [unread("a"), waits("b")] } }, after.botHomes[1]!],
    });
    expect(set).toEqual([0, 1]);
  });

  it("#7266: it counts on every connected computer whose list is read, as a window does", () => {
    const own = connected(unread("a"));
    // Both have a chat by the same key.
    const both = {
      ...own,
      botHomes: [home("here", true, unread("a")), home("studio", false, unread("a"), waits("b"))],
    };
    const { set, becomes } = counted({
      ...both,
      botHomes: both.botHomes.map((each) => {
        const { tasksRead: _, ...reading } = each;
        return each.current ? each : reading;
      }),
    });
    expect(set).toEqual([1]);
    becomes(both);
    expect(set).toEqual([1, 3]);
    expect(inWindow(both, null)).toBe(3);
    const away = (id: string) =>
      both.botHomes.map((each) => ({ ...each, connected: each.connected && each.id !== id }));
    becomes({ ...both, botHomes: away("studio") });
    expect(set).toEqual([1, 3, 1]);
    // With none left it can't be told, and the number stays.
    const { connection } = both;
    becomes({
      ...both,
      connection: { ...connection, status: "reconnecting" },
      botHomes: both.botHomes.map((each) => ({ ...each, connected: false })),
    });
    expect(set).toEqual([1, 3, 1]);
  });

  it("#7266: with the computer in use away behind its kept list, what waits on another still counts", () => {
    const { connection, discovery, ...rest } = connected();
    const kept = { at: 1, tasks: [], url: null };
    const mixed = (...studio: Task[]): ClawtrateState => ({
      ...rest,
      connection: { ...connection, status: "connecting", canOperate: false, saved: kept },
      discovery: { ...discovery, tasksRead: null },
      botHomes: [
        { ...home("here", true, unread("old")), connected: false },
        home("studio", false, ...studio),
      ],
    });
    const { set, dock, becomes } = counted(mixed(waits("a")));
    becomes(mixed(waits("a"), waits("b")));
    expect(set).toEqual([1, 2]);
    // The window that opens then says the same.
    dock.page(inWindow(mixed(waits("a"), waits("b")), null));
    expect(set).toEqual([1, 2, 2]);
  });

  it("#7266: a window that opens while a computer is just back counts nothing of its old list either", () => {
    const own = connected(waits("answered elsewhere"));
    const { tasksRead: _, ...reading } = home("studio", false, waits("b"));
    const homes = (here: Task[], studio: BotHome) => [home("here", true, ...here), studio];
    const studio = home("studio", false, waits("b"));
    const both: ClawtrateState = { ...own, botHomes: homes([waits("answered elsewhere")], studio) };
    const { set, dock, becomes } = counted(both);
    // The one in use is away, then welcomed with the rows it had: its list is still to come.
    const { connection } = both;
    becomes({
      ...both,
      connection: { ...connection, status: "reconnecting" },
      botHomes: both.botHomes!.map((each) => ({ ...each, connected: !each.current })),
    });
    const welcomed: ClawtrateState = { ...both, connection: { ...connection, connectedAt: 2 } };
    becomes(welcomed);
    dock.page(inWindow(welcomed, null));
    expect(set).toEqual([2, 1, 1]);
    // Its list comes, without the chat that was answered.
    const read = { gatewayId: "engine-1", target: 1, connectedAt: 2 };
    const listed: ClawtrateState = {
      ...welcomed,
      discovery: { ...welcomed.discovery, tasksRead: read },
      tasksByBot: { ada: [] },
    };
    dock.page(inWindow(listed, null));
    expect(set).toEqual([2, 1, 1, 1]);
    // The same for one that isn't in use.
    expect(inWindow({ ...listed, botHomes: homes([], reading) }, null)).toBe(0);
  });

  it("#7266: a chat's words kept from before, over a list that is read, hold nothing up", () => {
    const live = connected(waits("a"));
    const saved = { at: 1, tasks: ["a"], url: null };
    const { set } = counted({ ...live, connection: { ...live.connection, saved } });
    expect(set).toEqual([1]);
  });

  it("#7266: a change of a chat's words alone looks through no chats", () => {
    let looks = 0;
    const tasks = [waits("a")];
    const state = connected();
    const tasksByBot = new Proxy({ ada: tasks } as ClawtrateState["tasksByBot"], {
      ownKeys: (target) => {
        looks += 1;
        return Reflect.ownKeys(target);
      },
    });
    const { set, becomes } = counted({ ...state, tasksByBot });
    expect([set, looks]).toEqual([[1], 1]);
    becomes({ ...state, tasksByBot, transcripts: {} });
    becomes({ ...state, tasksByBot, transcripts: {} });
    expect(looks).toBe(1);
    becomes({ ...state, tasksByBot: { ada: [waits("a"), waits("b")] } });
    expect(set).toEqual([1, 2]);
  });
});
