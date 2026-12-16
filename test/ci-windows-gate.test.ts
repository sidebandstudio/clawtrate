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
const windows = workflow.jobs.windows!;

/** The built app, from the entries electron-vite builds for main, preload and engine utility. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/setup/settings-parse.ts",
  "apps/desktop/src/engine/utility.ts",
  "apps/desktop/src/preload/index.ts",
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
    step: "vitest run apps/desktop/test/settings-reader.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./test/windows.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./tools/dev-gateway/test/windows-native-identity.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/update/windows-download-acl.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/windows-attachments.test.ts",
    // The engine's and agents' suites are under packages/, and are walked into the packages they
    // import; the files they import from test/ are named here too, with the run's global setup.
    // The engine and agents they run are in WINDOWS_PATHS whole; the desktop app's suites are
    // walked up to packages/.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    // Tests under packages/: the walk goes into the packages they import, and on to the helpers
    // they load from outside them. The run's own temporary folder is vitest.config.ts's
    // globalSetup, which no import names, and each test's is named here too.
    step: "vitest run ./packages/engine/test/bots/skills.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/bots/record.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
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
    expect(windows.if).toBe("needs.changes.outputs.windows == 'true'");
  });

  it("counts folder replacements before and after a move among the ten required cases", () => {
    const run = windows.steps.find((step) =>
      step.run?.includes("vitest run ./packages/engine/test/bots/record.test.ts"),
    )!.run!;
    const filter = new RegExp(/-t "([^"]+)"/.exec(run)![1]!);
    expect(
      "at start moves only the folder it checked when the one at a removed bot's id is replaced before its move",
    ).toMatch(filter);
    expect(
      "writes a moved bot's files only in the folder it checked, though another takes the new path after the check",
    ).toMatch(filter);
    expect(run).toContain("ran.numPassedTests !== 10 || ran.numFailedTests !== 0");
  });

  it("names what each of the job's steps uses", () => {
    for (const step of windows.steps) {
      const text = stepText(step);
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the windows step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) {
      const steps = windows.steps.filter((step) => stepText(step).includes(entry.step));
      expect(steps.length, `"${entry.step}" names one step of the windows job`).toBe(1);
    }
  });

  it("lists every file the job's steps use", () => {
    const covered = new Set(tracked(...WINDOWS_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const step = windows.steps.find((each) => stepText(each).includes(entry.step))!;
      const tests =
        (step.run ?? "").match(/\S+\.test\.ts/g)?.map((f) => f.replace(/^\.\//, "")) ?? [];
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      // A step's suites under packages/ are walked into the packages they import, with what the
      // step uses; its other suites, such as the desktop app's, stop at packages/.
      const inPackages = tests.filter((test) => test.startsWith("packages/"));
      const outside = tests.filter((test) => !test.startsWith("packages/"));
      const packages = inPackages.length > 0;
      for (const file of [...reached([...inPackages, ...files], { packages }), ...reached(outside)])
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
