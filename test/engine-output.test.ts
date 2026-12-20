import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { engineOutputDir } from "../e2e-engine/output.ts";
import { tempDir } from "./temp-dir.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(run: string) {
  vi.resetModules();
  vi.stubEnv("CLAWTRATE_E2E_RUN", run);
  vi.stubEnv("TEST_WORKER_INDEX", undefined);
  return (await import("../playwright.engine.config.ts")).default.outputDir!;
}

// Playwright clears this folder before global setup can refuse a duplicate run.
function clearOutput(root: string, output: string) {
  const dir = resolve(root, output);
  expect(dir.startsWith(root + sep)).toBe(true);
  rmSync(dir, { recursive: true, force: true });
  return dir;
}

function sentinel(dir: string) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "sentinel");
  writeFileSync(file, "keep");
  return () => expect(readFileSync(file, "utf8")).toBe("keep");
}

it("#2110: malformed engine run ids fail before Playwright can clear another folder", async () => {
  const root = tempDir("engine-output-");
  const kept = sentinel(join(root, "other"));
  for (const run of ["x/../../other", "x\\..\\..\\other", "", "abcdef0", "ABCDEF01", "abcdef012"]) {
    const cleared = loadConfig(run).then((output) => clearOutput(root, output));
    await expect(cleared).rejects.toThrow(/CLAWTRATE_E2E_RUN/);
  }
  kept();
});

it("#2110: reusing an engine run id leaves earlier and concurrent results intact", async () => {
  const root = tempDir("engine-output-");
  const results = join(root, "test-results");
  const run = "abcdef01";
  const previous = sentinel(join(results, `engine-${run}`));
  vi.stubEnv("CLAWTRATE_E2E_OUTPUT_ID", undefined);
  const first = clearOutput(root, await loadConfig(run));
  expect(dirname(first)).toBe(results);
  expect(process.env.CLAWTRATE_E2E_RUN).toBe(run);
  const active = sentinel(first);
  const second = clearOutput(root, await loadConfig(run));
  expect(dirname(second)).toBe(results);
  expect(second).not.toBe(first);
  previous();
  active();
});

it("#2110: engine workers share the runner's generated id and output folder", () => {
  const env: NodeJS.ProcessEnv = {};
  const output = engineOutputDir({ env, connected: false });
  expect(env.CLAWTRATE_E2E_RUN).toMatch(/^[0-9a-f]{8}$/);
  env.TEST_WORKER_INDEX = "0";
  expect(engineOutputDir({ env, connected: true })).toBe(output);
  env.TEST_WORKER_INDEX = "1";
  expect(engineOutputDir({ env, connected: true })).toBe(output);
  expect(engineOutputDir({ env: { ...env }, connected: false })).not.toBe(output);
  env.CLAWTRATE_E2E_OUTPUT_ID = "x/../../other";
  expect(() => engineOutputDir({ env, connected: true })).toThrow(/CLAWTRATE_E2E_OUTPUT_ID/);
});
