// The windows job in ci.yml runs on a pull request only when the pull request changes a file the
// job uses: one of the plan's WINDOWS_PATHS (.github/scripts/ci-plan.ts). This checks that list
// against the job's steps, mirroring test/ci-macos-gate.test.ts. Each step says here what it uses,
// and every file it reaches through imports outside shared packages/ must be in the list, along
// with every shared core/ui source file that checks process.platform === "win32".
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plan, WINDOWS_PATHS } from "../.github/scripts/ci-plan.ts";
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

  it("#2112: Windows requires every selected attachment and the whole file worker suite to pass", () => {
    const run = workflow.jobs.windows!.steps.find((step) =>
      step.run?.includes("windows-attachments.test.ts"),
    )!.run!;
    expect(run.match(/\S+\.test\.ts/g)).toEqual([
      "./packages/engine/test/windows-attachments.test.ts",
      "./packages/agents/test/windows-attachments.test.ts",
      "./packages/engine/test/files.test.ts",
      "./apps/desktop/test/engine-utility.test.ts",
      "./apps/desktop/test/engine-process.test.ts",
      "./packages/engine/test/windows-files.test.ts",
    ]);
    const commands = run.split("\n").filter((line) => line.startsWith("pnpm exec vitest run "));
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain('-t "$attachments|$unfinished"');
    expect(commands[1]).toContain("vitest run ./packages/engine/test/windows-files.test.ts");
    expect(commands[1]).not.toMatch(/\s(-t|--testNamePattern)\b/);
    for (const command of commands) expect(command).toContain("--reporter=json");
    expect(run.match(/if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}/g)).toHaveLength(2);
    expect(run).toContain("$unfinished = 'unfinished attachments on Windows'");
    expect(run).toContain("$_.fullName -cmatch $attachments }) 20 'attachments'");
    expect(run).toContain("$_.ancestorTitles -ccontains $unfinished }) 62 $unfinished");
    expect(run).toContain("Assert-Passed $workers.testResults.assertionResults 23 ");
    expect(run).toContain("$_.status -eq 'passed'");
    expect(run).toContain("$cases.Count -ne $expected -or $passed -ne $expected");
  });

  it("#2112: each upload and file worker change selects Windows on its own", () => {
    for (const file of [
      "packages/engine/src/tools/files.ts",
      "packages/engine/src/tools/uploads.ts",
      "packages/engine/src/tools/windows-files.ts",
      "packages/engine/src/tools/windows-uploads.ts",
      "packages/engine/test/windows-attachments.test.ts",
      "packages/engine/test/windows-files.test.ts",
    ]) {
      expect(plan({ event: "pull_request", files: [file] }).plan.windows, file).toBe(true);
    }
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

  it("lists every file the job's steps use", () => {
    const covered = new Set(tracked(...WINDOWS_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = windowsSteps.filter((each) => stepText(each).includes(entry.step));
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
