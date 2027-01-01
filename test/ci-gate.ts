// What ci.yml's path gates are checked against: tracked files, and the files code reaches
// through its relative imports, or also through the workspace packages it imports. Shared by
// test/ci-macos-gate.test.ts and test/ci-plan.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

export const ROOT = join(import.meta.dirname, "..");

export function tracked(...pathspecs: string[]): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], { cwd: ROOT });
  return out.toString("utf8").split("\0").filter(Boolean);
}

// Git must match every path, even when another pattern covers all the same files.
export function requiredFiles(pathspecs: string[], step?: string): string[] {
  if (!pathspecs.length) return [];
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--error-unmatch", "--", ...pathspecs], {
      cwd: ROOT,
      encoding: "utf8",
    });
    return out.split("\0").filter(Boolean);
  } catch (cause) {
    if (!step) throw cause;
    throw new Error(`Could not list the inputs of "${step}"`, { cause });
  }
}

// Playwright discovers files on disk, including new specs before git add.
// Keep this list independent of the glob the shard planner uses.
export function workingSpecs(cwd: string, suite: "visual" | "e2e-engine"): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", `${suite}/*.spec.ts`],
    { cwd, encoding: "utf8" },
  );
  return out.split("\0").filter((file) => file && existsSync(join(cwd, file)));
}

/** A relative import's file: the specifier as written, or with a TypeScript extension. */
function resolveImport(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.m?js$/, "");
  return [base, `${stem}.ts`, `${stem}.tsx`, join(base, "index.ts")].find(
    (file) => existsSync(file) && statSync(file).isFile(),
  );
}

/** A workspace package's file that `@clawtrate/<name>[/<entry>]` names, by its package's exports. */
function resolvePackage(specifier: string, root: string): string | undefined {
  const match = /^@clawtrate\/([^/]+)(\/.+)?$/.exec(specifier);
  if (!match) return undefined;
  const dir = ["packages", "apps", "tools"]
    .map((base) => join(root, base, match[1]!))
    .find((each) => existsSync(join(each, "package.json")));
  if (!dir) return undefined;
  const { exports } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    exports?: Record<string, string>;
  };
  const entry = exports?.[`.${match[2] ?? ""}`];
  return typeof entry === "string" ? resolveImport(join(dir, "package.json"), entry) : undefined;
}

// The gate tests walk one checkout several times in the same isolated test file.
// Share only direct imports. Each walk still visits its own roots and reports every edge.
const relativeImports = new Map<string, string[]>();
const workspaceImports = new Map<string, string[]>();

function directImports(file: string, packages: boolean): string[] {
  const imports = packages ? workspaceImports : relativeImports;
  const known = imports.get(file);
  if (known) return known;
  const targets = readImports(file, packages ? ROOT : undefined);
  imports.set(file, targets);
  return targets;
}

/** One file's imports, without retaining results across local edits. */
export function readImports(file: string, workspaceRoot?: string): string[] {
  const targets: string[] = [];
  const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
  for (const { fileName } of importedFiles) {
    const target = fileName.startsWith(".")
      ? resolveImport(file, fileName)
      : workspaceRoot
        ? resolvePackage(fileName, workspaceRoot)
        : undefined;
    if (target) targets.push(target);
  }
  return targets;
}

/**
 * The files `entries` reach through relative imports. The walk stops at packages/: each gate
 * says why its job need not run for a change to shared code. With `packages`, it goes on into
 * them, and through `@clawtrate/...` imports too, each by its package's exports.
 */
export function reached(
  entries: string[],
  {
    packages = false,
    onImport,
  }: { packages?: boolean; onImport?: (from: string, to: string) => void } = {},
): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    // Git's paths use forward slashes on every system.
    const path = relative(ROOT, file).split(sep).join("/");
    if (seen.has(path) || (!packages && path.startsWith("packages/"))) return;
    seen.add(path);
    if (!/\.(ts|tsx|mts)$/.test(file)) return;
    for (const target of directImports(file, packages)) {
      onImport?.(path, relative(ROOT, target).split(sep).join("/"));
      visit(target);
    }
  };
  for (const entry of entries) visit(join(ROOT, entry));
  return seen;
}
