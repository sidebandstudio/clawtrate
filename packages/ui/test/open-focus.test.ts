// Where focus goes when a file opens in the Library: its preview once drawn, Back when it ends with
// nothing to show, nothing yet while it loads; and never away from where a person moved it.

import { describe, expect, it } from "vitest";
import {
  BACK,
  LOADING,
  lostWith,
  mayMoveFocus,
  openedFocus,
  PREVIEW,
} from "../src/work/open-focus.ts";

/** A level's root holding the parts named, each a stand-in element. */
function root(parts: string[]) {
  const found = new Map(parts.map((part) => [part, { part } as unknown as HTMLElement]));
  return {
    found,
    querySelector: <E extends Element>(selectors: string) =>
      (found.get(selectors) ?? null) as E | null,
  };
}

const element = (tagName: string) => ({ tagName }) as Element;

describe("an opened file's focus", () => {
  it("goes to its preview once drawn, even with Back there and a loading mark left", () => {
    const opened = root([PREVIEW, BACK, LOADING]);
    expect(openedFocus(opened)).toBe(opened.found.get(PREVIEW));
  });

  it("waits while the file loads", () => {
    expect(openedFocus(root([LOADING, BACK]))).toBeUndefined();
  });

  it("goes to Back when the file has loaded with nothing to show", () => {
    const failed = root([BACK]);
    expect(openedFocus(failed)).toBe(failed.found.get(BACK));
    expect(openedFocus(root([]))).toBeNull();
  });

  it("names the preview by the region both readers draw, and never the file's heading", () => {
    expect(PREVIEW).toBe(".reader-body");
    for (const selector of [PREVIEW, BACK, LOADING]) expect(selector).not.toMatch(/h3|heading/);
  });
});

describe("moving focus for an open", () => {
  const opener = element("BUTTON");
  const holder = element("DIV");
  const close = element("BUTTON");
  const back = element("BUTTON");
  const pane = { contains: (node: Node | null) => [close, back].includes(node as never) };
  const opened = (pressed: boolean) => ({ atOpen: opener, holder, pane, pressed });

  it("moves it when nothing has it, or it is still where the open left it, pressed or not", () => {
    for (const pressed of [false, true]) {
      expect(mayMoveFocus(null, opened(pressed))).toBe(true);
      expect(mayMoveFocus(element("BODY"), opened(pressed))).toBe(true);
      expect(mayMoveFocus(opener, opened(pressed))).toBe(true);
      expect(mayMoveFocus(holder, opened(pressed))).toBe(true);
    }
  });

  it("moves it from the Work pane's own Close, which the pane hands it to as it opens, before any press", () => {
    expect(mayMoveFocus(close, opened(false))).toBe(true);
  });

  it("leaves it where the person put it after a press, in the Work pane too", () => {
    expect(mayMoveFocus(back, opened(true))).toBe(false);
    expect(mayMoveFocus(close, opened(true))).toBe(false);
  });

  it("leaves it anywhere outside the Work pane, pressed or not", () => {
    expect(mayMoveFocus(element("INPUT"), opened(false))).toBe(false);
    expect(mayMoveFocus(element("INPUT"), { ...opened(false), pane: null })).toBe(false);
  });
});

describe("a preview that goes while it has focus", () => {
  const preview = element("DIV");

  it("lost focus with it when it was the last to take focus and nothing has focus now", () => {
    expect(lostWith(preview, preview, null)).toBe(true);
    expect(lostWith(preview, preview, element("BODY"))).toBe(true);
  });

  it("took none with it when focus was put elsewhere since, or something has focus now", () => {
    const tab = element("BUTTON");
    expect(lostWith(preview, tab, element("BODY"))).toBe(false);
    expect(lostWith(preview, preview, tab)).toBe(false);
  });
});
