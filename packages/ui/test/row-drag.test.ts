// A bot's row put in its place by dragging (F-624): the place it is over, where the others stand
// while it is, where it lands, and what a screen reader hears.

import { describe, expect, it } from "vitest";
import { edgeWords, nearestPlace, placeWords, standsAt } from "../src/row-drag.ts";

// The middles of rows 40 px high, one under another.
const column = [0, 1, 2, 3].map((index) => ({ x: 130, y: 20 + index * 40 }));
/** The order shown while the row from `from` is held over `to`, and once it is let go there. */
function heldOver(ids: string[], from: number, to: number): string[] {
  const shown: string[] = [];
  ids.forEach((id, index) => (shown[index === from ? to : standsAt(index, from, to)] = id));
  return shown;
}

describe("a dragged row", () => {
  it("F-624: is over the place its middle is nearest, down a list by height only", () => {
    expect(nearestPlace(column, 64, 3)).toBe(1);
    expect(nearestPlace(column, 140, 0)).toBe(3);
    // Past either end, the end.
    expect(nearestPlace(column, -50, 2)).toBe(0);
    expect(nearestPlace(column, 900, 2)).toBe(3);
  });

  it("F-624: holds the place it is over until another is a few pixels nearer, so it doesn't flicker between two", () => {
    // Halfway between the second and third rows: it stays where it is.
    expect(nearestPlace(column, 80, 1)).toBe(1);
    expect(nearestPlace(column, 80, 2)).toBe(2);
    // A few pixels past halfway are not enough; past those, it moves.
    expect(nearestPlace(column, 82, 1)).toBe(1);
    expect(nearestPlace(column, 84, 1)).toBe(2);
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
