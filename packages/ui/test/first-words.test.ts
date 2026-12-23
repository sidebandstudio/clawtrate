// The words a folded message shows (#4853): what the message says in its first line, without the
// marks of its Markdown, and every word that only looks like a mark as it was written.
import { describe, expect, it } from "vitest";
import { firstLineOf, spokenLine } from "../src/cards/model.ts";

const each = (cases: Record<string, string>) => {
  for (const [text, line] of Object.entries(cases)) expect(firstLineOf(text), text).toBe(line);
};

describe("#4853: the first words of a folded message", () => {
  it("#4853: bold, headings, lists, code, quotes and links lose their marks", () => {
    each({
      "**Thursday at 5:30 PM** works for *both* of us.":
        "Thursday at 5:30 PM works for both of us.",
      "## The plan\n\nWe leave early.": "The plan",
      "The plan\n===\nWe leave early.": "The plan",
      "- **June:** trains\n- Otto: rooms": "June: trains",
      "1. Book the train": "Book the train",
      "- [x] Book the train": "Book the train",
      "> Is it ~~shut~~ open?": "Is it shut open?",
      "Run `pnpm test` first": "Run pnpm test first",
      "```ts\nconst gate = 1;\nopen(gate);\n```": "const gate = 1;",
      "See [the timetable](https://example.com/a_b).": "See the timetable.",
      "**Both days\nare free**": "Both days",
      "---\n\n**Free.**": "Free.",
      "\\*Not bold\\* &amp; plain": "*Not bold* & plain",
    });
  });

  it("#4853: words that only look like marks stay", () => {
    each({
      "2 * 3 * 4 is 24": "2 * 3 * 4 is 24",
      "Rename snake_case_name and other_name_here": "Rename snake_case_name and other_name_here",
      "Open src/__tests__/gate_test.ts and __init__.py":
        "Open src/__tests__/gate_test.ts and __init__.py",
      "Look in logs/*/a.txt and old/*/b.txt": "Look in logs/*/a.txt and old/*/b.txt",
      "It costs $5 to ~$20, -10% with #3035": "It costs $5 to ~$20, -10% with #3035",
      "+1 from me": "+1 from me",
      "Put <name> after a < b": "Put <name> after a < b",
      "  Plain words.  \nMore.": "Plain words.",
    });
  });

  it("#4853: a size, a sum and a Windows path are as they were written", () => {
    each({
      "Size 10*20*30 cm": "Size 10*20*30 cm",
      "**Total** is 5*3*2 m": "Total is 5*3*2 m",
      "The key is in C:\\Users\\me\\.ssh\\config": "The key is in C:\\Users\\me\\.ssh\\config",
      "**Look** in D:\\work\\_old\\a": "Look in D:\\work\\_old\\a",
      "It is on \\\\server\\_share": "It is on \\\\server\\_share",
      "\\*Not bold\\* and snake\\_case": "*Not bold* and snake_case",
      "这是**粗体**文字": "这是粗体文字",
    });
  });

  it("#4853: an answer that begins with its number keeps it", () => {
    each({
      "3. All by the window.": "3. All by the window.",
      "2) **Otto**": "2) Otto",
      "1. Book the train\n2. Pack": "Book the train",
      "2025. A good year.": "2025. A good year.",
    });
  });

  it("#4853: a picture or a table is passed over for the words after it", () => {
    each({
      "![The gate](gate.png)\n\n**Shut.**": "Shut.",
      "| Day | Free |\n| --- | --- |\n| Mon | yes |\n\n*Monday* it is.": "Monday it is.",
    });
  });

  it("#4853: a long message's first line is read from its start alone", () => {
    const item = `- **June:** ${"trains ".repeat(40).trim()}`;
    expect(firstLineOf(`${item}\n`.repeat(200))).toBe(`June: ${"trains ".repeat(40).trim()}`);
    expect(firstLineOf(`**Shut.**\n\n${"![The gate](gate.png)\n".repeat(200)}`)).toBe("Shut.");
  });

  it("#4853: with no words of its own, the line is the message's first line as it was written", () => {
    each({
      "![The gate](gate.png)": "![The gate](gate.png)",
      "| Day | Free |\n| --- | --- |\n| Mon | yes |": "| Day | Free |",
      "\n***\n": "***",
      "": "",
    });
    expect(firstLineOf(null)).toBe("");
    const deep = `${"> ".repeat(5_000)}**in**`;
    expect(firstLineOf(deep)).toBe(deep);
  });

  it("#4853: the line's spoken name has the same plain words", () => {
    const first = firstLineOf("**Is the gate shut?**");
    expect(spokenLine("Messaged June", first, "Replied")).toBe(
      "Messaged June: Is the gate shut? Replied.",
    );
  });
});
