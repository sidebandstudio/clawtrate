// A memory file as short plain items (#1441, F-211, F-212): the template OpenClaw writes is not an
// item, Markdown's marks are not shown, and a change rewrites one item's range alone. The memory
// text here is made up.

import { describe, expect, it } from "vitest";
import {
  USER_TEMPLATES,
  addMemoryItem,
  changeMemoryItem,
  cutMemoryItem,
  editMemoryItem,
  memoryItems,
  memoryItemSource,
} from "../src/memory/items.ts";

const texts = (content: string) => memoryItems(content).map((item) => item.text);
const [OLDER, NEWER] = USER_TEMPLATES;

describe("memory items", () => {
  it("F-211: a file holding only the template OpenClaw writes has no items, in each pinned form", () => {
    expect(texts(OLDER)).toEqual([]);
    expect(texts(NEWER)).toEqual([]);
    expect(texts(OLDER.replace(/\n/g, "\r\n"))).toEqual([]);
    expect(texts("")).toEqual([]);
  });

  it("F-211: a template with entries added shows only the entries", () => {
    const newer = NEWER.replace("- Prefer ...\n", "- Prefer ...\n- Prefer tea in the afternoon.\n");
    expect(texts(newer)).toEqual(["Prefer tea in the afternoon."]);
    const older = `${OLDER}\n<!-- observed: 2026-11-20 | status: active -->\n\n- Always write dates as day, month, year.\n`;
    expect(texts(older)).toEqual(["Always write dates as day, month, year."]);
  });

  it("F-211: an item shows no Markdown marks, and headings and comments are not items", () => {
    const content = [
      "# Garden",
      "",
      "- Water the `tomatoes` on **Tuesday**.",
      "* See [the plan](https://example.com/plan) first.",
      "",
      "<!-- kept for later -->",
      "",
      "```",
      "Seeds arrive in March.",
      "```",
      "",
      "Plant beans after the frost.",
      "",
    ].join("\n");
    expect(texts(content)).toEqual([
      "Water the tomatoes on Tuesday.",
      "See the plan first.",
      "Seeds arrive in March.",
      "Plant beans after the frost.",
    ]);
  });

  it("F-212: changing an item rewrites its text alone; every other byte stays", () => {
    const content = NEWER.replace(
      "- Prefer ...\n",
      "- Prefer ...\n- Prefer tea.\n- Prefer maps.\n",
    );
    const [tea] = memoryItems(content);
    const changed = changeMemoryItem(content, tea!, "Prefer green tea.");
    expect(changed).toBe(content.replace("- Prefer tea.\n", "- Prefer green tea.\n"));
    expect(texts(changed)).toEqual(["Prefer green tea.", "Prefer maps."]);
  });

  it("#6382: an edit preserves the entire source outside its block", () => {
    const list = "3. See [the plan](https://example.com/a),  `make it`\r\n   and `__init__`.";
    const fence = "```sh\r\nmake it  now\r\n\r\nmake again\r\n```";
    for (const note of [list, fence]) {
      // Nothing after it, so the file ends without a line break.
      for (const after of ["", "\r\n\r\n- Last  one. "]) {
        const before = "# Notes\r\n\r\n- First  [one](https://example.com/b).\r\n\r\n";
        const content = before + note + after;
        const item = memoryItems(content)[1]!;
        const source = memoryItemSource(content, item);
        expect(item.lead + source).toBe(note);
        expect(editMemoryItem(content, item, source)).toBe(content);
        const changed = source.replace("make it", "make that");
        expect(editMemoryItem(content, item, changed)).toBe(before + item.lead + changed + after);
      }
    }
  });

  it("#6382: an edit that would hide, split, join or move a note gives no file", () => {
    const content = "Likes tea.\n\n- Runs.\n- Swims.\n\n```\nmake it\n```\nReads.\n";
    const [tea, runs, , fence] = memoryItems(content);
    for (const [item, body] of [
      [tea, "Likes tea.\n- Runs too."],
      [tea, "- Likes tea."],
      [tea, "Likes tea.\n\nAnd milk."],
      [tea, "Likes tea.\n<!-- done -->"],
      [tea, ""],
      [runs, "Runs.\n```"],
      [runs, "Runs.\n# Swims"],
      // The template's own words are no note.
      [runs, "Prefer ..."],
      [fence, "```\nmake it"],
      // As many notes as before, and none where they were.
      [fence, "```\nmake\n```\nit"],
      [fence, "```\n```"],
    ] as const) {
      expect(editMemoryItem(content, item!, body), body).toBeUndefined();
    }
  });

  it("F-212: removing an item takes its own line and nothing else", () => {
    const content = NEWER.replace(
      "- Prefer ...\n",
      "- Prefer ...\n- Prefer tea.\n- Prefer maps.\n",
    );
    const [tea] = memoryItems(content);
    expect(changeMemoryItem(content, tea!, null)).toBe(content.replace("- Prefer tea.\n", ""));
  });

  it("#8563: notes with only a § line between them are separate, and removing one leaves the rest", () => {
    const content = "Likes tea.\n§\nThe server is in Oslo.\nIt restarts on Sundays.\n§\n- Runs.\n";
    expect(texts(content)).toEqual([
      "Likes tea.",
      "The server is in Oslo.\nIt restarts on Sundays.",
      "Runs.",
    ]);
    expect(texts(content.replaceAll("\n", "\r\n"))).toEqual(texts(content));
    const rest = cutMemoryItem(content, memoryItems(content)[1]!)!;
    expect(texts(rest)).toEqual(["Likes tea.", "Runs."]);
    // The sign among other words is one of them.
    expect(texts("See § 4 of the lease.\n")).toEqual(["See § 4 of the lease."]);
  });

  it("F-212: an added item goes at the end and leaves what is there as it was", () => {
    expect(addMemoryItem(OLDER, "Prefer short replies.")).toBe(
      `${OLDER}\n- Prefer short replies.\n`,
    );
    expect(addMemoryItem("", "Prefer short replies.")).toBe("- Prefer short replies.\n");
    expect(addMemoryItem("Plant beans.", "Prefer maps.")).toBe("Plant beans.\n\n- Prefer maps.\n");
    expect(texts(addMemoryItem(OLDER, "Prefer short replies."))).toEqual(["Prefer short replies."]);
  });

  // Looking through the rest of the text again at each mark takes minutes here.
  it.each([
    ["comments", "<!--", 300_000],
    ["links", "[](", 200_000],
  ])("#9524: a note with very many %s that never end is read at once", (_, mark, times) => {
    const note = `Plant beans. ${mark.repeat(times)}`;
    expect(texts(note)[0] === note).toBe(true);
  });
});
