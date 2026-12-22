// The desktop's Raw says what the gateway cut, under the error as under the result, and under a
// result from history that no engine step holds (conversation.md, section 9), and names each
// Copy button in its label's own words (#4162). Every text is invented.

import type { ActionCall } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rawContentOf } from "../src/actions/raw-content.ts";
import { RawView } from "../src/cards/parts.tsx";
import type { RawContent } from "../src/cards/raw.ts";

const call = (more: Partial<ActionCall> = {}): ActionCall => ({
  id: "c1",
  name: "read",
  args: { path: "logs/a.log" },
  status: "returned",
  isError: false,
  text: "rotated at noon",
  details: null,
  commandBearing: false,
  startedAt: 1_000,
  endedAt: 1_600,
  fromHistory: true,
  ...more,
});
/** Raw of a call with no engine step: only the history row. */
const fromHistory = (more: Partial<ActionCall>) =>
  rawContentOf(call(more), {
    sessionKey: "agent:otto:logs",
    stepOf: () => undefined,
    rawState: () => {
      throw new Error("A call with no step has no read.");
    },
  }).content;
const cutNotes = (raw: RawContent) =>
  renderToStaticMarkup(createElement(RawView, { raw })).split('class="code-truncated"').length - 1;

describe("Raw on the desktop", () => {
  it("says an error the gateway cut was cut, as it says of a result", () => {
    expect(cutNotes({ state: "loaded", error: "No such file", truncated: true, ids: [] })).toBe(1);
    expect(cutNotes({ state: "loaded", error: "No such file", ids: [] })).toBe(0);
  });

  it("says a result from history with no engine step was cut, when the gateway cut it", () => {
    expect(cutNotes(fromHistory({ cut: true }))).toBe(1);
    expect(cutNotes(fromHistory({ cut: true, isError: true }))).toBe(1);
    expect(cutNotes(fromHistory({}))).toBe(0);
  });

  it("#4345: writes each character that would not show as its code", () => {
    const hidden = "a\u202Eb\u200Bc";
    const codes = "a[U+202E]b[U+200B]c";
    const drawn = (raw: Omit<Extract<RawContent, { state: "loaded" }>, "state" | "ids">) =>
      renderToStaticMarkup(
        createElement(RawView, {
          raw: { state: "loaded", ids: [{ label: "Run", value: hidden }], ...raw },
        }),
      );
    for (const markup of [
      drawn({ tool: hidden, args: { [hidden]: hidden }, result: hidden }),
      drawn({ args: hidden, error: hidden }),
      drawn({ events: [["The request record", { text: hidden }]] }),
    ]) {
      expect(markup).not.toMatch(/[\u202E\u200B]/u);
      expect(markup.split(codes).length - 1).toBeGreaterThan(1);
    }
    // A joined emoji shows as it is.
    expect(drawn({ result: "\u{1F469}\u200D\u{1F33E}" })).toContain("\u{1F469}\u200D\u{1F33E}");
  });

  it("names a Copy button in its label's words, keeping the computer's name as written", () => {
    const markup = renderToStaticMarkup(
      createElement(RawView, {
        raw: {
          state: "loaded",
          events: [["The request record, as this Mac sent it", { id: "apr_1" }]],
          ids: [{ label: "Approval", value: "apr_1" }],
        },
      }),
    );
    expect(markup).toContain('aria-label="Copy the request record, as this Mac sent it"');
    expect(markup).toContain('aria-label="Copy approval id"');
  });
});
