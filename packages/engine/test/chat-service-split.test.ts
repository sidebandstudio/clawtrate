// How one answer becomes the posts Slack and Discord take (#4187).
import { CHAT_PART_MAX, chatLength } from "@clawtrate/core/chat-service";
import { expect, it } from "vitest";
import { splitAnswer } from "../src/chat/service-split.ts";

const words = (n: number, of = "harbour") =>
  Array.from({ length: n }, (_, i) => `${of}${i}`).join(" ");
const fits = (parts: string[], max: number) => {
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(max);
};

it("#4187: a short answer is one post, as it was written", () => {
  expect(splitAnswer("  The light is on.\n\nIt turns.\n", 100)).toEqual([
    "The light is on.\n\nIt turns.",
  ]);
  expect(splitAnswer("   ", 100)).toEqual([]);
});

it("#4187: a long answer is cut at its paragraphs, and nothing of it is lost", () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `${i}. ${words(20)}.`);
  for (const max of [CHAT_PART_MAX.discord, 700]) {
    const parts = splitAnswer(paragraphs.join("\n\n"), max);
    fits(parts, max);
    expect(parts.join("\n\n")).toBe(paragraphs.join("\n\n"));
  }
});

it("#4187: a paragraph too long for one post is cut after a sentence, else between words", () => {
  const sentences = Array.from({ length: 9 }, (_, i) => `Boat ${i} came in with ${words(5)}.`);
  const parts = splitAnswer(sentences.join(" "), 200);
  fits(parts, 200);
  for (const part of parts) expect(part).toMatch(/^Boat .*\.$/s);
  expect(parts.join(" ")).toBe(sentences.join(" "));
  const plain = splitAnswer(words(100), 90);
  fits(plain, 90);
  expect(plain.join(" ")).toBe(words(100));
});

it("#4187: a cut code block is closed in one post and opened again in the next", () => {
  const code = Array.from({ length: 40 }, (_, i) => `  line(${i});`);
  const text = `Here it is:\n\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\n\nThat is all.`;
  const parts = splitAnswer(text, 160);
  fits(parts, 160);
  for (const part of parts) {
    expect((part.match(/^```/gm) ?? []).length % 2, part).toBe(0);
    expect(part).not.toMatch(/^```\w*\n```/m);
  }
  expect(parts.slice(1, -1).every((part) => part.startsWith("```ts\n"))).toBe(true);
  const kept = parts
    .join("\n")
    .split("\n")
    .filter((line) => line.startsWith("  line("));
  expect(kept).toEqual(code);
  expect(parts.at(-1)).toContain("That is all.");
});

it("#8588: a long code block under a list item stays code in every post, and the words after it words", () => {
  for (const indent of ["    ", "\t", "      "]) {
    const code = Array.from({ length: 20 }, (_, i) => `${indent}line(${i});`);
    const block = [`${indent}\`\`\`ts`, ...code, `${indent}\`\`\``].join("\n");
    const parts = splitAnswer(`1. Run this:\n${block}\n2. That is all.`, 160);
    fits(parts, 160);
    for (const part of parts) expect((part.match(/```/g) ?? []).length % 2, part).toBe(0);
    expect(parts.slice(1, -1).every((part) => part.startsWith("```ts\n"))).toBe(true);
    expect(parts.at(-1)).toMatch(/That is all\.$/);
  }
});

it("#8588: every post of a code block with more marks than three fits, also where nothing ends it", () => {
  for (const marks of ["`".repeat(4), "`".repeat(40), "~".repeat(40)])
    for (const indent of ["", marks.startsWith("`") ? "    " : "  "])
      fits(splitAnswer(`Run this:\n${indent}${marks}\n${"x".repeat(6000)}`, 1900), 1900);
});

it("#8588: code between lines too long to say again is cut as words, and every post fits", () => {
  for (const marks of ["`".repeat(100), "~".repeat(100)]) {
    const code = Array.from({ length: 400 }, (_, i) => `    line(${i});`);
    const parts = splitAnswer(`    ${marks}\n${code.join("\n")}\n    ${marks}`, 1900);
    fits(parts, 1900);
    for (const line of code) expect(parts.join("\n")).toContain(line.trim());
  }
});

it("#4187: a code block that fits in a post of its own isn't cut", () => {
  const code = `\`\`\`ts\n${Array.from({ length: 8 }, (_, i) => `line(${i});`).join("\n")}\n\`\`\``;
  expect(splitAnswer(`Here it is:\n${code}\nThat is all.`, 95)).toEqual([
    "Here it is:",
    `${code}\nThat is all.`,
  ]);
  // Nor by a post that ends with it, without a line of its own.
  expect(splitAnswer(`${"Words. ".repeat(3)}\n${code}`, 95).at(-1)).toBe(code);
});

it("#4187: no post to Slack is as long as what Slack cuts by itself", () => {
  expect(CHAT_PART_MAX.slack).toBeLessThan(4_000);
});

it("#4187: a post is measured as Slack counts it, and nothing is lost of one full of signs", () => {
  const length = (text: string) => chatLength("slack", text);
  const max = CHAT_PART_MAX.slack;
  for (const sign of ["&", "<", ">"]) {
    expect(splitAnswer(sign.repeat(700), max, length)).toHaveLength(1);
    const whole = sign.repeat(3_500);
    const spaced = `${sign} `.repeat(3_500).trim();
    const code = `\`\`\`ts\n${`if (a ${sign} b) c();\n`.repeat(400)}\`\`\``;
    for (const text of [whole, spaced, code]) {
      const parts = splitAnswer(text, max, length);
      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) expect(length(part)).toBeLessThanOrEqual(max);
      const all = (from: string) => from.replace(/^```.*$/gm, "").replace(/\s+/g, "");
      expect(all(parts.join("\n"))).toBe(all(text));
    }
  }
  // Discord counts what is written.
  expect(chatLength("discord", "a < b && https://example.com")).toBe(28);
});

it("#4187: no cut falls inside a link, a short run of code or a character", () => {
  const link = `[the chart of the bay](https://example.com/${"a".repeat(40)})`;
  const bare = `https://example.com/${"b".repeat(40)}?q=1`;
  const run = "`turn the lamp on`";
  for (let pad = 0; pad < 60; pad++) {
    const text = `${"x".repeat(pad)} y ${link} and ${bare} then ${run} and ${words(6)}`;
    const parts = splitAnswer(text, 100);
    fits(parts, 100);
    for (const whole of [link, bare, run])
      expect(
        parts.filter((part) => part.includes(whole)),
        `${pad}`,
      ).toHaveLength(1);
  }
  const family = "👩‍👩‍👧‍👦";
  const parts = splitAnswer(family.repeat(40), 64);
  fits(parts, 64);
  expect(parts.join("")).toBe(family.repeat(40));
  for (const part of parts) expect(part.replaceAll(family, "")).toBe("");
});

it("#4187: the same answer is always cut the same way, whatever is in it", () => {
  const odd = [
    "~~~\nnever closed\n" + words(80),
    "````md\n```\ninner\n```\n" + words(80, "z\n") + "\n````\nend",
    "a".repeat(5000),
    "\n\n\n" + "one two\n".repeat(400),
    "```" + "x".repeat(400) + "\nlong first line\n" + words(60) + "\n```",
  ];
  for (const text of odd) {
    const parts = splitAnswer(text, 120);
    fits(parts, 120);
    expect(parts.every((part) => part.trim() !== "")).toBe(true);
    expect(splitAnswer(text, 120)).toEqual(parts);
  }
});
