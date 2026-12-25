// What a wait in the Simulator checks says when it runs out (#1218), that a wait for something to
// show or go looks once more after it runs out (#5286, #5528), how screen reads parse, retry and
// keep failure artifacts (#2015), and when a flow is run again (#1709).

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  keepFailedScreen,
  parseLayout,
  saveScreen,
  screenText,
  steps,
  until,
  waitFor,
  waitForLayout,
  waitGone,
  whereAre,
  type MaestroChild,
  type MaestroRun,
  type Step,
} from "../simulator/harness.ts";

const box = (y1: number, y2: number) => [{ x1: 24, y1, x2: 300, y2, text: "" }];

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-screen-reads-"));
  dirs.push(dir);
  return dir;
}

// A limit already over, so each wait reads once.
describe("until", () => {
  it("says what it waited for, as it was at the last read when given as a function", async () => {
    let reads = 0;
    const failed = until(
      () => `the rows: read ${reads} times`,
      async () => {
        reads += 1;
        return null;
      },
      -1,
    );
    await expect(failed).rejects.toThrow(/^Timed out waiting for the rows: read 1 times$/);
    await expect(until("the rows", async () => null, -1)).rejects.toThrow(
      /^Timed out waiting for the rows$/,
    );
  });

  it("gives what the check gave", async () => {
    await expect(until("the rows", async () => 7, -1)).resolves.toBe(7);
  });
});

describe("waitFor and waitGone", () => {
  const stop = { id: "stop" };
  const alone: Step = { extendedWaitUntil: { visible: stop, timeout: 60_000 } };
  /**
   * Run `step` as Maestro does on a slow runner, where each read of the screen takes 25 s and
   * shows it as it was when the read began, against Stop, there when `there` says so. A wait reads
   * until its time is up and stands on its last read, even one that began before Stop showed or
   * went (#5286, #5528).
   */
  function run(step: Step, there: (at: number) => boolean) {
    let now = 0;
    let reads = 0;
    const passes = (command: Step): boolean => {
      if (typeof command === "string") throw new Error(`Unexpected command ${command}`);
      const [name, args] = Object.entries(command)[0] as [string, Record<string, unknown>];
      if (name === "runFlow") return (args.commands as Step[]).every(passes);
      if (name !== "extendedWaitUntil") throw new Error(`Unexpected command ${name}`);
      const shows = "visible" in args;
      expect(shows ? args.visible : args.notVisible).toEqual(stop);
      const end = now + (args.timeout as number);
      let met: boolean;
      do {
        reads += 1;
        met = there(now) === shows;
        now += 25_000;
      } while (!met && now < end);
      return met || args.optional === true;
    };
    return { passed: passes(step), reads };
  }
  const goesAt = (at: number) => (now: number) => now < at;
  const showsAt = (at: number) => (now: number) => now >= at;

  it("#5286: passes when Stop goes as the wait runs out, by one look after the wait's last read", () => {
    expect(run(waitGone(stop, 60_000), goesAt(60_000))).toEqual({ passed: true, reads: 4 });
  });

  it("#5286: still fails when Stop is there at that last look", () => {
    expect(run(waitGone(stop, 60_000), goesAt(Infinity))).toEqual({ passed: false, reads: 4 });
  });

  it("#5528: passes when Stop shows as the wait runs out, where one wait alone failed", () => {
    expect(run(alone, showsAt(55_000))).toEqual({ passed: false, reads: 3 });
    expect(run(waitFor(stop, 60_000), showsAt(55_000))).toEqual({ passed: true, reads: 4 });
  });

  it("#5528: still fails when Stop never shows", () => {
    expect(run(waitFor(stop, 60_000), showsAt(Infinity))).toEqual({ passed: false, reads: 4 });
  });

  it("#5528: takes one read more than one wait alone when Stop is already there", () => {
    expect(run(alone, showsAt(0))).toEqual({ passed: true, reads: 1 });
    expect(run(waitFor(stop, 60_000), showsAt(0))).toEqual({ passed: true, reads: 2 });
  });
});

describe("whereAre", () => {
  it("says where two elements are, or that one isn't on screen", () => {
    const at = new Map([
      ["bot-name-otto", box(640, 714)],
      ["bot-time-otto", box(880, 931)],
      ["bot-name-pip", box(300, 374)],
    ]);
    expect(whereAre(at, "bot-name-otto", "bot-time-otto")).toBe(
      "bot-name-otto from 640 to 714 and bot-time-otto from 880 to 931",
    );
    expect(whereAre(at, "bot-name-pip", "bot-time-pip")).toBe(
      "bot-name-pip from 300 to 374 and no bot-time-pip",
    );
    expect(whereAre(new Map(), "bot-name-otto", "bot-time-otto")).toBe(
      "no bot-name-otto and no bot-time-otto",
    );
  });
});

describe("keepFailedScreen", () => {
  const check = `on the engine: F-043: on iPhone, a bot's effort changes ${"and changes ".repeat(30)}`;
  const names = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();

  it("#1479: keeps one picture and the hierarchy of a failed check, with no credential in it", async () => {
    const output = tempDir();
    vi.stubEnv("CLAWTRATE_IOS_ENGINE_CREDENTIAL", "made-up-credential");
    const pictures: string[] = [];
    const saved = await keepFailedScreen(check, {
      output,
      takeScreenshot: (file) => {
        pictures.push(file);
        writeFileSync(file, "picture");
      },
      read: async () =>
        `Waiting for driver\n${JSON.stringify({ attributes: { text: "made-up-credential" } })}`,
    });
    expect(pictures).toHaveLength(1);
    expect(names(output).filter((name) => /\.(png|json)$/.test(name))).toEqual(
      [saved.json, saved.png].sort(),
    );
    expect(saved.png).toMatch(
      /^screen-reads\/screenshots\/failed-on-the-engine-f-043-[a-z0-9-]+\.png$/,
    );
    expect(readFileSync(join(output, saved.png!), "utf8")).toBe("picture");
    expect(JSON.parse(readFileSync(join(output, saved.json!), "utf8"))).toEqual({
      attributes: { text: "[redacted]" },
    });
  });

  it("#1479: never fails itself: it keeps what there is when the picture or the read doesn't come", async () => {
    const output = tempDir();
    const fail = () => {
      throw new Error("no answer");
    };
    const takeScreenshot = (file: string) => writeFileSync(file, "picture");
    const read = async () => fail();
    expect(await keepFailedScreen(check, { output, takeScreenshot, read })).toMatchObject({
      png: expect.any(String),
      json: null,
    });
    expect(
      await keepFailedScreen(check, { output, takeScreenshot: fail, read: async () => "{}" }),
    ).toMatchObject({ png: null, json: expect.any(String) });
    expect(await keepFailedScreen(check, { output, takeScreenshot: fail, read })).toEqual({
      png: null,
      json: null,
    });
  });
});

describe("parseLayout", () => {
  it("extracts bounds and raw JSON after Maestro's leading status line", () => {
    const tree = JSON.stringify({
      attributes: {},
      children: [
        {
          attributes: {
            "resource-id": "order-editor",
            bounds: "[0,0][393,852]",
            accessibilityText: "Edit order",
          },
        },
      ],
    });
    const parsed = parseLayout(`Waiting for driver\n${tree}`);
    expect(parsed.raw).toBe(tree);
    expect(parsed.boxes.get("order-editor")).toEqual([
      { x1: 0, y1: 0, x2: 393, y2: 852, text: "Edit order" },
    ]);
  });

  it("#3475: keys a system view with no id by a pattern its words match", () => {
    const tree = JSON.stringify({
      attributes: {},
      children: [
        {
          attributes: {
            bounds: "[20,66][56,102]",
            accessibilityText: "Settings, Connected to this Mac",
          },
        },
        { attributes: { bounds: "[285,66][325,102]", accessibilityText: "Search" } },
      ],
    });
    const pattern = /^Settings, Connected to .+$/;
    expect(parseLayout(tree, pattern).boxes.get(String(pattern))).toEqual([
      { x1: 20, y1: 66, x2: 56, y2: 102, text: "Settings, Connected to this Mac" },
    ]);
    expect(parseLayout(tree, "Search").boxes.get("Search")).toHaveLength(1);
  });

  it("throws a clear error when hierarchy output contains no JSON", () => {
    expect(() => parseLayout("   ")).toThrow(/Maestro hierarchy returned no JSON: \(empty\)/);
    expect(() => parseLayout("driver crashed")).toThrow(
      /Maestro hierarchy returned no JSON: driver crashed/,
    );
  });
});

describe("saveScreen and waitForLayout", () => {
  it("writes screenshot and hierarchy under screen-reads matching the iOS workflow upload globs", () => {
    const output = tempDir();
    const raw = JSON.stringify({ attributes: {}, children: [] });
    const saved = saveScreen("Handles after dragging", raw, {
      output,
      takeScreenshot: (file) => writeFileSync(file, "png-bytes"),
    });
    expect(saved).toEqual({
      png: "screen-reads/screenshots/handles-after-dragging.png",
      json: "screen-reads/screen-hierarchy/handles-after-dragging.json",
    });
    expect(readFileSync(join(output, saved.png!), "utf8")).toBe("png-bytes");
    expect(readFileSync(join(output, saved.json!), "utf8")).toBe(raw);
  });

  it("still saves the hierarchy when taking a screenshot throws", () => {
    const output = tempDir();
    const raw = JSON.stringify({ attributes: { "resource-id": "home-sort" } });
    const saved = saveScreen("editor bounds (order-edit-after)", raw, {
      output,
      takeScreenshot: () => {
        throw new Error("simctl busy");
      },
    });
    expect(saved).toEqual({
      png: null,
      json: "screen-reads/screen-hierarchy/editor-bounds-order-edit-after.json",
    });
    expect(readFileSync(join(output, saved.json!), "utf8")).toBe(raw);
  });

  it("waits until pick succeeds without saving failure artifacts", async () => {
    const saved: string[] = [];
    const empty = JSON.stringify({ attributes: {}, children: [] });
    const found = JSON.stringify({
      attributes: {},
      children: [{ attributes: { "resource-id": "order-editor", bounds: "[0,0][393,852]" } }],
    });
    let reads = 0;
    const result = await waitForLayout("editor bounds", (at) => at.get("order-editor")?.[0], {
      ms: 5_000,
      read: async () => parseLayout((reads += 1) === 1 ? empty : found),
      save: (name) => {
        saved.push(name);
        return { png: null, json: null };
      },
    });
    expect(result).toEqual({ x1: 0, y1: 0, x2: 393, y2: 852, text: "" });
    expect(reads).toBe(2);
    expect(saved).toEqual([]);
  });

  it("saves screenshot and last hierarchy when waitForLayout times out", async () => {
    const output = tempDir();
    const homeTree = JSON.stringify({
      attributes: {},
      children: [{ attributes: { "resource-id": "home-sort", bounds: "[300,60][370,104]" } }],
    });
    const failed = waitForLayout("Handles before", (at) => at.get("order-handle-pip")?.[0], {
      ms: -1,
      describe: (at) => whereAre(at, "order-handle-pip", "order-handle-marlow"),
      read: async () => parseLayout(homeTree),
      save: (name, raw) =>
        saveScreen(name, raw, {
          output,
          takeScreenshot: (file) => writeFileSync(file, "png-bytes"),
        }),
    });
    await expect(failed).rejects.toThrow(
      /Timed out waiting for Handles before: no order-handle-pip and no order-handle-marlow \(saved screenshot screen-reads\/screenshots\/handles-before\.png, hierarchy screen-reads\/screen-hierarchy\/handles-before\.json\)/,
    );
    expect(
      readFileSync(join(output, "screen-reads/screen-hierarchy/handles-before.json"), "utf8"),
    ).toBe(homeTree);
    expect(readFileSync(join(output, "screen-reads/screenshots/handles-before.png"), "utf8")).toBe(
      "png-bytes",
    );
  });

  it("saves a screenshot when a hierarchy read throws before returning any tree", async () => {
    const output = tempDir();
    const failed = waitForLayout("Handles before", (at) => at.get("order-handle-pip")?.[0], {
      ms: -1,
      read: async () => {
        throw new Error("maestro killed");
      },
      save: (name, raw) =>
        saveScreen(name, raw, {
          output,
          takeScreenshot: (file) => writeFileSync(file, "png-bytes"),
        }),
    });
    await expect(failed).rejects.toThrow(
      /maestro killed \(saved screenshot screen-reads\/screenshots\/handles-before\.png\)/,
    );
    expect(readFileSync(join(output, "screen-reads/screenshots/handles-before.png"), "utf8")).toBe(
      "png-bytes",
    );
  });
});

describe("steps when Maestro doesn't list the device", () => {
  /** A stand-in for Maestro: its first run says `first` and fails, a later one passes. */
  function standIn(name: string, first: string) {
    const bin = tempDir();
    dirs.push(join(import.meta.dirname, "../build/maestro", name));
    writeFileSync(join(bin, "first"), first);
    writeFileSync(
      join(bin, "maestro"),
      `#!/bin/sh
dir=$(dirname "$0")
echo "$4" >> "$dir/runs"
if [ ! -e "$dir/ran" ]; then
  touch "$dir/ran"
  cat "$dir/first" >&2
  exit 1
fi
echo 'Tap on id: reconnect... COMPLETED'
`,
      { mode: 0o700 },
    );
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", join(bin, "maestro"));
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "dev.clawtrate.checks");
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO_TEMP", tempDir());
    return () => readFileSync(join(bin, "runs"), "utf8").trim().split("\n");
  }

  // Maestro 2.12.1's two ways of saying it while it picks the device, each from a CI run.
  it.each([
    "Device with id F0F79E19-0C78-4EF3-8518-73B8C0F5FC08 is not connected",
    "Device 1F81BA29-2D55-4995-95C4-10661667E52A was requested, but it is not connected.",
  ])(
    "#1816: a flow whose device Maestro doesn't list runs once more with the driver reinstalled: %s",
    async (said) => {
      const runs = standIn("device-not-listed", `${said}\n`);
      await expect(steps("device-not-listed", [{ tapOn: { id: "reconnect" } }])).resolves.toContain(
        "reconnect... COMPLETED",
      );
      expect(runs()).toEqual(["--no-reinstall-driver", "--reinstall-driver"]);
    },
  );

  it("#1816: a step that fails on words saying not connected fails the flow without running it again", async () => {
    const runs = standIn(
      "step-not-connected",
      ` > Flow flow
Tap on id: reconnect... COMPLETED
Assert that "Device is not connected" is visible... FAILED
`,
    );
    await expect(
      steps("step-not-connected", [
        { tapOn: { id: "reconnect" } },
        { assertVisible: "Device is not connected" },
      ]),
    ).rejects.toThrow(/^Steps "step-not-connected" failed:\n > Flow flow\nTap on id: reconnect/);
    expect(runs()).toEqual(["--no-reinstall-driver"]);
  });
});

describe("screenText hierarchy retry on external SIGKILL", () => {
  const child = (): MaestroChild => ({ exitCode: null, signalCode: null, kill: () => true });

  it("retries once with --reinstall-driver when attempt 1 receives an external SIGKILL", async () => {
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", "maestro");
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_HIERARCHY_PORT", "7123");
    const argsSeen: string[][] = [];
    const maestro: MaestroRun = (_file, args) => {
      argsSeen.push(args);
      if (argsSeen.length === 1) {
        const killed = Object.assign(new Error("Command failed: maestro hierarchy"), {
          code: null,
          killed: true,
          signal: "SIGKILL",
          stdout: "",
          stderr: "",
        });
        return { child: child(), done: Promise.reject(killed) };
      }
      return { child: child(), done: Promise.resolve({ stdout: '{"attributes":{}}', stderr: "" }) };
    };
    const out = await screenText(undefined, undefined, maestro);
    expect(out).toBe('{"attributes":{}}');
    expect(argsSeen.map((a) => a.at(-1))).toEqual(["--no-reinstall-driver", "--reinstall-driver"]);
    // Its own port, or another device's driver on Maestro's default one answers.
    expect(argsSeen[0]).toEqual([
      "--device",
      "booted",
      "--driver-host-port",
      "7123",
      "hierarchy",
      "--no-reinstall-driver",
    ]);
  });

  it("does not retry when the caller's signal aborted the read", async () => {
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", "maestro");
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_HIERARCHY_PORT", "7123");
    const controller = new AbortController();
    let calls = 0;
    const maestro: MaestroRun = () => {
      calls += 1;
      const killed = Object.assign(new Error("killed by abort"), { signal: "SIGKILL" });
      let rejectRun!: (error: Error) => void;
      const done = new Promise<never>((_resolve, reject) => {
        rejectRun = reject;
      });
      const fake: {
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
        kill: MaestroChild["kill"];
      } = {
        exitCode: null,
        signalCode: null,
        kill: () => {
          fake.signalCode = "SIGKILL";
          rejectRun(killed);
          return true;
        },
      };
      queueMicrotask(() => controller.abort());
      return { child: fake, done };
    };
    await expect(screenText(controller.signal, undefined, maestro)).rejects.toThrow(
      "killed by abort",
    );
    expect(calls).toBe(1);
  });
});

describe("steps' second run with the driver reinstalled", () => {
  // Maestro 2.12.1's words from a CI run, its stack cut to the frames that place the request.
  const notFound = `Exception in thread "main" BadRequest(errorResponse=Request for http://127.0.0.1:60746/deviceInfo failed with bad request 404, body: Not Found, clientMessage=Not Found)
\tat xcuitest.XCTestDriverClient.handleExceptions(XCTestDriverClient.kt:324)
\tat xcuitest.XCTestDriverClient.deviceInfo(XCTestDriverClient.kt:215)
\tat maestro.drivers.IOSDriver.deviceInfo(IOSDriver.kt:115)`;

  /** A stand-in for Maestro: its first run says `first` and fails, a later one passes. */
  function fakeMaestro(name: string, first: string) {
    const bin = tempDir();
    dirs.push(join(import.meta.dirname, "../build/maestro", name));
    writeFileSync(join(bin, "first"), first);
    writeFileSync(
      join(bin, "maestro"),
      `#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
if [ ! -e "$dir/ran" ]; then
  touch "$dir/ran"
  cat "$dir/first" >&2
  exit 1
fi
echo 'Assert that id: routine-row is visible... COMPLETED'
`,
      { mode: 0o700 },
    );
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", join(bin, "maestro"));
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "dev.clawtrate.checks");
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO_TEMP", tempDir());
    return () =>
      readFileSync(join(bin, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((args) => args.split(" ")[3]);
  }

  it("#1709: a 404 from the driver while Maestro sets up the flow runs it once more with the driver reinstalled", async () => {
    const reinstalls = fakeMaestro(
      "driver-404-setup",
      ` > Flow flow
${notFound}
\tat maestro.Maestro.getCachedDeviceInfo(Maestro.kt:56)
\tat maestro.orchestra.Orchestra._init_$lambda$12(Orchestra.kt:167)
\tat maestro.orchestra.Orchestra.initJsEngine(Orchestra.kt:419)
\tat maestro.orchestra.Orchestra.runFlow(Orchestra.kt:234)
\tat maestro.cli.runner.MaestroCommandRunner.runCommands(MaestroCommandRunner.kt:192)
`,
    );
    await expect(
      steps("driver-404-setup", [{ assertVisible: { id: "routine-row" } }]),
    ).resolves.toContain("routine-row is visible... COMPLETED");
    expect(reinstalls()).toEqual(["--no-reinstall-driver", "--reinstall-driver"]);
  });

  it("#1709: a 404 from the driver after a step has run fails the flow without running it again", async () => {
    const reinstalls = fakeMaestro(
      "driver-404-step",
      ` > Flow flow
Tap on id: routine-row... COMPLETED
${notFound}
\tat maestro.Maestro.deviceInfo(Maestro.kt:64)
\tat maestro.orchestra.Orchestra.scrollUntilVisible(Orchestra.kt:859)
\tat maestro.orchestra.Orchestra.executeCommand(Orchestra.kt:453)
\tat maestro.orchestra.Orchestra.executeCommands(Orchestra.kt:373)
\tat maestro.orchestra.Orchestra.runFlow(Orchestra.kt:259)
\tat maestro.cli.runner.MaestroCommandRunner.runCommands(MaestroCommandRunner.kt:192)
`,
    );
    await expect(
      steps("driver-404-step", [
        { tapOn: { id: "routine-row" } },
        { scrollUntilVisible: { element: { id: "run-history" } } },
      ]),
    ).rejects.toThrow(/^Steps "driver-404-step" failed:\n > Flow flow\nTap on id: routine-row/);
    expect(reinstalls()).toEqual(["--no-reinstall-driver"]);
  });
});
