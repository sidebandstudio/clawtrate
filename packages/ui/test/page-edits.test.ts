// Edits marked on an interactive page (page-edits.ts): kept for the page on all its versions and
// counted, sent as one message of the person's own words, and what became of it read from the
// record: a page that answers it, or the bot's turn ending with none.
import type { ChatFile, OutgoingMessage, Run, TranscriptItem } from "@clawtrate/core";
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
const item = (
  role: TranscriptItem["role"],
  files?: ChatFile[],
  more: Partial<TranscriptItem> = {},
): TranscriptItem => ({
  id: Math.random().toString(36),
  role,
  timestamp: null,
  blocks: [],
  model: null,
  ...(files ? { files } : {}),
  ...more,
});
/** The conversation as the app holds it: what is in it, what waits, and each turn by its message. */
const talk = (
  items: TranscriptItem[],
  turns: Record<string, "running" | "completed" | "stopped"> = {},
  outbox: string[] = [],
  hasMore = false,
) => ({
  status: "ready" as const,
  items,
  hasMore,
  outbox: outbox.map((id) => ({ id, text: "Revise it" }) as OutgoingMessage),
  runs: Object.entries(turns).map(
    ([message, state]) => ({ id: `turn-${message}`, anchorItemId: message, state }) as Run,
  ),
});
const asked = (id: string, more: Partial<TranscriptItem> = {}) =>
  item("user", undefined, { id, blocks: [{ kind: "text", text: "Revise it" }], ...more });
const published = (message: string, version: string, updates?: string) =>
  item("assistant", [page(version, updates)], { runId: `turn-${message}` });
const heading = { id: 3, kind: "heading" as const, label: "Garden club budget" };
const figure = { id: 9, kind: "figure" as const, label: "$190\n  Spent  Tools and soil" };

let edits: Awaited<ReturnType<typeof load>>;
beforeEach(async () => {
  edits = await load();
});

describe("page edits", () => {
  it("#3866 keeps each page's edits apart, counts them, and takes one away or all", () => {
    expect(edits.addEdit("v1", heading, "  Call it “Can we buy seedlings?”  ")).toBe(true);
    expect(edits.addEdit("v1", figure, "Count $25 of seedlings.")).toBe(true);
    expect(edits.addEdit("v1", figure, "   ")).toBe(false);
    expect(edits.editsOf("v2")).toEqual([]);
    expect(edits.editsOf("v1")).toMatchObject([
      { part: heading, text: "Call it “Can we buy seedlings?”" },
      { part: { ...figure, label: "$190 Spent Tools and soil" }, text: "Count $25 of seedlings." },
    ]);
    edits.removeEdit(edits.editsOf("v1")[0]!.id);
    expect(edits.editsOf("v1").map((edit) => edit.part.id)).toEqual([9]);
    edits.clearEdits("v1");
    expect(edits.editsOf("v1")).toEqual([]);
    for (let n = 0; n < edits.MAX_PAGE_EDITS; n++) edits.addEdit("v3", heading, `Edit ${n}`);
    expect(edits.addEdit("v3", heading, "One more")).toBe(false);
  });

  it("#3866 drops no page's edits, however many pages have some or are being revised", () => {
    const versions = Array.from({ length: 40 }, (_, n) => `v${n}`);
    for (const version of versions) edits.addEdit(version, heading, `On ${version}`);
    expect(versions.map((version) => edits.editsOf(version).map((edit) => edit.text))).toEqual(
      versions.map((version) => [`On ${version}`]),
    );
    for (const version of versions) edits.startEditRun(version, "Revise it", talk([]));
    expect(versions.filter((version) => edits.editRunOf(version) === null)).toEqual([]);
  });

  it("#3866 a note being written stays when another part is picked, and an empty one moves", () => {
    edits.pickPart("v1", heading);
    edits.pickPart("v1", figure);
    expect(edits.draftOf("v1")?.part.id).toBe(figure.id);
    edits.writeDraft("v1", "Count the seedlings");
    edits.pickPart("v1", heading);
    expect(edits.draftOf("v1")).toMatchObject({
      part: { ...figure, label: "$190 Spent Tools and soil" },
      text: "Count the seedlings",
    });
    // Another page has a field of its own.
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
    edits.removeEdit(edits.editsOf("v1")[0]!.id);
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

  /** Two edits on `a`, sent as message `m`, which the conversation shows. */
  const applyOn = (version: string, items: TranscriptItem[]) => {
    const run = edits.startEditRun(version, "Revise it", talk(items))!;
    edits.followEditRun(version, talk(items, {}, ["m"]));
    run.messageId = "m";
    return run;
  };
  const words = (version: string) => edits.editsOf(version).map((edit) => edit.text);

  it("#3866 a request is applied once a page that answers it starts, and its edits go; one with none gives them back", () => {
    const before = [item("assistant", [page("a")])];
    edits.addEdit("a", heading, "Shorter");
    applyOn("a", before);
    // Pressed twice, it is sent once.
    expect(edits.startEditRun("a", "Revise it", talk(before))).toBeNull();
    const asking = [...before, asked("m")];
    edits.followEditRun("a", talk(asking, { m: "running" }));
    expect(edits.editRunOf("a")).not.toBeNull();
    const revised = [...asking, published("m", "a2", "a")];
    edits.meetVersions([page("a"), page("a2", "a")]);
    // Its page is there and hasn't started: the edits are still on their way.
    edits.followEditRun("a", talk(revised, { m: "completed" }));
    expect(edits.editRunOf("a")).not.toBeNull();
    expect(words("a")).toEqual(["Shorter"]);
    edits.startVersion("a2");
    edits.followEditRun("a2", talk(revised, { m: "completed" }));
    expect(edits.editRunOf("a2")).toBeNull();
    expect(edits.editOutcomeOf("a2")).toEqual({ kind: "applied", count: 1 });
    expect(words("a2")).toEqual([]);

    edits.addEdit("a2", heading, "Shorter still");
    const run = edits.startEditRun("a2", "Revise it", talk(revised))!;
    run.messageId = "n";
    // The turn ends with no page, whether the bot said something or was stopped.
    edits.followEditRun("a2", talk([...revised, asked("n")], { m: "completed", n: "stopped" }));
    expect(edits.editRunOf("a2")).toBeNull();
    expect(edits.editOutcomeOf("a2")).toEqual({ kind: "no-page", count: 1 });
    expect(words("a2")).toEqual(["Shorter still"]);
  });

  it("#3866 edits not sent, and the note being written, are there on every later version, where they point at nothing", () => {
    edits.addEdit("a", heading, "Shorter");
    edits.addEdit("a", figure, "In euros");
    edits.pickPart("a", figure);
    edits.writeDraft("a", "Say who");
    edits.meetVersions([page("a"), page("a2", "a")]);
    edits.meetVersions([page("a3", "a2")]);
    for (const version of ["a", "a2", "a3"]) {
      expect(words(version)).toEqual(["Shorter", "In euros"]);
      expect(edits.draftOf(version)?.text).toBe("Say who");
    }
    // Each still names the version its part is in, and only that one.
    edits.addDraft("a3");
    expect(edits.editsOf("a3").map((edit) => [edit.on, edit.text])).toEqual([
      ["a", "Shorter"],
      ["a", "In euros"],
      ["a", "Say who"],
    ]);
    // Only a later version is loaded now: they are still found.
    expect(edits.firstVersion([page("a3", "a2")], "a3")).toBe("a3");
    expect(words("a3")).toHaveLength(3);
  });

  it("#3866 12 edits and a note being written are all there on the next version, and there is still no room for a 13th", () => {
    edits.pickPart("a", figure);
    edits.writeDraft("a", "One more");
    for (let n = 1; n <= edits.MAX_PAGE_EDITS; n++) edits.addEdit("a", heading, `Edit ${n}`);
    edits.meetVersions([page("a2", "a")]);
    edits.startVersion("a2");
    expect(words("a2")).toHaveLength(edits.MAX_PAGE_EDITS);
    edits.addDraft("a2");
    expect(words("a2")).toHaveLength(edits.MAX_PAGE_EDITS);
    expect(edits.draftOf("a2")?.text).toBe("One more");
  });

  it("#3866 a version from the turn before a request answers nothing: the edits come back when its own turn has no page", () => {
    const before = [item("assistant", [page("a")]), item("user", undefined, { id: "k" })];
    edits.addEdit("a", heading, "Shorter");
    const run = edits.startEditRun("a", "Revise it", talk(before, { k: "running" }))!;
    run.messageId = "m";
    // It waits for the turn that is running, which revises the page for another reason.
    const other = [...before, published("k", "a2", "a")];
    edits.meetVersions([page("a2", "a")]);
    edits.followEditRun("a", talk(other, { k: "running", m: "running" }, ["m"]));
    edits.startVersion("a2");
    edits.followEditRun("a2", talk(other, { k: "completed" }, ["m"]));
    edits.followEditRun("a2", talk([...other, asked("m")], { k: "completed", m: "running" }));
    expect(edits.editRunOf("a2")).toBe(run);
    edits.followEditRun("a2", talk([...other, asked("m")], { k: "completed", m: "completed" }));
    expect(edits.editRunOf("a2")).toBeNull();
    expect(edits.editOutcomeOf("a2")).toEqual({ kind: "no-page", count: 1 });
    expect(words("a2")).toEqual(["Shorter"]);
  });

  it("#3866 a request that joins the running turn is answered only by a page made after the bot was given it", () => {
    const before = [item("assistant", [page("a")]), item("user", undefined, { id: "k" })];
    edits.addEdit("a", heading, "Shorter");
    const run = edits.startEditRun("a", "Revise it", talk(before, { k: "running" }))!;
    run.messageId = "m";
    const waiting = asked("m", { steered: true, steerWaiting: true });
    const given = asked("m", { steered: true });
    const early = published("k", "a2", "a");
    edits.meetVersions([page("a2", "a"), page("a3", "a2")]);
    edits.followEditRun("a", talk([...before, waiting, early], { k: "running" }));
    edits.startVersion("a2");
    edits.followEditRun("a2", talk([...before, given, early], { k: "running" }));
    expect(edits.editRunOf("a2")).toBe(run);
    edits.startVersion("a3");
    const late = [...before, given, early, published("k", "a3", "a2")];
    edits.followEditRun("a3", talk(late, { k: "running" }));
    expect(edits.editRunOf("a3")).toBeNull();
    expect(words("a3")).toEqual([]);
  });

  it("#3866 a revision that doesn't start takes nothing: the edits stay on the last version that worked", () => {
    const before = [item("assistant", [page("a")])];
    edits.addEdit("a", heading, "Shorter");
    applyOn("a", before);
    const revised = [...before, asked("m"), published("m", "a2", "a")];
    edits.meetVersions([page("a2", "a")]);
    edits.failVersion("a2");
    // The bot may still make another.
    edits.followEditRun("a", talk(revised, { m: "running" }));
    expect(edits.editRunOf("a")).not.toBeNull();
    edits.followEditRun("a", talk(revised, { m: "completed" }));
    expect(edits.editRunOf("a")).toBeNull();
    expect(edits.editOutcomeOf("a2")).toBeNull();
    expect(words("a")).toEqual(["Shorter"]);
    expect(edits.editsOf("a")[0]!.on).toBe("a");
    expect(edits.versionFailed("a2")).toBe(true);
    // One that has started stays when a restart fails.
    edits.startVersion("a");
    edits.failVersion("a");
    expect(edits.versionFailed("a")).toBe(false);
  });

  it("#3866 a request that didn't go, or was taken back before the bot had it, gives its edits back", () => {
    const before = [item("assistant", [page("a")])];
    edits.addEdit("a", heading, "Shorter");
    edits.endEditRun(edits.startEditRun("a", "Revise it", talk(before))!);
    expect(edits.editRunOf("a")).toBeNull();
    applyOn("a", before);
    edits.followEditRun("a", talk(before));
    expect(edits.editRunOf("a")).toBeNull();
    expect(edits.editOutcomeOf("a")).toBeNull();
    expect(words("a")).toEqual(["Shorter"]);
  });
});
