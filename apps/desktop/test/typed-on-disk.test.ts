// What the page keeps in its storage is on the disk soon after it is written, by the clock alone.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { typedOnDisk } from "../src/main/typed-on-disk.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("#5865: words are on the disk a second after typing stops, in one write, and nothing runs after", () => {
  const flush = vi.fn();
  const typed = typedOnDisk(flush);
  for (let letter = 0; letter < 3; letter += 1) {
    typed.written();
    vi.advanceTimersByTime(300);
  }
  vi.advanceTimersByTime(699);
  expect(flush).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(flush).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("#5865: while somebody goes on typing, their words are on the disk every five seconds", () => {
  const flush = vi.fn();
  const typed = typedOnDisk(flush);
  for (let at = 0; at < 20_000; at += 100) {
    typed.written();
    vi.advanceTimersByTime(100);
  }
  expect(flush).toHaveBeenCalledTimes(4);
});

it("#5870: a clock set back while somebody types keeps no write away", () => {
  const flush = vi.fn();
  const typed = typedOnDisk(flush);
  for (let at = 0; at < 5_000; at += 100) {
    if (at === 2_000) vi.setSystemTime(Date.now() - 60 * 60_000);
    typed.written();
    vi.advanceTimersByTime(100);
  }
  expect(flush).toHaveBeenCalledOnce();
});

it("#5865: as the app ends they are on the disk at once, and once more as it is asked again", () => {
  const flush = vi.fn();
  const typed = typedOnDisk(flush);
  typed.written();
  typed.now();
  expect(flush).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  typed.now();
  expect(flush).toHaveBeenCalledTimes(2);
});
