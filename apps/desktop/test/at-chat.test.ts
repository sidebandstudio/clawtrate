// Whether somebody is at a chat on this Mac, as its engine is told it: over stand-ins for the
// window, the lock and the time since the Mac was last used, on a clock the test moves.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { followAtChat, LOOK_MS, systemInUse } from "../src/main/at-chat.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A Mac; or, with `asked`, a Windows PC, where the system is also asked whether it is in use. */
function mac(asked = false) {
  const app = new EventEmitter();
  const now = { front: true, idle: 0, driven: 0, inUse: true };
  const power = Object.assign(new EventEmitter(), { getSystemIdleTime: () => now.idle });
  const said: (string | null)[] = [];
  const { show, look } = followAtChat({
    app,
    power,
    inFront: () => now.front,
    driven: () => now.driven,
    ...(asked && { inUse: () => now.inUse }),
    tell: (chat) => said.push(chat),
  });
  /** What was told since the last look. */
  const told = () => said.splice(0);
  return { app, power, now, show, look, told };
}

it("#5276: somebody is at the chat on screen until two minutes after the Mac was last used, and again at its next use", () => {
  const { now, show, told } = mac();
  show("plan");
  expect(told()).toEqual(["plan"]);
  now.idle = 15;
  vi.advanceTimersByTime(LOOK_MS);
  // Said again at each look, and never with the time.
  expect(told()).toEqual(["plan"]);
  now.idle = 119;
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["plan"]);
  now.idle = 120;
  vi.advanceTimersByTime(LOOK_MS * 10);
  expect(told()).toEqual([null]);
  now.idle = 0;
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["plan"]);
  show("trip");
  expect(told()).toEqual(["trip"]);
});

it("#5276: nobody is at a chat that isn't on screen, with another window in front, or on a locked or sleeping Mac", () => {
  const { app, power, now, show, told } = mac();
  show(null);
  expect(told()).toEqual([]);
  show("plan");
  told();
  show(null);
  expect(told()).toEqual([null]);

  show("plan");
  told();
  now.front = false;
  app.emit("browser-window-blur");
  expect(told()).toEqual([null]);
  vi.advanceTimersByTime(LOOK_MS * 2);
  show("trip");
  expect(told()).toEqual([]);
  now.front = true;
  app.emit("browser-window-focus");
  expect(told()).toEqual(["trip"]);

  power.emit("lock-screen");
  expect(told()).toEqual([null]);
  app.emit("browser-window-focus");
  vi.advanceTimersByTime(LOOK_MS * 2);
  expect(told()).toEqual([]);
  power.emit("unlock-screen");
  expect(told()).toEqual(["trip"]);

  // Awake again is not unlocked again.
  power.emit("lock-screen");
  power.emit("suspend");
  told();
  power.emit("resume");
  expect(told()).toEqual([]);
  power.emit("unlock-screen");
  expect(told()).toEqual(["trip"]);
  power.emit("suspend");
  expect(told()).toEqual([null]);
  // The window coming to the front as the Mac sleeps is nobody at it.
  app.emit("browser-window-focus");
  vi.advanceTimersByTime(LOOK_MS * 2);
  expect(told()).toEqual([]);
  power.emit("resume");
  expect(told()).toEqual(["trip"]);
});

it("#6091: on Windows nobody is at a chat while the system doesn't say that the PC is in use, and somebody is again once it does", () => {
  const { app, now, show, told } = mac(true);
  // Locked since before the app started, so no event says it.
  now.inUse = false;
  show("plan");
  app.emit("browser-window-focus");
  vi.advanceTimersByTime(LOOK_MS * 3);
  expect(told()).toEqual([]);
  now.inUse = true;
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["plan"]);
  // The screen saver comes on while the last use is still recent.
  now.inUse = false;
  vi.advanceTimersByTime(LOOK_MS * 2);
  expect(told()).toEqual([null]);
  now.inUse = true;
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["plan"]);
});

it("#6985: on Linux, which sends no word of a lock, the system is asked at each look, and only one in use has somebody there, never one that can't tell", () => {
  const app = new EventEmitter();
  const state = { now: "active" };
  const asked: number[] = [];
  const power = Object.assign(new EventEmitter(), {
    getSystemIdleTime: () => 0,
    getSystemIdleState(seconds: number) {
      asked.push(seconds);
      return state.now;
    },
  });
  const said: (string | null)[] = [];
  const { show } = followAtChat({
    app,
    power,
    inFront: () => true,
    driven: () => 0,
    inUse: systemInUse(power),
    tell: (chat) => said.push(chat),
  });
  show("plan");
  expect(said.splice(0)).toEqual(["plan"]);
  // Idle for two minutes, in the system's seconds.
  expect(new Set(asked)).toEqual(new Set([120]));
  for (const other of ["locked", "idle", "unknown"]) {
    state.now = other;
    vi.advanceTimersByTime(LOOK_MS);
    expect(said.splice(0), other).toEqual([null]);
    vi.advanceTimersByTime(LOOK_MS * 2);
    expect(said.splice(0), other).toEqual([]);
    state.now = "active";
    vi.advanceTimersByTime(LOOK_MS);
    expect(said.splice(0)).toEqual(["plan"]);
  }
});

it("#5276: while a bot or a paired device has the Mac nobody is there, nor until what was used since can't be its own", () => {
  const { app, now, show, look, told } = mac();
  show("plan");
  told();
  // It takes the Mac: at once, not at the next look.
  now.driven = Infinity;
  look();
  expect(told()).toEqual([null]);
  // It brings the app to the front, and the Mac was used just now, by it.
  app.emit("browser-window-focus");
  show("trip");
  vi.advanceTimersByTime(LOOK_MS * 20);
  expect(told()).toEqual([]);
  // It gives the Mac back, and the person walked away long ago: the idle time grows from there.
  const gaveBack = Date.now();
  now.driven = gaveBack;
  look();
  for (let at = 0; at < 200_000; at += LOOK_MS) {
    vi.advanceTimersByTime(LOOK_MS);
    now.idle = Math.floor((Date.now() - gaveBack) / 1000);
  }
  expect(told()).toEqual([]);
  // The person comes back.
  now.idle = 0;
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["trip"]);
});

it("#5276: somebody who never left counts again two minutes after a bot gave the Mac back, and no sooner", () => {
  const { now, show, look, told } = mac();
  now.driven = Date.now();
  show("plan");
  vi.advanceTimersByTime(LOOK_MS * 8);
  look();
  expect(told()).toEqual([]);
  vi.advanceTimersByTime(LOOK_MS);
  expect(told()).toEqual(["plan"]);
});
