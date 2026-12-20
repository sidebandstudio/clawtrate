import { defineConfig, devices } from "@playwright/test";
import { engineOutputDir } from "./e2e-engine/output.ts";

export default defineConfig({
  testDir: "e2e-engine",
  outputDir: engineOutputDir(process),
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
