// The plan behind ci.yml (.github/scripts/ci-plan.ts): which jobs a run needs, and the final
// `check` that holds each job's result to it. A job is skipped only where what it runs is shown
// not to reach the changed files: the walks below hold the plan's lists to what the screenshot
// fixture, the engine's suite and the Windows job import.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  E2E_ENGINE_TEST_PATHS,
  ENGINE_PACKAGE_PATHS,
  globMatcher,
  KNOWN,
  MOBILE_PATHS,
  NO_E2E_ENGINE_PATHS,
  NO_TYPECHECK_PATHS,
  NO_VISUAL_PATHS,
  OLDER_CLIENT_PATHS,
  plan,
  SWITCHES,
  verdict,
  visualLight,
  VISUAL_ENGINE_PATHS,
  type Plan,
  type Run,
} from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Job = { needs?: string | string[]; if?: string; name?: string; steps: { run?: string }[] };
const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const workflow = yaml.load(ci) as {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
};

const ALL: Plan = {
  code: true,
  lint: true,
  typecheck: true,
  test: true,
  older: true,
  "e2e-engine": true,
  macos: true,
  visual: true,
  engine: true,
  windows: true,
  keychain: false,
};
const DOCS_ONLY: Plan = {
  ...ALL,
  code: false,
  typecheck: false,
  test: false,
  older: false,
  "e2e-engine": false,
  macos: false,
  visual: false,
  engine: false,
  windows: false,
};
const UNIT_ONLY: Plan = {
  ...ALL,
  code: false,
  older: false,
  "e2e-engine": false,
  macos: false,
  visual: false,
  engine: false,
  windows: false,
};
const pr = (files: string[], rest: Partial<Run> = {}) =>
  plan({ event: "pull_request", files, ...rest }).plan;
const repoFiles = tracked();

describe("the plan", () => {
  it("runs only lint for plain documentation, and adds unit tests for docs that tests read", () => {
    expect(pr(["AGENTS.md", "docs/README.md", ".github/pull_request_template.md"])).toEqual(
      DOCS_ONLY,
    );
    expect(pr(["docs/decisions.md"])).toEqual({ ...DOCS_ONLY, test: true });
    expect(pr(["README.md"])).toEqual({ ...DOCS_ONLY, test: true });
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
      older: true,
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

  it("runs the Mac checks when the connection test or a native fixture changes alone", () => {
    for (const file of [
      "apps/desktop/test/computer-link.test.ts",
      "apps/desktop/test/mac/link-channel.c",
      "apps/desktop/test/mac/link-policy.m",
      "apps/desktop/test/mac/paired-frame.m",
    ])
      expect(pr([file]).macos, file).toBe(true);
  });

  it("runs the Windows job for the desktop app's engine process and the suites of it that job runs", () => {
    const unitAndWindows = { ...UNIT_ONLY, code: true, windows: true };
    expect(pr(["apps/desktop/test/engine-process.test.ts"])).toEqual(unitAndWindows);
    expect(pr(["apps/desktop/test/engine-utility.test.ts"])).toEqual(unitAndWindows);
    // The macos job packages the app and e2e-engine runs the web host's engine helpers, so src/engine brings both in.
    expect(pr(["apps/desktop/src/engine/process.ts"])).toEqual({
      ...unitAndWindows,
      "e2e-engine": true,
      macos: true,
    });
    expect(pr(["apps/desktop/src/engine/utility.ts"])).toEqual({
      ...unitAndWindows,
      "e2e-engine": true,
      macos: true,
    });
    // A desktop unit test the Windows job doesn't run runs only lint, typecheck and unit tests.
    expect(pr(["apps/desktop/test/engine-runtime.test.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
  });

  it("skips unaffected browser and typecheck jobs for site, workflows, packaging, main, visual, e2e-engine and tools", () => {
    expect(pr(["site/index.html"])).toEqual({ ...UNIT_ONLY, code: true, typecheck: false });
    expect(pr(["site/install.sh"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      typecheck: false,
      engine: true,
    });
    expect(pr([".github/workflows/site.yml"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      typecheck: false,
    });
    expect(pr(["visual/credits.visual.spec.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      visual: true,
    });
    expect(pr(["visual/baselines/linux/shell-dark-1440.aria.yml"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      typecheck: false,
      visual: true,
    });
    expect(pr(["e2e-engine/tasks.spec.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      "e2e-engine": true,
    });
    expect(pr(["apps/desktop/src/main/index.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      "e2e-engine": true,
      macos: true,
      windows: true,
    });
    expect(pr(["apps/desktop/packaging/build.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      macos: true,
      windows: true,
      engine: true,
    });
    expect(pr(["packages/push-sender/src/handler.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
    expect(pr(["tools/credits/src/generate.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
    expect(pr(["test/parity.test.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
    expect(pr(["test/run-temp.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      older: true,
      "e2e-engine": true,
      macos: true,
      windows: true,
    });
  });

  it("#2761: package unit tests avoid both browser suites and shared changes still run them", () => {
    const file = "packages/core/test/turn-limit.test.ts";
    expect(pr([file])).toEqual({ ...UNIT_ONLY, code: true });
    expect(pr(["packages/core/test/other/file.test.ts"])).toEqual({ ...UNIT_ONLY, code: true });
    expect(pr(["packages/ui/test/docx-fixtures.ts"]).visual).toBe(true);
    expect(pr(["packages/ui/test/docx-fixtures.ts"])["e2e-engine"]).toBe(true);
    expect(pr([file, "packages/ui/src/Shell.tsx"])).toEqual(pr(["packages/ui/src/Shell.tsx"]));
    expect(pr(["packages/engine/test/windows-attachments.test.ts"]).windows).toBe(true);
    expect(pr(["test/temp-dir.ts"])["e2e-engine"]).toBe(true);
  });

  it("#2761: package unit tests run only the jobs that use them", () => {
    const tests = tracked(":(glob)packages/*/test/**/*.test.ts");
    expect(pr(tests)).toEqual({ ...UNIT_ONLY, code: true, windows: true });
    const source = "packages/engine/src/wire/frames.ts";
    expect(pr([...tests, source])).toEqual(pr([source]));
  });

  it("runs every job but those its own lists leave out for a shared file", () => {
    expect(pr(["packages/ui/src/Shell.tsx"])).toEqual({
      ...ALL,
      older: false,
      macos: false,
      windows: false,
      engine: false,
    });
    expect(pr(["packages/ui/src/notify.ts"])).toEqual({
      ...ALL,
      older: false,
      macos: false,
      engine: false,
    });
    expect(pr(["pnpm-lock.yaml"])).toEqual(ALL);
    expect(pr([".github/workflows/ci.yml"])).toEqual(ALL);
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

  it("uses the pushed files on main and runs everything daily or without a known diff", () => {
    const files = ["apps/mobile/src/a.ts"];
    expect(plan({ event: "push", files }).plan).toEqual(pr(files));
    expect(plan({ event: "push", files: ["docs/README.md"] }).plan).toEqual(DOCS_ONLY);
    expect(plan({ event: "push", files: null }).plan).toEqual(ALL);
    expect(plan({ event: "push" }).plan).toEqual(ALL);
    expect(plan({ event: "schedule" }).plan).toEqual(ALL);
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
    const top = new Set(repoFiles.map((file) => file.split("/")[0]!));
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
  it("#2761: every input of the released-client checks schedules the compatibility job", () => {
    const imports = reached(
      [
        "vitest.older-clients.config.ts",
        "test/run-temp.ts",
        "packages/engine/test/older-clients.connected.ts",
      ],
      { packages: true },
    );
    const inputs = [
      ...imports,
      "packages/engine/test/older-clients-prepare.sh",
      "packages/engine/test/older-releases.json",
      "packages/engine/test/older-client.mjs",
      "packages/core/package.json",
      "pnpm-lock.yaml",
    ];
    expect(inputs.filter((file) => !pr([file]).older)).toEqual([]);
    for (const path of OLDER_CLIENT_PATHS)
      expect(repoFiles.some(globMatcher(path)), path).toBe(true);
  });

  const inside = (globs: string[], files: Set<string>) => {
    const tests = globs.map(globMatcher);
    return [...files].filter((file) => tests.some((test) => test(file)));
  };
  const engineOrMobile = [...ENGINE_PACKAGE_PATHS, ...MOBILE_PATHS];

  it("the screenshot fixture loads only VISUAL_ENGINE_PATHS of the engine's packages, no iPhone code and none of NO_VISUAL_PATHS", () => {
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
    expect(inside(NO_VISUAL_PATHS, visual)).toEqual([]);
    for (const path of VISUAL_ENGINE_PATHS) expect(repoFiles, `${path} exists`).toContain(path);
  });

  it("e2e-engine loads none of NO_E2E_ENGINE_PATHS outside E2E_ENGINE_TEST_PATHS", () => {
    const e2eEngine = reached(
      [
        "playwright.engine.config.ts",
        ...tracked("e2e-engine/*.ts"),
        "apps/desktop/src/web-host/main.ts",
        ...tracked("apps/desktop/src/renderer/*.ts", "apps/desktop/src/renderer/*.tsx"),
      ],
      { packages: true },
    );
    const allowed = E2E_ENGINE_TEST_PATHS.map(globMatcher);
    expect(
      inside(NO_E2E_ENGINE_PATHS, e2eEngine).filter((file) => !allowed.some((test) => test(file))),
    ).toEqual([]);
  });

  it("NO_TYPECHECK_PATHS matches no tracked TypeScript file", () => {
    const tsFiles = new Set(tracked("*.ts", "*.tsx", "**/*.ts", "**/*.tsx"));
    expect(inside(NO_TYPECHECK_PATHS, tsFiles)).toEqual([]);
  });

  it("the engine's suite and the Windows job import no iPhone code", () => {
    const windows = [...workflow.jobs.windows!.steps, ...workflow.jobs["windows-package"]!.steps]
      .map((step) => step.run ?? "")
      .join("\n");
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
    const imports = reached(entries, { packages: true });
    expect(inside(MOBILE_PATHS, imports)).toEqual([]);
    const unit = tracked(":(glob)packages/*/test/**/*.test.ts");
    expect(unit.filter((file) => pr([file]).windows)).toEqual(
      unit.filter((file) => imports.has(file)),
    );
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

  it("#2761: plans from the event commits with only the scripts and package manifest checked out", () => {
    expect(workflow.jobs.changes!.steps[0]).toMatchObject({
      with: {
        "fetch-depth": 2,
        "sparse-checkout": "/.github/scripts/\n/package.json\n",
        "sparse-checkout-cone-mode": false,
      },
    });
    expect(ci).toContain("PR_BASE: ${{ github.event.pull_request.base.sha }}");
  });

  it("#2761: checks both themes when a pull request updates only one record of a pair", () => {
    const light = "visual/baselines/linux/settings-light-phone.aria.yml";
    const dark = "visual/baselines/linux/settings-dark-phone.aria.yml";
    for (const event of ["pull_request", "merge_group"]) {
      const mode = (files: string[] | null, present = true) =>
        visualLight({ event, files }, () => present);
      expect(mode([dark])).toBe("");
      expect(mode([light])).toBe("");
      expect(mode([light, dark], false)).toBe("");
      expect(mode(null)).toBe("");
      expect(mode([dark, light])).toBe("twinless");
      expect(mode([dark], false)).toBe("twinless");
      expect(mode(["packages/ui/src/example.ts"])).toBe("twinless");
    }
    for (const event of ["push", "schedule", "workflow_dispatch"])
      expect(visualLight({ event, files: [light, dark] })).toBe("");
    expect(ci).toContain("visual-light: ${{ steps.plan.outputs.visual-light }}");
    expect(ci).toContain("CLAWTRATE_VISUAL_LIGHT: ${{ needs.changes.outputs.visual-light }}");
    expect(ci.match(/CLAWTRATE_VISUAL_LIGHT/g)).toHaveLength(1);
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

  it("runs the engine's suite and evenly sharded unit tests with no OpenClaw or browser install", () => {
    expect(workflow.jobs.e2e).toBeUndefined();
    const runs = (job: string) => workflow.jobs[job]!.steps.map((step) => step.run);
    expect(runs("e2e-engine")).toContain("pnpm e2e:engine");
    expect(runs("test")).toContain("pnpm test --shard=${{ matrix.shard }}/8");
    expect(runs("test").join("\n")).not.toContain("openclaw@");
    expect(runs("test").join("\n")).not.toContain("install-browser.sh");
    expect(Object.keys(workflow.on).sort()).toEqual([
      "merge_group",
      "pull_request",
      "push",
      "schedule",
      "workflow_dispatch",
    ]);
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.schedule).toEqual([{ cron: "17 6 * * *" }]);
  });

  it("#2761: each browser job selects its files before Playwright loads the tests", () => {
    for (const [job, command] of [
      ["e2e-engine", "pnpm e2e:engine"],
      ["visual-linux", "pnpm visual --reporter=list,github"],
    ] as const) {
      expect(workflow.jobs[job]!.steps).toContainEqual(
        expect.objectContaining({
          run: command,
          env: expect.objectContaining({
            CLAWTRATE_PLAYWRIGHT_SHARD: "${{ matrix.shard }}/${{ strategy.job-total }}",
          }),
        }),
      );
    }
  });

  it("no unit test needs OpenClaw or launches Playwright Chromium", () => {
    const unitFiles = tracked(
      "packages/*/test/**/*.test.ts",
      "tools/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "test/**/*.test.ts",
    );
    const needsEnv = unitFiles.filter((file) => {
      if (file === "test/no-machine-openclaw.test.ts" || file === "test/ci-plan.test.ts")
        return false;
      const source = readFileSync(join(ROOT, file), "utf8");
      return (
        /\b(OPENCLAW_PACKAGE_DIR|CLAWTRATE_PINNED_OPENCLAW)\b/.test(source) ||
        (/from\s+["']@playwright\/test["']/.test(source) && /\bchromium\b/.test(source))
      );
    });
    expect(needsEnv).toEqual([]);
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
    const skipped = verdict(
      needs({ macos: "false" }, { macos: "skipped", "macos-package": "skipped" }),
    );
    expect(skipped.passed).toBe(true);
    expect(skipped.lines).toContain("ok   macos: skipped, not needed");
    expect(skipped.lines).toContain("ok   macos-package: skipped, not needed");
  });

  it("fails on a failed or cancelled job, or one skipped that the plan needed", () => {
    expect(verdict(needs({}, { test: "failure" })).passed).toBe(false);
    expect(verdict(needs({}, { windows: "cancelled" })).passed).toBe(false);
    const skipped = verdict(needs({}, { "visual-linux": "skipped" }));
    expect(skipped.passed).toBe(false);
    expect(skipped.lines).toContain("FAIL visual-linux: skipped, though the plan needed it");
  });

  it("#2761: a missing or malformed plan output cannot excuse a skipped job", () => {
    const missing = needs({}, { "older-clients": "skipped" });
    delete missing.changes.outputs.older;
    expect(verdict(missing).passed).toBe(false);
    expect(verdict(needs({ visual: "" }, { "visual-linux": "skipped" })).passed).toBe(false);
    expect(verdict(needs({ windows: "unknown" }, { windows: "skipped" })).passed).toBe(false);
    expect(verdict(needs({ older: "false" }, { "older-clients": "skipped" })).passed).toBe(true);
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
