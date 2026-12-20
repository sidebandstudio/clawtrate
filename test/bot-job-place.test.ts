// Where a bot's job is in its `AGENTS.md` (F-627) is said in one place, `jobPlace` in
// packages/core/src/bot-job.ts: every reader and writer of the job goes through `jobOf` and
// `withJob`. This fails if another source reads the job's heading or its end a way of its own.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const SOURCES = ["packages/core/src", "packages/ui/src", "apps/desktop/src"];

describe("F-627: where a bot's job is", () => {
  it("F-627: is said in bot-job.ts alone: no other source reads its heading or its end", () => {
    const others: string[] = [];
    for (const root of SOURCES)
      for (const name of readdirSync(join(ROOT, root), { recursive: true, encoding: "utf8" })) {
        const file = join(root, name).split(sep).join("/");
        if (!/\.tsx?$/.test(name) || file === "packages/core/src/bot-job.ts") continue;
        if (/Agent purpose|JOB_HEADING|jobPlace/.test(readFileSync(join(ROOT, file), "utf8")))
          others.push(file);
      }
    expect(others).toEqual([]);
    // The copy path (Duplicate and Add Bot) reads and writes the job by these two, and no other way.
    const copy = readFileSync(join(ROOT, "packages/core/src/bot-copy.ts"), "utf8");
    expect(copy).toMatch(/import \{[^}]*\bjobOf\b[^}]*\bwithJob\b[^}]*\} from "\.\/bot-job\.ts"/);
    // The Instructions tab splits off Clawtrate's guides alone, never the job.
    const instructions = readFileSync(join(ROOT, "packages/core/src/instructions.ts"), "utf8");
    expect(instructions).not.toMatch(/bot-job|purpose/i);
  });
});
