// The same main entry, sandboxed preload and renderer as the launch check.
// Only this temporary build links the service to the test's own feed.
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  statSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  rmSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import type { DesktopUpdates } from "../packages/core/src/desktop-updates.ts";
import { join } from "node:path";
import { captureHostState } from "../apps/desktop/test/update/host-state.ts";
import { printPhases } from "../apps/desktop/test/update/screen-test-phases.ts";
import { readSteps } from "../apps/desktop/test/update/screen-test-steps.ts";
import { observeRefusal } from "../apps/desktop/test/update/refusal-observation.ts";
import { stopElectron } from "../apps/desktop/test/update/stop-electron.ts";
import { bytes, feedFor, feedServer, json, payload } from "../apps/desktop/test/update/harness.ts";
import { fileKeyFor, FILE_EXTENSION, LINUX_KEYS } from "../apps/desktop/src/main/update/feed.ts";
import { signedFeed } from "../apps/desktop/src/main/update/windows-feed.ts";
import { PRIVATE_DIRECTORIES_TIMEOUT_MS } from "../apps/desktop/src/main/private-update-directory.ts";
import { appEnv, debuggingPort, ownWindow } from "../e2e-packaged/desktop-driver.ts";
import { powershellAsync } from "../e2e-packaged/windows-beta/app.ts";
import {
  lookScript,
  parseLook,
  restartStates,
  runState,
  walkWindow,
} from "../e2e-packaged/windows-beta/first-window.ts";
import { starts, within } from "./starts.ts";

type TestApp = {
  page: Page;
  relaunch: (version: string) => Promise<Page>;
  server: Awaited<ReturnType<typeof feedServer>>;
  filePath: string;
  body: Buffer;
  profile: string;
  resume: () => void;
  manifest: Record<string, unknown>;
  rendererRequests: string[];
  /** The running app's process id. */
  pid: () => number;
};

/** The app's own limit for making an offer's folders, and a moment to send the request. */
const folderWait = PRIVATE_DIRECTORIES_TIMEOUT_MS + 5_000;

/**
 * How long a downloaded file's check may take, and its one more read-back at Restart. On Windows
 * each read-back is a PowerShell run that compiles a C# helper. The check, with two of them,
 * usually ends within 2 s on a hosted runner. The slowest one measured took 12 s (#577).
 */
const checkWait = 30_000;

/**
 * How long the app's own window may take to draw its sidebar, which waits for the engine. The
 * first starts share a Windows runner with an installer being built, and one drew it just after
 * 30 s.
 */
const sidebarWait = 60_000;

/**
 * A long wait's limit, also added to the running test's deadline. The rest of the
 * deadline stays the spec's usual time for the app's start, clicks and short checks,
 * so a slow run ends at this wait and its own message, not the test's (#577).
 */
function longWait(timeout: number) {
  const { timeout: deadline } = test.info();
  // No deadline, as when debugging, stays none.
  if (deadline) test.setTimeout(deadline + timeout);
  return { timeout };
}

type ProbeWindow = Window & {
  notes?: string[];
  clawtrateHost: { desktopUpdates: DesktopUpdates };
  seenUpdates: string[];
};

const test = base.extend<{
  desktopApp: TestApp;
  installer: "unsigned" | "mac" | "mac-unconfirmed" | "manual";
  /** Whether the app's own checks, at launch and every hour, run. */
  quietChecks: boolean;
  /** A Linux build's own signed feed: the public key it is checked with, or none. */
  linuxFeedKey: string | null;
}>({
  installer: ["manual", { option: true }],
  quietChecks: [false, { option: true }],
  linuxFeedKey: [null, { option: true }],
  desktopApp: async ({ playwright, installer, quietChecks, linuxFeedKey }, use, testInfo) => {
    const builtOut = process.env.CLAWTRATE_UPDATE_TEST_OUT;
    if (!builtOut) throw new Error("Missing CLAWTRATE_UPDATE_TEST_OUT from globalSetup");
    const start = starts(join(builtOut, ".."));
    start.check();
    const desktop = join(import.meta.dirname, "../apps/desktop");
    const require = createRequire(join(desktop, "package.json"));
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-update-app-")));
    const cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
    );
    const resume = Promise.withResolvers<void>();
    // Set when the start or the after-test capture throws. That error is reported, not cleanup's.
    let failed = false;
    try {
      const server = await feedServer();
      cleanup.defer(() => server.close());
      const key = fileKeyFor(process.platform, process.arch);
      if (!key) throw new Error("The desktop check needs a supported package target");
      const { body, sha512 } = payload(4000000);
      const filePath = "/file." + FILE_EXTENSION[key];
      const file = { url: server.origin + filePath, size: body.length, sha512 };
      const manifest = feedFor(server.origin, "1.1.0", file, { files: { [key]: file } });
      server.route("/stable", json(manifest));
      server.route(
        "/nightly",
        json({ ...manifest, track: "nightly", version: "0.1.0-beta.20261101.1" }),
      );
      server.route(filePath, async (_, response) => {
        response.writeHead(200, { "content-length": body.length });
        response.write(body.subarray(0, 2000000));
        await resume.promise;
        response.end(body.subarray(2000000));
      });
      const env = appEnv();
      cpSync(builtOut, join(dir, "out"), { recursive: true });
      cpSync(join(desktop, "resources"), join(dir, "resources"), { recursive: true });
      symlinkSync(
        join(desktop, "node_modules"),
        join(dir, "node_modules"),
        process.platform === "win32" ? "junction" : "dir",
      );
      const profile = join(dir, "profile");
      const rendererRequests: string[] = [];
      let previous: ChildProcess | undefined;
      async function launch(version: string) {
        if (previous) {
          await stopElectron(previous);
          rmSync(join(profile, "DevToolsActivePort"), { force: true });
        }
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({
            name: "update-screen-test",
            version,
            type: "module",
            main: "out/main/index.js",
          }),
        );
        const app = spawn(
          require("electron"),
          [dir, "--user-data-dir=" + profile, "--remote-debugging-port=0"],
          {
            cwd: dir,
            env: {
              ...env,
              UPDATE_SCREEN_TEST_PORT: String(server.port),
              UPDATE_SCREEN_TEST_INSTALLER: installer,
              CLAWTRATE_DEV_INSTANCE: `update-ui-test-${testInfo.parallelIndex}`,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        previous = app;
        // The app's own output, its last 16 KiB, read as it comes so a full pipe never holds it.
        let output = "";
        const keep = (chunk: Buffer) => (output = (output + chunk.toString("utf8")).slice(-16_384));
        app.stdout!.on("data", keep);
        app.stderr!.on("data", keep);
        cleanup.defer(() => stopElectron(app));
        let shown: Page | undefined;
        try {
          await within("process started", once(app, "spawn"));
          const port = await debuggingPort(profile, app);
          const browser = await within(
            "debugger connected",
            playwright.chromium.connectOverCDP("http://127.0.0.1:" + port),
          );
          cleanup.defer(() => browser.close());
          const page = await ownWindow(browser, () =>
            app.exitCode === null && app.signalCode === null
              ? "not reported"
              : { code: app.exitCode, signal: app.signalCode },
          );
          shown = page;
          page.on("request", (r) => {
            if (/^https?:/.test(r.url())) rendererRequests.push(r.url());
          });
          // On Windows the title row draws inside .app while the engine starts. The
          // shell that handles the Settings shortcut is ready once the rail appears.
          const { timeout } = longWait(sidebarWait);
          await within("sidebar drawn", page.locator(".rail").waitFor({ timeout: 0 }), timeout);
          return page;
        } catch (cause) {
          // What the app printed, its data folder and its window say where its start stopped. A
          // page can be its own address, and 300 KB of it held the report up for minutes.
          let files: string;
          try {
            files = readdirSync(profile).join(", ");
          } catch (error) {
            files = String(error);
          }
          const text = await shown
            ?.locator("body")
            .innerText({ timeout: 2_000 })
            .catch((error: Error) => error.message.split("\n")[0]);
          throw new Error(
            `${(cause as Error).message}\nProcess: ${app.exitCode ?? "running"}\nData folder: ${files}\nWindow: ${shown?.url().slice(0, 200) ?? "none"} ${JSON.stringify(text ?? "")}\nApp output:\n${output}`,
            { cause },
          );
        }
      }
      // The account's alone, as Electron makes it, whatever the umask lets the group do.
      if (quietChecks) {
        mkdirSync(profile, { recursive: true, mode: 0o700 });
        writeFileSync(join(profile, "quiet-checks"), "");
      }
      if (linuxFeedKey) {
        mkdirSync(profile, { recursive: true, mode: 0o700 });
        writeFileSync(join(profile, "linux-feed-key"), linuxFeedKey);
      }
      const page = await launch("0.1.0").catch((error: unknown) => {
        start.failed(error);
        throw error;
      });
      start.ok();
      await use({
        page,
        relaunch: launch,
        server,
        filePath,
        body,
        profile,
        resume: resume.resolve,
        manifest,
        rendererRequests,
        pid: () => previous!.pid!,
      });
      if (testInfo.status === testInfo.expectedStatus) {
        // So the log measures each PowerShell step on this machine (#577).
        const steps = readSteps(profile);
        if (process.platform === "win32") printPhases(profile);
        if (steps) console.log("Update steps", JSON.stringify(steps));
      } else {
        // The failure's one capture, which printed its steps and the host's status.
        await captureHostState(
          testInfo,
          profile,
          server.requests,
          rendererRequests,
          hostReading(page),
        );
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      // A locked or unreadable diagnostic must not skip the cleanup.
      try {
        const failure = join(dir, "profile", "folder-error.txt");
        if (existsSync(failure))
          console.error("Update folder:", readFileSync(failure, "utf8").slice(0, 4096));
      } catch (error) {
        console.error("Update folder diagnostic unreadable:", error);
      }
      resume.resolve();
      await cleanup.disposeAsync().catch((error: unknown) => {
        if (!failed) throw error;
        // Printed on its own, so the first error still fails the test.
        console.error("Cleanup after the failure also failed:", error);
      });
    }
  },
});

// A failure may be visible only in the host's state, which fixture teardown closes away.
test.afterEach(async ({ desktopApp }, testInfo) => {
  if (testInfo.status === "passed" || testInfo.status === "skipped") return;
  // An app that never started has no state to read, and its own error says why.
  if (!desktopApp) return;
  // A test that captured before its own cleanup gets that capture, still under way or done.
  await captureHostState(
    testInfo,
    desktopApp.profile,
    desktopApp.server.requests,
    desktopApp.rendererRequests,
    hostReading(desktopApp.page),
  );
});

/** Asks the host for its update state. */
const hostReading = (page: Page) => () =>
  page.evaluate(() => (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.get());

/** The feed's and the files' requests; a check also asks once for the lists beside the feed (F-554). */
const feedRequests = (server: { requests: string[] }) =>
  server.requests.filter((path) => path !== "/whats-new.json");

if (process.platform === "darwin")
  test("#8174: the Mac menu offers a download after the app window goes blank", async ({
    desktopApp,
  }) => {
    const { profile, relaunch, server } = desktopApp;
    writeFileSync(join(profile, "test-update-menu"), "");
    const page = await relaunch("0.1.0");
    await page.evaluate(() => {
      document.body.replaceChildren();
      document.title = "Check from blank window";
    });
    const dialog = join(profile, "update-dialog");
    await expect.poll(() => existsSync(dialog)).toBe(true);
    expect(JSON.parse(readFileSync(dialog, "utf8"))).toMatchObject({
      message: "Clawtrate 1.1.0 is available.",
      buttons: ["Download", "Later"],
    });
    expect(feedRequests(server)).toEqual(["/stable"]);
  });

test("F-231 F-554: what the offered build adds reaches the pane through the preload, after the feed answered", async ({
  desktopApp,
}) => {
  const { page, server, manifest } = desktopApp;
  // The feed answers only when released, so the order is shown, not just the request log.
  const feedHeld = Promise.withResolvers<void>();
  server.route("/stable", async (request, response) => {
    await feedHeld.promise;
    json(manifest)(request, response);
  });
  server.route(
    "/whats-new.json",
    json({
      format: 1,
      builds: [{ version: "1.1.0", items: ["Settings shows what an update adds (#457)"] }],
    }),
  );
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(page.getByTestId("whats-new")).toHaveCount(0);
  await page.getByRole("button", { name: "Check for updates" }).click();
  // Checking, with the feed's answer held: the lists are not asked for.
  await expect(page.getByRole("group", { name: "Update status" })).toContainText("Checking");
  await expect.poll(() => server.requests).toEqual(["/stable"]);
  await page.waitForTimeout(500);
  expect(server.requests).toEqual(["/stable"]);
  feedHeld.resolve();
  const section = page.getByTestId("whats-new");
  await expect(section.locator(":scope > summary")).toHaveText("What's new in 1.1.0");
  await expect(section).toHaveAttribute("open", "");
  await expect(section.getByRole("listitem")).toHaveText([
    "Settings shows what an update adds (#457)",
  ]);
  expect(server.requests).toEqual(["/stable", "/whats-new.json"]);
});

test("F-231: checks only the chosen feed and downloads matching bytes on request", async ({
  desktopApp,
}) => {
  const { page, server, filePath, body, manifest, resume, rendererRequests } = desktopApp;
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  const line = page.getByTestId("update-line");
  await expect(line).toHaveText("Not checked yet.");
  // Where it checks is a standing fact in Build details, and what Check for updates is described by.
  await expect(page.getByRole("button", { name: "Check for updates" })).toHaveAccessibleDescription(
    "Checks 127.0.0.1 for a newer build.",
  );
  await expect(page.getByTestId("update-version")).toHaveText("Version 0.1.0");
  await expect(page.getByRole("radio", { name: "Stable" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(server.requests).toEqual([]);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(line).toHaveText("Clawtrate 1.1.0 is available.");
  expect(feedRequests(server)).toEqual(["/stable"]);
  // F-554: what the update adds is asked for once, after the feed answered; this
  // server has none, so the pane lists nothing and the offer stands.
  await expect.poll(() => server.requests).toEqual(["/stable", "/whats-new.json"]);
  await expect(page.getByTestId("whats-new")).toHaveCount(0);
  await expect(page.locator("#background-download-line")).toHaveText(
    "Downloads each newer build as soon as it's found.",
  );
  const download = page.getByRole("button", { name: "Download", exact: true });
  const hold = join(desktopApp.profile, "hold-inspect");
  writeFileSync(hold, "");
  await download.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Update status" })).toBeFocused();
  // Windows makes the offer's protected folders before it requests the first byte.
  await expect.poll(() => server.requests, longWait(folderWait)).toContain(filePath);
  await expect
    .poll(async () => Number(await page.getByRole("progressbar").getAttribute("value")))
    .toBeGreaterThan(0);
  const bar = page.getByRole("progressbar");
  expect(Number(await bar.getAttribute("value"))).toBeLessThan(body.length);
  await expect(bar).toHaveAttribute("max", String(body.length));
  // The size is rounded up to a tenth of a MB, so a download still running never reads as whole.
  const total = (Math.ceil((body.length * 10) / 1_048_576) / 10).toFixed(1);
  await expect(line).toContainText(`of ${total} MB`);
  expect(feedRequests(server)).toEqual(["/stable", filePath]);
  await expect(line).not.toContainText("checksum");
  resume();
  const checking = "Checking the downloaded update for Clawtrate 1.1.0…";
  await expect(line).toHaveText(checking);
  await expect(page.locator(".updates-section").getByRole("status")).toHaveText(checking);
  await expect(page.getByRole("button", { name: "Restart to Update", exact: true })).toHaveCount(0);
  // The log shows the held inspection still running (#577), and that the watch began before the
  // file's last read (#5512).
  await expect
    .poll(
      () =>
        readSteps(desktopApp.profile)?.map((each) =>
          "step" in each ? [each.step, each.endUnknown ? "running" : each.outcome] : each,
        ),
      longWait(checkWait),
    )
    .toEqual([
      ["folders", "made"],
      ["read-back", "read"],
      ["watch", "watching"],
      ["read-back", "read"],
      ["inspect", "running"],
    ]);
  rmSync(hold);
  // Windows reads the file back in PowerShell, which first compiles its C# helper.
  await expect(line).toHaveText(
    "Clawtrate 1.1.0 is downloaded and checked. Ready to install.",
    longWait(checkWait),
  );
  await expect(page.getByRole("button", { name: "Restart to Update", exact: true })).toBeVisible();
  const nightly = page.getByRole("radio", { name: "Beta" });
  await nightly.click();
  await expect(nightly).toBeChecked();
  await expect(line).toHaveText("Not checked yet.");
  expect(feedRequests(server)).toEqual(["/stable", filePath]);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(line).toHaveText(
    "No newer Beta build was offered. Clawtrate 0.1.0 is still running.",
  );
  expect(feedRequests(server)).toEqual(["/stable", filePath, "/nightly"]);

  // Same size, different checksum. Only a new check can offer another download.
  const damaged = Buffer.from(body);
  damaged[0] = damaged[0]! ^ 1;
  server.route(filePath, (_req, res) => res.end(damaged));
  const stable = page.getByRole("radio", { name: "Stable" });
  await stable.click();
  await expect(stable).toBeChecked();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByRole("button", { name: "Download", exact: true }).click();
  // Each new download makes its protected folders first, as the one above did.
  await expect(line).toHaveText(
    "The downloaded file doesn't match the update source.",
    longWait(folderWait),
  );
  await expect(page.getByRole("button", { name: "Restart to Update", exact: true })).toHaveCount(0);
  const key = fileKeyFor(process.platform, process.arch)!;
  const files = manifest.files as Record<string, { size: number; sha512: string; url: string }>;
  server.route(
    "/stable",
    json({ ...manifest, files: { [key]: { ...files[key]!, size: body.length + 1 } } }),
  );
  server.route(filePath, (_req, res) => res.end(body));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(line).toHaveText("Clawtrate 1.1.0 is available.");
  expect(feedRequests(server)).toEqual([
    "/stable",
    filePath,
    "/nightly",
    "/stable",
    filePath,
    "/stable",
  ]);

  await download.click();
  await expect(line).toHaveText(
    "The downloaded file doesn't match the update source.",
    longWait(folderWait),
  );
  await expect(page.getByRole("button", { name: "Restart to Update", exact: true })).toHaveCount(0);
  const reading = await page.evaluate(() =>
    (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.get(),
  );
  expect(reading.state).toMatchObject({
    kind: "failed",
    stage: "download",
    reason: "size-mismatch",
  });
  expect(feedRequests(server)).toEqual([
    "/stable",
    filePath,
    "/nightly",
    "/stable",
    filePath,
    "/stable",
    filePath,
  ]);
  expect(rendererRequests).toEqual([]);
});

/** Which element has focus, in words, for a failure's notes. */
const focusedElement = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return "none";
    const name = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 60) ?? "";
    return `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} ${name}`;
  });

async function checkStable() {
  const api = (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates;
  return api.check("stable", (await api.get()).revision);
}
for (const stage of ["check", "download"] as const) {
  test(`F-231: retires a held ${stage} while saving a track`, async ({ desktopApp }) => {
    const { page, server, filePath, body, profile, manifest, resume } = desktopApp;
    const delayed = Promise.withResolvers<void>();
    if (stage === "check")
      server.route("/stable", async (req, res) => {
        await delayed.promise;
        json(manifest)(req, res);
      });
    try {
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      await page.evaluate(() => {
        const w = window as unknown as ProbeWindow;
        w.seenUpdates = [];
        const updates = w.clawtrateHost.desktopUpdates;
        updates.subscribe(() => {
          throw new Error("A subscriber failed");
        });
        updates.subscribe((s) => {
          w.seenUpdates.push(s.state.kind);
        });
      });
      const status = page.getByRole("group", { name: "Update status" });
      const check = page.getByRole("button", { name: "Check for updates" });
      const download = page.getByRole("button", { name: "Download", exact: true });
      const stable = page.getByRole("radio", { name: "Stable" }),
        nightly = page.getByRole("radio", { name: "Beta" });
      await check.focus();
      const notes = test.info().annotations;
      notes.push({ type: "focus before Enter", description: await focusedElement(page) });
      await page.keyboard.press("Enter");
      notes.push({ type: "focus after Enter", description: await focusedElement(page) });
      await expect(status).toBeFocused();
      await expect.poll(() => feedRequests(server)).toEqual(["/stable"]);
      let id = "";
      if (stage === "download") {
        await expect(download).toBeVisible();
        id = await page.evaluate(async () => {
          const s = await (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.get();
          return s.state.kind === "offered" ? s.state.offerId : "";
        });
        expect(id).not.toBe("");
        await download.click();
        await expect.poll(() => server.requests, longWait(folderWait)).toContain(filePath);
        await expect
          .poll(async () => Number(await page.getByRole("progressbar").getAttribute("value")))
          .toBeGreaterThan(0);
        await page.keyboard.press("Escape");
        // Settings opens on General each time: back to Updates, where the download goes on.
        await page.keyboard.press("ControlOrMeta+,");
        await page.getByRole("button", { name: "Updates", exact: true }).click();
        await expect(page.getByRole("progressbar")).toBeVisible();
      }
      const before = stage === "check" ? ["/stable"] : ["/stable", filePath];
      writeFileSync(join(profile, "hold-choice"), "");
      if (stage === "download") writeFileSync(join(profile, "refuse-choice"), "");
      await nightly.click();
      // The visible line, in the track's row: the page also says it in its hidden status.
      const pending = page
        .locator(".update-track")
        .getByText("Saving Beta as the update track…", { exact: true });
      await expect(pending).toBeVisible();
      await expect(stable).toBeChecked();
      await expect(check).toHaveCount(0);
      await expect(download).toHaveCount(0);
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      await nightly.press("ArrowLeft");
      await nightly.press("Space");
      await expect(stable).toBeChecked();
      const busy = await page.evaluate(checkStable);
      expect(busy.outcome).toBe("busy");
      delayed.resolve();
      resume();
      await expect(page.getByTestId("update-line")).toHaveText("Not checked yet.");
      await expect(pending).toBeVisible();
      rmSync(join(profile, "hold-choice"));
      await expect(pending).toHaveCount(0);
      await expect(stage === "check" ? nightly : stable).toBeChecked();
      await expect(check).toBeVisible();
      if (stage === "download") {
        const notice = page.getByText("Couldn't save the track. Stable is still selected.", {
          exact: true,
        });
        await expect(notice).toBeVisible();
        const stale = await page.evaluate(
          (id) => (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.download(id),
          id,
        );
        expect(stale.outcome).toBe("stale");
        await expect(notice).toBeVisible();
      } else {
        const stale = await page.evaluate(checkStable);
        expect(stale.outcome).toBe("stale");
      }
      expect(feedRequests(server)).toEqual(before);
      const seen = await page.evaluate(() => (window as unknown as ProbeWindow).seenUpdates);
      expect(seen).toContain("checking");
      if (stage === "download")
        expect(seen).toEqual(expect.arrayContaining(["offered", "downloading", "not-checked"]));
      server.route("/stable", json(manifest));
      server.route(filePath, (_req, r) => r.end(body));
      if (stage === "check") {
        await stable.click();
        await expect(stable).toBeChecked();
      }
      await check.click();
      const fetched = server.requests.filter((path) => path === filePath).length;
      await download.click();
      // Windows makes the offer's protected folders before it requests the file; checking it
      // has a budget of its own after that.
      await expect
        .poll(
          () => server.requests.filter((path) => path === filePath).length,
          longWait(folderWait),
        )
        .toBeGreaterThan(fetched);
      // Ready to install where Restart is offered; otherwise not installable from this screen.
      await expect(status).toContainText(
        /downloaded and checked\. (Ready to install|It can't be installed from this screen)\./,
        longWait(checkWait),
      );
      expect(await page.evaluate(() => (window as unknown as ProbeWindow).seenUpdates)).toContain(
        "verified",
      );
    } catch (error) {
      // Cleanup releases the held choice, so the failure's state is read first.
      await captureHostState(
        test.info(),
        profile,
        server.requests,
        desktopApp.rendererRequests,
        hostReading(page),
      );
      throw error;
    } finally {
      delayed.resolve();
      resume();
      rmSync(join(profile, "hold-choice"), { force: true });
    }
  });
}

test("F-231: a stale check or download reconciles the screen without contacting a different source or file", async ({
  desktopApp,
}) => {
  const { page, profile, server, manifest } = desktopApp;
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  const line = page.getByTestId("update-line");
  const check = page.getByRole("button", { name: "Check for updates" });
  const download = page.getByRole("button", { name: "Download", exact: true });
  const hold = join(profile, "hold-events");
  writeFileSync(hold, "");
  const choice = await page.evaluate(() =>
    (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.chooseTrack("nightly"),
  );
  expect(choice.outcome).toBe("accepted");
  await expect(page.getByRole("radio", { name: "Stable" })).toBeChecked();
  await check.click();
  await expect(page.getByRole("radio", { name: "Beta" })).toBeChecked();
  await expect(page.locator(".update-result")).toContainText(
    "The update track changed. Check the selected source again.",
  );
  expect(server.requests).toEqual([]);
  rmSync(hold);
  await page.getByRole("radio", { name: "Stable" }).click();
  await expect(page.getByRole("radio", { name: "Stable" })).toBeChecked();
  await check.click();
  await expect(line).toContainText("1.1.0 is available");
  writeFileSync(hold, "");
  server.route("/stable", json({ ...manifest, version: "1.2.0" }));
  const second = await page.evaluate(checkStable);
  expect(second.snapshot.state.kind).toBe("offered");
  await expect(line).toContainText("1.1.0 is available");
  await download.click();
  await expect(line).toContainText("1.2.0 is available");
  expect(feedRequests(server)).toEqual(["/stable", "/stable"]);
});

test("F-231 F-559 F-561: a dated beta updates to a three-numbered Beta build, which takes the next and no older one", async ({
  desktopApp,
}) => {
  const { relaunch, server, manifest, profile, filePath, resume } = desktopApp;
  // A beta build has only the Beta feed, as a published one does.
  writeFileSync(join(profile, "beta-feed-only"), "");
  const open = async (version: string) => {
    const page = await relaunch(version);
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Updates", exact: true }).click();
    const facts = page.locator(".updates-section .updates-card");
    // F-561: a Beta build says Beta in Build details, under its version.
    await expect(page.getByTestId("update-version")).toHaveText(`Version ${version}`);
    await expect(facts.locator(".build-details-value")).toContainText("Beta");
    await expect(facts).toContainText("This copy is a Beta build.");
    return page;
  };
  const check = async (page: Page, offered: string) => {
    server.route("/nightly", json({ ...manifest, track: "nightly", version: offered }));
    await page.getByRole("button", { name: "Check for updates" }).click();
  };
  const line = (page: Page) => page.getByTestId("update-line");
  resume();
  // Old to new: the installed dated beta takes 0.2.0 and downloads it.
  let page = await open("0.1.1-beta.20261124.2");
  await check(page, "0.2.0");
  await expect(line(page)).toHaveText("Clawtrate Beta · 0.2.0 is available.");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await expect(line(page)).toHaveText(
    "Clawtrate Beta · 0.2.0 is downloaded and checked. Ready to install.",
    longWait(checkWait),
  );
  expect(feedRequests(server)).toEqual(["/nightly", filePath]);
  // Never the same build or an older one, asked of the host so each answer is its own check's.
  page = await open("0.2.0");
  for (const older of ["0.2.0", "0.1.1-beta.20261124.2", "0.1.1-beta.20261122.1"]) {
    server.route("/nightly", json({ ...manifest, track: "nightly", version: older }));
    const reply = await page.evaluate(async () => {
      const api = (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates;
      return api.check("nightly", (await api.get()).revision);
    });
    expect(reply.snapshot.state, older).toEqual({ kind: "nothing-newer" });
  }
  await expect(line(page)).toContainText("Up to date.");
  // New to new.
  await check(page, "0.2.1");
  await expect(line(page)).toHaveText("Clawtrate Beta · 0.2.1 is available.");
  expect(feedRequests(server)).toEqual([
    "/nightly",
    filePath,
    ...Array.from({ length: 4 }, () => "/nightly"),
  ]);
});

test("F-231: an older Check on the same track preserves the verified download", async ({
  desktopApp,
}) => {
  const { page, profile, server, filePath, body, resume } = desktopApp;
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Updates", exact: true }).click();
  const line = page.getByTestId("update-line");
  writeFileSync(join(profile, "hold-events"), "");
  const {
    snapshot: { state: offer },
  } = await page.evaluate(checkStable);
  if (offer.kind !== "offered") throw new Error("Expected an offer");
  resume();
  const verified = await page.evaluate(
    (id) => (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.download(id),
    offer.offerId,
  );
  expect(verified.snapshot.state).toMatchObject({ kind: "verified", offerId: offer.offerId });
  const offerDir = join(profile, "updates", offer.offerId);
  const files = readdirSync(offerDir);
  expect(files).toHaveLength(1);
  const artifact = join(offerDir, files[0]!);
  expect(readFileSync(artifact).equals(body)).toBe(true);
  await expect(line).toHaveText("Not checked yet.");
  expect(feedRequests(server)).toEqual(["/stable", filePath]);
  await page.getByRole("button", { name: "Check for updates" }).click();
  // Ready to install where Restart is offered; otherwise not installable from this screen.
  await expect(line).toContainText(
    /downloaded and checked\. (Ready to install|It can't be installed from this screen)\./,
  );
  await expect(page.getByRole("button", { name: /^(Check for updates|Download)$/ })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.get(),
    ),
  ).toEqual(verified.snapshot);
  await expect(page.getByRole("button", { name: "Restart to Update", exact: true })).toBeVisible();
  expect(readFileSync(artifact).equals(body)).toBe(true);
  expect(feedRequests(server)).toEqual(["/stable", filePath]);
});

if (process.platform !== "win32")
  test("F-231 F-030: a storage-blocked check opens from the sidebar and retries the chosen feed", async ({
    desktopApp,
  }) => {
    const { page, profile, server } = desktopApp;
    const mode = statSync(profile).mode & 0o777;
    try {
      await openShell(page);
      const entry = page.getByRole("button", { name: "Open Updates" });
      await expect(entry).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      chmodSync(profile, 0o770);
      await page.getByRole("button", { name: "Check for updates" }).click();
      const line = page.getByTestId("update-line");
      const notice = page
        .locator(".update-result")
        .getByText("Couldn't prepare update storage on this device.", { exact: true });
      await expect(line).toHaveText("Couldn't check for updates.");
      await expect(notice).toBeVisible();
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      await page.keyboard.press("Escape");
      await entry.click();
      await expect(line).toHaveText("Couldn't check for updates.");
      await expect(notice).toBeVisible();
      expect(server.requests).toEqual([]);
      chmodSync(profile, mode);
      await retry.click();
      await expect(line).toContainText("is available.");
      await expect(notice).toHaveCount(0);
      expect(feedRequests(server)).toEqual(["/stable"]);
    } finally {
      chmodSync(profile, mode);
    }
  });

// A press sent over the debugging protocol reaches the page past the window, so it can't tell
// window-drag area from a control. This one is the system's own mouse, at the middle of the
// element on screen. The window is brought to the front first: a click on a window behind
// another only brings it forward.
const MOUSE_CLICK = `ObjC.import("CoreGraphics");
function run(argv) {
  const point = { x: Number(argv[0]), y: Number(argv[1]) };
  // Moved, left down, left up, at the HID event tap (0).
  for (const type of [5, 1, 2]) {
    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, type, point, 0));
    delay(0.1);
  }
}`;
async function pressOnScreen(pid: number, page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element to press is not on screen");
  await pressAt(pid, page, box.x + box.width / 2, box.y + box.height / 2);
}
/** The same press at a point of the page, in its own coordinates. */
async function pressAt(pid: number, page: Page, x: number, y: number) {
  execFileSync("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to set frontmost of (first application process whose unix id is ${pid}) to true`,
  ]);
  const origin = await page.evaluate(() => ({
    x: window.screenX,
    y: window.screenY + window.outerHeight - window.innerHeight,
  }));
  execFileSync("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    MOUSE_CLICK,
    String(origin.x + x),
    String(origin.y + y),
  ]);
}

/** The shell and its title bar, as the app opens them on its own engine. */
async function openShell(page: Page) {
  await expect(page.locator(".rail")).toBeVisible();
}

/** A bot made on the app's engine, as New bot sends it, then opened from the rail. */
async function openNewBot(page: Page, name = "Juniper") {
  await page.evaluate(async (name) => {
    const host = (
      window as unknown as {
        clawtrateHost: {
          hello(): Promise<{ state: { connection: { gatewayId: string; target: number } } }>;
          send(command: object): Promise<unknown>;
        };
      }
    ).clawtrateHost;
    const { gatewayId, target } = (await host.hello()).state.connection;
    await host.send({
      type: "createBot",
      name,
      avatar: null,
      account: null,
      provider: "codex",
      model: "gpt-5",
      effort: null,
      stamp: { gatewayId, target },
    });
  }, name);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
}

/** The button and panel of an update at the top left. On a Mac one press updates it (#9097). */
const OFFER =
  process.platform === "darwin"
    ? { button: "Update available", panel: "An update is ready", press: "Update" }
    : {
        button: "Update available: Clawtrate 1.1.0",
        panel: "Clawtrate 1.1.0",
        press: "Download",
      };

const namesWhoItWaitsFor = () =>
  test("#9097: the panel names the bot the restart waits for, and only while it works", async ({
    desktopApp,
  }) => {
    const { page, profile } = desktopApp;
    await openNewBot(page);
    const titlebar = page.getByTestId("titlebar");
    const offer = titlebar.getByRole("button", { name: OFFER.button, exact: true });
    const panel = titlebar.getByRole("dialog", { name: OFFER.panel });
    const free = "Clawtrate restarts, then opens this chat again with your draft.";
    const waits = "Clawtrate restarts once Juniper finishes.";
    await offer.click();
    await expect(panel).toContainText(free);
    await page.keyboard.press("Escape");
    await page.getByTestId("composer-input").fill("Please wait");
    await page.keyboard.press("Enter");
    const stop = page.getByRole("button", { name: "Stop Juniper" });
    await expect(stop).toBeVisible();
    await offer.click();
    await expect(panel).toContainText(waits);
    await expect(panel).not.toContainText(free);
    await page.keyboard.press("Escape");
    await stop.click();
    await expect(stop).toHaveCount(0);
    await offer.click();
    await expect(panel).toContainText(free);
    await expect(panel).not.toContainText(waits);
    expect(existsSync(join(profile, "restart-calls"))).toBe(false);
  });

const namesRunsItStops = () =>
  test("#4044: Restart says the bots go on only while none runs on this computer's engine, and names the runs it stops", async ({
    desktopApp,
  }) => {
    const { page } = desktopApp;
    desktopApp.resume();
    await openShell(page);
    const keep = "Your bots keep working while Clawtrate updates.";
    // This computer as the engine names it to its owner.
    const here = process.platform === "win32" ? "this PC" : "this computer";
    const titlebar = page.getByTestId("titlebar");
    const panel = titlebar.getByRole("dialog", { name: "Clawtrate 1.1.0" });
    await titlebar.getByRole("button", { name: "Update available: Clawtrate 1.1.0" }).click();
    await panel.getByRole("button", { name: "Download", exact: true }).click();
    const restart = titlebar.getByRole("button", { name: "Restart to Update: Clawtrate 1.1.0" });
    await expect(restart).toBeVisible(longWait(checkWait));
    // No bot lives on this computer's engine yet: nothing the restart stops.
    await restart.click();
    await expect(panel).toContainText(keep);
    await page.keyboard.press("Escape");
    // A bot here, at work: its run ends with the engine, so the panel says so instead.
    await openNewBot(page);
    await page.getByTestId("composer-input").fill("Please wait");
    await page.keyboard.press("Enter");
    const stop = page.getByRole("button", { name: "Stop Juniper" });
    await expect(stop).toBeVisible();
    await restart.click();
    await expect(panel).toContainText(`1 run on ${here} stops when Clawtrate restarts.`);
    await expect(panel).not.toContainText(keep);
    await page.keyboard.press("Escape");
    // The run ends: the warning goes, and the line stays away while the bot lives here.
    await stop.click();
    await expect(stop).toHaveCount(0);
    await restart.click();
    await expect(panel.getByRole("button", { name: "Restart", exact: true })).toBeVisible();
    await expect(panel).not.toContainText("stops when Clawtrate restarts");
    await expect(panel).not.toContainText(keep);
  });

test.describe("the app's own checks", () => {
  test.use({ installer: "mac", quietChecks: true });
  test("F-231: an update found at launch shows itself at the top left, and downloads on a press", async ({
    desktopApp,
  }) => {
    const { page, server, filePath, rendererRequests } = desktopApp;
    desktopApp.resume();
    // Nobody pressed anything: the check at launch read the feed and nothing else.
    await expect.poll(() => feedRequests(server)).toEqual(["/stable"]);
    await openShell(page);
    const titlebar = page.getByTestId("titlebar");
    const button = titlebar.getByRole("button", { name: OFFER.button, exact: true });
    await expect(button).toBeVisible();
    expect(feedRequests(server)).toEqual(["/stable"]);
    await button.click();
    const panel = titlebar.getByRole("dialog", { name: OFFER.panel });
    await panel.getByRole("button", { name: OFFER.press, exact: true }).click();
    if (process.platform === "darwin")
      await expect
        .poll(async () => (await thisMac(page))?.step.kind, longWait(checkWait))
        .toBe("restarting");
    else
      await expect(
        titlebar.getByRole("button", { name: "Restart to Update: Clawtrate 1.1.0" }),
      ).toBeVisible(longWait(checkWait));
    expect(feedRequests(server)).toEqual(["/stable", filePath]);
    expect(rendererRequests).toEqual([]);
  });

  // On a Mac the update waits for a bot at work. Elsewhere its restart stops the run.
  if (process.platform === "darwin") namesWhoItWaitsFor();
  else namesRunsItStops();
});

// These post real mouse input to the whole desktop: only ever on a throwaway GitHub-hosted Mac,
// never on a person's own machine or a self-hosted runner.
const hostedMac =
  process.platform === "darwin" &&
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted";
if (hostedMac)
  test.describe("F-231: the title bar, pressed with the mouse", () => {
    test.use({ installer: "mac" });
    test("F-524: the update's panel opened from the title bar takes a click", async ({
      desktopApp,
    }) => {
      const { page, pid, profile } = desktopApp;
      desktopApp.resume();
      try {
        await openShell(page);
        await openUpdates(page);
        await requestFile(page);
        await expect(
          page.getByRole("button", { name: "Restart to Update", exact: true }),
        ).toBeVisible(longWait(checkWait));
        await page.keyboard.press("Escape");
        const titlebar = page.getByTestId("titlebar");
        const button = titlebar.getByRole("button", { name: OFFER.button, exact: true });
        const panel = titlebar.getByRole("dialog", { name: OFFER.panel });
        // The button sits in its own no-drag area: the mouse reaches it.
        await pressOnScreen(pid(), page, button);
        await expect(panel).toBeVisible();
        // Held while preparing, so the window stays to show what the press started.
        writeFileSync(join(profile, "hold-inspect"), "");
        await pressOnScreen(
          pid(),
          page,
          panel.getByRole("button", { name: OFFER.press, exact: true }),
        );
        await expect(page.getByTestId("restarting")).toContainText(
          "Your bots keep working while Clawtrate updates.",
        );
        await expect.poll(() => existsSync(join(profile, "restart-calls"))).toBe(true);
      } finally {
        rmSync(join(profile, "hold-inspect"), { force: true });
      }
    });

    // Electron adds the conversation header's drag rectangle after the menu's own no-drag one,
    // so only a press by the system's mouse shows which of the two takes it.
    test("F-524: a bot's menu takes a click where it lies over the conversation header", async ({
      desktopApp,
    }) => {
      const { page, pid } = desktopApp;
      await openShell(page);
      // A bot of its own, open, for its menu over its conversation's header.
      await openNewBot(page);
      // The window's smallest size, Work closed: the menu is moved up over the header.
      execFileSync("/usr/bin/osascript", [
        "-e",
        `tell application "System Events" to tell (first application process whose unix id is ${pid()}) to set size of front window to {900, 560}`,
      ]);
      await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(560);
      if (await page.getByRole("button", { name: "Hide work panel" }).isVisible())
        await page.getByRole("button", { name: "Hide work panel" }).click();
      const row = page.getByTestId("bot").first();
      const rowBox = (await row.boundingBox())!;
      // A right-click on the row, left of its hover menu control, which holds the row's right end.
      await page.mouse.click(rowBox.x + rowBox.width - 40, rowBox.y + rowBox.height / 2, {
        button: "right",
      });
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      const item = (await menu.getByRole("menuitem").first().boundingBox())!;
      const header = (await page.locator(".conversation-header").boundingBox())!;
      const left = Math.max(item.x, header.x);
      const right = Math.min(item.x + item.width, header.x + header.width);
      const top = Math.max(item.y, header.y);
      const bottom = Math.min(item.y + item.height, header.y + header.height);
      expect(right - left, "the menu's first item reaches across the header").toBeGreaterThan(8);
      expect(bottom - top, "the menu's first item reaches down over the header").toBeGreaterThan(4);
      // Chosen, the item closes the menu; a press taken as window dragging never reaches it.
      await pressAt(pid(), page, (left + right) / 2, (top + bottom) / 2);
      await expect(menu).toHaveCount(0);
    });
  });

/** Notes, from here on, each key the window gets, and each time Settings or the sidebar comes or goes. */
function noteWindow() {
  const notes: string[] = ((window as unknown as ProbeWindow).notes = []);
  const note = (what: string, at = performance.now()) =>
    notes.push(`${Math.round(at)} ms: ${what}`);
  window.addEventListener(
    "keydown",
    (event) => {
      const at = performance.now();
      // Whether the window took it is known once every listener has had it.
      setTimeout(() => note(`key ${event.key}${event.defaultPrevented ? ", taken" : ""}`, at));
    },
    true,
  );
  new MutationObserver((changes) => {
    for (const { addedNodes, removedNodes } of changes)
      for (const [nodes, went] of [
        [removedNodes, "went"],
        [addedNodes, "came"],
      ] as const)
        for (const node of nodes)
          for (const part of [".settings-pane", ".rail"])
            if (node instanceof Element && (node.matches(part) || node.querySelector(part)))
              note(`${part} ${went}`);
  }).observe(document, { subtree: true, childList: true });
}

/**
 * Settings › Updates, by the keyboard. When Settings doesn't open, the error says what the window
 * got and shows in its place, and whether a second press opens it (#4971).
 */
async function openUpdates(page: Page) {
  await page.evaluate(noteWindow);
  const section = page.locator(".updates-section");
  const entry = page.getByRole("button", { name: "Updates", exact: true });
  const opens = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    return section
      .or(entry)
      .first()
      .waitFor({ timeout: 15_000 })
      .then(
        () => true,
        () => false,
      );
  };
  if (!(await opens())) {
    const held = await page.evaluate(() => ({
      focus: document.activeElement?.outerHTML.slice(0, 200),
      focused: document.hasFocus(),
      visibility: document.visibilityState,
      sinceStart: Math.round(performance.now()),
      notes: (window as unknown as ProbeWindow).notes,
    }));
    const shown = (await page.locator("body").ariaSnapshot()).slice(0, 4_000);
    const again = await opens();
    throw new Error(
      `Settings didn't open. A second press ${again ? "opens" : "doesn't open"} it.\n${JSON.stringify(held)}\n${shown}`,
    );
  }
  if (!(await section.isVisible())) await entry.click();
}
async function requestFile(page: Page) {
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await page.getByRole("button", { name: "Download", exact: true }).click();
}
for (const mode of ["mac", "mac-unconfirmed", "manual"] as const) {
  test.describe(mode, () => {
    test.use({ installer: mode });
    test("F-231: confirms one shown offer, follows handoff and reads the version on a later launch", async ({
      desktopApp,
    }) => {
      const { page, profile, server, filePath, rendererRequests, relaunch } = desktopApp;
      desktopApp.resume();
      await openUpdates(page);
      expect(server.requests).toEqual([]);
      await requestFile(page);
      const restart = page.getByRole("button", { name: "Restart to Update", exact: true });
      const cancel = page.getByRole("button", { name: "Cancel", exact: true });
      const confirm = page.getByRole("button", { name: "Restart", exact: true });
      const result = page.getByRole("group", { name: "Update status" });
      await restart.click();
      const dialog = page.getByRole("alertdialog", { name: "Restart to update?" });
      await expect(dialog).toContainText(
        "Clawtrate closes, installs version 1.1.0 and opens again.",
      );
      const mac = "If that doesn't finish, it may install the next time you quit.";
      if (mode !== "manual") await expect(dialog).toContainText(mac);
      else await expect(dialog).not.toContainText(mac);
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(confirm).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(cancel).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(restart).toBeFocused();
      await restart.click();
      await cancel.click();
      expect(existsSync(join(profile, "restart-calls"))).toBe(false);
      const id = await page.evaluate(async () => {
        const { install } = await (
          window as unknown as ProbeWindow
        ).clawtrateHost.desktopUpdates.get();
        return install.kind === "restart-available" && install.offerId;
      });
      expect(typeof id).toBe("string");
      writeFileSync(join(profile, "hold-inspect"), "");
      writeFileSync(join(profile, "hold-launch"), "");
      await restart.click();
      await confirm.click();
      async function locked(text: string, wait?: { timeout: number }) {
        await expect(result).toContainText(text, wait);
        await expect(result.getByRole("button")).toHaveCount(0);
        await expect(page.getByRole("radio", { name: "Beta" })).toBeDisabled();
        await expect(result).toBeFocused();
      }
      await locked("Preparing Clawtrate");
      rmSync(join(profile, "hold-inspect"));
      // The file is read back once more before it is handed over.
      await locked("Handing Clawtrate", longWait(checkWait));
      rmSync(join(profile, "hold-launch"));
      if (mode === "mac") {
        await locked("Clawtrate handed the update to the macOS updater.");
        for (const [version, line] of [
          ["1.1.0", "Clawtrate 1.1.0 is running."],
          // On Windows the test ends the app, which then records no quit.
          [
            "0.1.0",
            /Clawtrate 0\.1\.0 is running, not 1\.1\.0\. (The app quit for the update after \d+ s|No finished quit was recorded for this update)\. Check for updates to try again\./,
          ],
          ["unreadable", "Clawtrate couldn't confirm that it restarted into 1.1.0."],
          [
            "1.2.0",
            "Clawtrate 1.2.0 is running. Clawtrate couldn't confirm that it restarted into 1.1.0.",
          ],
        ] as const) {
          const next = await relaunch(version);
          await openUpdates(next);
          await expect(next.locator(".update-result")).toContainText(line);
        }
      } else if (mode === "manual") {
        await expect(result).toContainText("Couldn't hand the update to the installer.");
        await expect(result.getByRole("button", { name: "Check for updates" })).toBeVisible();
        await expect(restart).toHaveCount(0);
      } else {
        await locked(
          "Clawtrate couldn't confirm that the macOS updater accepted the update. macOS may still install it when Clawtrate quits. After reopening, Clawtrate reports the version that is running.",
        );
      }
      expect(
        readFileSync(join(profile, "restart-calls"), "utf8")
          .trim()
          .split("\n")
          .map((s) => JSON.parse(s)),
      ).toEqual([id]);
      expect(feedRequests(server)).toEqual(["/stable", filePath]);
      expect(rendererRequests).toEqual([]);
    });
  });
}

// The upgrade trial's saved work (e2e-packaged/windows-beta/trial.ts): a bot, its main task and a
// second task, each with a message answered, and a run going in the second when the update restarts.
const BOT = "Fern";
const TASK = "Trial";
const HELLO = "Hello from the scripted bot.";
const ASKED = "Please wait";

/** Opens `task` of `bot` from the rail, as a person does. */
async function openTask(page: Page, bot: string, task: "main" | string) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  const tasks = page.getByRole("list", { name: `${bot}'s tasks` });
  if (task === "main") await tasks.getByTestId("main-task").click();
  else await tasks.getByTestId("task").filter({ hasText: task }).click();
}

async function say(page: Page, text: string) {
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
}

test.describe("saved work across an update's restart", () => {
  test.use({ installer: "mac" });
  test("#4005: the first window after an update's restart shows the bot, its tasks, their messages and how the restart ended the run that was going", async ({
    desktopApp,
  }) => {
    // On Windows, the upgrade trial's own walk of the window through UI Automation comes first.
    test.setTimeout(240_000);
    const { page, profile, relaunch } = desktopApp;
    desktopApp.resume();
    const transcript = (shown: Page) => shown.getByTestId("transcript");
    // The scripted agent's replies, as the trial waits for them.
    const reply = { timeout: 60_000 };
    await openNewBot(page, BOT);
    await say(page, "Say hello");
    await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1, reply);
    await page.evaluate(
      async ({ bot, task }) => {
        const host = (
          window as unknown as {
            clawtrateHost: {
              hello(): Promise<{ state: { bots: { id: string; name: string }[] } }>;
              send(command: object): Promise<unknown>;
            };
          }
        ).clawtrateHost;
        const { bots } = (await host.hello()).state;
        await host.send({
          type: "newTask",
          botId: bots.find((each) => each.name === bot)!.id,
          label: task,
        });
      },
      { bot: BOT, task: TASK },
    );
    await openTask(page, BOT, TASK);
    await say(page, "Say hello");
    await expect(transcript(page).getByText(HELLO, { exact: true })).toHaveCount(1, reply);
    await say(page, ASKED);
    await expect(transcript(page).getByText("Working on it.")).toBeVisible(reply);
    await expect(page.getByRole("button", { name: `Stop ${BOT}` })).toBeVisible();

    // The update, asked for in Settings as a person asks, handed over with the run still going.
    await openUpdates(page);
    await requestFile(page);
    await page.getByRole("button", { name: "Restart to Update", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Restart to update?" })
      .getByRole("button", { name: "Restart", exact: true })
      .click();
    await expect(page.getByRole("group", { name: "Update status" })).toContainText(
      "Clawtrate handed the update to the macOS updater.",
      longWait(checkWait),
    );

    // The stub installer only records the hand-off: nothing is installed, and the app doesn't quit
    // by itself. relaunch() ends it as the fixture ends every app (stopElectron): a close request on
    // Windows and SIGTERM on macOS, each forced after 15 seconds. The run still going can raise the
    // quit question on both, so the app may end only by that forced stop. relaunch() then starts
    // the same build on the same data folder, reporting 1.1.0. This checks the first window after
    // an app ended with a run going, not a signed install or a graceful upgrade. Nothing is pressed
    // in its first window before the checks below.
    const first = await relaunch("1.1.0");
    if (process.platform === "win32") {
      const pid = desktopApp.pid();
      const seen = await walkWindow({
        which: "the first window",
        look: async (press) => parseLook(await powershellAsync(lookScript(pid, profile, press))),
        bot: BOT,
        task: TASK,
        reply: HELLO,
        busy: { asked: ASKED, states: restartStates(BOT) },
        limits: { show: 60_000, press: 30_000 },
      });
      expect(
        seen.map((each) => [each.what, each.ok]),
        JSON.stringify(seen, null, 1),
      ).toEqual([
        ["the first window is the app's one window, answering", true],
        ["the first window is on the data folder the upgrade began with", true],
        [`the first window shows ${BOT}, made before the update`, true],
        [`the first window answers a press on ${BOT} with its task ${TASK}`, true],
        [`the first window answers a press on ${TASK} with its messages`, true],
        ["the first window shows the run that was going, with a state the engine gives it", true],
      ]);
    }
    // The same window through the page: both tasks with their messages, and the run ended by the
    // restart after the message it ran for, never taken up again.
    await expect(
      first.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) }),
    ).toBeVisible(reply);
    await openTask(first, BOT, TASK);
    const said = transcript(first);
    await expect(said.getByText(HELLO, { exact: true })).toHaveCount(1, reply);
    await expect(said.getByText(ASKED, { exact: true })).toHaveCount(1);
    await expect
      .poll(async () => {
        const text = await said.innerText();
        const at = text.indexOf(ASKED);
        return at < 0 ? "none" : runState(text.slice(at), BOT);
      }, reply)
      .toMatch(/^(unable-to-continue|stopped)$/);
    await expect(first.getByRole("button", { name: `Stop ${BOT}` })).toHaveCount(0);
    await openTask(first, BOT, "main");
    await expect(first.getByTestId("main-task")).toHaveAttribute("aria-current", "true");
    await expect(said.getByText(ASKED, { exact: true })).toHaveCount(0);
    await expect(said.getByText(HELLO, { exact: true })).toHaveCount(1, reply);
    await openUpdates(first);
    await expect(first.locator(".update-result")).toContainText("Clawtrate 1.1.0 is running.");
  });
});

// A Linux build reads its own feed, signed with the release keys, and only says a newer version
// exists: the person installs its package from the download page. Here the key is the test's own.
if (process.platform === "linux")
  test.describe("a Linux build", () => {
    const release = generateKeyPairSync("ed25519");
    test.use({
      linuxFeedKey: release.publicKey.export({ type: "spki", format: "pem" }).toString(),
    });
    test("#6985: a Linux build is offered a new version from its signed feed and shown no Download", async ({
      desktopApp,
    }) => {
      const { page, server, body, manifest } = desktopApp;
      const { sha512 } = (manifest.files as Record<string, { sha512: string }>)[
        fileKeyFor(process.platform, process.arch)!
      ]!;
      const feed = Buffer.from(
        JSON.stringify({
          format: 1,
          product: "dev.clawtrate.desktop",
          platform: "linux",
          track: "nightly",
          version: "0.2.0",
          releaseDate: "2026-12-01T00:00:00.000Z",
          files: Object.fromEntries(
            LINUX_KEYS.map((key) => [
              key,
              { url: `${server.origin}/Clawtrate-0.2.0-${key}.deb`, size: body.length, sha512 },
            ]),
          ),
        }),
      );
      const signature = Buffer.from(sign(null, feed, release.privateKey).toString("base64"));
      server.route("/linux/feed.signed", bytes(signedFeed(feed, signature)));
      await openUpdates(page);
      await page.getByRole("button", { name: "Check for updates", exact: true }).click();
      await expect(page.getByTestId("update-line")).toHaveText(
        "Clawtrate Beta · 0.2.0 is available.",
      );
      await expect(page.getByRole("link", { name: "Open download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/linux/",
      );
      await expect(
        page.getByText("On Linux, Clawtrate can't install updates itself.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
      await expect(page.getByRole("switch", { name: /in the background/ })).toHaveCount(0);
      // The title bar's entry opens Updates, where the download page is, instead of a Download.
      await expect(
        page.getByTestId("titlebar").getByRole("button", { name: /^Update available/ }),
      ).toHaveAccessibleName(/Open Updates$/);
      // The feed and its signature, in one file. No package is asked for.
      expect(server.requests.filter((path) => !path.endsWith("/whats-new.json"))).toEqual([
        "/linux/feed.signed",
      ]);
    });
  });

// The host's side of one press for this Mac's app and engine, through the same bridge its panel uses.
const thisMac = (page: Page) =>
  page.evaluate(
    () => (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.thisMac?.get() ?? null,
  );
const pressUpdate = (page: Page, how: { now?: boolean } = {}) =>
  page.evaluate(async (how) => {
    const mac = (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.thisMac!;
    const id = (await mac.get())!.ready!.id;
    const [first, second] = await Promise.all([mac.update(id, how), mac.update(id, how)]);
    return [first!.outcome, second!.outcome];
  }, how);

const thisMacFlow = () => {
  test.use({ installer: "mac", quietChecks: true });

  test("#9097: two presses fetch the file and restart once, and the next start says it is done", async ({
    desktopApp,
  }) => {
    const { page, profile, server, filePath, relaunch } = desktopApp;
    await expect
      .poll(() => thisMac(page))
      .toMatchObject({
        running: { app: "0.1.0", engine: null },
        ready: { version: "1.1.0", downloaded: false, blocked: null },
        step: { kind: "idle" },
        last: null,
      });
    expect(server.requests).not.toContain(filePath);
    expect(await pressUpdate(page)).toEqual(["started", "started"]);
    await expect
      .poll(() => thisMac(page))
      .toMatchObject({ step: { kind: "downloading", expected: 4_000_000 } });
    // The server holds the rest: what it says came is never more than what was sent.
    const { step } = (await thisMac(page))!;
    expect(step.kind === "downloading" && step.received).toBeLessThanOrEqual(2_000_000);
    desktopApp.resume();
    await expect
      .poll(async () => (await thisMac(page))?.step.kind, longWait(checkWait))
      .toBe("restarting");
    // "Restarting" begins before the hand-over.
    await expect
      .poll(async () => (await hostReading(page)()).state.kind, longWait(checkWait))
      .toBe("handed-to-system");
    expect(server.requests.filter((path) => path === filePath)).toHaveLength(1);
    expect(readFileSync(join(profile, "restart-calls"), "utf8").trim().split("\n")).toHaveLength(1);

    const next = await relaunch("1.1.0");
    await expect
      .poll(() => thisMac(next))
      .toMatchObject({
        running: { app: "1.1.0" },
        step: { kind: "idle" },
        last: { kind: "done", from: "0.1.0", version: "1.1.0" },
      });
    await next.evaluate(() =>
      (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.thisMac!.seen(),
    );
    expect((await thisMac(next))!.last).toBeNull();
  });

  test("#9097: Update in the panel updates the app, and the chat and draft come back", async ({
    desktopApp,
  }) => {
    test.setTimeout(240_000);
    const { page, server, filePath, relaunch } = desktopApp;
    await openNewBot(page, BOT);
    const draft = "Ask about the boat tomorrow";
    const box = page.getByTestId("composer-input");
    await box.fill(draft);
    await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(10, 18));
    const entry = (page: Page, name: string) =>
      page.getByTestId("titlebar").getByRole("button", { name, exact: true });
    const panel = page.locator('[data-testid="this-mac-panel"]:popover-open');
    await entry(page, "Update available").click();
    await expect(panel).toContainText("An update is ready");
    expect(server.requests).not.toContain(filePath);
    await panel.getByRole("button", { name: "Update", exact: true }).dblclick();
    await expect(panel).toContainText("Downloading the update…");
    desktopApp.resume();
    await expect
      .poll(async () => (await thisMac(page))?.step.kind, longWait(checkWait))
      .toBe("restarting");
    // "Restarting" begins before the hand-over.
    await expect
      .poll(async () => (await hostReading(page)()).state.kind, longWait(checkWait))
      .toBe("handed-to-system");
    expect(server.requests.filter((path) => path === filePath)).toHaveLength(1);

    const next = await relaunch("1.1.0");
    const back = next.getByTestId("composer-input");
    await expect(back).toHaveValue(draft, { timeout: 60_000 });
    await expect
      .poll(() =>
        back.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]),
      )
      .toEqual([10, 18]);
    await entry(next, "Updated to 1.1.0").click();
    await next.keyboard.press("Escape");
    await expect(entry(next, "Updated to 1.1.0")).toHaveCount(0);
  });

  test("#9097: the app killed during the download comes back to the chat and draft, says so, and Settings still updates it", async ({
    desktopApp,
  }) => {
    test.setTimeout(240_000);
    const { page, profile, relaunch } = desktopApp;
    await openNewBot(page, BOT);
    const draft = "Keep this while it updates";
    const box = page.getByTestId("composer-input");
    await box.fill(draft);
    await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(5, 9));
    // Kept as soon as the typing pauses: a crash leaves no time for it.
    await expect
      .poll(() => {
        const kept = join(profile, "draft-place");
        return existsSync(kept) && readFileSync(kept, "utf8").includes('"start":5,"end":9');
      })
      .toBe(true);
    await expect.poll(async () => (await thisMac(page))?.ready?.version).toBe("1.1.0");
    await pressUpdate(page);
    await expect.poll(async () => (await thisMac(page))?.step.kind).toBe("downloading");
    process.kill(desktopApp.pid(), "SIGKILL");
    desktopApp.resume();
    const next = await relaunch("0.1.0");
    await expect
      .poll(() => thisMac(next))
      .toMatchObject({
        running: { app: "0.1.0" },
        ready: { version: "1.1.0" },
        last: { kind: "failed", at: "download", reason: "interrupted", again: true },
      });
    const back = next.getByTestId("composer-input");
    await expect(back).toHaveValue(draft, { timeout: 60_000 });
    await expect
      .poll(() =>
        back.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]),
      )
      .toEqual([5, 9]);
    await openUpdates(next);
    await next.getByRole("button", { name: "Download", exact: true }).click();
    await expect(next.getByRole("button", { name: "Restart to Update", exact: true })).toBeVisible(
      longWait(checkWait),
    );
    await expect.poll(async () => (await thisMac(next))?.ready?.downloaded).toBe(true);
  });

  test("#9097: two restarts in a row without the new version lead to the download page", async ({
    desktopApp,
  }) => {
    test.setTimeout(240_000);
    desktopApp.resume();
    let { page } = desktopApp;
    for (const last of [{ again: true }, { again: false, byHand: true }]) {
      await expect.poll(async () => (await thisMac(page))?.ready?.version).toBe("1.1.0");
      await pressUpdate(page);
      // "Restarting" begins before the hand-over, and only a restart that was handed over counts.
      await expect
        .poll(async () => (await hostReading(page)()).state.kind, longWait(checkWait))
        .toBe("handed-to-system");
      page = await desktopApp.relaunch("0.1.0");
      await expect
        .poll(async () => (await thisMac(page))?.last)
        .toMatchObject({ kind: "failed", at: "restart", reason: "old-version", ...last });
    }
  });

  test("#9097: a bot at work finishes first, and the same chat, draft and selection come back", async ({
    desktopApp,
  }) => {
    test.setTimeout(240_000);
    const { page, profile, relaunch } = desktopApp;
    desktopApp.resume();
    await openNewBot(page, BOT);
    await say(page, ASKED);
    const stop = page.getByRole("button", { name: `Stop ${BOT}` });
    await expect(stop).toBeVisible();
    // The chat can show the run before the app's list has it. Then the restart's own look finds it.
    writeFileSync(join(profile, "asks-first"), "");
    await expect.poll(async () => (await thisMac(page))?.ready?.version).toBe("1.1.0");
    await pressUpdate(page);
    await expect
      .poll(() => thisMac(page), longWait(checkWait))
      .toMatchObject({
        step: { kind: "waiting", for: "bots" },
        working: [{ bot: BOT, asks: false }],
        ready: { downloaded: true },
      });
    // Nothing was handed over, also where that look was what found the run.
    expect((await hostReading(page)()).state.kind).toBe("verified");
    const draft = "Write this down for me";
    const box = page.getByTestId("composer-input");
    await box.fill(draft);
    await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(6, 10));
    // As its run ends by itself: the person presses nothing of the update again.
    await page.evaluate(() => {
      const mac = (window as unknown as ProbeWindow).clawtrateHost.desktopUpdates.thisMac!;
      const seen = window as unknown as ProbeWindow;
      seen.seenUpdates = [];
      mac.subscribe(({ step }) => seen.seenUpdates.push(step.kind));
    });
    await stop.press("Enter");
    await box.focus();
    await expect
      .poll(async () => (await thisMac(page))?.step.kind, longWait(checkWait))
      .toBe("restarting");
    // It is written down before it is announced, so the announcement can come a moment later.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as ProbeWindow).seenUpdates.at(-1)))
      .toBe("restarting");
    // "Restarting" begins before the hand-over.
    await expect
      .poll(async () => (await hostReading(page)()).state.kind, longWait(checkWait))
      .toBe("handed-to-system");

    const next = await relaunch("1.1.0");
    const back = next.getByTestId("composer-input");
    await expect(back).toHaveValue(draft, { timeout: 60_000 });
    await expect(back).toBeFocused();
    await expect
      .poll(() =>
        back.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]),
      )
      .toEqual([6, 10]);
    await expect.poll(async () => (await thisMac(next))?.last).toMatchObject({ kind: "done" });
  });
};
// Only a Mac offers it.
if (process.platform === "darwin") test.describe("this Mac's update with one press", thisMacFlow);

test.describe("unsigned build", () => {
  test.use({ installer: "unsigned" });
  test("F-231: an unsigned build shows the offer without offering or requesting its file", async ({
    desktopApp,
  }) => {
    const { page, server } = desktopApp;
    await openUpdates(page);
    expect(server.requests).toEqual([]);
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByTestId("update-line")).toHaveText("Clawtrate 1.1.0 is available.");
    // Merely so: a plain line, never the tinted note with its triangle.
    await expect(page.locator(".updates-plain-note")).toHaveText(
      "This build can't install updates itself.",
    );
    await expect(page.locator('.updates-section [data-tone="warn"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
    expect(feedRequests(server)).toEqual(["/stable"]);
    const check = page.getByRole("button", { name: "Check for updates" });
    await expect(check).toHaveAccessibleDescription("Checks 127.0.0.1 for a newer build.");
    await check.click();
    await expect.poll(() => feedRequests(server)).toEqual(["/stable", "/stable"]);
    await expect(page.getByTestId("update-line")).toHaveText("Clawtrate 1.1.0 is available.");
  });
});

test.describe("installer refusals", () => {
  test.use({ installer: "manual" });
  // A test for each reason, so each has its own deadline and one slow check hides no other.
  for (const reason of [
    "no-verified-download",
    "build-not-signed",
    "windows-install-pending-trial",
    "no-installer-path",
    "artifact-changed",
    "mac-designated-requirement",
    "inspection-failed",
    "running-signature-untrusted",
    "installer-version",
    "mac-archive",
    "mac-bundle-identifier",
    "mac-architecture",
  ] as const)
    test(`F-231: ${reason} withholds Restart after verification`, async ({ desktopApp }) => {
      const { page, resume, profile, server, filePath, rendererRequests } = desktopApp;
      resume();
      await openUpdates(page);
      writeFileSync(join(profile, "inspect-refusal"), reason);
      await page.evaluate(checkStable);
      await page.getByRole("button", { name: "Download", exact: true }).click();
      // The protected folders come first on Windows, then the file, then its checks.
      await expect.poll(() => server.requests, longWait(folderWait)).toContain(filePath);
      // Timed, so the log says how long the host took to report it or that the wait ran out (#577).
      await observeRefusal(reason, () =>
        expect
          .poll(
            () =>
              page.evaluate(async () => {
                const s = await (
                  window as unknown as ProbeWindow
                ).clawtrateHost.desktopUpdates.get();
                return (
                  (s.state.kind === "verified" ||
                    (s.state.kind === "failed" && s.state.reason === "artifact-changed")) &&
                  s.install.kind === "unavailable-in-this-build" &&
                  s.install.reason
                );
              }),
            longWait(checkWait),
          )
          .toBe(reason),
      );
      const line = page.getByTestId("update-line");
      await expect(line).toContainText(
        reason === "artifact-changed"
          ? "Couldn't verify the saved update again."
          : reason === "inspection-failed"
            ? "was downloaded."
            : "is downloaded and checked. It can't be installed from this screen.",
      );
      // A check that didn't finish is never said to have passed.
      if (reason === "inspection-failed") await expect(line).not.toContainText("checked");
      await expect(page.getByRole("button", { name: "Restart to Update" })).toHaveCount(0);
      expect(feedRequests(server)).toEqual(["/stable", filePath]);
      expect(existsSync(join(profile, "restart-calls"))).toBe(false);
      expect(rendererRequests).toEqual([]);
    });
});
