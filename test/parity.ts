// The parity check: docs/parity.md against the checks that name its rows. A
// check names rows by starting its title, or the title of a group it is in,
// with their ids, for example `test("F-013 F-015: ...")`.
//
// A row is done on the platforms its platform cell names. A check under
// `apps/mobile/` (the iOS app's unit tests and its Simulator checks) is an iOS
// check; every other check is a desktop check. So a `both` row is `done` only
// when a desktop check and an iOS check both name it, an `iOS` row needs an iOS
// check, and `desktop done` and a `desktop` row need a desktop check.
//
// Only checks that will run count. The test runners themselves say which those
// are: Vitest collects each test file by running it, and Playwright loads each
// spec, so a check in a comment or behind code that never runs is never
// registered, and a skipped, fixme or todo check is listed as such and left out.
//
// A check can still skip itself from inside its body, which no listing shows.
// So a plain source rule comes on top: a test file that names a row in a title
// may not call `skip`, `fixme`, `todo` or `only` on its test or describe
// objects in any form. If a check cannot run somewhere, its row is not done.

import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { tempDir } from "./temp-dir.ts";

const execFileAsync = promisify(execFile);

export const STATUSES = ["todo", "done", "desktop done", "gap", "retired"] as const;

/** A row as the checks read it. `target` is the target cell, which a retired row's evidence is in. */
export type ParityRow = { id: string; platform: string; status: string; target?: string };

/**
 * A retired row's target cell: the pull request that removed the behaviour, what went away, and
 * either the live row that carries it now or a product decision that it has none.
 */
const RETIRED =
  /^retired: removed in #([1-9]\d*); (.*?); (?:successor (F-\d{3})|no successor, decided by (lead|product desk) on (\d{4}-\d{2}-\d{2}))$/;

/** A check that will run, as the titles from its outermost group down to the test. */
export type CheckPath = string[];

/** The rows of the table: every line that starts with "| F-". */
export function parseTable(markdown: string): ParityRow[] {
  return markdown
    .split("\n")
    .filter((line) => /^\| F-\d{3} \|/.test(line))
    .map((line) => {
      // A pipe inside a cell is written \|, so the cells are split only at unescaped pipes. A row
      // starts and ends with a pipe, so the first and last cells are empty.
      const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
      return { id: cells[1]!, platform: cells[3]!, status: cells.at(-2)!, target: cells[5]! };
    });
}

/** Whether a test file is one of the iOS app's checks. */
export function isIosCheck(file: string): boolean {
  return /(^|[\\/])apps[\\/]mobile[\\/]/.test(file);
}

/**
 * The checks in `vitest list --json --staticParse=false` output. Vitest leaves out skipped and todo
 * tests. `keep` chooses by test file, for the desktop's checks or the iOS app's.
 */
export function vitestChecks(
  json: string,
  keep: (file: string) => boolean = () => true,
): CheckPath[] {
  return (JSON.parse(json) as { name: string; file?: string }[])
    .filter((test) => keep(test.file ?? ""))
    .map((test) => test.name.split(" > "));
}

type PlaywrightSuite = {
  title: string;
  specs?: { title: string; tests: { expectedStatus: string }[] }[];
  suites?: PlaywrightSuite[];
};

/** The checks in `playwright test --list --reporter=json` output that are expected to pass. */
export function playwrightChecks(json: string): CheckPath[] {
  const checks: CheckPath[] = [];
  const walk = (suite: PlaywrightSuite, path: string[]) => {
    for (const spec of suite.specs ?? []) {
      if (spec.tests.some((test) => test.expectedStatus === "passed")) {
        checks.push([...path, spec.title]);
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  };
  // The outermost suite is the file; its title is a path, not a check title.
  for (const file of (JSON.parse(json) as { suites: PlaywrightSuite[] }).suites) walk(file, []);
  return checks;
}

/** The ids at the start of each title in each check's path, or right after a leading "on the engine: ". */
export function checkIds(checks: CheckPath[]): string[] {
  const ids: string[] = [];
  for (const path of checks) {
    for (const title of path) {
      const lead = /^(?:on the engine: )?((?:F-\d{3}[ ,]*)+):/.exec(title);
      if (lead) ids.push(...lead[1]!.match(/F-\d{3}/g)!);
    }
  }
  return ids;
}

/** Run a runner's listing from `root`'s packages in `cwd`, outside the Vitest worker this is called from. */
async function list(root: string, cwd: string, bin: string, args: string[]): Promise<string> {
  // Collecting runs each file's top level and `describe` bodies but never its `afterAll`,
  // so a folder made there would stay behind (#866). This one is removed with the caller's.
  const tmp = tempDir("clawtrate-list-");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST"))),
    // A Mac runs only the macOS set of screenshot tests; the listing needs every check.
    CLAWTRATE_VISUAL_ALL_SPECS: "1",
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
  };
  const { stdout } = await execFileAsync(join(root, "node_modules/.bin", bin), args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

const ROW_ID = /F-\d{3}/;
const LOCAL_IMPORT = /(?:from\s+|import\s*\(\s*)["'](\.[^"']+)["']/g;

/**
 * `.test.ts` files under `dir` that mention a row id directly or reach one through local imports.
 * Passing only these to `vitest list --staticParse=false` skips hundreds of files that cannot
 * register a parity row while still executing every candidate through Vitest's real collector.
 */
function parityVitestFiles(root: string, dir: string): string[] {
  const memo = new Map<string, boolean>();
  const mentionsRow = (file: string, seen: Set<string>): boolean => {
    const cached = memo.get(file);
    if (cached !== undefined) return cached;
    if (seen.has(file)) return false;
    seen.add(file);
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      return false;
    }
    if (ROW_ID.test(source)) {
      memo.set(file, true);
      return true;
    }
    for (const [, spec] of source.matchAll(LOCAL_IMPORT)) {
      const base = join(dirname(file), spec!);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
        if (mentionsRow(candidate, seen)) {
          memo.set(file, true);
          return true;
        }
      }
    }
    memo.set(file, false);
    return false;
  };
  const simulatorDir = join(root, "apps", "mobile", "simulator");
  return testFiles(dir)
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => dir !== root || !file.startsWith(simulatorDir))
    .filter((file) => mentionsRow(file, new Set()))
    .map((file) => relative(dir, file));
}

/** Raw JSON from Vitest's listing in `dir`, so one run can be split by file without re-collecting. */
export async function listVitestJson(root: string, dir = root): Promise<string> {
  const files = parityVitestFiles(root, dir);
  if (files.length === 0) return "[]";
  return list(root, dir, "vitest", [
    "list",
    "--json",
    "--staticParse=false",
    "--root",
    dir,
    ...files,
  ]);
}

/** The checks Vitest will run in `dir`, with the config found there; `keep` chooses by test file. */
export async function listVitest(
  root: string,
  dir = root,
  keep: (file: string) => boolean = () => true,
): Promise<CheckPath[]> {
  return vitestChecks(await listVitestJson(root, dir), keep);
}

/** The checks Playwright will run for a config. */
export async function listPlaywright(root: string, config: string): Promise<CheckPath[]> {
  return playwrightChecks(
    await list(root, root, "playwright", ["test", "--list", "--reporter=json", "-c", config]),
  );
}

/** A check title that starts with a row id, or with "on the engine: " and a row id. */
const PARITY_TITLE =
  /\b(?:test|it|describe)(?:\.\w+)*\(\s*[`'"](?:on the engine: )?(?:F-\d{3}[ ,]*)+:/;
/** `skip`, `fixme`, `todo` or `only` on a test or describe object, as a modifier or a call. */
const SKIPPING = /\b(?:test|it|describe)(?:\.\w+)*\.(?:skip|fixme|todo|only)\b/;

/** Every line of a test file that names a row and skips, or runs only some, of its checks. */
export function skipProblems(file: string, source: string): string[] {
  if (!PARITY_TITLE.test(source)) return [];
  return source.split("\n").flatMap((line, index) => {
    const found = SKIPPING.exec(line);
    return found
      ? [`${file}:${index + 1}: ${found[0]} in a file whose checks name parity rows`]
      : [];
  });
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".cache",
  "dist",
  "out",
  ".run",
  "test-results",
  "baselines",
]);

/**
 * Folders a build writes, which hold no test of ours: the iOS app's native
 * project (`expo prebuild`, with its Pods) and its build output. A build can be
 * writing them while the walk runs.
 */
const GENERATED = /(^|[\\/])apps[\\/]mobile[\\/](ios|android|build|\.expo)$/;

/** The test files under `dir`: every `*.test.ts` and `*.spec.ts`. */
export function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (GENERATED.test(path)) return [];
    if (entry.isDirectory()) return testFiles(path);
    return entry.isFile() && /\.(test|spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Everything wrong with the table and the checks that name it: `desktop` are
 * the ids the desktop's checks name, `ios` those the iOS app's checks name.
 */
export function parityProblems(
  rows: ParityRow[],
  desktop: Set<string>,
  ios: Set<string> = new Set(),
): string[] {
  const problems: string[] = [];
  const ids = new Set(rows.map((row) => row.id));
  for (const row of rows) {
    if (!(STATUSES as readonly string[]).includes(row.status)) {
      problems.push(`${row.id}: unknown status "${row.status}"`);
    }
    if (row.status === "desktop done" && row.platform !== "both") {
      problems.push(`${row.id}: "desktop done" is only for rows whose platform is both`);
    }
    if (row.status === "retired") {
      problems.push(...retiredProblems(row, rows, desktop, ios));
      continue;
    }
    if (row.status !== "done" && row.status !== "desktop done") continue;
    if (!desktop.has(row.id) && !ios.has(row.id)) {
      problems.push(`${row.id}: marked ${row.status}, but no check that runs names it`);
      continue;
    }
    const needsDesktop = row.status === "desktop done" || row.platform !== "iOS";
    const needsIos = row.status === "done" && row.platform !== "desktop";
    if (needsDesktop && !desktop.has(row.id))
      problems.push(`${row.id}: marked ${row.status}, but no desktop check names it`);
    if (needsIos && !ios.has(row.id))
      problems.push(`${row.id}: marked ${row.status}, but no iOS check names it`);
  }
  for (const id of new Set([...desktop, ...ios]))
    if (!ids.has(id)) problems.push(`${id}: a check names it, but the table has no such row`);
  return problems;
}

/** A date that is real, written as YYYY-MM-DD. */
function isIsoDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/**
 * What is wrong with a retired row. Its target cell must name the pull request that removed the
 * behaviour and what went away, then either a successor row that is not retired and has a check
 * that runs on each platform the retired row covered, or a dated product decision that it has none.
 */
function retiredProblems(
  row: ParityRow,
  rows: ParityRow[],
  desktop: Set<string>,
  ios: Set<string>,
): string[] {
  const found = RETIRED.exec(row.target ?? "");
  if (!found)
    return [
      `${row.id}: retired, but its target is not "retired: removed in #N; what went away; successor F-NNN" or "…; no successor, decided by lead or product desk on YYYY-MM-DD"`,
    ];
  const [, , what, successor, , decided] = found;
  const problems: string[] = [];
  if (what!.trim().length === 0)
    problems.push(`${row.id}: retired, but says nothing of what went away`);
  if (decided !== undefined) {
    if (!isIsoDate(decided))
      problems.push(`${row.id}: retired, but "${decided}" is not a real date`);
    return problems;
  }
  if (successor === row.id)
    return [...problems, `${row.id}: retired, but names itself as its successor`];
  const next = rows.find((each) => each.id === successor);
  if (!next)
    return [...problems, `${row.id}: retired, but its successor ${successor} is not a row`];
  if (next.status === "retired")
    return [...problems, `${row.id}: retired, but its successor ${successor} is retired too`];
  if (next.status !== "done" && next.status !== "desktop done")
    return [
      ...problems,
      `${row.id}: retired, but its successor ${successor} has no check (${next.status})`,
    ];
  const coversDesktop = (platform: string) => platform === "desktop" || platform === "both";
  const coversIos = (platform: string) => platform === "iOS" || platform === "both";
  if (coversDesktop(row.platform) && (!coversDesktop(next.platform) || !desktop.has(successor!)))
    problems.push(`${row.id}: retired, but its successor ${successor} has no desktop check`);
  if (coversIos(row.platform) && (!coversIos(next.platform) || !ios.has(successor!)))
    problems.push(`${row.id}: retired, but its successor ${successor} has no iOS check`);
  return problems;
}
