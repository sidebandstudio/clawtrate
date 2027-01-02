// A Clawtrate file's files for a bot (#3870) are read by the rules the engine gives a bot a file by.
// Both take and refuse the same names and texts, and their bounds are equal.
import { describe, expect, it } from "vitest";
import {
  MAX_BOT_FILE_GIVEN,
  MAX_BOT_FILE_GIVEN_BYTES,
  MAX_BOT_FILE_GIVEN_NAME,
  readBotFile,
} from "../packages/core/src/bot-file.ts";
import { utf8Bytes } from "../packages/core/src/bytes.ts";
import { PLAIN_NAME_MAX_BYTES } from "../packages/engine/src/bots/files.ts";
import { addReferenceFile, REFERENCE_FILES_MAX } from "../packages/engine/src/bots/references.ts";
import { BOT_FILE_MAX_BYTES } from "../packages/engine/src/wire/frames.ts";
import { tempDir } from "./temp-dir.ts";

const reads = (name: string, text: string) =>
  readBotFile(
    utf8Bytes(
      JSON.stringify({
        format: "clawtrate.bot",
        formatVersion: 3,
        bot: { name: "Wren", references: [{ name, text }] },
      }),
    ),
  ).ok;
const gives = (name: string, text: string) => {
  try {
    addReferenceFile(tempDir("given-parity-"), name, text, []);
    return true;
  } catch {
    return false;
  }
};

describe("#3870: a Clawtrate file's files are held to the engine's rules", () => {
  it("#3870: both have the same bounds", () => {
    expect(MAX_BOT_FILE_GIVEN).toBe(REFERENCE_FILES_MAX);
    expect(MAX_BOT_FILE_GIVEN_BYTES).toBe(BOT_FILE_MAX_BYTES);
    expect(MAX_BOT_FILE_GIVEN_NAME).toBe(PLAIN_NAME_MAX_BYTES);
  });

  it("#3870: both take and refuse the same names", () => {
    const names = [
      "trip.txt",
      "a",
      "A.b-c_d.1",
      "a..b",
      "a.",
      "",
      "..",
      "../a",
      "a/b",
      "a\\b",
      ".a",
      "-a",
      "_a",
      "a b",
      "a\n",
      "é.txt",
      "e\u0301.txt",
      "履歴書.txt",
      "Отчёт за май.csv",
      "a  b",
      "a\u00a0b",
      "a\u3000b",
      " a",
      "a ",
      "a\u200bb",
      "a\u00adb",
      "a\u202eb",
      "a\u2028b",
      "a\u2800b",
      "a\ufffdb",
      "a\ud800b",
      "a\u0085b",
      ...Array.from('<>:"|?*~“”', (sign) => `a${sign}1`),
      "👩‍🚀.txt",
      "🌱.txt",
      "con",
      "CON.txt",
      "con.a.b",
      "console",
      "com0",
      "com1.txt",
      "com10",
      "lpt5",
      "aux",
      "prn.md",
      "nul",
      "com¹.txt",
      "NUL .txt",
      "a.tmp",
      "a.tmp.txt",
      "a.TMP",
      "a".repeat(200),
      "a".repeat(201),
      "履".repeat(66),
      "履".repeat(67),
    ];
    for (const name of names) expect(reads(name, ""), JSON.stringify(name)).toBe(gives(name, ""));
  });

  it("#3870: both take and refuse the same characters", () => {
    const folder = tempDir("given-parity-");
    for (let code = 0; code <= 0x100; code += 1) {
      const text = `a${String.fromCharCode(code)}b`;
      let gave = true;
      try {
        addReferenceFile(folder, "a.txt", text, []);
      } catch {
        gave = false;
      }
      expect(reads("a.txt", text), `U+${code.toString(16)}`).toBe(gave);
    }
  });
});
