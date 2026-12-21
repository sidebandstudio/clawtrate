// The Playwright suites can run at the same time in one checkout: Playwright empties a
// run's output folder when it starts, so no suite's folder may hold another's.
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = join(import.meta.dirname, "..");

describe("the Playwright configurations", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("give each suite an output folder of its own, none holding another's", async () => {
    vi.stubEnv("CLAWTRATE_E2E_RUN", "aabbccdd");
    vi.stubEnv("CLAWTRATE_PLAYWRIGHT_SPEC", undefined);
    vi.stubEnv("CLAWTRATE_PLAYWRIGHT_SHARD", undefined);
    vi.stubEnv("CLAWTRATE_VISUAL_LIGHT", undefined);
    const folders: string[] = [];
    for (const file of [
      "playwright.engine.config.ts",
      "playwright.updates.config.ts",
      "playwright.visual.config.ts",
      "playwright.packaged.config.ts",
    ]) {
      const config = (await import(join(ROOT, file))).default as { outputDir?: string };
      // Playwright's default is test-results/ itself, which holds every run's folder.
      expect(config.outputDir, file).toBeDefined();
      folders.push(relative(ROOT, join(ROOT, config.outputDir!)));
    }
    for (const a of folders)
      for (const b of folders)
        if (a !== b) expect(`${b}/`.startsWith(`${a}/`), `${a} holds ${b}`).toBe(false);
    expect(new Set(folders).size).toBe(folders.length);
  });
});
