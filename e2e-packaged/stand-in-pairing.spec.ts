// No development gateway runs on Windows (docs/decisions.md, the Windows job in CI), so the
// checks of a paired app in launch.spec.ts are skipped there. This pairs a copy of the packaged
// app with a gateway the test runs on loopback instead (stand-in-gateway.ts) and checks the
// app's side: the key it makes signs its connect, it asks for read alone and shows the code its
// key and the request give, an approval lets it in, Settings → Updates shows the build's date
// and commit, and after a restart it connects with the device token it saved, with nothing
// typed and nothing to approve. Once it has paired, the gateway's token typed into it is in
// none of its files.
import type { DesktopUpdates } from "../packages/core/src/desktop-updates.ts";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pairCode } from "../packages/core/src/device-approval.ts";
import { debuggingPort } from "./desktop-driver.ts";
import {
  CHECKOUT,
  launchArgs,
  launchPlace,
  packagedExecutable,
  processesUsing,
} from "./global-setup.ts";
import { quitWithin } from "./quit.ts";
import { standInGateway } from "./stand-in-gateway.ts";
import { askToClose, mainWindowTitle } from "./windows.ts";

const APP = process.env.CLAWTRATE_PACKAGED_APP!;
const SANDBOX = process.env.CLAWTRATE_PACKAGED_SANDBOX!;

/** The files under `path` that hold the value, as UTF-8 or UTF-16 text. */
function holding(path: string, value: string): string[] {
  const stat = lstatSync(path);
  if (stat.isDirectory())
    return readdirSync(path).flatMap((name) => holding(join(path, name), value));
  if (!stat.isFile()) return [];
  const bytes = readFileSync(path);
  return bytes.includes(Buffer.from(value, "utf8")) || bytes.includes(Buffer.from(value, "utf16le"))
    ? [path]
    : [];
}

/**
 * Starts a copy of the packaged app on `data`, with the run's sandbox and a home, temporary
 * folder and working folder of its own under `run`, and hands its window to `act`. Then asks it
 * to close as Windows does at sign-out: it must exit 0 within 15 seconds, and its helpers end
 * within 10 seconds of it.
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
  let left: number[];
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
  } finally {
    if (copy.exitCode === null && copy.signalCode === null) {
      // Only the copy: on Windows this ends its process alone, not its tree.
      copy.kill("SIGKILL");
      // Bounded: a copy that could not be ended never exits. The list below names it.
      await Promise.race([exited, sleep(10_000)]);
    }
    // Its helpers end by themselves once it has. Any left fail the test, listed but not ended.
    for (let i = 0; i < 50 && processesUsing(data).length > 0; i += 1) await sleep(200);
    left = processesUsing(data);
  }
  expect(left, "the copy's processes end within 10 seconds of it").toEqual([]);
}

test("pairs for read with a gateway on loopback, shows its build in Settings, and after a restart reconnects with its saved pairing alone", async () => {
  test.skip(
    process.platform !== "win32",
    "on macOS launch.spec.ts pairs with the run's own development gateway",
  );
  test.setTimeout(240_000);
  const run = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "paired-")),
  );
  const data = join(run, "data");
  mkdirSync(data);
  const gateway = await standInGateway();
  try {
    let deviceId = "";
    let issued: string | null = null;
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
      expect(request.scopes).toEqual(["operator.read"]);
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
      issued = gateway.deviceToken(deviceId);
      expect(issued, "the device token the gateway gave").not.toBeNull();

      // F-561: Settings opens once the app is paired.
      const updates = await view.evaluate(() =>
        (
          window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
        ).clawtrateHost.desktopUpdates.get(),
      );
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      expect(updates.build?.commit).toBe(commit);
      await view.keyboard.press("Control+,");
      const settings = view.getByRole("dialog", { name: "Settings" });
      await settings.getByRole("button", { name: "Updates", exact: true }).click();
      const details = settings.getByTestId("build-details");
      await details.locator("summary").click();
      await expect(details).toContainText(commit);
      await expect(details).toContainText(
        `${updates.build!.releaseDate!.slice(0, 16).replace("T", " ")} UTC`,
      );
      await view.keyboard.press("Escape");
    });
    expect(readdirSync(join(data, "gateway"))).toEqual(
      expect.arrayContaining(["device-key.pem", "state.json"]),
    );

    // A restart on the same data folder: an automated launch reopens no gateway by itself, so
    // the address is given again, with no token.
    const since = gateway.connects.length;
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
    // Every connect since the restart: the saved device token alone, from the same key.
    const again = gateway.connects
      .slice(since)
      .map(({ auth, device }) => ({ auth, id: device?.id }));
    expect(again.length, "the restarted app's connects").toBeGreaterThan(0);
    for (const each of again) expect(each).toEqual({ auth: { deviceToken: issued }, id: deviceId });
    expect(gateway.refusals).toEqual([]);
  } finally {
    await gateway.close();
  }
  // Windows keeps it in the settings file only while the pairing waits: the device token
  // replaces it there, and no other file of the app's holds it.
  expect(holding(run, gateway.token), "the files that hold the gateway's token").toEqual([]);
});
