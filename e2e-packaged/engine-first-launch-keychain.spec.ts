// The packaged app's first launch on its engine with real secure storage: an empty data folder,
// the app under a Keychain name of its own, and nothing saved. Its window comes up and answers,
// it quits normally, and it writes no pairing file.
//
// Run only by the `keychain` job of `.github/workflows/ci.yml`, by hand on a discarded macOS
// runner whose default login keychain is a disposable one it made (its title holds "Keychain",
// which that job's `-g` selects). Anywhere else it is skipped: it must never touch a person's
// Keychain, and it checks that the default keychain is the disposable one before it starts.

import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

/**
 * Whether the item is in the disposable keychain, from its metadata only: `security` exits 44
 * when there is no such item, and anything else but 0 is a failure, never taken as absent.
 */
function keychainHolds(service: string, account: string): boolean {
  const found = spawnSync("security", [
    "find-generic-password",
    "-s",
    service,
    "-a",
    account,
    KEYCHAIN_PATH,
  ]);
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

test("starts on its engine with real Keychain storage and nothing saved: its window comes up, it quits, and no pairing file is written", async () => {
  test.skip(process.platform !== "darwin", "secure storage here is the macOS Keychain");
  test.skip(!ON_ENGINE, "this is the app on its engine");
  test.skip(
    !KEYCHAIN_CHECK || !KEYCHAIN_PATH,
    "run by the keychain job only, with CLAWTRATE_CHECK_KEYCHAIN=1 and CLAWTRATE_CHECK_KEYCHAIN_PATH naming its disposable default keychain",
  );
  test.setTimeout(180_000);
  // Only ever a disposable keychain: the account's default must be the one the job made.
  const defaultKeychain = spawnSync("security", ["default-keychain"], { encoding: "utf8" });
  expect(defaultKeychain.status).toBe(0);
  expect(defaultKeychain.stdout.trim().replace(/^"|"$/g, "")).toBe(KEYCHAIN_PATH);

  // A name of this run's own: safeStorage keeps its key in "<name> Safe Storage" / "<name> Key".
  const hex = randomBytes(8).toString("hex");
  const name = `Clawtrate Check ${hex}`;
  const service = `${name} Safe Storage`;
  const account = `${name} Key`;
  expect(keychainHolds(service, account), "no item of this run's exists before it").toBe(false);

  const run = process.env.CLAWTRATE_PACKAGED_PLACE!;
  const parent = join(run, "engine-keychain");
  mkdirSync(parent);
  const sandbox = writeSandbox({ instance: INSTANCE, parent });
  const userData = realpathSync.native(sandbox.appData);
  expect(readdirSync(userData), "the data folder starts empty").toEqual([]);

  const dir = join(run, "engine-keychain-launch");
  const place = launchPlace(dir);
  // The account's own home for the Security framework, so the app finds the default keychain,
  // which the test requires to be the disposable one (as the gateway's Keychain check does).
  delete place.env.CFFIXED_USER_HOME;
  place.env.HOME = homedir();
  const logFd = openSync(join(dir, "app.log"), "a", 0o600);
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
  try {
    cdp = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(userData, child)}`);
    // The window is up, within the first launch's time, with secure storage real.
    await expect
      .poll(() => cdp!.contexts().flatMap((context) => context.pages()).length, {
        timeout: 60_000,
      })
      .toBe(1);
    const view = cdp.contexts().flatMap((context) => context.pages())[0]!;
    await expect(view).toHaveTitle("Clawtrate");
    // And it answers: the host replies, on the engine it started.
    await expect
      .poll(async () => (await hello(view)).state.connection.status, { timeout: 60_000 })
      .toBe("connected");
    await expect(view.locator("body")).toBeVisible();
  } finally {
    // A normal quit, within the teardown's bounds, with its helpers.
    const quit = await quitWithin(
      () => child.kill("SIGTERM"),
      () => exited,
      async () => cdp?.close(),
      15_000,
    );
    if (!quit) {
      child.kill("SIGKILL");
      await exited;
    }
    closeSync(logFd);
    // Whether safeStorage made this run's item: Electron's own use of the Keychain makes it as
    // well as a store's ask would, so it is kept as a note, not taken for either.
    let made = false;
    try {
      made = keychainHolds(service, account);
    } finally {
      test.info().annotations.push({
        type: "keychain item",
        description: made ? `"${service}" was made` : `"${service}" was not made`,
      });
      // This run's own item, by its exact name, account and keychain, and checked gone.
      if (made) {
        spawnSync("security", [
          "delete-generic-password",
          "-s",
          service,
          "-a",
          account,
          KEYCHAIN_PATH,
        ]);
        expect(keychainHolds(service, account), "this run's item is removed").toBe(false);
      }
    }
    expect(quit, "the app quits within 15 seconds").toBe(true);
    expect(processesUsing(userData), "the app's helpers end with it").toEqual([]);
  }
  // Nothing was paired, so nothing was sealed into a pairing file.
  for (const file of PAIRING_FILES)
    expect(existsSync(join(userData, file)), `no ${file} file`).toBe(false);
  rmSync(parent, { recursive: true, force: true });
});
