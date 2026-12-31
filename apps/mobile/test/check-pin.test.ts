// `pnpm mobile:check` pins one time zone and one locale for the checks and the Simulator (#945),
// whatever the shell's. Every subprocess but Node's own is a stand-in. No Simulator or
// driver runs. The checks' side is read by a real Node run with the environment the checks get.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const io = vi.hoisted(() => {
  const device = "6E2B0D41-0945-4000-8000-0000000000B2";
  const runtimes = JSON.stringify({
    runtimes: [
      {
        identifier: "SimRuntime.iOS.test",
        version: "27",
        isAvailable: true,
        supportedDeviceTypes: [{ name: "iPhone 17", identifier: "test-phone" }],
      },
    ],
  });
  type Result = { status: number | null; stdout: string; stderr: string };
  const ok = (stdout = ""): Result => ({ status: 0, stdout, stderr: "" });
  return {
    closeEngine: vi.fn(async () => {}),
    device,
    /** What the device answers for its own TZ, and whether its first command finds it shut down. */
    simulator: {
      zone: ok("UTC\n"),
      shutDownOnce: false,
      spawnNotBootedOnce: false,
    },
    real: { spawnSync: null as unknown as (...args: unknown[]) => Result },
    execFileSync: vi.fn((_command: string, args: string[], _options?: object) => {
      if (args[0] === "-o") return "Sat Nov 28 08:20:00 2026";
      if (args[1] === "list" && args[2] === "runtimes") return runtimes;
      if (args[1] === "list" && args[2] === "devices")
        return JSON.stringify({
          devices: {
            runtime: [
              { udid: device, name: `Clawtrate checks ${"45".repeat(24)}`, state: "Booted" },
            ],
          },
        });
      if (args[1] === "create") return device;
      return "";
    }),
    spawn: vi.fn((_command: string, _args: string[], _options: { env: NodeJS.ProcessEnv }) => {
      const child = new EventEmitter() as EventEmitter & { pid: number };
      child.pid = 0;
      setImmediate(() => child.emit("exit", 0));
      return child;
    }),
    spawnSync: vi.fn((command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      // The checks' side: Node itself, with the environment it was given.
      if (command === process.execPath && args[0] === "-e")
        return io.real.spawnSync(command, args, options);
      if (command !== "xcrun") return ok();
      if (args[1] === "getenv") return io.simulator.zone;
      if (args[1] === "spawn" && args[4] === "read") return ok("en_US\n");
      if (args[1] === "list" && args[2] === "devices")
        return ok(
          JSON.stringify({
            devices: {
              runtime: [
                { udid: device, name: `Clawtrate checks ${"45".repeat(24)}`, state: "Shutdown" },
              ],
            },
          }),
        );
      if (args[1] === "ui" && io.simulator.shutDownOnce) {
        io.simulator.shutDownOnce = false;
        return {
          status: 149,
          stdout: "",
          stderr: "Unable to lookup in current state: Shutdown\n",
        };
      }
      if (args[1] === "spawn" && args[6] === "AppleLanguages" && io.simulator.spawnNotBootedOnce) {
        io.simulator.spawnNotBootedOnce = false;
        return {
          status: 149,
          stdout: "",
          stderr:
            "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\n" +
            "Process spawn via launchd failed because device is not booted.\n",
        };
      }
      return ok();
    }),
  };
});

vi.mock("node:child_process", async (actual) => {
  io.real.spawnSync = (await actual<typeof ChildProcess>())
    .spawnSync as unknown as typeof io.real.spawnSync;
  return { execFileSync: io.execFileSync, spawnSync: io.spawnSync, spawn: io.spawn };
});
vi.mock("node:fs", () => ({
  existsSync: () => true,
  mkdtempSync: (prefix: string) => `${prefix}check-pin`,
  readdirSync: () => [],
  readFileSync: () => {
    throw new Error("No earlier run");
  },
  writeFileSync: () => {},
  renameSync: () => {},
  rmSync: vi.fn(),
}));
vi.mock("node:crypto", () => ({ randomBytes: () => Buffer.alloc(24, 0x45) }));
vi.mock("node:net", () => ({
  createServer: () => ({
    listen: (_port: number, _host: string, done: () => void) => done(),
    address: () => ({ port: 47000 }),
    close: (done: () => void) => done(),
  }),
}));
vi.mock("../simulator/engine-fixture.ts", () => ({
  serveEngine: async () => ({
    url: "ws://127.0.0.1:47002/ws",
    credential: "check-pin-secret",
    close: io.closeEngine,
  }),
}));
vi.mock("../scripts/build.ts", () => ({
  APP_PATH: "/check-pin/Clawtrate.app",
  BUILD_DIR: "/check-pin/build",
  BUNDLE_ID: "dev.clawtrate.mobile",
}));
vi.mock("../scripts/xcode.ts", () => ({ findDeveloperDir: () => "/check-pin/Xcode" }));

import { main } from "../scripts/check.ts";

/** A shell that sets its own zone and locale every way Node or simctl would take them. */
const SHELL = {
  TZ: "Asia/Tokyo",
  LC_ALL: "en_GB.UTF-8",
  LC_MESSAGES: "de_DE.UTF-8",
  LANG: "en_GB.UTF-8",
  SIMCTL_CHILD_TZ: "Asia/Tokyo",
};

/** Each `xcrun simctl` the run made, by its arguments, with the environment it had. */
const simctlRuns = () =>
  [...io.execFileSync.mock.calls, ...io.spawnSync.mock.calls]
    .filter(([command]) => command === "xcrun")
    .map(([, args, options]) => ({
      args: (args as string[]).slice(1),
      env: (options as { env?: NodeJS.ProcessEnv }).env,
    }));
const setupRuns = () =>
  io.spawnSync.mock.calls
    .filter(([command]) => command === "xcrun")
    .map(([, args]) => args.slice(1))
    .filter((args) => !["shutdown", "delete"].includes(args[0]!));

// On Windows, Node takes the person's own locale, not LC_ALL, and the checks run only on a Mac.
describe.skipIf(process.platform === "win32")("the Simulator check's time zone and locale", () => {
  const device = io.device;
  let exitCode: typeof process.exitCode;
  let before: Record<"SIGINT" | "SIGTERM", ReturnType<typeof process.listeners>>;
  let logged: MockInstance<typeof console.log>;

  beforeEach(() => {
    vi.clearAllMocks();
    io.simulator.zone = { status: 0, stdout: "UTC\n", stderr: "" };
    io.simulator.shutDownOnce = false;
    io.simulator.spawnNotBootedOnce = false;
    vi.stubEnv("JAVA_HOME", "/check-pin/java");
    for (const [name, value] of Object.entries(SHELL)) vi.stubEnv(name, value);
    before = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
    exitCode = process.exitCode;
    logged = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      for (const listener of process.listeners(signal))
        if (!before[signal].includes(listener)) process.removeListener(signal, listener);
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
    logged.mockRestore();
  });

  it("are UTC and en_US for the checks, whatever the shell sets", async () => {
    expect(await main()).toBe(0);
    expect(io.spawn).toHaveBeenCalledTimes(1);
    const checks = io.spawn.mock.calls[0]![2].env;
    expect(checks).toMatchObject({ TZ: "UTC", LC_ALL: "en_US.UTF-8", SIMCTL_CHILD_TZ: "UTC" });
    // LC_ALL decides Node's locale over these, which stay as the shell set them.
    expect(checks).toMatchObject({ LC_MESSAGES: "de_DE.UTF-8", LANG: "en_GB.UTF-8" });
    expect(logged).toHaveBeenCalledWith(
      "Time zone and locale, on the checks and the Simulator: UTC, en-US",
    );
  });

  it("#3443: give the driver's Java a temp folder of the run's own, removed once nothing uses it", async () => {
    vi.stubEnv("MAESTRO_OPTS", "-Xmx2g");
    const temp = join(tmpdir(), "clawtrate-maestro-check-pin");
    const listing = (args: string[]) => args[0] === "-axww";
    // Maestro's runner, left behind, still writes there for a while after the device's deletion.
    let leftover = 2;
    const original = io.execFileSync.getMockImplementation()!;
    io.execFileSync.mockImplementation((command, args, options) =>
      listing(args) && leftover-- > 0
        ? `xcodebuild test-without-building -derivedDataPath ${temp}/output\n`
        : original(command, args, options),
    );
    try {
      expect(await main()).toBe(0);
    } finally {
      io.execFileSync.mockImplementation(original);
    }
    expect(io.spawn.mock.calls[0]![2].env).toMatchObject({
      MAESTRO_OPTS: `-Xmx2g -Djava.io.tmpdir=${temp}`,
      CLAWTRATE_IOS_MAESTRO_TEMP: temp,
    });
    const lists = io.execFileSync.mock.calls.flatMap(([, args], index) =>
      listing(args) ? [io.execFileSync.mock.invocationCallOrder[index]!] : [],
    );
    const removed = vi.mocked(rmSync).mock.calls.findIndex(([path]) => path === temp);
    expect(lists).toHaveLength(3);
    expect(vi.mocked(rmSync).mock.invocationCallOrder[removed]).toBeGreaterThan(lists.at(-1)!);
  });

  it("are the device's from its boot, and every simctl the run makes carries the zone", async () => {
    expect(await main()).toBe(0);
    const runs = simctlRuns();
    expect(runs.map((run) => run.args[0])).toContain("boot");
    for (const run of runs) expect(run.env?.SIMCTL_CHILD_TZ, run.args.join(" ")).toBe("UTC");
  });

  it("#3707: runs the requested tests once on the engine without collecting them first", async () => {
    const args = ["--testNamePattern=F-020:", "--bail=1"];
    expect(await main(args)).toBe(0);
    expect(io.execFileSync.mock.calls.some(([, options]) => options[0] === "list")).toBe(false);
    expect(io.spawn).toHaveBeenCalledOnce();
    const [, command, options] = io.spawn.mock.calls[0]!;
    expect(command).toEqual(["run", "--root", join(import.meta.dirname, "../simulator"), ...args]);
    expect(options.env).toMatchObject({
      CLAWTRATE_IOS_ENGINE: "ws://127.0.0.1:47002/ws",
      CLAWTRATE_IOS_ENGINE_CREDENTIAL: "check-pin-secret",
    });
    expect(io.closeEngine).toHaveBeenCalledOnce();
  });

  it("#3707: a driver that cannot start still closes the engine and removes the device", async () => {
    io.spawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { pid: 0 });
      setImmediate(() => child.emit("error", new Error("Driver unavailable")));
      return child;
    });
    await expect(main([])).rejects.toThrow("Driver unavailable");
    expect(io.closeEngine).toHaveBeenCalledOnce();
    expect(simctlRuns().some(({ args }) => args[0] === "delete" && args[1] === io.device)).toBe(
      true,
    );
  });

  it("#2074: a failed check gives the run its status, and still closes the engine and removes the device", async () => {
    io.spawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { pid: 0 });
      setImmediate(() => child.emit("exit", 1));
      return child;
    });
    expect(await main([])).toBe(1);
    expect(io.spawn).toHaveBeenCalledOnce();
    expect(io.closeEngine).toHaveBeenCalledOnce();
    expect(simctlRuns().some(({ args }) => args[0] === "delete" && args[1] === io.device)).toBe(
      true,
    );
  });

  it("#2074: a run stopped during its checks stops only their group, and still closes the engine and removes the device", async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4242 });
    io.spawn.mockImplementationOnce(() => {
      setImmediate(() => {
        for (const stop of process.listeners("SIGINT"))
          if (!before.SIGINT.includes(stop)) stop("SIGINT");
      });
      return child;
    });
    const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      setImmediate(() => child.emit("exit", null, signal));
      return true;
    });
    try {
      expect(await main([])).toBe(130);
      expect(kill.mock.calls).toEqual([[-4242, "SIGTERM"]]);
    } finally {
      kill.mockRestore();
    }
    expect(io.closeEngine).toHaveBeenCalledOnce();
    expect(simctlRuns().some(({ args }) => args[0] === "delete" && args[1] === io.device)).toBe(
      true,
    );
  });

  it("set the device's locale and compare both sides before the app is installed", async () => {
    expect(await main()).toBe(0);
    expect(setupRuns()).toEqual([
      ["boot", device],
      ["bootstatus", device, "-b"],
      ["ui", device, "appearance", "light"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLocale", "-string", "en_US"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLanguages", "-array", "en-US"],
      ["getenv", device, "TZ"],
      ["spawn", device, "defaults", "read", "-globalDomain", "AppleLocale"],
      ["install", device, "/check-pin/Clawtrate.app"],
    ]);
  });

  it("go with a device booted once more (#1077)", async () => {
    io.simulator.shutDownOnce = true;
    expect(await main()).toBe(0);
    const boots = simctlRuns().filter((run) => run.args[0] === "boot");
    expect(boots).toHaveLength(2);
    for (const boot of boots) expect(boot.env?.SIMCTL_CHILD_TZ).toBe("UTC");
  });

  it("boot once more and redo appearance and locale writes when spawn reports the device not booted (#2043)", async () => {
    io.simulator.spawnNotBootedOnce = true;
    expect(await main()).toBe(0);
    const boots = simctlRuns().filter((run) => run.args[0] === "boot");
    expect(boots).toHaveLength(2);
    for (const boot of boots) expect(boot.env?.SIMCTL_CHILD_TZ).toBe("UTC");
    expect(setupRuns()).toEqual([
      ["boot", device],
      ["bootstatus", device, "-b"],
      ["ui", device, "appearance", "light"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLocale", "-string", "en_US"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLanguages", "-array", "en-US"],
      ["list", "devices", device, "-j"],
      ["boot", device],
      ["bootstatus", device, "-b"],
      ["ui", device, "appearance", "light"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLocale", "-string", "en_US"],
      ["spawn", device, "defaults", "write", "-globalDomain", "AppleLanguages", "-array", "en-US"],
      ["getenv", device, "TZ"],
      ["spawn", device, "defaults", "read", "-globalDomain", "AppleLocale"],
      ["install", device, "/check-pin/Clawtrate.app"],
    ]);
  });

  it("fail the run in one line naming both when the device has no zone of its own, before the install", async () => {
    io.simulator.zone = { status: 0, stdout: "\n", stderr: "" };
    await expect(main()).rejects.toThrow(
      "The Simulator didn't take the checks' time zone and locale (#945): " +
        "the checks have UTC and en-US, the Simulator has no TZ and en-US.",
    );
    expect(setupRuns().map((args) => args[0])).not.toContain("install");
    expect(io.spawn).not.toHaveBeenCalled();
    // The device is still removed.
    expect(simctlRuns().map((run) => run.args[0])).toEqual(
      expect.arrayContaining(["shutdown", "delete"]),
    );
  });

  it("fail the run when the device's zone is another one", async () => {
    io.simulator.zone = { status: 0, stdout: "Asia/Tokyo\n", stderr: "" };
    await expect(main()).rejects.toThrow(
      "the checks have UTC and en-US, the Simulator has Asia/Tokyo and en-US.",
    );
    expect(io.spawn).not.toHaveBeenCalled();
  });
});
