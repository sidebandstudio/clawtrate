// The Library's search, kind filter and order, on made-up file names.
import { describe, expect, it } from "vitest";
import { isKind, narrowing, NO_FILTER, shownFiles } from "../src/work/library.ts";

type File = { name: string; path: string };
const files: File[] = [
  { name: "Report.PDF", path: "out/Report.PDF" },
  { name: "notes.md", path: "notes/notes.md" },
  { name: "draft.docx", path: "drafts/draft.docx" },
  { name: "plan 10.md", path: "plan 10.md" },
  { name: "plan 9.md", path: "plan 9.md" },
  { name: "photo.png", path: "pictures/photo.png" },
];
const names = (list: File[]) => list.map((file) => file.name);
const byName = (file: File) => file.name;
const byPath = (file: File) => file.path;

describe("F-771: the Library's filter", () => {
  it("tells a kind by the name's ending, case aside", () => {
    expect(isKind("Report.PDF", "pdf")).toBe(true);
    expect(isKind("draft.docx", "word")).toBe(true);
    expect(isKind("old.doc", "word")).toBe(true);
    expect(isKind("notes.markdown", "markdown")).toBe(true);
    expect(isKind("pdf", "pdf")).toBe(false);
    expect(isKind(".md", "markdown")).toBe(false);
    expect(isKind("photo.png", "all")).toBe(true);
  });

  it("with nothing chosen, shows every file in the order given", () => {
    expect(names(shownFiles(files, NO_FILTER, byName))).toEqual(names(files));
    expect(narrowing(NO_FILTER)).toBe(false);
  });

  it("searches what it is given to search, case aside, and ignores spaces around the query", () => {
    const filter = { ...NO_FILTER, query: "  NOTES " };
    expect(names(shownFiles(files, filter, byName, byPath))).toEqual(["notes.md"]);
    // By path, a file's folder counts too.
    expect(names(shownFiles(files, { ...NO_FILTER, query: "pictures" }, byName, byPath))).toEqual([
      "photo.png",
    ]);
    expect(shownFiles(files, { ...NO_FILTER, query: "pictures" }, byName)).toEqual([]);
    expect(narrowing(filter)).toBe(true);
  });

  it("#8860: finds a name whose accents a Mac wrote apart", () => {
    const saved = [{ ...files[0]!, name: "re\u0301sume\u0301.md" }];
    expect(shownFiles(saved, { ...NO_FILTER, query: "R\u00e9sum\u00e9" }, byName)).toEqual(saved);
  });

  it("#9465: finds a name with or without its accents", () => {
    const saved = [{ ...files[0]!, name: "Zürich résumé.pdf" }];
    const found = (query: string) => shownFiles(saved, { ...NO_FILTER, query }, byName);
    expect(found("zurich resume")).toEqual(saved);
    expect(found("Zürich")).toEqual(saved);
    expect(found("zurick")).toEqual([]);
  });

  it("keeps only the chosen kind, and a query and a kind both hold", () => {
    expect(names(shownFiles(files, { ...NO_FILTER, kind: "pdf" }, byName))).toEqual(["Report.PDF"]);
    expect(names(shownFiles(files, { ...NO_FILTER, kind: "word" }, byName))).toEqual([
      "draft.docx",
    ]);
    expect(
      names(shownFiles(files, { ...NO_FILTER, kind: "markdown", query: "plan" }, byName)),
    ).toEqual(["plan 10.md", "plan 9.md"]);
    expect(narrowing({ ...NO_FILTER, kind: "markdown" })).toBe(true);
  });

  it("orders by name with numbers read as numbers, and the order alone narrows nothing", () => {
    const filter = { ...NO_FILTER, kind: "markdown" as const, sort: "name" as const };
    expect(names(shownFiles(files, filter, byName))).toEqual([
      "notes.md",
      "plan 9.md",
      "plan 10.md",
    ]);
    expect(narrowing({ ...NO_FILTER, sort: "name" })).toBe(false);
    // The list given is never reordered in place.
    expect(names(files)[3]).toBe("plan 10.md");
  });
});
