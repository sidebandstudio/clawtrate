import { describe, expect, it } from "vitest";
import { approvalHeadline, placeAsk } from "../src/index.ts";

const place = (name: string, folder = "~/Documents", search?: true) =>
  placeAsk({ kind: "tool", place: { name, folder, ...(search && { search }) } })!;

describe("#5833: a request to read one file or search one folder, in words", () => {
  it("#5833: names the file or the folder, and where it is", () => {
    expect(place("june.pdf")).toMatchObject({
      words: "Read june.pdf",
      whole: "~/Documents/june.pdf",
      always: "Always allow any file",
    });
    expect(place("Invoices", "~", true)).toMatchObject({
      words: "Search in Invoices",
      whole: "~/Invoices",
      always: "Always allow any folder",
    });
    expect(place("etc", "/").whole).toBe("/etc");
    expect(place("a.md", String.raw`%USERPROFILE%\notes`).whole).toBe(
      String.raw`%USERPROFILE%\notes\a.md`,
    );
  });

  it("#5833: a name that could read as more of the sentence is in quotes, and nothing in it hides", () => {
    expect(place("june.pdf and nothing else").words).toBe(
      "Read \u201cjune.pdf and nothing else\u201d",
    );
    // From a computer that sends one all the same.
    expect(place("june\u202efdp.exe").words).toBe("Read \u201cjune[U+202E]fdp.exe\u201d");
    expect(place("a.md", "~/no\u200btes").folder(100)).toBe("~/no[U+200B]tes");
  });

  it("#5833: a long name or folder keeps its start and its end", () => {
    const { words } = place(`${"a".repeat(200)}.exe`);
    expect(words).toMatch(/^Read \u201ca+\u2026a+\.exe\u201d$/u);
    expect(words.length).toBeLessThan(90);
    const folder = place("a.md", `~/${"deep/".repeat(60)}Taxes`).folder(100);
    expect(folder).toHaveLength(100);
    expect(folder).toMatch(/^~\/deep.*\u2026.*\/Taxes$/u);
  });

  it("#5833: is said by the request's own words only where they give a file's own path", () => {
    const said = (more: object) =>
      placeAsk({ kind: "tool", place: { name: "a", folder: "/x", ...more } })?.said;
    expect(said({ asGiven: true })).toBe(true);
    expect(said({})).toBe(false);
    // A search's words don't have its folder.
    expect(said({ asGiven: true, search: true })).toBe(false);
  });

  it("#5833: is none for any other request, and the shared headline stays as it was", () => {
    expect(placeAsk(undefined)).toBeNull();
    expect(placeAsk({ kind: "tool" })).toBeNull();
    const action = { kind: "tool", tool: "Read", place: { name: "a.md", folder: "~" } } as const;
    expect(approvalHeadline(action, "Read: /srv/sam/a.md")).toEqual({
      words: "Use Read",
      call: "Read: /srv/sam/a.md",
    });
  });
});
