// What the Simulator checks leave in Maestro's temp folder once its runs end (#3443).

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screenText } from "../simulator/harness.ts";

const OUTPUT = "maestro_xctestrunner_xcodebuild_output";

/** A stand-in for Maestro: it leaves runner output as Maestro does, and the first run waits for `release`. */
const FAKE_MAESTRO = `#!/bin/sh
temp="$CLAWTRATE_IOS_MAESTRO_TEMP"
mkdir "$temp/${OUTPUT}$$" && echo log > "$temp/${OUTPUT}$$/log"
if mkdir "$temp/held" 2>/dev/null; then
  while [ ! -e "$temp/release" ]; do sleep 0.05; done
fi
echo '{}'
`;

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Maestro's runner output", () => {
  it("#3443: is removed from the run's temp folder once no Maestro run is left, and nothing else is", async () => {
    const temp = mkdtempSync(join(tmpdir(), "maestro-temp-"));
    const bin = mkdtempSync(join(tmpdir(), "maestro-bin-"));
    dirs.push(temp, bin);
    const maestro = join(bin, "maestro");
    writeFileSync(maestro, FAKE_MAESTRO, { mode: 0o700 });
    mkdirSync(join(temp, "other"));
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", maestro);
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_HIERARCHY_PORT", "7123");
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO_TEMP", temp);
    const outputs = () => readdirSync(temp).filter((name) => name.startsWith(OUTPUT));

    const first = screenText();
    await expect.poll(() => existsSync(join(temp, "held"))).toBe(true);
    await screenText();
    // The first run still uses its folder, so neither is removed yet.
    expect(outputs()).toHaveLength(2);

    writeFileSync(join(temp, "release"), "");
    await first;
    expect(outputs()).toEqual([]);
    expect(readdirSync(temp).sort()).toEqual(["held", "other", "release"]);
  });
});
