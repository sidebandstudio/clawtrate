// A memory file as short plain items (#1441, F-211, F-212): the template OpenClaw writes is not an
// item, Markdown's marks are not shown, and a change rewrites one item's range alone. The memory
// text here is made up.

import { describe, expect, it } from "vitest";
import {
  USER_TEMPLATES,
  addMemoryItem,
  changeMemoryItem,
  memoryItems,
} from "../src/memory-items.ts";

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

  it("F-212: removing an item takes its own line and nothing else", () => {
    const content = NEWER.replace(
      "- Prefer ...\n",
      "- Prefer ...\n- Prefer tea.\n- Prefer maps.\n",
    );
    const [tea] = memoryItems(content);
    expect(changeMemoryItem(content, tea!, null)).toBe(content.replace("- Prefer tea.\n", ""));
  });

  it("F-212: an added item goes at the end and leaves what is there as it was", () => {
    expect(addMemoryItem(OLDER, "Prefer short replies.")).toBe(
      `${OLDER}\n- Prefer short replies.\n`,
    );
    expect(addMemoryItem("", "Prefer short replies.")).toBe("- Prefer short replies.\n");
    expect(addMemoryItem("Plant beans.", "Prefer maps.")).toBe("Plant beans.\n\n- Prefer maps.\n");
    expect(texts(addMemoryItem(OLDER, "Prefer short replies."))).toEqual(["Prefer short replies."]);
  });
});
