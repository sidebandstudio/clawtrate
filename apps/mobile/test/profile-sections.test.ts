import { describe, expect, it } from "vitest";
import { PROFILE_SECTION_IDS, sectionOrderProblems } from "../simulator/profile-sections.ts";

const screen = (rows: [string, number][]) =>
  new Map(rows.map(([id, y1]) => [id, [{ y1 }]] as const));

describe("sectionOrderProblems", () => {
  it("takes every mark and row in order", () => {
    expect(
      sectionOrderProblems(screen(PROFILE_SECTION_IDS.map((id, at) => [id, at * 50]))),
    ).toEqual([]);
  });

  it("takes a screen that shows part of the profile", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["bot-ask-first", 10],
          ["profile-section-Model", 80],
          ["profile-model-value", 120],
        ]),
      ),
    ).toEqual([]);
  });

  it("names a row above its section's header", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["profile-routines", 10],
          ["profile-section-Instructions", 80],
        ]),
      ),
    ).toEqual(["profile-section-Instructions is below profile-routines"]);
  });

  it("names a row under another section", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["profile-section-Memory", 10],
          ["profile-section-Permissions", 80],
          ["bot-uses-profile", 120],
        ]),
      ),
    ).toEqual(["bot-uses-profile is below profile-section-Permissions"]);
  });

  it("names Effort above Model, in one section", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["profile-effort", 10],
          ["profile-model-value", 80],
        ]),
      ),
    ).toEqual(["profile-model-value is below profile-effort"]);
  });

  it("names Skills above More, and Delete bot above Skills", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["profile-section-Skills", 10],
          ["profile-section-More", 80],
          ["profile-delete", 120],
        ]),
      ),
    ).toEqual(["profile-section-More is below profile-section-Skills"]);
    expect(
      sectionOrderProblems(
        screen([
          ["profile-delete", 10],
          ["profile-section-Skills", 80],
        ]),
      ),
    ).toEqual(["profile-section-Skills is below profile-delete"]);
  });

  it("names Delete bot above Messages from other bots", () => {
    expect(
      sectionOrderProblems(
        screen([
          ["profile-delete", 10],
          ["bot-messages", 80],
        ]),
      ),
    ).toEqual(["bot-messages is below profile-delete"]);
  });

  it("names a row shown twice, and not one read twice at one height", () => {
    const at = new Map([
      ["profile-routines", [{ y1: 10 }, { y1: 400 }]],
      ["bot-job", [{ y1: 50 }, { y1: 50 }]],
    ]);
    expect(sectionOrderProblems(at)).toEqual([
      "profile-routines is on screen 2 times",
      "bot-job is below profile-routines",
    ]);
  });
});
