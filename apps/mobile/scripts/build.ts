// `pnpm mobile:build`: a Release build of the iOS app for the Simulator. No
// signing identity, no Apple account and no Expo account: `expo prebuild`
// writes the native project from app.json (it is not committed), CocoaPods
// installs the native modules, and xcodebuild builds for the Simulator, which
// signs the app ad hoc. The JavaScript is bundled into the app, so it runs
// without Metro. `pnpm mobile:dev` makes a Debug build the same way, which
// loads its JavaScript from Metro instead.

import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { arch } from "node:os";
import { delimiter, join } from "node:path";
import { findDeveloperDir } from "./xcode.ts";

export const APP_DIR = join(import.meta.dirname, "..");
export const BUILD_DIR = join(APP_DIR, "build");
export type Configuration = "Release" | "Debug";
export const appPath = (configuration: Configuration) =>
  join(BUILD_DIR, `DerivedData/Build/Products/${configuration}-iphonesimulator/Clawtrate.app`);
export const APP_PATH = appPath("Release");
export const BUNDLE_ID = "dev.clawtrate.mobile";

// Expo can recover from a scan timeout when every module is declared. Retry only when
// the missing classes stopped the build and Xcode reported no other error.
function expoScanTimedOut(lines: string[]): boolean {
  let timedOut = false;
  let missing = false;
  let scriptFailed = false;
  for (const line of lines) {
    if (line.includes("`ExpoModulesMacros scan-modules` timed out after 5000 ms.")) timedOut = true;
    // Xcode also reports the failed Expo script itself, without an "error:" prefix.
    const command = /^\s*Command (\S+) failed with a nonzero exit code/.exec(line);
    if (command) {
      if (command[1] !== "PhaseScriptExecution" || !missing || scriptFailed) return false;
      scriptFailed = true;
    }
    if (!/\berror:/i.test(line)) continue;
    if (
      !timedOut ||
      !line.trimStart().startsWith("error: Scanning for @ExpoModule classes didn't complete (")
    )
      return false;
    missing = true;
  }
  return missing;
}

function run(
  step: string,
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: string,
  retryLog?: string,
): void {
  console.log(`${step}…`);
  const out = openSync(log, "w");
  let result;
  try {
    result = spawnSync(command, args, { cwd, env, stdio: ["ignore", out, out] });
  } finally {
    closeSync(out);
  }
  if (result.status !== 0) {
    const lines = readFileSync(log, "utf8").split("\n");
    if (retryLog && result.status !== null && !result.error && expoScanTimedOut(lines)) {
      console.log(
        `Expo's module scan timed out after 5000 ms. Retrying xcodebuild once. The first log is ${log}.`,
      );
      return run(step, command, args, cwd, env, retryLog);
    }
    const tail = lines.slice(-40).join("\n");
    throw new Error(
      `${step} failed (${result.error?.message ?? `exit ${result.status}`}); the log is ${log}:\n${tail}`,
    );
  }
}

// Only the hosted pod install needs the archive retries. Leave developers'
// curl and the rest of the build alone.
export function podEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.GITHUB_ACTIONS !== "true") return env;
  return {
    ...env,
    PATH: [join(import.meta.dirname, "pods"), env.PATH].filter(Boolean).join(delimiter),
  };
}

export function build(configuration: Configuration = "Release"): string {
  const developerDir = findDeveloperDir();
  mkdirSync(BUILD_DIR, { recursive: true });
  const env = {
    ...process.env,
    DEVELOPER_DIR: developerDir,
    EXPO_NO_TELEMETRY: "1",
    CI: "1",
    COCOAPODS_DISABLE_STATS: "true",
    LANG: process.env.LANG ?? "en_US.UTF-8",
  };
  console.log(`Xcode: ${developerDir}`);
  run(
    "expo prebuild",
    "pnpm",
    ["exec", "expo", "prebuild", "--platform", "ios", "--no-install"],
    APP_DIR,
    env,
    join(BUILD_DIR, "prebuild.log"),
  );
  run(
    "pod install",
    "pod",
    ["install"],
    join(APP_DIR, "ios"),
    podEnvironment(env),
    join(BUILD_DIR, "pod-install.log"),
  );
  run(
    "xcodebuild (several minutes)",
    "xcodebuild",
    [
      "-workspace",
      "Clawtrate.xcworkspace",
      "-scheme",
      "Clawtrate",
      "-configuration",
      configuration,
      "-sdk",
      "iphonesimulator",
      "-destination",
      "generic/platform=iOS Simulator",
      "-derivedDataPath",
      join(BUILD_DIR, "DerivedData"),
      `ARCHS=${arch() === "arm64" ? "arm64" : "x86_64"}`,
      "ONLY_ACTIVE_ARCH=YES",
      "build",
    ],
    join(APP_DIR, "ios"),
    env,
    join(BUILD_DIR, "xcodebuild.log"),
    join(BUILD_DIR, "xcodebuild-retry.log"),
  );
  const built = appPath(configuration);
  console.log(`Built ${built}`);
  return built;
}

if (process.argv[1] === import.meta.filename) {
  try {
    build();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
