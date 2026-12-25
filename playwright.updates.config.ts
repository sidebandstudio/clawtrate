import { defineConfig } from "@playwright/test";

/** The tests that post the system's own mouse to whichever window is in front. */
const MOUSE = /pressed with the mouse/;
/** The test that reads its first window through Windows UI Automation, which can miss what another
 * window covers. */
const FIRST_WINDOW = /#4005: the first window after an update's restart/;
/** The installs and uninstalls of the real installer. They share no app, window or folder with the
 * rest, and take longer, so nothing waits for them. */
const INSTALLS = "windows-links-install-modes.spec.ts";
const ALONE = new RegExp(`${MOUSE.source}|${FIRST_WINDOW.source}`);

export default defineConfig({
  testDir: "e2e-updates",
  outputDir: "test-results/desktop-updates",
  globalSetup: "./e2e-updates/global-setup.ts",
  // Each test launches its own app folder, profile, feed port and development instance, so the
  // tests of the one spec file run side by side. The mouse tests bring their window to the front
  // and press on the screen, and the first-window test reads its window on the screen, so they run
  // one at a time, once the other update tests are done.
  workers: 3,
  timeout: 120000,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  projects: [
    { name: "installs", testMatch: INSTALLS },
    { name: "updates", testIgnore: INSTALLS, grepInvert: ALONE, fullyParallel: true },
    { name: "alone", testIgnore: INSTALLS, grep: ALONE, workers: 1, dependencies: ["updates"] },
  ],
});
