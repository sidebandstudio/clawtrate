// The name a saved file takes when its own is taken in the folder.

import { describe, expect, it } from "vitest";
import { MAX_FILE_NAME_BYTES, numberedFileName } from "../src/file-names.ts";

describe("a name for the next file of the same name", () => {
  it("#4313: the number goes before a file name's extension", () => {
    expect(numberedFileName("plan.pdf", 2)).toBe("plan 2.pdf");
    expect(numberedFileName("plan.pdf", 12)).toBe("plan 12.pdf");
    expect(numberedFileName("notes", 2)).toBe("notes 2");
    expect(numberedFileName("q3.report.final.md", 2)).toBe("q3.report.final 2.md");
    expect(numberedFileName("data.tar.gz", 2)).toBe("data 2.tar.gz");
    expect(numberedFileName(".tar.gz", 2)).toBe(".tar 2.gz");
    // What follows a dot far from the end is no extension.
    expect(numberedFileName("v1.a long ending of a name", 2)).toBe("v1.a long ending of a name 2");
  });

  it("#4313: a numbered name stays within what a disk takes, cut between characters", () => {
    const long = `${"é".repeat(124)}….pdf`;
    const next = numberedFileName(long, 2);
    expect(next).toBe(`${"é".repeat(124)} 2.pdf`);
    // Four bytes each: 63 of them and " 10" are the 255 a disk takes.
    expect(MAX_FILE_NAME_BYTES).toBe(63 * 4 + 3);
    expect(numberedFileName("😀".repeat(70), 10)).toBe(`${"😀".repeat(63)} 10`);
  });
});
