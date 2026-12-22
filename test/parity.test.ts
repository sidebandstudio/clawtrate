import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkTitles, skipProblems, titleProblems } from "./parity.ts";

it("behaviour-titled checks use valid, non-repeating ids and descriptions and never skip", () => {
  expect(checkTitles(join(import.meta.dirname, ".."))).toEqual([]);
});

describe("the behaviour-title guards", () => {
  it("catches skip, fixme, todo and only in files that name F-NNN or #NNN ids", () => {
    expect(
      skipProblems(
        "x.test.ts",
        [
          'it("F-001: runs", () => {});',
          'test.skip("later", () => {});',
          'test.describe.fixme("broken", () => {});',
          'it.only("just this", () => {});',
          "if (cond) test.skip(true, 'nope');",
        ].join("\n"),
      ),
    ).toEqual([
      "x.test.ts:2: test.skip in a file whose checks name behaviour ids",
      "x.test.ts:3: test.describe.fixme in a file whose checks name behaviour ids",
      "x.test.ts:4: it.only in a file whose checks name behaviour ids",
      "x.test.ts:5: test.skip in a file whose checks name behaviour ids",
    ]);

    expect(
      skipProblems(
        "issue.test.ts",
        ['it("#3035: shows missing folder", () => {});', 'it.todo("later");'].join("\n"),
      ),
    ).toEqual(["issue.test.ts:2: it.todo in a file whose checks name behaviour ids"]);

    expect(
      skipProblems(
        "engine.test.ts",
        ['it("on the engine: #3035: shows missing folder", () => {});', "test.skip(true);"].join(
          "\n",
        ),
      ),
    ).toEqual(["engine.test.ts:2: test.skip in a file whose checks name behaviour ids"]);

    // Files without behaviour-id titles are unaffected.
    expect(skipProblems("plain.test.ts", 'test.skip("plain check", () => {});')).toEqual([]);
  });

  it("catches malformed ids, duplicate ids in one prefix and empty descriptions", () => {
    expect(
      titleProblems(
        "bad.test.ts",
        [
          'it("F-012 F-012: repeated", () => {});',
          'it("#3035 #3035: repeated issue", () => {});',
          'it("F-12: too short", () => {});',
          'it("#0: zero issue", () => {});',
          'it("#3035:", () => {});',
          'it("#3035: valid check", () => {});',
          'it("on the engine: F-001 #3035: valid combined", () => {});',
        ].join("\n"),
      ),
    ).toEqual([
      'bad.test.ts: duplicate id "F-012" in "F-012 F-012:"',
      'bad.test.ts: duplicate id "#3035" in "#3035 #3035:"',
      'bad.test.ts: malformed id "F-12" in "F-12:"',
      'bad.test.ts: malformed issue id "#0" in "#0:"',
      'bad.test.ts: empty title after "#3035:"',
    ]);
  });
});
