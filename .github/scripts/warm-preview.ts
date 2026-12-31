// Private previews use the runner's system Chrome, separate from Playwright.
// Start it once on a cold runner before the preview's 30-second start limit.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { shardConfig } from "../../tools/playwright-shard.ts";

const ROOT = join(import.meta.dirname, "../..");

function unitFiles(shard: string) {
  const files = execFileSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "list", "--filesOnly", "--json", `--shard=${shard}`],
    { cwd: ROOT, encoding: "utf8" },
  );
  return (JSON.parse(files) as { file: string }[]).map(({ file }) =>
    relative(ROOT, file).replaceAll("\\", "/"),
  );
}

export function needsChrome(suite: string, shard: string, spec: string, list = unitFiles) {
  if (suite === "unit")
    return list(shard).some(
      (file) =>
        file === "packages/engine/test/app-check.test.ts" ||
        file === "packages/engine/test/tools.test.ts" ||
        file === "packages/engine/test/page-preview-recovery.test.ts",
    );
  if (suite !== "engine") throw new Error("Expected unit or engine.");
  const { testMatch } = shardConfig("e2e-engine", shard, spec);
  return testMatch?.some((pattern) =>
    pattern.test(join(ROOT, "e2e-engine/system-preview.spec.ts")),
  );
}

if (import.meta.main) {
  const [suite, shard = process.env.CLAWTRATE_PLAYWRIGHT_SHARD] = process.argv.slice(2);
  if (!suite || !shard) throw new Error("Expected a suite and shard.");
  if (needsChrome(suite, shard, process.env.CLAWTRATE_PLAYWRIGHT_SPEC ?? "")) {
    const profile = mkdtempSync(join(tmpdir(), "preview-warm-"));
    try {
      const started = Date.now();
      const result = spawnSync(
        "timeout",
        [
          "--kill-after=5",
          "60",
          "/usr/bin/google-chrome",
          "--headless",
          "--no-first-run",
          "--disable-background-networking",
          `--user-data-dir=${profile}`,
          "--dump-dom",
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      // The actual preview still has to pass, even if this first launch failed.
      console.log(
        `System Chrome on ${suite} ${shard}: ${Date.now() - started} ms, exit ${result.status}`,
      );
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
