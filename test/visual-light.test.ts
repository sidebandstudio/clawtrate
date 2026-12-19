// The screenshot tests' light scenes on a pull request (CLAWTRATE_VISUAL_LIGHT=twinless in
// playwright.visual.config.ts): a pull request's run lists no light test that has a dark twin,
// and main's push run, which sets nothing, lists every test. Listing loads no browser.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const PLAYWRIGHT = join(ROOT, "node_modules/@playwright/test/cli.js");
const cache = mkdtempSync(join(tmpdir(), "visual-light-"));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

type Listed = { title: string; specs: { title: string }[]; suites?: Listed[] };

/** Each test's file and titles, joined with › . */
async function list(light: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [PLAYWRIGHT, "test", "-c", "playwright.visual.config.ts", "--list", "--reporter=json"],
    {
      cwd: ROOT,
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...process.env,
        CLAWTRATE_VISUAL_LIGHT: light,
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
  it("a pull request lists no light test with a dark twin; a push lists every test", async () => {
    const [every, twinless] = await Promise.all([list(""), list("twinless")]);
    const all = new Set(every);
    const twins = every.filter((title) => isLight(title) && all.has(twin(title)));
    expect(twins.length).toBeGreaterThan(1000);
    const kept = new Set(twinless);
    expect(twins.filter((title) => kept.has(title))).toEqual([]);
    // Everything else stays, the light tests with no dark twin among it.
    expect(every.filter((title) => !kept.has(title))).toEqual(twins);
    expect(twinless.some((title) => isLight(title) && !all.has(twin(title)))).toBe(true);
  }, 120_000);

  it("is set by ci.yml on a pull request's and a merge group's run only", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain(
      "CLAWTRATE_VISUAL_LIGHT: ${{ (github.event_name == 'pull_request' || github.event_name == 'merge_group') && 'twinless' || '' }}",
    );
    expect(ci.match(/CLAWTRATE_VISUAL_LIGHT/g)).toHaveLength(1);
  });
});
