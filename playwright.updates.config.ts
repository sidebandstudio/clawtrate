import { defineConfig } from "@playwright/test";

/** The tests that post the system's own mouse to whichever window is in front. */
const MOUSE = /pressed with the mouse/;

export default defineConfig({
  testDir: "e2e-updates",
  outputDir: "test-results/desktop-updates",
  globalSetup: "./e2e-updates/global-setup.ts",
  // Each test launches its own app folder, profile, feed port and development instance, so the
  // tests of the one spec file run side by side. The mouse tests bring their window to the front
  // and press on the screen, so they run alone, once the others are done.
  workers: 3,
  timeout: 120000,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  projects: [
    { name: "updates", grepInvert: MOUSE, fullyParallel: true },
    { name: "mouse", grep: MOUSE, workers: 1, dependencies: ["updates"] },
  ],
});
