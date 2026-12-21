// The Playwright suites can run at the same time in one checkout: Playwright empties a
// run's output folder when it starts, so no suite's folder may hold another's.
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(import.meta.dirname, "..");

describe("the Playwright configurations", () => {
  beforeEach(() => {
    vi.stubEnv("CLAWTRATE_E2E_RUN", "aabbccdd");
    vi.stubEnv("CLAWTRATE_PLAYWRIGHT_SPEC", undefined);
    vi.stubEnv("CLAWTRATE_PLAYWRIGHT_SHARD", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("#4002: runs full engine checks on up to three local workers and keeps CI and single specs small", async () => {
    const { engineWorkers } = await import("../playwright.engine.config.ts");
    const gb = 1024 ** 3;
    expect([1, 2, 4, 6, 16].map((n) => engineWorkers({}, [], n, 32 * gb))).toEqual([1, 1, 2, 3, 3]);
    expect([2, 8, 16, 24].map((n) => engineWorkers({}, [], 8, n * gb))).toEqual([1, 1, 2, 3]);
    expect(engineWorkers({ CI: "true" }, [], 8, 32 * gb)).toBe(1);
    expect(engineWorkers({ CLAWTRATE_PLAYWRIGHT_SHARD: "3/6" }, [], 8, 32 * gb)).toBe(1);
    expect(engineWorkers({}, ["e2e-engine/tasks.spec.ts:10"], 8, 32 * gb)).toBe(1);
    expect(engineWorkers({}, ["-g", "chat"], 8, 32 * gb)).toBe(1);
    for (const arg of ["--grep=chat", "--shard=2/6", "--last-failed", "--ui", "--debug"])
      expect(engineWorkers({}, [arg], 8, 32 * gb), arg).toBe(1);
  });

  it("#4002: each worker and its replacement use the same engine for the screen and files", async () => {
    const hosts = [
      { run: "aabbccdd", url: "host-a" },
      { run: "00112233", url: "host-b" },
    ];
    for (const [worker, slot] of [
      [0, 0],
      [1, 1],
      [2, 1],
    ] as const) {
      vi.resetModules();
      vi.stubEnv("CLAWTRATE_E2E_RUN", hosts[0]!.run);
      vi.stubEnv("CLAWTRATE_E2E_URL", hosts[0]!.url);
      vi.stubEnv("CLAWTRATE_E2E_HOSTS", JSON.stringify(hosts));
      vi.stubEnv("TEST_WORKER_INDEX", String(worker));
      vi.stubEnv("TEST_PARALLEL_INDEX", String(slot));
      const { default: config } = await import("../playwright.engine.config.ts");
      expect(config.outputDir).toBe("test-results/engine-aabbccdd");
      expect(process.env.CLAWTRATE_E2E_RUN).toBe(hosts[slot]!.run);
      expect(process.env.CLAWTRATE_E2E_URL).toBe(hosts[slot]!.url);
      expect(process.env.CLAWTRATE_E2E_HOSTS).toBeUndefined();
    }
  });

  it("#3889: refuses a run id that would take the output folder Playwright empties outside its own", async () => {
    for (const config of ["../playwright.engine.config.ts", "../playwright.packaged.config.ts"]) {
      vi.resetModules();
      vi.stubEnv("CLAWTRATE_E2E_RUN", "../../package");
      await expect(import(config), config).rejects.toThrow(/must be 8 hex digits/);
    }
  });

  it("give each suite an output folder of its own, none holding another's", async () => {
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
