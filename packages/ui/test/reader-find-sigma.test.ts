// Find in the reader folds Greek sigma (F-629, #1490): `Σ` finds the last letter of `ΟΣ`, which a
// whole text's lowercasing turns into the final `ς`, and `σ` and `ς` find each other in the text
// and in the query alike. A text with a letter whose lowercase is longer ("İ") is folded letter by
// letter instead, and finds the same. Each match still covers exactly its own letters, past a
// letter outside the Basic Multilingual Plane too. The marks a browser draws for a real Ctrl+F are
// held by visual/reader-find-unicode.visual.spec.ts.

import { typedMarks } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { foldCase } from "../src/work/reader-find.ts";

/** Each place `query` is in `text`, letter case ignored, as Find looks: its offset and letters. */
function found(text: string, query: string): string[] {
  const folded = foldCase(text);
  const needle = foldCase(query);
  const at: string[] = [];
  for (
    let from = folded.indexOf(needle);
    from !== -1;
    from = folded.indexOf(needle, from + needle.length)
  )
    at.push(`${from}:${text.slice(from, from + needle.length)}`);
  return at;
}

describe("#1490: Greek sigma, letter case ignored", () => {
  it("F-629: Σ finds the final letter of ΟΣ, and σ and ς find each other, in the text or the query", () => {
    expect("ΟΣ".toLowerCase()).toBe("ος");
    for (const query of ["Σ", "σ", "ς"]) {
      expect(found("ΟΣ", query)).toEqual(["1:Σ"]);
      expect(found("ος", query)).toEqual(["1:ς"]);
      expect(found("οσ", query)).toEqual(["1:σ"]);
      expect(found("ΟΣΟ", query)).toEqual(["1:Σ"]);
    }
    for (const query of ["ΟΣ", "ος", "οσ", "Ος"])
      expect(found("ΟΔΟΣ ΣΟΦΟΣ ος", query)).toEqual(["2:ΟΣ", "8:ΟΣ", "11:ος"]);
  });

  it("F-629: a text folded whole and one folded letter by letter find sigma alike", () => {
    // "İ" lowers to two characters, so a text holding it is folded letter by letter.
    expect("İ".toLowerCase()).toHaveLength(2);
    const whole = "ΟΔΟΣ ΟΣΟ ος";
    const byLetter = `İ ${whole}`;
    for (const query of ["Σ", "σ", "ς", "ΟΣ"]) {
      const shifted = found(whole, query).map((at) => {
        const [from, letters] = at.split(":");
        return `${Number(from) + 2}:${letters}`;
      });
      expect(found(byLetter, query)).toEqual(shifted);
      expect(shifted.length).toBeGreaterThan(0);
    }
    expect(foldCase(byLetter).slice(2)).toBe(foldCase(whole));
  });

  it("F-629: past a letter outside the Basic Multilingual Plane and a longer lowercase, a match covers exactly its letters", () => {
    for (const text of ["𐐀 ΟΣ ος", "𐐀 İ ΟΣ ος", "İ𐐀ΟΣ𐐀ος"]) {
      expect(foldCase(text)).toHaveLength(text.length);
      const sigmas = [...text.matchAll(/[Σς]/g)].map((match) => `${match.index}:${match[0]}`);
      expect(sigmas).toHaveLength(2);
      for (const query of ["Σ", "σ", "ς"]) expect(found(text, query)).toEqual(sigmas);
      // The Deseret capital lowers to its own small letter, two code units long as well.
      const deserets = [...text.matchAll(/𐐀/gu)].map((match) => `${match.index}:𐐀`);
      expect(found(text, "𐐨")).toEqual(deserets);
    }
  });

  it("F-629: no other letter folds differently, and what never matched still does not", () => {
    const differs: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const char = String.fromCodePoint(code);
      if (foldCase(char) !== typedMarks(char).toLowerCase()) differs.push(code.toString(16));
    }
    // "İ" stays as it is, keeping offsets; a lone final sigma folds as sigma does.
    expect(differs).toEqual(["130", "3c2"]);
    expect(foldCase("Ridge LOOP ÉTÉ")).toBe("ridge loop été");
    expect(found("ΟΣ ος", "s")).toEqual([]);
    expect(found("OS os", "Σ")).toEqual([]);
    expect(found("ΟΔΟΣ", "ΟΞ")).toEqual([]);
    expect(found("ΟΔΟΣ", "ΣΟ")).toEqual([]);
  });
});

it("#8909: Find takes either kind of apostrophe, quote and hyphen, each match on its own letters", () => {
  const text = "“İt’s” a check\u2011up, 2024–2025";
  expect(found(text, "it's")).toEqual([]);
  expect(found(text, "t's\"")).toEqual(["2:t’s”"]);
  expect(found(text, "check-up")).toEqual(["9:check\u2011up"]);
  expect(found("don't, check-up", "don’t")).toEqual(["0:don't"]);
});
