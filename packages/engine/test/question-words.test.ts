// A bot's question where only text can stand: a link's words, never its brackets or its address,
// and every other word as the bot wrote it.
import { describe, expect, it } from "vitest";
import {
  questionStart,
  questionTree,
  questionWords,
  severalSentences,
} from "../src/question-words.ts";

const ADDRESS = `https://plants.example.com/${"seedlings".repeat(70)}`;

describe("#4731: a question's words", () => {
  it.each([
    ["a link", `Read [the guide](${ADDRESS}) first?`, "Read the guide first?"],
    ["brackets in the address", "See [it](https://example.com/a_(b)_c)?", "See it?"],
    ["a title on the link", 'See [it](https://example.com "The guide")?', "See it?"],
    ["code and bold", "Run `rm *.log` on **both**?", "Run rm *.log on both?"],
    ["a bare address", `Open ${ADDRESS}?`, `Open ${ADDRESS}?`],
    ["right-to-left words", "האם לפתוח את [המדריך](https://example.com)?", "האם לפתוח את המדריך?"],
    ["a struck part", "Delete ~~the old~~ the new backups?", "Delete ~~the old~~ the new backups?"],
    ["a picture", "Is it ![a rose](https://example.com/r.png)?", "Is it [image: a rose]?"],
    ["a picture without words", "![](https://example.com/r.png) Is it?", "[image] Is it?"],
    ["plain words", "Which bed?\nThe back one?", "Which bed?\nThe back one?"],
  ])("#4731: %s", (_name, text, words) => {
    expect(questionWords(text)).toBe(words);
  });

  it("#4731: leaves nothing out: what can't stand inside a line stays as it was written", () => {
    for (const text of [
      "# Which one?",
      "1. The back bed\n2. The front bed",
      "- roses\n- tulips",
      "| a | b |\n| - | - |\n| 1 | 2 |",
      "Is <b>this</b> right?",
      "> Quoted\n\nRight?",
      "Above\n---",
      "[a]: https://example.com",
      "[not closed](https://example.com",
      "**not closed",
      "x".repeat(4000),
    ])
      expect(questionWords(text)).toBe(text);
  });

  it("#4731: loses no word of the source but a link's address, whatever the bot wrote", () => {
    const wordsIn = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
    for (const text of [
      "Run this?\n```rm -rf build\n```",
      "Run this?\n```rm -rf build\nls -a\n```\nAnd **then** rest?",
      "~~~ Delete the old backups?",
      "~~~ Delete the old backups?\nAll of them\n~~~",
      "```sh title=beds.sh\nwater --all\n```",
      "````\n```js\nplant()\n```\n````",
      "Rename `__init__.py` and __all__ of *these*?",
      "# Beds\n\n1. **one**\n2. ~~two~~\n\n> `three`\n\n| a | [b](ADDRESS) |\n| - | - |",
      "Is <b title='x'>this</b> right? <!-- or that -->",
      "    indented four\n\n***\n\nSecond\n===",
      'Read [the *planting* guide](ADDRESS "ADDRESS"), [this][one] and [^note]?\n\n[one]: here',
      "A\\*b &lt;c> d  \ne\\\nf",
    ])
      expect(wordsIn(questionWords(text)), text).toEqual(
        wordsIn(text.replace(/\(ADDRESS[^)]*\)/gu, "").replace("&lt;", "<")),
      );
  });

  it("#4731: a fenced block with nothing in it is its marks", () => {
    expect(questionWords("```\n```")).toBe("```\n```");
  });

  it("#4731: a line that shows only a question's start reads no more of it, and never ends inside a link", () => {
    expect(questionStart(`Read [the guide](${ADDRESS}) first?`)).toBe("Read the guide first?");
    expect(questionStart(`Read [the guide](https://example.com/${"x".repeat(9000)})?`)).toBe(
      "Read the guide…",
    );
    expect(questionStart("Read [the guide](https://example.com/be…")).toBe("Read the guide…");
    expect(questionStart("[".repeat(60_000)).length).toBeLessThan(8200);
  });

  it("#4731: a line break stays one, and a fenced block keeps its lines", () => {
    expect(questionWords("One  \ntwo\\\nthree")).toBe("One\ntwo\nthree");
    expect(questionWords("Run this?\n```sh\ncd beds\n\nls -a\n```")).toBe(
      "Run this?\n\nsh\ncd beds\n\nls -a",
    );
  });

  it("#4731: deeply nested Markdown never throws", () => {
    expect(() => questionWords("[".repeat(30_000))).not.toThrow();
    expect(questionTree("Which bed?")?.children).toHaveLength(1);
  });

  it("#4731: tells one sentence from several", () => {
    for (const one of [
      "Which bed?",
      "Open plants.example.com?",
      "Is it 14.5 GB?",
      "どの花壇ですか？",
    ])
      expect(severalSentences(one)).toBe(false);
    for (const more of [
      "It is dry. Water it?",
      "Dry.\nWater it?",
      "One\ntwo",
      "乾いています。水をやりますか？",
    ])
      expect(severalSentences(more)).toBe(true);
  });
});
