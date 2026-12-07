// The reading view's bar (a handed-over file in the whole window, F-307): its title pill's menu,
// and its keys. The view itself is checked in visual/reading-view.visual.spec.ts.
import { describe, expect, it } from "vitest";
import { pillMenu, selectAllKey, stepKey } from "../src/work/ReadingBar.tsx";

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
      "⌥⌘←",
      "⌥⌘→",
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
