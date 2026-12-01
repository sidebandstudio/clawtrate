// The reader's tools are the same wherever a file is opened (F-629, F-630, F-632): the reader of a
// file a bot handed over (`ArtifactReader.tsx`) and the reader of a workspace file opened from
// Files (`Reader.tsx`) both take Find, Wrap lines and Outline from `useReaderTools`, and nothing
// else draws them. This fails on a second copy of any of them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORK = join(import.meta.dirname, "..", "packages/ui/src/work");
const read = (name: string) => readFileSync(join(WORK, name), "utf8");

describe("F-629 F-630 F-632: one set of reader tools", () => {
  it("F-629 F-630 F-632: both readers import the same tools, and no other file draws them", () => {
    const tools = /import \{[^}]*\buseReaderTools\b[^}]*\} from "\.\/ReaderFind\.tsx"/;
    expect(read("ArtifactReader.tsx")).toMatch(tools);
    expect(read("Reader.tsx")).toMatch(tools);
    const drawers: string[] = [];
    for (const name of readdirSync(WORK)) {
      if (!/\.tsx$/.test(name)) continue;
      const text = read(name);
      // Find's field, Wrap lines' button and the outline's list, as each is named on screen.
      if (
        /"Find in this file"|>\s*Wrap lines|aria-label="Outline"|role="menu"[^>]*Outline/.test(text)
      )
        drawers.push(name);
    }
    expect(drawers.sort()).toEqual(["MarkdownOutline.tsx", "ReaderFind.tsx"]);
  });
});
