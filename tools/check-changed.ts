// Check the branch and working tree together. A local repeat can reuse the last
// passing check. CI and --fresh always run the tools themselves.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

function defaultBase(cwd: string): string {
  for (const ref of ["origin/main", "main"]) {
    const check = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd,
      stdio: "ignore",
    });
    if (check.status === 0) return ref;
  }
  return "HEAD";
}

const typed = (file: string) => /\.[cm]?tsx?$/.test(file);
const projectConfig = (file: string) =>
  /^(?:pnpm-(?:workspace|lock)\.yaml|\.npmrc|vitest\.config\.ts)$/.test(file) ||
  /^(?:(?:apps|tools|packages)\/[^/]+\/)?(?:package|tsconfig(?:\.[^/]+)?)\.json$/.test(file);
const testFile = (file: string) =>
  /^(?:(?:packages|apps|tools)\/[^/]+\/)?test\/.*\.test\.ts$/.test(file);

/** A rename touches both paths. Read Git's NUL-delimited names, including spaces and non-ASCII. */
function changes(cwd: string, ref: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const base = git("merge-base", "--", ref, "HEAD").trim();
  const diff = (...args: string[]) =>
    git("diff", "--name-only", "--no-renames", "-z", ...args, "--");
  // Some repository checks use git ls-files. Staging a new file or a deletion
  // changes what those checks see even when the working tree stays the same.
  const staged = diff("--cached");
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  const paths = new Set(
    [diff(base, "HEAD"), staged, diff(), untracked].join("").split("\0").filter(Boolean),
  );
  const files: string[] = [];
  const deleted: string[] = [];
  for (const file of [...paths].sort()) {
    const stat = lstatSync(join(cwd, file), { throwIfNoEntry: false });
    (stat && !stat.isDirectory() ? files : deleted).push(file);
  }
  return { base, files, deleted, staged, untracked };
}

type Changes = ReturnType<typeof changes>;

/** The merge base identifies untouched files. The first digest covers the complete
 * path list, source bytes, install and runtime. Separate digests for test entries in
 * that same order let us rerun just those whose contents changed. */
function fingerprint(cwd: string, inputs: Changes): string | undefined {
  if (process.env.CI || process.env.CLAWTRATE_TEST_EXCLUDE || process.env.CLAWTRATE_REAL_AGENTS)
    return;
  const env = Object.keys(process.env)
    .filter((name) => /^(?:CLAWTRATE_|VITEST_|NODE_|TSGO_|PATH$|LANG$|LC_|TZ$)/.test(name))
    .sort()
    .map((name) => [name, process.env[name]]);
  const runtime = [cwd, process.version, process.platform, process.arch, env];
  const common = createHash("sha256").update(JSON.stringify([runtime, inputs]));
  const tests: string[] = [];
  try {
    for (const file of [
      ...inputs.files,
      "node_modules/.modules.yaml",
      "node_modules/.pnpm/lock.yaml",
    ]) {
      const path = join(cwd, file);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return;
      const hash = testFile(file) ? createHash("sha256") : common;
      const data = readFileSync(path);
      hash.update(`\0${stat.mode}:${data.length}\0`).update(data);
      if (hash !== common) tests.push(hash.digest("hex"));
    }
    return [common.digest("hex"), ...tests].join("\n");
  } catch {
    return;
  }
}

/** Undefined means run the normal plan. An empty list is an exact repeat. */
function changedTests(cache: string, key: string, files: string[]): string[] | undefined {
  try {
    const [before, ...prior] = readFileSync(cache, "utf8").split("\n");
    const [after, ...current] = key.split("\n");
    if (before !== after || prior.length !== current.length) return;
    return files.filter(testFile).filter((_, i) => prior[i] !== current[i]);
  } catch {
    return;
  }
}

function remember(cache: string, key: string): void {
  const temp = `${cache}.${process.pid}`;
  try {
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(temp, key, { flag: "wx" });
    renameSync(temp, cache);
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      /* Best effort in a read-only install. */
    }
    console.warn("[check:changed] Could not save the result. The next check will run again.");
  }
}

function step(cwd: string, label: string, script: string, args: string[]): void {
  const started = performance.now();
  const result = spawnSync(process.execPath, [join(cwd, script), ...args], {
    cwd,
    stdio: "inherit",
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) {
    console.error(
      `[check:changed] ${label} failed after ${seconds}s.`,
      result.error?.message ?? "",
    );
    process.exit(result.status ?? 1);
  }
  console.log(`[check:changed] ${label} passed (${seconds}s)`);
}

type Runner = (name: string, script: string, args: string[]) => void;

async function check(cwd: string, { files, deleted }: Changes, run: Runner) {
  const lintable = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  const paths = (list: string[]) => list.map((file) => `./${file}`);
  if (lintable.length) run("oxlint", "node_modules/oxlint/bin/oxlint", paths(lintable));
  if ([...files, ...deleted].some((file) => file.startsWith("packages/machines/src/"))) {
    const { checkMachinesBoxGuard } = await import("./lint.ts");
    const failures = checkMachinesBoxGuard(join(cwd, "packages/machines/src"));
    if (failures.length) throw new Error(failures.join("\n"));
  }
  if (files.length)
    run("oxfmt", "node_modules/oxfmt/bin/oxfmt", [
      "--check",
      "--no-error-on-unmatched-pattern",
      ...paths(files),
    ]);

  const sources = files.filter(typed);
  // There is no import graph to follow for a deleted module. Project and
  // dependency settings can also change checks anywhere in the graph.
  const all = deleted.some(typed) || [...files, ...deleted].some(projectConfig);
  if (!sources.length && !all) return;
  const filters = new Set(
    sources.map((file) => file.match(/^(?:packages|apps|tools)\/[^/]+\//)?.[0] ?? "tsconfig.json"),
  );
  // Test entry points have no downstream consumers. Shared library changes can
  // affect every workspace, so keep checking the full graph in that case.
  const broad = all || sources.some((file) => file.startsWith("packages/") && !testFile(file));
  run("typecheck", "tools/typecheck.ts", broad ? [] : [...filters]);

  const args = all
    ? ["run"]
    : sources.every(testFile)
      ? ["run", ...paths(sources)]
      : ["related", "--run", "--passWithNoTests", ...paths(sources)];
  run("vitest", "node_modules/vitest/vitest.mjs", args);
}

export async function checkChanged(
  cwd: string,
  args: string[],
  run: Runner = step.bind(null, cwd),
) {
  const cache = join(cwd, "node_modules/.cache/check-changed");
  const refs = args.filter((arg) => arg !== "--fresh");
  if (refs.length > 1) throw new Error("Usage: pnpm check:changed [base] [--fresh]");
  const ref = refs[0] ?? defaultBase(cwd);
  const inputs = changes(cwd, ref);
  const count = inputs.files.length + inputs.deleted.length;
  if (!count) {
    console.log(`[check:changed] No changes relative to ${ref}.`);
    return;
  }
  const key = fingerprint(cwd, inputs);
  const tests = key ? changedTests(cache, key, inputs.files) : undefined;
  const fresh = args.includes("--fresh");
  if (fresh && tests) rmSync(cache, { force: true });
  if (!fresh && tests?.length === 0) {
    console.log(
      `[check:changed] Reusing the last pass for ${count} unchanged inputs. Use --fresh to rerun.`,
    );
    return;
  }
  if (!fresh && tests) {
    console.log(
      `[check:changed] Rechecking ${tests.length} edited test files since the last pass.`,
    );
    await check(cwd, { ...inputs, files: tests, deleted: [] }, run);
  } else {
    console.log(`[check:changed] Checking ${count} changed paths against ${ref}`);
    await check(cwd, inputs, run);
  }
  if (!key) return;
  if (fingerprint(cwd, changes(cwd, ref)) !== key) {
    throw new Error("Inputs changed during the check. Run again to check the latest edits.");
  }
  remember(cache, key);
}

if (import.meta.main) await checkChanged(ROOT, process.argv.slice(2));
