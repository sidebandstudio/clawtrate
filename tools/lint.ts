// Runs ESLint (multi-core, cached) and balanced sharded Prettier workers (cached) in parallel so
// `pnpm lint` uses available cores instead of serializing formatting on one thread.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const CACHE = join(ROOT, ".cache");
mkdirSync(CACHE, { recursive: true });

const SKIP_DIRS = new Set([
  ".git",
  ".cache",
  ".orchestrator",
  "node_modules",
  "dist",
  "out",
  "playwright-report",
  "test-results",
]);

function run(label: string, script: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(ROOT, script), ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("close", (code) => {
      const status = code ?? 1;
      if (status !== 0) {
        const output = Buffer.concat(chunks).toString("utf8").trim();
        process.stderr.write(`\n[${label}] exited with ${status}\n${output}\n`);
      }
      resolve(status);
    });
  });
}

const EXPAND_TWO_LEVELS = new Set([
  "packages/core",
  "packages/ui",
  "packages/engine",
  "packages/engine-client",
  "apps/desktop",
  "apps/mobile",
]);

/** Partition every repository path into balanced buckets while letting Prettier honor `.prettierignore`. */
function prettierBuckets(workerCount: number): string[][] {
  const targets: string[] = [];
  for (const entry of readdirSync(ROOT, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (
      entry.isDirectory() &&
      (entry.name === "packages" || entry.name === "apps" || entry.name === "tools")
    ) {
      for (const child of readdirSync(join(ROOT, entry.name), { withFileTypes: true }).sort(
        (a, b) => a.name.localeCompare(b.name),
      )) {
        const pkgRel = join(entry.name, child.name);
        if (child.isDirectory() && EXPAND_TWO_LEVELS.has(pkgRel)) {
          for (const sub of readdirSync(join(ROOT, pkgRel), { withFileTypes: true }).sort((a, b) =>
            a.name.localeCompare(b.name),
          )) {
            if (SKIP_DIRS.has(sub.name)) continue;
            targets.push(join(pkgRel, sub.name));
          }
        } else {
          targets.push(pkgRel);
        }
      }
    } else {
      targets.push(entry.name);
    }
  }
  const buckets = Array.from({ length: workerCount }, () => [] as string[]);
  // Spread heaviest subtrees across distinct shards so no single worker dominates the tail.
  const heavy = [
    "packages/core/src",
    "packages/ui/src",
    "packages/core/test",
    "packages/engine/test",
    "apps/desktop/src",
    "apps/desktop/test",
    "packages/ui/test",
    "apps/mobile/src",
    "visual",
    "docs",
  ];
  const ordered = [
    ...heavy.filter((path) => existsSync(join(ROOT, path))),
    ...targets.filter((path) => !heavy.includes(path)),
  ];
  for (const [index, target] of ordered.entries()) buckets[index % workerCount]!.push(target);
  return buckets.filter((bucket) => bucket.length > 0);
}

const prettierWorkers = Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2)));
const buckets = prettierBuckets(prettierWorkers);

const codes = await Promise.all([
  run("eslint", "node_modules/eslint/bin/eslint.js", [
    "--concurrency",
    "auto",
    "--cache",
    "--cache-location",
    join(CACHE, "eslint"),
    ".",
  ]),
  ...buckets.map((bucket, index) =>
    run(`prettier-${index + 1}`, "node_modules/prettier/bin/prettier.cjs", [
      "--check",
      "--ignore-unknown",
      "--no-error-on-unmatched-pattern",
      "--cache",
      "--cache-location",
      join(CACHE, `prettier-${index + 1}`),
      ...bucket,
    ]),
  ),
]);

if (codes.some((code) => code !== 0)) process.exit(1);
