// The linux-launch job's gate. Each step names the inputs it reads from disk. Follow their imports
// to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINUX_LAUNCH_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { name?: string; uses?: string; run?: string };
type Job = { if?: string; needs?: string | string[]; "runs-on"?: string; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const job = workflow.jobs["linux-launch"]!;
const text = (step: Step) => step.uses ?? step.run ?? "";

/** The built app, from the entries electron-vite builds for main, preload, renderer and engine utility. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/engine/utility.ts",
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
  { step: "actions/cache", uses: [] },
  { step: "xvfb x11-utils", uses: [] },
  { step: "kernel.apparmor_restrict_unprivileged_userns=0", uses: [] },
  {
    // The check builds its own app (`build.ts linux --check`), then walks its window.
    step: "pnpm check:packaged",
    uses: [
      "playwright.packaged.config.ts",
      "e2e-packaged/global-setup.ts",
      ...tracked("e2e-packaged/*.spec.ts"),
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
  { step: "actions/upload-artifact", uses: [] },
];

describe("the linux-launch job's gate", () => {
  it("#6985: runs the job on Linux x64 when the changes job says so", () => {
    expect(job.needs).toBe("changes");
    expect(job.if).toBe("needs.changes.outputs.linux-launch == 'true'");
    expect(job["runs-on"]).toBe("ubuntu-24.04");
  });

  it("#6985: runs the launch check on an X server and a session bus of its own, never without the app's sandbox", () => {
    expect(job.steps.filter((step) => step.run?.includes("pnpm check:packaged"))).toEqual([
      expect.objectContaining({ run: "dbus-run-session -- xvfb-run -a pnpm check:packaged" }),
    ]);
    const steps = JSON.stringify(job.steps);
    expect(steps).not.toMatch(/no-sandbox|ELECTRON_DISABLE_SANDBOX|disable-setuid-sandbox/i);
  });

  it("#6985: names what each of the job's steps uses", () => {
    for (const step of job.steps) {
      const named = STEPS.filter((entry) => text(step).includes(entry.step));
      expect(named.length, `the step "${text(step).split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS)
      expect(
        job.steps.filter((step) => text(step).includes(entry.step)).length,
        `"${entry.step}" names a step of the job`,
      ).toBe(1);
  });

  it("#6985: covers the inputs of each step", () => {
    const covered = new Set(tracked(...LINUX_LAUNCH_PATHS.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached(files))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], "files missing from linux-launch").toEqual([]);
  });

  it("#6985: lists no path that matches nothing", () => {
    for (const path of new Set(LINUX_LAUNCH_PATHS))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
