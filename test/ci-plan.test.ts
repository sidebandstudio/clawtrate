// The plan behind ci.yml (.github/scripts/ci-plan.ts): which jobs a run needs, and the final
// `check` that holds each job's result to it. A job is skipped only where what it runs is shown
// not to reach the changed files: the walks below hold the plan's lists to what the screenshot
// fixture, the engine's suite and the Windows job import.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENGINE_PACKAGE_PATHS,
  globMatcher,
  KNOWN,
  MOBILE_PATHS,
  plan,
  SWITCHES,
  verdict,
  VISUAL_ENGINE_PATHS,
  type Plan,
  type Run,
} from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Job = { needs?: string | string[]; if?: string; name?: string; steps: { run?: string }[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
};

const ALL: Plan = {
  code: true,
  lint: true,
  typecheck: true,
  test: true,
  "e2e-engine": true,
  macos: true,
  visual: true,
  engine: true,
  windows: true,
  keychain: false,
};
const UNIT_ONLY: Plan = {
  ...ALL,
  code: false,
  "e2e-engine": false,
  macos: false,
  visual: false,
  engine: false,
  windows: false,
};
const pr = (files: string[], rest: Partial<Run> = {}) =>
  plan({ event: "pull_request", files, hasMacTwin: () => false, ...rest }).plan;

describe("the plan", () => {
  it("runs only the unit tests, lint and typecheck for documentation", () => {
    expect(pr(["docs/parity.md", "README.md", ".github/pull_request_template.md"])).toEqual(
      UNIT_ONLY,
    );
  });

  it("runs no desktop job for the iPhone app alone", () => {
    expect(
      pr(["apps/mobile/src/screens/Chat.tsx", "apps/mobile/package.json", "docs/a.md"]),
    ).toEqual({ ...UNIT_ONLY, code: true });
  });

  it("runs the engine's suite, its package, Windows and macOS for the engine's packages alone", () => {
    const engineOnly = {
      ...UNIT_ONLY,
      code: true,
      "e2e-engine": true,
      engine: true,
      windows: true,
      // pnpm package:mac bundles the engine.
      macos: true,
    };
    expect(
      pr([
        "packages/engine/src/run.ts",
        "packages/agents/src/codex/index.ts",
        "packages/import/src/index.ts",
        "packages/machines/src/look.ts",
      ]),
    ).toEqual(engineOnly);
    // The screenshot fixture loads the engine's wire, so a change to it redraws.
    expect(pr(["packages/engine/src/wire/frames.ts"])).toEqual({ ...engineOnly, visual: true });
    expect(pr(["packages/agents/src/text.ts"])).toEqual({ ...engineOnly, visual: true });
    for (const pageFile of tracked("packages/engine/pages/*")) {
      expect(pr([pageFile])).toEqual({ ...engineOnly, visual: true });
    }
  });

  it("F-792: runs Windows for agent installation, first run and the call's reconnect rules", () => {
    for (const path of [
      "packages/engine/src/agents/install-windows.ts",
      "packages/engine/src/agents/install-job-windows.ts",
      "packages/engine/src/agents/install-attempt-windows.ts",
      "packages/engine/src/agents/install-lock-windows.ts",
      "packages/engine/src/agents/setup.ts",
      "packages/engine/test/windows-install.test.ts",
      "packages/engine-client/test/first-run.test.ts",
      "packages/engine-client/src/commands/agents.ts",
      "packages/engine-client/src/requests.ts",
      "packages/ui/src/setup/FirstRun.tsx",
      "packages/ui/src/setup/first-run-words.ts",
    ])
      expect(pr([path]).windows, path).toBe(true);
    // Windows setup's pictures read the engine's saved-installer line.
    expect(pr(["packages/engine/src/agents/installers.ts"]).visual).toBe(true);
  });

  it("runs the Windows job for the desktop app's engine process and the suites of it that job runs", () => {
    const desktop = { ...ALL, macos: false, engine: false };
    expect(pr(["apps/desktop/test/engine-process.test.ts"])).toEqual(desktop);
    expect(pr(["apps/desktop/test/engine-utility.test.ts"])).toEqual(desktop);
    // The macos job packages the app, so its code brings that in too.
    expect(pr(["apps/desktop/src/engine/process.ts"])).toEqual({ ...desktop, macos: true });
    expect(pr(["apps/desktop/src/engine/utility.ts"])).toEqual({ ...desktop, macos: true });
    // A suite the Windows job doesn't run leaves it out.
    expect(pr(["apps/desktop/test/engine-runtime.test.ts"])).toEqual({
      ...desktop,
      windows: false,
    });
  });

  it("runs every job but those its own lists leave out for a shared file", () => {
    expect(pr(["packages/ui/src/Shell.tsx"])).toEqual({
      ...ALL,
      macos: false,
      windows: false,
      engine: false,
    });
    expect(pr(["packages/ui/src/notify.ts"])).toEqual({
      ...ALL,
      macos: false,
      engine: false,
    });
    expect(pr(["pnpm-lock.yaml"])).toEqual(ALL);
    expect(pr([".github/workflows/ci.yml"])).toEqual(ALL);
  });

  it("brings in the macos job for a Linux picture with a macOS twin", () => {
    const twin = (name: string) => name === "shell/dark.png";
    expect(pr(["visual/baselines/linux/shell/dark.png"], { hasMacTwin: twin }).macos).toBe(true);
    expect(pr(["visual/baselines/linux/bots/dark.png"], { hasMacTwin: twin }).macos).toBe(false);
  });

  it("runs everything for a path it does not know, or files it could not list", () => {
    expect(pr(["apps/mobile/a.ts", "somewhere-new/thing.ts"])).toEqual(ALL);
    expect(plan({ event: "pull_request", files: null }).plan).toEqual(ALL);
  });

  it("treats a merge group's files as a pull request's", () => {
    const files = ["apps/mobile/src/a.ts"];
    expect(plan({ event: "merge_group", files }).plan).toEqual(pr(files));
    expect(plan({ event: "merge_group", files: null }).plan).toEqual(ALL);
  });

  it("runs everything on a push to main", () => {
    expect(plan({ event: "push" }).plan).toEqual(ALL);
  });

  it("runs what a run by hand's inputs choose", () => {
    expect(plan({ event: "workflow_dispatch", inputs: {} }).plan).toEqual({ ...ALL, macos: false });
    expect(
      plan({ event: "workflow_dispatch", inputs: { macos: true, visual: false } }).plan,
    ).toEqual({ ...ALL, visual: false });
    // The Keychain check alone, with lint, typecheck and the unit tests.
    expect(
      plan({ event: "workflow_dispatch", inputs: { keychain: true, macos: true } }).plan,
    ).toEqual({ ...UNIT_ONLY, keychain: true });
  });

  it("knows every path at the top of the repository", () => {
    const top = new Set(tracked().map((file) => file.split("/")[0]!));
    expect([...top].filter((name) => !KNOWN.includes(name))).toEqual([]);
  });

  it("reads git's globs as git does", () => {
    const glob = globMatcher("apps/desktop/src/main/**");
    expect(glob("apps/desktop/src/main/index.ts")).toBe(true);
    expect(glob("apps/desktop/src/main/update/a.ts")).toBe(true);
    expect(glob("apps/desktop/src/mainly.ts")).toBe(false);
    expect(globMatcher("plugins/*/test/**")("plugins/a/test/b/c.ts")).toBe(true);
    expect(globMatcher("a.ts")("a-ts")).toBe(false);
  });
});

describe("what the skipped jobs run", () => {
  const inside = (globs: string[], files: Set<string>) => {
    const tests = globs.map(globMatcher);
    return [...files].filter((file) => tests.some((test) => test(file)));
  };
  const engineOrMobile = [...ENGINE_PACKAGE_PATHS, ...MOBILE_PATHS];

  it("the screenshot fixture loads only VISUAL_ENGINE_PATHS of the engine's packages, and no iPhone code", () => {
    const visual = reached(
      [
        "playwright.visual.config.ts",
        "apps/desktop/src/fixture/main.tsx",
        ...tracked("visual/*.ts", "visual/**/*.ts"),
      ],
      { packages: true },
    );
    const listed = VISUAL_ENGINE_PATHS.map(globMatcher);
    expect(
      inside(engineOrMobile, visual).filter((file) => !listed.some((test) => test(file))),
    ).toEqual([]);
    for (const path of VISUAL_ENGINE_PATHS) expect(tracked(path).length, `${path} exists`).toBe(1);
  });

  it("the engine's suite and the Windows job import no iPhone code", () => {
    const windows = workflow.jobs.windows!.steps.map((step) => step.run ?? "").join("\n");
    const tests = [...new Set(windows.match(/[\w./-]+\.test\.ts/g) ?? [])];
    // The scripts the Windows job runs besides vitest, each by what it starts.
    const scripts = [...new Set(windows.match(/pnpm [\w:-]+/g) ?? [])].sort();
    expect(scripts).toEqual([
      "pnpm check:packaged",
      "pnpm exec",
      "pnpm install",
      "pnpm package:win",
      "pnpm test:desktop-updates",
    ]);
    const app = [
      "apps/desktop/src/main/index.ts",
      "apps/desktop/src/setup/settings-parse.ts",
      "apps/desktop/src/engine/utility.ts",
      "apps/desktop/src/preload/index.ts",
      ...tracked("apps/desktop/src/renderer/*.ts", "apps/desktop/src/renderer/*.tsx"),
    ];
    const entries = [
      ...app,
      ...tests.map((file) => file.replace(/^\.\//, "")),
      "playwright.updates.config.ts",
      ...tracked("e2e-updates/*.ts"),
      "playwright.packaged.config.ts",
      ...tracked("e2e-packaged/*.ts"),
      "playwright.engine.config.ts",
      ...tracked("e2e-engine/*.ts"),
      "apps/desktop/src/web-host/main.ts",
    ];
    expect(inside(MOBILE_PATHS, reached(entries, { packages: true }))).toEqual([]);
  });
});

describe("ci.yml", () => {
  const jobs = Object.keys(workflow.jobs).filter((job) => job !== "changes" && job !== "check");

  it("switches each job but the plan and the check by the plan's output", () => {
    expect(jobs.sort()).toEqual(Object.keys(SWITCHES).sort());
    for (const job of jobs) {
      expect(workflow.jobs[job]!.needs, job).toBe("changes");
      const output = SWITCHES[job as keyof typeof SWITCHES];
      expect(workflow.jobs[job]!.if, job).toBe(`needs.changes.outputs.${output} == 'true'`);
    }
  });

  it("ends in one check that needs every other job", () => {
    const check = workflow.jobs.check!;
    expect(check.name).toBe("check");
    expect(check.if).toBe("always()");
    expect([...(check.needs as string[])].sort()).toEqual(
      Object.keys(workflow.jobs)
        .filter((job) => job !== "check")
        .sort(),
    );
    expect(check.steps.at(-1)!.run).toBe("node .github/scripts/ci-plan.ts verdict");
  });

  it("runs the engine's suite on its own and the gateway's in a workflow of its own", () => {
    expect(workflow.jobs.e2e).toBeUndefined();
    const runs = (job: string) => workflow.jobs[job]!.steps.map((step) => step.run);
    expect(runs("e2e-engine")).toContain("pnpm e2e:engine --shard=${{ matrix.shard }}/6");
    expect(runs("test")).toContain("pnpm test ${ENV_UNIT_TESTS//,/ }");
    expect(runs("test")).toContain("pnpm test --shard=$(( ${{ matrix.shard }} - 1 ))/7");
    expect(Object.keys(workflow.on).sort()).toEqual([
      "merge_group",
      "pull_request",
      "push",
      "workflow_dispatch",
    ]);
    expect(workflow.on.push).toEqual({ branches: ["main", "clawtrate-engine-v2"] });
  });

  it("runs every OpenClaw- or Chromium-dependent unit test on shard 1", () => {
    const testJob = workflow.jobs.test as Job & { env?: Record<string, string> };
    const envTests = new Set(
      (testJob.env?.ENV_UNIT_TESTS ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
    );
    const unitFiles = tracked(
      "packages/*/test/**/*.test.ts",
      "tools/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "test/**/*.test.ts",
      "plugins/*/test/**/*.test.ts",
    );
    const needsEnv = unitFiles.filter((file) => {
      if (file === "test/no-machine-openclaw.test.ts" || file === "test/ci-plan.test.ts")
        return false;
      const source = readFileSync(join(ROOT, file), "utf8");
      return (
        /\b(OPENCLAW_PACKAGE_DIR|CLAWTRATE_PINNED_OPENCLAW)\b/.test(source) ||
        (/from\s+["']@playwright\/test["']/.test(source) && /\bchromium\b/.test(source)) ||
        /toHaveScreenshot\(/.test(source)
      );
    });
    expect(needsEnv.filter((file) => !envTests.has(file))).toEqual([]);
  });
});

describe("the check's verdict", () => {
  const needs = (
    changes: Partial<Record<string, string>>,
    results: Record<string, string> = {},
  ) => ({
    changes: {
      result: "success",
      outputs: Object.fromEntries(
        Object.values(SWITCHES).map((output) => [output, changes[output] ?? "true"]),
      ),
    },
    ...Object.fromEntries(
      Object.keys(SWITCHES).map((job) => [job, { result: results[job] ?? "success" }]),
    ),
  });

  it("passes when each job succeeded or was skipped as planned", () => {
    expect(verdict(needs({})).passed).toBe(true);
    const skipped = verdict(needs({ macos: "false" }, { macos: "skipped" }));
    expect(skipped.passed).toBe(true);
    expect(skipped.lines).toContain("ok   macos: skipped, not needed");
  });

  it("fails on a failed or cancelled job, or one skipped that the plan needed", () => {
    expect(verdict(needs({}, { test: "failure" })).passed).toBe(false);
    expect(verdict(needs({}, { windows: "cancelled" })).passed).toBe(false);
    const skipped = verdict(needs({}, { "visual-linux": "skipped" }));
    expect(skipped.passed).toBe(false);
    expect(skipped.lines).toContain("FAIL visual-linux: skipped, though the plan needed it");
  });

  it("fails when the plan did not finish, or a job is unknown or missing", () => {
    const failed = needs({}, {});
    failed.changes.result = "failure";
    expect(verdict(failed).passed).toBe(false);
    expect(verdict({ ...needs({}), extra: { result: "success" } }).passed).toBe(false);
    const missing: Record<string, unknown> = needs({});
    delete missing.lint;
    expect(verdict(missing as ReturnType<typeof needs>).passed).toBe(false);
  });
});
