// What still waits for the person when a pause ends (#5081) or quiet hours do (#95), on the desktop
// host: with a stand-in for the system's notifications, a clock the test sets and timers it runs.

import type { NoticeState, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  MAX_CHOICE_WAIT_MS,
  SAY_MISSED_MS,
  SAY_WAITING_BY_MS,
  SAY_WAITING_MS,
  startNotifications,
} from "../src/main/notifications.ts";

const HOME = "a".repeat(32);
const OTHER = "b".repeat(32);
/** Wednesday 23 December 2026, or a later day, by this device's clock. */
const at = (hour: number, minute = 0, day = 23) => new Date(2026, 11, day, hour, minute).getTime();
const NIGHT = { on: true, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } };

const task = (key: string, more: Partial<Task> = {}): Task =>
  ({
    ...{ key, botId: key.split(":")[1]!, sessionId: `s-${key}`, title: "Disk almost full" },
    ...{ preview: null, updatedAt: 1, unread: false, status: "idle" },
    ...more,
  }) as Task;
/** Waits on an approval since `createdAt`, the request named after its task. */
const asks = (key: string, createdAt = 1) =>
  task(key, {
    ...{ status: "waiting", waitingFor: "approval" },
    asking: { requestId: `r-${key}`, kind: "approval", prompt: "Delete it?", createdAt },
  });

type State = NoticeState & { botHomeId: string };
const state = (home: string, tasks: Task[], read = true, connectedAt = 1, pairingId = "me") => {
  const gatewayId = `g-${home[0]}`;
  const tasksByBot: Record<string, Task[]> = {};
  for (const each of tasks) (tasksByBot[each.botId] ??= []).push(each);
  const stamp = read ? { gatewayId, target: 1, connectedAt } : null;
  return {
    connection: { status: "connected", gatewayId, target: 1, connectedAt, pairingId },
    discovery: { tasksRead: stamp, botsRead: stamp },
    bots: ["otto", "pip"].map((id) => ({ id, name: id === "otto" ? "Otto" : "Pip" })),
    tasksByBot,
    botHomeId: home,
  } as unknown as State;
};

type Timer = { run(): void; at: number; done: boolean };
type Shown = { text: string; press(): void; swipe(): void; up: boolean };

async function host({
  file = null as string | null,
  now = at(17, 40),
  focused = false,
  startedAway = false,
  computers = [HOME],
  read = true,
  readFile = async () => file,
} = {}) {
  const app = { now, focused, home: HOME, file, opened: [] as string[], changed: () => {} };
  const timers: Timer[] = [];
  const shown: Shown[] = [];
  const homes = new Map(
    computers.map((id) => [id, { state: state(id, [], read), handlingEvent: () => true }]),
  );
  const notifications = startNotifications({
    system: {
      show({ title, body }, events) {
        const one = {
          text: `${title}: ${body}`,
          press: events.chosen,
          swipe: events.closed,
          up: true,
        };
        shown.push(one);
        events.shown();
        return { close: () => void (one.up = false) };
      },
    },
    file: { read: readFile, write: async (text) => void (app.file = text) },
    platform: "darwin",
    focused: () => app.focused,
    current: () => homes.get(app.home)!.state,
    homes: {
      homeClients: () => homes,
      useBotHome(id) {
        app.home = id;
        return true;
      },
    },
    startedAway,
    now: () => app.now,
    setTimer(run, ms) {
      const timer = { run, at: app.now + ms, done: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => void ((timer as Timer).done = true),
    changed: () => app.changed(),
    // Late, it only takes what it waited for: the window came with the press.
    chosen: (late) => void app.opened.push(`${late ? "later " : ""}task on ${app.home[0]}`),
    comeForward: () => void app.opened.push("window"),
    unreached: (id) => void app.opened.push(`no answer from ${id[0]}`),
    showWaiting: () => void app.opened.push(`list on ${app.home[0]}`),
  });
  /** The settings' own line, up to here: with no press, which looks at the clock itself. */
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  /** The clock moves to `to`, each timer due on the way run at its own moment. */
  const until = async (to: number) => {
    for (;;) {
      const next = timers
        .filter((each) => !each.done && each.at <= to)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      app.now = Math.max(app.now, next.at);
      next.done = true;
      next.run();
      await settled();
    }
    app.now = to;
    await settled();
  };
  const connections = new Map(computers.map((id) => [id, 1]));
  const has = (tasks: Task[], home = HOME, more: Partial<NoticeState> = {}) => {
    homes.get(home)!.state = { ...state(home, tasks, true, connections.get(home)), ...more };
    notifications.update(homes.get(app.home)!.state, true);
  };
  /** It is reached again, on a new connection, and `tasks` are what its first list has. */
  const back = (tasks: Task[], home = HOME) => {
    connections.set(home, connections.get(home)! + 1);
    has(tasks, home);
  };
  /** Connected again with a code of somebody else's. */
  const asAnother = (tasks: Task[], home = HOME) => {
    homes.get(home)!.state = state(home, tasks, true, 9, "somebody else");
    notifications.update(homes.get(app.home)!.state, true);
  };
  /** It doesn't answer any more: offline, or not read yet. */
  const away = (home = HOME) => void (homes.get(home)!.state = state(home, [], false));
  await settled();
  has([]);
  if (!read) away();
  return {
    ...{ app, notifications, has, away, back, asAnother, shown, until },
    said: () => shown.map((each) => each.text),
    /** Asleep until `to`: no timer runs on the way, and those due run on waking. */
    async sleep(to: number) {
      app.now = to;
      for (const timer of timers) timer.at = Math.min(timer.at, to);
      await until(to);
    },
  };
}

const OTTO = "agent:otto:disk";
const PIP = "agent:pip:plan";
const LATER = SAY_WAITING_MS;

describe("#7365: what was asked while a computer couldn't be reached", () => {
  const working = (...keys: string[]) => keys.map((key) => task(key, { status: "running" }));
  /** Otto and Pip at work when the connection goes at 5:40 PM; back at 6 PM with `tasks`. */
  const cutOff = async (tasks: Task[], options: Parameters<typeof host>[0] = {}) => {
    const run = await host(options);
    run.has(working(OTTO, PIP));
    run.away();
    await run.until(at(18));
    run.back(tasks);
    return run;
  };

  it("#7365: one thing is said by its bot's own notification ten seconds after it is back, once, and opens its card", async () => {
    const run = await cutOff([asks(OTTO), ...working(PIP)]);
    await run.until(at(18) + SAY_MISSED_MS - 1);
    expect(run.said()).toEqual([]);
    await run.until(at(18) + SAY_MISSED_MS);
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
    run.shown[0]!.press();
    expect(run.notifications.take()).toMatchObject({ card: "approval", requestId: `r-${OTTO}` });
    // Not again: after another cut, nor as its chat moves.
    run.away();
    run.back([asks(OTTO), ...working(PIP)]);
    run.has(working(OTTO, PIP));
    run.has([asks(OTTO), ...working(PIP)]);
    await run.until(at(20));
    expect(run.shown).toHaveLength(1);
  });

  it("#7365: several are one notification with their number, which opens the list", async () => {
    const run = await cutOff([asks(OTTO), asks(PIP)]);
    await run.until(at(20));
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);
    run.shown[0]!.press();
    expect(run.app.opened).toEqual(["list on a"]);
  });

  it("#7365: what was answered by then, what waited before, and how runs ended aren't said", async () => {
    const run = await cutOff([asks(OTTO), ...working(PIP)]);
    // Answered on the phone within the ten seconds.
    run.has(working(OTTO, PIP));
    await run.until(at(20));
    expect(run.said()).toEqual([]);
    const over = [task(OTTO, { status: "done" }), task(PIP, { status: "failed" })];
    const ended = await cutOff(over);
    await ended.until(at(20));
    expect(ended.said()).toEqual([]);

    const before = await host();
    before.has(working(OTTO));
    before.has([asks(OTTO)]);
    expect(before.shown).toHaveLength(1);
    before.away();
    before.back([asks(OTTO)]);
    await before.until(at(20));
    expect(before.shown).toHaveLength(1);
  });

  it("#7365: one asked after it is back has its own notification, and only the other is said later", async () => {
    const run = await cutOff([asks(OTTO), ...working(PIP)]);
    run.has([asks(OTTO), asks(PIP)]);
    expect(run.said()).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
    await run.until(at(20));
    expect(run.said().slice(1)).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
  });

  it("#7365: gone again within the ten seconds, it is said after it is back for good", async () => {
    const run = await cutOff([asks(OTTO), ...working(PIP)], { computers: [HOME, OTHER] });
    run.away();
    await run.until(at(18, 30));
    expect(run.said()).toEqual([]);
    run.back([asks(OTTO), ...working(PIP)]);
    await run.until(at(20));
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
  });

  it("#7365: another computer that is off doesn't hold it up, and an app that has just opened says nothing", async () => {
    const run = await host({ computers: [HOME, OTHER] });
    run.has(working(OTTO));
    run.away();
    run.away(OTHER);
    run.back([asks(OTTO)]);
    await run.until(at(17, 40) + SAY_MISSED_MS);
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
    // Read for the first time in this launch.
    const opened = await host();
    opened.has([asks(OTTO)]);
    await opened.until(at(20));
    expect(opened.said()).toEqual([]);
  });

  it("#7365: in quiet hours it waits for their end, and with the window in front or the bot off it isn't said", async () => {
    const run = await host({ now: at(21) });
    await run.notifications.setQuiet(NIGHT);
    run.has(working(OTTO, PIP));
    run.away();
    await run.until(at(23));
    run.back([asks(OTTO), asks(PIP)]);
    await run.until(at(7, 59, 24));
    expect(run.said()).toEqual([]);
    await run.until(at(20, 0, 24));
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);

    const seen = await cutOff([asks(OTTO), ...working(PIP)], { focused: true });
    await seen.until(at(20));
    expect(seen.said()).toEqual([]);
    const off = await host();
    await off.notifications.setBot("otto", false, HOME);
    off.has(working(OTTO));
    off.away();
    off.back([asks(OTTO)]);
    await off.until(at(20));
    expect(off.said()).toEqual([]);
  });
});

describe("what still waits when notifications come on again by the clock", () => {
  it("#5081: one thing that waits is said once by its own notification, which opens its card", async () => {
    const run = await host();
    await run.notifications.setOffFor("device", "hour");
    run.has([task(OTTO, { status: "running" })]);
    run.has([asks(OTTO)]);
    await run.until(at(18, 39));
    expect(run.said()).toEqual([]);
    await run.until(at(20));
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
    run.shown[0]!.press();
    expect(run.app.opened).toEqual(["task on a"]);
    expect(run.notifications.take()).toMatchObject({ card: "approval", requestId: `r-${OTTO}` });
    // The same request is told of no more, however its task moves.
    run.has([task(OTTO, { status: "running", openRequests: [`r-${OTTO}`] })]);
    run.has([asks(OTTO)]);
    expect(run.shown).toHaveLength(1);
  });

  it("#5081: several are one notification with their number, which opens the list and goes once none waits", async () => {
    const run = await host();
    // One from before it counts too. A run that ended or failed doesn't.
    run.has([asks("agent:otto:old")]);
    await run.notifications.setOffFor("device", "hour");
    const slack = { serviceWaits: [{ seq: 4, stands: "post", at: 3 }] } as unknown as Partial<Task>;
    const over = [
      task("agent:pip:a", { status: "failed" }),
      task("agent:pip:b", { status: "done" }),
    ];
    run.has([asks("agent:otto:old"), asks(PIP), task("agent:pip:c", slack), ...over]);
    await run.until(at(20));
    expect(run.said()).toEqual(["Clawtrate: 3 things need you."]);
    run.shown[0]!.press();
    expect(run.app.opened).toEqual(["list on a"]);

    const again = await host();
    await again.notifications.setOffFor("device", "hour");
    again.has([asks(OTTO), asks(PIP)]);
    await again.until(at(20));
    again.has([task(OTTO), asks(PIP)]);
    expect(again.shown[0]!.up).toBe(true);
    again.has([task(OTTO), task(PIP)]);
    expect(again.shown[0]!.up).toBe(false);
  });

  it("#95: quiet hours end with one notification for what waits, each day once", async () => {
    const run = await host({ now: at(21, 59) });
    await run.notifications.setQuiet(NIGHT);
    await run.until(at(23));
    run.has([asks(OTTO), asks(PIP)]);
    await run.until(at(7, 59, 24));
    expect(run.said()).toEqual([]);
    await run.until(at(21, 0, 24));
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);
    run.has([task(OTTO), asks(PIP)]);
    await run.until(at(9, 0, 25));
    expect(run.said().slice(1)).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
  });

  describe("#5276: what routines did in quiet hours", () => {
    const ran = (key: string, status: "done" | "failed", endedAt: number, more = {}) =>
      task(key, {
        ...{ status, unread: true, title: "Nightly backup check" },
        routineRun: { id: key, endedAt, ...(status === "failed" && { failed: true }), ...more },
      });
    /** Quiet from 10 PM to 8 AM, with `tasks` there by then; what is said the morning after. */
    const morning = async (tasks: Task[]) => {
      const run = await host({ now: at(21) });
      await run.notifications.setQuiet(NIGHT);
      await run.until(at(23));
      run.has(tasks);
      await run.until(at(7, 59, 24));
      expect(run.said()).toEqual([]);
      await run.until(at(12, 0, 24));
      return run;
    };
    const BACKUP = "agent:otto:backup";
    const failed = ran(BACKUP, "failed", at(3, 30, 24));
    const finished = ran("agent:pip:post", "done", at(6, 0, 24));

    it("#8399: a routine summary waits for both computers to report their own chats read", async () => {
      const run = await host({ now: at(21), computers: [HOME, OTHER] });
      await run.notifications.setQuiet(NIGHT);
      await run.until(at(23));
      run.has([finished]);
      run.has([finished], OTHER);
      await run.until(at(12, 0, 24));
      expect(run.said()).toEqual(["Clawtrate: 2 routines finished."]);
      run.away(OTHER);
      run.has([{ ...finished, unread: false }]);
      expect(run.shown[0]!.up).toBe(true);
      run.back([finished], OTHER);
      expect(run.shown[0]!.up).toBe(true);
      // A later reply here isn't part of last night's summary.
      run.has([{ ...finished, updatedAt: at(13, 0, 24) }]);
      run.has([{ ...finished, unread: false }], OTHER);
      expect(run.shown[0]!.up).toBe(false);
    });

    it("#8399: a routine gone from a fresh list no longer holds its summary open", async () => {
      const run = await morning([finished, failed]);
      run.has([failed]);
      expect(run.shown[0]!.up).toBe(true);
      run.has([{ ...failed, unread: false }]);
      expect(run.shown[0]!.up).toBe(false);
    });

    it("#8399: a mixed summary stays until its request is answered and its routine is read, in either order", async () => {
      for (const readFirst of [true, false]) {
        const run = await morning([asks(OTTO), failed]);
        const read = { ...failed, unread: false };
        run.has(readFirst ? [asks(OTTO), read] : [failed]);
        expect(run.shown[0]!.up).toBe(true);
        run.has([read]);
        expect(run.shown[0]!.up).toBe(false);
      }
    });

    it("#5276: one that couldn't finish is said when they end, and a press opens its chat", async () => {
      const run = await morning([failed]);
      expect(run.said()).toEqual(["Clawtrate: 1 routine couldn't finish."]);
      run.shown[0]!.press();
      expect(run.app.opened).toEqual(["task on a"]);
      expect(run.notifications.take()).toMatchObject({ taskKey: BACKUP, card: null });
      // The night after, it is no news any more.
      await run.until(at(12, 0, 25));
      expect(run.shown).toHaveLength(1);
    });

    it("#5276: with what waits it is one notification, which stays for the routine", async () => {
      const run = await morning([asks(OTTO), asks(PIP), failed]);
      expect(run.said()).toEqual(["Clawtrate: 2 things need you, and 1 routine couldn't finish."]);
      // Answered on the phone: it stays for the routine, and goes with what a later one covers.
      run.has([failed]);
      expect(run.shown[0]!.up).toBe(true);
      expect((await morning([asks(OTTO), failed])).said()).toEqual([
        "Clawtrate: 1 thing needs you, and 1 routine couldn't finish.",
      ]);
    });

    it("#7164: a press opens the list while a question waits, then the routine, the one that failed first", async () => {
      const pressed = async (left: Task[]) => {
        const run = await morning([asks(OTTO), asks(PIP), failed, finished]);
        run.has(left);
        run.shown[0]!.press();
        return { opened: run.app.opened, key: run.notifications.take()?.taskKey };
      };
      expect(await pressed([asks(PIP), failed, finished])).toEqual({ opened: ["list on a"] });
      expect(await pressed([failed, finished])).toEqual({ opened: ["task on a"], key: BACKUP });
      // A read or removed failure leaves the other result. A new session is a different chat.
      expect(await pressed([finished])).toEqual({ opened: ["task on a"], key: finished.key });
      expect(await pressed([{ ...failed, unread: false }, finished])).toEqual({
        opened: ["task on a"],
        key: finished.key,
      });
      expect(await pressed([{ ...failed, sessionId: "new" }])).toEqual({ opened: ["window"] });
      // Once all the chats are gone, macOS has already withdrawn the summary.
      expect(await pressed([])).toEqual({ opened: [] });
    });

    it("#7277: one for routines alone opens a result that is still there, and with none the window", async () => {
      const pressed = async (left: Task[]) => {
        const run = await morning([failed, finished]);
        run.has(left);
        run.shown[0]!.press();
        return { opened: run.app.opened, key: run.notifications.take()?.taskKey };
      };
      expect(await pressed([failed, finished])).toEqual({ opened: ["task on a"], key: BACKUP });
      expect(await pressed([finished])).toEqual({ opened: ["task on a"], key: finished.key });
      // A new chat in the place of the old one is not that result.
      expect(await pressed([{ ...failed, sessionId: "new" }])).toEqual({ opened: ["window"] });
    });

    it("#7164: with the routine's computer reconnecting, a press opens it once that is back", async () => {
      const run = await host({ now: at(21), computers: [HOME, OTHER] });
      await run.notifications.setQuiet(NIGHT);
      await run.until(at(23));
      run.has([asks(OTTO)]);
      run.has([failed], OTHER);
      await run.until(at(12, 0, 24));
      run.has([]);
      run.away(OTHER);
      run.shown[0]!.press();
      expect(run.app.opened).toEqual(["window"]);
      run.back([failed], OTHER);
      expect(run.app.opened).toEqual(["window", "later task on b"]);
      expect(run.notifications.take()).toMatchObject({ taskKey: BACKUP });
    });

    /** One that failed on another computer, and what is here, said together the morning after. */
    const onTwo = async (here: Task[]) => {
      const run = await host({ now: at(21), computers: [HOME, OTHER] });
      await run.notifications.setQuiet(NIGHT);
      await run.until(at(23));
      run.has(here);
      run.has([failed], OTHER);
      await run.until(at(12, 0, 24));
      expect(run.shown).toHaveLength(1);
      return run;
    };

    it("#7164: a question seen answered stays answered when its computer is lost before the press", async () => {
      const run = await onTwo([asks(OTTO)]);
      run.has([]);
      run.away();
      run.has([failed], OTHER);
      run.shown[0]!.press();
      expect(run.app.opened).toEqual(["task on b"]);
      expect(run.notifications.take()).toMatchObject({ taskKey: BACKUP });
      // Not seen answered: it may still wait.
      const unknown = await onTwo([asks(OTTO)]);
      unknown.away();
      unknown.has([failed], OTHER);
      unknown.shown[0]!.press();
      expect(unknown.app.opened).toEqual(["list on a"]);
    });

    it("#7277: the one that failed is waited for, and the next opens once that is gone or the wait is over", async () => {
      const pressed = async () => {
        const run = await onTwo([finished]);
        run.away(OTHER);
        run.shown[0]!.press();
        expect(run.app.opened).toEqual(["window"]);
        return run;
      };
      const back = await pressed();
      back.back([failed], OTHER);
      expect(back.app.opened).toEqual(["window", "later task on b"]);
      const gone = await pressed();
      gone.back([], OTHER);
      expect(gone.app.opened).toEqual(["window", "later task on a"]);
      expect(gone.notifications.take()).toMatchObject({ taskKey: finished.key });
      const over = await pressed();
      await over.until(over.app.now + MAX_CHOICE_WAIT_MS);
      expect(over.app.opened).toEqual(["window", "later task on a", "no answer from b"]);
      // The person went on to something else meanwhile.
      const used = await pressed();
      used.notifications.used();
      used.back([], OTHER);
      expect(used.app.opened).toEqual(["window"]);
    });

    it("#7277: with both computers lost, the next is waited for no longer than the first would be", async () => {
      const run = await onTwo([finished]);
      run.away(OTHER);
      run.away();
      run.shown[0]!.press();
      const start = run.app.now;
      await run.until(start + MAX_CHOICE_WAIT_MS - 1);
      run.back([], OTHER);
      expect(run.app.opened).toEqual(["window"]);
      await run.until(start + MAX_CHOICE_WAIT_MS);
      expect(run.app.opened).toEqual(["window", "no answer from a"]);
    });

    it("#7164 #7366: the window it brings opens nothing pressed before it", async () => {
      const run = await morning([asks(OTTO), failed]);
      run.has([asks(OTTO), failed, task(PIP)]);
      run.has([asks(OTTO), failed, asks(PIP)]);
      // The window is still opening when the older one is pressed, and nothing is left of that.
      run.shown[1]!.press();
      // Keep the summary up but replace the routine's session, so it no longer opens.
      run.has([asks(PIP), { ...failed, sessionId: "new" }]);
      expect(run.shown[0]!.up).toBe(true);
      run.shown[0]!.press();
      expect(run.app.opened).toEqual(["task on a", "window"]);
      expect(run.notifications.take()).toBeNull();
    });

    it("#7164: a new pairing after a press cannot take the previous person's routine", async () => {
      const run = await onTwo([asks(OTTO)]);
      run.has([]);
      run.away(OTHER);
      run.shown[0]!.press();
      expect(run.app.opened).toEqual(["window"]);
      run.asAnother([{ ...failed, cantWrite: true }], OTHER);
      expect(run.app.opened).toEqual(["window"]);
      expect(run.notifications.take()).toBeNull();
    });

    it("#7277: a fallback keeps its pairing through the wait and the window handoff", async () => {
      const run = await onTwo([finished]);
      run.away(OTHER);
      run.shown[0]!.press();
      run.asAnother([{ ...finished, cantWrite: true }]);
      await run.until(run.app.now + MAX_CHOICE_WAIT_MS);
      expect(run.app.opened).toEqual(["window", "no answer from b"]);
      expect(run.notifications.take()).toBeNull();

      const opening = await onTwo([finished]);
      opening.has([], OTHER);
      opening.shown[0]!.press();
      expect(opening.app.opened).toEqual(["task on a"]);
      opening.asAnother([{ ...finished, cantWrite: true }]);
      expect(opening.notifications.take()).toBeNull();
    });

    it("#7164 #7277: one goes away once its computer is connected as somebody else", async () => {
      for (const here of [
        [asks(OTTO), failed],
        [failed, finished],
      ]) {
        const run = await morning(here);
        run.away();
        run.back(here);
        expect(run.shown[0]!.up).toBe(true);
        run.asAnother(here);
        expect(run.shown[0]!.up).toBe(false);
      }
    });

    it("#5276: one that finished is said too, a brief by its own notification", async () => {
      expect((await morning([finished])).said()).toEqual(["Clawtrate: 1 routine finished."]);
      const brief = ran("agent:pip:post", "done", at(6, 0, 24), { brief: true });
      expect((await morning([brief])).said()).toEqual(["Pip: Nightly backup check\nFinished."]);
      expect((await morning([brief, failed])).said()).toEqual([
        "Clawtrate: 1 routine couldn't finish, and 1 finished.",
      ]);
    });

    it("#5276: what was read, ended before they began, or is of a bot that is off isn't said", async () => {
      const read = { ...failed, unread: false };
      const evening = ran("agent:otto:evening", "failed", at(21, 30));
      expect((await morning([read, evening])).said()).toEqual([]);
      const run = await host({ now: at(21) });
      await run.notifications.setQuiet(NIGHT);
      await run.notifications.setBot("otto", false, HOME);
      run.has([failed]);
      await run.until(at(12, 0, 24));
      expect(run.said()).toEqual([]);
    });

    it("#5276: turned on in the middle of them, what ended before that had its own notification", async () => {
      const run = await host({ now: at(23) });
      await run.notifications.setQuiet(NIGHT);
      run.has([ran(BACKUP, "failed", at(22, 30)), finished]);
      await run.until(at(12, 0, 24));
      expect(run.said()).toEqual(["Clawtrate: 1 routine finished."]);
    });

    it("#5276: one that ends over either end of them is told once, by when it ended", async () => {
      const lines = { updatedAt: at(21, 58) };
      const late = { ...ran(BACKUP, "failed", at(22, 5)), ...lines };
      expect((await morning([late])).said()).toEqual(["Clawtrate: 1 routine couldn't finish."]);
      const run = await host({ now: at(21) });
      await run.notifications.setQuiet(NIGHT);
      run.has([task(BACKUP, { status: "running", updatedAt: at(7, 58, 24) })]);
      await run.until(at(8, 0, 24) + 8_000);
      // Its own notification, as at any other time; not once more in the one that follows.
      run.has([{ ...ran(BACKUP, "failed", at(8, 0, 24) + 8_000), updatedAt: at(7, 58, 24) }]);
      await run.until(at(12, 0, 24));
      expect(run.said()).toEqual(["Otto: Nightly backup check\nCouldn't finish."]);
    });

    it("#5276: off for a while, the start is kept when the app starts again", async () => {
      const first = await host({ now: at(17) });
      await first.notifications.setOffFor("device", { hour: 20, minute: 0 });
      await first.until(at(18));
      await first.notifications.setOffFor("device", { hour: 21, minute: 0 });
      const run = await host({ now: at(19), file: first.app.file });
      run.has([ran(BACKUP, "failed", at(17, 30)), ran("agent:pip:a", "failed", at(16, 59))]);
      await run.until(at(22));
      expect(run.said()).toEqual(["Clawtrate: 1 routine couldn't finish."]);
    });

    it("#5276: off for a while past them, it is said once, at the last end, for all of that time", async () => {
      const run = await host({ now: at(21) });
      await run.notifications.setQuiet(NIGHT);
      await run.notifications.setOffFor("device", { hour: 9, minute: 0 });
      run.has([failed, ran("agent:pip:late", "failed", at(8, 30, 24))]);
      await run.until(at(8, 59, 24));
      expect(run.said()).toEqual([]);
      await run.until(at(12, 0, 24));
      expect(run.said()).toEqual(["Clawtrate: 2 routines couldn't finish."]);
    });
  });

  it("#5081: nothing that waits says nothing", async () => {
    const run = await host();
    await run.notifications.setQuiet(NIGHT);
    await run.notifications.setOffFor("device", "hour");
    run.has([task(OTTO, { status: "running" }), task(PIP, { status: "failed" })]);
    await run.until(at(12, 0, 24));
    expect(run.said()).toEqual([]);
    // The next night one asks beside them, and is all that is said.
    await run.until(at(23, 0, 24));
    run.has([asks(OTTO), task(PIP, { status: "failed" })]);
    await run.until(at(12, 0, 25));
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
  });

  it("#5081: a bot's end says what waits from it alone, and a task's from that task", async () => {
    const run = await host();
    run.has([asks(OTTO), asks("agent:otto:b"), asks(PIP)]);
    const own = { gatewayId: "g-a", taskKey: "agent:otto:b", sessionId: "s-agent:otto:b" };
    // Set to On, that task was never quiet.
    await run.notifications.setTask(own, "on");
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    await run.until(at(20));
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
    const pip = { gatewayId: "g-a", taskKey: PIP, sessionId: `s-${PIP}` };
    await run.notifications.setOffFor({ task: pip }, "hour");
    await run.until(at(22));
    expect(run.said().slice(1)).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
  });

  it("#5081: one that is off for itself makes none, and the number is of all the list then shows", async () => {
    const run = await host();
    await run.notifications.setBot("pip", false, HOME);
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(PIP)]);
    await run.until(at(20));
    expect(run.said()).toEqual([]);
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(PIP), asks(OTTO), asks("agent:otto:b")]);
    await run.until(at(22));
    expect(run.said()).toEqual(["Clawtrate: 3 things need you."]);
  });

  it("#5081: ends that come together, or inside what still keeps it quiet, are said once, at the last", async () => {
    const run = await host({ now: at(21) });
    await run.notifications.setQuiet(NIGHT);
    await run.notifications.setOffFor({ botId: "otto" }, { hour: 23, minute: 0 }, HOME);
    await run.notifications.setOffFor({ botId: "pip" }, "morning", HOME);
    await run.notifications.setOffFor("device", { hour: 9, minute: 0 });
    run.has([asks(OTTO), asks(PIP)]);
    await run.until(at(9, 0, 24));
    expect(run.said()).toEqual([]);
    await run.until(at(20, 0, 24));
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);
  });

  it("#5081: turned on by hand, or with Clawtrate in front, nothing is said", async () => {
    const run = await host({ now: at(23) });
    await run.notifications.setQuiet(NIGHT);
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    run.has([asks(OTTO), asks(PIP)]);
    // Otto's end waits for the end of quiet hours, and goes with it.
    await run.until(at(1, 0, 24));
    await run.notifications.setQuiet({ ...NIGHT, on: false });
    await run.notifications.setOffFor("device", "hour");
    await run.notifications.setEnabled(true);
    await run.until(at(12, 0, 24));
    expect(run.said()).toEqual([]);
    await run.notifications.setOffFor("device", "hour");
    run.app.focused = true;
    await run.until(at(14, 0, 24));
    run.app.focused = false;
    await run.until(at(16, 0, 24));
    expect(run.said()).toEqual([]);
    // The same two are said at an end nobody is there for.
    await run.notifications.setOffFor("device", "hour");
    await run.until(at(18, 0, 24));
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);
  });

  it("#5081: a press on something else in the moment after an end doesn't take it out unsaid", async () => {
    const run = await host();
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    run.has([asks(OTTO)]);
    run.app.now = at(18, 40);
    await run.notifications.setBot("pip", false, HOME);
    await run.until(at(20));
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
  });

  it("#5081: one that came after the end had its own, and isn't said again, also once it is swiped away", async () => {
    const run = await host();
    await run.notifications.setOffFor("device", "hour");
    run.has([task(OTTO, { status: "running" }), asks(PIP)]);
    // The end is over, and the app hasn't looked at the clock yet.
    run.app.now = at(18, 40) + 500;
    run.has([asks(OTTO), asks(PIP)]);
    expect(run.said()).toEqual(["Otto: Disk almost full\nNeeds your approval."]);
    run.shown[0]!.swipe();
    await run.until(at(20));
    expect(run.said().slice(1)).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
  });

  it("#5081: a computer that hasn't answered is waited for, and it is said once, for all of them", async () => {
    const run = await host({ computers: [HOME, OTHER] });
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO)]);
    run.away(OTHER);
    await run.until(at(18, 41));
    expect(run.said()).toEqual([]);
    run.has([asks(PIP)], OTHER);
    expect(run.said()).toEqual(["Clawtrate: 2 things need you on 2 computers."]);
    await run.until(at(20));
    expect(run.shown).toHaveLength(1);
  });

  it("#5081: a computer that is off is left out two minutes after the end, and isn't told of later", async () => {
    const run = await host({ computers: [HOME, OTHER] });
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO, 5), asks(PIP, 6)]);
    run.away(OTHER);
    await run.until(at(18, 40) + SAY_WAITING_BY_MS - 1);
    expect(run.said()).toEqual([]);
    await run.until(at(18, 40) + SAY_WAITING_BY_MS);
    expect(run.said()).toEqual(["Clawtrate: 2 things need you."]);
    run.has([asks(OTTO, 1)], OTHER);
    await run.until(at(20));
    expect(run.shown).toHaveLength(1);
    // The computer in front has changed since the summary was shown.
    run.app.home = OTHER;
    run.shown[0]!.press();
    expect(run.app.opened).toEqual(["list on b"]);
  });

  it("#5081: a later end takes the place of an earlier notification only when it covers what still waits of it", async () => {
    const run = await host({ computers: [HOME, OTHER] });
    const rest = (hours: number) => run.until(at(17 + hours, 50));
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO), asks(PIP)]);
    run.has([asks(OTTO)], OTHER);
    await rest(1);
    expect(run.said()).toEqual(["Clawtrate: 3 things need you on 2 computers."]);
    // Otto's own end on this computer: what waits on the other isn't in it.
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    run.has([asks(OTTO), asks("agent:otto:b"), asks(PIP)]);
    await rest(3);
    expect(run.said().slice(1)).toEqual(["Clawtrate: 3 things need you."]);
    expect(run.shown.map((each) => each.up)).toEqual([true, true]);
    // Answered there, and the end after that covers them both.
    run.has([task(OTTO)], OTHER);
    await run.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    await rest(5);
    expect(run.shown.map((each) => each.up)).toEqual([false, false, true]);
  });

  it("#5081: something that goes wrong at an end doesn't keep the next press from being taken", async () => {
    const run = await host();
    await run.notifications.setOffFor("device", "hour");
    run.app.changed = () => {
      run.app.changed = () => {};
      throw new Error("no window");
    };
    await run.until(at(18, 45));
    await expect(run.notifications.setBot("pip", false, HOME)).resolves.toMatchObject({
      off: ["pip"],
    });
    // And the clock is looked at as before.
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO)]);
    await run.until(at(20));
    expect(run.shown).toHaveLength(1);
  });

  it("#5081 #6432: a summary opens the list without changing computers, even if only one has requests", async () => {
    const run = await host({ computers: [HOME, OTHER] });
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO, 9), asks(PIP, 5)]);
    run.has([asks(OTTO, 2)], OTHER);
    await run.until(at(20));
    expect(run.said()).toEqual(["Clawtrate: 3 things need you on 2 computers."]);
    run.shown[0]!.press();
    // Answered there since: the other computer has what is left.
    run.has([task(OTTO), task(PIP)]);
    await run.notifications.setOffFor("device", "hour");
    run.has([asks(OTTO, 2), asks(PIP, 3)], OTHER);
    await run.until(at(22));
    expect(run.said().slice(1)).toEqual(["Clawtrate: 2 things need you."]);
    run.shown[1]!.press();
    expect(run.app.opened).toEqual(["list on a", "list on a"]);
  });

  it("#5081: a Mac that slept through the end says it once a computer has answered", async () => {
    const run = await host({ now: at(21) });
    await run.notifications.setQuiet(NIGHT);
    await run.notifications.setOffFor("device", "morning");
    run.has([asks(OTTO), asks(PIP)]);
    run.away();
    await run.sleep(at(9, 30, 24));
    await run.until(at(9, 40, 24));
    expect(run.said()).toEqual([]);
    // One of them was answered on another device meanwhile.
    run.has([task(OTTO), asks(PIP)]);
    expect(run.said()).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
  });

  it("#7319: of a copied engine whose bots don't work here nothing is said, after quiet hours, at a start or live", async () => {
    const ended = task("agent:otto:backup", {
      ...{ status: "failed", unread: true },
      routineRun: { id: "backup", endedAt: at(3, 30, 24), failed: true },
    });
    for (const copied of ["asking", "not-here"] as const) {
      const held = { engineCopied: { state: copied } };
      const night = await host({ now: at(21) });
      await night.notifications.setQuiet(NIGHT);
      await night.until(at(23));
      night.has([asks(OTTO), ended], HOME, held);
      await night.until(at(12, 0, 24));
      // Nor once its bots work here: it is what they did on the other Mac.
      night.has([asks(OTTO), ended]);
      await night.until(at(20, 0, 24));
      expect(night.said(), copied).toEqual([]);

      const start = await host({ file: night.app.file, startedAway: true, now: at(9, 0, 25) });
      start.has([asks(OTTO), ended], HOME, held);
      await start.until(at(12, 0, 25));
      start.has([task(OTTO, { status: "running" })], HOME, held);
      start.has([asks(OTTO)], HOME, held);
      expect(start.said(), copied).toEqual([]);

      // Another computer's are said, without waiting for this one.
      const both = await host({ now: at(21), computers: [HOME, OTHER] });
      await both.notifications.setQuiet(NIGHT);
      await both.until(at(23));
      both.has([asks(OTTO), ended], HOME, held);
      both.has([asks(PIP)], OTHER);
      await both.until(at(8, 0, 24) + LATER);
      expect(both.said(), copied).toEqual(["Pip: Disk almost full\nNeeds your approval."]);
    }
  });

  it("#5081: what ended while the app was closed is said once at a start with no window, and not with one", async () => {
    const first = await host({ now: at(21) });
    await first.notifications.setQuiet(NIGHT);
    await first.notifications.setOffFor({ botId: "otto" }, "hour", HOME);
    const start = async (startedAway: boolean, file = first.app.file, now = at(9, 0, 24)) => {
      const run = await host({ file, startedAway, now });
      run.has([asks(OTTO), asks(PIP)]);
      await run.until(now + 2 * LATER);
      return run;
    };
    expect((await start(false)).said()).toEqual([]);
    const away = await start(true);
    expect(away.said()).toEqual(["Clawtrate: 2 things need you."]);
    // The same end isn't said at the next start.
    expect((await start(true, away.app.file, at(12, 0, 24))).said()).toEqual([]);
    // With the app open from the start on, the file says so too.
    expect((await start(true, (await start(false)).app.file, at(12, 0, 24))).said()).toEqual([]);
  });

  it("#95: quiet hours from an app before this say what waited from the first start on", async () => {
    const saved = JSON.stringify({ enabled: true, off: [], quiet: NIGHT, tasks: [] });
    const first = await host({ file: saved, now: at(21) });
    const run = await host({ file: first.app.file, startedAway: true, now: at(9, 0, 24) });
    run.has([asks(OTTO)]);
    await run.until(at(10, 0, 24));
    expect(run.shown).toHaveLength(1);
  });

  it("#7235: an alert that is held back belongs to the person and pairing it came for", async () => {
    const file = Promise.withResolvers<string | null>();
    const run = await host({ readFile: () => file.promise });
    run.has([task(OTTO, { status: "running" })]);
    const failed = task(OTTO, { status: "failed" });
    run.has([failed]);
    run.asAnother([{ ...failed, cantWrite: true }]);
    file.resolve(null);
    await run.until(run.app.now + LATER);
    expect(run.said()).toEqual([]);
  });

  it("#7235: late switches and the end of quiet hours give one summary across computers", async () => {
    const file = Promise.withResolvers<string | null>();
    const now = at(9, 0, 24);
    const run = await host({
      now,
      startedAway: true,
      computers: [HOME, OTHER],
      readFile: () => file.promise,
    });
    await run.until(now + 60_000);
    for (const home of [HOME, OTHER]) {
      run.has([task(OTTO, { status: "running" })], home);
      run.has([asks(OTTO)], home);
    }
    expect(run.said()).toEqual([]);
    file.resolve(JSON.stringify({ enabled: true, quiet: NIGHT, quietSaid: at(21) }));
    await run.until(now + 60_000);
    await run.until(now + 120_000);
    expect(run.said()).toEqual(["Clawtrate: 2 things need you on 2 computers."]);
    run.shown[0]!.press();
    expect(run.app.opened).toEqual(["list on a"]);
  });

  it("#5081: an end found in a file that was read late is kept as over", async () => {
    const before = await host();
    await before.notifications.setOffFor("device", "hour");
    let read = (_: string | null) => {};
    const late = new Promise<string | null>((resolve) => (read = resolve));
    const run = await host({ now: at(20), readFile: () => late });
    await run.until(at(20, 1));
    read(before.app.file);
    await run.until(at(20, 2));
    expect(JSON.parse(run.app.file!)).toEqual({
      ...{ enabled: true, off: [], tasks: [] },
      quiet: { ...NIGHT, on: false },
    });
  });

  it("#95: a clock set back after a wrong date still says the next end of quiet hours", async () => {
    const run = await host({ now: at(12) + 300 * 86_400_000 });
    await run.notifications.setQuiet(NIGHT);
    await run.sleep(at(23));
    run.has([asks(OTTO)]);
    await run.until(at(9, 0, 24));
    expect(run.shown).toHaveLength(1);
  });
});
