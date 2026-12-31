// The iPhone checks' time zone and locale (#945). The checks work out the stamps they expect in
// Node, so Node must follow the checks' variables whatever a shell sets: that is proven here with
// real Node runs. The Simulator's side is proven against a stand-in for `xcrun simctl`; whether a
// device takes it is shown only by a run in CI.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import type { SimctlResult } from "../scripts/boot.ts";
import {
  CHECKS_ENV,
  checksSetting,
  deviceSetting,
  localeCommands,
  pinDiffers,
  SIMULATOR_ENV,
} from "../scripts/pin.ts";

const FORMAT = pathToFileURL(join(import.meta.dirname, "../../../packages/ui/src/format.ts")).href;
const DEVICE = "9A3C61D2-0945-4000-8000-0000000000A1";

/** A shell with nothing of its own set for a zone or a locale. */
const BARE: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(TZ|LANG|LC_.*)$/.test(name)),
);

/** Shells that would each change a stamp, as a person's or a runner's may. */
const SHELLS: Record<string, NodeJS.ProcessEnv> = {
  "TZ=Asia/Tokyo LC_ALL=en_GB.UTF-8": { TZ: "Asia/Tokyo", LC_ALL: "en_GB.UTF-8" },
  "LANG=en_GB.UTF-8": { LANG: "en_GB.UTF-8" },
  "LC_MESSAGES=de_DE.UTF-8 LANG=en_GB.UTF-8": { LC_MESSAGES: "de_DE.UTF-8", LANG: "en_GB.UTF-8" },
  "TZ=America/New_York LC_TIME=en_GB.UTF-8": { TZ: "America/New_York", LC_TIME: "en_GB.UTF-8" },
  "TZ= LC_ALL=": { TZ: "", LC_ALL: "" },
  "nothing set": {},
};

/** The stamp and the row time of a message stored at 23:53 UTC, read at 00:18 UTC (#945). */
function stamps(env: NodeJS.ProcessEnv): [string, string] {
  // The stamps use none of @clawtrate/core, which format.ts imports for another function.
  // Loading all of its TypeScript cost each child three times its other work, and a busy machine
  // slowed that past a case's limit (#3309), so the child gets a stand-in for it.
  const script = [
    'import { registerHooks } from "node:module";',
    "registerHooks({",
    '  resolve: (specifier, context, next) => specifier === "@clawtrate/core"',
    '    ? { url: "data:text/javascript,export const computerOn = null, loopbackHost = null;", shortCircuit: true }',
    "    : next(specifier, context),",
    "});",
    `const { stampTime, rowTime } = await import(${JSON.stringify(FORMAT)});`,
    "const at = Date.UTC(2026, 10, 26, 23, 53), now = Date.UTC(2026, 10, 27, 0, 18);",
    "console.log(JSON.stringify([stampTime(at, now), rowTime(at, at + 60_000)]));",
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env,
    encoding: "utf8",
  });
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as [string, string];
}

const answer = (stdout: string): SimctlResult => ({ status: 0, stdout, stderr: "" });

/** A stand-in for `xcrun simctl` that gives these results in turn, with each run and limit. */
function simctl(...results: SimctlResult[]) {
  const runs: string[][] = [];
  const limits: number[] = [];
  const run = (args: string[], limitMs: number) => {
    runs.push(args);
    limits.push(limitMs);
    const result = results[runs.length - 1];
    if (!result) throw new Error(`simctl ran ${runs.length} times`);
    return result;
  };
  return { runs, limits, run };
}

// On Windows, Node takes the person's own locale, not LC_ALL, and the checks run only on a Mac.
const onPosix = it.skipIf(process.platform === "win32");

describe("the checks' time zone and locale", () => {
  it("are UTC and en_US, on the checks and on every simctl the run makes", () => {
    expect(CHECKS_ENV).toEqual({ TZ: "UTC", LC_ALL: "en_US.UTF-8" });
    expect(SIMULATOR_ENV).toEqual({ SIMCTL_CHILD_TZ: "UTC" });
  });

  for (const [name, shell] of Object.entries(SHELLS))
    onPosix(`decide Node's zone, locale and stamps over a shell with ${name}`, () => {
      const env = { ...BARE, ...shell, ...CHECKS_ENV };
      expect(checksSetting(env)).toEqual({ zone: "UTC", locale: "en-US" });
      expect(stamps(env)).toEqual(["Yesterday 11:53 PM", "11:53 PM"]);
    });

  onPosix("would differ without them, so the shells above would change a stamp", () => {
    expect(stamps({ ...BARE, TZ: "UTC", LC_ALL: "en_GB.UTF-8" })).toEqual([
      "Yesterday 23:53",
      "23:53",
    ]);
    expect(stamps({ ...BARE, TZ: "Asia/Tokyo", LC_ALL: "en_US.UTF-8" })).toEqual([
      "Today 8:53 AM",
      "8:53 AM",
    ]);
    expect(checksSetting({ ...BARE, LC_MESSAGES: "de_DE.UTF-8", LANG: "en_GB.UTF-8" })).toEqual({
      zone: expect.any(String),
      locale: "de-DE",
    });
  });
});

describe("the Simulator's locale", () => {
  it("is written to the device's global domain, its locale and then its language", () => {
    expect(localeCommands(DEVICE)).toEqual([
      ["spawn", DEVICE, "defaults", "write", "-globalDomain", "AppleLocale", "-string", "en_US"],
      ["spawn", DEVICE, "defaults", "write", "-globalDomain", "AppleLanguages", "-array", "en-US"],
    ]);
  });
});

describe("the device's time zone and locale", () => {
  it("are its environment's TZ and its global domain's AppleLocale", () => {
    const device = simctl(answer("UTC\n"), answer("en_US\n"));
    expect(deviceSetting(DEVICE, device.run)).toEqual({ zone: "UTC", locale: "en-US" });
    expect(device.runs).toEqual([
      ["getenv", DEVICE, "TZ"],
      ["spawn", DEVICE, "defaults", "read", "-globalDomain", "AppleLocale"],
    ]);
    expect(device.limits).toEqual([6 * 60_000, 6 * 60_000]);
  });

  it("are none where simctl finds none", () => {
    const device = simctl(answer("\n"), {
      status: 1,
      stdout: "",
      stderr: "The domain/default pair does not exist\n",
    });
    expect(deviceSetting(DEVICE, device.run)).toEqual({ zone: null, locale: null });
  });

  it("fail when a read is stopped at its limit", () => {
    const stopped = {
      status: null,
      stdout: "",
      stderr: "",
      error: Object.assign(new Error("spawnSync xcrun ETIMEDOUT"), { code: "ETIMEDOUT" }),
    };
    const device = simctl(stopped);
    expect(() => deviceSetting(DEVICE, device.run)).toThrow(
      `simctl getenv ${DEVICE} TZ: spawnSync xcrun ETIMEDOUT`,
    );
  });
});

describe("the two sides compared", () => {
  const checks = { zone: "UTC", locale: "en-US" };

  it("say nothing when they agree", () => {
    expect(pinDiffers(checks, { zone: "UTC", locale: "en-US" })).toBeNull();
  });

  it("name both in one line when the device has no zone of its own", () => {
    expect(pinDiffers(checks, { zone: null, locale: "en-US" })).toBe(
      "The Simulator didn't take the checks' time zone and locale (#945): " +
        "the checks have UTC and en-US, the Simulator has no TZ and en-US.",
    );
  });

  it("name both when the zone or the locale differs", () => {
    expect(pinDiffers(checks, { zone: "America/New_York", locale: "en-US" })).toContain(
      "the checks have UTC and en-US, the Simulator has America/New_York and en-US.",
    );
    expect(pinDiffers(checks, { zone: "UTC", locale: "en-GB" })).toContain(
      "the Simulator has UTC and en-GB.",
    );
    expect(pinDiffers(checks, { zone: "UTC", locale: null })).toContain(
      "the Simulator has UTC and no AppleLocale.",
    );
    expect(
      pinDiffers({ zone: "Asia/Tokyo", locale: "en-US" }, { zone: "UTC", locale: "en-US" }),
    ).toContain("the checks have Asia/Tokyo and en-US, the Simulator has UTC and en-US.");
  });
});
