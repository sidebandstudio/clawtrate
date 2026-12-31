// The visual tests: the interface in its fixture mode, with no gateway. They
// build the fixture (apps/desktop/vite.fixture.config.ts), serve it on a
// loopback port, and check each screen's words, names and states against the
// `.aria.yml` records under visual/baselines/linux/, with the rule checks of
// visual/fixture.ts. The records hold on every system; no Docker is needed.
// Pictures are taken only on request (CLAWTRATE_VISUAL_PICTURES, below).
import { defineConfig, devices } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { fixturePort } from "./tools/fixture-port.ts";
import { shardConfig } from "./tools/playwright-shard.ts";

// The checkout's own port. The fixture's server and the workers read it from the environment.
const PORT = fixturePort(import.meta.dirname);
process.env.CLAWTRATE_FIXTURE_PORT = String(PORT);

/**
 * Pictures. Unset: none is taken. `capture`: each is saved under
 * test-results/visual/pictures/ by its name, compared with nothing.
 */
export const PICTURES = process.env.CLAWTRATE_VISUAL_PICTURES || undefined;
if (PICTURES !== undefined && PICTURES !== "capture")
  throw new Error(`CLAWTRATE_VISUAL_PICTURES is "${PICTURES}": leave it unset, or capture`);

/**
 * The specs whose words differ by system, so their text records are kept per system, under
 * visual/baselines/<platform>/. picture-zoom's picture is drawn on a canvas in the system's
 * sans-serif font, and its size in kilobytes is in the words. The shortcuts sheet names the keys as
 * the system does.
 */
export const SYSTEM_RECORDS = [
  "visual/picture-zoom.visual.spec.ts",
  "visual/shortcuts.visual.spec.ts",
];

// The website specs open local files directly and need no desktop build or server.
const SITE_ONLY = process.env.CLAWTRATE_VISUAL_SITE_ONLY === "true";
// The queue can leave light scenes with a dark twin for main. Both selections
// use exactly the same set of titles, including the spec file. Unset runs all.
const LIGHT = process.env.CLAWTRATE_VISUAL_LIGHT || undefined;
if (LIGHT !== undefined && LIGHT !== "twinless" && LIGHT !== "twins")
  throw new Error(`CLAWTRATE_VISUAL_LIGHT is "${LIGHT}": leave it unset, or use twinless or twins`);

const selection = SITE_ONLY ? { testMatch: "**/site-*.visual.spec.ts" } : shardConfig("visual");

type Listed = { title: string; specs: { title: string }[]; suites?: Listed[] };

/** The titles, as Playwright's grep reads them, of the light tests with a dark twin. */
function lightTwins(): RegExp {
  // The queue splits by file, so both titles belong to its shard. Main
  // splits the filtered tests, so it needs the complete list of titles.
  const listing = execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve("@playwright/test/cli"), "test", "--list"].concat([
      "-c",
      fileURLToPath(import.meta.url),
      "--reporter=json",
    ]),
    {
      encoding: "utf8",
      env: {
        ...process.env,
        CLAWTRATE_VISUAL_LIGHT: "",
        CLAWTRATE_PLAYWRIGHT_SHARD:
          "shard" in selection ? undefined : process.env.CLAWTRATE_PLAYWRIGHT_SHARD,
        PLAYWRIGHT_JSON_OUTPUT_FILE: undefined,
        PLAYWRIGHT_JSON_OUTPUT_NAME: undefined,
      },
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  const titles = new Set<string>();
  const add = (suite: Listed, path: string[]) => {
    for (const spec of suite.specs) titles.add([...path, spec.title].join(" "));
    for (const child of suite.suites ?? []) add(child, [...path, child.title]);
  };
  for (const file of (JSON.parse(listing) as { suites: Listed[] }).suites)
    add(file, ["chromium", file.title]);
  const twins = new Set(
    [...titles].filter(
      (title) => /\blight\b/.test(title) && titles.has(title.replace(/\blight\b/g, "dark")),
    ),
  );
  if ("shard" in selection && selection.shard && selection.shard.total > twins.size)
    throw new Error(
      `Cannot divide ${twins.size} matching light tests across ${selection.shard.total} shards`,
    );
  return Object.assign(/(?:)/, { test: (title: string) => twins.has(title) });
}

export default defineConfig({
  testDir: "visual",
  ...selection,
  // A folder of its own: Playwright empties its output folder when a run starts, and the
  // end-to-end runs keep theirs under test-results/ while they run.
  outputDir: "test-results/visual",
  snapshotPathTemplate: "{testDir}/baselines/linux/{arg}{ext}",
  timeout: 60_000,
  fullyParallel: true,
  // Playwright's default is half the cores, which is one worker on CI's three-core macOS runner.
  ...(process.env.CI ? { workers: "100%" } : {}),
  // In CI a failed test runs once more. One that then passes is reported as flaky by name in
  // the list reporter's summary, so it stays visible and still needs fixing.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  expect: {
    toHaveScreenshot: {
      // Tolerance: a pixel counts as different when its colour moves more than
      // 0.2 (Playwright's YIQ threshold), and at most 0.2% of pixels may differ.
      threshold: 0.2,
      maxDiffPixelRatio: 0.002,
      animations: "disabled",
      caret: "hide",
      scale: "css",
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "en-US",
    timezoneId: "America/New_York",
    // The app's own default, for a test that names no theme.
    colorScheme: "dark",
    // Each test loads the page's whole script afresh. V8 leaves out its line numbers and reads it all
    // once more when something asks for one, which every load here does. Kept from the start, they
    // save about a fifth of a load.
    launchOptions: { args: ["--js-flags=--no-enable-lazy-source-positions"] },
    // Recording traces on every passing visual test doubles CPU across thousands of fixture runs;
    // CI retries once so any failing or flaky test still captures a full trace on its retry.
    trace: "on-first-retry",
  },
  webServer: SITE_ONLY
    ? []
    : {
        command: "pnpm --filter @clawtrate/desktop fixture",
        url: `http://127.0.0.1:${PORT}/`,
        reuseExistingServer: false,
        timeout: 120_000,
      },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // Read only where Playwright loads this config to choose the tests, never in a worker.
      ...(LIGHT && !process.env.TEST_WORKER_INDEX
        ? LIGHT === "twins"
          ? { grep: lightTwins() }
          : { grepInvert: lightTwins() }
        : {}),
    },
  ],
});
