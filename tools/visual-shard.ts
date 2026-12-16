// Balances `visual/*.visual.spec.ts` across CI shards using greedy longest-processing-time (LPT)
// packing weighted by measured per-spec durations in `visual/durations.json` (falling back to
// Playwright test count or file size for unlisted specs). When `CLAWTRATE_VISUAL_LIGHT=twinless`,
// lists specs once with light filtering disabled and passes the precomputed twin list to Playwright
// via `CLAWTRATE_VISUAL_TWINS_FILE` so Playwright does not spawn redundant listing passes.
// Usage: node tools/visual-shard.ts <shard> <total> [extra playwright args...]
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
  title?: string;
  file?: string;
  specs?: { title?: string; tests?: unknown[] }[];
  suites?: ListedSuite[];
};

function countSuiteTests(suite: ListedSuite): number {
  let count = 0;
  for (const spec of suite.specs ?? []) count += spec.tests?.length ?? 1;
  for (const child of suite.suites ?? []) count += countSuiteTests(child);
  return count;
}

/** Load recorded per-spec seconds from `visual/durations.json` if present. */
export function recordedDurations(root = ROOT): Map<string, number> {
  const path = join(root, "visual/durations.json");
  if (!existsSync(path)) return new Map();
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const map = new Map<string, number>();
  for (const [file, seconds] of Object.entries(parsed)) {
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) {
      map.set(file, seconds);
    }
  }
  return map;
}

/**
 * Query Playwright once (with light-twin filtering off) for both test counts and the light-twin
 * titles list, so the subsequent Playwright run does not spawn additional `--list` subprocesses.
 */
function listSpecsOnce(root = ROOT): { counts: Map<string, number>; twins: string[] } {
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
      env: { ...process.env, CLAWTRATE_VISUAL_LIGHT: "", CLAWTRATE_VISUAL_TWINS_FILE: "" },
      maxBuffer: 256 * 1024 * 1024,
      shell: process.platform === "win32",
    },
  );
  const parsed = JSON.parse(out) as { suites?: ListedSuite[] };
  const counts = new Map<string, number>();
  const titles = new Set<string>();
  const addTitles = (suite: ListedSuite, path: string[]) => {
    for (const spec of suite.specs ?? []) {
      if (spec.title !== undefined) titles.add([...path, spec.title].join(" "));
    }
    for (const child of suite.suites ?? []) {
      addTitles(child, [...path, child.title ?? ""]);
    }
  };
  for (const fileSuite of parsed.suites ?? []) {
    if (fileSuite.file) {
      const rel = fileSuite.file.startsWith("visual/")
        ? fileSuite.file
        : `visual/${fileSuite.file}`;
      counts.set(rel, (counts.get(rel) ?? 0) + countSuiteTests(fileSuite));
    }
    if (fileSuite.title !== undefined) addTitles(fileSuite, ["chromium", fileSuite.title]);
  }
  const twins = [...titles].filter(
    (title) => /\blight\b/.test(title) && titles.has(title.replace(/\blight\b/g, "dark")),
  );
  return { counts, twins };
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
    process.stderr.write("Usage: node tools/visual-shard.ts <shard 1..total> <total> [args...]\n");
    process.exit(2);
  }
  const durations = recordedDurations(ROOT);
  const specs = collectSpecs(join(ROOT, "visual"));
  const hasAllDurations = specs.every((spec) => durations.has(spec));
  const twinless = process.env.CLAWTRATE_VISUAL_LIGHT === "twinless";

  let weights: Map<string, number> = durations;
  let twinsDir: string | null = null;
  let twinsFile: string | null = null;

  try {
    if (twinless || !hasAllDurations) {
      const listed = listSpecsOnce(ROOT);
      if (!hasAllDurations) {
        const merged = new Map(durations);
        for (const spec of specs) {
          if (!merged.has(spec))
            merged.set(spec, Math.max(1, (listed.counts.get(spec) ?? 1) * 1.5));
        }
        weights = merged;
      }
      if (twinless) {
        twinsDir = mkdtempSync(join(tmpdir(), "clawtrate-visual-twins-"));
        twinsFile = join(twinsDir, "twins.json");
        writeFileSync(twinsFile, JSON.stringify(listed.twins));
      }
    }
    const files = visualShards(total, ROOT, weights)[shard - 1]!;
    // The exit code is set, never exited on, so the twins' folder is removed below either way.
    if (files.length === 0) process.exitCode = 0;
    else {
      const bin = join(
        ROOT,
        "node_modules/.bin",
        process.platform === "win32" ? "playwright.cmd" : "playwright",
      );
      const result = spawnSync(
        bin,
        ["test", "-c", "playwright.visual.config.ts", ...extra, ...files],
        {
          cwd: ROOT,
          stdio: "inherit",
          env: twinsFile ? { ...process.env, CLAWTRATE_VISUAL_TWINS_FILE: twinsFile } : process.env,
          shell: process.platform === "win32",
        },
      );
      process.exitCode = result.status ?? 1;
    }
  } finally {
    if (twinsDir) rmSync(twinsDir, { recursive: true, force: true });
  }
}
