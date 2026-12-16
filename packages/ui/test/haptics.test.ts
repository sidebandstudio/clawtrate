// Trackpad feedback from the views: the moments each interaction gives the host's bridge, counted
// through a stand-in for it. A step along the Quality scale is one per stop, never one per pixel; a
// bot's row dragged gives one lift, a step at each place it passes and one return when let go there.

import { afterEach, describe, expect, it } from "vitest";
import { moveScale } from "../src/appearance/designer/EffortScale.tsx";
import { haptic, hapticsFrom, type HapticKind } from "../src/haptics.ts";
import { dragFeel } from "../src/row-drag.ts";

let stop = () => {};
afterEach(() => stop());

/** The moments the host is handed from now on. */
function felt(): HapticKind[] {
  const kinds: HapticKind[] = [];
  stop = hapticsFrom((kind) => kinds.push(kind));
  return kinds;
}

describe("the host's trackpad feedback", () => {
  it("is nothing without a host that gives any", () => {
    expect(() => haptic("align")).not.toThrow();
  });

  it("reaches the host given, until it is taken back", () => {
    const kinds = felt();
    haptic("confirm");
    stop();
    haptic("confirm");
    expect(kinds).toEqual(["confirm"]);
  });

  it("never fails the action it comes from", () => {
    stop = hapticsFrom(() => {
      throw new Error("the window is gone");
    });
    expect(() => haptic("lift")).not.toThrow();
  });

  it("takes back only its own host: a later one stays", () => {
    const first = hapticsFrom(() => {});
    const kinds = felt();
    first();
    haptic("align");
    expect(kinds).toEqual(["align"]);
  });
});

describe("the Quality scale", () => {
  const LEVELS = ["low", "medium", "high", "xhigh", "max"];

  /** The scale as it stands, moved to each index in turn, as its slider reports them. */
  function slide(indexes: number[], from = "low") {
    let level = from;
    for (const index of indexes) moveScale(LEVELS, level, index, (next) => (level = next));
    return level;
  }

  it("gives one step for each stop a key moves it", () => {
    const kinds = felt();
    expect(slide([1, 2, 3])).toBe("xhigh");
    expect(kinds).toEqual(["align", "align", "align"]);
  });

  it("gives one step per stop when dragged, however many pixels the pointer moves", () => {
    const kinds = felt();
    // A 200 px track, the pointer moved a pixel at a time from end to end: the slider stands at
    // the stop nearest each pixel.
    const indexes = Array.from({ length: 201 }, (_, px) => Math.round((px / 200) * 4));
    expect(slide(indexes)).toBe("max");
    expect(kinds).toEqual(["align", "align", "align", "align"]);
  });

  it("gives nothing for the stop it stands at, or one past its ends", () => {
    const kinds = felt();
    expect(slide([0, 0, -1, 5], "low")).toBe("low");
    expect(kinds).toEqual([]);
  });
});

describe("a bot's row dragged in the sidebar", () => {
  it("lifts once, steps once at each place it passes, and returns once when let go in a new one", () => {
    const kinds = felt();
    const feel = dragFeel(2);
    // Pixels within its own place, then up past two places, held over each a while.
    for (const place of [2, 2, 2, 1, 1, 1, 0, 0]) feel.over(place);
    feel.settled();
    expect(kinds).toEqual(["lift", "align", "align", "return"]);
  });

  it("steps again on its way back to its own place, and gives no return when put back there", () => {
    const kinds = felt();
    const feel = dragFeel(1);
    for (const place of [1, 2, 3, 3, 2, 1, 1]) feel.over(place);
    // Let go where it began: nothing is moved, and the drag never settles it anywhere.
    expect(kinds).toEqual(["lift", "align", "align", "align", "align"]);
  });
});
