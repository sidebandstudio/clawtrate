import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { availableParallelism, totalmem } from "node:os";
import { shardConfig } from "./tools/playwright-shard.ts";

// Keep one output folder for the whole run. Each worker loads this config before
// its specs read the host URL and find that engine's files by run id.
const run = (process.env.CLAWTRATE_E2E_RUN ??= randomBytes(4).toString("hex"));
// It names the output folder Playwright empties, so nothing but a run id may reach that path.
if (!/^[0-9a-f]{8}$/.test(run)) throw new Error("CLAWTRATE_E2E_RUN must be 8 hex digits");
const { TEST_PARALLEL_INDEX, CLAWTRATE_E2E_HOSTS } = process.env;
if (TEST_PARALLEL_INDEX !== undefined && CLAWTRATE_E2E_HOSTS) {
  // A replacement worker gets the same parallel index after a failure.
  const host = JSON.parse(CLAWTRATE_E2E_HOSTS)[Number(TEST_PARALLEL_INDEX)];
  if (!host) throw new Error(`Missing engine for worker ${TEST_PARALLEL_INDEX}`);
  process.env.CLAWTRATE_E2E_RUN = host.run;
  process.env.CLAWTRATE_E2E_URL = host.url;
  delete process.env.CLAWTRATE_E2E_HOSTS;
}

export function engineWorkers(
  env: NodeJS.ProcessEnv,
  args: string[],
  cpus: number,
  memory: number,
) {
  if (
    env.CI ||
    env.CLAWTRATE_PLAYWRIGHT_SHARD ||
    args.some((arg) =>
      /\.spec\.ts\b|^(?:-g|--grep|--debug|--ui|--shard|--last-failed)(?:=|$)/.test(arg),
    )
  )
    return 1;
  // Allow for Chromium, the host and specs that also start a private engine.
  return Math.max(1, Math.min(3, Math.floor(cpus / 2), Math.floor(memory / (6 * 1024 ** 3))));
}

export default defineConfig({
  testDir: "e2e-engine",
  ...shardConfig("e2e-engine"),
  outputDir: `test-results/engine-${run}`,
  globalSetup: "./e2e-engine/global-setup.ts",
  timeout: 60_000,
  // A hosted runner can stand still for some seconds. What a check waits for may come that late.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  fullyParallel: false,
  workers: engineWorkers(
    process.env,
    process.argv,
    availableParallelism(),
    // macOS counts cached files against available memory.
    process.platform === "darwin" ? totalmem() : process.availableMemory(),
  ),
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
