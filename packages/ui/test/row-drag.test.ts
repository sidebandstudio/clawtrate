// A bot's row put in its place by dragging (F-624): where the line shows, where the row lands,
// and what a screen reader hears.

import { describe, expect, it } from "vitest";
import { dropIndex, edgeWords, landing, placeWords } from "../src/row-drag.ts";

// A list of rows 40 px high, one under another.
const column = ["juniper", "marlow", "otto", "pip"].map((id, index) => ({
  id,
  left: 0,
  top: index * 40,
  width: 260,
  height: 40,
}));
// Pinned pictures, three to a row.
const grid = ["a", "b", "c", "d"].map((id, index) => ({
  id,
  left: (index % 3) * 80,
  top: Math.floor(index / 3) * 70,
  width: 78,
  height: 68,
}));

describe("a dragged row", () => {
  it("F-624: the line shows before or after the row under the pointer, by its half", () => {
    expect(landing(column, "pip", 100, 45, "y")).toEqual({ over: "marlow", before: true });
    expect(landing(column, "pip", 100, 75, "y")).toEqual({ over: "marlow", before: false });
    // Past the last row, after it; over the dragged row's own place, the nearest other row.
    expect(landing(column, "juniper", 100, 400, "y")).toEqual({ over: "pip", before: false });
    expect(landing(column, "juniper", 100, -30, "y")).toEqual({ over: "marlow", before: true });
    // Alone in its group, it has nowhere to go.
    expect(landing(column.slice(0, 1), "juniper", 100, 10, "y")).toBeNull();
  });

  it("F-624: across the pinned pictures the line is beside a picture, by its half from left to right", () => {
    expect(landing(grid, "d", 85, 30, "x")).toEqual({ over: "b", before: true });
    expect(landing(grid, "d", 150, 30, "x")).toEqual({ over: "b", before: false });
    expect(landing(grid, "a", 10, 100, "x")).toEqual({ over: "d", before: true });
  });

  it("F-624: a drop lands where the line showed", () => {
    const shown = column.map((box) => box.id);
    const at = (dragged: string, y: number) => {
      const line = landing(column, dragged, 100, y, "y")!;
      const index = dropIndex(shown, dragged, line.over, line.before);
      const order = shown.filter((id) => id !== dragged);
      order.splice(index, 0, dragged);
      return order;
    };
    // The line before Marlow: Pip lands between Juniper and Marlow.
    expect(at("pip", 45)).toEqual(["juniper", "pip", "marlow", "otto"]);
    // The line after Pip: Juniper lands last.
    expect(at("juniper", 150)).toEqual(["marlow", "otto", "pip", "juniper"]);
    // The line before Juniper: Otto lands first.
    expect(at("otto", 5)).toEqual(["otto", "juniper", "marlow", "pip"]);
    // Let go just after its own place: it stays where it was.
    expect(dropIndex(shown, "marlow", "juniper", false)).toBe(1);
  });

  it("F-624: a move is said with the bot's new place; a move past an end says it is already there", () => {
    expect(placeWords("Marlow", 1, 5)).toBe("Marlow, 2 of 5");
    expect(edgeWords("Marlow", true)).toBe("Marlow is already first");
    expect(edgeWords("Marlow", false)).toBe("Marlow is already last");
  });
});
