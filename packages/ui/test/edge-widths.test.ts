// The shell's widths and their edges (#792, #1370): what a drag writes is what the stylesheet
// reads, for every edge, so a column follows the pointer while the drag is held.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EDGE_WIDTHS } from "../src/RailEdge.tsx";

const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");

describe("#1370: a drag's width is the one the stylesheet reads", () => {
  it("#1370: each edge's live width is read over its kept one, and no other live width is read", () => {
    const read = new Set([...css.matchAll(/var\((--[\w-]+-live)\b/g)].map((match) => match[1]));
    for (const { kept, live } of Object.values(EDGE_WIDTHS)) {
      expect(css).toContain(`var(${live}, var(${kept}))`);
      read.delete(live);
    }
    expect([...read]).toEqual([]);
  });
});

it("the shell lays out notices without watching the reader's descendants", () => {
  // A relational selector on the shell makes even a phone-only notice slow down
  // desktop PDF Find as it draws text and asks for each span's computed style.
  expect(css).not.toMatch(/\.shell:has\(/);
});
