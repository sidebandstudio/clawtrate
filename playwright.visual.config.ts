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

// 5341 unless CLAWTRATE_FIXTURE_PORT names another; the fixture's own config reads the same variable.
const PORT = Number(process.env.CLAWTRATE_FIXTURE_PORT ?? 5341);

/**
 * Pictures. Unset: none is taken or compared. `capture`: each is saved under
 * test-results/visual/pictures/ by its name, compared with nothing. `compare`: each is also
 * compared with the PNG under visual/baselines/<platform>/; font rendering differs between
 * systems, so those are only valid on the system in their path, and in that mode the records
 * are read from there too.
 */
export const PICTURES = process.env.CLAWTRATE_VISUAL_PICTURES || undefined;
if (PICTURES !== undefined && PICTURES !== "capture" && PICTURES !== "compare")
  throw new Error(
    `CLAWTRATE_VISUAL_PICTURES is "${PICTURES}": leave it unset, or capture, or compare`,
  );

/**
 * The macOS set: the specs where macOS draws what the Linux image cannot (#392), the
 * shortcuts sheet's ⌘ ⇧ ⌥ ⌃, search's ↵, the reactions' emoji, and the whole window as macOS
 * rasterises its text. Only these keep pictures under visual/baselines/darwin/, so a Mac
 * comparing pictures runs only these, and so does CI's macos job. CLAWTRATE_VISUAL_ALL_SPECS
 * lists every spec there too, for the parity check's listing.
 */
export const MACOS_SPECS = [
  "visual/shortcuts.visual.spec.ts",
  "visual/search.visual.spec.ts",
  "visual/messages.visual.spec.ts",
  "visual/shell.visual.spec.ts",
];

/**
 * The specs whose words differ by system, so their text records are kept per system, under
 * visual/baselines/<platform>/. picture-zoom's picture is drawn on a canvas in the system's
 * sans-serif font, and its size in kilobytes is in the words.
 */
export const SYSTEM_RECORDS = ["visual/picture-zoom.visual.spec.ts"];

const macosSetOnly =
  process.platform === "darwin" &&
  !process.env.CLAWTRATE_VISUAL_ALL_SPECS &&
  (PICTURES === "compare" || !!process.env.CI);

/**
 * Light scenes. Unset: every test runs. `twinless`, as CI's pull request runs set it: a test whose
 * title says light, and whose title with dark in its place is also a test, is left out. With
 * pictures off it checks the same words as its dark twin. A light test with no dark twin still
 * runs, and a push to main runs every one.
 */
const LIGHT = process.env.CLAWTRATE_VISUAL_LIGHT || undefined;
if (LIGHT !== undefined && LIGHT !== "twinless")
  throw new Error(`CLAWTRATE_VISUAL_LIGHT is "${LIGHT}": leave it unset, or twinless`);

type Listed = { title: string; specs: { title: string }[]; suites?: Listed[] };

/** The titles, as Playwright's grep reads them, of the light tests with a dark twin. */
function lightTwins(): RegExp {
  const listing = execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve("@playwright/test/cli"), "test", "--list"].concat([
      "-c",
      fileURLToPath(import.meta.url),
      "--reporter=json",
    ]),
    {
      encoding: "utf8",
      env: { ...process.env, CLAWTRATE_VISUAL_LIGHT: "" },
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
  return Object.assign(/(?:)/, { test: (title: string) => twins.has(title) });
}

export default defineConfig({
  testDir: "visual",
  ...(macosSetOnly ? { testMatch: MACOS_SPECS } : {}),
  // A folder of its own: Playwright empties its output folder when a run starts, and the
  // end-to-end runs keep theirs under test-results/ while they run.
  outputDir: "test-results/visual",
  snapshotPathTemplate:
    PICTURES === "compare"
      ? "{testDir}/baselines/{platform}/{arg}{ext}"
      : "{testDir}/baselines/linux/{arg}{ext}",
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
    trace: "retain-on-failure",
  },
  webServer: {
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
      ...(LIGHT && !process.env.TEST_WORKER_INDEX ? { grepInvert: lightTwins() } : {}),
    },
  ],
});
