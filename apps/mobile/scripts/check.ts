// Run the Simulator checks on a temporary device and an engine with scripted agents.
// Keep the device's identity on disk so the next run can clean up an interrupted run.
//
// `node apps/mobile/scripts/check.ts --boot` creates and boots the device alone, ahead of the
// checks, and says in `build/check-boot.json` how that went. CI runs it as a step of its own after
// the app builds (booting during the build made the build about three times as long). The next
// `pnpm mobile:check` in the checkout then waits for it if it's still booting and uses that device;
// when that boot failed, it removes the device and boots a new one once more itself.
//
// Set CLAWTRATE_IOS_SHOTS=<folder> to also save each screen in light and dark.
// Arguments after the command go to Vitest (`pnpm mobile:check --bail=1`).
// CLAWTRATE_IOS_DEVICE_TYPE and CLAWTRATE_IOS_RUNTIME choose another device;
// on an iPhone Duo the checks written for it run too (docs/development/ios.md).
// The checks and the device run in one time zone and locale, whatever the shell's (pin.ts).

import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { bootDevice, installApp, within } from "./boot.ts";
import { APP_PATH, BUILD_DIR, BUNDLE_ID } from "./build.ts";
import {
  deviceName,
  maestroEnv,
  newRun,
  ownsDevice,
  readRecord,
  runnerAlive,
  startTime,
  writeRecord,
  type CheckRecord,
} from "./check-run.ts";
import {
  CHECKS_ENV,
  checksSetting,
  deviceSetting,
  localeCommands,
  pinDiffers,
  SIMULATOR_ENV,
} from "./pin.ts";
import { findDeveloperDir } from "./xcode.ts";

const REPO = join(import.meta.dirname, "../../..");
const RECORD = join(BUILD_DIR, "check-run.json");
/** How the device's early boot (`--boot`) went, for the run that uses it. */
const BOOT = join(BUILD_DIR, "check-boot.json");
/** iPhone sizes the checks prefer, in order. */
const DEVICE_TYPES = ["iPhone 17", "iPhone 16", "iPhone 17 Pro", "iPhone 18 Pro"];
/** The foldable iPhone, which the iOS 27.1 runtime has. */
const DUO = "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo";

/** The newest file or folder under ~/.local/share matching a name, for a tool installed there. */
function local(pattern: RegExp, inner: string): string | null {
  const dir = join(homedir(), ".local/share");
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort()
    .reverse()[0];
  return found && existsSync(join(dir, found, inner)) ? join(dir, found, inner) : null;
}

function tools(env: NodeJS.ProcessEnv) {
  const maestro = env.MAESTRO ?? local(/^maestro-[\d.]+$/, "bin/maestro") ?? "maestro";
  const javaHome = env.JAVA_HOME ?? local(/^temurin-jre-[\d.]+$/, "Contents/Home");
  if (!javaHome)
    throw new Error("Maestro needs Java 17 or later: set JAVA_HOME (docs/development/ios.md).");
  return { maestro, javaHome };
}

// CoreSimulator can ignore SIGTERM even during discovery. Shutdown and delete together
// have taken up to 3 min 37 s on CI.
const DEVICE_LIMIT = { timeout: 6 * 60_000, killSignal: "SIGKILL" } as const;

function simctl(env: NodeJS.ProcessEnv, ...args: string[]): string {
  const start = performance.now();
  try {
    return execFileSync("xcrun", ["simctl", ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...DEVICE_LIMIT,
    });
  } finally {
    const action = args[0] === "list" ? `list ${args[1]}` : args[0];
    console.log(`simctl ${action} took ${Math.round((performance.now() - start) / 1000)} s`);
  }
}

/** The newest iOS runtime with one of the preferred iPhones, or what CLAWTRATE_IOS_RUNTIME and _DEVICE_TYPE name. */
function chooseDevice(env: NodeJS.ProcessEnv): { runtime: string; type: string; label: string } {
  const runtimes = (
    JSON.parse(simctl(env, "list", "runtimes", "-j")) as {
      runtimes: Array<{
        identifier: string;
        version: string;
        isAvailable: boolean;
        supportedDeviceTypes: Array<{ name: string; identifier: string }>;
      }>;
    }
  ).runtimes
    .filter((r) => r.isAvailable && r.identifier.includes("SimRuntime.iOS"))
    .filter((r) => !env.CLAWTRATE_IOS_RUNTIME || r.identifier === env.CLAWTRATE_IOS_RUNTIME)
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  const wanted = env.CLAWTRATE_IOS_DEVICE_TYPE ? [env.CLAWTRATE_IOS_DEVICE_TYPE] : DEVICE_TYPES;
  for (const runtime of runtimes) {
    for (const name of wanted) {
      const type = runtime.supportedDeviceTypes.find(
        (t) => t.name === name || t.identifier === name,
      );
      if (type)
        return {
          runtime: runtime.identifier,
          type: type.identifier,
          label: `${type.name}, iOS ${runtime.version}`,
        };
    }
  }
  throw new Error(`No installed iOS Simulator runtime supports ${wanted.join(" or ")}.`);
}

/** A loopback port nothing listens on, for what must not reach the network. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function simulatorDevices(env: NodeJS.ProcessEnv) {
  const { devices } = JSON.parse(simctl(env, "list", "devices", "-j")) as {
    devices: Record<string, Array<{ udid: string; name: string; state: string }>>;
  };
  if (!devices || typeof devices !== "object" || Array.isArray(devices))
    throw new Error("The Simulator did not return its device list.");
  const lists = Object.values(devices);
  if (!lists.every(Array.isArray))
    throw new Error("The Simulator returned an invalid device list.");
  const all = lists.flat();
  if (all.some((device) => !device?.udid || !device.name || !device.state))
    throw new Error("The Simulator returned an incomplete device list.");
  return all;
}

/** Delete a device only after verifying ownership. Keep its record on failure. */
function clean(record: CheckRecord, env: NodeJS.ProcessEnv): boolean {
  let ok = true;
  if (record.device !== null || record.deviceName !== undefined) {
    let devices;
    try {
      devices = simulatorDevices(env);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      console.error(
        `Could not list Simulator devices${code ? " (" + code + ")" : ""}. The record ${RECORD} is kept.`,
      );
      return false;
    }
    const matches = devices.filter((d) =>
      record.device === null ? d.name === record.deviceName : d.udid === record.device,
    );
    if (matches.length > 1) {
      console.error(`Multiple Simulator devices match run ${record.run}; they were left alone.`);
      ok = false;
    }
    const found = matches.length === 1 ? matches[0] : undefined;
    if (found && record.device === null) {
      record.device = found.udid;
      writeRecord(RECORD, record);
    }
    if (found && !ownsDevice(record, found)) {
      console.error(
        `The device ${found.udid} is named "${found.name}", not this run's; it was left alone.`,
      );
      ok = false;
    } else if (found) {
      if (found.state !== "Shutdown") {
        const shut = spawnSync("xcrun", ["simctl", "shutdown", found.udid], {
          env,
          encoding: "utf8",
          ...DEVICE_LIMIT,
        });
        if (shut.status !== 0) {
          console.error(
            `Could not shut down ${found.name}: ${shut.error?.message ?? shut.stderr.trim()}`,
          );
          ok = false;
        }
      }
      const gone = spawnSync("xcrun", ["simctl", "delete", found.udid], {
        env,
        encoding: "utf8",
        ...DEVICE_LIMIT,
      });
      if (gone.status !== 0) {
        console.error(
          `Could not delete ${found.name} (${found.udid}): ${gone.error?.message ?? gone.stderr.trim()}`,
        );
        ok = false;
      } else console.log(`Removed the Simulator device ${found.name}.`);
    }
  }
  if (ok) rmSync(RECORD, { force: true });
  else console.error(`The record ${RECORD} is kept, so a later run can try again.`);
  return ok;
}

/**
 * Wait, up to two minutes, until no process names the run's Maestro temp folder. Maestro leaves
 * its runner's `xcodebuild` behind when it exits, and that collects test diagnostics with
 * `simctl diagnose` into the folder, making it again if it was removed (#3443). They end within
 * seconds once the device is deleted. They are waited for, not killed: none is this run's child.
 */
async function maestroLeftoversEnded(temp: string) {
  const until = performance.now() + 120_000;
  while (
    performance.now() < until &&
    execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" }).includes(temp)
  )
    await new Promise((resolve) => setTimeout(resolve, 1_000));
}

/** An early boot's device and how its boot went. */
type EarlyBoot = {
  run: string;
  state: "booting" | "booted" | "failed";
  type?: string;
  runtime?: string;
  message?: string;
};

function readBoot(): EarlyBoot | null {
  try {
    const value = JSON.parse(readFileSync(BOOT, "utf8")) as Partial<EarlyBoot>;
    if (typeof value.run !== "string" || !["booting", "booted", "failed"].includes(value.state!))
      return null;
    return value as EarlyBoot;
  } catch {
    return null;
  }
}

function writeBoot(boot: EarlyBoot) {
  writeFileSync(BOOT, `${JSON.stringify(boot, null, 2)}\n`, { mode: 0o600 });
}

/** Create the run's device of the chosen kind, record it, and boot it. */
function createAndBoot(
  record: CheckRecord,
  choice: ReturnType<typeof chooseDevice>,
  env: NodeJS.ProcessEnv,
) {
  record.device = simctl(env, "create", record.deviceName!, choice.type, choice.runtime).trim();
  writeRecord(RECORD, record);
  console.log(`Device: ${record.deviceName} (${choice.label}), ${record.device}`);
  // Appearance and locale writes run inside the boot's recovery so a device that stops being
  // booted before the locale is written still gets the one boot more (#2043).
  bootDevice(
    record.device,
    [["ui", record.device, "appearance", "light"], ...localeCommands(record.device)],
    within(env),
  );
}

/** The device's state as `simctl list` gives it, or undefined when it isn't listed. */
function deviceState(udid: string, env: NodeJS.ProcessEnv): string | undefined {
  return simulatorDevices(env).find((device) => device.udid === udid)?.state;
}

function cleanEarlier(previous: CheckRecord, env: NodeJS.ProcessEnv) {
  console.log("Cleaning up after an earlier run that did not finish…");
  if (!clean(previous, env)) throw new Error("An earlier run's device could not be removed.");
}

/**
 * `--boot`: create and boot the device ahead of the run that uses it, and write how that went to
 * BOOT. The run's record holds the device, so a later run cleans it up as any other.
 */
export function bootEarly(): number {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DEVELOPER_DIR: findDeveloperDir(),
    ...SIMULATOR_ENV,
  };
  // It may run before the app is built, which makes this folder too.
  mkdirSync(BUILD_DIR, { recursive: true });
  const previous = readRecord(RECORD);
  if (previous && runnerAlive(previous))
    throw new Error(`Another pnpm mobile:check (PID ${previous.pid}) is running in this checkout.`);
  if (previous) cleanEarlier(previous, env);
  const run = newRun();
  const record: CheckRecord = {
    run,
    pid: process.pid,
    started: startTime(process.pid) ?? "",
    device: null,
    deviceName: deviceName(run),
  };
  // Named in BOOT before the record, so a run that finds the record knows it for this boot's.
  const boot: EarlyBoot = { run, state: "booting" };
  writeBoot(boot);
  writeRecord(RECORD, record);
  try {
    const choice = chooseDevice(env);
    Object.assign(boot, { type: choice.type, runtime: choice.runtime });
    writeBoot(boot);
    createAndBoot(record, choice, env);
    writeBoot({ ...boot, state: "booted" });
    console.log("The Simulator device is booted for the checks.");
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeBoot({ ...boot, state: "failed", message });
    console.error(`The early boot failed: ${message}`);
    return 1;
  }
}

/**
 * The device an early boot left booted for this run, after waiting for that boot to end, or
 * undefined when there is none to use: then any earlier run is cleaned up as before. A boot that
 * failed, or a device that is no longer booted, is removed, and why is returned for the boot this
 * run tries once more.
 */
async function earlyDevice(
  env: NodeJS.ProcessEnv,
  choice: ReturnType<typeof chooseDevice>,
): Promise<{ record: CheckRecord } | { failed: string } | undefined> {
  const previous = readRecord(RECORD);
  let boot = readBoot();
  if (!previous || boot?.run !== previous.run) {
    if (previous && runnerAlive(previous))
      throw new Error(
        `Another pnpm mobile:check (PID ${previous.pid}) is running in this checkout.`,
      );
    if (previous) cleanEarlier(previous, env);
    // An early boot's file with no record of its own is left from one that ended before it.
    if (boot) rmSync(BOOT, { force: true });
    return undefined;
  }
  if (boot.state === "booting" && runnerAlive(previous)) {
    console.log("Waiting for the Simulator device's early boot…");
    const started = performance.now();
    while (boot?.state === "booting" && runnerAlive(previous)) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      boot = readBoot();
    }
    console.log(`Waited ${Math.round((performance.now() - started) / 1000)} s for it.`);
  }
  const state =
    boot?.state === "booted" && previous.device ? deviceState(previous.device, env) : undefined;
  let failed: string | undefined;
  if (boot?.state === "failed") failed = boot.message ?? "it said no more";
  else if (boot?.state !== "booted") failed = "it ended before it said how it went";
  else if (boot.type !== choice.type || boot.runtime !== choice.runtime)
    failed = `it booted another kind of device than ${choice.label}`;
  else if (state !== "Booted") failed = `its device was ${state ?? "not listed"} afterwards`;
  if (failed === undefined) {
    // This run's now: its own PID, so a later run doesn't take it for one that ended.
    const record = { ...previous, pid: process.pid, started: startTime(process.pid) ?? "" };
    writeRecord(RECORD, record);
    rmSync(BOOT, { force: true });
    console.log(`Device: ${record.deviceName} (${choice.label}), ${record.device}, booted early`);
    return { record };
  }
  console.log(`The early boot failed (${failed}). Removing its device and booting once more…`);
  if (!clean(previous, env)) throw new Error("The early boot's device could not be removed.");
  rmSync(BOOT, { force: true });
  return { failed };
}

export async function main(vitestArgs = process.argv.slice(2)): Promise<number> {
  if (!existsSync(APP_PATH))
    throw new Error(`There is no build at ${APP_PATH}. Run pnpm mobile:build first.`);
  const developerDir = findDeveloperDir();
  const env: NodeJS.ProcessEnv = { ...process.env, DEVELOPER_DIR: developerDir, ...SIMULATOR_ENV };
  const { maestro, javaHome } = tools(env);

  const choice = chooseDevice(env);
  const early = await earlyDevice(env, choice);
  const adopted = early && "record" in early ? early.record : undefined;

  const run = adopted?.run ?? newRun();
  const record: CheckRecord = adopted ?? {
    run,
    pid: process.pid,
    started: startTime(process.pid) ?? "",
    device: null,
    deviceName: deviceName(run),
  };
  let engine: { close(): Promise<void> } | undefined;
  let child: ChildProcess | null = null;
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal}: stopping the checks and cleaning up…`);
    // The checks run in a process group of their own, Vitest and the Maestro
    // driver it starts: the group this run made is stopped, and nothing else.
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // Record the full device name before create and its identifier as soon as create returns.
  writeRecord(RECORD, record);
  const maestroTemp = mkdtempSync(join(tmpdir(), "clawtrate-maestro-"));
  try {
    if (!adopted)
      try {
        createAndBoot(record, choice, env);
      } catch (error) {
        if (!early || !("failed" in early) || !(error instanceof Error)) throw error;
        throw new Error(
          `The Simulator device did not boot once more, after the early boot failed (${early.failed}): ${error.message}`,
          { cause: error },
        );
      }
    const device = record.device!;
    // Before the app is installed: compare both sides' time zone and locale.
    const checks = checksSetting({ ...env, ...CHECKS_ENV });
    const differs = pinDiffers(checks, deviceSetting(device, within(env)));
    if (differs) throw new Error(differs);
    console.log(
      `Time zone and locale, on the checks and the Simulator: ${checks.zone}, ${checks.locale}`,
    );
    // Timed apart from the boot's commands, which `bootDevice` times, so CI shows each.
    installApp(device, APP_PATH, within(env));
    if (stopping) return 130;

    const form = choice.type === DUO ? "duo" : "phone";
    // Keep the early boot independent of the engine. Vitest selects the tests once.
    const { serveEngine } = await import("../simulator/engine-fixture.ts");
    if (stopping) return 130;
    const served = await serveEngine();
    engine = served;
    const driverEnv = maestroEnv(await closedPort(), maestroTemp, env.MAESTRO_OPTS);
    const hierarchyPort = await closedPort();
    if (stopping) return 130;

    child = spawn(
      join(REPO, "node_modules/.bin/vitest"),
      // Anything after the command goes to Vitest: `pnpm mobile:check --bail=1`.
      ["run", "--root", join(import.meta.dirname, "../simulator"), ...vitestArgs],
      {
        cwd: REPO,
        stdio: "inherit",
        detached: true,
        env: {
          ...env,
          ...CHECKS_ENV,
          ...driverEnv,
          JAVA_HOME: javaHome,
          CLAWTRATE_IOS_MAESTRO: maestro,
          CLAWTRATE_IOS_DEVICE: device,
          CLAWTRATE_IOS_HIERARCHY_PORT: String(hierarchyPort),
          CLAWTRATE_IOS_FORM: form,
          CLAWTRATE_IOS_BUNDLE: BUNDLE_ID,
          CLAWTRATE_IOS_APP: APP_PATH,
          CLAWTRATE_IOS_ENGINE: served.url,
          CLAWTRATE_IOS_ENGINE_CREDENTIAL: served.credential,
        },
      },
    );
    const [status] = await once(child, "exit");
    child = null;
    return stopping ? 130 : (status ?? 1);
  } finally {
    try {
      await engine?.close();
    } finally {
      if (!clean(record, env)) process.exitCode = 1;
      await maestroLeftoversEnded(maestroTemp);
      rmSync(maestroTemp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

if (process.argv[1] === import.meta.filename && process.argv.slice(2).join(" ") === "--boot") {
  try {
    process.exitCode = bootEarly();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
} else if (process.argv[1] === import.meta.filename) {
  main().then(
    (code) => {
      process.exitCode = process.exitCode || code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
