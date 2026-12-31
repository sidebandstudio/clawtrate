// `pnpm mobile:dev --device "<name or UDID>"`: the iPhone app live on one Simulator device. It
// starts the checks' engine (`serveEngine`: a scripted agent, a temporary home, loopback only) with
// a few sample bots, makes a Debug build when a native input changed since the last one, installs
// it on the named device, starts Metro, and launches the app on the engine as its owner, the way
// the checks do (`src/host/dev-engine.ts`). A JavaScript change then shows through Fast Refresh.
// Ctrl-C stops Metro and the engine and removes the engine's home. No other device is touched.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { bootDevice, installApp, within } from "./boot.ts";
import { APP_DIR, appPath, build, BUILD_DIR, BUNDLE_ID } from "./build.ts";
import { findDeveloperDir } from "./xcode.ts";

const REPO = join(APP_DIR, "../..");
const KEY_FILE = join(BUILD_DIR, "dev-native.key");
const METRO_PORT = 8081;
const METRO_WAIT_MS = 3 * 60_000;

/** The `--device` the command was given: a Simulator device's name or UDID. */
export function parseDevice(argv: string[]): string {
  const { values } = parseArgs({ args: argv, options: { device: { type: "string" } } });
  const device = values.device?.trim();
  if (!device)
    throw new Error('Name a Simulator device: pnpm mobile:dev --device "<name or UDID>"');
  return device;
}

type Listed = { udid: string; name: string; state: string; isAvailable?: boolean };

/** The one available device `wanted` names, by UDID or by its exact name, from `simctl list devices -j`. */
export function findDevice(listJson: string, wanted: string): Listed {
  const { devices } = JSON.parse(listJson) as { devices: Record<string, Listed[]> };
  const all = Object.values(devices)
    .flat()
    .filter((device) => device.isAvailable !== false);
  const byId = all.find((device) => device.udid.toUpperCase() === wanted.toUpperCase());
  if (byId) return byId;
  const named = all.filter((device) => device.name === wanted);
  if (named.length === 1) return named[0]!;
  if (named.length === 0) throw new Error(`No available Simulator device is named "${wanted}".`);
  throw new Error(
    `${named.length} Simulator devices are named "${wanted}"; pass one's UDID: ${named.map((device) => device.udid).join(", ")}.`,
  );
}

/** Every file under `path`, or `path` itself, in a fixed order. */
function filesUnder(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .sort()
    .flatMap((name) => filesUnder(join(path, name)));
}

/**
 * A hash of what the native build is made from: app.json and the config plugins prebuild reads,
 * the app's native modules and icon, its dependencies and the lockfile that pins them, the Xcode
 * that builds it, and the setting that adds the notification extension. JavaScript isn't in it:
 * Metro serves that.
 */
export function nativeKey(
  repo: string,
  developerDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const hash = createHash("sha256");
  hash.update(
    `${developerDir}\0${env.EXPO_PUBLIC_CLAWTRATE_BRIEFS ?? ""}\0${env.EXPO_PUBLIC_CLAWTRATE_WIDGETS ?? ""}\0`,
  );
  const inputs = ["app.json", "package.json", "config", "modules", "assets/icon.png"].map((path) =>
    join(repo, "apps/mobile", path),
  );
  for (const file of [join(repo, "pnpm-lock.yaml"), ...inputs].flatMap(filesUnder)) {
    hash.update(`${relative(repo, file)}\0`);
    hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

/** 8081 when it is free on loopback, otherwise a free port the system picks. */
async function metroPort(): Promise<number> {
  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        const { port: bound } = server.address() as { port: number };
        server.close(() => resolve(bound));
      });
    });
  return listen(METRO_PORT).catch(() => listen(0));
}

/** Resolves once Metro answers on the port; fails if it exits first or takes too long. */
async function metroReady(port: number, metro: ChildProcess): Promise<void> {
  const until = Date.now() + METRO_WAIT_MS;
  while (Date.now() < until) {
    if (metro.exitCode !== null || metro.signalCode !== null)
      throw new Error(`Metro exited (${metro.exitCode ?? metro.signalCode}) before it was ready.`);
    const status = await fetch(`http://127.0.0.1:${port}/status`)
      .then((response) => response.text())
      .catch(() => "");
    if (status === "packager-status:running") return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Metro did not answer on port ${port} within ${METRO_WAIT_MS / 60_000} minutes.`);
}

function simctl(env: NodeJS.ProcessEnv, ...args: string[]): string {
  const result = spawnSync("xcrun", ["simctl", ...args], { env, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`simctl ${args[0]} failed: ${result.stderr.trim() || result.error?.message}`);
  return result.stdout;
}

/** A few bots on the engine, one with a reply in its main task and one with a second task. */
async function seed(url: string, credential: string) {
  const fixture = await import("../simulator/engine-fixture.ts");
  const [fern, basil] = await fixture.engineBots(url, credential, ["Fern", "Basil"]);
  await fixture.engineBots(url, credential, ["Juniper"], fixture.ENGINE_TALKER);
  await fixture.engineBots(url, credential, ["Rowan"], fixture.ENGINE_ASKER);
  const fernTasks = await fixture.engineTasks(url, credential, fern!);
  await fixture.engineSend(
    url,
    credential,
    fernTasks.find((task) => task.isMain)!.key,
    "Water the beds",
  );
  await fixture.engineNewTask(url, credential, basil!, "Spring planting");
}

async function main() {
  const wanted = parseDevice(process.argv.slice(2));
  const developerDir = findDeveloperDir();
  const env = { ...process.env, DEVELOPER_DIR: developerDir };
  const device = findDevice(simctl(env, "list", "devices", "-j"), wanted);
  console.log(`Device: ${device.name} (${device.udid}), ${device.state}`);

  let engine: { close(): Promise<void> } | undefined;
  let metro: ChildProcess | undefined;
  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    if (metro?.pid !== undefined && metro.exitCode === null && metro.signalCode === null) {
      console.log(`Stopping Metro (process group ${metro.pid})…`);
      try {
        // Metro runs in a process group of its own, started here: that group, and nothing else.
        process.kill(-metro.pid, "SIGTERM");
      } catch (error) {
        console.error(`Stopping Metro failed: ${String(error)}`);
      }
    }
    if (engine) {
      console.log("Stopping the engine and removing its home…");
      await engine.close().catch((error: unknown) => {
        console.error(`Stopping the engine failed: ${String(error)}`);
        code ||= 1;
      });
    }
    process.exit(code);
  };
  process.on("SIGINT", () => void stop(130));
  process.on("SIGTERM", () => void stop(143));

  try {
    const key = nativeKey(REPO, developerDir);
    const app = appPath("Debug");
    const kept = existsSync(KEY_FILE) ? readFileSync(KEY_FILE, "utf8") : "";
    if (kept === key && existsSync(app))
      console.log("No native change since the last Debug build: skipping it.");
    else {
      console.log("Making a Debug build (the first takes several minutes).");
      build("Debug");
      writeFileSync(KEY_FILE, key);
    }

    console.log("Booting the device, if it isn't, without opening the Simulator window…");
    bootDevice(device.udid, [], within(env));
    installApp(device.udid, app, within(env));

    console.log("Starting the engine on a scripted agent, in a temporary home…");
    const { serveEngine } = await import("../simulator/engine-fixture.ts");
    const served = await serveEngine();
    engine = served;
    await seed(served.url, served.credential);
    console.log(`Engine: ${served.url}, with the bots Fern, Basil, Juniper and Rowan.`);

    const port = await metroPort();
    if (port !== METRO_PORT) console.log(`Port ${METRO_PORT} is taken: Metro uses ${port}.`);
    console.log(`Starting Metro on port ${port}…`);
    const metroEnv: NodeJS.ProcessEnv = {
      ...process.env,
      EXPO_NO_TELEMETRY: "1",
      EXPO_OFFLINE: "1",
    };
    // Expo's Metro watches no files under CI, and Fast Refresh needs it to.
    delete metroEnv.CI;
    metro = spawn("pnpm", ["exec", "expo", "start", "--port", String(port), "--localhost"], {
      cwd: APP_DIR,
      env: metroEnv,
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    });
    metro.on("exit", (code, signal) => {
      if (stopping) return;
      console.error(`Metro exited (${code ?? signal}).`);
      void stop(1);
    });
    await metroReady(port, metro);

    console.log("Launching the app on the engine…");
    simctl(
      {
        ...env,
        SIMCTL_CHILD_CLAWTRATE_ENGINE_URL: served.url,
        SIMCTL_CHILD_CLAWTRATE_ENGINE_CREDENTIAL: served.credential,
      },
      "launch",
      "--terminate-running-process",
      device.udid,
      BUNDLE_ID,
      // Where the Debug build loads its JavaScript from, when Metro isn't on 8081.
      "-RCT_jsLocation",
      `127.0.0.1:${port}`,
    );
    console.log(
      "Ready. Edit apps/mobile and the device shows it in seconds. Ctrl-C stops Metro and the engine.\n" +
        "The app is on the engine only for this launch: launched again by hand, it asks to pair.",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await stop(1);
  }
}

if (process.argv[1] === import.meta.filename) void main();
