// Fast local pre-push check for files changed on the current branch relative to `origin/main`
// (or a base ref passed as the first argument): runs oxlint and oxfmt on changed files,
// typechecks affected workspaces with `tsgo`, and runs Vitest on related unit tests.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkMachinesBoxGuard, lintBins } from "./lint.ts";

const ROOT = join(import.meta.dirname, "..");

function defaultBase(): string {
  if (process.argv[2]) return process.argv[2];
  for (const candidate of ["origin/main", "main"]) {
    const check = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
      cwd: ROOT,
      stdio: "ignore",
    });
    if (check.status === 0) return candidate;
  }
  return "HEAD";
}

const base = defaultBase();

function gitPaths(command: string, ...args: string[]): string[] {
  const out = execFileSync("git", [command, "-z", ...args], { cwd: ROOT, encoding: "utf8" });
  return out.split("\0").filter(Boolean);
}

// Keep Git's root-relative names for matching. A leading dash is safe after ./ on the command line.
function fileArg(file: string): string {
  return `./${file}`;
}

function runStep(label: string, args: string[]): void {
  const started = performance.now();
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) {
    if (result.error) process.stderr.write(`${result.error.message}\n`);
    process.stderr.write(`\n[check:changed] ${label} failed after ${seconds}s.\n`);
    process.exit(result.status ?? 1);
  }
  process.stdout.write(`[check:changed] ${label} passed (${seconds}s)\n`);
}

const committed = gitPaths("diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`);
const working = gitPaths("diff", "--name-only", "--diff-filter=ACMR");
const staged = gitPaths("diff", "--cached", "--name-only", "--diff-filter=ACMR");
const untracked = gitPaths("ls-files", "--others", "--exclude-standard");

const changed = [...new Set([...committed, ...working, ...staged, ...untracked])]
  .filter((file) => existsSync(join(ROOT, file)))
  .sort();

if (changed.length === 0) {
  process.stdout.write(`[check:changed] No changed files relative to ${base}.\n`);
  process.exit(0);
}

process.stdout.write(`[check:changed] Checking ${changed.length} changed files against ${base}\n`);

const lintable = changed.filter((file) => /\.(ts|tsx|js|mjs|cjs)$/.test(file));
if (lintable.length > 0) {
  runStep("oxlint", [lintBins.oxlint, ...lintable.map(fileArg)]);
  if (lintable.some((file) => file.startsWith("packages/machines/src/"))) {
    const failures = checkMachinesBoxGuard();
    if (failures.length > 0) {
      process.stderr.write(`\n[check:changed] machines-guard failed:\n${failures.join("\n")}\n`);
      process.exit(1);
    }
  }
}

runStep("oxfmt", [
  lintBins.oxfmt,
  "--check",
  "--no-error-on-unmatched-pattern",
  ...changed.map(fileArg),
]);

const tsChanged = changed.filter((file) => /\.(ts|tsx)$/.test(file));
if (tsChanged.length > 0) {
  const filters = new Set<string>();
  for (const file of tsChanged) {
    const parts = file.split("/");
    if (
      (parts[0] === "packages" || parts[0] === "apps" || parts[0] === "tools") &&
      parts.length >= 3
    ) {
      filters.add(`${parts[0]}/${parts[1]}/`);
    } else {
      filters.add("tsconfig.json");
    }
  }
  // Workspace package edits can affect downstream apps, so run the full tsgo workspace graph.
  const broad = [...filters].some((f) => f.startsWith("packages/"));
  runStep("typecheck", [join(ROOT, "tools/typecheck.ts"), ...(broad ? [] : [...filters])]);

  runStep("vitest related", [
    join(ROOT, "node_modules/vitest/vitest.mjs"),
    "related",
    "--run",
    "--passWithNoTests",
    ...tsChanged.map(fileArg),
  ]);
}
