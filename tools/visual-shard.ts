// Balances `visual/*.visual.spec.ts` across CI shards using greedy longest-processing-time (LPT)
// packing weighted by each spec's real test count from `playwright test --list --reporter=json`
// (falling back to file size when called offline without Playwright listing).
// Usage: node tools/visual-shard.ts <shard> <total> [extra playwright args...]
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(import.meta.dirname, "..");

function collectSpecs(dir: string, prefix = "visual"): string[] {
  const specs: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel = `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "baselines" || entry.name === "linux") continue;
      specs.push(...collectSpecs(full, rel));
    } else if (entry.name.endsWith(".spec.ts")) {
      specs.push(rel);
    }
  }
  return specs;
}

type ListedSuite = {
  file?: string;
  specs?: { tests?: unknown[] }[];
  suites?: ListedSuite[];
};

function countSuiteTests(suite: ListedSuite): number {
  let count = 0;
  for (const spec of suite.specs ?? []) count += spec.tests?.length ?? 1;
  for (const child of suite.suites ?? []) count += countSuiteTests(child);
  return count;
}

/** Query Playwright once for the exact test count of every visual spec under current env filters. */
function listTestCounts(root = ROOT): Map<string, number> {
  const bin = join(
    root,
    "node_modules/.bin",
    process.platform === "win32" ? "playwright.cmd" : "playwright",
  );
  const out = execFileSync(
    bin,
    ["test", "-c", "playwright.visual.config.ts", "--list", "--reporter=json"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      shell: process.platform === "win32",
    },
  );
  const parsed = JSON.parse(out) as { suites?: ListedSuite[] };
  const counts = new Map<string, number>();
  for (const fileSuite of parsed.suites ?? []) {
    if (!fileSuite.file) continue;
    const rel = fileSuite.file.startsWith("visual/") ? fileSuite.file : `visual/${fileSuite.file}`;
    counts.set(rel, (counts.get(rel) ?? 0) + countSuiteTests(fileSuite));
  }
  return counts;
}

/** Partition every visual spec into `total` balanced shards (0-indexed array). */
export function visualShards(
  total: number,
  root = ROOT,
  weights?: ReadonlyMap<string, number>,
): string[][] {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`Invalid shard count: ${total}`);
  }
  const specs = collectSpecs(join(root, "visual"));
  const weighted = specs
    .map((file) => ({
      file,
      weight: weights ? (weights.get(file) ?? 1) : statSync(join(root, file)).size,
    }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));

  const buckets = Array.from({ length: total }, () => ({ weight: 0, files: [] as string[] }));
  for (const item of weighted) {
    let target = buckets[0]!;
    for (const bucket of buckets) {
      if (bucket.weight < target.weight) target = bucket;
    }
    target.files.push(item.file);
    target.weight += item.weight;
  }
  return buckets.map((bucket) => bucket.files.sort());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const shard = Number(process.argv[2]);
  const total = Number(process.argv[3]);
  const extra = process.argv.slice(4);
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total) {
    process.stderr.write("Usage: node tools/visual-shard.ts <shard 1..total> <total> [args...]\n");
    process.exit(2);
  }
  const weights = listTestCounts(ROOT);
  const files = visualShards(total, ROOT, weights)[shard - 1]!;
  if (files.length === 0) process.exit(0);
  const bin = join(
    ROOT,
    "node_modules/.bin",
    process.platform === "win32" ? "playwright.cmd" : "playwright",
  );
  const result = spawnSync(bin, ["test", "-c", "playwright.visual.config.ts", ...extra, ...files], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(result.status ?? 1);
}
