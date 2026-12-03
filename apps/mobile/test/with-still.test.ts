// A touch right after a drag waits for a still screen, in every flow the checks run (#1275).

import { describe, expect, it } from "vitest";
import { scrollTo, still, tap, waitFor, withStill, type Step } from "../simulator/harness.ts";

const drag = scrollTo({ id: "row" }, "DOWN");
const hold: Step = { longPressOn: { id: "row" } };

describe("withStill", () => {
  it("waits for a still screen between a drag and the tap or hold right after it", () => {
    const swipe: Step = { swipe: { direction: "LEFT" } };
    for (const move of [drag, swipe, "scroll"] as Step[])
      for (const touch of [tap({ id: "row" }), tap("Row"), hold])
        expect(withStill([move, touch])).toEqual([move, still, touch]);
  });

  it("leaves other commands as they are: a drag, a wait and a touch, a touch first, a second touch", () => {
    for (const commands of [
      [drag, waitFor({ id: "row" }), tap({ id: "row" })],
      [tap({ id: "row" }), drag],
      [tap({ id: "row" }), hold],
      [drag, drag],
      [drag, still, tap({ id: "row" })],
    ] as Step[][])
      expect(withStill(commands)).toEqual(commands);
  });
});
