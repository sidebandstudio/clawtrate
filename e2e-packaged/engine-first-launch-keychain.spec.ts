// The packaged app's first launch on its engine with real secure storage, in two launches of the
// same build, each on a fresh data folder under a Keychain name of its own:
// - an empty profile, first: its window comes up and answers, it quits normally, it never asks
//   whether secure storage is available, and it writes no pairing file;
// - the control: a disposable placeholder (no record, nothing secret) where a machine's pairing
//   is kept. It asks secure storage at least once, and is just as usable.
// The app writes its constant check lines (`KEYCHAIN_CHECK_SIGNALS`) only under a packaged launch
// check's own name: that the real secure-storage box is in use, and each availability ask.
//
// Run by the `keychain` job of `.github/workflows/ci.yml` alone (its title holds "Keychain",
// which that job's `-g` selects). Without that job's CLAWTRATE_CHECK_KEYCHAIN=1 and
// CLAWTRATE_CHECK_KEYCHAIN_PATH it is skipped. With them it fails before any launch, and before
// any `security` call but reading the default keychain, unless it is on a GitHub-hosted runner
// whose default keychain is the job's throwaway one under the runner's temporary folder: it must
// never touch a person's Keychain.

import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { KEYCHAIN_CHECK_SIGNALS } from "../apps/desktop/src/main/secret-box.ts";
import { ON_ENGINE } from "../apps/desktop/src/engine/mode.ts";
import { recordSuccessor } from "../e2e/run-record.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { gatedSpawn } from "../tools/dev-gateway/src/env.ts";
import { processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import { debuggingPort } from "./desktop-driver.ts";
import {
  CHECKOUT,
  launchArgs,
  launchPlace,
  packagedExecutable,
  processesUsing,
} from "./global-setup.ts";
import { quitWithin } from "./quit.ts";

const APP = process.env.CLAWTRATE_PACKAGED_APP ?? "";
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE ?? "";
const RECORD = process.env.CLAWTRATE_PACKAGED_RECORD ?? "";
/** Set by the `keychain` job: its runner's default login keychain is the disposable one it made. */
const KEYCHAIN_CHECK = process.env.CLAWTRATE_CHECK_KEYCHAIN === "1";
const KEYCHAIN_PATH = process.env.CLAWTRATE_CHECK_KEYCHAIN_PATH ?? "";

/** The two files a pairing is kept in, in the app's data folder: the other computer, a machine. */
const PAIRING_FILES = ["other-computer", "machine"];

/** Each step's bound, so that two launches and their checks end within the test's time. */
const MS = {
  /** One `security` call. */
  security: 10_000,
  /** The app's debugging port: `debuggingPort`'s own deadline. */
  port: 30_000,
  connect: 15_000,
  window: 60_000,
  title: 10_000,
  connected: 60_000,
  visible: 10_000,
  quit: 15_000,
  /** The app's helpers ending after it. */
  helpers: 10_000,
};
/** At most four `security` calls a launch: one look before, one after, a removal and a look. */
const LAUNCH_MS =
  4 * MS.security +
  MS.port +
  MS.connect +
  MS.window +
  MS.title +
  MS.connected +
  MS.visible +
  MS.quit +
  MS.helpers;
/** Reading the default keychain, writing two sandboxes, and room for the runner's own pauses. */
const SETUP_MS = MS.security + 30_000;

/** The job's throwaway keychain's name: `clawtrate-check-<16 hex>.keychain-db`. */
const THROWAWAY = /^clawtrate-check-[0-9a-f]{16}\.keychain-db$/;

/**
 * Fails unless this is a GitHub-hosted runner whose default keychain is exactly the job's
 * throwaway one, directly in the runner's temporary folder. It reads only the default keychain.
 */
function requireThrowawayKeychain(): void {
  expect(process.env.GITHUB_ACTIONS, "on GitHub Actions").toBe("true");
  expect(process.env.RUNNER_ENVIRONMENT, "on a GitHub-hosted runner").toBe("github-hosted");
  const temp = process.env.RUNNER_TEMP ?? "";
  expect(isAbsolute(temp), "the runner's temporary folder").toBe(true);
  const canonicalTemp = realpathSync.native(temp);
  expect(isAbsolute(KEYCHAIN_PATH), "the keychain's path").toBe(true);
  expect(basename(KEYCHAIN_PATH), "the job's throwaway keychain's name").toMatch(THROWAWAY);
  expect(realpathSync.native(dirname(KEYCHAIN_PATH)), "directly in that folder").toBe(
    canonicalTemp,
  );
  // The file itself, not a link to another keychain.
  expect(realpathSync.native(KEYCHAIN_PATH), "the keychain itself").toBe(
    join(canonicalTemp, basename(KEYCHAIN_PATH)),
  );
  const found = spawnSync("security", ["default-keychain"], {
    encoding: "utf8",
    timeout: MS.security,
  });
  expect(found.status, "security default-keychain").toBe(0);
  expect(found.stdout.trim().replace(/^"|"$/g, ""), "the default keychain").toBe(KEYCHAIN_PATH);
}

/**
 * Whether the item is in the throwaway keychain, from its metadata only: `security` exits 44
 * when there is no such item, and anything else but 0 is a failure, never taken as absent.
 */
function keychainHolds(service: string, account: string): boolean {
  const found = spawnSync(
    "security",
    ["find-generic-password", "-s", service, "-a", account, KEYCHAIN_PATH],
    { timeout: MS.security },
  );
  if (found.status === 0) return true;
  if (found.status === 44) return false;
  throw new Error(`security find-generic-password failed with ${found.status ?? found.signal}`);
}

type Hello = { state: { connection: { status: string } } };
const hello = (view: Page) =>
  view.evaluate(async () => {
    const host = (window as unknown as { clawtrateHost: { hello(): Promise<unknown> } })
      .clawtrateHost;
    return (await host.hello()) as Hello;
  });

/** How many of the app's output lines are exactly `line`. */
const linesOf = (log: string, line: string) => log.split("\n").filter((l) => l === line).length;

type Launch = { userData: string; box: number; asked: number };

/**
 * One launch on a fresh data folder under a Keychain name of its own: `prepare` runs on the
 * empty folder first. The window comes up and answers on its engine, and the app quits normally
 * with its helpers. Its item, if one was made, is removed by its exact name.
 */
async function launchUnderOwnName(
  run: string,
  label: string,
  prepare: (userData: string) => void,
): Promise<Launch> {
  // A name of this launch's own: safeStorage keeps its key in "<name> Safe Storage" / "<name> Key".
  const hex = randomBytes(8).toString("hex");
  const name = `Clawtrate Check ${hex}`;
  const service = `${name} Safe Storage`;
  const account = `${name} Key`;
  expect(keychainHolds(service, account), `${label}: no item of its own before it`).toBe(false);

  const parent = join(run, `engine-keychain-${label}`);
  mkdirSync(parent);
  const sandbox = writeSandbox({ instance: INSTANCE, parent });
  const userData = realpathSync.native(sandbox.appData);
  expect(readdirSync(userData), `${label}: the data folder starts empty`).toEqual([]);
  prepare(userData);

  const dir = join(run, `engine-keychain-${label}-launch`);
  const place = launchPlace(dir);
  // The account's own home for the Security framework, so the app finds the default keychain,
  // which the test requires to be the throwaway one (as the gateway's Keychain check does).
  delete place.env.CFFIXED_USER_HOME;
  place.env.HOME = homedir();
  const logPath = join(dir, "app.log");
  const logFd = openSync(logPath, "a", 0o600);
  const gated = gatedSpawn(
    spawn,
    packagedExecutable(APP),
    [...launchArgs(userData, sandbox.file, CHECKOUT), `--clawtrate-keychain-check=${hex}`],
    { cwd: place.cwd, env: place.env, stdio: ["ignore", logFd, logFd] },
  );
  const child = gated.child;
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  try {
    const found = processIdentity(child.pid!);
    if (found.state !== "alive") throw new Error("could not record the app's process");
    if (RECORD) recordSuccessor(RECORD, { pid: child.pid!, identity: found.identity });
  } catch (error) {
    gated.abort();
    closeSync(logFd);
    throw error;
  }
  gated.release();

  let cdp: Browser | undefined;
  let failed = true;
  try {
    cdp = await chromium.connectOverCDP(
      `http://127.0.0.1:${await debuggingPort(userData, child)}`,
      { timeout: MS.connect },
    );
    // The window is up, within the first launch's time.
    await expect
      .poll(() => cdp!.contexts().flatMap((context) => context.pages()).length, {
        timeout: MS.window,
      })
      .toBe(1);
    const view = cdp.contexts().flatMap((context) => context.pages())[0]!;
    await expect(view).toHaveTitle("Clawtrate", { timeout: MS.title });
    // And it answers: the host replies, on the engine it started.
    await expect
      .poll(async () => (await hello(view)).state.connection.status, { timeout: MS.connected })
      .toBe("connected");
    await expect(view.locator("body")).toBeVisible({ timeout: MS.visible });
    failed = false;
  } finally {
    // A normal quit, within the teardown's bounds, with its helpers.
    const quit = await quitWithin(
      () => child.kill("SIGTERM"),
      () => exited,
      async () => cdp?.close(),
      MS.quit,
    );
    if (!quit) {
      child.kill("SIGKILL");
      await exited;
    }
    closeSync(logFd);
    // The item's metadata, for cleanup and as a note only: it is not what this test checks.
    let made = false;
    try {
      made = keychainHolds(service, account);
    } finally {
      test.info().annotations.push({
        type: `${label}: keychain item`,
        description: made ? `"${service}" was made` : `"${service}" was not made`,
      });
      // This launch's own item, by its exact name, account and keychain, and checked gone.
      if (made) {
        spawnSync(
          "security",
          ["delete-generic-password", "-s", service, "-a", account, KEYCHAIN_PATH],
          { timeout: MS.security },
        );
        expect(keychainHolds(service, account), `${label}: its item is removed`).toBe(false);
      }
    }
    // On a failure, the app's last lines, as the other Keychain launches print them.
    if (failed || !quit)
      console.log(`--- ${label}: app log:\n${readFileSync(logPath, "utf8").slice(-4_000)}`);
    expect(quit, `${label}: the app quits within ${MS.quit / 1000} seconds`).toBe(true);
    await expect
      .poll(() => processesUsing(userData), {
        timeout: MS.helpers,
        message: `${label}: the app's helpers end with it`,
      })
      .toEqual([]);
  }
  const log = readFileSync(logPath, "utf8");
  return {
    userData,
    box: linesOf(log, KEYCHAIN_CHECK_SIGNALS.box),
    asked: linesOf(log, KEYCHAIN_CHECK_SIGNALS.asked),
  };
}

test("starts on its engine with real Keychain storage and nothing saved, without asking whether secure storage is available; a launch with a file there asks", async () => {
  test.skip(process.platform !== "darwin", "secure storage here is the macOS Keychain");
  test.skip(!ON_ENGINE, "this is the app on its engine");
  test.skip(
    !KEYCHAIN_CHECK || !KEYCHAIN_PATH,
    "run by the keychain job only, with CLAWTRATE_CHECK_KEYCHAIN=1 and CLAWTRATE_CHECK_KEYCHAIN_PATH naming its throwaway default keychain",
  );
  test.setTimeout(SETUP_MS + 2 * LAUNCH_MS);
  // Before any launch, and before any other `security` call.
  requireThrowawayKeychain();
  const run = process.env.CLAWTRATE_PACKAGED_PLACE!;

  // 1. The empty profile, first.
  const empty = await launchUnderOwnName(run, "empty", () => {});
  console.log(
    `keychain check, empty profile: box in use ${empty.box}, availability asks ${empty.asked}`,
  );
  expect(empty.box, "empty profile: the real secure-storage box is in use").toBe(1);
  expect(empty.asked, "empty profile: secure storage's availability is never asked").toBe(0);
  // Nothing was paired, so nothing was sealed into a pairing file.
  for (const file of PAIRING_FILES)
    expect(existsSync(join(empty.userData, file)), `empty profile: no ${file} file`).toBe(false);

  // 2. The control: a placeholder where a machine's pairing is kept.
  const control = await launchUnderOwnName(run, "control", (userData) =>
    writeFileSync(join(userData, "machine"), "placeholder: not a sealed record\n", {
      mode: 0o600,
    }),
  );
  console.log(
    `keychain check, control: box in use ${control.box}, availability asks ${control.asked}`,
  );
  expect(control.box, "control: the real secure-storage box is in use").toBe(1);
  expect(control.asked, "control: secure storage's availability is asked").toBeGreaterThan(0);

  for (const label of ["empty", "control"])
    rmSync(join(run, `engine-keychain-${label}`), { recursive: true, force: true });
});
