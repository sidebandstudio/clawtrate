// Check the test and installer jobs separately. Each step names the inputs
// it reads from disk. Follow their imports to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MACOS_PACKAGE_PATHS, MACOS_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { uses?: string; run?: string };
type Job = { if?: string; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const jobs = [
  ["macos", MACOS_PATHS],
  ["macos-package", MACOS_PACKAGE_PATHS],
] as const;
const macosSteps = jobs.flatMap(([name]) => workflow.jobs[name]!.steps);

/** The built app, from the entries electron-vite builds for main, preload and renderer. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

/** The packaged app's launch checks. */
const SPECS = tracked("e2e-packaged/*.spec.ts");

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
      "apps/desktop/test/mac/person-dialog.m",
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
  {
    step: "vitest run packages/engine/test/lan-certificate.test.ts",
    uses: ["vitest.config.ts"],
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
  {
    step: "pnpm check:packaged",
    uses: ["playwright.packaged.config.ts", "e2e-packaged/global-setup.ts", ...SPECS],
  },
  { step: "actions/upload-artifact", uses: [] },
];

describe("the macos job's gate", () => {
  it("runs the job when the changes job says so", () => {
    for (const [name] of jobs)
      expect(workflow.jobs[name]!.if).toBe(`needs.changes.outputs.${name} == 'true'`);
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

  it.each(jobs)("#2761: %s covers the inputs of each step", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = workflow.jobs[name]!.steps.filter((each) =>
        (each.uses ?? each.run ?? "").includes(entry.step),
      );
      if (!matching.length) continue;
      const tests = matching.flatMap((step) => (step.run ?? "").match(/\S+\.test\.ts/g) ?? []);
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

  it("lists no path that matches nothing", () => {
    for (const path of new Set(jobs.flatMap(([, paths]) => paths)))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
