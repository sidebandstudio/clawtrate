// The keys that open the window's menu on Windows and Linux, as the window gets them before its
// page does: F10, and Alt pressed and let go alone.
import { describe, expect, it } from "vitest";
import { menuKeys, type WindowKey } from "../src/window-keys.ts";

const key = (
  type: "keyDown" | "keyUp",
  name: string,
  held: Partial<WindowKey> = {},
): WindowKey => ({
  type,
  key: name,
  isAutoRepeat: false,
  isComposing: false,
  shift: false,
  control: false,
  alt: name === "Alt" && type === "keyDown",
  meta: false,
  ...held,
});
const down = (name: string, held?: Partial<WindowKey>) => key("keyDown", name, held);
const up = (name: string, held?: Partial<WindowKey>) => key("keyUp", name, held);

/** Which of `keys`, given in order to one watch, open the menu. */
function opening(...keys: WindowKey[]): number[] {
  const watch = menuKeys();
  return keys.flatMap((each, index) => (watch.press(each) ? [index] : []));
}

describe("the window's menu keys", () => {
  it("F-523: F10 opens the window's menu as it goes down, once while held", () => {
    expect(opening(down("F10"), up("F10"))).toEqual([0]);
    expect(opening(down("F10"), down("F10", { isAutoRepeat: true }), up("F10"))).toEqual([0]);
  });

  it("F-523: Alt opens it as it's let go, when nothing was pressed while it was held", () => {
    expect(opening(down("Alt"), up("Alt"))).toEqual([1]);
    // Held long enough to repeat, it is still Alt alone.
    expect(opening(down("Alt"), down("Alt", { isAutoRepeat: true }), up("Alt"))).toEqual([2]);
    expect(opening(down("Alt"), up("Alt"), down("Alt"), up("Alt"))).toEqual([1, 3]);
  });

  it("F-523: an Alt shortcut, Alt+Space and Shift+F10 open nothing", () => {
    expect(
      opening(down("Alt"), down("k", { alt: true }), up("k", { alt: true }), up("Alt")),
    ).toEqual([]);
    // Alt+Space is the system menu's, which Windows opens itself.
    expect(
      opening(down("Alt"), down(" ", { alt: true }), up(" ", { alt: true }), up("Alt")),
    ).toEqual([]);
    expect(
      opening(down("Shift"), down("F10", { shift: true }), up("F10", { shift: true })),
    ).toEqual([]);
    expect(opening(down("Alt"), down("F10", { alt: true }), up("Alt"))).toEqual([]);
    // A key already held when Alt went down, let go under it.
    expect(opening(down("Alt"), up("Shift"), up("Alt"))).toEqual([]);
  });

  it("F-523: Control, Shift or the Windows key with it, and AltGr, open nothing", () => {
    expect(
      opening(down("Control"), down("Alt", { control: true }), up("Alt", { control: true })),
    ).toEqual([]);
    expect(opening(down("Alt"), down("Control", { alt: true }), up("Control"), up("Alt"))).toEqual(
      [],
    );
    expect(
      opening(down("Shift"), down("Alt", { shift: true }), up("Alt", { shift: true })),
    ).toEqual([]);
    expect(opening(down("Alt", { meta: true }), up("Alt", { meta: true }))).toEqual([]);
    expect(opening(down("F10", { control: true }), down("F10", { meta: true }))).toEqual([]);
    // AltGr: Windows sends Control first, then the right Alt as AltGraph.
    const altGr = { control: true, alt: true };
    expect(
      opening(down("Control"), down("AltGraph", altGr), up("AltGraph", altGr), up("Control")),
    ).toEqual([]);
  });

  it("#6985: AltGr on Linux, which comes alone as AltGraph, opens nothing", () => {
    expect(opening(down("AltGraph"), up("AltGraph"))).toEqual([]);
    // Pressed while Alt is held, it is not Alt alone.
    expect(
      opening(down("Alt"), down("AltGraph", { alt: true }), up("AltGraph"), up("Alt")),
    ).toEqual([]);
  });

  it("#312: composing text keeps F10 and an Alt release out of the Windows menu", () => {
    expect(opening(down("F10", { isComposing: true }))).toEqual([]);
    expect(opening(down("Alt"), up("Alt", { isComposing: true }))).toEqual([]);
    expect(
      opening(down("Alt"), down("Alt", { isAutoRepeat: true, isComposing: true }), up("Alt")),
    ).toEqual([]);
    expect(opening(down("Alt"), up("Alt", { control: true }))).toEqual([]);
  });

  it("F-523: an Alt held while composing text, or forgotten by a press or lost focus, opens nothing", () => {
    expect(opening(down("Alt", { isComposing: true }), up("Alt"))).toEqual([]);
    const watch = menuKeys();
    expect(watch.press(down("Alt"))).toBe(false);
    watch.forget();
    expect(watch.press(up("Alt"))).toBe(false);
    // And the next Alt alone opens it again.
    expect(watch.press(down("Alt"))).toBe(false);
    expect(watch.press(up("Alt"))).toBe(true);
  });
});
