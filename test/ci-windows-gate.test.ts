// Check the test and installer jobs separately. Each step names the inputs
// it reads from disk. Follow their imports to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { plan, WINDOWS_PATHS, WINDOWS_PACKAGE_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, string> };
type Job = { if?: string; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const jobs = [
  ["windows", WINDOWS_PATHS],
  ["windows-package", WINDOWS_PACKAGE_PATHS],
] as const;
const windowsSteps = jobs.flatMap(([name]) => workflow.jobs[name]!.steps);

/** The built app, from the entries electron-vite builds for main, preload, renderer and engine utility. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/engine/utility.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

function stepText(step: Step): string {
  return [step.name, step.uses, step.with?.name, step.run].filter(Boolean).join("\n");
}

/** The cases a test file declares: each `it(...)`, and each row of an `it.each([...])(...)`. */
function casesIn(file: string): number {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
  );
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const { expression: called } = node;
      if (ts.isIdentifier(called) && called.text === "it") count += 1;
      if (ts.isCallExpression(called) && called.expression.getText(source) === "it.each") {
        // The table, through an `as const` or parentheses around it.
        let table = called.arguments[0]!;
        while (ts.isAsExpression(table) || ts.isParenthesizedExpression(table))
          table = table.expression;
        if (ts.isArrayLiteralExpression(table)) count += table.elements.length;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

const STEPS: { step: string; uses: string[] }[] = [
  { step: "git config --global core.autocrlf false", uses: [] },
  { step: "actions/checkout", uses: [] },
  { step: "pnpm/action-setup", uses: ["package.json"] },
  { step: "actions/setup-node", uses: ["pnpm-lock.yaml"] },
  {
    step: "pnpm install --frozen-lockfile",
    uses: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/desktop/package.json"],
  },
  {
    step: "vitest run ./test/windows.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/update/windows-download-acl.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/windows-attachments.test.ts",
    // The walk stops at packages/, where the engine's and agents' suites are, so the files they
    // import from test/ are named here, with the run's global setup. The engine and agents they run
    // are in WINDOWS_PATHS whole; the desktop app's suites are walked.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/windows-upgrade-recovery.test.ts",
    // As above: the engine's suite and the files it imports from test/.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  { step: "actions/cache", uses: [] },
  { step: "require('electron')", uses: ["apps/desktop/package.json"] },
  {
    step: "vitest run apps/desktop/test/windows-secure-storage.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "pnpm test:desktop-updates",
    uses: ["playwright.updates.config.ts", "e2e-updates", ...APP],
  },
  {
    step: "pnpm package:win",
    uses: [
      ...APP,
      "apps/desktop/packaging",
      "apps/desktop/resources",
      "assets/brand/logo.png",
      "assets/brand/generated.json",
      // The engine it bundles, and the packages the engine runs.
      "packages/engine",
      "packages/agents",
      "packages/import",
      "packages/machines",
    ],
  },
  { step: "windows-installer", uses: [] },
  { step: "Install for the current user, silently", uses: [] },
  {
    step: "Check the Start menu shortcut opens the installed app",
    uses: ["apps/desktop/src/main/identity.ts"],
  },
  {
    step: "pnpm check:packaged",
    uses: ["playwright.packaged.config.ts", "e2e-packaged"],
  },
  { step: "Uninstall silently and check nothing", uses: [] },
  { step: "packaged-results", uses: [] },
];

describe("the windows job's gate", () => {
  it("runs the job when the changes job says so", () => {
    for (const [name] of jobs)
      expect(workflow.jobs[name]!.if).toBe(`needs.changes.outputs.${name} == 'true'`);
  });

  it("names what each of the job's steps uses", () => {
    for (const step of windowsSteps) {
      const text = stepText(step);
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the windows step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) {
      const steps = windowsSteps.filter((step) => stepText(step).includes(entry.step));
      expect(
        steps.length,
        `"${entry.step}" names at least one step of the windows jobs`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(jobs)("#2761: %s covers the inputs of each step", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = workflow.jobs[name]!.steps.filter((each) =>
        stepText(each).includes(entry.step),
      );
      if (!matching.length) continue;
      const tests = matching.flatMap(
        (step) =>
          (step.run ?? "").match(/[\w./-]+\.test\.ts/g)?.map((f) => f.replace(/^\.\//, "")) ?? [],
      );
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached([...tests, ...files]))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], `files missing from ${name}`).toEqual([]);
  });

  it.each(jobs)("#2761: %s covers shared core and ui files with a win32 branch", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const shared = tracked(
      "packages/core/src/**/*.ts",
      "packages/ui/src/**/*.ts",
      "packages/ui/src/**/*.tsx",
    );
    const missing = shared.filter(
      (file) => /\bwin32\b/.test(readFileSync(join(ROOT, file), "utf8")) && !covered.has(file),
    );
    expect(missing, `shared core/ui source files mentioning win32 left out of ${name}`).toEqual([]);
  });

  it("#312: runs each check of a start that migrates an older record whole, and fails unless every case of each passes", () => {
    const step = workflow.jobs.windows!.steps.find((each) =>
      each.run?.includes("windows-upgrade-recovery.test.ts"),
    )!;
    expect(step).not.toHaveProperty("if");
    expect(step).not.toHaveProperty("continue-on-error");
    const [command, report] = step.run!.split("\n");
    const files = [...command!.matchAll(/ \.\/(\S+\.test\.ts)/g)].map(([, file]) => file!);
    expect(command).toBe(
      `pnpm exec vitest run ${files.map((file) => `./${file}`).join(" ")} --maxWorkers=1 --reporter=verbose --reporter=json --outputFile.json="$env:RUNNER_TEMP\\upgrade-recovery.json"`,
    );
    expect(report).toBe(
      `$ran = Get-Content -Raw "$env:RUNNER_TEMP\\upgrade-recovery.json" | ConvertFrom-Json`,
    );
    // The report's cases for each file the run names, and no other: each file's count is every
    // case it declares, so one skipped, filtered out or missing fails the step.
    const counts = Object.fromEntries(
      [...step.run!.matchAll(/^ +"(\S+\.test\.ts)" = (\d+|\$null)$/gm)].map(([, file, count]) => [
        file!,
        count === "$null" ? undefined : Number(count),
      ]),
    );
    expect(Object.keys(counts)).toEqual(files);
    expect(counts).toEqual({
      "packages/engine/test/windows-upgrade-recovery.test.ts": 4,
      "packages/engine/test/windows-older-records.test.ts": 4,
      "packages/engine/test/migrating-start-flush.test.ts": 4,
      "packages/engine/test/record-copy.test.ts": 34,
      "packages/engine/test/migration-across-versions.test.ts": 3,
    });
    for (const [file, count] of Object.entries(counts)) expect(casesIn(file), file).toBe(count);
    // Each file found once, run whole, with at least one case and every case passed.
    expect(step.run).toContain(
      `if ($found.Count -ne 1 -or $found[0].status -ne "passed" -or $all.Count -eq 0 -or $passed.Count -ne $all.Count -or ($null -ne $cases[$file] -and $all.Count -ne $cases[$file])) {`,
    );
    // A change to any of them, or to the fixture the older records' check reads, runs the job.
    for (const file of [...files, "packages/engine/test/fixtures/waited-handoff-74.json"])
      expect(plan({ event: "pull_request", files: [file] }).plan.windows, file).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of new Set(jobs.flatMap(([, paths]) => paths)))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
