// A bot's row put in its place by dragging (F-624): the place it is over, where the others stand
// while it is, where it lands, and what a screen reader hears.

import { describe, expect, it } from "vitest";
import { edgeWords, nearestPlace, placeWords, standsAt } from "../src/row-drag.ts";

// The middles of rows 40 px high, one under another.
const column = [0, 1, 2, 3].map((index) => ({ x: 130, y: 20 + index * 40 }));
// The middles of pinned pictures, three to a row.
const grid = [0, 1, 2, 3].map((index) => ({
  x: 39 + (index % 3) * 80,
  y: 34 + Math.floor(index / 3) * 70,
}));

/** The order shown while the row from `from` is held over `to`, and once it is let go there. */
function heldOver(ids: string[], from: number, to: number): string[] {
  const shown: string[] = [];
  ids.forEach((id, index) => (shown[index === from ? to : standsAt(index, from, to)] = id));
  return shown;
}

describe("a dragged row", () => {
  it("F-624: is over the place its middle is nearest, down a list by height only", () => {
    expect(nearestPlace(column, { x: 0, y: 64 }, 3, "y")).toBe(1);
    expect(nearestPlace(column, { x: 0, y: 140 }, 0, "y")).toBe(3);
    // Past either end, the end.
    expect(nearestPlace(column, { x: 0, y: -50 }, 2, "y")).toBe(0);
    expect(nearestPlace(column, { x: 0, y: 900 }, 2, "y")).toBe(3);
  });

  it("F-624: holds the place it is over until another is a few pixels nearer, so it doesn't flicker between two", () => {
    // Halfway between the second and third rows: it stays where it is.
    expect(nearestPlace(column, { x: 0, y: 80 }, 1, "y")).toBe(1);
    expect(nearestPlace(column, { x: 0, y: 80 }, 2, "y")).toBe(2);
    // A few pixels past halfway are not enough; past those, it moves.
    expect(nearestPlace(column, { x: 0, y: 82 }, 1, "y")).toBe(1);
    expect(nearestPlace(column, { x: 0, y: 84 }, 1, "y")).toBe(2);
  });

  it("F-624: across the pinned pictures, the nearest picture by both axes", () => {
    expect(nearestPlace(grid, { x: 125, y: 30 }, 3, "x")).toBe(1);
    expect(nearestPlace(grid, { x: 200, y: 40 }, 0, "x")).toBe(2);
    expect(nearestPlace(grid, { x: 45, y: 100 }, 0, "x")).toBe(3);
  });

  it("F-624: the others make room: each stands one place over between where the row was and where it is", () => {
    const ids = ["juniper", "marlow", "otto", "pip"];
    // Pip held over the second place: Marlow and Otto step down one.
    expect(heldOver(ids, 3, 1)).toEqual(["juniper", "pip", "marlow", "otto"]);
    // Juniper held over the last place: the rest step up one.
    expect(heldOver(ids, 0, 3)).toEqual(["marlow", "otto", "pip", "juniper"]);
    // Over its own place: nobody moves.
    expect(heldOver(ids, 2, 2)).toEqual(ids);
    expect([0, 1, 2, 3].map((index) => standsAt(index, 2, 2))).toEqual([0, 1, 2, 3]);
  });

  it("F-624: a move is said with the bot's new place; a move past an end says it is already there", () => {
    expect(placeWords("Marlow", 1, 5)).toBe("Marlow, 2 of 5");
    expect(edgeWords("Marlow", true)).toBe("Marlow is already first");
    expect(edgeWords("Marlow", false)).toBe("Marlow is already last");
  });
});
