// The hosted job of Set up (#1657): the only place the published installer is ever run. Its first
// step refuses anywhere but a GitHub-hosted macOS runner, before anything is checked out; here it
// is run as written, with this computer's environment and with GitHub's variables faked, and must
// refuse both. The job reads the repository and nothing more, keeps no git credential, and runs
// on changes to the host's Claude Code code and to its own test files.

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const TEXT = readFileSync(resolve(ROOT, ".github/workflows/claude-code-set-up.yml"), "utf8");
const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => unknown };

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  shell?: string;
  with?: Record<string, unknown>;
}
interface Workflow {
  on: { pull_request?: { paths?: string[] }; workflow_dispatch?: unknown };
  permissions: Record<string, string>;
  jobs: Record<string, { "runs-on": string; permissions?: unknown; steps: Step[] }>;
}

const flow = yaml.load(TEXT) as Workflow;
const jobs = Object.values(flow.jobs);
const guard = jobs[0]!.steps[0]!;

/** The guard's own text, run with bash and `env` alone: its exit status and what it said. */
const runGuard = (env: Record<string, string>) => {
  const result = spawnSync("/bin/bash", ["-c", guard.run!], { env, encoding: "utf8" });
  return { status: result.status, said: `${result.stdout}${result.stderr}` };
};

/** GitHub's hosted macOS runner, as far as variables can say: what this computer could fake. */
const FAKED = {
  PATH: "/usr/bin:/bin",
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  RUNNER_OS: "macOS",
  HOME: join("/Users", "runner"),
};

/** On a GitHub-hosted macOS runner itself the guard lets the job through, as it must. */
const onTheRunner = process.platform === "darwin" && userInfo().username === "runner";

describe("Set up's hosted job", () => {
  it("F-644: its first step, before anything is checked out, is the guard, in every job", () => {
    for (const job of jobs) {
      expect(job.steps[0]!.name).toBe("Refuse anywhere but a GitHub-hosted macOS runner");
      expect(job.steps[0]!.shell).toBe("bash");
      expect(job["runs-on"]).toMatch(/^macos-/);
      const checkout = job.steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout).toBeGreaterThan(0);
    }
  });

  it("F-644: the guard refuses this computer, as it is and with every GitHub variable faked", () => {
    const here = runGuard({ ...(process.env as Record<string, string>) });
    // On the runner itself it lets the job through, as it must; everywhere else it refuses.
    if (onTheRunner) {
      expect(here.status).toBe(0);
      return;
    }
    // On Windows there is no `/bin/bash`: the guard can't even run, and nothing gets through.
    if (process.platform === "win32") {
      expect(here.status).not.toBe(0);
      expect(runGuard(FAKED).status).not.toBe(0);
      return;
    }
    {
      expect(here.status).toBe(1);
      expect(here.said).toMatch(/^refusing to run: /);
      const faked = runGuard(FAKED);
      expect(faked.status).toBe(1);
      // The account and its home are what a developer's Mac can't fake with variables.
      expect(faked.said).toMatch(/^refusing to run: not (macOS|the runner's own account)/);
      for (const missing of Object.keys(FAKED).filter((key) => key !== "PATH")) {
        const without: Record<string, string> = { ...FAKED };
        delete without[missing];
        expect(runGuard(without).status).toBe(1);
      }
    }
  });

  it("F-644: the hosted file refuses to load anywhere but the runner, before any test of it runs", async () => {
    // On the runner its suites would register inside this running test: there only the conditions
    // it loads on are asserted, and it runs through its own config alone.
    if (onTheRunner) {
      expect(process.env.RUNNER_ENVIRONMENT).toBe("github-hosted");
      return;
    }
    await expect(import("./hosted/claude-code-set-up.hosted.ts")).rejects.toThrow(
      /^refusing to run: /,
    );
  });

  it("F-644: the job runs the hosted file through its own config, after the guard and the install", () => {
    const steps = jobs[0]!.steps;
    const at = steps.findIndex((step) =>
      step.run?.includes("vitest run --config apps/desktop/test/hosted/vitest.config.ts"),
    );
    expect(at).toBeGreaterThan(
      steps.findIndex((step) => step.run === "pnpm install --frozen-lockfile"),
    );
  });

  it("F-644: it reads the repository and nothing more, and leaves no git credential", () => {
    expect(flow.permissions).toEqual({ contents: "read" });
    for (const job of jobs) {
      expect(job.permissions).toBeUndefined();
      const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
      expect(checkout.with?.["persist-credentials"]).toBe(false);
    }
    expect(TEXT).not.toMatch(/secrets\./);
  });

  it("F-644: it runs on changes to the host's Claude Code code, its wiring, the core switch and commands it carries, the lockfile and its own tests", () => {
    const paths = flow.on.pull_request!.paths!;
    for (const path of [
      "apps/desktop/src/setup/claude-code*.ts",
      "apps/desktop/src/main/claude-code*.ts",
      "apps/desktop/src/main/index.ts",
      "packages/core/src/claude-code.ts",
      "packages/core/src/bridge.ts",
      "pnpm-lock.yaml",
      "apps/desktop/test/claude-code-set-up*.test.ts",
      "apps/desktop/test/hosted/claude-code-set-up*.ts",
      "apps/desktop/test/hosted/vitest.config.ts",
      ".github/workflows/claude-code-set-up.yml",
    ])
      expect(paths).toContain(path);
    expect(flow.on).toHaveProperty("workflow_dispatch");
  });
});
