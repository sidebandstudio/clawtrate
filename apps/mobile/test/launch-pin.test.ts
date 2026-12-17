// Every way the checks start the app passes the checks' time zone to it (#945): the first launch,
// `activate()` and the launch once more after the app switcher. Each runs `xcrun simctl launch`
// with the environment `pnpm mobile:check` gives the checks, which holds `SIMCTL_CHILD_TZ`. Here
// `xcrun` is a stand-in that writes down each run and the zone it got; no Simulator runs.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { CHECKS_ENV, SIMULATOR_ENV } from "../scripts/pin.ts";
import { activate, backInFront, launch } from "../simulator/harness.ts";

const DEVICE = "3D7F5A20-0945-4000-8000-0000000000C3";
const BUNDLE = "dev.clawtrate.mobile";
const GATEWAY = "ws://127.0.0.1:47001";
const INSTANCE = "ios-454545454545";

// Made by the suite, so where it is skipped there is none to remove.
let log: string;
let reports: string;

/** The runs of `xcrun simctl` the stand-in saw: the zone each got, and its subcommand's arguments. */
const runs = () =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [zone, args] = line.split("|");
      return { zone, args: args!.split(" ").slice(1) };
    });

// The stand-in is a shell script, and the Simulator checks run only on a Mac.
describe.skipIf(process.platform === "win32")("each launch of the app", () => {
  beforeAll(() => {
    const dir = tempDir("launch-pin-");
    log = join(dir, "runs");
    reports = join(dir, "reports");
    mkdirSync(reports);
    // The device's process list shows the app as 4242, and `launch` says it started it as 4242.
    writeFileSync(
      join(dir, "xcrun"),
      [
        "#!/bin/sh",
        `printf '%s|%s\\n' "\${SIMCTL_CHILD_TZ-unset}" "$*" >> '${log}'`,
        'case "$2" in',
        `  spawn) printf 'PID\\tStatus\\tLabel\\n4242\\t0\\tUIKitApplication:${BUNDLE}[1b2c][rb-legacy]\\n' ;;`,
        `  launch) echo '${BUNDLE}: 4242' ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(dir, "xcrun"), 0o755);
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", DEVICE);
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", BUNDLE);
    vi.stubEnv("CLAWTRATE_IOS_INSTANCE", INSTANCE);
    // What `pnpm mobile:check` gives the checks.
    for (const [name, value] of Object.entries({ ...SIMULATOR_ENV, ...CHECKS_ENV }))
      vi.stubEnv(name, value);
  });

  afterAll(() => vi.unstubAllEnvs());

  it("passes the checks' time zone to the app: the first launch, activate() and the launch once more", async () => {
    launch({ devGateway: GATEWAY });
    activate();
    let waits = 0;
    const notices: string[] = [];
    await backInFront(
      async () => {
        // Home doesn't show the first time, so the app is launched once more.
        if (++waits === 1) throw new Error("Home didn't show");
      },
      {
        since: Date.now() - 60_000,
        before: { pid: "4242" },
        annotate: async (message) => void notices.push(message),
        reports: [reports],
      },
    );
    const started = {
      zone: "UTC",
      args: [
        "launch",
        DEVICE,
        BUNDLE,
        "-ClawtrateDevGatewayURL",
        GATEWAY,
        "-ClawtrateDevGatewayInstance",
        INSTANCE,
        "-clawtrate.homeRecent",
        "on",
      ],
    };
    expect(runs().filter((run) => run.args[0] === "launch")).toEqual([started, started, started]);
    // So does every other simctl run the checks make.
    expect(runs().filter((run) => run.zone !== "UTC")).toEqual([]);
    expect(notices).toHaveLength(2);
  });
});
