// Opening a file at the row or page an answer names (#3880): which answers offer it, which file
// they belong to, where a table opens for the row named, and that the place stays with that file.
// The files and the conversation are made up.

import { MAX_CHAT_FILE_BYTES, type ChatFile } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { ArtifactRequest } from "../src/work/artifact-request.ts";
import { CITED_WORDS, citedPlace } from "../src/work/cited-place.ts";
import { steppedRequest, type Handed } from "../src/work/reader-steps.ts";
import { namedOpening } from "../src/work/TableView.tsx";

const file = (name: string, messageId: string, sizeBytes: number | null = 120): ChatFile => ({
  artifactId: `artifact_${messageId}_${name}`,
  name,
  mimeType: null,
  sizeBytes,
  messageId,
});
const handed = (each: ChatFile): Handed => ({ file: each, sentAt: 1 });
/** A question that quotes `names`, each at row 4, as "Ask about this" sends it. */
const asked = (...names: string[]) =>
  `${names.map((name) => `> Quoting "${name}", row 4:\n> Cheese`).join("\n\n")}\n\nWhich row?`;

const STALL = handed(file("stall.csv", "m1"));
const OTHER = handed(file("other.csv", "m2"));
const NOTES = handed(file("notes.pdf", "m3"));

describe("an answer naming a place of the file its question quoted", () => {
  it("#3880: offers the row or the page of the one file quoted", () => {
    expect(citedPlace("Row 4 is the dearest.", asked("stall.csv"), [STALL], true)).toEqual({
      kind: "open",
      name: "stall.csv",
      handed: STALL,
      at: { row: 4 },
    });
    expect(citedPlace("It's on page 2.", asked("notes.pdf"), [NOTES], true)).toEqual({
      kind: "open",
      name: "notes.pdf",
      handed: NOTES,
      at: { page: 2 },
    });
    expect(CITED_WORDS.open({ row: 4 })).toBe("Open at row 4");
    expect(CITED_WORDS.open({ page: 2 })).toBe("Open at page 2");
    expect(CITED_WORDS.openName("stall.csv", { row: 4 })).toBe("Open stall.csv at row 4");
  });

  it("#3880: offers nothing for anything but a plain mention of one place", () => {
    const offered = (reply: string) => citedPlace(reply, asked("stall.csv"), [STALL], true);
    expect(offered("The cheese is dearest.")).toBeNull();
    expect(offered("See rows 3 and 4.")).toBeNull();
    expect(offered("See row 3–4.")).toBeNull();
    expect(offered("Row 4 and row 6 both cost more.")).toBeNull();
    expect(offered("Row 4.5 is not a row.")).toBeNull();
    expect(offered("Row 0 is nothing.")).toBeNull();
    // A page of a table, or a row of a PDF, isn't a place the reader opens at.
    expect(offered("Page 2 has it.")).toBeNull();
    expect(citedPlace("Row 4 has it.", asked("notes.pdf"), [NOTES], true)).toBeNull();
    // The same place said twice is still one place.
    expect(offered("Row 4. Yes, row 4.")).toMatchObject({ at: { row: 4 } });
    // A question that quoted nothing offers nothing, whatever the answer names.
    expect(citedPlace("Row 4 of stall.csv.", "Which row?", [STALL], true)).toBeNull();
    expect(citedPlace("Row 4.", null, [STALL], true)).toBeNull();
    // An answer that names another file of the conversation isn't about the file quoted.
    expect(citedPlace("Row 4 of other.csv.", asked("stall.csv"), [STALL, OTHER], true)).toBeNull();
  });

  it("#3880: with two quoted tables, an explicit citation of one of them is kept", () => {
    const two = asked("stall.csv", "other.csv");
    expect(citedPlace("See row 4 of other.csv.", two, [STALL, OTHER], true)).toMatchObject({
      kind: "open",
      name: "other.csv",
      handed: OTHER,
    });
    // Naming neither, or both, leaves it unclear: nothing is offered.
    expect(citedPlace("See row 4.", two, [STALL, OTHER], true)).toBeNull();
    expect(citedPlace("Row 4 of stall.csv and other.csv.", two, [STALL, OTHER], true)).toBeNull();
    // A name inside a longer name isn't that file.
    expect(citedPlace("See row 4 of old-other.csv.", two, [STALL, OTHER], true)).toBeNull();
  });

  it("#3880: a later file with the same name never takes over an older answer's citation", () => {
    // The conversation before the question holds one stall.csv: the answer is about that one,
    // whatever came after it.
    const older = citedPlace("Row 4.", asked("stall.csv"), [STALL], true);
    expect(older).toMatchObject({ kind: "open", handed: STALL });
    // Two files of that name before the question can't be told apart: no link at all.
    const later = handed(file("stall.csv", "m9"));
    expect(citedPlace("Row 4.", asked("stall.csv"), [STALL, OTHER, later], true)).toBeNull();
  });

  it("#3880: a file the conversation no longer holds says so, only when it is held from its start", () => {
    expect(citedPlace("Row 4.", asked("stall.csv"), [OTHER], true)).toEqual({
      kind: "not-here",
      name: "stall.csv",
    });
    expect(CITED_WORDS.notHere("stall.csv")).toBe("stall.csv is no longer in this conversation.");
    // Earlier messages not yet drawn may hold it: nothing is said.
    expect(citedPlace("Row 4.", asked("stall.csv"), [OTHER], false)).toBeNull();
  });

  it("#3880: a file over the viewer's size limit is offered, never called gone", () => {
    const large = handed(file("stall.csv", "m1", MAX_CHAT_FILE_BYTES + 1));
    expect(citedPlace("Row 4.", asked("stall.csv"), [large], true)).toMatchObject({
      kind: "open",
      handed: large,
    });
  });
});

describe("a table opened at the row an answer named", () => {
  it("#3880: row 1, a row past the end (row 99) and a row within are handled plainly", () => {
    // Five rows under the heading, three columns: row 4 is the third under the heading.
    expect(namedOpening(4, 5, 3)).toEqual({
      range: { anchor: { row: 2, column: 0 }, focus: { row: 2, column: 2 } },
    });
    expect(namedOpening(6, 5, 3)?.range).toEqual({
      anchor: { row: 4, column: 0 },
      focus: { row: 4, column: 2 },
    });
    // Row 1 is the heading: the table's top, nothing selected.
    expect(namedOpening(1, 5, 3)).toEqual({ range: null });
    // Past the rows drawn: the table opens as it was left, and the reader says so.
    expect(namedOpening(7, 5, 3)).toBeNull();
    expect(namedOpening(99, 5, 3)).toBeNull();
    expect(CITED_WORDS.noPlace("stall.csv", { row: 99 })).toBe("stall.csv has no row 99.");
    expect(CITED_WORDS.noPlace("notes.pdf", { page: 99 })).toBe("notes.pdf has no page 99.");
  });

  it("#3880: Next file doesn't carry the cited row over to the next file", () => {
    const request: ArtifactRequest = {
      taskKey: "agent:pip:stall",
      file: STALL.file,
      sentAt: 1,
      shown: { gatewayId: "gateway-a", target: 1, connectedAt: 1 },
      rowId: "",
      openedOn: { gatewayId: "gateway-a", target: 1, connectedAt: 1 },
      nonce: 1,
      at: { row: 4 },
    };
    const moved = steppedRequest(request, OTHER);
    expect(moved.file).toBe(OTHER.file);
    expect(moved).not.toHaveProperty("at");
  });
});
