// Where focus goes when a file opens in the Library: its preview once drawn, Back when it ends with
// nothing to show, nothing yet while it loads; and never away from where a person moved it.

import { describe, expect, it } from "vitest";
import { BACK, LOADING, mayMoveFocus, openedFocus, PREVIEW } from "../src/work/open-focus.ts";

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

  it("moves it when nothing has it, or it is still where it was as the file opened", () => {
    expect(mayMoveFocus(null, opener)).toBe(true);
    expect(mayMoveFocus(element("BODY"), opener)).toBe(true);
    expect(mayMoveFocus(opener, opener)).toBe(true);
  });

  it("moves it from the Work pane's own controls, which the pane focuses as it opens", () => {
    const close = element("BUTTON");
    const pane = { contains: (node: Node | null) => node === (close as unknown as Node) };
    expect(mayMoveFocus(close, opener, pane)).toBe(true);
    expect(mayMoveFocus(element("INPUT"), opener, pane)).toBe(false);
  });

  it("leaves it where a person moved it meanwhile", () => {
    expect(mayMoveFocus(element("INPUT"), opener)).toBe(false);
    expect(mayMoveFocus(element("BUTTON"), null)).toBe(false);
  });
});
