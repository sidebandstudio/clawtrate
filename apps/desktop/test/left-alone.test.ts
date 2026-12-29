// A window hidden or minimized and left so (`main/left-alone.ts`), with a stand-in for the window.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LEFT_ALONE_MS, whenLeftAlone } from "../src/main/left-alone.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function window() {
  const win = new EventEmitter();
  const left = vi.fn();
  whenLeftAlone(win, left);
  return { win, left };
}

it("#4146: a window hidden or minimized for two minutes is left alone, once", () => {
  expect(LEFT_ALONE_MS).toBe(120_000);
  for (const away of ["hide", "minimize"]) {
    const { win, left } = window();
    win.emit(away);
    vi.advanceTimersByTime(LEFT_ALONE_MS - 1);
    expect(left).not.toHaveBeenCalled();
    // Hidden after it was minimized: the time counts from the first.
    win.emit("hide");
    vi.advanceTimersByTime(1);
    expect(left).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(LEFT_ALONE_MS);
    expect(left).toHaveBeenCalledOnce();
  }
});

it("#4146: back in time, nothing is lost, and the next time counts anew", () => {
  const { win, left } = window();
  for (const back of ["show", "restore"]) {
    win.emit("hide");
    vi.advanceTimersByTime(LEFT_ALONE_MS - 1);
    win.emit(back);
    vi.advanceTimersByTime(LEFT_ALONE_MS);
  }
  expect(left).not.toHaveBeenCalled();
  win.emit("hide");
  vi.advanceTimersByTime(LEFT_ALONE_MS);
  expect(left).toHaveBeenCalledOnce();
});

it("#4146: a window that is gone is left at once, and nothing waits on", () => {
  const { win, left } = window();
  win.emit("hide");
  win.emit("closed");
  expect(left).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(LEFT_ALONE_MS);
  expect(left).toHaveBeenCalledOnce();
});
