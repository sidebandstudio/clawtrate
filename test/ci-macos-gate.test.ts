// The macos job in ci.yml runs on a pull request only when the pull request changes a file the
// job uses: one of the plan's MACOS_PATHS (.github/scripts/ci-plan.ts, #392). This checks that list against the job's
// steps. Each step says here what it uses, and every file it reaches through imports from there
// must be in the list. A step added to the job fails this test until it is named here.
// The import walk stops at packages/: shared code holds no macOS code, and the Linux and Windows
// jobs test it on every change.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MACOS_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { uses?: string; run?: string };
type Job = { if?: string; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const macosJobs = [workflow.jobs.macos!, workflow.jobs["macos-package"]!];
const macosSteps = macosJobs.flatMap((job) => job.steps);

/** The built app, from the entries electron-vite builds for main, preload and renderer. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

/** What each step uses besides the test files its command names. A path may be a folder. */
const STEPS: { step: string; uses: string[] }[] = [
  { step: "actions/checkout", uses: [] },
  { step: "pnpm/action-setup", uses: ["package.json"] },
  { step: "actions/setup-node", uses: ["pnpm-lock.yaml"] },
  {
    step: "pnpm install --frozen-lockfile",
    uses: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/desktop/package.json"],
  },
  {
    step: "vitest run apps/desktop/test/update/mac-inspection.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/packaging/mac", "apps/desktop/test/mac/first-app.m"],
  },
  {
    step: "vitest run apps/desktop/test/computer-link.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/desktop/packaging/mac",
      "apps/desktop/test/mac/link-channel.c",
      "apps/desktop/test/mac/link-policy.m",
      "apps/desktop/test/mac/paired-frame.m",
      "apps/desktop/test/mac/retire-host.m",
      "apps/desktop/test/mac/retire-host.ts",
      "packages/engine/src/mac/packaged.ts",
    ],
  },
  {
    step: "vitest run apps/desktop/test/mac/pmset-real.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/src/main/low-power.ts"],
  },
  {
    step: "vitest run apps/desktop/test/mac/speech-helper.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/desktop/packaging/mac",
      "apps/desktop/test/mac/fixtures/speech-session-driver.m",
    ],
  },
  {
    step: "vitest run apps/mobile/test/swift.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/mobile/config/briefs/Brief.swift",
      "apps/mobile/modules/clawtrate-layout/ios/VerticalBarInstallation.swift",
      "apps/mobile/modules/clawtrate-preview/ios/PictureBudget.swift",
      "apps/mobile/modules/clawtrate-preview/ios/ReadOnlyPDF.swift",
      "apps/mobile/test/fixtures/brief-open.swift",
      "apps/mobile/test/fixtures/brief-vector.json",
      "apps/mobile/test/fixtures/pdf-form.swift",
      "apps/mobile/test/fixtures/picture-budget.swift",
      "apps/mobile/test/fixtures/vertical-bar.swift",
    ],
  },
  { step: "actions/cache", uses: [] },
  { step: "require('electron')", uses: ["apps/desktop/package.json"] },
  {
    step: "vitest run apps/desktop/test/update/asar-trees.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/test/update/asar-trees.electron.ts"],
  },
  {
    step: "pnpm test:desktop-updates",
    uses: ["playwright.updates.config.ts", "e2e-updates", ...APP],
  },
  {
    step: "pnpm package:mac",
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
];

describe("the macos job's gate", () => {
  it("runs the job when the changes job says so", () => {
    for (const job of macosJobs) expect(job.if).toBe("needs.changes.outputs.macos == 'true'");
  });

  it("names what each of the job's steps uses", () => {
    for (const step of macosSteps) {
      const text = step.uses ?? step.run ?? "";
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the macos step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) {
      const steps = macosSteps.filter((step) => (step.uses ?? step.run ?? "").includes(entry.step));
      expect(
        steps.length,
        `"${entry.step}" names at least one step of the macos jobs`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it("lists every file the job's steps use", () => {
    const covered = new Set(tracked(...MACOS_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = macosSteps.filter((each) =>
        (each.uses ?? each.run ?? "").includes(entry.step),
      );
      const tests = matching.flatMap((step) => (step.run ?? "").match(/\S+\.test\.ts/g) ?? []);
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached([...tests, ...files]))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], "files the macos job uses that MACOS_PATHS leaves out").toEqual([]);
  });

  it("lists no path that matches nothing", () => {
    for (const path of MACOS_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
