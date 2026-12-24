// Check the test and installer jobs separately. Each step names the inputs
// it reads from disk. Follow their imports to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { WINDOWS_PATHS, WINDOWS_PACKAGE_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
};
type Job = { if?: string; "runs-on"?: string; steps: Step[] };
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
    step: "vitest run ./apps/desktop/test/update/windows-install-guard.test.ts",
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
    step: "vitest run ./packages/engine/test/held-start.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  { step: "actions/cache", uses: [] },
  { step: "require('electron')", uses: ["apps/desktop/package.json"] },
  {
    step: "vitest run apps/desktop/test/windows-secure-storage.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/tunnel-windows.test.ts",
    // As for the attachments: the walk stops at packages/, so the files it imports from test/ are named here.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/tailscale-pairing.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts"],
  },
  {
    step: "pnpm test:desktop-updates",
    uses: ["playwright.updates.config.ts", "e2e-updates", ...APP],
  },
  {
    step: "vitest run ./apps/desktop/test/windows-trial-native.test.ts",
    uses: ["vitest.config.ts"],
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

  it("#309: the install guard's step fails unless each of the guard's cases ran and passed", () => {
    const path = "apps/desktop/test/update/windows-install-guard.test.ts";
    const steps = workflow.jobs.windows!.steps.filter((step) => step.run?.includes(path));
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    const run = step.run!;
    // Each case is one entry of the file's cases, run by it.each, or one plain it().
    const source = ts.createSourceFile(
      path,
      readFileSync(join(ROOT, path), "utf8"),
      ts.ScriptTarget.Latest,
    );
    let cases = 0;
    let plain = 0;
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "cases")
        cases = (node.initializer as ts.ArrayLiteralExpression).elements.length;
      if (ts.isCallExpression(node) && node.expression.getText(source) === "it") plain++;
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(source.text).toContain("it.each(cases)(");
    const count = cases + plain;
    expect(cases).toBeGreaterThan(0);
    // A skipped case passes vitest, so the step reads its report and checks the count.
    const report = /--reporter=json --outputFile\.json="([^"]+)"/.exec(run)?.[1];
    expect(report).toBeDefined();
    expect(run).toContain(`$ran = Get-Content -Raw "${report}" | ConvertFrom-Json`);
    expect(run).toContain(
      `if ($ran.numPassedTests -ne ${count} -or $ran.numFailedTests -ne 0) {\n  throw "Expected the ${count} cases`,
    );
    expect(step).not.toHaveProperty("continue-on-error");
    expect(workflow.jobs.windows).not.toHaveProperty("continue-on-error");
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
          (step.run ?? "").match(/\S+\.test\.ts/g)?.map((f) => f.replace(/^\.\//, "")) ?? [],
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

  it("lists no path that matches nothing", () => {
    for (const path of new Set(jobs.flatMap(([, paths]) => paths)))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });

  it("#4005: runs the first window's probe once, after Electron is fetched, and fails unless every case passes", () => {
    const probeFile = "apps/desktop/test/windows-trial-native.test.ts";
    const variable = "CLAWTRATE_WINDOWS_TRIAL_NATIVE_TESTS";
    const { steps, "runs-on": runner } = workflow.jobs.windows!;
    // A GitHub-hosted image. On any other runner the probe fails its first case.
    expect(runner).toMatch(/^windows-\d{4}$/);
    const at = steps.findIndex((step) => step.run?.includes(probeFile));
    expect(at).toBeGreaterThan(
      steps.findIndex((step) => step.run?.includes("require('electron')")),
    );
    // One run in all the workflows, and no other step, job or workflow sets the variable.
    for (const file of tracked(".github/workflows/*.yml")) {
      const text = readFileSync(join(ROOT, file), "utf8");
      const times = file === ".github/workflows/ci.yml" ? 1 : 0;
      expect(text.split(probeFile).length - 1, file).toBe(times);
      expect(text.split(variable).length - 1, file).toBe(times);
    }
    const probe = steps[at]!;
    expect(probe.env).toEqual({ [variable]: "1" });
    expect(probe["timeout-minutes"]).toBe(10);
    expect(probe).not.toHaveProperty("if");
    expect(probe).not.toHaveProperty("continue-on-error");
    // The whole file, with no name filter, retry or pass on no tests, then the count its report gives.
    const [command, report, count] = probe.run!.split("\n");
    expect(command).toBe(
      `pnpm exec vitest run ./${probeFile} --reporter=verbose --reporter=json --outputFile.json="$env:RUNNER_TEMP\\first-window.json"`,
    );
    expect(report).toBe(
      `$ran = Get-Content -Raw "$env:RUNNER_TEMP\\first-window.json" | ConvertFrom-Json`,
    );
    // Each case the file declares, so one that is skipped or missing fails the step.
    const cases = readFileSync(join(ROOT, probeFile), "utf8").match(
      /\bit(?:\.\w+\([^()]*\))?\(\s*"/g,
    );
    expect(count).toBe(
      `if ($ran.numTotalTests -ne ${cases?.length} -or $ran.numPassedTests -ne ${cases?.length}) {`,
    );
  });
});
