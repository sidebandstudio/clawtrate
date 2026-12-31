import type { Display, Rectangle } from "electron";
import { join } from "node:path";
import { expect, it } from "vitest";
import { windowBounds } from "../src/main/window-bounds.ts";

/** The window of a first start, with nothing saved, on these work areas. The first is primary. */
function firstWindow(primary: Rectangle, ...others: Rectangle[]) {
  const display = (workArea: Rectangle) => ({ workArea }) as Display;
  return windowBounds(join(import.meta.dirname, "no-saved-window.json"), {
    getPrimaryDisplay: () => display(primary),
    getAllDisplays: () => [...others, primary].map(display),
  });
}

it("#8606: a first window and its least size fit a small screen, at 100% and at 150%", () => {
  expect(firstWindow({ x: 0, y: 0, width: 1366, height: 720 })).toEqual({
    x: 23,
    y: 0,
    width: 1320,
    height: 720,
    minWidth: 900,
    minHeight: 560,
  });
  // The same screen at 150%, in the units Electron gives and takes.
  expect(firstWindow({ x: 0, y: 0, width: 911, height: 480 })).toEqual({
    x: 0,
    y: 0,
    width: 911,
    height: 480,
    minWidth: 900,
    minHeight: 480,
  });
});

it("#8606: a first window fits the primary display, where Electron opens it, not a larger one beside it", () => {
  const primary = { x: 0, y: 40, width: 1025, height: 700 };
  const larger = { x: -2560, y: 0, width: 2560, height: 1400 };
  expect(firstWindow(primary, larger)).toEqual({
    ...primary,
    minWidth: 900,
    minHeight: 560,
  });
});

it("#8606: where the default size fits, a first window keeps it and Electron still places it", () => {
  const usual = { width: 1320, height: 840, minWidth: 900, minHeight: 560 };
  expect(firstWindow({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual(usual);
  expect(firstWindow({ x: 0, y: 38, width: 1512, height: 864 })).toEqual(usual);
  // Exactly its size, with a smaller display beside it.
  expect(
    firstWindow(
      { x: 0, y: 24, width: 1320, height: 840 },
      { x: 1320, y: 0, width: 1024, height: 728 },
    ),
  ).toEqual(usual);
});
