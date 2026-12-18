// The real `pmset -g` on a Mac (#3406), as the app reads it. Its "Currently in use" section must be
// there with settings in it. Where it names Low Power Mode (`lowpowermode` or `powermode`), each
// such line must be in a shape and with a value the app understands, so a rewording or a new value
// fails in the macos job instead of the app silently reading "off". A Mac whose section names
// neither, as some do, is read as off. Only that job runs it (CLAWTRATE_REAL_PMSET); it only reads,
// and never changes a setting.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  inUse,
  lowPowerIn,
  lowPowerLines,
  PMSET,
  PMSET_TIME_LIMIT_MS,
  readLowPower,
} from "../../src/main/low-power.ts";

const REAL = process.platform === "darwin" && process.env.CLAWTRATE_REAL_PMSET === "1";

describe.skipIf(!REAL)("#3406: the real pmset -g", () => {
  it("#3406: lists its settings in use, and any Low Power Mode line among them is one the app reads", async () => {
    const output = execFileSync(PMSET, ["-g"], {
      encoding: "utf8",
      timeout: PMSET_TIME_LIMIT_MS,
      shell: false,
    });
    const settings = inUse(output).filter((line) => line.trim() !== "");
    expect(settings.length, output).toBeGreaterThan(0);
    const lines = lowPowerLines(output);
    for (const { line, understood } of lines) expect(understood, `${line}\n\n${output}`).toBe(true);
    if (lines.length > 0) {
      expect(lowPowerIn(output), output).toBeTypeOf("boolean");
      return;
    }
    // Neither line: the app reads Low Power Mode as off.
    expect(lowPowerIn(output), output).toBeUndefined();
    expect(await readLowPower("darwin", (_file, _args, _options, done) => done(null, output))).toBe(
      false,
    );
  });
});
