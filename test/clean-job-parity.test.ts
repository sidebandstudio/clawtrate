// The engine keeps its own copy of how Settings cleans a job (`cleanJob`), since it doesn't depend
// on core: a bot's set_job saves what the job field would. Both copies give the same job for the
// same text.
import { describe, expect, it } from "vitest";
import { cleanJob as settingsJob } from "../packages/core/src/bot-job.ts";
import { cleanJob as engineJob } from "../packages/engine/src/bots/own-settings.ts";

const CASES = [
  "",
  "   ",
  "Plans the week.",
  "  Keeps the disks under 80% full.  ",
  "# Watches the backups",
  "###   A heading with spaces",
  "line one\nline two\r\n\tand a tab",
  "<!-- a comment --> and words",
  "a\u0000b\u0007c\u001fd\u007fe\u009ff",
  "a\u061cb\u200bc\u200fd\u2028e\u202ef\u2060g\u2069h\ufeffi",
  "x".repeat(1_000),
  "é".repeat(1_000),
  "\u{1f600}".repeat(600),
  `${"word ".repeat(300)}end`,
];

describe("#4094: the engine cleans a job as Settings does", () => {
  it("#4094: both copies of cleanJob give the same job for the same text", () => {
    for (const text of CASES) expect(engineJob(text), JSON.stringify(text)).toBe(settingsJob(text));
  });

  it("#4094: both copies treat every character up to U+3000, and the byte order mark, the same", () => {
    for (let code = 0; code <= 0x3000; code += 1) {
      const text = `a${String.fromCharCode(code)}b`;
      expect(engineJob(text), `U+${code.toString(16)}`).toBe(settingsJob(text));
    }
    expect(engineJob("a\ufeffb")).toBe(settingsJob("a\ufeffb"));
  });
});
