// The reading view's bar (a handed-over file in the whole window, F-307): its title pill's menu,
// and its keys. The view itself is checked in visual/reading-view.visual.spec.ts.
import { describe, expect, it } from "vitest";
import { pillMenu, selectAllKey, stepKey } from "../src/work/ReadingBar.tsx";
import { pagedText } from "../src/work/reading-ask.ts";
import { shortcutKeys } from "../src/shortcut-keys.ts";

const facts: Array<[string, string]> = [
  ["Name", "reviews-draft.pdf"],
  ["Type", "PDF"],
  ["Size", "861 B"],
];
const labels = (entries: ReturnType<typeof pillMenu>) =>
  entries.map((entry) => ("label" in entry ? entry.label : "title" in entry ? entry.title : ""));

describe("F-307: the reading view's title pill", () => {
  it("opens the file's facts, Show in chat, and the previous and next file with their keys", () => {
    const place = { at: 1, count: 3, previous: null, next: null };
    const entries = pillMenu({
      title: "reviews-draft.pdf",
      facts,
      onShowInChat: () => {},
      steps: { place, onStep: () => {} },
    });
    expect(labels(entries)).toEqual([
      "reviews-draft.pdf",
      "Show in chat",
      "Previous file",
      "Next file",
    ]);
    // The facts once: the title names it, so its name isn't a line again.
    expect(entries[0]).toMatchObject({ kind: "head", lines: ["Type: PDF", "Size: 861 B"] });
    expect(entries.slice(2).map((entry) => ("hint" in entry ? entry.hint : null))).toEqual([
      shortcutKeys("⌥⌘←"),
      shortcutKeys("⌥⌘→"),
    ]);
  });

  it("leaves the steps out with a single file: two entries", () => {
    const entries = pillMenu({
      title: "notes.pdf",
      facts,
      onShowInChat: () => {},
      steps: null,
    });
    expect(labels(entries)).toEqual(["notes.pdf", "Show in chat"]);
  });

  it("steps with ⌥⌘← and ⌥⌘→ only, and takes ⌘A as select-all", () => {
    const key = (key: string, more: Partial<KeyboardEvent> = {}) => ({
      key,
      altKey: true,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      ...more,
    });
    expect(stepKey(key("ArrowLeft"))).toBe("previous");
    expect(stepKey(key("ArrowRight"))).toBe("next");
    expect(stepKey(key("ArrowRight", { altKey: false }))).toBeNull();
    expect(stepKey(key("ArrowUp"))).toBeNull();
    expect(selectAllKey({ key: "a", metaKey: true, ctrlKey: false, altKey: false })).toBe(true);
    expect(selectAllKey({ key: "a", metaKey: false, ctrlKey: false, altKey: false })).toBe(false);
  });
});

describe("the page's line in a question about a file (F-307)", () => {
  it("goes first in plain words", () => {
    expect(pagedText("What changed?", "Page 3", null)).toBe("Page 3\n\nWhat changed?");
  });

  it("goes after a skill named first, which stays alone on its line, as quotes do", () => {
    expect(pagedText("/weather Boston", "Page 3", { line: "/weather Boston", kind: "skill" })).toBe(
      "/weather Boston\n\nPage 3",
    );
    expect(
      pagedText("/skill s_tide summarise it", "Page 3", {
        line: "/skill s_tide",
        kind: "your-skill",
      }),
    ).toBe("/skill s_tide\n\nPage 3\n\nsummarise it");
    expect(pagedText("/odd one", "Page 3", { line: "/odd one", kind: "unknown" })).toBe(
      "/odd one\n\nPage 3",
    );
  });

  it("#8470: goes between a skill and pasted code, which keeps its indent", () => {
    const lead = { line: "/check", kind: "skill" };
    const code = "    if ready:\n        run()";
    expect(pagedText(`/check\n${code}`, "Page 3", lead)).toBe(`/check\n\nPage 3\n\n${code}`);
    expect(pagedText("/check if ready:\n    run()", "Page 3", lead)).toBe(
      "/check\n\nPage 3\n\nif ready:\n    run()",
    );
  });

  it("is left out with one of the gateway's own commands, which reads only its first line", () => {
    expect(pagedText("/status", "Page 3", { line: "/status", kind: "command" })).toBe("/status");
  });
});
