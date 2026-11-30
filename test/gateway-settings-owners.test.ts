// The settings OpenClaw's settings engine never writes (`SETTINGS_OWNED_ELSEWHERE` in
// packages/core/src/gateway-settings.ts) are the design's table of one writer for each setting
// (docs/design/gateway-settings.md section 2): a row added to one and not the other fails here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS_OWNED_ELSEWHERE } from "../packages/core/src/gateway-settings.ts";

describe("#794: the settings other parts of Clawtrate write", () => {
  it("are the design's table of one writer for each setting", () => {
    const design = readFileSync(
      join(import.meta.dirname, "../docs/design/gateway-settings.md"),
      "utf8",
    );
    const table = design.slice(
      design.indexOf("**Proposed: one writer for each setting.**"),
      design.indexOf("All OpenClaw settings shows an owned path read-only"),
    );
    // Each row names its settings in backticks; the last, "everything else", is the engine's own.
    const listed = table
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .flatMap((cells) =>
        [...cells[1]!.matchAll(/`([^`]+)`/g)].map((match) => ({
          path: match[1]!.replace(/<bot>/g, "*"),
          shownIn: cells[3],
        })),
      );
    expect(listed.length).toBeGreaterThan(0);
    expect(listed).toEqual([...SETTINGS_OWNED_ELSEWHERE]);
  });
});
