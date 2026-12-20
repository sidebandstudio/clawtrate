// The windows job in ci.yml runs on a pull request only when the pull request changes a file the
// job uses: one of the plan's WINDOWS_PATHS (.github/scripts/ci-plan.ts). This checks that list
// against the job's steps, mirroring test/ci-macos-gate.test.ts. Each step says here what it uses,
// and every file it reaches through imports outside shared packages/ must be in the list, along
// with every shared core/ui source file that checks process.platform === "win32".
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOWS_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, string> };
type Job = { if?: string; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const windowsJobs = [workflow.jobs.windows!, workflow.jobs["windows-package"]!];
const windowsSteps = windowsJobs.flatMap((job) => job.steps);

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

/** Vitest files appear both as command arguments and as quoted keys in the case counts. */
function testFiles(step: Step): string[] {
  return (step.run?.match(/[\w./-]+\.test\.ts/g) ?? []).map((file) => file.replace(/^\.\//, ""));
}

const PROCESS_STEP = "startup-processes.json";
const STEPS: { step: string; uses: string[]; packages?: boolean }[] = [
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
    step: PROCESS_STEP,
    packages: true,
    // Follow the suites through their packages too. The children and recordings are opened by
    // path, so the import walk needs them as starting points.
    uses: [
      "vitest.config.ts",
      "test/run-temp.ts",
      "packages/engine/test/start-child.ts",
      "packages/agents/test/codex/fake-codex.mjs",
      "packages/agents/test/codex/outlived.mjs",
      "packages/agents/test/acp/fake-acp.mjs",
      "packages/agents/test/recordings/*/codex_transcript.ndjson",
    ],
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
    for (const job of windowsJobs) expect(job.if).toBe("needs.changes.outputs.windows == 'true'");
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

  it("#2110: Windows checks each startup and stand-in agent file in full after attachments", () => {
    const steps = workflow.jobs.windows!.steps;
    const attachments = steps.findIndex((step) =>
      step.run?.includes("windows-attachments.test.ts"),
    );
    expect(attachments).toBeGreaterThanOrEqual(0);
    const step = steps[attachments + 1]!;
    const run = step.run!;
    expect(run).toContain(PROCESS_STEP);
    expect(testFiles(step).sort()).toEqual([
      "packages/agents/test/acp/binding.test.ts",
      "packages/agents/test/codex/adapter.test.ts",
      "packages/agents/test/codex/process.test.ts",
      "packages/agents/test/stop.test.ts",
      "packages/engine/test/start.test.ts",
    ]);
    expect(run).toContain("$files = @($expected.Keys)");
    expect(run).toContain("node node_modules/vitest/vitest.mjs run @files --maxWorkers=1");
    expect(run).not.toMatch(/\s(-t|--testNamePattern)\b/);
    expect(run).toContain("--reporter=json");
    expect(run).toContain("if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }");
    expect(run).toContain("$result[0].status -ne 'passed'");
    expect(run).toContain("$_.status -eq 'passed'");
    expect(run).toContain("$cases.Count -ne $expected[$file]");
    expect(run).toContain("$passed -ne $expected[$file]");
  });

  it("lists every file the job's steps use", () => {
    const covered = new Set(tracked(...WINDOWS_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = windowsSteps.filter((each) => stepText(each).includes(entry.step));
      const tests = matching.flatMap(testFiles);
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached([...tests, ...files], { packages: entry.packages ?? false }))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], "files the windows job uses that WINDOWS_PATHS leaves out").toEqual([]);
  });

  it("covers every shared core and ui source file with a win32 branch", () => {
    const covered = new Set(tracked(...WINDOWS_PATHS.map((path) => `:(glob)${path}`)));
    const shared = tracked(
      "packages/core/src/**/*.ts",
      "packages/ui/src/**/*.ts",
      "packages/ui/src/**/*.tsx",
    );
    const missing = shared.filter(
      (file) => /\bwin32\b/.test(readFileSync(join(ROOT, file), "utf8")) && !covered.has(file),
    );
    expect(
      missing,
      "shared core/ui source files mentioning win32 left out of WINDOWS_PATHS",
    ).toEqual([]);
  });

  it("lists no path that matches nothing", () => {
    for (const path of WINDOWS_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
