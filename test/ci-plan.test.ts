// The plan behind ci.yml (.github/scripts/ci-plan.ts): which jobs a run needs, and the final
// `check` that holds each job's result to it. A job is skipped only where what it runs is shown
// not to reach the changed files: the walks below hold the plan's lists to what the screenshot
// fixture, the engine's suite and the Windows job import.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  browserSpec,
  E2E_ENGINE_SHARED_PATHS,
  ENGINE_PACKAGE_PATHS,
  globMatcher,
  KNOWN,
  MOBILE_PATHS,
  NO_E2E_ENGINE_PATHS,
  NO_TYPECHECK_PATHS,
  NO_VISUAL_PATHS,
  OLDER_CLIENT_PATHS,
  PACKAGE_TESTS,
  plan,
  PR_WORKFLOWS,
  queueCandidates,
  siteOnly,
  SWITCHES,
  TESTED_DOCS,
  unitJobs,
  useQueueChecks,
  verdict,
  visualLight,
  visualShards,
  VISUAL_ENGINE_PATHS,
  VISUAL_SHARED_PATHS,
  type Plan,
  type Run,
} from "../.github/scripts/ci-plan.ts";
import { NATIVE_JOBS, OLDER_STEP, QUEUE_JOBS } from "../.github/scripts/queue-checks.ts";
import { needsChrome } from "../.github/scripts/warm-preview.ts";
import { testProjects } from "../tools/typecheck.ts";
import { unitTestFile } from "./parity.ts";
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
  "macos-package": true,
  visual: true,
  engine: true,
  windows: true,
  "windows-package": true,
  "linux-package": true,
  "linux-launch": true,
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
  "macos-package": false,
  visual: false,
  engine: false,
  windows: false,
  "windows-package": false,
  "linux-package": false,
  "linux-launch": false,
};
const UNIT_ONLY: Plan = {
  ...ALL,
  code: false,
  older: false,
  "e2e-engine": false,
  macos: false,
  "macos-package": false,
  visual: false,
  engine: false,
  windows: false,
  "windows-package": false,
  "linux-package": false,
  "linux-launch": false,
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
      "windows-package": true,
      // pnpm package:mac and pnpm package:linux bundle the engine, and so does the Linux launch
      // check's app.
      macos: true,
      "macos-package": true,
      "linux-package": true,
      "linux-launch": true,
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
      "apps/desktop/test/mac/person-dialog.m",
      "apps/desktop/test/mac/retire-host.m",
      "apps/desktop/test/mac/retire-host.ts",
    ])
      expect(pr([file]).macos, file).toBe(true);
  });

  it("#4076: new desktop host modules run on both platforms and web preview modules stay separate", () => {
    for (const file of ["helper.ts", "devices/queue.ts"]) {
      expect(pr(["apps/desktop/src/host/" + file])).toEqual({
        ...UNIT_ONLY,
        code: true,
        "e2e-engine": true,
        macos: true,
        "macos-package": true,
        windows: true,
        "windows-package": true,
        "linux-package": true,
        "linux-launch": true,
      });
      expect(pr(["apps/desktop/src/web-host/" + file])).toEqual({
        ...UNIT_ONLY,
        code: true,
        "e2e-engine": true,
      });
    }
  });

  it("#2761: desktop tests build only the installers they exercise", () => {
    const updates = "e2e-updates/updates.spec.ts";
    const launch = "e2e-packaged/console-close.spec.ts";
    const tests = {
      macos: true,
      windows: true,
      "macos-package": false,
      "windows-package": false,
      "linux-launch": false,
    };
    const installers = { "macos-package": true, "windows-package": true, "linux-launch": true };
    for (const event of ["pull_request", "merge_group", "push"]) {
      const on = (...files: string[]) => plan({ event, files }).plan;
      for (const file of [
        updates,
        "vitest.config.ts",
        "apps/desktop/test/update/host-state.ts",
        "test/temp-dir.ts",
      ])
        expect(on(file), file).toMatchObject(tests);
      for (const file of [
        "apps/mobile/test/swift.test.ts",
        "apps/mobile/config/briefs/Brief.swift",
        "apps/desktop/test/mac/speech-helper.test.ts",
      ])
        expect(on(file), file).toMatchObject({ ...tests, windows: false });
      for (const file of [
        "packages/engine/test/files.test.ts",
        "test/windows.test.ts",
        "apps/desktop/test/engine-process.test.ts",
      ])
        expect(on(file), file).toMatchObject({ ...tests, macos: false });
      expect(on(launch)).toMatchObject({
        ...tests,
        macos: false,
        windows: false,
        ...installers,
      });
      expect(on(updates, launch)).toMatchObject({ ...tests, ...installers });
      expect(on("e2e-packaged/desktop-driver.ts")).toMatchObject({ ...tests, ...installers });
      for (const file of [
        "apps/desktop/src/main/index.ts",
        "packages/engine/src/index.ts",
        "pnpm-lock.yaml",
        "unknown/file.ts",
      ])
        expect(on(updates, file), file).toMatchObject({ ...tests, ...installers });
    }
  });

  it("#2761: the installed app checks run on every platform, and shared update inputs keep both", () => {
    for (const file of ["e2e-packaged/console-close.spec.ts", "e2e-packaged/launch.spec.ts"]) {
      expect(pr([file])).toEqual({
        ...UNIT_ONLY,
        code: true,
        "macos-package": true,
        "windows-package": true,
        "linux-launch": true,
      });
      expect(pr([file, "apps/desktop/src/main/index.ts"]).macos).toBe(true);
    }
    for (const file of [
      "e2e-packaged/desktop-driver.ts",
      "e2e-packaged/windows.ts",
      "e2e-updates/updates.spec.ts",
    ])
      expect(pr([file]), file).toMatchObject({ macos: true, windows: true });
  });

  it("#6985: runs the Linux launch check for what it builds and loads, and for nothing else", () => {
    for (const file of [
      "apps/desktop/src/main/index.ts",
      "apps/desktop/packaging/build.ts",
      "apps/desktop/package.json",
      "packages/engine/src/run.ts",
      "playwright.packaged.config.ts",
      "e2e-packaged/launch.spec.ts",
      "e2e-packaged/linux.ts",
      "e2e/run-record.ts",
      ".github/workflows/ci.yml",
    ])
      expect(pr([file])["linux-launch"], file).toBe(true);
    for (const file of [
      "e2e-updates/updates.spec.ts",
      "apps/desktop/test/mac/speech-helper.test.ts",
      "apps/desktop/test/packaging.test.ts",
      "test/packaged-linux.test.ts",
      "packages/ui/src/Shell.tsx",
      "apps/mobile/src/App.tsx",
      "docs/development/testing.md",
    ])
      expect(pr([file])["linux-launch"], file).toBe(false);
    // A draft runs only the quick jobs.
    expect(pr(["e2e-packaged/linux.ts"], { quick: true })["linux-launch"]).toBe(false);
  });

  it("#1903: a change to the words of Updates runs the update tests on both systems", () => {
    for (const file of ["packages/ui/src/Updates.tsx", "packages/ui/src/update-restart.ts"])
      for (const event of ["pull_request", "merge_group", "push"])
        expect(plan({ event, files: [file] }).plan, `${file} on ${event}`).toMatchObject({
          macos: true,
          windows: true,
        });
  });

  it("#309: a change to the update helper or its guard's test runs the guard on Windows", () => {
    for (const file of [
      "apps/desktop/src/main/windows-install.ts",
      "apps/desktop/src/main/inspect-update-file.ts",
      "apps/desktop/src/main/private-update-directory.ts",
      "apps/desktop/test/update/windows-install-guard.test.ts",
    ])
      for (const event of ["pull_request", "merge_group", "push"])
        expect(plan({ event, files: [file] }).plan.windows, `${file} on ${event}`).toBe(true);
  });

  it("runs the Windows job for the desktop app's engine process and the suites of it that job runs", () => {
    const unitAndWindows = { ...UNIT_ONLY, code: true, windows: true };
    expect(pr(["apps/desktop/test/engine-process.test.ts"])).toEqual(unitAndWindows);
    expect(pr(["apps/desktop/test/engine-utility.test.ts"])).toEqual(unitAndWindows);
    // Every installer bundles the engine. The web host runs it too.
    expect(pr(["apps/desktop/src/engine/process.ts"])).toEqual({
      ...unitAndWindows,
      "windows-package": true,
      "e2e-engine": true,
      macos: true,
      "macos-package": true,
      "linux-package": true,
      "linux-launch": true,
    });
    expect(pr(["apps/desktop/src/engine/utility.ts"])).toEqual({
      ...unitAndWindows,
      "windows-package": true,
      "e2e-engine": true,
      macos: true,
      "macos-package": true,
      "linux-package": true,
      "linux-launch": true,
    });
    // A desktop unit test the Windows job doesn't run runs only lint, typecheck and unit tests.
    expect(pr(["apps/desktop/test/engine-runtime.test.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
  });

  it("#4005: runs the Windows and macOS jobs for the first window's probe and the trial files it loads, and not for the rest of the trial", () => {
    const unitAndWindows = { ...UNIT_ONLY, code: true, windows: true };
    expect(pr(["apps/desktop/test/windows-trial-native.test.ts"])).toEqual(unitAndWindows);
    // The update tests, which both desktop jobs run, walk the first window with the probe.
    for (const file of [
      "e2e-packaged/windows-beta/first-window.ts",
      "e2e-packaged/windows-beta/app.ts",
      "e2e-packaged/real-update/verdict.ts",
    ])
      expect(pr([file]), file).toEqual({ ...unitAndWindows, "windows-package": true, macos: true });
    // The probe imports neither the trial nor its unit test, which the unit job runs.
    for (const file of [
      "e2e-packaged/windows-beta/trial.ts",
      "e2e-packaged/windows-beta/installed.ts",
    ])
      expect(pr([file]), file).toEqual({ ...UNIT_ONLY, code: true, "windows-package": true });
    expect(pr(["apps/desktop/test/windows-trial.test.ts"])).toEqual({ ...UNIT_ONLY, code: true });
    // A draft still runs only the quick jobs.
    expect(pr(["e2e-packaged/windows-beta/first-window.ts"], { quick: true })).toEqual({
      ...UNIT_ONLY,
      code: true,
    });
  });

  it("#2761: only a single existing browser spec can narrow its suite on a pull request", () => {
    const file = "visual/credits.visual.spec.ts";
    const engine = "e2e-engine/tasks.spec.ts";
    for (const event of ["pull_request", "merge_group"]) {
      for (const path of [file, engine]) {
        const run = { event, files: [path] };
        expect(browserSpec(run, () => true)).toBe(path);
        expect(browserSpec(run, () => false)).toBe("");
        expect(unitJobs(run, () => true).shards).toEqual([1]);
        expect(unitJobs(run, () => false).shards).toHaveLength(8);
      }
      for (const files of [
        null,
        [],
        [file, engine],
        [file, "visual/fixture.ts"],
        [file, "visual/old.spec.ts"],
        ["test/example.spec.ts"],
        ["visual/../other.spec.ts"],
        ["visual/a\nkey=value.spec.ts"],
      ])
        expect(browserSpec({ event, files }, () => true)).toBe("");
    }
    for (const event of ["push", "workflow_dispatch", "schedule"])
      expect(browserSpec({ event, files: [file] }, () => true)).toBe("");
  });

  it("#2761: scene checks follow the PNG reader independently of icon generation", () => {
    const reader = "tools/brand/src/png.ts";
    expect(pr([reader])).toMatchObject({ visual: true, "e2e-engine": false });
    expect(siteOnly([reader, "site/index.html"])).toBe(false);
    expect(pr(["tools/brand/src/make-icons.ts"]).visual).toBe(false);
  });

  it("#2761: a website change runs its browser checks without starting the app suite", () => {
    for (const path of ["site/index.html", "site/creatures.js", "site/assets/picture.png"]) {
      expect(pr([path])).toEqual({ ...UNIT_ONLY, code: true, typecheck: false, visual: true });
      expect(siteOnly([path, "docs/guide.md", "test/site-seo.test.ts"])).toBe(true);
      expect(siteOnly([path, "packages/ui/src/App.tsx"])).toBe(false);
    }
    expect(siteOnly(["site/install.sh"])).toBe(false);
    expect(siteOnly(["visual/fixture.ts"])).toBe(false);
    expect(siteOnly(null)).toBe(false);
    expect(siteOnly(undefined)).toBe(false);
    expect(siteOnly([])).toBe(false);
    expect(workflow.jobs["visual-linux"]).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          run: "pnpm visual --reporter=list,github",
          name: "Run pnpm visual --reporter=list,github (${{ needs.changes.outputs.visual-light || 'all' }} ${{ matrix.shard }}/${{ strategy.job-total }})",
          env: expect.objectContaining({
            CLAWTRATE_VISUAL_SITE_ONLY: "${{ needs.changes.outputs.site-only }}",
          }),
        }),
      ]),
    });
  });

  it("#2761: every visual check that opens a website file runs in the website job", () => {
    const readers = repoFiles.filter(
      (file) =>
        file.startsWith("visual/") &&
        file.endsWith(".ts") &&
        readFileSync(join(ROOT, file), "utf8").includes("../site/"),
    );
    expect(readers).toContain("visual/site-examples.visual.spec.ts");
    for (const reader of readers) expect(reader).toMatch(/^visual\/site-[^/]+\.visual\.spec\.ts$/);
  });

  it("skips unaffected browser and typecheck jobs for the installer, workflows, packaging, main, visual, e2e-engine and tools", () => {
    expect(pr(["site/install.sh"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      typecheck: false,
      engine: true,
    });
    for (const path of [
      ".github/dependabot.yml",
      ".github/scripts/windows-trial-build.sh",
      ".github/workflows/engine-real-update.yml",
      ".github/workflows/full-checks.yml",
      ".github/workflows/site.yml",
      ".github/workflows/testflight.yml",
      ".github/workflows/windows-beta-trial.yml",
      ".github/workflows/windows-beta.yml",
    ]) {
      expect(pr([path]), path).toEqual({ ...UNIT_ONLY, code: true, typecheck: false });
      expect(pr([path, ".github/workflows/ci.yml"]), path).toEqual(ALL);
    }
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
      macos: true,
      "macos-package": true,
      windows: true,
      "windows-package": true,
      "linux-package": true,
      "linux-launch": true,
    });
    expect(pr(["apps/desktop/packaging/build.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      macos: true,
      "macos-package": true,
      windows: true,
      "windows-package": true,
      "linux-package": true,
      "linux-launch": true,
      engine: true,
    });
    expect(pr(["packages/chat-service/src/handler.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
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
    // Loaded before each unit test file, on the Mac and Windows too.
    expect(pr(["test/own-folders.ts"])).toMatchObject({ code: true, macos: true, windows: true });
    expect(pr(["test/run-temp.ts"])).toEqual({
      ...UNIT_ONLY,
      code: true,
      older: true,
      "e2e-engine": true,
      macos: true,
      windows: true,
    });
  });

  it("#2761: Electron changes keep native checks and run only the browser suites that load them", () => {
    for (const event of ["pull_request", "merge_group", "push"]) {
      const jobs = (...files: string[]) => plan({ event, files }).plan;
      const entry = "apps/desktop/src/main/index.ts";
      for (const file of [
        entry,
        "apps/desktop/src/main/update/install.ts",
        "apps/desktop/electron.vite.config.ts",
      ])
        expect(jobs(file), file).toMatchObject({
          test: true,
          typecheck: true,
          macos: true,
          windows: true,
          "macos-package": true,
          "windows-package": true,
          "linux-launch": true,
          visual: false,
          "e2e-engine": false,
        });
      for (const input of ["notifications.ts", "machines/tailscale-check.ts", "new/driver.ts"])
        expect(jobs(entry, "apps/desktop/src/main/" + input)["e2e-engine"], input).toBe(true);
      expect(jobs(entry, "packages/ui/src/Shell.tsx")).toMatchObject({
        visual: true,
        "e2e-engine": true,
      });
      // The fixture uses the font plugin, and the page-fence spec reads the HTML directly.
      for (const file of [
        "apps/desktop/src/renderer/interface-font.ts",
        "apps/desktop/src/renderer/index.html",
      ])
        expect(jobs(file), file).toMatchObject({ visual: true, "e2e-engine": true });
      for (const file of [
        ".github/scripts/warm-preview.ts",
        "apps/desktop/vite.web.config.ts",
        "apps/desktop/src/renderer/main.tsx",
        "apps/desktop/src/renderer/bridge-web.ts",
        "apps/desktop/src/renderer/bridge-desktop.ts",
      ])
        expect(jobs(file), file).toMatchObject({ test: true, visual: false, "e2e-engine": true });
      for (const file of [".github/scripts/test-keychain.ts", ".github/scripts/stale-drafts.mjs"])
        expect(jobs(file), file).toMatchObject({ test: true, visual: false, "e2e-engine": false });
      expect(jobs(".github/scripts/install-browser.sh")).toMatchObject({
        visual: true,
        "e2e-engine": true,
      });
    }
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
    expect(pr(tests)).toEqual({ ...UNIT_ONLY, code: true, windows: true, macos: true });
    const source = "packages/engine/src/wire/frames.ts";
    expect(pr([...tests, source])).toEqual(pr([source]));
  });

  it("#2761: the engine client's test helpers stay in unit checks and its source keeps both browser suites", () => {
    const helper = "packages/engine-client/test/engine.ts";
    const test = "packages/ui/test/search-palette-engine-mounted.test.ts";
    const source = "packages/engine-client/src/client.ts";
    const client = unitJobs({ event: "pull_request", files: [helper] });
    expect(client.shards).toHaveLength(5);
    for (const event of ["pull_request", "merge_group"]) {
      const run = { event, files: [helper, test] };
      // And the windows job, whose check of With Tailscale to a second app loads the helper.
      expect(plan(run).plan).toEqual({ ...UNIT_ONLY, code: true, windows: true });
      expect(unitJobs(run)).toEqual(client);
      expect(unitJobs({ event, files: [source] })).toEqual(client);
      expect(
        unitJobs({
          event,
          files: [source, "apps/mobile/tsconfig.node.json", "test/ios-jobs.test.ts"],
        }),
      ).toEqual(client);
      expect(plan({ event, files: [helper, source] }).plan).toMatchObject({
        visual: true,
        "e2e-engine": true,
      });
    }
  });

  it("runs every job but those its own lists leave out for a shared file", () => {
    expect(pr(["packages/ui/src/Shell.tsx"])).toEqual({
      ...ALL,
      older: false,
      macos: false,
      "macos-package": false,
      windows: false,
      "windows-package": false,
      "linux-package": false,
      "linux-launch": false,
      engine: false,
    });
    expect(pr(["packages/ui/src/notify.ts"])).toEqual({
      ...ALL,
      older: false,
      macos: false,
      "macos-package": false,
      "linux-package": false,
      "linux-launch": false,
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
    expect(plan({ event: "workflow_dispatch", inputs: {} }).plan).toEqual({
      ...ALL,
      macos: false,
      "macos-package": false,
    });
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
  const tests = repoFiles.filter(unitTestFile);

  it("#2761: overlapping CI checks each see every import in their own scope", () => {
    const entry = "apps/desktop/src/fixture/main.tsx";
    const local = reached([entry]);
    const walk = () => {
      const edges: string[] = [];
      const files = reached([entry], {
        packages: true,
        onImport: (from, to) => edges.push(`${from} -> ${to}`),
      });
      return { files, edges };
    };
    const first = walk();
    expect([...local].some((file) => file.startsWith("packages/"))).toBe(false);
    expect(first.files).toContain("packages/core/src/index.ts");
    expect(first.edges.length).toBeGreaterThan(0);
    expect(reached([entry])).toEqual(local);
    expect(walk()).toEqual(first);
  });

  it("#2761: edits confined to unit tests run those entries and their readers", () => {
    const files = [
      "packages/core/test/no-reply.test.ts",
      "apps/mobile/test/composer.test.ts",
      "packages/engine/test/bots/record.test.ts",
      "packages/ui/test/search-palette-engine-mounted.test.ts",
      "packages/engine/test/page-preview-recovery.test.ts",
      "test/processes.test.ts",
    ];
    const guards = [
      "test/ci-*.test.ts",
      "test/addresses.test.ts",
      "test/lint-guardrails.test.ts",
      "test/no-machine-openclaw.test.ts",
      "test/parity.test.ts",
      "test/run-temp.test.ts",
      "apps/desktop/test/no-home-paths.test.ts",
      "tools/credits/test/credits.test.ts",
    ];
    for (const guard of guards) expect(tests.some(globMatcher(guard)), guard).toBe(true);
    for (const event of ["pull_request", "merge_group"]) {
      expect(unitJobs({ event, files })).toEqual({ shards: [1], paths: [...guards, ...files] });
      expect(unitJobs({ event, files }, (file) => file !== files[1]).shards).toHaveLength(8);
      for (const file of tests.filter((file) => file !== "test/ios-jobs.test.ts")) {
        const units = unitJobs({ event, files: [file] });
        expect(units.paths, file).toEqual([...new Set([...guards, file])]);
      }
    }

    // A shared helper must never look like a standalone test.
    const imports: string[] = [];
    reached(tests, {
      packages: true,
      onImport(from, to) {
        if (unitTestFile(to) || to === "apps/mobile/simulator/ios.test.ts")
          imports.push(`${from} imports ${to}`);
      },
    });
    expect(imports).toEqual([]);
  });

  it("#2761: changes to the check scripts run the repository suite and all its outside readers", () => {
    const files = [
      "tools/check-changed.ts",
      "test/check-changed.test.ts",
      "docs/development/testing.md",
    ];
    const selected = unitJobs({ event: "pull_request", files });
    expect(selected.shards).toEqual([1]);
    const matches = selected.paths.map(globMatcher);
    const included = (file: string) => matches.some((match) => match(file));
    expect(tests.filter((file) => file.startsWith("test/")).every(included)).toBe(true);
    expect(included("apps/desktop/test/no-home-paths.test.ts")).toBe(true);
    expect(included("tools/credits/test/credits.test.ts")).toBe(true);

    const omitted = tests.filter((file) => !included(file));
    expect(omitted).toContain("packages/engine/test/built.test.ts");
    const imports = reached(omitted, { packages: true });
    for (const event of ["pull_request", "merge_group"]) {
      for (const file of [
        "test/ci-gate.ts",
        "tools/lint.ts",
        "tools/typecheck.ts",
        ".github/scripts/ci-plan.ts",
        ".github/scripts/changed-files.ts",
        ".github/scripts/queue-checks.ts",
      ])
        expect(unitJobs({ event, files: [file] }), file).toEqual(selected);
      expect(unitJobs({ event, files }, () => false).shards).toHaveLength(8);
      for (const file of [
        "test/run-temp.ts",
        "test/temp-dir.ts",
        "tools/scripted-files.ts",
        "vitest.config.ts",
      ])
        expect(unitJobs({ event, files: [...files, file] }).shards, file).toHaveLength(8);
      const test = "packages/engine/test/built.test.ts";
      expect(unitJobs({ event, files: [...files, test] }).paths).toContain(test);
    }
    expect(unitJobs({ event: "push", files }).shards).toHaveLength(8);
    expect(
      [...imports].filter(
        (file) =>
          !unitTestFile(file) &&
          unitJobs({ event: "merge_group", files: [file, ...files] }, () => true).shards.length ===
            1,
      ),
    ).toEqual([]);
  });

  it("#2761: a Simulator test edit lists the checks on Linux and leaves shared iPhone code in the full phone run", () => {
    const suite = "apps/mobile/simulator/ios.test.ts";
    const test = "apps/mobile/test/composer.test.ts";
    for (const event of ["pull_request", "merge_group"]) {
      const run = { event, files: [suite] };
      const { shards, paths } = unitJobs(run);
      expect(shards).toEqual([1]);
      expect(paths).toContain("test/ios-jobs.test.ts");
      expect(paths).not.toContain(suite);
      expect(unitJobs({ event, files: [suite, test] }).paths).toEqual([...paths, test]);
      expect(unitJobs(run, () => false).shards).toHaveLength(8);
      for (const file of ["apps/mobile/simulator/harness.ts", "apps/mobile/src/App.tsx"])
        expect(unitJobs({ event, files: [suite, file] }).shards).toHaveLength(3);
    }
    expect(unitJobs({ event: "push", files: [suite] }).shards).toHaveLength(8);
  });

  it("#2761: Vitest filters never interpret a changed file name as a pattern or another output", () => {
    const path = "packages/core/test/";
    const files = (name: string) => [`${path}${name}.test.ts`];
    for (const changed of [
      ...["*", "?", "[ab]", "a,b", "a\nb", "../a", "a/../b", "a\\b", "a".repeat(512)].map(files),
      Array.from({ length: 9 }, (_, i) => `${path}t${i}.test.ts`),
      [`${path}helper.ts`, ...files("valid")],
    ])
      expect(unitJobs({ event: "pull_request", files: changed }, () => true).paths).toEqual([]);
  });

  it("#2761: browser tests and records keep the repository, privacy and recovery checks", () => {
    const paths = ["test/**/*.test.ts", "apps/desktop/test/no-home-paths.test.ts"];
    const visual = "visual/credits.visual.spec.ts";
    const engine = "e2e-engine/tasks.spec.ts";
    const record = "visual/baselines/linux/credits-open-dark-1440.aria.yml";
    for (const event of ["pull_request", "merge_group"]) {
      for (const file of ["e2e-packaged/console-close.spec.ts", "e2e-updates/updates.spec.ts"]) {
        const run = { event, files: [file] };
        expect(unitJobs(run)).toEqual({ shards: [1], paths });
        expect(unitJobs(run, () => false).shards).toHaveLength(8);
        expect(browserSpec(run)).toBe("");
      }
      for (const file of ["e2e-packaged/windows.ts", "e2e-updates/global-setup.ts"])
        expect(unitJobs({ event, files: [file] }).shards).toHaveLength(8);
      for (const files of [
        [visual],
        [engine],
        [record],
        [visual, "visual/fixture.ts", record],
        [engine, "e2e-engine/seed.ts"],
        [visual, engine],
      ]) {
        const run = { event, files };
        expect(unitJobs(run)).toEqual({ shards: [1], paths });
        expect(unitJobs(run, (file) => file !== files[0]).shards).toHaveLength(8);
        if (files.length > 1) expect(browserSpec(run, () => true)).toBe("");
      }
      expect(plan({ event, files: [engine, visual] }).plan).toMatchObject({
        "e2e-engine": true,
        visual: true,
      });
    }
    const selected = paths.map(globMatcher);
    const omitted = tests.filter((file) => !selected.some((match) => match(file)));
    expect(omitted).toContain("packages/engine/test/built.test.ts");
    const imports = reached(omitted, { packages: true });
    expect([...imports].filter((file) => file.endsWith(".spec.ts"))).toEqual([]);
    expect(inside(["visual/**", "e2e-engine/**"], imports)).toEqual([]);
  });

  it("#2761: a phone edit checks the phone, repository rules and other readers", () => {
    const phone = unitJobs({ event: "pull_request", files: ["apps/mobile/src/App.tsx"] });
    expect(phone.shards).toEqual([1, 2, 3]);
    const matches = phone.paths.filter((path) => !path.startsWith("!")).map(globMatcher);
    const excluded = phone.paths
      .filter((path) => path.startsWith("!"))
      .map((path) => path.slice(1));
    expect(excluded).toEqual([
      "test/packaged-overlay-diagnostics.test.ts",
      "test/visual-light.test.ts",
      "test/visual-pictures.test.ts",
    ]);
    for (const path of excluded) expect(tests).toContain(path);
    const selected = (file: string) =>
      !excluded.includes(file) && matches.some((match) => match(file));
    for (const file of [
      "apps/mobile/test/new.test.ts",
      "packages/engine-client/test/link.test.ts",
      "test/parity.test.ts",
      "test/ci-ios-gate.test.ts",
      "test/ios-jobs.test.ts",
      "test/ci-plan.test.ts",
      "apps/desktop/test/no-home-paths.test.ts",
      "tools/credits/test/credits.test.ts",
    ])
      expect(selected(file), file).toBe(true);

    for (const match of matches) expect(tests.some(match)).toBe(true);
    const omitted = tests.filter((file) => !selected(file));
    expect(needsChrome("unit", "1/1", "", () => tests.filter(selected))).toBe(false);
    expect(omitted).toContain("packages/engine/test/built.test.ts");
    const imports = reached(omitted, { packages: true });
    expect(
      inside([...MOBILE_PATHS, "test/ios-jobs.test.ts", "test/ci-ios-gate.test.ts"], imports),
    ).toEqual([]);
  });

  it("#2761: a verified repository run leaves every workspace test outside it on main", () => {
    const spec = "e2e-engine/tasks.spec.ts";
    const script = "tools/check-changed.ts";
    const packageTest = "packages/engine/test/built.test.ts";
    for (const files of [[spec], [script, "test/check-changed.test.ts"], [script, packageTest]]) {
      const queued = unitJobs({ event: "merge_group", files });
      const run = { event: "push", files };
      const decision = plan(run);
      const jobs = queueCandidates(run, decision.plan);
      expect(jobs).toContain("repository");
      useQueueChecks(decision, jobs, "verified");
      const rest = decision.remainingUnits!;
      expect(rest.shards).toHaveLength(7);
      expect(rest.paths).toEqual([]);
      expect(rest.exclude).toEqual([
        "test/**/*.test.ts",
        "apps/desktop/test/no-home-paths.test.ts",
      ]);
      const before = queued.paths.map(globMatcher);
      const excluded = rest.exclude!.map(globMatcher);
      for (const file of tests.filter((path) => excluded.some((match) => match(path))))
        expect(
          before.some((match) => match(file)),
          file,
        ).toBe(true);
    }
    for (const files of [[packageTest], ["test/ci-plan.test.ts"], ["README.md"]]) {
      const run = { event: "push", files };
      expect(queueCandidates(run, plan(run).plan)).not.toContain("repository");
    }
  });

  it("#2761: an iPhone edit leaves desktop Playwright checks for main and covers each test once", () => {
    const files = ["apps/mobile/src/App.tsx"];
    const phone = unitJobs({ event: "merge_group", files });
    expect(QUEUE_JOBS.phone).toEqual(phone.shards.map((n) => `test (${n})`));
    const run = { event: "push", files };
    const decision = plan(run);
    useQueueChecks(decision, queueCandidates(run, decision.plan), "verified");
    const rest = decision.remainingUnits!;
    expect(rest.shards).toHaveLength(6);
    const included = rest.paths.map(globMatcher);
    const excluded = rest.exclude!.map(globMatcher);
    const queued = phone.paths.filter((path) => !path.startsWith("!")).map(globMatcher);
    for (const file of tests) {
      const before = queued.some((match) => match(file)) && !phone.paths.includes("!" + file);
      const after = included.some((match) => match(file)) && !excluded.some((match) => match(file));
      expect(Number(before) + Number(after), file).toBe(1);
    }
    for (const path of phone.paths.filter((entry) => entry.startsWith("!")))
      expect(rest.paths).toContain(path.slice(1));
  });

  it("#2761: the Simulator workflow and its gate keep the iPhone checks", () => {
    const workflow = ".github/workflows/ios.yml";
    const gate = "test/ci-ios-gate.test.ts";
    const source = "apps/mobile/simulator/jobs.ts";
    const phone = unitJobs({ event: "pull_request", files: [source] });
    for (const event of ["pull_request", "merge_group"]) {
      for (const files of [
        [workflow],
        [source, gate],
        [workflow, gate, source, "test/ios-jobs.test.ts"],
      ]) {
        expect(unitJobs({ event, files })).toEqual(phone);
        expect(plan({ event, files }).plan.test).toBe(true);
      }
      expect(unitJobs({ event, files: [gate] }).shards).toEqual([1]);
      for (const shared of [".github/workflows/ci.yml", "packages/core/src/state.ts"])
        expect(unitJobs({ event, files: [workflow, shared] }).shards).toHaveLength(8);
    }
  });

  it("#2761: the iPhone test projects and Simulator job list keep the phone checks", () => {
    const source = "apps/mobile/test/composer.test.ts";
    const phone = unitJobs({ event: "pull_request", files: ["apps/mobile/src/App.tsx"] });
    for (const event of ["pull_request", "merge_group"]) {
      for (const file of [
        "apps/mobile/tsconfig.node.json",
        "apps/mobile/tsconfig.render.json",
        "test/ios-jobs.test.ts",
      ]) {
        expect(repoFiles).toContain(file);
        const run = { event, files: [source, file] };
        expect(unitJobs(run)).toEqual(phone);
        expect(plan(run).plan).toMatchObject({ lint: true, typecheck: true, test: true });
      }
    }
  });

  it("#2761: desktop changes keep every phone test that reads the changed files", () => {
    const files = [
      "packages/ui/src/Composer.tsx",
      "packages/ui/src/styles/app.css",
      "packages/ui/test/chat-blocks.test.ts",
      "e2e-engine/tasks.spec.ts",
      "visual/messages.visual.spec.ts",
      "visual/baselines/linux/messages-thread-dark-1440.aria.yml",
      "docs/development/releases.md",
    ];
    const run = { event: "pull_request" as const, files };
    const units = unitJobs(run);
    expect(units.shards).toEqual([1, 2, 3, 4]);
    expect(QUEUE_JOBS.desktop).toEqual(units.shards.map((n) => `test (${n})`));
    // Main can exclude these exact patterns only because the queue includes every match.
    expect(units.paths.some((path) => path.startsWith("!"))).toBe(false);
    const host = "apps/desktop/src/host/google.ts";
    expect(unitJobs({ ...run, files: [host] })).toEqual(units);
    expect(unitJobs({ ...run, files: ["packages/ui/src/appearance/scene.ts"] })).toEqual(units);
    expect(unitJobs({ event: "merge_group", files })).toEqual(units);
    expect(plan(run).plan).toMatchObject({ typecheck: true, visual: true, "e2e-engine": true });
    const matches = units.paths.map(globMatcher);
    const selected = (file: string) => matches.some((match) => match(file));
    for (const match of matches) expect(tests.some(match)).toBe(true);
    // Some checks read styles, docs or the source tree from disk without an import.
    for (const file of [
      "apps/mobile/test/design.test.ts",
      "apps/mobile/test/bot-files.test.ts",
      "apps/mobile/test/own-pictures.test.ts",
      "apps/desktop/test/no-home-paths.test.ts",
      "packages/ui/test/colour-literals.test.ts",
      "packages/engine/test/google.test.ts",
      "packages/engine/test/google-passed-on.test.ts",
      "packages/engine/test/google-asks.test.ts",
      "packages/engine/test/google-tools.test.ts",
      "packages/engine/test/google-models.test.ts",
      "test/parity.test.ts",
      ...TESTED_DOCS.values(),
    ])
      expect(selected(file), file).toBe(true);
    const omitted = tests.filter((file) => !selected(file));
    expect(omitted).toContain("apps/mobile/test/held-tasks.test.ts");
    const inputs = reached(omitted, { packages: true });
    expect(
      [...inputs].filter((file) => unitJobs({ ...run, files: [host, file] }) === units),
    ).toEqual([]);
    // The phone also compares the two apps' words and colours by reading source files.
    for (const path of inputs) {
      if (!path.startsWith("apps/mobile/") || !/\.tsx?$/.test(path)) continue;
      const source = readFileSync(join(ROOT, path), "utf8");
      if (!/["'](?:node:)?fs(?:\/promises)?["']/.test(source)) continue;
      const references = source
        .split("\n")
        .filter(
          (line) =>
            /packages\/ui\/|apps\/desktop\/|\.\.\/desktop\//.test(line) &&
            !/\bfrom\s+["']/.test(line),
        );
      expect(references, path).toEqual([]);
    }
    const push = { ...run, event: "push" };
    const decision = plan(push);
    useQueueChecks(decision, queueCandidates(push, decision.plan), "verified");
    expect(decision.remainingUnits).toEqual({
      shards: [1, 2, 3, 4, 5],
      paths: [],
      exclude: units.paths,
    });
  });

  it("#2761: shared logic and mixed client edits still check both apps", () => {
    const run = { event: "pull_request", files: ["packages/ui/src/format.ts"] };
    const units = unitJobs(run);
    expect(units.shards).toEqual([1, 2, 3, 4, 5]);
    expect(QUEUE_JOBS.client).toEqual(units.shards.map((n) => `test (${n})`));
    for (const file of [
      "apps/mobile/src/App.tsx",
      "packages/engine-client/src/client.ts",
      ...run.files,
    ])
      expect(unitJobs({ ...run, files: ["apps/desktop/src/host/google.ts", file] })).toEqual(units);
    expect(units.paths.some((path) => path.startsWith("!"))).toBe(false);
    const matches = units.paths.map(globMatcher);
    const omitted = tests.filter((file) => !matches.some((match) => match(file)));
    expect(omitted).toContain("packages/engine/test/built.test.ts");
    expect(omitted).not.toContain("apps/mobile/test/held-tasks.test.ts");
    const inputs = reached(omitted, { packages: true });
    expect(
      [...inputs].filter((file) =>
        /^(?:apps\/(?:desktop|mobile)|packages\/(?:ui|engine-client)|visual|e2e-engine)\//.test(
          file,
        ),
      ),
    ).toEqual([]);
  });

  it("#2761: guide changes share a single job and keep their readers in a phone change", () => {
    const files = [
      "docs/development/releases.md",
      "docs/development/packaging.md",
      "docs/decisions.md",
    ];
    const docs = unitJobs({ event: "merge_group", files });
    expect(docs.shards).toEqual([1]);
    expect(docs.paths.filter((file) => file.includes("candidate-runbook"))).toHaveLength(1);
    expect(docs.paths).toContain("apps/desktop/test/documented-bounds.test.ts");
    const phone = unitJobs({
      event: "pull_request",
      files: [...files, "apps/mobile/test/new.test.ts"],
    });
    expect(phone.paths).toEqual(expect.arrayContaining(docs.paths));
  });

  it("#2761: mixed changes, settings, main and unknown diffs keep the full unit run", () => {
    const phone = "apps/mobile/src/old.ts";
    const all = { shards: [1, 2, 3, 4, 5, 6, 7, 8], paths: [] };
    for (const files of [
      null,
      [phone, "packages/core/src/state.ts"],
      [phone, "test/visual-light.test.ts"],
      [phone, "test/packaged-overlay-diagnostics.test.ts"],
      [phone, "e2e-packaged/overlay-diagnostics.ts"],
      [phone, "apps/mobile/tsconfig.json"],
      [phone, "apps/mobile/tsconfig.other.json"],
      ["packages/ui/src/Composer.tsx", "packages/core/src/state.ts"],
      ["packages/ui/src/Composer.tsx", "visual/fixture.ts"],
      ["visual/fixture.ts", "visual/assets/moving/loop.gif"],
      ["visual/baselines/linux/home.aria.yml", "visual/durations.json"],
      ["visual/../outside.ts"],
      ["e2e-engine/scripts/config.ts"],
      ["packages/ui/tsconfig.test.json"],
      ["packages/ui/src/app.css", "apps/desktop/package.json"],
      ["apps/desktop/src/main/index.ts", "packages/engine/src/start.ts"],
      ["packages/engine-client/src/client.ts", "packages/engine/src/start.ts"],
      ["packages/engine-client/package.json"],
      ["apps/desktop/test/main.test.ts", "apps/mobile/package.json"],
      ["apps/mobile/package.json"],
      ["apps/mobile/src/config.json"],
      ["apps/mobile/new.ts"],
      ["new/package.ts"],
    ])
      expect(unitJobs({ event: "pull_request", files }, () => true)).toEqual(all);
    for (const event of ["push", "schedule", "workflow_dispatch"])
      for (const file of [
        phone,
        "packages/core/test/steer-record.test.ts",
        "packages/ui/src/Composer.tsx",
        "packages/engine-client/test/engine.ts",
        "packages/engine-client/src/client.ts",
        "visual/fixture.ts",
        "visual/baselines/linux/credits-open-dark-1440.aria.yml",
        "e2e-engine/seed.ts",
      ])
        expect(unitJobs({ event, files: [file] })).toEqual(all);
  });

  it("#2761: every input of the released-client checks schedules the compatibility job", () => {
    const imports = reached(
      [
        "vitest.older-clients.config.ts",
        "test/run-temp.ts",
        "packages/engine/test/older-clients.connected.ts",
        "packages/engine-client/test/older-engine.connected.ts",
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

  // An edit to a spec that another file imports would affect both files.
  const browserWalk = {
    packages: true,
    onImport(from: string, to: string) {
      if (to.endsWith(".spec.ts"))
        throw new Error(`${from} imports ${to}. Move the shared code into a helper.`);
    },
  };

  const visualEntries = [
    "playwright.visual.config.ts",
    "apps/desktop/vite.fixture.config.ts",
    "apps/desktop/src/fixture/main.tsx",
    ...tracked("visual/*.ts", "visual/**/*.ts"),
  ];
  const e2eEngineEntries = [
    "playwright.engine.config.ts",
    "apps/desktop/vite.web.config.ts",
    ...tracked("e2e-engine/*.ts"),
    "apps/desktop/src/web-host/main.ts",
    ...tracked("apps/desktop/src/renderer/*.ts", "apps/desktop/src/renderer/*.tsx"),
  ];

  it("the screenshot fixture loads only VISUAL_ENGINE_PATHS of the engine's packages, no iPhone code and none of NO_VISUAL_PATHS outside VISUAL_SHARED_PATHS", () => {
    const visual = reached(visualEntries, browserWalk);
    const listed = VISUAL_ENGINE_PATHS.map(globMatcher);
    expect(
      inside(engineOrMobile, visual).filter((file) => !listed.some((test) => test(file))),
    ).toEqual([]);
    expect(inside(NO_VISUAL_PATHS, visual).sort()).toEqual([...VISUAL_SHARED_PATHS].sort());
    for (const path of VISUAL_ENGINE_PATHS) expect(repoFiles, `${path} exists`).toContain(path);
  });

  it("e2e-engine loads none of NO_E2E_ENGINE_PATHS outside E2E_ENGINE_SHARED_PATHS", () => {
    const e2eEngine = reached(e2eEngineEntries, browserWalk);
    const shared = inside(NO_E2E_ENGINE_PATHS, e2eEngine);
    expect(shared.sort()).toEqual([...E2E_ENGINE_SHARED_PATHS].sort());
    expect(inside(MOBILE_PATHS, e2eEngine)).toEqual([]);
    for (const file of shared) expect(pr([file])["e2e-engine"], file).toBe(true);
  });

  it("#2761: an edit to a package's tests runs every job that loads the file and no other", () => {
    const tests = (job: string) =>
      workflow.jobs[job]!.steps.flatMap((step) => step.run?.match(/[\w./-]+\.test\.ts/g) ?? []);
    const app = [
      "apps/desktop/electron.vite.config.ts",
      "apps/desktop/src/main/index.ts",
      "apps/desktop/src/engine/utility.ts",
      "apps/desktop/src/preload/index.ts",
      ...tracked("apps/desktop/src/renderer/*.ts", "apps/desktop/src/renderer/*.tsx"),
      ...tracked("apps/desktop/packaging/*.ts"),
    ];
    const updates = [
      "vitest.config.ts",
      "test/run-temp.ts",
      "playwright.updates.config.ts",
      ...tracked("e2e-updates/*.ts"),
    ];
    const entries: Partial<Record<keyof Plan, string[]>> = {
      // The connected suite reads its releases and starts its client by path.
      older: [
        "vitest.older-clients.config.ts",
        "test/run-temp.ts",
        ...tracked(
          "packages/engine/test/older-client*",
          "packages/engine/test/older-releases.json",
          "packages/engine-client/test/older-engine.connected.ts",
        ),
      ],
      macos: [...tests("macos"), ...updates, ...app],
      "macos-package": app,
      // The older records' check reads its record by path, and Kiro's and
      // OpenCode's start their stand-ins so.
      windows: [
        ...tests("windows"),
        ...tests("windows-engine"),
        ...tracked(":(glob)**/*.windows.test.ts"),
        "packages/engine/test/fixtures/waited-handoff-74.json",
        "packages/agents/test/acp/fake-kiro.mjs",
        "packages/agents/test/acp/fake-opencode.mjs",
        ...updates,
        ...app,
      ],
      "windows-package": ["playwright.packaged.config.ts", ...tracked("e2e-packaged/*.ts"), ...app],
      "linux-package": app,
      engine: [...tracked("packages/engine/scripts/*.ts"), "packages/engine/src/bin.ts", ...app],
      "e2e-engine": e2eEngineEntries,
      visual: visualEntries,
    };
    const files = tracked(`:(glob)${PACKAGE_TESTS}`);
    for (const [job, from] of Object.entries(entries)) {
      const loaded = reached(from, { packages: true });
      expect(
        files.filter((file) => pr([file])[job as keyof Plan]),
        job,
      ).toEqual(files.filter((file) => loaded.has(file)));
    }
    for (const file of files) expect(pr([file]), file).toMatchObject({ lint: true, test: true });
  });

  it("#3776: pnpm typecheck covers tests, iPhone fixtures and browser specs", async () => {
    await testProjects(ROOT, tracked("*.test.ts", "*.spec.ts", "apps/mobile/test/*.ts"));
  });

  it("NO_TYPECHECK_PATHS matches no tracked TypeScript file", () => {
    const tsFiles = new Set(tracked("*.ts", "*.tsx", "**/*.ts", "**/*.tsx"));
    expect(inside(NO_TYPECHECK_PATHS, tsFiles)).toEqual([]);
  });

  it("the engine's suite and the Windows job import no iPhone code", () => {
    const windows = [...NATIVE_JOBS.windows, "windows-package"]
      .flatMap((job) => workflow.jobs[job]!.steps)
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
      ...tracked(":(glob)**/*.windows.test.ts"),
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
  });
});

describe("ci.yml", () => {
  const jobs = Object.keys(workflow.jobs).filter((job) => job !== "changes" && job !== "check");

  it("#2761: the queue and main run the same native jobs with full packaging", () => {
    for (const [key, names] of Object.entries(NATIVE_JOBS)) {
      // A pull request's own Mac jobs (`-pr`) never run there.
      const group = Object.entries(SWITCHES).filter(
        ([id, output]) => output === key && !id.endsWith("-pr"),
      );
      const actual: string[] = [];
      for (const [id] of group) {
        const job = workflow.jobs[id]! as Job & {
          strategy?: { matrix: { include: { target: string; runner: string }[] } };
        };
        if (job.strategy) {
          const matrix = job.strategy.matrix;
          expect(Object.keys(matrix)).toEqual(["include"]);
          for (const { target, runner } of matrix.include)
            actual.push(
              job
                .name!.replace("${{ matrix.target }}", target)
                .replace("${{ matrix.runner }}", runner),
            );
        } else actual.push(job.name ?? id);
        // Only the PR build can opt out of a target or use fast compression.
        const definition = JSON.stringify(job)
          .replaceAll("${{ github.event_name == 'pull_request' && '1' || '' }}", "")
          .replace(" && github.event_name != 'pull_request'", "");
        expect(definition, id).not.toMatch(
          /\bgithub\.(?!com\b)|GITHUB_(?:EVENT|REF|HEAD_REF|BASE_REF)/i,
        );
      }
      expect(actual).toEqual(names);
    }
  });

  it("#2761: the queue and main run the same unit, engine and released-client checks", () => {
    // The matrix expressions and commands are checked against ci.yml below.
    const units = unitJobs({ event: "push", files: ["package.json"] });
    expect(units.paths).toEqual([]);
    expect(QUEUE_JOBS.test).toEqual(units.shards.map((n) => `test (${n})`));
    expect(QUEUE_JOBS["e2e-engine"]).toEqual([1, 2, 3, 4, 5, 6].map((n) => `e2e-engine (${n})`));
    expect(QUEUE_JOBS.older).toEqual(["older-clients"]);
    const released = workflow.jobs["older-clients"]!;
    const connected = released.steps.filter((step) =>
      step.run?.includes("pnpm test:older-clients"),
    );
    expect(connected).toHaveLength(1);
    const step = connected[0]!;
    expect("Run " + step.run!.split("\n")[0]).toBe(OLDER_STEP);
    expect(step.run).toContain("ran.numPassedTests");
    expect(step).not.toHaveProperty("continue-on-error");
    expect(released).not.toHaveProperty("continue-on-error");
    for (const id of ["test", "e2e-engine", "older-clients"]) {
      const job = workflow.jobs[id]!;
      expect(job.name).toBeUndefined();
      expect(JSON.stringify(job), id).not.toMatch(
        /\bgithub\.(?!com\b)|GITHUB_(?:EVENT|REF|HEAD_REF|BASE_REF)/i,
      );
    }
  });

  it("#2761: the local preview lists every pull request workflow with a path filter", () => {
    const filtered = tracked(".github/workflows/*.yml", ".github/workflows/*.yaml").filter(
      (file) => {
        const workflow = yaml.load(readFileSync(join(ROOT, file), "utf8")) as {
          on?: { pull_request?: { paths?: string[] } };
        };
        return workflow.on?.pull_request?.paths;
      },
    );
    expect(filtered).toEqual(
      Object.keys(PR_WORKFLOWS)
        .sort()
        .map((name) => `.github/workflows/${name}`),
    );
  });

  it("switches each job but the plan and the check by the plan's output", () => {
    expect(jobs.sort()).toEqual(Object.keys(SWITCHES).sort());
    for (const job of jobs) {
      const output = SWITCHES[job as keyof typeof SWITCHES];
      expect(workflow.jobs.changes).toMatchObject({
        outputs: { [output]: "${{ steps.plan.outputs." + output + " }}" },
      });
      // The Mac jobs come in pairs, one of them for pull requests (test/ci-macos-gate.test.ts).
      if (output === "macos" || output === "macos-package") continue;
      // The Linux packages are built once, then each is installed on its own architecture.
      const needs = job === "linux-package-install" ? ["changes", "linux-package"] : "changes";
      expect(workflow.jobs[job]!.needs, job).toEqual(needs);
      expect(workflow.jobs[job]!.if, job).toBe(`needs.changes.outputs.${output} == 'true'`);
    }
  });

  it("#2761: lint checks the whole tree on both a cache hit and a clean install", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    const steps = workflow.jobs.lint!.steps;
    const lint = steps.findIndex((step) => step.run === scripts.lint);
    expect(steps[lint]).toEqual({ run: "node tools/lint.ts" });
    const miss = "steps.tools.outputs.cache-hit != 'true'";
    expect(steps[lint - 1]).toEqual({
      if: miss,
      run: "pnpm install --filter . --frozen-lockfile --ignore-scripts",
    });
    expect(steps[lint - 2]).toMatchObject({ if: miss, uses: expect.stringMatching(/^pnpm\//) });
    expect(steps[lint - 3]).toMatchObject({
      id: "tools",
      uses: expect.stringMatching(/^actions\/cache\/restore@/),
      with: { path: "node_modules", key: expect.stringContaining("pnpm-lock.yaml") },
    });
    expect(steps[lint + 1]).toMatchObject({
      if: "github.event_name == 'push' && github.ref == 'refs/heads/main' && " + miss,
      uses: expect.stringMatching(/^actions\/cache\/save@/),
      with: { path: "node_modules", key: "${{ steps.tools.outputs.cache-primary-key }}" },
    });
  });

  it("#2761: the type job checks every project from nothing", () => {
    const steps = workflow.jobs.typecheck!.steps;
    expect(steps.at(-1)).toEqual({ run: "pnpm typecheck" });
    expect(JSON.stringify(steps)).not.toContain("actions/cache/");
  });

  it("#2761: plans from the event commits with only the scripts and package manifest checked out", () => {
    expect(workflow.jobs.changes!.steps[0]).toMatchObject({
      with: {
        "fetch-depth": 2,
        "sparse-checkout": "/.github/scripts/\n/package.json\n",
        "sparse-checkout-cone-mode": false,
      },
    });
    expect(workflow.jobs.changes!.steps.at(-1)).toMatchObject({
      env: {
        PR_HEAD: "${{ github.event.pull_request.head.sha }}",
        MERGE_GROUP_BASE: "${{ github.event.merge_group.base_sha }}",
        MERGE_GROUP_HEAD: "${{ github.event.merge_group.head_sha }}",
      },
    });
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
    // GitHub counts a skipped required check as passed, so only a full run may use its name.
    expect(check.name).toBe(
      "${{ needs.changes.outputs.quick == 'true' && 'quick checks' || 'check' }}",
    );
    expect(check.if).toBe("always()");
    expect([...(check.needs as string[])].sort()).toEqual(
      Object.keys(workflow.jobs)
        .filter((job) => job !== "check")
        .sort(),
    );
    expect(check.steps.at(-1)!.run).toBe("node .github/scripts/ci-plan.ts verdict");
  });

  it("#2761: a draft plans only the quick jobs until it is ready or labeled full checks", () => {
    const quick = { ...ALL };
    for (const job of Object.keys(ALL) as (keyof Plan)[])
      quick[job] = ["code", "lint", "typecheck", "test"].includes(job);
    expect(plan({ event: "pull_request", files: null, quick: true }).plan).toEqual(quick);
    expect(pr(["package.json"], { quick: true })).toEqual(quick);
    expect(pr(["package.json"], { quick: false })).toEqual(ALL);
    // It never adds a job the changed files do not need.
    expect(pr(["docs/README.md"], { quick: true })).toEqual(DOCS_ONLY);

    // GitHub reads `check` from the newest run of ci.yml, so a label must start another workflow.
    expect(workflow.on.pull_request).toEqual({
      types: ["opened", "synchronize", "reopened", "ready_for_review"],
    });
    const labeled = yaml.load(
      readFileSync(join(ROOT, ".github/workflows/full-checks.yml"), "utf8"),
    ) as { on: unknown; jobs: unknown };
    expect(labeled.on).toEqual({ pull_request: { types: ["labeled"] } });
    expect(labeled.jobs).toEqual({
      full: {
        if: "github.event.label.name == 'full checks' && github.event.pull_request.draft",
        uses: "./.github/workflows/ci.yml",
      },
    });
    expect(workflow.jobs.changes).toMatchObject({
      outputs: { quick: "${{ steps.plan.outputs.quick }}" },
    });
    expect(workflow.jobs.changes!.steps.at(-1)).toMatchObject({
      env: {
        QUICK:
          "${{ github.event.pull_request.draft == true && " +
          "!contains(github.event.pull_request.labels.*.name, 'full checks') }}",
      },
    });
  });

  it("#2761: browser jobs install the desktop and fixture tools without the iPhone toolchain", () => {
    const installs = (job: string) =>
      workflow.jobs[job]!.steps.map((step) => step.run).filter((run) =>
        run?.startsWith("pnpm install"),
      );
    for (const job of ["e2e-engine", "visual-linux"]) {
      expect(installs(job), job).toEqual([
        "pnpm install --filter . --filter '@clawtrate/desktop...' --filter '@clawtrate/brand...' --frozen-lockfile",
      ]);
    }
    for (const job of ["typecheck", "test"]) {
      expect(installs(job), job).toEqual(["pnpm install --frozen-lockfile"]);
    }
  });

  it("#2761: both browser suites share a versioned headless shell and check its libraries on cache hits", () => {
    const key =
      "playwright-shell-ubuntu24-${{ runner.arch }}-${{ hashFiles('node_modules/.pnpm/@playwright+test@*/node_modules/@playwright/test/package.json') }}";
    for (const job of ["e2e-engine", "visual-linux"]) {
      const steps = workflow.jobs[job]!.steps;
      const index = steps.findIndex((step) => step.run?.includes("install-browser.sh"));
      expect(steps[index - 1], job).toMatchObject({
        id: "playwright-cache",
        with: { path: "~/.cache/ms-playwright", key },
      });
      expect(steps[index], job).toEqual({
        run: 'bash .github/scripts/install-browser.sh "${{ steps.playwright-cache.outputs.cache-hit }}"',
      });
    }
    // No real package manager or system changes. A cache hit still needs the runner's libraries.
    const setup = (hit: string, libraries: string) =>
      execFileSync(
        "bash",
        [
          "-c",
          `
        PATH=
        find() { echo chrome-headless-shell; }
        ldd() { echo "$LIBRARIES"; }
        pnpm() { echo "$*"; }
        sudo() { while read -r line; do :; done; }
        timeout() { shift 2; "$@"; }
        node() { echo launch; }
        source .github/scripts/install-browser.sh "$HIT"
      `,
        ],
        {
          cwd: ROOT,
          env: { PATH: process.env.PATH, HOME: ".", HIT: hit, LIBRARIES: libraries },
          encoding: "utf8",
        },
      );
    expect(setup("", "ok")).toBe("exec playwright install --only-shell chromium\n");
    expect(setup("true", "ok")).toBe("");
    expect(setup("true", "libnss3.so => not found")).toBe(
      "exec playwright install-deps chromium\nlaunch\n",
    );
  });

  it("runs the engine's suite and evenly sharded unit tests with no OpenClaw or browser install", () => {
    expect(workflow.jobs.e2e).toBeUndefined();
    const runs = (job: string) => workflow.jobs[job]!.steps.map((step) => step.run);
    expect(runs("e2e-engine")).toContain("pnpm e2e:engine");
    expect(workflow.jobs.changes).toMatchObject({
      outputs: { "unit-scope": "${{ steps.plan.outputs.unit-scope }}" },
    });
    expect(workflow.jobs.test).toMatchObject({
      strategy: { matrix: { shard: "${{ fromJSON(needs.changes.outputs.unit-shards) }}" } },
      env: {
        CLAWTRATE_UNIT_FILES: "${{ needs.changes.outputs.unit-files }}",
        CLAWTRATE_TEST_EXCLUDE: "${{ needs.changes.outputs.unit-exclude }}",
      },
      steps: expect.arrayContaining([
        expect.objectContaining({
          name: "Run pnpm test --shard=${{ matrix.shard }}/${{ strategy.job-total }} (${{ needs.changes.outputs.unit-scope }})",
          run: "pnpm test --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
        }),
      ]),
    });
    expect(runs("test").join("\n")).not.toContain("openclaw@");
    expect(runs("test").join("\n")).not.toContain("install-browser.sh");
    expect(Object.keys(workflow.on).sort()).toEqual([
      "merge_group",
      "pull_request",
      "push",
      "schedule",
      "workflow_call",
      "workflow_dispatch",
    ]);
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.schedule).toEqual([{ cron: "17 6 * * *" }]);
  });

  it("#3202: only shards that exercise the real private preview start system Chrome", () => {
    const unit = (file: string) => needsChrome("unit", "2/8", "", () => [file]);
    expect(unit("packages/engine/test/app-check.test.ts")).toBe(true);
    expect(unit("packages/engine/test/tools.test.ts")).toBe(true);
    expect(unit("packages/engine/test/page-preview-recovery.test.ts")).toBe(true);
    // The slow-start check uses a stand-in browser.
    expect(unit("packages/engine/test/page-preview.test.ts")).toBe(false);
    expect(unit("packages/agents/test/engine-tools.test.ts")).toBe(false);
    const selected = [1, 2, 3, 4, 5, 6].filter((i) => needsChrome("engine", `${i}/6`, ""));
    expect(selected).toHaveLength(1);
    expect(needsChrome("engine", "1/1", "e2e-engine/system-preview.spec.ts")).toBe(true);
    expect(needsChrome("engine", "1/1", "e2e-engine/page-runtime.spec.ts")).toBe(false);
    expect(needsChrome("engine", "1/1", "e2e-engine/tasks.spec.ts")).toBe(false);

    const prepare = "node .github/scripts/warm-preview.ts";
    const units = workflow.jobs.test!.steps;
    expect(units.at(-2)).toEqual({
      if: "needs.changes.outputs.unit-scope != 'phone'",
      run: prepare + " unit ${{ matrix.shard }}/${{ strategy.job-total }}",
    });
    const engine = workflow.jobs["e2e-engine"]!.steps;
    const run = engine.findIndex((step) => step.run === "pnpm e2e:engine");
    const { env } = engine[run] as { env: Record<string, string> };
    expect(engine[run - 1]).toMatchObject({ run: prepare + " engine", env });
  });

  it("#2761: each browser job selects its files before Playwright loads the tests", () => {
    expect(workflow.jobs.changes).toMatchObject({
      outputs: {
        "browser-spec": "${{ steps.plan.outputs.browser-spec }}",
        "visual-shards": "${{ steps.plan.outputs.visual-shards }}",
      },
    });
    const full = Array.from({ length: 16 }, (_, i) => i + 1);
    expect(visualShards(false, "", "")).toEqual(full);
    expect(visualShards(false, "", "twinless")).toEqual(full);
    expect(visualShards(false, "", "twins")).toEqual([1, 2, 3, 4, 5]);
    expect(visualShards(true, "", "")).toEqual([1]);
    expect(visualShards(false, "visual/example.spec.ts", "")).toEqual([1]);
    for (const [job, command, shard] of [
      [
        "e2e-engine",
        "pnpm e2e:engine",
        "${{ fromJSON(needs.changes.outputs.browser-spec && '[1]' || '[1,2,3,4,5,6]') }}",
      ],
      [
        "visual-linux",
        "pnpm visual --reporter=list,github",
        "${{ fromJSON(needs.changes.outputs.visual-shards) }}",
      ],
    ] as const) {
      expect(workflow.jobs[job]).toMatchObject({
        strategy: { matrix: { shard } },
      });
      expect(workflow.jobs[job]!.steps).toContainEqual(
        expect.objectContaining({
          run: command,
          env: expect.objectContaining({
            CLAWTRATE_PLAYWRIGHT_SPEC: "${{ needs.changes.outputs.browser-spec }}",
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
      needs(
        { macos: "false", "macos-package": "false" },
        {
          macos: "skipped",
          "macos-pr": "skipped",
          "macos-package": "skipped",
          "macos-package-pr": "skipped",
        },
      ),
    );
    expect(skipped.passed).toBe(true);
    expect(skipped.lines).toContain("ok   macos: skipped, not needed");
    expect(skipped.lines).toContain("ok   macos-package: skipped, not needed");
  });

  it("#5693: a run has one of each pair of Mac jobs, and its result is that one's", () => {
    for (const [mine, other] of [
      ["macos-pr", "macos"],
      ["macos", "macos-pr"],
      ["macos-package-pr", "macos-package"],
      ["macos-package", "macos-package-pr"],
    ] as const) {
      const ran = verdict(needs({}, { [other]: "skipped" }));
      expect(ran.passed).toBe(true);
      expect(ran.lines).toContain(`ok   ${other}: skipped, this run has ${mine}`);
      for (const result of ["failure", "cancelled"]) {
        const failed = verdict(needs({}, { [mine]: result, [other]: "skipped" }));
        expect(failed.passed).toBe(false);
        expect(failed.lines).toContain(`FAIL ${mine}: ${result}`);
      }
      const neither = verdict(needs({}, { [mine]: "skipped", [other]: "skipped" }));
      expect(neither.passed).toBe(false);
      expect(neither.lines).toContain(`FAIL ${mine}: skipped, and so was ${other}`);
      const missing: Record<string, unknown> = needs({}, { [mine]: "skipped" });
      delete missing[other];
      expect(verdict(missing as ReturnType<typeof needs>).passed).toBe(false);
    }
  });

  it("#5693: a Mac job that never started says which quick job stopped it", () => {
    const both = { macos: "skipped", "macos-pr": "skipped" };
    const stopped = verdict(needs({}, { ...both, test: "failure", lint: "cancelled" }));
    expect(stopped.passed).toBe(false);
    expect(stopped.lines).toContain(
      "FAIL macos-pr: did not start, because of lint: cancelled, test: failure",
    );
    expect(stopped.lines.join("\n")).not.toContain("macos-pr: skipped, not needed");
    // Not needed stays not needed, whatever the quick jobs did.
    const unneeded = verdict(needs({ macos: "false" }, { ...both, test: "failure" }));
    expect(unneeded.passed).toBe(false);
    expect(unneeded.lines).toContain("ok   macos-pr: skipped, not needed");
  });

  it("#2761: skipping a desktop installer needs its own decision", () => {
    for (const job of ["macos-package", "windows-package"]) {
      const result = {
        [job]: "skipped",
        ...(job === "macos-package" && { "macos-package-pr": "skipped" }),
      };
      expect(verdict(needs({ [job]: "false" }, result)).passed).toBe(true);
      expect(verdict(needs({ [job]: "true" }, result)).passed).toBe(false);
      const incomplete = needs({}, result);
      delete incomplete.changes.outputs[job];
      expect(verdict(incomplete).passed).toBe(false);
    }
  });

  it("#312: check requires both Windows jobs when a pull request or merge group needs them", () => {
    for (const event of ["pull_request", "merge_group"]) {
      const decision = plan({ event, files: ["packages/engine/test/new.windows.test.ts"] }).plan;
      expect(decision.windows).toBe(true);
      for (const job of ["windows", "windows-engine"]) {
        for (const result of ["skipped", "cancelled", "failure"])
          expect(
            verdict(needs({ windows: String(decision.windows) }, { [job]: result })).passed,
          ).toBe(false);
        const missing: Record<string, unknown> = needs({});
        delete missing[job];
        expect(verdict(missing as ReturnType<typeof needs>).passed).toBe(false);
      }
    }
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
