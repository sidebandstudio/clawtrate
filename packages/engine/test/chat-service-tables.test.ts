// A table in an answer for Slack or Discord, which show none (#4187).
import { expect, it } from "vitest";
import { withoutTables } from "../src/chat/service-tables.ts";

it("#4187: each row of a table becomes a line that names its columns", () => {
  const table = [
    "Here:",
    "",
    "| Boat | Where: | Since |",
    "| :--- | ---: | --- |",
    "| **Tern** | [the bay](https://example.com/bay) | May |",
    "| `a\\|b` | | June<br>1 |",
    "",
    "That is all.",
  ];
  const lines = [
    "Here:",
    "",
    "- Boat: **Tern** · Where: [the bay](https://example.com/bay) · Since: May",
    "- Boat: `a|b` · Since: June 1",
    "",
    "That is all.",
  ];
  expect(withoutTables(table.join("\n"))).toBe(lines.join("\n"));
  // Without the outer bars, with a cell too many, with no row, and inside a list.
  expect(withoutTables("a | b\n-|-\n1 | 2\n3 | 4 | 5\nand so on")).toBe(
    "- a: 1 · b: 2\n- a: 3 · b: 4 · 5\nand so on",
  );
  expect(withoutTables("| a | b |\n|---|---|")).toBe("- a · b");
  expect(withoutTables("  | a |\n  |---|\n  | 1 |")).toBe("  - a: 1");
});

it("#4187: what is no table, or stands in a code block, stays as it is", () => {
  for (const text of [
    "a | b\nc | d",
    "a | b\n---",
    "| a | b |\n|---|",
    "Tea or coffee | cake\n\n|---|---|",
    "```\n| a | b |\n|---|---|\n| 1 | 2 |\n```",
    "~~~md\n```\n| a | b |\n|---|---|\n~~~",
  ])
    expect(withoutTables(text)).toBe(text);
  const after = "```\ncode\n```\n| a |\n|---|\n| 1 |";
  expect(withoutTables(after)).toBe("```\ncode\n```\n- a: 1");
});

it("#4187: a table that would make an answer much longer stays as it was written", () => {
  const name = "n".repeat(500);
  const table = (rows: number) => `| ${name} |\n|---|\n${"| 1 |\n".repeat(rows)}`;
  expect(withoutTables(table(3))).not.toContain("|");
  expect(withoutTables(table(100))).toBe(table(100));
  // Together they have the same room.
  const many = Array.from({ length: 100 }, () => table(2)).join("\n");
  expect(withoutTables(many).length).toBeLessThanOrEqual(many.length + 20_000);
});

it.each([
  ["bars", "|".repeat(50_000)],
  ["bars and dashes", "|-".repeat(25_000)],
  ["many beginnings", "|a|\n|-|\n".repeat(6_000)],
  ["beginnings that fail", "|a|b|\n|-|\n".repeat(5_000)],
  ["spaces", `| a${" ".repeat(50_000)}|\n|-|\n|${" ".repeat(50_000)}x`],
  ["line breaks without an end", `|a|\n|-|\n|${"<br ".repeat(12_000)}`],
  ["code marks", "`".repeat(50_000)],
])("#4187: any text is read at once: %s", (_, text) => {
  const took = Array.from({ length: 3 }, () => {
    const began = performance.now();
    withoutTables(text);
    return performance.now() - began;
  });
  expect(Math.min(...took)).toBeLessThan(200);
});
