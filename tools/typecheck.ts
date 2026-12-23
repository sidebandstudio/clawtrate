// Runs every workspace package's tsconfig check and the root `tsconfig.json` in one bounded
// parallel pool using TypeScript's native Go compiler (`tsgo`). Reading each workspace package's
// `scripts.typecheck` keeps the list in lockstep with the workspaces without duplicating which
// tsconfig files each package owns.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const TSGO = join(ROOT, "node_modules/@typescript/native-preview/bin/tsgo");
const CACHE = join(ROOT, "node_modules/.cache/tsgo");

// Packages whose `tsconfig.test.json` uses identical compilerOptions and already includes every
// file from `tsconfig.json`. Checking both runs the same program twice with no extra boundary.
const SUPERSET_REDUNDANT = new Set([
  "packages/agents/tsconfig.json",
  "packages/chat-service/tsconfig.json",
  "packages/engine/tsconfig.json",
  "packages/import/tsconfig.json",
  "packages/push-sender/tsconfig.json",
]);

// Heaviest configs first so the slowest typechecks never start at the tail of the worker pool.
const PRIORITY: Record<string, number> = {
  "packages/ui/tsconfig.test.json": 1,
  "tsconfig.json": 2,
  "apps/desktop/tsconfig.json": 3,
  "packages/engine-client/tsconfig.test.json": 4,
  "packages/ui/tsconfig.json": 5,
  "packages/core/tsconfig.json": 6,
  "apps/desktop/tsconfig.node.json": 7,
  "apps/mobile/tsconfig.node.json": 8,
  "apps/mobile/tsconfig.render.json": 9,
  "packages/engine/tsconfig.test.json": 10,
  "apps/mobile/tsconfig.json": 11,
};

export function discoverConfigs(filters: string[], root = ROOT): string[] {
  const configs: string[] = ["tsconfig.json"];
  for (const group of ["packages", "apps", "tools"]) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(groupDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: { typecheck?: string };
      };
      const script = pkg.scripts?.typecheck;
      if (!script) continue;
      for (const match of script.matchAll(/\b(?:tsc|tsgo)\s+(?:-p|--project)\s+([^\s&;]+)/g)) {
        const config = `${group}/${entry.name}/${match[1]!}`;
        if (!SUPERSET_REDUNDANT.has(config)) configs.push(config);
      }
    }
  }
  // A root test belongs to the root config. Matching the basename alone would
  // also start every package's tsconfig.json.
  const matches = (config: string, filter: string) =>
    filter === "tsconfig.json" ? config === filter : config.includes(filter);
  const unique = [...new Set(configs)].filter(
    (config) => filters.length === 0 || filters.some((filter) => matches(config, filter)),
  );
  for (const filter of filters) {
    if (!unique.some((config) => matches(config, filter))) {
      throw new Error(`No typecheck config matches ${filter}`);
    }
  }
  return unique.sort((a, b) => {
    const pa = PRIORITY[a] ?? 100;
    const pb = PRIORITY[b] ?? 100;
    return pa !== pb ? pa - pb : a.localeCompare(b);
  });
}

// Test entry points have no callers. Let TypeScript resolve includes, exclusions
// and inherited settings so the local check and the coverage guard agree.
export async function testProjects(root: string, tests: string[], filters: string[] = []) {
  const { default: ts } = await import("typescript");
  const entries = new Set(tests.map((file) => resolve(root, file)));
  const missing = new Set(entries);
  const projects = discoverConfigs(filters, root).filter((config) => {
    const path = join(root, config);
    const source = ts.readConfigFile(path, ts.sys.readFile);
    if (source.error) throw new Error(`Cannot read ${config}`);
    const project = ts.parseJsonConfigFileContent(source.config, ts.sys, dirname(path));
    if (project.errors.length) throw new Error(`Invalid project ${config}`);
    let used = false;
    for (const file of project.fileNames) {
      const name = resolve(file);
      if (entries.has(name)) {
        missing.delete(name);
        used = true;
      }
    }
    return used;
  });
  if (missing.size) {
    const files = [...missing].map((file) => relative(root, file));
    throw new Error(`No typecheck project includes ${files.join(", ")}`);
  }
  return projects;
}

function runConfig(config: string): Promise<{ config: string; code: number; output: string }> {
  return new Promise((resolve) => {
    // One build-info file per config keeps unchanged files from being checked again on the next run.
    const buildInfo = join(CACHE, `${config.replaceAll("/", "__")}.tsbuildinfo`);
    const args = ["-p", config, "--noEmit", "--incremental", "--tsBuildInfoFile", buildInfo];
    const child = spawn(process.execPath, [TSGO, ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("close", (code) => {
      resolve({
        config,
        code: code ?? 1,
        output: Buffer.concat(chunks).toString("utf8").trim(),
      });
    });
  });
}

if (import.meta.main) {
  const configs = discoverConfigs(process.argv.slice(2));
  // tsgo itself is multi-threaded internally, so capping concurrent processes avoids thrashing cores.
  const workers = Math.min(4, Math.max(2, Math.ceil(availableParallelism() / 2)));
  let next = 0;
  let failed = false;

  async function worker(): Promise<void> {
    for (;;) {
      const index = next++;
      if (index >= configs.length) return;
      const result = await runConfig(configs[index]!);
      if (result.code !== 0) {
        failed = true;
        process.stderr.write(`\n[typecheck] ${result.config} failed:\n${result.output}\n`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(workers, configs.length) }, () => worker()));
  if (failed) process.exit(1);
}
