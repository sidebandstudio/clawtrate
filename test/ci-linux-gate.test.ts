// The linux job: the update folders under Electron's own fs, and the desktop update tests on a
// virtual display. Each step names the inputs it reads from disk. Their imports are followed to
// hold LINUX_PATHS to them, and each check is held to the number of cases it must run.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINUX_PATHS, plan } from "../.github/scripts/ci-plan.ts";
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
  "working-directory"?: string;
  "timeout-minutes"?: number;
};
type Job = {
  needs?: string;
  if?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  steps: Step[];
};
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const job = workflow.jobs.linux!;
const stepText = (step: Step) => [step.name, step.uses, step.run].filter(Boolean).join("\n");
const stepWith = (text: string) => {
  const found = job.steps.filter((step) => stepText(step).includes(text));
  expect(found, text).toHaveLength(1);
  return found[0]!;
};

/** The built app, from the entries electron-vite builds for main, preload, renderer and engine utility. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/engine/utility.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

const ELECTRON = `node -e "require('electron')"`;
const SANDBOX = "chrome-sandbox";
const FOLDERS = "vitest run apps/desktop/test/update/asar-trees.test.ts";
const UPDATES = "xvfb-run -a pnpm test:desktop-updates";

/** What each step uses besides the test files its command names. A path may be a folder. */
const STEPS: { step: string; uses: string[] }[] = [
  { step: "actions/checkout", uses: [] },
  { step: "pnpm/action-setup", uses: ["package.json"] },
  { step: "actions/setup-node", uses: ["pnpm-lock.yaml"] },
  {
    step: "pnpm install --frozen-lockfile",
    uses: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/desktop/package.json"],
  },
  { step: "actions/cache", uses: [] },
  { step: ELECTRON, uses: ["apps/desktop/package.json"] },
  { step: SANDBOX, uses: ["apps/desktop/package.json"] },
  {
    step: FOLDERS,
    uses: ["vitest.config.ts", "apps/desktop/test/update/asar-trees.electron.ts"],
  },
  {
    step: UPDATES,
    uses: [
      "playwright.updates.config.ts",
      "e2e-updates",
      // The app the update tests build, with the test's own stand-ins.
      "apps/desktop/test/update/electron.config.ts",
      ...APP,
    ],
  },
];

describe("the linux job's gate", () => {
  it("#6985: runs on a GitHub-hosted Ubuntu when the changes job says so", () => {
    expect(job.needs).toBe("changes");
    expect(job.if).toBe("needs.changes.outputs.linux == 'true'");
    expect(job["runs-on"]).toMatch(/^ubuntu-\d\d\.\d\d$/);
    expect(job).not.toHaveProperty("continue-on-error");
    const starts = (file: string) =>
      ["pull_request", "merge_group", "push"].every(
        (event) => plan({ event, files: [file] }).plan.linux,
      );
    for (const file of [
      "apps/desktop/src/main/update/windows-feed.ts",
      "apps/desktop/src/main/private-update-directory.ts",
      "apps/desktop/test/update/asar-trees.test.ts",
      "e2e-updates/updates.spec.ts",
      "packages/ui/src/Updates.tsx",
    ])
      expect(starts(file), file).toBe(true);
    for (const file of ["apps/desktop/test/mac/speech-helper.test.ts", "test/windows.test.ts"])
      expect(starts(file), file).toBe(false);
  });

  it("#6985: names what each of the job's steps uses", () => {
    for (const step of job.steps) {
      const text = stepText(step);
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the linux step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) stepWith(entry.step);
  });

  it("#6985: starts for the inputs of each step", () => {
    const covered = new Set(tracked(...LINUX_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const tests = stepText(stepWith(entry.step)).match(/\S+\.test\.ts/g) ?? [];
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached([...tests, ...files]))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], "files missing from LINUX_PATHS").toEqual([]);
  });

  it("#6985: lists no path that matches nothing", () => {
    for (const path of new Set(LINUX_PATHS))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });

  it("#6985: the update folders' check needs Electron and fails unless each of its cases ran and passed", () => {
    const file = "apps/desktop/test/update/asar-trees.test.ts";
    const step = stepWith(FOLDERS);
    // Without the variable, a missing Electron skips the cases instead of failing them.
    expect(step.env).toEqual({ CLAWTRATE_ELECTRON_FS_TESTS: "1" });
    expect(job.steps.indexOf(step)).toBeGreaterThan(job.steps.indexOf(stepWith(ELECTRON)));
    // Each case the file declares, so one that is skipped or missing fails the step.
    const cases = readFileSync(join(ROOT, file), "utf8").match(/\bit(?:\.\w+\([^()]*\))?\(\s*"/g);
    expect(cases?.length).toBeGreaterThan(0);
    const report = '"$RUNNER_TEMP/asar-trees.json"';
    const run = step.run!;
    expect(run).toContain(
      `pnpm exec ${FOLDERS} --reporter=verbose --reporter=json --outputFile.json=${report}\n`,
    );
    expect(run).toContain(
      `if (ran.numTotalTests !== ${cases!.length} || ran.numPassedTests !== ${cases!.length}) {`,
    );
    expect(run).toContain(`Expected the ${cases!.length} cases`);
    expect(run.trimEnd().endsWith(`' ${report}`)).toBe(true);
    expect(step).not.toHaveProperty("continue-on-error");
  });

  it("#6985: the update tests' check runs on a virtual display and fails unless each case ran and passed", () => {
    const step = stepWith(UPDATES);
    const run = step.run!;
    const [command, ...check] = run.trimEnd().split("\n");
    // Playwright's list for the log, and its report for the count.
    expect(command).toBe(`${UPDATES} --reporter=list,json`);
    expect(step.env).toEqual({
      PLAYWRIGHT_JSON_OUTPUT_FILE: "${{ runner.temp }}/desktop-updates.json",
    });
    expect(check.at(-1)).toBe(`' "$PLAYWRIGHT_JSON_OUTPUT_FILE"`);
    // A case that didn't run, failed or passed only on a retry fails the step, and so does a count
    // other than the one its message names.
    const count =
      /stats\.expected !== (\d+) \|\| stats\.unexpected \|\| stats\.flaky \|\| stats\.skipped\)/.exec(
        run,
      )?.[1];
    expect(count).toBeDefined();
    expect(Number(count)).toBeGreaterThan(0);
    expect(run).toContain(`Expected the ${count} desktop update cases to pass on Linux.`);
    expect(job.steps.indexOf(step)).toBe(job.steps.length - 1);
    expect(step["timeout-minutes"]).toBeLessThanOrEqual(10);
    expect(step).not.toHaveProperty("continue-on-error");
  });

  it("#6985: Electron's sandbox stays on, its helper made root's and setuid before any check starts Electron", () => {
    const step = stepWith(SANDBOX);
    expect(step["working-directory"]).toBe("apps/desktop");
    expect(step.run!.trimEnd().split("\n")).toEqual([
      `helper="$(dirname "$(node -p "require('electron')")")/chrome-sandbox"`,
      `sudo chown root:root "$helper"`,
      `sudo chmod 4755 "$helper"`,
    ]);
    const at = job.steps.indexOf(step);
    expect(at).toBeGreaterThan(job.steps.indexOf(stepWith(ELECTRON)));
    expect(at).toBeLessThan(job.steps.indexOf(stepWith(FOLDERS)));
    expect(at).toBeLessThan(job.steps.indexOf(stepWith(UPDATES)));
    // No workflow turns the sandbox off, and this job leaves AppArmor's restriction on user
    // namespaces as the runner has it, so the sandbox here runs through the setuid helper.
    for (const file of tracked(".github/workflows/*.yml"))
      expect(readFileSync(join(ROOT, file), "utf8"), file).not.toMatch(
        /--no-sandbox|disable-setuid-sandbox|ELECTRON_DISABLE_SANDBOX/,
      );
    expect(JSON.stringify(job)).not.toMatch(/apparmor_restrict_unprivileged_userns/);
  });
});
