// Interrupt the check while it prepares the driver, and let Vitest end before any test file
// began (#1816). All processes, files and sockets are stand-ins.
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => {
  const device = "41D5162E-6110-4853-98C5-0B53076DE619";
  const name = `Clawtrate checks ${"11".repeat(24)}`;
  const simulator = {
    interruptCreate: false,
    duplicate: false,
    discoveryTimeout: false,
    changed: null as "name" | "identifier" | "type" | "state" | "runtime" | "availability" | null,
    listFailure: null as "timeout" | "incomplete" | null,
  };
  /** Whether the signal comes while the driver's port closes, and whether a test file began. */
  const checks = { interrupt: true, began: false };
  const engineClose = vi.fn(async () => {});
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
    checks,
    serveEngine: vi.fn(async () => ({
      url: "ws://127.0.0.1:47002",
      credential: "check-signal-engine",
      close: engineClose,
    })),
    engineClose,
    execFileSync: vi.fn((_command: string, args: string[], _options?: object) => {
      if (args[0] === "-o") return "Thu Nov 19 08:20:00 2026";
      if (args[1] === "list" && args[2] === "runtimes") {
        if (simulator.discoveryTimeout) throw new Error("spawnSync xcrun ETIMEDOUT");
        return runtimes;
      }
      if (args[1] === "list" && args[2] === "devices") {
        if (simulator.listFailure === "timeout")
          throw Object.assign(new Error("Stopped"), { code: "ETIMEDOUT" });
        const own = {
          udid: device,
          name:
            simulator.listFailure === "incomplete"
              ? undefined
              : simulator.changed === "name"
                ? "Renamed"
                : name,
          state: simulator.changed === "state" ? "Shutdown" : "Booted",
          isAvailable: simulator.changed !== "availability",
          deviceTypeIdentifier: simulator.changed === "type" ? "another-phone" : "test-phone",
        };
        const other = {
          ...own,
          udid:
            simulator.changed === "identifier" ? device : "2091D612-BBED-47BC-B81C-241416358691",
        };
        return JSON.stringify({
          devices: {
            [simulator.changed === "runtime" ? "SimRuntime.iOS.other" : "SimRuntime.iOS.test"]: [
              own,
              { ...other, name: simulator.duplicate ? name : "Another device" },
            ],
          },
        });
      }
      if (args[1] === "create") {
        if (simulator.interruptCreate) throw new Error("Interrupted while creating the device");
        simulator.changed = null;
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
    readFileSync: vi.fn((_file: string): string => {
      throw new Error("No earlier run");
    }),
    writeFileSync: vi.fn((_path: string, _data: string) => {}),
    renameSync: vi.fn((_from: string, _to: string) => {}),
    rmSync: vi.fn((_path: string, _options?: object) => {}),
  };
});

vi.mock("node:child_process", () => ({
  execFileSync: io.execFileSync,
  spawnSync: io.spawnSync,
  spawn: io.spawn,
}));
vi.mock("node:fs", () => ({
  // A test file's start is marked by the stand-in Vitest's `began`.
  existsSync: (path: string) => !path.endsWith("/started") || io.checks.began,
  mkdtempSync: (prefix: string) => `${prefix}check-signal`,
  readdirSync: () => [],
  readFileSync: io.readFileSync,
  mkdirSync: () => {},
  writeFileSync: io.writeFileSync,
  renameSync: io.renameSync,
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
      if (io.checks.interrupt) process.emit("SIGINT", "SIGINT");
      done();
    },
  }),
}));
vi.mock("../scripts/build.ts", () => ({
  APP_PATH: "/check-signal/Clawtrate.app",
  BUILD_DIR: "/check-signal/build",
  BUNDLE_ID: "dev.clawtrate.mobile",
}));
vi.mock("../scripts/xcode.ts", () => ({ findDeveloperDir: () => "/check-signal/Xcode" }));
vi.mock("../simulator/engine-fixture.ts", () => ({ serveEngine: io.serveEngine }));

import { bootEarly, main } from "../scripts/check.ts";

describe("the Simulator check stopped early", () => {
  const run = "11".repeat(24);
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
    io.simulator.discoveryTimeout = false;
    io.simulator.changed = null;
    io.checks.interrupt = true;
    io.checks.began = false;
    io.readFileSync.mockReset();
    vi.stubEnv("CLAWTRATE_IOS_RUNTIME", undefined);
    vi.stubEnv("CLAWTRATE_IOS_DEVICE_TYPE", undefined);
    io.simulator.listFailure = null;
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

  it("#3707: an interrupt while finding the driver port closes the engine and removes only the run's device", async () => {
    const logged = vi.spyOn(console, "log");
    expect(await main([])).toBe(130);
    // The install is timed apart from the appearance command.
    expect(logged).toHaveBeenCalledWith(`simctl install ${io.device} took 0 s`);
    logged.mockRestore();
    expect(io.spawn).not.toHaveBeenCalled();
    expect(io.serveEngine).toHaveBeenCalledOnce();
    expect(io.engineClose).toHaveBeenCalledOnce();
    expect(calls()).toEqual([
      ["xcrun", ["simctl", "boot", io.device]],
      ["xcrun", ["simctl", "bootstatus", io.device, "-b"]],
      ["xcrun", ["simctl", "ui", io.device, "appearance", "light"]],
      ...pin,
      ["xcrun", ["simctl", "install", io.device, "/check-signal/Clawtrate.app"]],
      ["xcrun", ["simctl", "shutdown", io.device]],
      ["xcrun", ["simctl", "delete", io.device]],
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

  it("deletes the device even if shutdown reaches its deadline", async () => {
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
      expect(calls().slice(-2)).toEqual([
        ["xcrun", ["simctl", "shutdown", io.device]],
        ["xcrun", ["simctl", "delete", io.device]],
      ]);
    } finally {
      io.spawnSync.mockImplementation(original);
      printed.mockRestore();
    }
  });

  function bootForChecks() {
    vi.stubEnv("CLAWTRATE_IOS_RUNTIME", "SimRuntime.iOS.test");
    expect(bootEarly()).toBe(0);
    // Read exactly what --boot wrote, including the run record it renamed into place.
    const files = new Map(
      io.writeFileSync.mock.calls.map(([file, value]) => [
        basename(file).replace(/\.json\..*$/, ".json"),
        value,
      ]),
    );
    io.readFileSync.mockImplementation((file) => files.get(basename(file))!);
    vi.clearAllMocks();
  }

  it("#3853: a waiting check sees only complete boot records", () => {
    vi.stubEnv("CLAWTRATE_IOS_RUNTIME", "SimRuntime.iOS.test");
    expect(bootEarly()).toBe(0);
    const records = io.writeFileSync.mock.calls.filter(([file]) =>
      file.includes("check-boot.json"),
    );
    expect(records.map(([, data]) => JSON.parse(data).state)).toEqual([
      "booting",
      "booting",
      "booted",
    ]);
    for (const [file] of records) {
      const path = "/check-signal/build/check-boot.json";
      expect(file).not.toBe(path);
      expect(io.renameSync).toHaveBeenCalledWith(file, path);
    }
  });

  it("#3853: a verified early boot starts the checks without listing the pinned runtime twice", async () => {
    bootForChecks();
    io.simulator.discoveryTimeout = true;
    expect(await main([])).toBe(130);
    expect(
      io.execFileSync.mock.calls.filter(([cmd]) => cmd === "xcrun").map(([, args]) => args[2]),
    ).toEqual(["devices", "devices"]);
    expect(calls()).toEqual([
      ...pin.slice(2),
      ["xcrun", ["simctl", "install", io.device, "/check-signal/Clawtrate.app"]],
      ["xcrun", ["simctl", "shutdown", io.device]],
      ["xcrun", ["simctl", "delete", io.device]],
    ]);
  });

  it.each(["CLAWTRATE_IOS_RUNTIME", "CLAWTRATE_IOS_DEVICE_TYPE"])(
    "#3853: a changed %s requires fresh discovery and a timeout removes only the early device",
    async (key) => {
      bootForChecks();
      vi.stubEnv(key, "another");
      io.simulator.discoveryTimeout = true;
      await expect(main([])).rejects.toThrow("spawnSync xcrun ETIMEDOUT");
      expect(calls()).toEqual([
        ["xcrun", ["simctl", "shutdown", io.device]],
        ["xcrun", ["simctl", "delete", io.device]],
      ]);
      expect(io.serveEngine).not.toHaveBeenCalled();
    },
  );

  it.each(["name", "identifier"] as const)(
    "#3853: an early device with a changed name or ambiguous identifier (%s) is left alone",
    async (change) => {
      bootForChecks();
      io.simulator.changed = change;
      await expect(main([])).rejects.toThrow("could not be identified");
      expect(calls()).toEqual([]);
      expect(io.rmSync).not.toHaveBeenCalled();
    },
  );

  it("#3853: failed device reads preserve the adoption error and both records", async () => {
    bootForChecks();
    io.simulator.listFailure = "timeout";
    await expect(main([])).rejects.toThrow("Stopped");
    expect(calls()).toEqual([]);
    expect(io.rmSync).not.toHaveBeenCalled();
  });

  it("#3853: a check waiting for boot picks up the newly recorded identifier", async () => {
    bootForChecks();
    const read = io.readFileSync.getMockImplementation()!;
    io.readFileSync
      .mockImplementationOnce((file) => JSON.stringify({ ...JSON.parse(read(file)), device: null }))
      .mockImplementationOnce((file) =>
        JSON.stringify({ ...JSON.parse(read(file)), state: "booting" }),
      );
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const running = expect(main([])).resolves.toBe(130);
      await Promise.all([running, vi.advanceTimersByTimeAsync(2000)]);
      expect(io.execFileSync.mock.calls.some(([, args]) => args[1] === "create")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["run", "start time", "missing boot"])(
    "#3853: a changed %s while waiting leaves both the record and device alone",
    async (change) => {
      bootForChecks();
      const read = io.readFileSync.getMockImplementation()!;
      io.readFileSync
        .mockImplementationOnce(read)
        .mockImplementationOnce((file) =>
          JSON.stringify({ ...JSON.parse(read(file)), state: "booting" }),
        )
        .mockImplementationOnce((file) => (change === "missing boot" ? "" : read(file)))
        .mockImplementationOnce((file) => {
          const record = JSON.parse(read(file));
          if (change === "run") {
            record.run = "22".repeat(24);
            record.deviceName = `Clawtrate checks ${record.run}`;
          } else if (change === "start time") record.started = "another start";
          return JSON.stringify(record);
        });
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const running = expect(main([])).rejects.toThrow("run changed while waiting");
        await Promise.all([running, vi.advanceTimersByTimeAsync(2000)]);
      } finally {
        vi.useRealTimers();
      }
      expect(calls()).toEqual([]);
      expect(io.rmSync).not.toHaveBeenCalled();
      expect(io.writeFileSync).not.toHaveBeenCalled();
    },
  );

  it.each(["type", "state", "runtime", "availability"] as const)(
    "#3853: a device whose %s no longer matches is replaced before the checks",
    async (change) => {
      bootForChecks();
      io.simulator.changed = change;
      expect(await main([])).toBe(130);
      const actions = calls()
        .filter(([cmd]) => cmd === "xcrun")
        .map(([, args]) => (args as string[])[1]);
      expect(actions.indexOf("delete")).toBeGreaterThanOrEqual(0);
      expect(actions.indexOf("delete")).toBeLessThan(actions.indexOf("boot"));
      expect(actions.indexOf("boot")).toBeLessThan(actions.indexOf("install"));
      expect(io.execFileSync.mock.calls.filter(([, args]) => args[1] === "create")).toHaveLength(1);
    },
  );

  it("#3810: discovering, creating and finding the device for cleanup each have a hard stop", async () => {
    expect(await main([])).toBe(130);
    const steps = io.execFileSync.mock.calls.filter(([command]) => command === "xcrun");
    expect(steps.map(([, args]) => (args[1] === "list" ? args[2] : args[1]))).toEqual([
      "runtimes",
      "create",
      "devices",
    ]);
    for (const [, , options] of steps)
      expect(options).toMatchObject({ timeout: 6 * 60_000, killSignal: "SIGKILL" });
  });

  it.each(["timeout", "incomplete"] as const)(
    "#3810: a device list failure (%s) keeps the original error, the record and every device",
    async (failure) => {
      io.simulator.interruptCreate = true;
      io.simulator.listFailure = failure;
      const printed = vi.spyOn(console, "error");
      try {
        await expect(main([])).rejects.toThrow("Interrupted while creating the device");
        expect(process.exitCode).toBe(1);
        expect(printed).toHaveBeenCalledWith(
          expect.stringContaining("Could not list Simulator devices"),
        );
        if (failure === "timeout")
          expect(printed).toHaveBeenCalledWith(expect.stringContaining("ETIMEDOUT"));
        expect(calls()).toEqual([]);
        expect(io.rmSync.mock.calls.map(([path]) => path)).toEqual([
          join(tmpdir(), "clawtrate-maestro-check-signal"),
        ]);
      } finally {
        printed.mockRestore();
      }
    },
  );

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
    ]);
    expect(io.rmSync.mock.calls.map(([path]) => path)).toEqual([
      "/check-signal/build/check-run.json",
      join(tmpdir(), "clawtrate-maestro-check-signal"),
    ]);
  });

  it("keeps the run record and leaves both devices alone if the name is ambiguous", async () => {
    io.simulator.interruptCreate = true;
    io.simulator.duplicate = true;
    await expect(main([])).rejects.toThrow("Interrupted while creating the device");
    expect(calls()).toEqual([]);
    expect(io.rmSync.mock.calls.map(([path]) => path)).toEqual([
      join(tmpdir(), "clawtrate-maestro-check-signal"),
    ]);
  });

  /** The checks go on past the driver's port, and each Vitest run exits with the next of `exits`. */
  function vitestExits(...exits: number[]) {
    io.checks.interrupt = false;
    io.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { pid: 4242 });
      setImmediate(() => child.emit("exit", exits.shift(), null));
      return child;
    });
  }

  it("#1816: Vitest that ends before any test file began runs once more, and only once", async () => {
    vitestExits(1, 1, 0);
    expect(await main(["--bail=1"])).toBe(1);
    expect(io.spawn).toHaveBeenCalledTimes(2);
    for (const [, args, options] of io.spawn.mock.calls) {
      expect(args).toEqual(["run", "--root", expect.stringMatching(/simulator$/), "--bail=1"]);
      expect(options.env.CLAWTRATE_IOS_STARTED).toBe(
        join(tmpdir(), "clawtrate-maestro-check-signal", "started"),
      );
    }
  });

  it("#1816: Vitest that fails after a test file began isn't run again", async () => {
    vitestExits(1, 0);
    io.checks.began = true;
    expect(await main(["--bail=1"])).toBe(1);
    expect(io.spawn).toHaveBeenCalledOnce();
  });
});
