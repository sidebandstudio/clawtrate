// Balances `e2e-engine/*.spec.ts` across CI shards using greedy longest-processing-time (LPT)
// packing weighted by measured per-spec durations in `e2e-engine/durations.json` (falling back to
// file size for newly added specs).
// Usage: node tools/e2e-engine-shard.ts <shard> <total> [extra playwright args...]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { specPattern } from "./spec-pattern.ts";

const ROOT = join(import.meta.dirname, "..");
const PLAYWRIGHT = createRequire(import.meta.url).resolve("@playwright/test/cli");

function collectSpecs(dir: string, prefix = "e2e-engine"): string[] {
  const specs: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel = `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      specs.push(...collectSpecs(full, rel));
    } else if (entry.name.endsWith(".spec.ts")) {
      specs.push(rel);
    }
  }
  return specs;
}

/** Load recorded per-spec seconds from `e2e-engine/durations.json` if present. */
export function recordedDurations(root = ROOT): Map<string, number> {
  const path = join(root, "e2e-engine/durations.json");
  if (!existsSync(path)) return new Map();
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const map = new Map<string, number>();
  for (const [file, seconds] of Object.entries(parsed)) {
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) {
      map.set(file.replaceAll("\\", "/"), seconds);
    }
  }
  return map;
}

/** Partition every e2e-engine spec into `total` balanced shards (0-indexed array). */
export function e2eEngineShards(
  total: number,
  root = ROOT,
  weights?: ReadonlyMap<string, number>,
): string[][] {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`Invalid shard count: ${total}`);
  }
  const specs = collectSpecs(join(root, "e2e-engine"));
  const durations = weights ? null : recordedDurations(root);
  const weighted = specs
    .map((file) => ({
      file,
      weight: weights
        ? (weights.get(file) ?? 1)
        : (durations?.get(file) ?? Math.max(1, statSync(join(root, file)).size / 500)),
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
    process.stderr.write(
      "Usage: node tools/e2e-engine-shard.ts <shard 1..total> <total> [args...]\n",
    );
    process.exit(2);
  }
  const files = e2eEngineShards(total, ROOT)[shard - 1]!;
  if (files.length === 0) process.exit(0);
  const result = spawnSync(
    process.execPath,
    [PLAYWRIGHT, "test", "-c", "playwright.engine.config.ts", ...extra, specPattern(ROOT, files)],
    { cwd: ROOT, stdio: "inherit" },
  );
  process.exit(result.status ?? 1);
}
