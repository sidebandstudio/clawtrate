// The real `pmset -g` on a Mac (#3406): its settings in use name Low Power Mode in one of the two
// shapes the app reads (`lowpowermode` or `powermode`). If Apple rewords it, this fails in the macos
// job instead of the app silently reading "off". Only that job runs it (CLAWTRATE_REAL_PMSET); it
// only reads, and never changes a setting.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { lowPowerIn, PMSET, PMSET_TIME_LIMIT_MS } from "../../src/main/low-power.ts";

const REAL = process.platform === "darwin" && process.env.CLAWTRATE_REAL_PMSET === "1";

describe.skipIf(!REAL)("#3406: the real pmset -g", () => {
  it("#3406: names Low Power Mode in a shape the app reads", () => {
    const output = execFileSync(PMSET, ["-g"], {
      encoding: "utf8",
      timeout: PMSET_TIME_LIMIT_MS,
      shell: false,
    });
    expect(lowPowerIn(output), output).toBeTypeOf("boolean");
  });
});
