import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appPath, build, BUILD_DIR } from "../scripts/build.ts";

const io = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: string[]) => { status: number | null; error?: Error }>(),
  open: vi.fn<(path: string) => number>(),
  close: vi.fn(),
  read: vi.fn(),
}));
vi.mock("../scripts/xcode.ts", () => ({ findDeveloperDir: () => "test-xcode" }));
vi.mock("node:child_process", () => ({ spawnSync: io.spawn }));
vi.mock("node:fs", () => ({
  mkdirSync: vi.fn(),
  openSync: io.open,
  closeSync: io.close,
  readFileSync: io.read,
}));

const timeout =
  "warning: Scanning for Expo modules failed, only modules declared in expo-module.config.json will be linked: `ExpoModulesMacros scan-modules` timed out after 5000 ms.";
const missing =
  "error: Scanning for @ExpoModule classes didn't complete (see the warnings above), so the module classes of these packages are missing from the modules provider: example. Build again to retry the scan, or declare the classes in the package's expo-module.config.json.";
const scan = `${timeout}\n${missing}\nCommand PhaseScriptExecution failed with a nonzero exit code`;
const commands = () => io.spawn.mock.calls.map(([command]) => command);
const ok = { status: 0 };
const failed = { status: 65 };

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  io.open.mockImplementation(() => 10 + io.open.mock.calls.length);
  io.spawn.mockReturnValue(ok);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function failXcode(log: string) {
  io.spawn.mockReturnValueOnce(ok).mockReturnValueOnce(ok).mockReturnValueOnce(failed);
  io.read.mockReturnValueOnce(log);
}

it("#6183: a successful build closes its logs without reading them or retrying", () => {
  expect(build()).toBe(appPath("Release"));
  expect(commands()).toEqual(["pnpm", "pod", "xcodebuild"]);
  expect(io.read).not.toHaveBeenCalled();
  expect(io.close.mock.calls).toEqual([[11], [12], [13]]);
});

it("#6183: a slow Expo scan retries only xcodebuild with the same arguments and keeps both logs", () => {
  // Parallel build output can push the diagnostic out of the printed tail.
  failXcode(scan + "\ncompiling".repeat(50));
  expect(build("Debug")).toBe(appPath("Debug"));
  expect(commands()).toEqual(["pnpm", "pod", "xcodebuild", "xcodebuild"]);
  expect(io.spawn.mock.calls[3]![1]).toEqual(io.spawn.mock.calls[2]![1]);
  expect(io.open.mock.calls.map(([path]) => path)).toEqual(
    ["prebuild.log", "pod-install.log", "xcodebuild.log", "xcodebuild-retry.log"].map((file) =>
      join(BUILD_DIR, file),
    ),
  );
  expect(io.close.mock.calls).toEqual([[11], [12], [13], [14]]);
  expect(console.log).toHaveBeenCalledWith(
    expect.stringMatching(/Expo.*timed out.*retry.*xcodebuild\.log/i),
  );
});

it("#6183: a second scan timeout fails with the retry log and its own last lines", () => {
  failXcode(scan);
  io.spawn.mockReturnValueOnce(failed);
  io.read.mockReturnValueOnce(scan + "\nsecond failure");
  expect(() => build()).toThrow(/xcodebuild-retry\.log[\s\S]*second failure/);
  expect(commands()).toEqual(["pnpm", "pod", "xcodebuild", "xcodebuild"]);
  expect(io.read).toHaveBeenLastCalledWith(join(BUILD_DIR, "xcodebuild-retry.log"), "utf8");
  expect(io.close).toHaveBeenCalledTimes(4);
});

it.each([
  ["timeout warning alone", timeout],
  ["missing classes alone", missing],
  ["another scanner", scan.replace("scan-modules", "scan-exports")],
  ["another deadline", scan.replace("5000 ms", "30000 ms")],
  [
    "a second failed script",
    scan +
      "\nOther.sh: No such file or directory\nCommand PhaseScriptExecution failed with a nonzero exit code",
  ],
  [
    "a different failed build command",
    scan + "\nCommand SwiftCompile failed with a nonzero exit code",
  ],
  ["a compiler error too", scan + "\nFile.swift:1:2: error: unknown type"],
  ["a linker error first", "ld: error: missing library\n" + scan],
  ["an unrelated build error", "error: failed to sign"],
])("#6183: xcodebuild fails immediately for %s", (_reason, log) => {
  failXcode(log);
  expect(() => build()).toThrow(/xcodebuild\.log/);
  expect(commands()).toEqual(["pnpm", "pod", "xcodebuild"]);
});

it("#6183: an interrupted xcodebuild does not retry even if the scan timed out", () => {
  io.spawn.mockReturnValueOnce(ok).mockReturnValueOnce(ok).mockReturnValueOnce({ status: null });
  io.read.mockReturnValueOnce(scan);
  expect(() => build()).toThrow(/xcodebuild\.log/);
  expect(commands()).toEqual(["pnpm", "pod", "xcodebuild"]);
});

it.each(["pnpm", "pod"])("#6183: the scan text cannot retry %s", (step) => {
  if (step === "pod") io.spawn.mockReturnValueOnce(ok);
  io.spawn.mockReturnValueOnce(failed);
  io.read.mockReturnValueOnce(scan);
  expect(() => build()).toThrow(/exit 65/);
  expect(commands()).toEqual(step === "pod" ? ["pnpm", "pod"] : ["pnpm"]);
});

it("#6183: a thrown launch error closes the open log", () => {
  io.spawn.mockImplementationOnce(() => {
    throw new Error("could not launch");
  });
  expect(() => build()).toThrow("could not launch");
  expect(io.close).toHaveBeenCalledWith(11);
});
