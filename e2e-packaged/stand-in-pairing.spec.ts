// No development gateway runs on Windows (docs/decisions.md, the Windows job in CI), so the
// checks of a paired app in launch.spec.ts are skipped there. This pairs a copy of the packaged
// app with a gateway the test runs on loopback instead (stand-in-gateway.ts) and checks the
// app's side: the key in its own profile signs its connect, it asks for read alone and shows the
// code its key and the request give, an approval lets it in, Settings → Updates shows the build's
// date and commit, and after a restart it connects with the device token it saved, with nothing
// typed and nothing to approve. After each quit, the gateway's token typed into it is in none of
// its files. No check shows a token's value.
import type { DesktopUpdates } from "../packages/core/src/desktop-updates.ts";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pairCode } from "../packages/core/src/device-approval.ts";
import { ON_ENGINE } from "../apps/desktop/src/engine/mode.ts";
import { debuggingPort } from "./desktop-driver.ts";
import {
  CHECKOUT,
  launchArgs,
  launchPlace,
  packagedExecutable,
  processesUsing,
} from "./global-setup.ts";
import { quitWithin } from "./quit.ts";
import {
  codeOf,
  deviceIdOf,
  standInGateway,
  survivorsBy,
  TOKEN_ENCODINGS,
  tokenFiles,
  type SeenConnect,
} from "./stand-in-gateway.ts";
import { askToClose, mainWindowTitle } from "./windows.ts";

const APP = process.env.CLAWTRATE_PACKAGED_APP!;
const SANDBOX = process.env.CLAWTRATE_PACKAGED_SANDBOX!;
const READ = ["operator.read"];

/**
 * What is left of a copy once it has quit, or once a step failed, within one 10-second deadline
 * that counts every wait and every process list's own time. The copy, while Node hasn't reported
 * its exit, is ended by its handle, which reaches no other process; its helpers are only waited
 * for, and nothing is ended by PID. Each problem is said by PID and error code, never by path.
 */
async function leftOf(copy: ChildProcess, exited: Promise<unknown>, data: string) {
  const end = performance.now() + 10_000;
  const problems: string[] = [];
  const running = () => copy.exitCode === null && copy.signalCode === null;
  if (copy.pid !== undefined && running()) {
    try {
      copy.kill();
    } catch (error) {
      problems.push(`the copy (pid ${copy.pid}) could not be ended by its handle${codeOf(error)}`);
    }
    await Promise.race([exited, sleep(Math.max(0, end - performance.now()))]);
    if (running()) problems.push(`the copy (pid ${copy.pid}) had not exited`);
  }
  const { left, problem } = await survivorsBy(end, (timeout) => processesUsing(data, timeout));
  if (problem) problems.push(problem);
  if (left?.length)
    problems.push(
      `processes naming the copy's data folder were still running and were not ended: pid ${left.join(", ")}`,
    );
  return problems;
}

/**
 * Starts a copy of the packaged app on `data`, with the run's sandbox and a home, temporary
 * folder and working folder of its own under `run`, and hands its window to `act`. Then asks it
 * to close as Windows does at sign-out: it must exit 0 within 15 seconds, and leave nothing
 * running 10 seconds later. A failed step's own error is what fails the test; what was left of
 * the copy then is printed beside it.
 */
async function withCopy(run: string, data: string, act: (view: Page) => Promise<void>) {
  // An earlier launch's port file would name a port no app listens on now.
  rmSync(join(data, "DevToolsActivePort"), { force: true });
  const place = launchPlace(run);
  // Node puts the copy in a job object that Windows closes when this worker exits, so the
  // copy ends with it.
  const copy = spawn(packagedExecutable(APP), launchArgs(data, SANDBOX, CHECKOUT), {
    cwd: place.cwd,
    env: place.env,
    stdio: "ignore",
  });
  // A copy that cannot start emits `error` and may never emit `exit`: either ends the wait.
  const exited = new Promise((resolve) => {
    copy.once("exit", resolve);
    copy.once("error", resolve);
  });
  let cdp: Browser | undefined;
  let failed: { error: unknown } | null = null;
  try {
    cdp = await chromium.connectOverCDP(`http://127.0.0.1:${await debuggingPort(data, copy)}`);
    await expect
      .poll(() => cdp!.contexts().flatMap((context) => context.pages()).length)
      .toBeGreaterThan(0);
    await act(cdp.contexts().flatMap((context) => context.pages())[0]!);
    // Windows refuses the close message until the window is shown.
    await expect.poll(() => mainWindowTitle(copy.pid!), { timeout: 20_000 }).toBe("Clawtrate");
    const quit = await quitWithin(
      () => expect(askToClose(copy.pid!), "asking the copy to close").toBeNull(),
      () => exited,
      async () => cdp?.close(),
      15_000,
    );
    expect(quit, "the copy quits within 15 seconds").toBe(true);
    expect(copy.exitCode, "the copy's exit code").toBe(0);
  } catch (error) {
    failed = { error };
  }
  const left = await leftOf(copy, exited, data);
  if (failed) {
    if (left.length > 0) console.error(`After the failure, of the copy: ${left.join("; ")}`);
    throw failed.error;
  }
  expect(left, "what was left of the copy 10 seconds after it quit").toEqual([]);
}

test("pairs for read with a gateway on loopback, shows its build in Settings, and after a restart reconnects with its saved pairing alone", async () => {
  test.skip(
    process.platform !== "win32",
    "on macOS launch.spec.ts pairs with the run's own development gateway",
  );
  test.skip(ON_ENGINE, "the app runs on its engine and pairs with no gateway");
  test.setTimeout(240_000);
  const run = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "paired-")),
  );
  const data = join(run, "data");
  mkdirSync(data);
  const gateway = await standInGateway();
  /**
   * The copy's own files, read once it has quit: its profile's credential files are among them,
   * and none holds the typed gateway token. Only paths and encodings are ever shown.
   */
  const noTokenIn = (when: string) => {
    const { scanned, found } = tokenFiles(run, gateway.token);
    expect(scanned, `the copy's files read ${when}`).toEqual(
      expect.arrayContaining(["data/gateway/device-key.pem", "data/gateway/state.json"]),
    );
    expect(
      found,
      `the copy's files that hold the typed gateway token ${when}, read as ${Object.keys(TOKEN_ENCODINGS).join(", ")}`,
    ).toEqual([]);
  };
  try {
    let deviceId = "";
    const connect = (credential: string, outcome: SeenConnect["outcome"]): SeenConnect => ({
      deviceId,
      scopes: READ,
      credentials: [credential],
      outcome,
    });
    await withCopy(run, data, async (view) => {
      await expect(view.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
      await view.getByRole("button", { name: "Advanced" }).click();
      await view.getByPlaceholder("Gateway address").fill(gateway.url);
      await view.getByPlaceholder("Gateway token, for pairing").fill(gateway.token);
      await view.getByRole("button", { name: "Connect" }).click();
      // One request, from the key the app made, which signed its connect; a refusal says why not.
      await expect
        .poll(() => ({ requests: gateway.requests().length, refusals: gateway.refusals }), {
          timeout: 20_000,
        })
        .toEqual({ requests: 1, refusals: [] });
      await expect(view.getByRole("heading", { name: "Approve this device" })).toBeVisible();
      const request = gateway.requests()[0]!;
      deviceId = request.deviceId;
      // Read alone: Windows keeps no credential in secure storage, so a pairing asks for no more.
      expect(request.scopes).toEqual(READ);
      const asked = view.getByRole("list", { name: "This device asks to" }).getByRole("listitem");
      await expect(asked).toHaveCount(1);
      await expect(asked).toHaveAttribute("data-scope", "operator.read");
      await expect(view.getByTestId("pairing-code")).toContainText(
        pairCode(request.publicKey, request.requestId)!,
      );

      gateway.approve(request.requestId);
      await expect(view.getByTestId("bot-list").getByText("Juniper")).toBeVisible({
        timeout: 30_000,
      });

      // F-561: Settings opens once the app is paired.
      const updates = await view.evaluate(() =>
        (
          window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
        ).clawtrateHost.desktopUpdates.get(),
      );
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      expect(updates.build?.commit).toBe(commit);
      expect(updates.build?.releaseDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const built = `${updates.build!.releaseDate!.slice(0, 16).replace("T", " ")} UTC`;
      await view.keyboard.press("Control+,");
      // Settings is a page: its list in the rail, its section where the chat was.
      const settings = view
        .getByRole("navigation", { name: "Settings" })
        .or(view.getByTestId("settings"));
      await settings.getByRole("button", { name: "Updates", exact: true }).click();
      const details = settings.getByTestId("build-details");
      const fact = (label: string) =>
        details
          .locator("dl.facts > div")
          .filter({ has: view.locator("dt", { hasText: label }) })
          .locator("dd");
      // Closed until opened: the values are in the page, and not shown.
      await expect(details).toHaveJSProperty("open", false);
      await expect(fact("Commit")).toBeHidden();
      await details.locator("summary").click();
      await expect(details).toHaveJSProperty("open", true);
      await expect(fact("Built")).toBeVisible();
      await expect(fact("Built")).toHaveText(built);
      await expect(fact("Commit")).toBeVisible();
      await expect(fact("Commit")).toHaveText(commit);
      await view.keyboard.press("Escape");
    });
    // Before the restart, every connect came from the same device and asked for read alone: those
    // that waited and then the one the approval let in, with the gateway's token, and any after
    // it with the device token the stand-in gave this device.
    const before = gateway.seen.slice();
    const approved = before.findIndex(({ outcome }) => outcome === "hello");
    expect(approved, "the connect the approval let in, after one that waited").toBeGreaterThan(0);
    expect(before).toEqual([
      ...before.slice(0, approved).map(() => connect("gateway token", "pairing required")),
      connect("gateway token", "hello"),
      ...before.slice(approved + 1).map(() => connect("device token it gave this device", "hello")),
    ]);
    // The device the stand-in paired is the key in the copy's own profile.
    expect(deviceIdOf(join(data, "gateway", "device-key.pem")), "the profile key's device id").toBe(
      deviceId,
    );
    noTokenIn("after its first quit");

    // A restart on the same data folder: an automated launch reopens no gateway by itself, so
    // the address is given again, with no token.
    const since = gateway.seen.length;
    await withCopy(run, data, async (view) => {
      await expect(view.getByRole("heading", { name: "Where does OpenClaw run?" })).toBeVisible();
      await view.getByRole("button", { name: "Advanced" }).click();
      await view.getByPlaceholder("Gateway address").fill(gateway.url);
      await expect(view.getByPlaceholder("Gateway token, for pairing")).toHaveValue("");
      await view.getByRole("button", { name: "Connect" }).click();
      await expect(view.getByTestId("bot-list").getByText("Juniper")).toBeVisible({
        timeout: 30_000,
      });
      await expect(view.getByRole("heading", { name: "Approve this device" })).toHaveCount(0);
    });
    // Every connect since the restart: the same device, read alone, the saved device token alone.
    const after = gateway.seen.slice(since);
    expect(after.length, "the restarted copy's connects").toBeGreaterThan(0);
    expect(after).toEqual(after.map(() => connect("device token it gave this device", "hello")));
    expect(gateway.refusals).toEqual([]);
    noTokenIn("after its second quit");
  } finally {
    await gateway.close();
  }
});
