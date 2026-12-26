// The cleaning of a bot's page's styles (`cleanStyle` in work/page.ts): one pass, each
// character looked at once, within a work budget. The work is counted, not timed.
import { MAX_DRAWN_PAGE_BYTES, MAX_PAGE_CLEAN_WORK } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { cleanStyle } from "../src/work/page.ts";

/** Clean `css` with the whole budget, and say how much work it took. */
function clean(css: string): { out: string; work: number } {
  const meter = { left: MAX_PAGE_CLEAN_WORK };
  const out = cleanStyle(css, meter);
  return { out, work: MAX_PAGE_CLEAN_WORK - meter.left };
}

describe("a page's styles, cleaned", () => {
  it("keep embedded images and local SVG paints, and lose imports and outside addresses", () => {
    expect(
      clean(
        `@import url(https://outside.example/a.css); p { background: url('https://outside.example/b.png') } i { background: URL( "data:image/png;base64,AA==" ) }`,
      ).out,
    ).toBe(`  p { background: none } i { background: URL( "data:image/png;base64,AA==" ) }`);
    const paint = "path { fill: url(#sun); clip-path: url('#ridge') }";
    expect(clean(paint).out).toBe(paint);
    expect(clean("a { b: url(relative.png) }").out).toBe("a { b: none }");
    // An address that never closes takes the rest of the style with it.
    expect(clean("a { b: url(https://outside.example/c.png; } p { color: red }").out).toBe(
      "a { b: none",
    );
  });

  it("#1417: an import or an address named in a comment leaves the rules after it, and nothing outside comes through", () => {
    const rules = " p { color: red } i { color: blue }";
    expect(clean(`/* was: @import "a.css" */${rules}`).out).toBe(`/* was:  */${rules}`);
    expect(clean(`/* @import "a.css"; then more */${rules}`).out).toBe(`/*   then more */${rules}`);
    expect(clean(`/* url(a.png */${rules}`).out).toBe(`/* none*/${rules}`);
    expect(clean(`/*/ @import x */${rules}`).out).toBe(`/*/  */${rules}`);
    // After the comment, and where its marks are a string's, both are taken out as ever.
    for (const css of [
      `/* a */ @import "https://outside.example/a.css"; p { color: red }`,
      `/* a */ p { background: url(https://outside.example/a.png) }`,
      `p { content: "/*" } @import "https://outside.example/a.css"; i { content: "*/" }`,
      `p { content: "/*"; background: url(https://outside.example/*/a.png) }`,
      `p { background: url(/*https://outside.example/a.png*/) }`,
    ])
      expect(clean(css).out).not.toMatch(/@import|url\(|outside/);
  });

  it("an import is taken out of a page's styles wherever it stands", () => {
    for (const css of [
      `@im@import x;port "https://outside.example/a.css"; p { color: red }`,
      `@@import x;import "https://outside.example/a.css"; p { color: red }`,
      `@im/* */@import x;port "https://outside.example/a.css"; p { color: red }`,
    ]) {
      const { out } = clean(css);
      expect(out).not.toMatch(/@import/i);
      expect(out).toContain("p { color: red }");
    }
  });

  it("look at each character of a malformed style of the size limit once", () => {
    const size = MAX_DRAWN_PAGE_BYTES;
    for (const css of [
      // Many openings, none closed: the first takes the rest.
      "url(".repeat(size / 4),
      // Many closed ones, each an outside address.
      "url(x)".repeat(Math.floor(size / 6)),
      // Imports with no end.
      "@import ".repeat(Math.floor(size / 8)),
      // Comments that open and never close, and an import in each.
      "/*@import ".repeat(Math.floor(size / 10)),
      // Words that start like an address and aren't one.
      "ur".repeat(size / 2),
    ]) {
      const { work } = clean(css);
      expect(work).toBeLessThanOrEqual(css.length + 8);
      expect(work).toBeLessThan(MAX_PAGE_CLEAN_WORK);
    }
  });

  it("stop once the budget is spent", () => {
    const meter = { left: 100 };
    expect(() => cleanStyle("p { color: red } ".repeat(20), meter)).toThrow();
    expect(meter.left).toBeLessThan(0);
  });
});
