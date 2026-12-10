// The scenario-check job in ci.yml runs on a pull request only when the pull request changes a
// file the check uses: one of the plan's SCENARIOS_PATHS (.github/scripts/ci-plan.ts, #693). This checks that list
// against `pnpm scenarios`: every file it reaches through imports, every plugin it loads, the
// OpenClaw pins of the code it runs, and the root files it installs from. The import walk stops
// at packages/; test/ci-plan.test.ts walks on into them and finds none of the app's own code.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SCENARIOS_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Job = {
  needs?: string | string[];
  if?: string;
  steps: { run?: string }[];
};
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const covered = new Set(tracked(...SCENARIOS_PATHS.map((path) => `:(glob)${path}`)));

const ENTRY = "e2e/scenario-check.ts";
const SCRIPT = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.scenarios;

describe("the scenario check's gate", () => {
  it("runs the check when the changes job says so, and counts it in one check", () => {
    const job = workflow.jobs["scenario-check"]!;
    expect(job.if).toBe("needs.changes.outputs.scenarios == 'true'");
    expect(job.steps.map((step) => step.run).filter(Boolean)).toContain("pnpm scenarios");
    expect(SCRIPT).toBe(`node ${ENTRY}`);
    expect(workflow.jobs.check!.needs).toContain("scenario-check");
  });

  it("lists every file the check reaches outside packages/", () => {
    const missing = [...reached([ENTRY])].filter((file) => !covered.has(file));
    expect(missing, "files pnpm scenarios uses that SCENARIOS_PATHS leaves out").toEqual([]);
  });

  it("lists every plugin the check loads", () => {
    const plugins = [
      ...readFileSync(join(ROOT, ENTRY), "utf8").matchAll(/"--with-plugin",\s*"([\w-]+)"/g),
    ].map((match) => match[1]!);
    expect(plugins.length).toBeGreaterThan(0);
    for (const plugin of plugins) {
      const files = tracked(`plugins/${plugin}`);
      expect(files.length, `plugins/${plugin} exists`).toBeGreaterThan(0);
      expect(
        files.filter((file) => !covered.has(file)),
        plugin,
      ).toEqual([]);
    }
  });

  it("lists the OpenClaw pins of the code the check runs", () => {
    for (const file of ["tools/dev-gateway/package.json", "packages/core/package.json"]) {
      expect(readFileSync(join(ROOT, file), "utf8"), file).toContain('"@openclaw/gateway-client"');
      expect(covered.has(file), file).toBe(true);
    }
  });

  it("lists the root files that decide what the job installs", () => {
    for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
      expect(covered.has(file), file).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of SCENARIOS_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
