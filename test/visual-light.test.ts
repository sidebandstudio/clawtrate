// The planner chooses whether to omit light scenes. Check the actual titles
// Playwright selects with and without that filter. Listing loads no browser.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const cache = mkdtempSync(join(tmpdir(), "visual-light-"));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

type Listed = { title: string; specs: { title: string }[]; suites?: Listed[] };

/** Each test's file and titles, joined with › . */
async function list(light: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    join(ROOT, "node_modules/.bin/playwright"),
    ["test", "-c", "playwright.visual.config.ts", "--list", "--reporter=json"],
    {
      cwd: ROOT,
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...process.env,
        // Always list the whole suite on stdout, even from a shell set up to replay one job.
        CLAWTRATE_VISUAL_LIGHT: light,
        CLAWTRATE_PLAYWRIGHT_SHARD: undefined,
        CLAWTRATE_PLAYWRIGHT_SPEC: undefined,
        CLAWTRATE_VISUAL_SITE_ONLY: undefined,
        PLAYWRIGHT_JSON_OUTPUT_FILE: undefined,
        PLAYWRIGHT_JSON_OUTPUT_NAME: undefined,
        TEST_WORKER_INDEX: undefined,
        PLAYWRIGHT_TRANSFORM_CACHE_DIR: join(cache, light || "all"),
      },
    },
  );
  const titles: string[] = [];
  const add = (suite: Listed, path: string[]) => {
    for (const spec of suite.specs) titles.push([...path, spec.title].join(" › "));
    for (const child of suite.suites ?? []) add(child, [...path, child.title]);
  };
  for (const file of (JSON.parse(stdout) as { suites: Listed[] }).suites) add(file, [file.title]);
  return titles;
}

const isLight = (title: string) => /\blight\b/.test(title);
const twin = (title: string) => title.replace(/\blight\b/g, "dark");

describe("the screenshot tests' light scenes", () => {
  it("#2761: the queue and the remaining light scenes cover every visual check exactly once", async () => {
    const [every, twinless] = await Promise.all([list(""), list("twinless")]);
    const all = new Set(every);
    const twins = every.filter((title) => isLight(title) && all.has(twin(title)));
    expect(twins.length).toBeGreaterThan(1000);
    const kept = new Set(twinless);
    expect(twins.filter((title) => kept.has(title))).toEqual([]);
    // Everything else stays, the light tests with no dark twin among it.
    expect(every.filter((title) => !kept.has(title))).toEqual(twins);
    expect(twinless.some((title) => isLight(title) && !all.has(twin(title)))).toBe(true);
    const remaining = await list("twins");
    expect(remaining.sort()).toEqual(twins.sort());
    expect([...twinless, ...remaining].sort()).toEqual(every.sort());
  }, 120_000);
});
