import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { checkBrowserList, checkChanged, RULE_TESTS } from "../tools/check-changed.ts";
import { discoverConfigs } from "../tools/typecheck.ts";
import { ROOT, tracked, workingSpecs } from "./ci-gate.ts";
import { tempDir } from "./temp-dir.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

function filesIn(cwd: string) {
  const put = (name: string, content = "") => {
    const file = join(cwd, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_DIR: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_WORK_TREE: undefined,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(cwd, ".git/empty"),
      },
    });
  return { put, git };
}

// Create the starting commit once. Each test gets a private index, refs, files and cache.
let initial: string;
beforeAll(() => {
  initial = tempDir("changed-base-");
  const { git, put } = filesIn(initial);
  git("init", "-q", "--template=");
  put(".gitignore", "node_modules/\n");
  put(
    "packages/sample/package.json",
    JSON.stringify({
      scripts: { typecheck: "tsgo -p tsconfig.json && tsgo -p tsconfig.test.json" },
    }),
  );
  put("tsconfig.json", '{"include":["test/**/*.ts"]}');
  put("packages/sample/tsconfig.json", '{"include":["src/**/*.ts"]}');
  put(
    "packages/sample/tsconfig.test.json",
    '{"include":["src/**/*.ts","test/**/*.ts"],"exclude":["test/missing.test.ts"]}',
  );
  put("packages/sample/src/index.ts");
  put("packages/sample/src/sample-data.ts", "export const marker = 1;");
  put("test/data.test.ts", 'import "../packages/sample/src/sample-data.ts";');
  put("docs/development/releases.md");
  put("packages/ui/src/styles/tokens.css");
  put("node_modules/.modules.yaml");
  put("node_modules/.pnpm/lock.yaml");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "base");
});

// Use real Git paths and record what each check would run, without nesting test runners.
function repository() {
  for (const name of [
    "CI",
    "CLAWTRATE_REAL_AGENTS",
    "CLAWTRATE_TEST_EXCLUDE",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
  ])
    vi.stubEnv(name, undefined);
  const cwd = tempDir("changed-");
  cpSync(initial, cwd, { recursive: true });
  const { put, git } = filesIn(cwd);
  const run = async (args: string[] = [], action?: () => void) => {
    const calls: Record<string, string[]> = {};
    await checkChanged(cwd, ["HEAD", ...args], (name, _script, options, specs) => {
      calls[name] = options;
      if (specs) (calls.spec ??= []).push(specs.join(", "));
      action?.();
    });
    return calls;
  };
  // A PR checkout is the merge of the submitted head into the current base.
  const merge = (base: string) => {
    const head = git("rev-parse", "HEAD").toString().trim();
    git("checkout", "-q", "--detach", base);
    git("-c", "user.name=Test", "-c", "user.email=test", "merge", "--no-ff", "-qm", "merge", head);
    return { PR_HEAD: head, GITHUB_SHA: git("rev-parse", "HEAD").toString().trim() };
  };
  return { cwd, put, run, git, merge };
}

test("#2761: one changed-file check keeps its edits, index, history and saved pass to itself", async () => {
  const first = repository();
  first.put("test/one.test.ts", "export {};");
  first.git("add", "test/one.test.ts");
  first.git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "one");
  first.put("test/two.test.ts", "export {};");
  first.git("add", "test/two.test.ts");
  await first.run();
  const second = repository();
  const saved = "node_modules/.cache/check-changed";
  expect(existsSync(join(first.cwd, saved))).toBe(true);
  expect(existsSync(join(second.cwd, saved))).toBe(false);
  expect(second.git("log", "-1", "--format=%s").toString().trim()).toBe("base");
  expect(second.git("status", "--porcelain").toString()).toBe("");
  expect(existsSync(join(second.cwd, "test/one.test.ts"))).toBe(false);
});

test("#2761: a test edit runs that test and the root typecheck, then reuses the pass until an input changes", async () => {
  const { put, run } = repository();
  put("test/one file é.test.ts", "first");
  const calls = await run();
  expect(calls.oxlint).toEqual(["./test/one file é.test.ts"]);
  expect(discoverConfigs(calls.typecheck!)).toEqual(["tsconfig.json"]);
  expect(calls.vitest?.slice(0, 2)).toEqual(["run", "./test/one file é.test.ts"]);
  expect(await run()).toEqual({});
  put("test/one file é.test.ts", "other");
  expect(await run()).toEqual(calls);
  put("node_modules/.pnpm/lock.yaml", "new install");
  expect(await run()).toEqual(calls);
});

test("#2761: CI always checks and a failed fresh check revokes an earlier pass", async () => {
  const { put, run } = repository();
  put("README.md");
  const calls = await run();
  vi.stubEnv("CI", "true");
  expect(await run()).toEqual(calls);
  vi.stubEnv("CI", undefined);
  await expect(
    run(["--fresh"], () => {
      throw new Error("check failed");
    }),
  ).rejects.toThrow("check failed");
  expect(await run()).toEqual(calls);
});

test("#2761: staging a new file rechecks guards that enumerate tracked files", async () => {
  const { put, git, run } = repository();
  put("test/new.test.ts");
  const before = await run();
  git("add", "test/new.test.ts");
  expect(await run()).toEqual(before);
  expect(await run()).toEqual({});
});

test("#2761: edits made during a check need a new pass", async () => {
  const { put, run } = repository();
  put("readme.md");
  await expect(run([], () => put("later.ts"))).rejects.toThrow("Inputs changed");
  expect((await run()).vitest).toContain("./later.ts");
});

test("#2761: removing a source or staging its rename checks all projects and tests", async () => {
  const { cwd, run, git } = repository();
  renameSync(join(cwd, "packages/sample/src/index.ts"), join(cwd, "moved.ts"));
  git("add", "-A");
  const calls = await run();
  expect(calls.oxlint).toContain("./moved.ts");
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest?.[0]).toBe("run");
  rmSync(join(cwd, "moved.ts"));
  expect((await run()).vitest?.[0]).toBe("run");
});

test("#2761: a package test stays in its workspace and a shared source checks dependents", async () => {
  const { put, run } = repository();
  put("packages/sample/test/edit.test.ts");
  const scoped = await run();
  expect(scoped.typecheck).toEqual(["packages/sample/tsconfig.test.json"]);
  expect(scoped.vitest?.[0]).toBe("run");
  put("packages/sample/src/index.ts", "export const value = 1;");
  const shared = await run();
  expect(shared.typecheck).toEqual([]);
  expect(shared.vitest?.[0]).toBe("related");
});

test("#2761: an excluded test cannot pass by typechecking only the app", async () => {
  const { put, run } = repository();
  put("packages/sample/test/edit.test.ts");
  put("packages/sample/test/missing.test.ts");
  await expect(run()).rejects.toThrow("missing.test.ts");
});

test("#2761: editing a checked test reruns it without rechecking unchanged sources", async () => {
  const { put, run } = repository();
  put("packages/sample/src/index.ts", "export const n = 1;");
  put("test/first.test.ts", "one");
  put("test/second.test.ts", "two");
  const broad = await run();
  expect(broad.vitest?.[0]).toBe("related");
  put("test/second.test.ts", "new");
  await expect(
    run([], () => {
      throw new Error("edited test failed");
    }),
  ).rejects.toThrow("edited test failed");
  const edit = await run();
  expect(edit.oxlint).toEqual(["./test/second.test.ts"]);
  expect(edit.typecheck).toEqual(["tsconfig.json"]);
  expect(edit.vitest).toEqual(["run", "./test/second.test.ts"]);
  expect(await run()).toEqual({});
  expect(await run(["--fresh"])).toEqual(broad);
  put("packages/sample/src/index.ts", "export const n = 2;");
  expect(await run()).toEqual(broad);
});

test("#2761: adding a unit test after a pass checks the new file and its project", async () => {
  const { cwd, put, run, git } = repository();
  const source = "packages/sample/src/index.ts";
  const added = "packages/sample/test/extra.test.ts";
  put(source, "export const n = 1;");
  put("test/earlier.test.ts", "same");
  expect((await run()).vitest).toContain("./" + source);

  // It sorts before the old test and has identical bytes.
  put(added, "same");
  await expect(
    run([], () => {
      throw new Error("new test failed");
    }),
  ).rejects.toThrow("new test failed");
  const next = await run();
  expect(next.oxlint).toEqual(["./" + added]);
  expect(next.typecheck).toEqual(["packages/sample/tsconfig.test.json"]);
  expect(next.vitest).toEqual(["run", "./" + added]);
  expect(await run()).toEqual({});

  // A rename, a removal and a change to the index all need a fresh plan.
  const moved = "packages/sample/test/moved.test.ts";
  renameSync(join(cwd, added), join(cwd, moved));
  expect((await run()).vitest).toContain("./" + source);
  rmSync(join(cwd, moved));
  expect((await run()).vitest).toContain("./" + source);
  put(added, "same");
  expect(await run()).toEqual(next);
  git("add", added);
  expect((await run()).vitest).toContain("./" + source);
});

test("#2761: a new test cannot hide other edits or bypass its typecheck", async () => {
  const { put, run } = repository();
  const source = "packages/sample/src/index.ts";
  put(source, "export const n = 1;");
  await run();
  put("packages/sample/test/new.test.ts", "new");
  put(source, "export const n = 2;");
  expect((await run()).vitest).toContain("./" + source);
  put("packages/sample/test/missing.test.ts");
  await expect(run()).rejects.toThrow("missing.test.ts");
  await expect(run(["--fresh"])).rejects.toThrow("missing.test.ts");
});

test("#2761: project settings check the full graph and test exclusions never seed a pass", async () => {
  const { put, run } = repository();
  put("tsconfig.base.json", "{}");
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", "test/example.test.ts");
  expect((await run()).vitest).toEqual(["run"]);
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", undefined);
  const calls = await run();
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest).toEqual(["run"]);
  expect(await run()).toEqual({});
});

test("#2761: an unknown typecheck filter cannot pass by running zero projects", () => {
  expect(() => discoverConfigs(["packages/missing/"])).toThrow("No typecheck config");
});

test("#2761: editing an iPhone test project checks both test projects and their coverage", async () => {
  const { put, run, git } = repository();
  put(
    "apps/mobile/package.json",
    JSON.stringify({
      scripts: { typecheck: "tsgo -p tsconfig.node.json && tsgo -p tsconfig.render.json" },
    }),
  );
  put("apps/mobile/test/other.test.ts");
  put("apps/mobile/tsconfig.render.json", '{"include":["test/other.test.ts"]}');
  git("add", "apps/mobile");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "phone");
  put("apps/mobile/tsconfig.node.json", '{"include":["test/other.test.ts"]}');
  const config = await run();
  expect(config.typecheck).toEqual(["apps/mobile/"]);
  expect(config.vitest).toEqual(["run", "./test/ci-plan.test.ts"]);

  put("apps/mobile/test/composer.test.ts");
  await expect(run()).rejects.toThrow("composer.test.ts");
  put("apps/mobile/tsconfig.render.json", '{"include":["test/composer.test.ts"]}');
  const edit = await run();
  expect(edit.typecheck).toEqual(config.typecheck);
  expect(edit.vitest).toEqual([
    "run",
    "./apps/mobile/test/composer.test.ts",
    "./test/ci-plan.test.ts",
  ]);
  put("apps/mobile/tsconfig.json", "{}");
  expect((await run()).vitest).toEqual(["run"]);
});

test("#2761: removing an iPhone test project still checks every project and suite", async () => {
  const { put, git, run } = repository();
  const path = "apps/mobile/tsconfig.node.json";
  put(path, "{}");
  git("add", path);
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "project");
  git("rm", path);
  const calls = await run();
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest).toEqual(["run"]);
});

test("#3786: Swift edits run the iPhone checks without starting a TypeScript build", async () => {
  const { put, run } = repository();
  put("apps/mobile/modules/clawtrate-preview/ios/ReadOnlyPDF.swift");
  put("apps/mobile/test/fixtures/vertical-bar.swift");
  const calls = await run();
  expect(calls.typecheck).toBeUndefined();
  expect(calls.vitest).toEqual(["run", "./apps/mobile/test/swift.test.ts"]);
  put("apps/mobile/test/fixtures/brief-vector.json");
  put("apps/mobile/modules/clawtrate-preview/ios/ClawtratePreviewModule.swift");
  expect((await run()).vitest).toEqual(
    expect.arrayContaining([
      "./apps/mobile/test/swift.test.ts",
      "./apps/mobile/test/briefs.test.ts",
      "./apps/mobile/test/document-previews.test.ts",
    ]),
  );
});

test("#2761: editing DOCX styles checks page layout and tables without a TypeScript build", async () => {
  const { put, run } = repository();
  put("packages/ui/src/work/docx/docx.css");
  const checks = await run();
  expect(checks.typecheck).toBeUndefined();
  expect(checks.vitest).toEqual([
    "run",
    "./packages/ui/test/colour-literals.test.ts",
    "./packages/ui/test/docx-pages.test.ts",
    "./packages/ui/test/docx-styles.test.ts",
  ]);
});

test("#2761: removed tokens and edited styles run shared readers once, including the phone palette", async () => {
  const { git, put, run } = repository();
  git("rm", "packages/ui/src/styles/tokens.css");
  put("packages/ui/src/styles/app.css");
  const { vitest } = await run();
  expect(vitest).toContain("./apps/mobile/test/design.test.ts");
  expect(vitest).toContain("./packages/ui/test/contrast.test.ts");
  expect(vitest).toContain("./packages/ui/test/appearance-paint.test.ts");
  expect(vitest).toContain("./packages/ui/test/edge-widths.test.ts");
  expect(vitest?.filter((path) => path.includes("secondary-button"))).toHaveLength(1);
  expect(vitest?.filter((path) => path.includes("colour-literals"))).toHaveLength(1);
});

test("#2761: Playwright changes check the suites that load their config or timings by path", async () => {
  const { put, run } = repository();
  put("playwright.engine.config.ts");
  const engine = await run();
  expect(engine.vitest).toContain("./test/playwright-configs.test.ts");
  expect(engine.vitest).not.toContain("./test/visual-light.test.ts");
  put("playwright.visual.config.ts");
  put("visual/durations.json", "{}");
  put("e2e-engine/durations.json", "{}");
  const both = await run();
  expect(both.vitest).toContain("./test/visual-light.test.ts");
  expect(both.vitest?.filter((file) => file === "./test/playwright-configs.test.ts")).toHaveLength(
    1,
  );
  expect(both.vitest?.filter((file) => file === "./test/playwright-shard.test.ts")).toHaveLength(1);
});

test("#4022: build configuration edits check fixture isolation and release settings", async () => {
  const { put, run } = repository();
  put("apps/desktop/vite.fixture.config.ts");
  const fixture = await run();
  expect(fixture.vitest).toContain("./apps/desktop/test/fixture-isolation.test.ts");
  expect(fixture.vitest).not.toContain("./apps/desktop/test/release.test.ts");
  put("apps/desktop/vite.web.config.ts");
  put("apps/desktop/electron.vite.config.ts");
  const { vitest } = await run();
  expect(vitest?.filter((file) => file.endsWith("/fixture-isolation.test.ts"))).toHaveLength(1);
  expect(vitest).toContain("./apps/desktop/test/release.test.ts");
  expect(vitest).toContain("./apps/desktop/electron.vite.config.ts");
});

test("#4022: editing a child program checks its callers as well as imports", async () => {
  const { put, run } = repository();
  put("packages/agents/test/acp/fake-acp.mjs");
  const child = await run();
  expect(child.typecheck).toBeUndefined();
  expect(child.vitest).toEqual([
    "related",
    "--run",
    "--passWithNoTests",
    "./packages/agents/test/acp/fake-acp.mjs",
    "./packages/agents/test/acp/binding.test.ts",
    "./packages/agents/test/acp/process.test.ts",
  ]);
  put("packages/engine/test/resume-child.ts");
  put("apps/desktop/test/fixtures/throwing-host.ts");
  const { vitest } = await run();
  expect(vitest).toContain("./packages/engine/test/restart-resume.test.ts");
  expect(vitest).toContain("./apps/desktop/test/web-host-cleanup.test.ts");
  expect(vitest).not.toContain("./packages/engine/test/start.test.ts");
});

test("#312: editing the held start's child checks both tests that start it", async () => {
  const { put, run } = repository();
  put("packages/engine/test/held-start-child.ts");
  const { vitest } = await run();
  expect(vitest).toContain("./packages/engine/test/held-start.test.ts");
  expect(vitest).toContain("./packages/engine/test/stale-switch-start.test.ts");
});

test("#5634: editing the made-up OpenCode checks both tests of its free models' limit", async () => {
  const { put, run } = repository();
  put("packages/agents/test/acp/fake-opencode.mjs");
  const { vitest } = await run();
  expect(vitest).toContain("./packages/agents/test/acp/free-limit.test.ts");
  expect(vitest).toContain("./packages/engine/test/free-limit.test.ts");
});

test("#4022: packaged scripts keep their readers and share one sandbox check", async () => {
  const { put, run } = repository();
  put("e2e-packaged/launch.spec.ts");
  put("e2e-packaged/first-run/check.ts");
  put("e2e-packaged/real-update/summary.ts");
  const { vitest } = await run();
  expect(vitest?.filter((file) => file === "./test/sandboxed-launches.test.ts")).toHaveLength(1);
  expect(vitest).toContain("./test/no-machine-openclaw.test.ts");
  expect(vitest).toContain("./test/first-run.test.ts");
  expect(vitest).toContain("./test/real-update-verdict.test.ts");
  expect(vitest).not.toContain("./test/engine-real-update.test.ts");
});

test("#4093: the parity list, the bridge and a screen's code each check the parity test", async () => {
  for (const file of [
    "test/settings-parity.json",
    "packages/core/src/bridge.ts",
    "packages/ui/src/bots/BotSettings.tsx",
    "packages/ui/src/setup/way-back.ts",
  ]) {
    const { put, run } = repository();
    put(file);
    expect((await run()).vitest, file).toContain("./test/settings-parity.test.ts");
  }
  const { put, run } = repository();
  put("packages/core/src/bounds.ts");
  expect((await run()).vitest).not.toContain("./test/settings-parity.test.ts");
});

test("#4022: a Simulator suite edit checks which iPhone jobs will run it", async () => {
  const { put, run } = repository();
  put("apps/mobile/simulator/ios.test.ts");
  expect((await run()).vitest).toContain("./test/ios-jobs.test.ts");
});

test("#2761: editing Simulator checks runs their readers directly and keeps shared helpers in discovery", async () => {
  const { put, run } = repository();
  const suite = "apps/mobile/simulator/ios.test.ts";
  const helper = "apps/mobile/simulator/harness.ts";
  const direct = ["run", "./test/ios-jobs.test.ts", "./test/ci-ios-gate.test.ts"];
  put(suite);
  expect((await run()).vitest).toEqual(direct);
  put(helper);
  const shared = (await run()).vitest;
  expect(shared?.[0]).toBe("related");
  expect(shared).toContain("./" + helper);
  put(suite, "// edited again");
  expect((await run()).vitest).toEqual(direct);
  expect((await run(["--fresh"])).vitest).toEqual(shared);
});

test("#2761: editing a workflow checks its readers even when no TypeScript changed", async () => {
  const { put, run } = repository();
  put(".github/workflows/ci.yml");
  const calls = await run();
  expect(calls.vitest).toContain("./test/ci-plan.test.ts");
  expect(calls.vitest).toContain("./packages/engine/test/older-releases.test.ts");
  expect(calls.vitest).toContain("./test/ci-keychain.test.ts");
  expect(calls.vitest).toContain("./test/ci-windows-gate.test.ts");
  expect(calls.vitest).toContain("./test/no-machine-openclaw.test.ts");
  expect(calls.vitest).not.toContain("./test/ci-ios-gate.test.ts");
  expect(calls.vitest).not.toContain("./test/visual-light.test.ts");
  expect(calls.typecheck).toBeUndefined();
  expect(await run()).toEqual({});
});

test("#2761: edits and removals include the checks that read a file outside the import graph", async () => {
  const { put, git, run } = repository();
  git("rm", "docs/development/releases.md");
  put("docs/development/packaging.md");
  put(".github/workflows/ios.yml");
  put("apps/sample/src/button.ts");
  const { vitest } = await run();
  expect(vitest?.[0]).toBe("related");
  expect(vitest).toContain("./apps/sample/src/button.ts");
  expect(vitest).toContain("./test/ios-jobs.test.ts");
  expect(vitest).toContain("./test/ci-ios-gate.test.ts");
  expect(vitest?.filter((file) => file.includes("candidate-runbook"))).toHaveLength(1);
});

test("#2761: documentation without a reader only needs formatting", async () => {
  const { put, run } = repository();
  put("docs/README.md");
  expect(Object.keys(await run())).toEqual(["oxfmt"]);
});

test("#2761: moving a helper with its callers checks dependents without running every unit test", async () => {
  const { git, run, put } = repository();
  git("mv", "packages/sample/src/sample-data.ts", "sample-data.ts");
  // A caller still names the original helper. Keep the full fallback.
  expect((await run()).vitest).toEqual(["run"]);
  put("test/data.test.ts", 'import "../sample-data.ts";');
  const calls = await run();
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest?.[0]).toBe("related");
  expect(calls.vitest).toContain("./sample-data.ts");
  expect(calls.vitest).toContain("./test/data.test.ts");
  expect(calls.vitest).toContain("./test/parity.test.ts");
  expect(await run()).toEqual({});
});

test("#2761: deleting a standalone test still runs the repository guards", async () => {
  const { git, run } = repository();
  git("rm", "test/data.test.ts");
  const calls = await run();
  expect(calls.typecheck).toEqual([]);
  expect(calls.vitest).toContain("./test/parity.test.ts");
  expect(calls.vitest).toContain("./test/no-machine-openclaw.test.ts");
  expect(calls.vitest).not.toContain("./test/data.test.ts");
});

test("#2761: the local plan shows the other PR workflows and reads their rules from the same revision", () => {
  const { cwd, put, git } = repository();
  const ios = ".github/workflows/ios.yml";
  const rules = (paths: string[]) => JSON.stringify({ on: { pull_request: { paths } } });
  const path = "apps/mobile/test/fixtures/waits.ts";
  const ci = join(import.meta.dirname, "../.github/scripts/ci-plan.ts");
  const preview = (...args: string[]) =>
    execFileSync(process.execPath, [ci, "HEAD~1", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "false" },
    });
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "edit");
  };
  put(ios, rules(["apps/mobile/**", "!apps/mobile/test/**/*.ts"]));
  put(".github/workflows/first-run.yml", rules(["apps/desktop/**"]));
  commit();
  put(path);
  commit();
  expect(preview()).toMatch(/iOS Simulator +no match/);
  put(ios, rules(["apps/mobile/**", "!apps/mobile/test/**/*.ts", path]));
  put("apps/desktop/src/main/index.ts");
  const edited = preview();
  expect(edited).toContain("Separate pull request workflows");
  expect(edited).toMatch(/iOS Simulator +matches +apps\/mobile\/test\/fixtures\/waits.ts/);
  expect(edited).toMatch(/Packaged first run +matches +apps\/desktop\/src\/main\/index.ts/);
  const committed = preview("--committed");
  expect(committed).toMatch(/iOS Simulator +no match/);
  expect(committed).toMatch(/Packaged first run +no match/);
  put(ios, rules(["apps/**", "!apps/mobile/**", "apps/mobile/[a-z]/**"]));
  expect(preview()).toMatch(/iOS Simulator +unknown/);
  put(ios, "not a workflow");
  expect(preview()).toMatch(/iOS Simulator +unknown/);
});

// Only the first section is the required workflow. GitHub selects the others independently.
const requiredPlan = (text: string) => text.split("Separate pull request workflows")[0];

test("#2761: a local CI plan sees the whole edit while Actions compares only committed files", () => {
  const { cwd, put, git } = repository();
  git("mv", "packages/sample/src/sample-data.ts", "moved.ts");
  put("docs/development/releases.md", "new text");
  // A staged edit with a further unstaged change still counts once.
  git("add", "docs/development/releases.md");
  put("docs/development/releases.md", "one more edit");
  put("test/one file é.test.ts");
  const ci = join(import.meta.dirname, "../.github/scripts/ci-plan.ts");
  const preview = execFileSync(process.execPath, [ci, "HEAD"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "false" },
  });
  expect(preview).toContain("4 changed files");
  expect(preview).toContain("  packages/sample/src/sample-data.ts\n");
  expect(preview).toContain("  moved.ts\n");
  expect(preview).toContain("  docs/development/releases.md\n");
  expect(preview).toContain("  test/one file é.test.ts\n");
  expect(preview).toMatch(/typecheck +runs/);
  const committed = execFileSync(process.execPath, [ci, "HEAD", "--committed"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "false" },
  });
  expect(committed).toContain("0 changed files");
  expect(committed).toMatch(/typecheck +skipped/);
  const push = execFileSync(process.execPath, [ci], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "push",
      PUSH_BASE: "HEAD",
      GITHUB_OUTPUT: join(cwd, "outputs"),
    },
  });
  expect(push).toContain("0 changed files");
  expect(push).toMatch(/typecheck +skipped/);
});

test("#3992: a PR leaves changes already on main out of the plan and uses its actual base for the compiler cache", () => {
  const { cwd, put, git, merge } = repository();
  const old = git("rev-parse", "HEAD").toString().trim();
  const commit = (file: string) => {
    put(file);
    git("add", file);
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "change");
  };
  commit("packages/ui/src/Composer.tsx");
  const base = git("rev-parse", "HEAD").toString().trim();
  git("checkout", "-q", "--detach", old);
  commit("e2e-packaged/console-close.spec.ts");
  const pr = merge(base);
  const output = join(cwd, "output");
  const plan = (env: typeof pr) => {
    writeFileSync(output, "");
    execFileSync(process.execPath, [join(import.meta.dirname, "../.github/scripts/ci-plan.ts")], {
      cwd,
      env: {
        ...process.env,
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
        PR_BASE: old,
        GITHUB_OUTPUT: output,
        ...env,
      },
    });
    return readFileSync(output, "utf8");
  };
  const selected = plan(pr);
  expect(selected).toContain("windows-package=true\n");
  expect(selected).toContain("windows=false\n");
  expect(selected).toContain("visual=false\n");
  expect(selected).toContain("e2e-engine=false\n");
  const full = (values: string) => {
    expect(values).toContain("windows=true\n");
    expect(values).toContain("windows-package=true\n");
    expect(values).toContain("macos=true\n");
    expect(values).toContain("macos-package=true\n");
    expect(values).toContain("visual=true\n");
    expect(values).toContain("e2e-engine=true\n");
    expect(values).toContain("engine=true\n");
  };
  full(plan({ ...pr, PR_HEAD: old }));
  full(plan({ ...pr, GITHUB_SHA: old }));
  git("checkout", "-q", "--detach", pr.PR_HEAD);
  full(plan({ GITHUB_SHA: pr.PR_HEAD, PR_HEAD: old }));
});

test("#2761: the committed preview and CI see an untouched light record outside the sparse checkout", () => {
  checkLightRecord(false);
});

test("#2761: changing a dark record keeps its unchanged linked light counterpart in CI", () => {
  checkLightRecord(true);
});

function checkLightRecord(linked: boolean) {
  const { cwd, put, git, merge } = repository();
  const dark = "visual/baselines/linux/first-dark-phone.aria.yml";
  const light = "visual/baselines/linux/first-light-phone.aria.yml";
  const commit = () => {
    git("add", "visual");
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "record");
  };
  put(dark, "same");
  if (linked) symlinkSync("first-dark-phone.aria.yml", join(cwd, light));
  else put(light, "same");
  commit();
  const base = git("rev-parse", "HEAD").toString().trim();
  put(dark, "changed");
  commit();
  const pr = merge(base);
  git("sparse-checkout", "set", "--no-cone", "/.github/scripts/", "/package.json");
  expect(existsSync(join(cwd, light))).toBe(false);
  const output = join(cwd, "outputs");
  const result = execFileSync(
    process.execPath,
    [join(import.meta.dirname, "../.github/scripts/ci-plan.ts")],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
        ...pr,
        GITHUB_OUTPUT: output,
      },
    },
  );
  const committed = execFileSync(
    process.execPath,
    [join(import.meta.dirname, "../.github/scripts/ci-plan.ts"), "--committed", base],
    { cwd, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "false" } },
  );
  expect(requiredPlan(committed)).toBe(result);
  expect(result).toContain("1 changed files");
  expect(result).toContain("Visual checks run both themes");
  const values = readFileSync(output, "utf8");
  expect(values).toContain("visual-light=\n");
  expect(values).toContain("unit-shards=[1]\n");
}

for (const [event, ...files] of [
  ["pull_request", "e2e-engine/example.spec.ts"],
  ["merge_group", "visual/example.visual.spec.ts"],
  ["pull_request", "e2e-packaged/launch.spec.ts"],
  ["merge_group", "e2e-updates/updates.spec.ts"],
  ["merge_group", "e2e-engine/example.spec.ts", "e2e-engine/seed.ts"],
  ["pull_request", "packages/core/test/steer-record.test.ts"],
  ["merge_group", "apps/mobile/simulator/ios.test.ts"],
  ["merge_group", "packages/core/test/one.test.ts", "apps/mobile/test/two.test.ts"],
] as const) {
  test(`#2761: the committed preview and sparse ${event} checkout agree on ${files.join(" and ")}`, () => {
    const { cwd, put, git, merge } = repository();
    const base = git("rev-parse", "HEAD").toString().trim();
    for (const file of files) put(file);
    git("add", ...files);
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "spec");
    const pr = event === "pull_request" ? merge(base) : {};
    git("sparse-checkout", "set", "--no-cone", "/.github/scripts/", "/package.json");
    for (const file of files) expect(existsSync(join(cwd, file))).toBe(false);

    const ci = join(import.meta.dirname, "../.github/scripts/ci-plan.ts");
    const output = join(cwd, "outputs");
    const hosted = execFileSync(process.execPath, [ci], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: event,
        ...pr,
        MERGE_GROUP_BASE: event === "merge_group" ? base : undefined,
        MERGE_GROUP_HEAD: event === "merge_group" ? "HEAD" : undefined,
        GITHUB_OUTPUT: output,
      },
    });
    const committed = execFileSync(process.execPath, [ci, base, "--committed"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: undefined },
    });
    expect(requiredPlan(committed)).toBe(hosted);
    const spec = files.length === 1 && /^(visual|e2e-engine)\//.test(files[0]) ? files[0] : "";
    if (spec) expect(committed).toContain(`Browser checks: ${spec} only`);
    else expect(committed).not.toContain("Browser checks:");
    const values = readFileSync(output, "utf8");
    expect(values).toContain(`browser-spec=${spec}\n`);
    if (spec) expect(values).toContain("visual-light=\n");
    expect(values).toContain(`visual=${files[0].startsWith("visual/")}\n`);
    expect(values).toContain(`e2e-engine=${files[0].startsWith("e2e-engine/")}\n`);
    expect(values).toContain("unit-shards=[1]");
    const scope = files[0].endsWith(".test.ts") ? "focused" : "repository";
    expect(values).toContain(`unit-scope=${scope}\n`);
    if (files[0] === "apps/mobile/simulator/ios.test.ts") {
      expect(values).toContain("tools/credits/test/credits.test.ts,test/ios-jobs.test.ts\n");
    } else if (files[0].endsWith(".test.ts")) {
      expect(values).toContain(
        `tools/credits/test/credits.test.ts,${[...files].sort().join(",")}\n`,
      );
    } else expect(values).toContain("test/**/*.test.ts");
  });
}

test("#2761: previewing local checks neither runs tools nor saves or revokes a pass", async () => {
  const { put, run } = repository();
  put(".github/workflows/ci.yml");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await run(["--plan"])).toEqual({});
    expect(log.mock.calls.flat().join("\n")).toContain("test/ci-plan.test.ts");
    expect((await run()).vitest).toContain("./test/ci-plan.test.ts");
    log.mockClear();
    expect(await run(["--plan"])).toEqual({});
    expect(log.mock.calls.flat().join("\n")).toContain("Reusing");
    expect(await run(["--plan", "--fresh"])).toEqual({});
    expect(await run()).toEqual({});
  } finally {
    log.mockRestore();
  }
});

test("#2761: a misplaced check fails before the test runner can report a pass", async () => {
  const { put, run } = repository();
  const missed = [
    "packages/sample/src/stray.test.ts",
    "apps/mobile/test/stray.test.tsx",
    "test/stray.test.mts",
    "test/stray.test.jsx",
    "test/stray.test.cjs",
    "test/stray.spec.ts",
    "visual/stray.test.ts",
    "e2e-engine/linux/stray.spec.ts",
    "apps/mobile/simulator/nested/launch.test.ts",
    "apps/mobile/simulator/device.spec.ts",
  ];
  for (const file of missed) put(file);
  const started = vi.fn();
  const checks = run([], started);
  for (const file of missed) await expect(checks).rejects.toThrow(file);
  expect(started).not.toHaveBeenCalled();
});

test("#2761: browser jobs count new and moved specs before staging", () => {
  const { cwd, put, git } = repository();
  put("visual/first.spec.ts");
  put("visual/old.spec.ts");
  git("add", "visual");
  renameSync(join(cwd, "visual/old.spec.ts"), join(cwd, "visual/moved.spec.ts"));
  put("visual/nested/new test.spec.ts");
  put("visual/.gitignore", "ignored.spec.ts\n");
  put("visual/ignored.spec.ts");
  put("e2e-engine/separate.spec.ts");
  const expected = [
    "visual/first.spec.ts",
    "visual/moved.spec.ts",
    "visual/nested/new test.spec.ts",
  ];
  expect(workingSpecs(cwd, "visual").sort()).toEqual(expected);
  git("add", "-A");
  expect(workingSpecs(cwd, "visual").sort()).toEqual(expected);
});

test("#2761: the Simulator, nested unit tests and browser specs keep their own names", async () => {
  const { put, run } = repository();
  put("apps/mobile/simulator/ios.test.ts");
  put("e2e-updates/nested/launch.test.ts");
  put("packages/sample/test/nested/tasks.test.ts");
  put("e2e-engine/tasks.spec.ts");
  put("visual/message.visual.spec.ts");
  expect((await run()).oxlint).toHaveLength(5);
});

test("#2761: changing a spec or its setup checks the names used to recover an interrupted run", async () => {
  for (const file of ["e2e-engine/tasks.spec.ts", "e2e/ports.ts"]) {
    const { put, run } = repository();
    put(file);
    expect((await run()).vitest).toContain("./test/e2e-record.test.ts");
  }
});

test("#3953: editing an engine spec checks its bot names against the other shards", async () => {
  const { put, run } = repository();
  put("e2e-engine/mid-reply.spec.ts");
  expect((await run()).vitest).toContain("./test/shared-engine-bots.test.ts");
});

test("#2761: browser edits collect their specs locally and still run the checks that read them", async () => {
  for (const [file, config] of [
    ["visual/message.visual.spec.ts", "playwright.visual.config.ts"],
    ["e2e-engine/tasks.spec.ts", "playwright.engine.config.ts"],
  ] as const) {
    const { put, run } = repository();
    put(file);
    const calls = await run();
    expect(calls.spec).toEqual([file]);
    expect(calls.playwright).toEqual([
      "test",
      "-c",
      config,
      "--list",
      "--forbid-only",
      "--reporter=json",
    ]);
    expect(calls.typecheck).toEqual(["tsconfig.json"]);
    if (file.startsWith("visual/")) expect(calls.vitest).toBeUndefined();
    else
      expect(calls.vitest).toEqual([
        "run",
        "./test/e2e-record.test.ts",
        "./test/shared-engine-bots.test.ts",
      ]);
    expect(await run()).toEqual({});
    put("visual/fixture.ts");
    const mixed = await run();
    expect(mixed.spec).toEqual([file]);
    expect(mixed.vitest).toContain("./visual/fixture.ts");
    expect(mixed.vitest).not.toContain("./" + file);
    expect(mixed.vitest?.[0]).toBe("related");
  }
});

test("#2761: edits to desktop launch and updater specs collect both suites and check the sandbox", async () => {
  const { put, run } = repository();
  const launch = "e2e-packaged/console-close.spec.ts";
  const update = "e2e-updates/updates.spec.ts";
  put(launch);
  const first = await run();
  expect(first.spec).toEqual([launch]);
  expect(first.playwright).toContain("playwright.packaged.config.ts");
  expect(first.vitest).toContain("./test/sandboxed-launches.test.ts");
  put(update);
  const both = await run();
  expect(both.spec).toEqual([launch, update]);
  expect(both.playwright).toContain("playwright.updates.config.ts");
  expect(both.vitest).toContain("./test/no-machine-openclaw.test.ts");
  put(update, "edited");
  expect((await run()).spec).toEqual([update]);
});

test("#2761: editing a browser spec after a pass leaves unchanged app tests alone", async () => {
  const { put, run } = repository();
  const app = "packages/sample/src/index.ts";
  const visual = "visual/message.visual.spec.ts";
  const engine = "e2e-engine/tasks.spec.ts";
  put(app, "export const n = 1;");
  put(visual);
  put("visual/second.visual.spec.ts");
  put(engine);
  const full = await run();
  expect(full.spec).toEqual([visual + ", visual/second.visual.spec.ts", engine]);
  expect(full.vitest).toContain("./" + app);
  put(visual, "updated");
  const edit = await run();
  expect(edit.spec).toEqual([visual]);
  expect(edit.typecheck).toEqual(["tsconfig.json"]);
  expect(edit.vitest).toBeUndefined();
  put(engine, "updated");
  const next = await run();
  expect(next.spec).toEqual([engine]);
  expect(next.vitest).toContain("./test/shared-engine-bots.test.ts");
  expect(await run()).toEqual({});
  expect(await run(["--fresh"])).toEqual(full);
  put(app, "export const n = 2;");
  expect(await run()).toEqual(full);
});

test("#2761: a populated spec cannot hide an empty spec or a collection error", () => {
  const files = ["visual/first.spec.ts", "visual/nested/second.spec.ts"];
  const suites = [{ file: "first.spec.ts" }, { file: "nested\\second.spec.ts" }];
  const report = (entries = suites, errors: { message: string }[] = []) =>
    JSON.stringify({ suites: entries, errors });
  checkBrowserList(files, report());
  expect(() => checkBrowserList(files, report(suites.slice(0, 1)))).toThrow(files[1]);
  expect(() => checkBrowserList(files, report(suites, [{ message: "duplicate" }]))).toThrow(
    "duplicate",
  );
});

test("#2761: edited unit and browser tests must pass the title rules before any tools run", async () => {
  const { put, run } = repository();
  const check = (title: string, modifier = "") => `test${modifier}("${title}", () => {});\n`;
  put("test/data.test.ts", check("#2761 #2761: repeats an issue"));
  put("visual/example.spec.ts", check("#2761: opens") + check("later", ".skip"));
  const started = vi.fn();
  await expect(run(["--plan"], started)).resolves.toEqual({});
  await expect(run([], started)).rejects.toThrow(
    /data\.test\.ts: duplicate id.*\nvisual\/example\.spec\.ts:2: test\.skip/,
  );
  expect(started).not.toHaveBeenCalled();
  put("test/data.test.ts", check("#2761: reads data"));
  put("visual/example.spec.ts", check("#2761: opens"));
  for (const path of [
    "e2e-packaged/launch.spec.ts",
    "apps/mobile/build/temp.test.ts",
    "test/parity.test.ts",
  ])
    put(path, check("#2761 #2761: excluded"));
  expect((await run()).vitest).toBeDefined();
  put("test/data.test.ts", check("#2761:"));
  await expect(run([], started)).rejects.toThrow("empty title");
  expect(started).not.toHaveBeenCalled();
});

test("#2761: a removed JavaScript helper still checks callers that import the old path", async () => {
  const { put, git, run } = repository();
  const script = ".github/scripts/sample-helper.mjs";
  put(script, "export const sample = 1;");
  put("test/use.test.ts", 'import "../.github/scripts/sample-helper.mjs";');
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "helper");
  git("mv", script, ".github/scripts/moved-helper.mjs");
  expect((await run()).vitest).toEqual(["run"]);
  put("test/use.test.ts", 'import "../.github/scripts/moved-helper.mjs";');
  const moved = await run();
  expect(moved.vitest?.[0]).toBe("related");
  expect(moved.vitest).toContain("./.github/scripts/moved-helper.mjs");
  git("rm", "-f", ".github/scripts/moved-helper.mjs");
  expect((await run()).vitest).toEqual(["run"]);
});

test("#2761: JavaScript edits select related tests without a TypeScript build", async () => {
  const { put, run } = repository();
  put(".github/scripts/stale-drafts.mjs");
  const { vitest, typecheck } = await run();
  expect(vitest).toContain("./.github/scripts/stale-drafts.mjs");
  expect(vitest?.[0]).toBe("related");
  expect(typecheck).toBeUndefined();
});

test("#2761: website edits check links, metadata, notices and installer behavior", async () => {
  const { put, run } = repository();
  put("site/download/mac/index.html");
  const { vitest } = await run();
  expect(vitest).toContain("./test/site-install-command.test.ts");
  expect(vitest).toContain("./test/site-seo.test.ts");
  expect(vitest).toContain("./test/site-studio.test.ts");
  expect(vitest).toContain("./tools/credits/test/credits.test.ts");
  expect(vitest).toContain("./tools/brand/test/cards.test.ts");
  expect(vitest).not.toContain("./test/site-install-animation.test.ts");
  put("site/install.sh");
  const edited = await run();
  expect(edited.vitest).toContain("./apps/desktop/test/site-feed.test.ts");
  expect(edited.vitest).toContain("./test/site-install-animation.test.ts");
  expect(edited.vitest?.filter((file) => file.includes("site-install-command"))).toHaveLength(1);
});

test("#6985: website edits check the download pages, which read the guide and /download/", async () => {
  const { put, run } = repository();
  put("site/docs/index.html");
  const { vitest } = await run();
  expect(vitest).toContain("./test/site-linux-download.test.ts");
  expect(vitest).toContain("./test/site-windows-download.test.ts");
  const download = repository();
  download.put("site/download/index.html");
  const edited = await download.run();
  expect(edited.vitest).toContain("./test/site-linux-download.test.ts");
  expect(edited.vitest).toContain("./test/site-windows-download.test.ts");
});

test("#2761: --direct checks importers and edited tests without recording a full pass", async () => {
  const { put, run } = repository();
  put("packages/sample/src/sample-data.ts", "export const marker = 2;");
  put("test/more.test.ts");
  const quick = await run(["--direct"]);
  expect(quick.vitest).toEqual(["run", "./test/data.test.ts", "./test/more.test.ts"]);
  const normal = await run();
  expect(normal.vitest?.[0]).toBe("related");
  expect(quick.oxlint).toEqual(normal.oxlint);
  expect(quick.oxfmt).toEqual(normal.oxfmt);
  expect(quick.typecheck).toEqual(normal.typecheck);
  expect(await run()).toEqual({});
  expect(await run(["--direct", "--fresh"])).toEqual(normal);
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", "test/data.test.ts");
  expect(await run(["--direct"])).toEqual(normal);
  vi.stubEnv("CLAWTRATE_TEST_EXCLUDE", undefined);
  vi.stubEnv("CI", "true");
  expect(await run(["--direct"])).toEqual(normal);
});

test("#2761: --direct includes workspace imports and follows the current exports", async () => {
  const { put, run, git } = repository();
  put(
    "packages/sample/package.json",
    JSON.stringify({ exports: { "./data": "./src/sample-data.ts" } }),
  );
  put("test/external.test.ts", 'import "@clawtrate/sample/data";');
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "entry");
  put("packages/sample/src/sample-data.ts", "export const marker = 3;");
  expect((await run(["--direct"])).vitest).toEqual([
    "run",
    "./test/data.test.ts",
    "./test/external.test.ts",
  ]);
  put("packages/sample/package.json", "{}");
  git("add", "packages/sample/package.json");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "remove entry");
  expect((await run(["--direct"])).vitest).toEqual(["run", "./test/data.test.ts"]);
});

test("#2761: --direct keeps discovery for the whole batch if a source lacks a direct test", async () => {
  const { put, run } = repository();
  put("packages/sample/src/sample-data.ts", "export const marker = 2;");
  put("packages/sample/src/other.ts", "export const other = 1;");
  expect((await run(["--direct"])).vitest?.[0]).toBe("related");
  put("test/new.test.ts", 'import "../packages/sample/src/other.ts";');
  expect((await run(["--direct"])).vitest).toEqual([
    "run",
    "./test/data.test.ts",
    "./test/new.test.ts",
  ]);
  put("test/new.test.ts", "");
  expect((await run(["--direct"])).vitest?.[0]).toBe("related");
  put("pnpm-lock.yaml");
  expect((await run(["--direct"])).vitest).toEqual(["run"]);
});

test("#2761: a direct pass covers only an identical direct check", async () => {
  const { put, run } = repository();
  put("packages/sample/src/sample-data.ts", "export const marker = 2;");
  const direct = await run(["--direct"]);
  expect(direct.vitest).toEqual(["run", "./test/data.test.ts"]);
  expect(await run(["--direct"])).toEqual({});
  await run(["--plan"]);
  expect(await run(["--direct"])).toEqual({});

  // Dropping the last direct import must bring full discovery back.
  put("test/data.test.ts", "export {};");
  expect((await run(["--direct"])).vitest?.[0]).toBe("related");
  put("test/data.test.ts", 'import "../packages/sample/src/sample-data.ts";');
  expect(await run(["--direct"])).toEqual(direct);
  expect((await run()).vitest?.[0]).toBe("related");
  expect(await run(["--direct"])).toEqual({});
});

test("#2761: a failed full check revokes a direct pass on the same inputs", async () => {
  const { put, run } = repository();
  put("packages/sample/src/sample-data.ts", "export const marker = 2;");
  for (const args of [[], ["--fresh", "--direct"]]) {
    const direct = await run(["--direct"]);
    expect(direct.vitest?.[0]).toBe("run");
    expect(await run(["--direct"])).toEqual({});
    await expect(
      run(args, () => {
        throw new Error("check failed");
      }),
    ).rejects.toThrow("check failed");
  }
  expect((await run(["--direct"])).vitest?.[0]).toBe("run");
});

test("#2761: a source edit runs the repository's rule tests, and a test edit or a direct pass leaves them out", async () => {
  const { put, git, run } = repository();
  const rules = ["test/addresses.test.ts", "packages/agents/test/marks.test.ts"];
  for (const file of rules) put(file, "export {};");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "rules");
  put("test/data.test.ts", "export {};");
  expect((await run()).vitest).toEqual(["run", "./test/data.test.ts"]);
  put("packages/sample/src/sample-data.ts", "export const marker = 2;");
  put("test/data.test.ts", 'import "../packages/sample/src/sample-data.ts";');
  expect((await run(["--direct"])).vitest).toEqual(["run", "./test/data.test.ts"]);
  const { vitest } = await run();
  for (const file of rules) expect(vitest).toContain(`./${file}`);
  // One that this checkout lacks is left out.
  expect(vitest).not.toContain("./test/parity.test.ts");
});

test("#2761: every rule test exists, and a test that lists the repository's files is one of them", () => {
  const tests = tracked("*.test.ts");
  expect(RULE_TESTS.filter((file) => !tests.includes(file))).toEqual([]);
  const own = ["test/check-changed.test.ts", "test/first-run.test.ts"];
  const lists = tests.filter((file) =>
    /"ls-files"|import \{[^}]*\b(?:tracked|reached)\b[^}]*\} from "\.[^"]*ci-gate\.ts"/.test(
      readFileSync(join(ROOT, file), "utf8"),
    ),
  );
  expect(lists.filter((file) => !RULE_TESTS.includes(file) && !own.includes(file))).toEqual([]);
});

test("#2761: a source edit names the edited specs and those that past merges changed with it", async () => {
  const { put, git, run } = repository();
  const merge = (...files: string[]) => {
    for (const file of files) put(file, `// ${files.length} ${Math.random()}`);
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "merge");
  };
  const source = "packages/sample/src/sample-data.ts";
  merge("packages/sample/src/index.ts", "visual/unrelated.visual.spec.ts");
  merge(source, "visual/often.visual.spec.ts", "e2e-engine/once.spec.ts");
  merge(source, "visual/often.visual.spec.ts", "visual/gone.visual.spec.ts");
  merge(source, ...Array.from({ length: 121 }, (_, i) => `visual/sweep-${i}.visual.spec.ts`));
  rmSync(join(git("rev-parse", "--show-toplevel").toString().trim(), "visual/gone.visual.spec.ts"));
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test", "commit", "-qm", "gone");
  const said = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const hints = async (...args: string[]) => {
      said.mockClear();
      await run(args);
      return said.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith("  pnpm"));
    };
    put(source, "export const marker = 3;");
    expect(await hints("--direct")).toEqual([]);
    expect(await hints()).toEqual([
      "  pnpm visual visual/often.visual.spec.ts",
      "  pnpm e2e:engine e2e-engine/once.spec.ts",
    ]);
    put("e2e-engine/new.spec.ts", "export {};");
    expect(await hints()).toEqual([
      "  pnpm visual visual/often.visual.spec.ts",
      "  pnpm e2e:engine e2e-engine/new.spec.ts e2e-engine/once.spec.ts",
    ]);
  } finally {
    said.mockRestore();
  }
});
