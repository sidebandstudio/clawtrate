// Test-title guard: done means a passing automated check whose title names the behavior.
// Existing tests keep their F-NNN ids as plain names, and new tests start with their issue
// number (`#3035: ...`).
//
// Check that each test file is collected. Two rules hold for its titles:
// 1. A test file whose titles name an id (F-NNN or #NNN) may not call `skip`, `fixme`, `todo`
//    or `only` on its test or describe objects in any form.
// 2. A title that starts with ids does not repeat an id in its own prefix or leave the
//    description empty.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A check title that starts with one or more ids (F-NNN or #NNN), optionally after "on the engine: ". */
const ID_TITLE =
  /\b(?:test|it|describe)(?:\.\w+)*\(\s*([`'"])((?:on the engine: )?(?:(?:F-\d{3}|#\d+)[ ,]*)+):([^\n]*?)\1/g;

/** A title prefix that looks like an id (including malformed F-12 / #0). */
const ANY_ID_TITLE =
  /\b(?:test|it|describe)(?:\.\w+)*\(\s*([`'"])((?:on the engine: )?(?:(?:F-\d+|#\d+)[ ,]*)+):([^\n]*?)\1/g;

/** `skip`, `fixme`, `todo` or `only` on a test or describe object, as a modifier or a call. */
const SKIPPING = /\b(?:test|it|describe)(?:\.\w+)*\.(?:skip|fixme|todo|only)\b/;

/** Every line of a test file that names an id and skips, or runs only some, of its checks. */
export function skipProblems(file: string, source: string): string[] {
  ID_TITLE.lastIndex = 0;
  if (!ID_TITLE.test(source) || !SKIPPING.test(source)) return [];
  return source.split("\n").flatMap((line, index) => {
    const found = SKIPPING.exec(line);
    return found
      ? [`${file}:${index + 1}: ${found[0]} in a file whose checks name behaviour ids`]
      : [];
  });
}

/** Malformed ids, repeated ids in one title prefix, or an empty description after `:`. */
export function titleProblems(file: string, source: string): string[] {
  const problems: string[] = [];
  for (const match of source.matchAll(ANY_ID_TITLE)) {
    const prefix = match[2]!.replace(/^on the engine: /, "");
    const rest = match[3]!.trim();
    const ids = prefix.match(/F-\d+|#\d+/g) ?? [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (id.startsWith("F-") && !/^F-\d{3}$/.test(id)) {
        problems.push(`${file}: malformed id "${id}" in "${match[2]}:"`);
      } else if (id.startsWith("#") && !/^#[1-9]\d*$/.test(id)) {
        problems.push(`${file}: malformed issue id "${id}" in "${match[2]}:"`);
      }
      if (seen.has(id)) {
        problems.push(`${file}: duplicate id "${id}" in "${match[2]}:"`);
      }
      seen.add(id);
    }
    if (rest.length === 0) {
      problems.push(`${file}: empty title after "${match[2]}:"`);
    }
  }
  return problems;
}

// e2e-packaged uses OS-conditional skips. The guard's own tests contain bad examples.
const ROOTS = ["e2e-engine", "e2e-updates", "visual", "test", "packages", "apps", "tools"];
const SKIP_DIRS =
  /(?:^|\/)(?:node_modules|\.cache|dist|out|\.run|test-results|baselines|apps\/mobile\/(?:ios|android|build|\.expo))(?:\/|$)/;

export const unitTestFile = (file: string) =>
  /^(?:(?:packages|apps|tools)\/[^/]+\/)?test\/.*\.test\.ts$/.test(file);

/** Git paths use forward slashes, including on Windows. */
export function checkedTest(file: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    ROOTS.includes(file.split("/")[0]!) &&
    !SKIP_DIRS.test(file) &&
    file !== "test/parity.test.ts"
  );
}

// Prune build directories before reading them. A native build may be in progress.
function testFiles(root: string, dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIP_DIRS.test(path) ? [] : testFiles(root, path);
    return entry.isFile() && checkedTest(path) ? [path] : [];
  });
}

/** The same rules apply to edited tests locally and to the whole suite in CI. */
export function checkTitles(
  root: string,
  files = ROOTS.flatMap((dir) => testFiles(root, dir)),
): string[] {
  return files.flatMap((file) => {
    // Browser shards and the Simulator each have their own file patterns.
    if (/^(?:visual|e2e-engine)\//.test(file)) {
      if (!file.endsWith(".spec.ts"))
        return [file + ": browser shards collect only files ending in .spec.ts"];
      if (/^(?:visual|e2e-engine)\/linux\//.test(file))
        return [file + ": browser shards skip the linux/ directory"];
    } else if (file.startsWith("apps/mobile/simulator/")) {
      if (!/^apps\/mobile\/simulator\/[^/]+\.test\.ts$/.test(file))
        return [file + ": put Simulator tests directly under simulator/ and use .test.ts"];
    } else if (!unitTestFile(file) && !file.startsWith("e2e-updates/")) {
      return [file + ": put unit tests under test/ and end their names with .test.ts"];
    }
    const source = readFileSync(join(root, file), "utf8");
    return [...skipProblems(file, source), ...titleProblems(file, source)];
  });
}
