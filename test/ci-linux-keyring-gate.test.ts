// The linux-keyring job runs Electron's secure storage check on Linux. Its path list starts the job for
// what that check runs and loads: the test file, the app's modules its Electron processes load by
// path, and what those import. The stores' workspace packages are left to their own tests.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LINUX_KEYRING_PATHS, plan } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
};
type Job = { "runs-on"?: string; env?: Record<string, string>; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};

const CHECK = "apps/desktop/test/linux-secure-storage.test.ts";
const VARIABLE = "CLAWTRATE_LINUX_SAFE_STORAGE_TESTS";
/** What the check's Electron processes load from the app by path, past what Vitest imports. */
const LOADED = [
  "apps/desktop/src/main/secret-box.ts",
  "apps/desktop/src/setup/sandbox.ts",
  "apps/desktop/src/host/other-computer.ts",
  "apps/desktop/src/host/machines.ts",
  "apps/desktop/src/host/saved-view.ts",
];

const source = (file: string) =>
  ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);

/**
 * The TypeScript files a test names outside its imports: what it loads by path, in its own strings
 * and in the strings of a script it writes out for its processes.
 */
function loadedByPath(file: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteral(node) && /\.tsx?$/.test(node.text)) found.push(node.text);
    if (ts.isTemplateLiteralToken(node))
      for (const [, name] of node.text.matchAll(/"([^"\s]+\.tsx?)"/g)) found.push(name!);
    ts.forEachChild(node, visit);
  };
  visit(source(file));
  return found;
}

/** The cases a test file declares: one for each `it`, and one for each row of an `it.each` table. */
function cases(file: string): number {
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === "it") count += 1;
      // it.runIf(on)("…", …) and it.each(rows)("…", …)
      else if (
        ts.isCallExpression(callee) &&
        ts.isPropertyAccessExpression(callee.expression) &&
        ts.isIdentifier(callee.expression.expression) &&
        callee.expression.expression.text === "it"
      ) {
        let [rows] = callee.arguments;
        while (rows && (ts.isAsExpression(rows) || ts.isParenthesizedExpression(rows)))
          rows = rows.expression;
        if (callee.expression.name.text !== "each") count += 1;
        else if (rows && ts.isArrayLiteralExpression(rows)) count += rows.elements.length;
        else throw new Error(`${file}: an it.each table this check can't count`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source(file));
  return count;
}

const stepText = (step: Step) => [step.name, step.uses, step.run].filter(Boolean).join("\n");

describe("the linux-keyring job", () => {
  it("#6985: runs the keyring check once, under a display, after Electron is fetched and its sandbox helper made setuid root, and fails unless every case passes", () => {
    const job = workflow.jobs["linux-keyring"]!;
    const { steps } = job;
    // A GitHub-hosted image with Ubuntu's own packages of the programs the check starts.
    expect(job["runs-on"]).toMatch(/^ubuntu-\d{2}\.\d{2}$/);
    const at = (found: (step: Step) => boolean) => {
      const indexes = steps.flatMap((step, index) => (found(step) ? [index] : []));
      expect(indexes).toHaveLength(1);
      return indexes[0]!;
    };
    const programs = at((step) => !!step.run?.includes("apt-get install"));
    expect(steps[programs]!.run!.split(/\s+/)).toEqual(
      expect.arrayContaining(["dbus-bin", "dbus-daemon", "gnome-keyring", "xvfb"]),
    );
    const fetched = at((step) => step.run === `node -e "require('electron')"`);
    const helper = at((step) => !!step.run?.includes("chrome-sandbox"));
    // Chromium's sandbox stays on: its helper is root's and setuid, and nothing turns it off.
    expect(steps[helper]!.run).toContain(`sudo chown root:root "$helper"`);
    expect(steps[helper]!.run).toContain(`sudo chmod 4755 "$helper"`);
    for (const step of steps) {
      expect(stepText(step)).not.toContain("no-sandbox");
      expect(step.env ?? {}).not.toHaveProperty("ELECTRON_DISABLE_SANDBOX");
    }
    expect(job.env ?? {}).not.toHaveProperty("ELECTRON_DISABLE_SANDBOX");
    const check = at((step) => !!step.run?.includes(CHECK));
    expect(fetched).toBeGreaterThan(programs);
    expect(helper).toBeGreaterThan(fetched);
    expect(check).toBeGreaterThan(helper);
    // One run in all the workflows, and no other step, job or workflow sets the variable.
    for (const file of tracked(".github/workflows/*.yml")) {
      const text = readFileSync(join(ROOT, file), "utf8");
      const times = file === ".github/workflows/ci.yml" ? 1 : 0;
      expect(text.split(CHECK).length - 1, file).toBe(times);
      expect(text.split(VARIABLE).length - 1, file).toBe(times);
    }
    const step = steps[check]!;
    expect(step.env).toEqual({ [VARIABLE]: "1" });
    expect(step["timeout-minutes"]).toBe(10);
    expect(step).not.toHaveProperty("if");
    expect(step).not.toHaveProperty("continue-on-error");
    // The whole file under a display of its own, with no name filter or retry, then the count its
    // report gives: each case the file declares, so one that is skipped or missing fails the step.
    const [command, ...count] = step.run!.split("\n");
    expect(command).toBe(
      `xvfb-run -a pnpm exec vitest run ${CHECK} --reporter=verbose --reporter=json --outputFile.json="$RUNNER_TEMP/secure-storage.json"`,
    );
    const declared = cases(CHECK);
    expect(declared).toBeGreaterThan(1);
    expect(count.join("\n")).toContain(
      `if (ran.numTotalTests !== ${declared} || ran.numPassedTests !== ${declared}) {`,
    );
    expect(count.join("\n")).toContain(`' "$RUNNER_TEMP/secure-storage.json"`);
  });

  it("#6985: starts for the keyring check, the app's modules it loads by path and what they import", () => {
    // The modules the check's processes load are the ones listed here, and no others.
    expect(loadedByPath(CHECK).toSorted()).toEqual(LOADED.map((file) => basename(file)).toSorted());
    const starts = (file: string) =>
      ["pull_request", "merge_group"].every(
        (event) => plan({ event, files: [file] }).plan["linux-keyring"],
      );
    const inputs = [
      ...reached([CHECK, ...LOADED, "test/run-temp.ts"]),
      "vitest.config.ts",
      ".github/workflows/ci.yml",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "apps/desktop/package.json",
    ];
    for (const file of LOADED) expect(inputs).toContain(file);
    expect(
      inputs.filter((file) => !starts(file)),
      "A change to these doesn't start the linux-keyring job. Add them to LINUX_KEYRING_PATHS in .github/scripts/ci-plan.ts",
    ).toEqual([]);
    // What the job leaves alone: the interface, and the engine and its agents.
    for (const file of ["packages/ui/src/Shell.tsx", "packages/engine/src/run.ts"])
      expect(starts(file), file).toBe(false);
  });

  it("#6985: lists no path that matches nothing", () => {
    for (const path of LINUX_KEYRING_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
