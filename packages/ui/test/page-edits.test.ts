// Edits marked on an interactive page (page-edits.ts): kept per version and counted, each part
// named by its kind and words, and "Mark an edit" off until a build for checks turns it on.
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return import("../src/work/page-edits.ts");
};

const heading = { id: 3, kind: "heading" as const, label: "Garden club budget" };
const figure = { id: 9, kind: "figure" as const, label: "$190\n  Spent  Tools and soil" };

let edits: Awaited<ReturnType<typeof load>>;
beforeEach(async () => {
  edits = await load();
});

describe("page edits", () => {
  it("#3866 keeps each version's edits apart, counts them, and takes one away or all", () => {
    expect(edits.addEdit("v1", heading, "  Call it “Can we buy seedlings?”  ")).toBe(true);
    expect(edits.addEdit("v1", figure, "Count $25 of seedlings.")).toBe(true);
    expect(edits.addEdit("v1", figure, "   ")).toBe(false);
    expect(edits.editsOf("v2")).toEqual([]);
    expect(edits.editsOf("v1")).toEqual([
      { part: heading, text: "Call it “Can we buy seedlings?”" },
      { part: { ...figure, label: "$190 Spent Tools and soil" }, text: "Count $25 of seedlings." },
    ]);
    edits.removeEdit("v1", 0);
    expect(edits.editsOf("v1").map((edit) => edit.part.id)).toEqual([9]);
    edits.clearEdits("v1");
    expect(edits.editsOf("v1")).toEqual([]);
    for (let n = 0; n < edits.MAX_PAGE_EDITS; n++) edits.addEdit("v3", heading, `Edit ${n}`);
    expect(edits.addEdit("v3", heading, "One more")).toBe(false);
  });

  it("#3866 names a part by its kind and its words on one line, cut short", () => {
    expect(edits.partName({ ...figure, label: edits.partLabel(figure.label) })).toBe(
      "The figure “$190 Spent Tools and soil”",
    );
    expect(edits.partName({ id: 1, kind: "row", label: "" })).toBe("The row");
    expect(edits.partLabel("x".repeat(200))).toHaveLength(edits.MAX_PART_LABEL_CHARS);
    expect(edits.partLabel("x".repeat(200)).endsWith("…")).toBe(true);
  });

  it("#3866 Mark an edit stays off until a build for checks turns it on", () => {
    expect(edits.MARK_EDITS).toBe(false);
    expect(edits.markEditsShown()).toBe(false);
    edits.markEditsForChecks();
    expect(edits.markEditsShown()).toBe(true);
  });
});
