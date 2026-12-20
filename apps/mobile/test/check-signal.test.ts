// `pnpm mobile:check` stopped by a signal before it starts the driver: nothing is
// spawned, and only its own device and instance are removed. Every subprocess,
// file and socket is a mock; no Simulator, gateway or process is touched.
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => {
  const device = "41D5162E-6110-4853-98C5-0B53076DE619";
  const name = `Clawtrate checks ${"11".repeat(24)}`;
  const simulator = { interruptCreate: false, duplicate: false };
  const engineClose = vi.fn(async () => {});
  const titles = [
    "the iOS app > F-535: bot pictures",
    "the iOS app > F-059: context use",
    "the iOS app > on iPhone, long names: a long pinned name",
  ];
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
  return {
    device,
    name,
    simulator,
    titles,
    serveEngine: vi.fn(async () => ({
      url: "ws://127.0.0.1:47002",
      credential: "check-signal-engine",
      close: engineClose,
    })),
    engineClose,
    execFileSync: vi.fn((command: string, args: string[]) => {
      if (
        command === process.execPath &&
        args[0] === join(import.meta.dirname, "../../../node_modules/vitest/vitest.mjs") &&
        args[1] === "list"
      ) {
        const pattern = args
          .find((arg) => arg.startsWith("--testNamePattern="))
          ?.slice("--testNamePattern=".length);
        const selected = pattern
          ? titles.filter((title) => new RegExp(pattern).test(title))
          : titles;
        return JSON.stringify(selected.map((name) => ({ name })));
      }
      if (args[0] === "-o") return "Thu Nov 19 08:20:00 2026";
      if (args[1] === "list" && args[2] === "runtimes") return runtimes;
      if (args[1] === "list" && args[2] === "devices") {
        const own = { udid: device, name, state: "Booted" };
        const other = { ...own, udid: "2091D612-BBED-47BC-B81C-241416358691" };
        return JSON.stringify({
          devices: {
            runtime: [own, { ...other, name: simulator.duplicate ? name : "Another device" }],
          },
        });
      }
      if (args[1] === "create") {
        if (simulator.interruptCreate) throw new Error("Interrupted while creating the device");
        return device;
      }
      return "";
    }),
    spawn: vi.fn(),
    spawnSync: vi.fn((command?: string, args?: string[], _options?: object) => ({
      status: 0,
      // The time zone and locale both sides have (#945): the checks' Node, then the device's.
      stdout:
        command === process.execPath && args?.[0] === "-e"
          ? '["UTC","en-US"]'
          : args?.[1] === "getenv"
            ? "UTC\n"
            : args?.[4] === "read"
              ? "en_US\n"
              : "",
      stderr: "",
    })),
    writeFileSync: vi.fn((_path: string, _data: string) => {}),
    rmSync: vi.fn((_path: string, _options?: object) => {}),
    saveDevLogs: vi.fn(),
  };
});

vi.mock("node:child_process", () => ({
  execFileSync: io.execFileSync,
  spawnSync: io.spawnSync,
  spawn: io.spawn,
}));
vi.mock("node:fs", () => ({
  existsSync: () => true,
  mkdtempSync: (prefix: string) => `${prefix}check-signal`,
  readdirSync: () => [],
  readFileSync: () => {
    throw new Error("No earlier run");
  },
  writeFileSync: io.writeFileSync,
  renameSync: () => {},
  rmSync: io.rmSync,
}));
vi.mock("node:crypto", () => ({ randomBytes: () => Buffer.alloc(24, 0x11) }));
// The loopback port for the driver's settings: the signal comes while it closes.
vi.mock("node:net", () => ({
  createServer: () => ({
    listen: (_port: number, host: string, done: () => void) => {
      expect(host).toBe("127.0.0.1");
      done();
    },
    address: () => ({ port: 47000 }),
    close: (done: () => void) => {
      process.emit("SIGINT", "SIGINT");
      done();
    },
  }),
}));
vi.mock("../../desktop/src/host/runtime.ts", () => ({
  readDevConnection: () => ({ url: "ws://127.0.0.1:47001", token: "check-signal-token" }),
}));
vi.mock("../simulator/harness.ts", () => ({ saveDevLogs: io.saveDevLogs }));
vi.mock("../scripts/build.ts", () => ({
  APP_PATH: "/check-signal/Clawtrate.app",
  BUILD_DIR: "/check-signal/build",
  BUNDLE_ID: "dev.clawtrate.mobile",
}));
vi.mock("../scripts/xcode.ts", () => ({ findDeveloperDir: () => "/check-signal/Xcode" }));
vi.mock("../simulator/engine-fixture.ts", () => ({ serveEngine: io.serveEngine }));

import { JOBS, enginePattern } from "../simulator/jobs.ts";
import { main } from "../scripts/check.ts";

describe("the Simulator check stopped early", () => {
  const run = "11".repeat(24);
  const gatewayCommand = (action: "start" | "reset", withPictures = false) => [
    process.execPath,
    [
      join(import.meta.dirname, "../../../tools/dev-gateway/src/cli.ts"),
      action,
      "--instance",
      `ios-${run.slice(0, 12)}`,
      "--run-id",
      run,
      ...(action === "start" ? ["--no-coding-agent"] : []),
      ...(action === "start" && withPictures ? ["--with-images", "--with-message-tool"] : []),
    ],
  ];
  const calls = () => io.spawnSync.mock.calls.map((call) => (call as unknown[]).slice(0, 2));
  /** The device's locale, then both sides' time zone and locale, before the install (#945). */
  const pin = [
    [
      "xcrun",
      [
        "simctl",
        "spawn",
        io.device,
        "defaults",
        "write",
        "-globalDomain",
        "AppleLocale",
        "-string",
        "en_US",
      ],
    ],
    [
      "xcrun",
      [
        "simctl",
        "spawn",
        io.device,
        "defaults",
        "write",
        "-globalDomain",
        "AppleLanguages",
        "-array",
        "en-US",
      ],
    ],
    [process.execPath, ["-e", expect.any(String)]],
    ["xcrun", ["simctl", "getenv", io.device, "TZ"]],
    ["xcrun", ["simctl", "spawn", io.device, "defaults", "read", "-globalDomain", "AppleLocale"]],
  ];
  let before: Record<"SIGINT" | "SIGTERM", ReturnType<typeof process.listeners>>;
  let exitCode: typeof process.exitCode;

  beforeEach(() => {
    vi.clearAllMocks();
    io.simulator.interruptCreate = false;
    io.simulator.duplicate = false;
    vi.stubEnv("JAVA_HOME", "/check-signal/java");
    before = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
    exitCode = process.exitCode;
  });

  afterEach(() => {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      for (const listener of process.listeners(signal))
        if (!before[signal].includes(listener)) process.removeListener(signal, listener);
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
  });

  it.each([
    ["the focused picture check", "F-535:", true],
    ["another focused check", "F-059:", false],
  ] as const)(
    "starts the gateway with the tools selected for %s",
    async (_case, pattern, withPictures) => {
      expect(await main([`--testNamePattern=${pattern}`])).toBe(130);
      expect(calls()).toContainEqual(gatewayCommand("start", withPictures));
    },
  );

  it("runs an engine job's checks with the engine started and closed, and no gateway started", async () => {
    const legacy = io.titles.splice(0);
    io.titles.push(
      "the iOS app > on the engine: F-003 F-009: connecting, can't reach and Machines",
      "the iOS app > on the engine: F-648: Regenerate name",
    );
    try {
      // Every check is on the engine: no numbered job is left for a gateway's.
      expect(JOBS).toEqual([]);
      // One engine job taking every check on the engine.
      expect(await main([`--testNamePattern=${enginePattern(1, [[]])}`])).toBe(130);
      expect(io.serveEngine).toHaveBeenCalledOnce();
      expect(io.engineClose).toHaveBeenCalled();
      expect(calls()).not.toContainEqual(gatewayCommand("start"));
      expect(
        calls().filter(
          ([command, args]) => command === process.execPath && (args as string[])[1] === "start",
        ),
      ).toEqual([]);
    } finally {
      io.titles.splice(0, io.titles.length, ...legacy);
    }
  });

  it("starts no driver after a SIGINT that comes while it finds its loopback port, and removes only its own device and instance", async () => {
    io.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit("exit", 0));
      return child;
    });
    const logged = vi.spyOn(console, "log");
    expect(await main([])).toBe(130);
    // The install is timed apart from the appearance command.
    expect(logged).toHaveBeenCalledWith(`simctl install ${io.device} took 0 s`);
    logged.mockRestore();
    expect(io.spawn).not.toHaveBeenCalled();
    expect(io.saveDevLogs).toHaveBeenCalledWith(`ios-${run.slice(0, 12)}`, run);
    expect(io.saveDevLogs.mock.invocationCallOrder[0]).toBeLessThan(
      io.spawnSync.mock.invocationCallOrder.at(-1)!,
    );
    expect(calls()).toEqual([
      ["xcrun", ["simctl", "boot", io.device]],
      ["xcrun", ["simctl", "bootstatus", io.device, "-b"]],
      ["xcrun", ["simctl", "ui", io.device, "appearance", "light"]],
      ...pin,
      ["xcrun", ["simctl", "install", io.device, "/check-signal/Clawtrate.app"]],
      gatewayCommand("start"),
      ["xcrun", ["simctl", "shutdown", io.device]],
      ["xcrun", ["simctl", "delete", io.device]],
      gatewayCommand("reset"),
    ]);
    // Each setup step, the install among them, is killed outright at its limit, and so is each
    // cleanup step: a hung simctl may ignore SIGTERM.
    const steps = io.spawnSync.mock.calls.filter(([command]) => command === "xcrun");
    expect(steps).toHaveLength(10);
    for (const [, , options] of steps)
      expect(options).toMatchObject({ timeout: expect.any(Number), killSignal: "SIGKILL" });
    // The install's limit is its own, not what is left of the boot's budget.
    expect(steps[7]![2]).toMatchObject({ timeout: 8 * 60_000 });
  });

  it("goes on with the device's deletion and the instance's reset when the cleanup's shutdown is stopped at its limit", async () => {
    io.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      setImmediate(() => child.emit("exit", 0));
      return child;
    });
    const original = io.spawnSync.getMockImplementation()!;
    const stoppedRun = {
      status: null,
      stdout: "",
      stderr: "",
      error: new Error("spawnSync xcrun ETIMEDOUT"),
    };
    io.spawnSync.mockImplementation((...call: unknown[]) =>
      call[0] === "xcrun" && (call[1] as string[])[1] === "shutdown"
        ? (stoppedRun as unknown as ReturnType<typeof original>)
        : original(...(call as Parameters<typeof original>)),
    );
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // The signal decides the run's own code, and a cleanup that failed makes the process's 1.
      expect(await main([])).toBe(130);
      expect(process.exitCode).toBe(1);
      expect(printed).toHaveBeenCalledWith(
        `Could not shut down ${io.name}: spawnSync xcrun ETIMEDOUT`,
      );
      expect(calls().slice(-3)).toEqual([
        ["xcrun", ["simctl", "shutdown", io.device]],
        ["xcrun", ["simctl", "delete", io.device]],
        gatewayCommand("reset"),
      ]);
    } finally {
      io.spawnSync.mockImplementation(original);
      printed.mockRestore();
    }
  });

  it("recovers the named device when creation was interrupted before recording its identifier", async () => {
    io.simulator.interruptCreate = true;
    await expect(main([])).rejects.toThrow("Interrupted while creating the device");
    const create = io.execFileSync.mock.calls.findIndex(([, args]) => args[1] === "create");
    expect(create).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(io.writeFileSync.mock.calls[0]![1])).toMatchObject({
      run,
      device: null,
      deviceName: io.name,
    });
    expect(io.writeFileSync.mock.invocationCallOrder[0]).toBeLessThan(
      io.execFileSync.mock.invocationCallOrder[create]!,
    );
    expect(calls()).toEqual([
      ["xcrun", ["simctl", "shutdown", io.device]],
      ["xcrun", ["simctl", "delete", io.device]],
      gatewayCommand("reset"),
    ]);
    expect(io.rmSync.mock.calls.map(([path]) => path)).toEqual([
      join("/check-signal/build", "check-run.json"),
      join(tmpdir(), "clawtrate-maestro-check-signal"),
    ]);
  });

  it("keeps the run record and leaves both devices alone if the name is ambiguous", async () => {
    io.simulator.interruptCreate = true;
    io.simulator.duplicate = true;
    await expect(main([])).rejects.toThrow("Interrupted while creating the device");
    expect(calls()).toEqual([gatewayCommand("reset")]);
    expect(io.rmSync.mock.calls.map(([path]) => path)).toEqual([
      join(tmpdir(), "clawtrate-maestro-check-signal"),
    ]);
  });

  it.each([
    [
      "retries after the gateway exits before answering",
      "the development gateway exited after 247 s, before it answered",
      false,
      2,
    ],
    [
      "retries a startup timeout only once",
      "timed out after 300 s waiting for the development gateway, which is still running",
      true,
      2,
    ],
    ["does not retry a failed seed", "the seed stopped: the gateway did not respond", true, 1],
    [
      "does not retry an exec policy failure after the gateway answered",
      "the start's exec policy check stopped: the gateway did not respond",
      true,
      1,
    ],
  ] as const)("%s", async (_name, diagnostic, fails, count) => {
    const original = io.spawnSync.getMockImplementation()!;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    let starts = 0;
    io.spawnSync.mockImplementation((...args) => {
      const [command, argv] = args;
      if (command === process.execPath && argv?.[1] === "start" && (++starts === 1 || fails)) {
        return { status: 1, stdout: "", stderr: `${diagnostic}\n  last health check: none\n` };
      }
      return original(...args);
    });
    try {
      if (fails) await expect(main([])).rejects.toThrow("pnpm dev-gateway start failed");
      else expect(await main([])).toBe(130);
      expect(calls().filter(([, args]) => (args as string[])[1] === "start")).toEqual(
        Array.from({ length: count }, () => gatewayCommand("start")),
      );
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(diagnostic));
      const retry = "The development gateway did not answer during startup. Starting it once more.";
      expect(log.mock.calls.flat().filter((line) => line === retry)).toHaveLength(count - 1);
    } finally {
      io.spawnSync.mockImplementation(original);
      log.mockRestore();
      stderr.mockRestore();
    }
  });

  it("says why the dev tool never ran when it can't be started, and that its start failed", async () => {
    const original = io.spawnSync.getMockImplementation()!;
    const spawnFailed = new Error(`spawnSync ${process.execPath} ENOENT`);
    io.spawnSync.mockImplementation((...call: unknown[]) =>
      call[0] === process.execPath && (call[1] as string[])[1] === "start"
        ? ({ status: null, stderr: "", error: spawnFailed } as unknown as ReturnType<
            typeof original
          >)
        : original(...(call as Parameters<typeof original>)),
    );
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(main([])).rejects.toThrow(
        new Error("pnpm dev-gateway start failed; its output above says which step."),
      );
      expect(printed).toHaveBeenCalledWith(`pnpm dev-gateway start: ${spawnFailed.message}`);
      expect(calls()).toEqual([
        ["xcrun", ["simctl", "boot", io.device]],
        ["xcrun", ["simctl", "bootstatus", io.device, "-b"]],
        ["xcrun", ["simctl", "ui", io.device, "appearance", "light"]],
        ...pin,
        ["xcrun", ["simctl", "install", io.device, "/check-signal/Clawtrate.app"]],
        gatewayCommand("start"),
        ["xcrun", ["simctl", "shutdown", io.device]],
        ["xcrun", ["simctl", "delete", io.device]],
        gatewayCommand("reset"),
      ]);
    } finally {
      io.spawnSync.mockImplementation(original);
      printed.mockRestore();
    }
  });
});
