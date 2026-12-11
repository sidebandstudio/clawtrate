// `pnpm mobile:check`: the iOS app's checks in the Simulator, from one command,
// with nobody at the screen. It creates a Simulator device of its own and boots
// it without the Simulator window, installs the build `pnpm mobile:build` made,
// starts a named development gateway instance of its own, and runs the checks
// in `simulator/` (Vitest driving Maestro flows). Afterwards it shuts down and
// deletes its device and resets its instance, also when a check fails or the
// run is interrupted; a termination stops the driver with the checks. A run
// killed outright leaves its record in `build/check-run.json`, and the next run
// removes what that record names, once it has proved each is that run's own
// (check-run.ts). A device or an instance it cannot remove is reported, and the
// record kept.
//
// `node apps/mobile/scripts/check.ts --boot` creates and boots the device alone, ahead of the
// checks, and says in `build/check-boot.json` how that went. CI runs it as a step of its own after
// the app builds (booting during the build made the build about three times as long). The next
// `pnpm mobile:check` in the checkout then waits for it if it's still booting and uses that device;
// when that boot failed, it removes the device and boots a new one once more itself. The early
// boot starts no development gateway, so its record has no instance to reset.
//
// Set CLAWTRATE_IOS_SHOTS=<folder> to also save each screen in light and dark.
// Arguments after the command go to Vitest (`pnpm mobile:check --bail=1`).
// CLAWTRATE_IOS_DEVICE_TYPE and CLAWTRATE_IOS_RUNTIME choose another device;
// on an iPhone Duo the checks written for it run too (docs/development/ios.md).
// The checks and the device run in one time zone and locale, whatever the shell's (pin.ts).

import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { readDevConnection } from "../../desktop/src/host/runtime.ts";
import { selectedTitles } from "../simulator/jobs.ts";
import { protectedCertificate, saveDevLogs } from "../simulator/harness.ts";
import { serveT3Approval } from "../simulator/t3-fixture.ts";
import { bootDevice, installApp, type SimctlRun } from "./boot.ts";
import { APP_PATH, BUILD_DIR, BUNDLE_ID } from "./build.ts";
import {
  deviceName,
  instanceName,
  maestroEnv,
  newRun,
  ownsDevice,
  readRecord,
  runnerAlive,
  startFlags,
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

function simctl(env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync("xcrun", ["simctl", ...args], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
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

function devGateway(action: "start" | "reset", ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(REPO, "tools/dev-gateway/src/cli.ts"), action, ...args],
    {
      cwd: REPO,
      // The approved workspace listing in the seed fixture uses byte order.
      env: { ...process.env, LC_ALL: "C" },
      // The start's stderr identifies the health wait separately from later checks and seeding.
      stdio: action === "start" ? ["inherit", "inherit", "pipe"] : "inherit",
      encoding: "utf8",
    },
  );
  if (result.stderr) process.stderr.write(result.stderr);
  // A tool that never started printed nothing of its own, so say why here.
  if (result.error) console.error(`pnpm dev-gateway ${action}: ${result.error.message}`);
  return result;
}

/** A loopback port nothing listens on, for what must not reach the network. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * A cleanup command's limit, after which it is killed outright, so that a hung CoreSimulator can't
 * hold the job in its cleanup. The shutdown and the delete took up to 3 min 37 s together on CI.
 */
const CLEANUP = { timeout: 6 * 60_000, killSignal: "SIGKILL" } as const;

/**
 * Remove what a record names, each only once it is proven the run's own: the
 * device by its recorded identity, the instance through the
 * dev tool with the run's id. A step that fails is reported and the record kept.
 */
function clean(record: CheckRecord, env: NodeJS.ProcessEnv, gateway = true): boolean {
  let ok = true;
  if (record.device !== null || record.deviceName !== undefined) {
    const devices = JSON.parse(simctl(env, "list", "devices", "-j")) as {
      devices: { [runtime: string]: Array<{ udid: string; name: string; state: string }> };
    };
    const matches = Object.values(devices.devices)
      .flat()
      .filter((d) =>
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
          ...CLEANUP,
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
        ...CLEANUP,
      });
      if (gone.status !== 0) {
        console.error(
          `Could not delete ${found.name} (${found.udid}): ${gone.error?.message ?? gone.stderr.trim()}`,
        );
        ok = false;
      } else console.log(`Removed the Simulator device ${found.name}.`);
    }
  }
  if (
    gateway &&
    devGateway("reset", "--instance", record.instance, "--run-id", record.run).status !== 0
  ) {
    console.error(
      `Could not reset the development gateway instance ${record.instance}; it was left as it is.`,
    );
    ok = false;
  }
  if (ok) rmSync(RECORD, { force: true });
  else console.error(`The record ${RECORD} is kept, so a later run can try again.`);
  return ok;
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

/**
 * `simctl` within a limit, killed outright at it: a hung simctl may ignore SIGTERM, and spawnSync
 * would wait.
 */
const within =
  (env: NodeJS.ProcessEnv): SimctlRun =>
  (args, limitMs) =>
    spawnSync("xcrun", ["simctl", ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: limitMs,
      killSignal: "SIGKILL",
    });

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
  const devices = JSON.parse(simctl(env, "list", "devices", "-j")) as {
    devices: { [runtime: string]: Array<{ udid: string; state: string }> };
  };
  return Object.values(devices.devices)
    .flat()
    .find((device) => device.udid === udid)?.state;
}

/**
 * Remove what an earlier run that has ended left. One that was an early boot started no
 * development gateway, so it has none to reset.
 */
function cleanEarlier(previous: CheckRecord, env: NodeJS.ProcessEnv) {
  console.log("Cleaning up after an earlier run that did not finish…");
  if (!clean(previous, env, readBoot()?.run !== previous.run))
    throw new Error("An earlier run's device or instance could not be removed.");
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
    instance: instanceName(run),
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
  if (!clean(previous, env, false))
    throw new Error("The early boot's device could not be removed.");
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
    instance: instanceName(run),
  };
  let t3Tls: ReturnType<typeof protectedCertificate> | undefined;
  let t3Approval: Awaited<ReturnType<typeof serveT3Approval>> | undefined;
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
    const titles = selectedTitles(vitestArgs, { ...env, ...CHECKS_ENV, CLAWTRATE_IOS_FORM: form });
    const t3SignIn = titles.some((title) => title.startsWith("F-655 F-656 F-657 F-659:"));
    const onlyLookedAt = titles.length === 1 && titles[0]!.startsWith("F-683:");
    const onlyFastMode =
      titles.length > 0 &&
      titles.every(
        (title) =>
          title.startsWith("F-045:") || title.startsWith("F-043: on iPhone, a bot's fast mode"),
      );
    // The desktop check serves two scripted sign-ins on the instance's reserved desktop port.
    const fixtures = [
      {
        name: "ordinary",
        filter: "!bot-profile && !bot-pictures && !host-desktop && !engine",
        flags: [
          ...(t3SignIn ? ["--with-t3-code-sign-in"] : []),
          // These checks pair their own phone and use no sample chats.
          ...(onlyFastMode || onlyLookedAt || (t3SignIn && titles.length === 1)
            ? ["--no-seed"]
            : []),
        ],
      },
      { name: "profile", filter: "bot-profile", flags: ["--with-plugin", "clawtrate-bots"] },
      { name: "pictures", filter: "bot-pictures", flags: ["--with-images", "--with-message-tool"] },
      { name: "desktop", filter: "host-desktop", flags: ["--desktop", "none"] },
      // These run on the engine, started here instead of the development gateway.
      { name: "engine", filter: "engine", flags: [] },
    ];
    const selected = new Set<string>(
      titles.map((title) => {
        if (title.startsWith("F-037 F-038:")) return "profile";
        if (title.startsWith("F-535:")) return "pictures";
        if (title.startsWith("F-660 F-661:")) return "desktop";
        if (title.startsWith("on the engine:")) return "engine";
        return "ordinary";
      }),
    );
    if (!titles.length) selected.add("ordinary"); // Let Vitest report an empty selection.
    const groups = fixtures.filter(({ name }) => selected.has(name));
    for (const [index, group] of groups.entries()) {
      const previous = groups[index - 1];
      if (previous) {
        saveDevLogs(record.instance, run, {
          output: join(BUILD_DIR, "maestro", "logs", previous.name),
        });
        if (devGateway("reset", "--instance", record.instance, "--run-id", run).status !== 0)
          throw new Error(
            `Could not reset the development gateway before the ${group.name} check.`,
          );
      }
      const withT3Proof = group.flags.includes("--with-t3-code-sign-in");
      let target: NodeJS.ProcessEnv;
      if (group.name === "engine") {
        console.log("Starting the engine…");
        // Loaded only here, so a run with no check on the engine never loads it.
        const { serveEngine } = await import("../simulator/engine-fixture.ts");
        const served = await serveEngine();
        engine = served;
        target = {
          CLAWTRATE_IOS_ENGINE: served.url,
          CLAWTRATE_IOS_ENGINE_CREDENTIAL: served.credential,
        };
      } else {
        const seeding = group.flags.includes("--no-seed")
          ? ""
          : " (it seeds its bots; a few minutes)";
        console.log(`Starting the development gateway instance ${record.instance}${seeding}…`);
        if (withT3Proof) {
          t3Tls = protectedCertificate();
          simctl(env, "keychain", device, "add-root-cert", t3Tls.ca);
          t3Approval = await serveT3Approval(t3Tls);
        }
        const start = () =>
          devGateway(
            "start",
            "--instance",
            record.instance,
            "--run-id",
            run,
            // No check calls the coding agent, and its start held turns up to 30 s each (#1479).
            "--no-coding-agent",
            ...startFlags(
              group.flags,
              t3Tls && t3Approval
                ? { ca: t3Tls.ca, origin: new URL(t3Approval.url).origin }
                : undefined,
            ),
          );
        let started = start();
        // These are the gateway health wait's two failures (startProblem in the dev tool).
        if (
          !stopping &&
          started.status === 1 &&
          /^(?:the development gateway exited after \d+ s, before it answered|timed out after \d+ s waiting for the development gateway, which is still running)$/m.test(
            started.stderr ?? "",
          )
        ) {
          console.log(
            "The development gateway did not answer during startup. Starting it once more.",
          );
          started = start();
        }
        if (started.status !== 0)
          throw new Error("pnpm dev-gateway start failed; its output above says which step.");
        const gateway = readDevConnection(REPO, { instance: record.instance });
        if (!gateway) throw new Error(`The instance ${record.instance} is not running.`);
        target = { CLAWTRATE_IOS_GATEWAY: gateway.url, CLAWTRATE_IOS_TOKEN: gateway.token };
      }
      const driverEnv = maestroEnv(await closedPort());
      if (stopping) return 130;

      child = spawn(
        join(REPO, "node_modules/.bin/vitest"),
        // Anything after the command goes to Vitest: `pnpm mobile:check --bail=1`.
        [
          "run",
          "--root",
          join(import.meta.dirname, "../simulator"),
          ...vitestArgs,
          ...(groups.length > 1 ? [`--tagsFilter=${group.filter}`] : []),
        ],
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
            CLAWTRATE_IOS_FORM: form,
            CLAWTRATE_IOS_BUNDLE: BUNDLE_ID,
            CLAWTRATE_IOS_APP: APP_PATH,
            CLAWTRATE_IOS_INSTANCE: record.instance,
            ...target,
            ...(withT3Proof && t3Tls && t3Approval
              ? {
                  NODE_EXTRA_CA_CERTS: t3Tls.ca,
                  CLAWTRATE_IOS_T3_HTTPS: t3Approval.url,
                }
              : {}),
          },
        },
      );
      const code = await new Promise<number>((resolve) =>
        child!.on("exit", (status) => resolve(status ?? 1)),
      );
      child = null;
      await engine?.close();
      engine = undefined;
      if (stopping || code !== 0) return stopping ? 130 : code;
    }
    return 0;
  } finally {
    await engine?.close();
    await t3Approval?.close();
    t3Tls?.close();
    saveDevLogs(record.instance, record.run);
    if (!clean(record, env)) process.exitCode = 1;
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
