// The picture leaving the chat when the theme in use changes (wallpaper-hold.ts): held until the
// next is drawn, then faded; bounded in page time; one at a time; nothing left once it is over.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHold, HOLD_BOUND_MS } from "../src/appearance/wallpaper-hold.ts";

/** The holder as the hold uses it: its children, marks and style. */
function holder() {
  const children: object[] = [];
  const style = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  return {
    children,
    style,
    dataset,
    get firstChild() {
      return children[0] ?? null;
    },
    append: (child: object) => void children.push(child),
    replaceChildren: () => void children.splice(0),
    removeAttribute: (name: string) => name === "style" && style.clear(),
    styleOf: { setProperty: (name: string, value: string) => void style.set(name, value) },
  };
}
const make = () => {
  const element = holder();
  const node = { ...element, style: element.styleOf } as unknown as HTMLElement;
  // The getters and arrays stay the element's own.
  Object.defineProperty(node, "firstChild", { get: () => element.firstChild });
  return { element, hold: createHold(() => node) };
};
const still = () => ({}) as HTMLElement;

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
  it("#3586: is held until the next is drawn, then fades, and is gone when the fade ends", () => {
    const { element, hold } = make();
    hold.leave(still(), "scene", { "--scene-tint": "40%" });
    expect(element.children).toHaveLength(1);
    expect(element.dataset).toEqual({ kind: "scene" });
    expect(element.style.get("--scene-tint")).toBe("40%");
    expect(hold.holding()).toBe(true);
    hold.arrived();
    expect(element.dataset.fading).toBe("");
    // Still there while it fades.
    expect(element.children).toHaveLength(1);
    hold.ended();
    expect(element.children).toHaveLength(0);
    expect(element.dataset).toEqual({});
    expect(element.style.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it(`#3586: fades anyway after ${HOLD_BOUND_MS} ms of page time when the next never comes`, () => {
    const { element, hold } = make();
    hold.leave(still(), "scene", {});
    vi.advanceTimersByTime(HOLD_BOUND_MS - 1);
    expect(element.dataset.fading).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(element.dataset.fading).toBe("");
    // A fade whose end is never heard, as in a hidden window, is cleared all the same.
    vi.runAllTimers();
    expect(element.children).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#3586: holds one picture at a time: a second leaving takes the place of the first", () => {
    const { element, hold } = make();
    const first = still();
    const second = still();
    hold.leave(first, "scene", {});
    hold.arrived();
    hold.leave(second, "photo", { "--picture-strength": "0.8" });
    expect(element.children).toEqual([second]);
    expect(element.dataset).toEqual({ kind: "photo" });
    expect(vi.getTimerCount()).toBe(1);
    // The first fade's end comes late: it doesn't end the second, still held.
    hold.ended();
    expect(element.children).toEqual([second]);
  });

  it("#3586: swaps straight under reduced motion, from the system or the app's own setting", () => {
    for (const how of ["system", "app"] as const) {
      reduce = how === "system";
      vi.stubGlobal("document", {
        documentElement: { dataset: how === "app" ? { motion: "reduce" } : {} },
      });
      const { element, hold } = make();
      hold.leave(still(), "scene", {});
      expect(element.children).toHaveLength(1);
      hold.arrived();
      expect(element.children, how).toHaveLength(0);
      expect(element.dataset.fading).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("#3586: does nothing when nothing is held, and leaves no timer when the chat goes", () => {
    const { element, hold } = make();
    hold.arrived();
    hold.ended();
    expect(element.children).toHaveLength(0);
    hold.leave(still(), "scene", {});
    hold.dispose();
    expect(element.children).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
