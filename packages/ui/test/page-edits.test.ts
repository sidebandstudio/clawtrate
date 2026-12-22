// Edits marked on an interactive page (page-edits.ts): kept per version and counted, sent as one
// message of the person's own words, and what became of it read from the record: the revision
// that names the version, or the bot's reply ending with none.
import type { ChatFile, TranscriptItem } from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return import("../src/work/page-edits.ts");
};

const page = (artifactId: string, updates?: string): ChatFile => ({
  artifactId,
  name: "Budget.html",
  mimeType: "application/vnd.clawtrate.page",
  sizeBytes: 10,
  ...(updates === undefined ? {} : { updates }),
});
const item = (role: TranscriptItem["role"], files?: ChatFile[]): TranscriptItem => ({
  id: Math.random().toString(36),
  role,
  timestamp: null,
  blocks: [],
  model: null,
  ...(files ? { files } : {}),
});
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

  it("#3866 drops no version's edits, however many versions have some or are being revised", () => {
    const versions = Array.from({ length: 40 }, (_, n) => `v${n}`);
    for (const version of versions) edits.addEdit(version, heading, `On ${version}`);
    expect(versions.map((version) => edits.editsOf(version).map((edit) => edit.text))).toEqual(
      versions.map((version) => [`On ${version}`]),
    );
    for (const version of versions)
      edits.startEditRun(version, { version, count: 1, after: 0, ran: false });
    expect(versions.filter((version) => edits.editRunOf(version) === null)).toEqual([]);
  });

  it("#3866 a note being written stays when another part is picked, and an empty one moves", () => {
    edits.pickPart("v1", heading);
    edits.pickPart("v1", figure);
    expect(edits.draftOf("v1")?.part.id).toBe(figure.id);
    edits.writeDraft("v1", "Count the seedlings");
    edits.pickPart("v1", heading);
    expect(edits.draftOf("v1")).toEqual({
      part: { ...figure, label: "$190 Spent Tools and soil" },
      text: "Count the seedlings",
    });
    // Another version has a field of its own.
    expect(edits.draftOf("v2")).toBeNull();
    edits.dropEmptyDraft("v1");
    edits.clearEdits("v1");
    expect(edits.draftOf("v1")?.text).toBe("Count the seedlings");
    edits.addDraft("v1");
    expect(edits.draftOf("v1")).toBeNull();
    expect(edits.editsOf("v1").map((edit) => edit.text)).toEqual(["Count the seedlings"]);
    edits.pickPart("v1", heading);
    edits.writeDraft("v1", "  ");
    edits.dropEmptyDraft("v1");
    expect(edits.draftOf("v1")).toBeNull();
  });

  it("#3866 a note the full list refuses keeps its field and its words, and a full page opens none", () => {
    for (let n = 1; n < edits.MAX_PAGE_EDITS; n++) edits.addEdit("v1", heading, `Edit ${n}`);
    edits.pickPart("v1", figure);
    edits.writeDraft("v1", "One more");
    edits.addEdit("v1", heading, "The last there is room for");
    edits.addDraft("v1");
    expect(edits.editsOf("v1")).toHaveLength(edits.MAX_PAGE_EDITS);
    expect(edits.draftOf("v1")?.text).toBe("One more");
    edits.removeEdit("v1", 0);
    edits.addDraft("v1");
    expect(edits.editsOf("v1").at(-1)?.text).toBe("One more");
    expect(edits.draftOf("v1")).toBeNull();
    edits.pickPart("v1", figure);
    expect(edits.draftOf("v1")).toBeNull();
  });

  it("#3866 names a part by its kind and its words on one line, cut short", () => {
    expect(edits.partName({ ...figure, label: edits.partLabel(figure.label) })).toBe(
      "The figure “$190 Spent Tools and soil”",
    );
    expect(edits.partName({ id: 1, kind: "row", label: "" })).toBe("The row");
    expect(edits.partLabel("x".repeat(200))).toHaveLength(edits.MAX_PART_LABEL_CHARS);
    expect(edits.partLabel("x".repeat(200)).endsWith("…")).toBe(true);
  });

  it("#3866 sends one message of the person's own words: the page, then each part and its edit", () => {
    expect(
      edits.editRequest("Garden club budget", [
        { part: heading, text: "Call it “Can we buy seedlings?”" },
        {
          part: { ...figure, label: edits.partLabel(figure.label) },
          text: "Count $25 of seedlings.",
        },
      ]),
    ).toBe(
      [
        "Revise “Garden club budget” with these 2 edits:",
        "1. The heading “Garden club budget”: Call it “Can we buy seedlings?”",
        "2. The figure “$190 Spent Tools and soil”: Count $25 of seedlings.",
      ].join("\n"),
    );
    expect(edits.editRequest("B", [{ part: heading, text: " x " }])).toBe(
      "Revise “B” with this edit:\n1. The heading “Garden club budget”: x",
    );
  });

  it("#3866 follows a page's versions by the page each revises", () => {
    const files = [page("a"), page("b"), page("a2", "a"), page("a3", "a2"), page("c", "gone")];
    expect(edits.firstVersion(files, "a3")).toBe("a");
    expect(edits.firstVersion(files, "b")).toBe("b");
    // One whose earlier page this conversation hasn't loaded starts its own line.
    expect(edits.firstVersion(files, "c")).toBe("c");
    expect(edits.versionsOf(files, "a").map((file) => file.artifactId)).toEqual(["a", "a2", "a3"]);
  });

  it("#3866 a request is applied by the revision that names its version, and left by a reply with none", () => {
    const before = [item("assistant", [page("a")])];
    edits.startEditRun("a", { version: "a", count: 2, after: before.length, ran: false });
    edits.settleEditRun("a", before, false);
    expect(edits.editRunOf("a")).not.toBeNull();
    const asked = [...before, item("user")];
    edits.settleEditRun("a", asked, true);
    edits.settleEditRun("a", [...asked, item("assistant", [page("a2", "a")])], false);
    expect(edits.editRunOf("a")).toBeNull();
    expect(edits.editOutcomeOf("a")).toEqual({ kind: "applied", count: 2, from: "a" });

    edits.startEditRun("a", { version: "a2", count: 1, after: 3, ran: false });
    const later = [...asked, item("assistant", [page("a2", "a")]), item("user")];
    edits.settleEditRun("a", later, true);
    // A page that revises another version applies nothing.
    edits.settleEditRun("a", [...later, item("assistant", [page("x", "b")])], false);
    expect(edits.editOutcomeOf("a")).toEqual({ kind: "no-page", count: 1, from: "a2" });
  });

  it("#3866 a revision is said to be in place only once it starts, and one that doesn't is never drawn again", () => {
    expect(edits.versionStarted("a2")).toBe(false);
    edits.startVersion("a2");
    expect(edits.versionStarted("a2")).toBe(true);
    edits.startEditRun("a", { version: "a2", count: 1, after: 0, ran: false });
    edits.settleEditRun("a", [item("assistant", [page("a3", "a2")])], false);
    edits.failVersion("a3", "a");
    expect(edits.versionFailed("a3")).toBe(true);
    expect(edits.versionStarted("a3")).toBe(false);
    expect(edits.editOutcomeOf("a")).toEqual({ kind: "not-started", count: 1, from: "a2" });
    // One that has started stays when a restart fails, with the edits marked on it.
    edits.failVersion("a2", "a");
    expect(edits.versionFailed("a2")).toBe(false);
  });

  it("#3866 a request that didn't go waits for nothing", () => {
    edits.startEditRun("a", { version: "a", count: 1, after: 0, ran: false });
    edits.dropEditRun("a");
    expect(edits.editRunOf("a")).toBeNull();
    expect(edits.editOutcomeOf("a")).toBeNull();
  });
});
