import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { shardConfig } from "./tools/playwright-shard.ts";

// The end-to-end specs on the engine: the web host runs it in its own process with scripted agents,
// and no gateway runs. One id per run, as in playwright.config.ts.
process.env.CLAWTRATE_E2E_RUN ??= randomBytes(4).toString("hex");

export default defineConfig({
  testDir: "e2e-engine",
  ...shardConfig("e2e-engine"),
  outputDir: `test-results/engine-${process.env.CLAWTRATE_E2E_RUN}`,
  globalSetup: "./e2e-engine/global-setup.ts",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
});
