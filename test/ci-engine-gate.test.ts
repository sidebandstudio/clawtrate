// The engine-package job in ci.yml runs on a pull request only when the pull request changes a
// file `pnpm engine:package` uses: one of the changes job's ENGINE_PATHS. This checks that list
// against the script: every file it reaches through imports, the engine and the workspace
// packages the engine bundles, the notices it ships, and the root files it installs from.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Job = { if?: string; steps: { run?: string; env?: Record<string, string> }[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const gate = workflow.jobs.changes!.steps.find((step) => step.env?.ENGINE_PATHS)!;
const ENGINE_PATHS = gate.env!.ENGINE_PATHS!.split("\n").filter(Boolean);
const covered = new Set(tracked(...ENGINE_PATHS.map((path) => `:(glob)${path}`)));

const ENTRY = "apps/desktop/packaging/engine-package.ts";
const SCRIPT = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts[
  "engine:package"
];

describe("the engine-package job's gate", () => {
  it("runs the job when the changes job says so", () => {
    const job = workflow.jobs["engine-package"]!;
    expect(job.if).toBe("needs.changes.outputs.engine == 'true'");
    expect(job.steps.map((step) => step.run).filter(Boolean)).toContain(
      "pnpm engine:package --unsigned --targets linux-x64 --version 0.0.0-ci.1",
    );
    expect(SCRIPT).toBe(`node ${ENTRY}`);
  });

  it("lists every file the script reaches outside packages/", () => {
    const missing = [...reached([ENTRY])].filter((file) => !covered.has(file));
    expect(missing, "files pnpm engine:package uses that ENGINE_PATHS leaves out").toEqual([]);
  });

  it("lists the engine, the workspace packages it bundles, and the notices", () => {
    const engine = JSON.parse(readFileSync(join(ROOT, "packages/engine/package.json"), "utf8"));
    const workspace = Object.entries(engine.dependencies as Record<string, string>)
      .filter(([, spec]) => spec.startsWith("workspace:"))
      .map(([name]) => `packages/${name.replace("@clawtrate/", "")}/package.json`);
    for (const file of [
      "packages/engine/package.json",
      ...workspace,
      "apps/desktop/src/renderer/public/third-party-notices.txt",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ])
      expect(covered.has(file), file).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of ENGINE_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
