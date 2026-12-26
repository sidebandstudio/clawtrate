// A held key's repeats press nothing (#5578): which keydowns are stopped before the browser makes a
// press of them, and that nothing is kept from one key to the next. visual/held-key-approvals.visual.spec.ts
// has a real browser hold the keys on the cards.
import { describe, expect, it } from "vitest";
import { ignoreHeldKeys, pressesAgain } from "../src/held-keys.ts";

/** A stand-in for the element with the keyboard, which `matches` a list that names it. */
const on = (tag: string, type?: string) =>
  ({
    matches: (selector: string) =>
      selector.includes(`[type='${type}']`) || selector.split(", ").some((each) => each === tag),
  }) as unknown as EventTarget;
const key = (key: string, target: EventTarget | null, change: Partial<KeyboardEvent> = {}) =>
  ({ key, target, repeat: true, isComposing: false, keyCode: 0, ...change }) as KeyboardEvent;

describe("a key that is held down", () => {
  it("#5578: presses no button, fold or choice again by Enter or Space", () => {
    for (const each of [on("button"), on("summary"), on("input", "checkbox"), on("input", "radio")])
      for (const held of ["Enter", " "]) expect(pressesAgain(key(held, each)), held).toBe(true);
  });

  it("#5578: with Cmd or Ctrl down too, presses no button again", () => {
    for (const command of [{ metaKey: true }, { ctrlKey: true }])
      expect(pressesAgain(key("Enter", on("button"), command))).toBe(true);
  });

  it("#5578: goes on typing: spaces in a field, lines in a text area, and any other key on a button", () => {
    expect(pressesAgain(key(" ", on("input", "text")))).toBe(false);
    for (const typed of ["Enter", " ", "a"])
      expect(pressesAgain(key(typed, on("textarea")))).toBe(false);
    for (const other of ["ArrowDown", "Tab", "Escape"])
      expect(pressesAgain(key(other, on("button")))).toBe(false);
  });

  it("#5578: sends no form again from one of its fields", () => {
    expect(pressesAgain(key("Enter", on("input", "text")))).toBe(true);
  });

  it("#5578: leaves an input method its own keys, and a key with nothing under it alone", () => {
    expect(pressesAgain(key("Enter", on("input", "text"), { isComposing: true }))).toBe(false);
    expect(pressesAgain(key("Enter", on("input", "text"), { keyCode: 229 }))).toBe(false);
    expect(pressesAgain(key("Enter", null))).toBe(false);
  });

  it("#5578: a new press goes through right after its repeats, with no release seen", () => {
    const page = new EventTarget();
    const stop = ignoreHeldKeys(page as Window);
    const press = (repeat: boolean) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), {
        ...{ key: "Enter", repeat, isComposing: false, keyCode: 13 },
      });
      Object.defineProperty(event, "target", { value: on("button") });
      page.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([press(false), press(true), press(true), press(false)]).toEqual([
      false,
      true,
      true,
      false,
    ]);
    stop();
    expect(press(true)).toBe(false);
  });
});
