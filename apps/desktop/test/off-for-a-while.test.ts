// Notifications off for a while on the desktop host (#5081), with a stand-in for the system's, a
// clock the test sets and timers it runs: no real notification is shown, and nothing waits.

import {
  MAX_NOTIFICATIONS_OFF,
  MAX_TASK_NOTIFY_CHOICES,
  QUIET_HOURS_DEFAULT,
  type ClockStyle,
  type NoticeState,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  LOOK_AT_ENDS_MS,
  notificationFileText,
  readNotificationFile,
  SAY_WAITING_MS,
  serveNotifications,
  startNotifications,
} from "../src/main/notifications.ts";

const HOME = "a".repeat(32);
const OTHER = "b".repeat(32);
const KEY = "agent:otto:disk";
const TASK = { gatewayId: "g", taskKey: KEY, sessionId: `s-${KEY}` };
/** Wednesday 23 December 2026, or a later day, by this device's clock. */
const at = (hour: number, minute = 0, day = 23) => new Date(2026, 11, day, hour, minute).getTime();

const task = (status: Task["status"], key = KEY): Task =>
  ({
    ...{ key, botId: key.split(":")[1]!, sessionId: `s-${key}`, title: "Disk", preview: null },
    ...{ updatedAt: 1, unread: false, status },
  }) as Task;

function state(tasks: Task[], home = HOME, gatewayId = "g") {
  const tasksByBot: Record<string, Task[]> = {};
  for (const each of tasks) (tasksByBot[each.botId] ??= []).push(each);
  return {
    connection: { status: "connected", gatewayId, target: 1, connectedAt: 1 },
    discovery: {
      tasksRead: { gatewayId, target: 1, connectedAt: 1 },
      botsRead: { gatewayId, target: 1, connectedAt: 1 },
    },
    bots: [
      { id: "otto", name: "Otto" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot,
    botHomeId: home,
  } as unknown as NoticeState & { botHomeId: string };
}

type Timer = { run(): void; ms: number; done: boolean };

async function host({
  file = null as string | null,
  now = at(17, 40),
  write = undefined as (() => Promise<void>) | undefined,
  clockStyle = {} as { clock?(): ClockStyle },
} = {}) {
  const disk = { text: file };
  const clock = { now };
  const timers: Timer[] = [];
  const shown: string[] = [];
  const changes: NotificationsSnapshot[] = [];
  const homes = new Map([
    [HOME, { state: state([task("running")]), handlingEvent: () => true }],
    [OTHER, { state: state([task("running")], OTHER, "g2"), handlingEvent: () => true }],
  ]);
  const notifications = startNotifications({
    system: {
      show(text, events) {
        shown.push(`${text.title}: ${text.body}`);
        events.shown();
        return { close: () => {} };
      },
    },
    file: {
      read: async () => disk.text,
      write: write ?? (async (text) => void (disk.text = text)),
    },
    platform: "win32",
    focused: () => false,
    current: () => homes.get(HOME)!.state,
    homes: { homeClients: () => homes, useBotHome: () => true },
    now: () => clock.now,
    ...clockStyle,
    setTimer(run, ms) {
      const timer = { run, ms, done: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => void ((timer as Timer).done = true),
    changed: (snapshot) => changes.push(snapshot),
    chosen: () => {},
  });
  await notifications.ready;
  const follow = () => notifications.update(homes.get(HOME)!.state, true);
  follow();
  return {
    ...{ notifications, disk, clock, shown, changes },
    armed: () => timers.filter((each) => !each.done),
    /** What has a question for the person now, in `home`: news only when it didn't before. */
    fails(key = KEY, home = HOME) {
      const gateway = home === HOME ? "g" : "g2";
      homes.get(home)!.state = state([task("running", key)], home, gateway);
      follow();
      homes.get(home)!.state = state([task("failed", key)], home, gateway);
      follow();
    },
    /** The clock moved to `to`, and the timer set then run. */
    async later(to: number) {
      clock.now = to;
      for (const timer of timers.filter((each) => !each.done)) {
        timer.done = true;
        timer.run();
      }
      // Behind it in the settings' own line, a change that is refused: it tells the window nothing.
      const none = { gatewayId: "none", taskKey: "none", sessionId: "none" };
      await notifications.setTask(none, "off").catch(() => {});
    },
  };
}
type Run = Awaited<ReturnType<typeof host>>;
const said = (run: Run) => run.shown.splice(0).length;

describe("#5081: notifications off for a while on the desktop host", () => {
  it("#5081: the window is told how this device writes a time, as it is at each telling", async () => {
    const style = { locale: "en-US", hour12: false };
    const run = await host({ clockStyle: { clock: () => ({ ...style }) } });
    expect((await run.notifications.get()).clock).toEqual({ locale: "en-US", hour12: false });
    style.hour12 = true;
    await run.notifications.setOffFor("device", "hour");
    expect(run.changes.at(-1)!.clock).toEqual({ locale: "en-US", hour12: true });
  });

  it("#5081: this device is quiet until the end, and then on again by itself", async () => {
    const run = await host();
    const { forAWhile, enabled } = await run.notifications.setOffFor("device", "hour");
    expect([enabled, forAWhile?.device]).toEqual([true, at(18, 40)]);
    run.fails();
    expect(said(run)).toBe(0);
    await run.later(at(18, 40));
    expect((await run.notifications.get()).forAWhile).toBeUndefined();
    expect(run.changes.at(-1)!.forAWhile).toBeUndefined();
    run.fails();
    expect(said(run)).toBe(1);
  });

  it("#5081: a bot is quiet on its own computer alone, and another bot isn't", async () => {
    const run = await host();
    const { forAWhile } = await run.notifications.setOffFor({ botId: "otto" }, "morning", HOME);
    expect(forAWhile?.bots).toEqual([{ id: "otto", until: at(8, 0, 24) }]);
    run.fails();
    expect(said(run)).toBe(0);
    run.fails("agent:pip:plan");
    run.fails(KEY, OTHER);
    expect(said(run)).toBe(2);
  });

  it("#7234: the window is told of the bots that are off on another computer too, until their end", async () => {
    const saved = { off: [`${OTHER}:pip`, `${HOME}:pip`, "older"] };
    const run = await host({ file: JSON.stringify(saved) });
    const pip = { homeId: OTHER, id: "pip", until: null };
    // One an older version kept names no computer, and is off on each: here, and on the others.
    const older = { homeId: null, id: "older", until: null };
    expect((await run.notifications.get()).elsewhere).toEqual([pip, older]);
    expect((await run.notifications.get()).off).toEqual(["pip", "older"]);
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    // The other computer's own bot, turned off while it was in the window.
    const kept = JSON.parse(run.disk.text!) as { offFor: { bot: string; until: number }[] };
    const [own] = kept.offFor;
    const there = { ...own!, bot: `${OTHER}:otto` };
    const next = await host({ file: JSON.stringify({ ...kept, offFor: [own, there] }) });
    expect((await next.notifications.get()).elsewhere).toEqual([
      pip,
      older,
      { homeId: OTHER, id: "otto", until: own!.until },
    ]);
    await next.later(own!.until);
    expect(next.changes.at(-1)!.elsewhere).toEqual([pip, older]);
  });

  it("#7234: the end the window said is the one that is kept, and one that has passed keeps nothing", async () => {
    const run = await host();
    const said = { until: at(21, 30) };
    expect(
      (await run.notifications.setOffFor({ botId: "otto" }, said, HOME)).forAWhile?.bots,
    ).toEqual([{ id: "otto", until: at(21, 30) }]);
    const before = run.disk.text;
    for (const until of [at(17, 40), at(17, 40, 26), -1, 0.5])
      await expect(
        run.notifications.setOffFor({ botId: "pip" }, { until }, HOME),
      ).rejects.toThrow();
    expect(run.disk.text).toBe(before);
  });

  it("#5081: a task set to On still notifies while its bot is off for a while, and not while this device is", async () => {
    const run = await host();
    await run.notifications.setTask(TASK, "on");
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    run.fails();
    expect(said(run)).toBe(1);
    await run.notifications.setOffFor("device", "hour");
    run.fails();
    expect(said(run)).toBe(0);
  });

  it("#5081: a task off for a while is as it was before once it is over", async () => {
    const run = await host();
    await run.notifications.setTask(TASK, "on");
    await run.notifications.setBot("otto", false, HOME);
    const during = await run.notifications.setOffFor({ task: TASK }, { hour: 21, minute: 30 });
    expect(during.forAWhile?.tasks).toEqual([{ ...TASK, until: at(21, 30) }]);
    run.fails();
    expect(said(run)).toBe(0);
    await run.later(at(21, 30));
    expect((await run.notifications.get()).tasks).toEqual([{ ...TASK, on: true }]);
    run.fails();
    expect(said(run)).toBe(1);
  });

  it("#5081: what was off until turned on is on once its end comes, and such a task follows its bot", async () => {
    const run = await host();
    await run.notifications.setBot("otto", false, HOME);
    await run.notifications.setTask(TASK, "off");
    await run.notifications.setEnabled(false);
    await run.notifications.setOffFor("device", "hour");
    // As every one is while this device is off, its bot and its task are set once it is on.
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    await run.notifications.setOffFor({ task: TASK }, "hour");
    await run.later(at(18, 40));
    expect(await run.notifications.get()).toMatchObject({ enabled: true, off: [], tasks: [] });
    run.fails();
    expect(said(run)).toBe(1);
  });

  it("#5081: one press on its own switch ends it, on or off", async () => {
    const run = await host();
    const { notifications } = run;
    await notifications.setOffFor("device", "hour");
    await notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    await notifications.setOffFor({ task: TASK }, "hour");
    await notifications.setEnabled(true);
    await notifications.setBot("otto", true, HOME);
    const on = await notifications.setTask(TASK, "bot");
    expect(on.forAWhile).toBeUndefined();
    expect(on).toMatchObject({ enabled: true, off: [], tasks: [] });
    await notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    expect(await notifications.setBot("otto", false, HOME)).toMatchObject({ off: ["otto"] });
    await run.later(at(19));
    expect((await notifications.get()).off).toEqual(["otto"]);
  });

  it("#5081: it holds over a restart, and one that ended meanwhile is over", async () => {
    const first = await host();
    await first.notifications.setOffFor("device", "hour");
    await first.notifications.setOffFor({ botId: "otto" }, "morning", HOME);
    const second = await host({ file: first.disk.text, now: at(18) });
    second.fails("agent:pip:plan");
    expect(said(second)).toBe(0);
    const third = await host({ file: first.disk.text, now: at(19) });
    third.fails("agent:pip:plan");
    expect(said(third)).toBe(1);
    third.fails();
    expect(said(third)).toBe(0);
    expect((await third.notifications.get()).forAWhile).toEqual({
      ...{ device: null, tasks: [] },
      bots: [{ id: "otto", until: at(8, 0, 24) }],
    });
  });

  it("#5081: after a sleep past the end it is over at once, before any timer runs", async () => {
    const run = await host();
    await run.notifications.setOffFor("device", "morning");
    // The clock is looked at each minute, since a timer stands still while the computer sleeps.
    expect(run.armed().map((each) => each.ms)).toEqual([LOOK_AT_ENDS_MS]);
    run.clock.now = at(9, 0, 24);
    run.fails();
    expect(said(run)).toBe(1);
  });

  it("#5081: a clock set back by months ends it, and it doesn't come back later", async () => {
    const run = await host();
    await run.notifications.setOffFor("device", "hour");
    await run.later(new Date(2026, 3, 1, 12).getTime());
    await run.later(at(18));
    expect((await run.notifications.get()).forAWhile).toBeUndefined();
    run.fails();
    expect(said(run)).toBe(1);
  });

  it("#5081: one that is over is over though its file can't be written", async () => {
    let refuse = false;
    const run = await host({
      write: async () => {
        if (refuse) throw new Error("disk full");
      },
    });
    await run.notifications.setOffFor("device", "hour");
    refuse = true;
    await run.later(at(18, 40));
    expect(run.changes.at(-1)!.forAWhile).toBeUndefined();
    // No more looks: only the moment in which what waits is said.
    expect(run.armed().map((each) => each.ms)).toEqual([SAY_WAITING_MS]);
  });

  it("#5081: an app from before it reads the same file as everything on, with the rest kept", async () => {
    const run = await host();
    await run.notifications.setTask(TASK, "on");
    await run.notifications.setBot("pip", false, HOME);
    await run.notifications.setOffFor("device", "hour");
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    await run.notifications.setOffFor({ task: TASK }, "hour");
    // The fields that app reads, and an entry of a task it takes only with its own `on`.
    const { enabled, off, tasks } = JSON.parse(run.disk.text!) as Record<string, unknown>;
    expect([enabled, off]).toEqual([true, [`${HOME}:pip`]]);
    expect(tasks).toMatchObject([{ key: KEY, on: true }]);
    await run.notifications.setTask(TASK, "bot");
    await run.notifications.setOffFor({ task: TASK }, "hour");
    const [entry] = (JSON.parse(run.disk.text!) as { tasks: object[] }).tasks;
    expect(entry).toEqual({ gateway: "g", key: KEY, session: TASK.sessionId, until: at(18, 40) });
  });

  it("#5081: ends in the file are read one by one, and one that isn't a moment is left out", () => {
    const text = (rest: object) => JSON.stringify({ enabled: true, off: [], tasks: [], ...rest });
    const own = { gateway: "g", key: KEY, session: TASK.sessionId };
    expect(readNotificationFile(text({ until: "soon" })).forAWhile).toBeUndefined();
    expect(
      readNotificationFile(
        text({
          until: 5,
          offFor: [
            { bot: "otto", until: 7 },
            { bot: "otto", until: 9 },
            { bot: "a b", until: 7 },
            3,
          ],
          tasks: [
            { ...own, on: true, until: -1 },
            { ...own, key: "agent:otto:b", until: 8 },
            { ...own, key: "agent:otto:c" },
          ],
        }),
      ),
    ).toMatchObject({
      tasks: [{ ...TASK, on: true }],
      forAWhile: {
        device: 5,
        bots: [{ id: "otto", until: 7 }],
        tasks: [{ ...TASK, taskKey: "agent:otto:b", until: 8 }],
      },
    });
  });

  it("#5081: ends count toward the bounds of the switches: a new one past them is refused, none dropped", async () => {
    const file = notificationFileText({
      ...{ enabled: true, quiet: QUIET_HOURS_DEFAULT },
      off: Array.from({ length: MAX_NOTIFICATIONS_OFF }, (_, n) => `${HOME}:bot-${n}`),
      tasks: Array.from({ length: MAX_TASK_NOTIFY_CHOICES }, (_, n) => ({
        ...TASK,
        taskKey: `agent:otto:${n}`,
        on: true,
      })),
    });
    const run = await host({ file });
    await expect(run.notifications.setOffFor({ botId: "otto" }, "hour", HOME)).rejects.toThrow(
      "Too many bots have notifications off on this device.",
    );
    await expect(run.notifications.setOffFor({ task: TASK }, "hour")).rejects.toThrow(
      `Only ${MAX_TASK_NOTIFY_CHOICES} tasks can have their own notification setting`,
    );
    // One that has its place there already takes no other.
    const { forAWhile } = await run.notifications.setOffFor({ botId: "bot-3" }, "hour", HOME);
    expect(forAWhile?.bots).toHaveLength(1);
  });

  it("#5081: only the app's own page turns one off, with a choice there is, for a bot of the home it shows", async () => {
    const run = await host();
    const answers = new Map<string, (caller: string, ...args: unknown[]) => unknown>();
    serveNotifications(run.notifications, (caller: string) => caller === "app", {
      handle: (channel, answer) => void answers.set(channel, answer),
      on: () => {},
    });
    const ask = answers.get("clawtrate:notifications:off-for")!;
    expect(ask("page", "device", "hour")).toBeNull();
    for (const [what, offFor, home] of [
      ["device", "week"],
      ["device", { hour: 24, minute: 0 }],
      ["everything", "hour"],
      [{ botId: "a b" }, "hour", HOME],
      [{ botId: "otto" }, "hour", OTHER],
      [{ task: { ...TASK, taskKey: "agent:otto:gone" } }, "hour"],
    ])
      await expect(ask("app", what, offFor, home)).rejects.toThrow();
    expect(run.disk.text).toBeNull();
    await ask("app", "device", "hour");
    expect(readNotificationFile(run.disk.text).forAWhile?.device).toBe(at(18, 40));
  });
});
