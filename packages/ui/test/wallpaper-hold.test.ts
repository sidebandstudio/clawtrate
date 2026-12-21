// The picture leaving the chat when the theme in use changes (wallpaper-hold.ts): held until the
// next is drawn, then faded; bounded in page time; one at a time; nothing left once it is over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUT } from "../src/appearance/layout.ts";
import {
  createHold,
  HOLD_BOUND_MS,
  type Held,
  type Still,
} from "../src/appearance/wallpaper-hold.ts";

function make() {
  let picture: Held | null = null;
  const hold = createHold((next) => {
    picture = next;
  });
  return { showing: () => picture, hold };
}
const scene: Still = { kind: "scene", canvas: {} as HTMLCanvasElement, tint: "40%", solid: true };

let reduce = false;
beforeEach(() => {
  vi.useFakeTimers();
  reduce = false;
  vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the picture leaving the chat", () => {
  it("#4073: a drawing lives through the fade and is released once on replacement or close", () => {
    const { hold } = make();
    const release = vi.fn();
    const picture = { css: "url(test)", keep: vi.fn(() => release) };
    const still: Still = {
      kind: "frame",
      picture,
      layout: DEFAULT_LAYOUT,
      look: undefined,
      step: "original",
      solid: false,
      ink: "#101112",
    };
    hold.leave(still);
    hold.arrived();
    expect(picture.keep).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    hold.leave(scene);
    expect(release).toHaveBeenCalledTimes(1);
    hold.leave(still);
    hold.dispose();
    hold.dispose();
    expect(picture.keep).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("#3586: is held until the next is drawn, then fades, and is gone when the fade ends", () => {
    const { showing, hold } = make();
    hold.leave(scene);
    expect(showing()).toEqual({ still: scene, fading: false });
    expect(hold.holding()).toBe(true);
    hold.arrived();
    expect(showing()).toEqual({ still: scene, fading: true });
    hold.ended();
    expect(showing()).toBeNull();
    expect(hold.holding()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it(`#3586: fades anyway after ${HOLD_BOUND_MS} ms of page time when the next never comes`, () => {
    const { showing, hold } = make();
    hold.leave(scene);
    vi.advanceTimersByTime(HOLD_BOUND_MS - 1);
    expect(showing()?.fading).toBe(false);
    vi.advanceTimersByTime(1);
    expect(showing()?.fading).toBe(true);
    // A fade whose end is never heard, as in a hidden window, is cleared all the same.
    vi.runAllTimers();
    expect(showing()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#3586: holds one picture at a time: a second leaving takes the place of the first", () => {
    const { showing, hold } = make();
    const second: Still = { kind: "photo", url: "still", strength: 0.8, solid: false };
    hold.leave(scene);
    hold.arrived();
    hold.leave(second);
    expect(showing()).toEqual({ still: second, fading: false });
    expect(vi.getTimerCount()).toBe(1);
    // The first fade's end comes late: it doesn't end the second, still held.
    hold.ended();
    expect(showing()?.still).toBe(second);
  });

  it("#3586: swaps straight under reduced motion, from the system or the app's own setting", () => {
    for (const how of ["system", "app"] as const) {
      reduce = how === "system";
      vi.stubGlobal("document", {
        documentElement: { dataset: how === "app" ? { motion: "reduce" } : {} },
      });
      const { showing, hold } = make();
      hold.leave(scene);
      expect(showing()?.still).toBe(scene);
      hold.arrived();
      expect(showing(), how).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("#3586: does nothing when nothing is held, and leaves no timer when the chat goes", () => {
    const { showing, hold } = make();
    hold.arrived();
    hold.ended();
    expect(showing()).toBeNull();
    hold.leave(scene);
    hold.dispose();
    expect(showing()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
