// Check the branch and working tree together. A local repeat can reuse the last
// passing check. CI and --fresh always run the tools themselves.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { changes } from "../.github/scripts/changed-files.ts";
import {
  IPHONE_SWIFT_INPUTS,
  PHONE_TEST_PROJECTS,
  SIMULATOR_SUITE,
  TESTED_DOCS,
} from "../.github/scripts/ci-plan.ts";
import { checkedTest, checkTitles, unitTestFile } from "../test/parity.ts";
import { testProjects } from "./typecheck.ts";

const ROOT = join(import.meta.dirname, "..");

function defaultBase(cwd: string): string {
  for (const ref of ["origin/main", "main"]) {
    const check = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd,
      stdio: "ignore",
    });
    if (check.status === 0) return ref;
  }
  return "HEAD";
}

const scriptFile = (file: string) => /\.[cm]?[jt]sx?$/.test(file);
const typed = (file: string) => /\.[cm]?tsx?$/.test(file);
const PLAYWRIGHT_SUITES = [
  ["visual/", "playwright.visual.config.ts"],
  ["e2e-engine/", "playwright.engine.config.ts"],
  ["e2e-packaged/", "playwright.packaged.config.ts"],
  ["e2e-updates/", "playwright.updates.config.ts"],
] as const;
const browserTestFile = (file: string) =>
  file.endsWith(".spec.ts") && PLAYWRIGHT_SUITES.some(([dir]) => file.startsWith(dir));
const testEntry = (file: string) =>
  unitTestFile(file) || browserTestFile(file) || file === SIMULATOR_SUITE;
const projectConfig = (file: string) =>
  /^(?:pnpm-(?:workspace|lock)\.yaml|\.npmrc|vitest\.config\.ts)$/.test(file) ||
  /^(?:(?:apps|tools|packages)\/[^/]+\/)?(?:package|tsconfig(?:\.[^/]+)?)\.json$/.test(file);

// Vitest follows imports. These checks read their inputs directly from disk.
const WORKFLOW_TESTS = new Map([
  [
    "ci.yml",
    [
      "test/ci-plan.test.ts",
      "test/ci-keychain.test.ts",
      "test/ci-engine-gate.test.ts",
      "test/ci-linux-gate.test.ts",
      "test/ci-linux-package-gate.test.ts",
      "test/ci-macos-gate.test.ts",
      "test/ci-windows-gate.test.ts",
      "packages/engine/test/older-releases.test.ts",
    ],
  ],
  ["ios.yml", ["test/ci-ios-gate.test.ts", "test/ios-jobs.test.ts"]],
  ["first-run.yml", ["test/first-run.test.ts", "test/ci-keychain.test.ts"]],
  ["real-update.yml", ["test/ci-keychain.test.ts"]],
  ["background-update.yml", ["test/background-update.test.ts"]],
  ["engine-real-update.yml", ["test/engine-real-update.test.ts"]],
  ["release-candidate.yml", ["apps/desktop/test/candidate-workflow.test.ts"]],
  ["site.yml", ["apps/desktop/test/site-workflow.test.ts"]],
]);

// Some tests read a file by path or start it in a child process. Keep these
// checks alongside import discovery and any checks for the whole folder.
const FILE_TESTS = new Map([
  ["apps/desktop/vite.fixture.config.ts", ["apps/desktop/test/fixture-isolation.test.ts"]],
  ["apps/desktop/vite.web.config.ts", ["apps/desktop/test/fixture-isolation.test.ts"]],
  [
    "apps/desktop/electron.vite.config.ts",
    ["apps/desktop/test/fixture-isolation.test.ts", "apps/desktop/test/release.test.ts"],
  ],
  [
    "apps/desktop/packaging/mac/engine-launcher.m",
    ["apps/desktop/test/mac/engine-launcher.test.ts"],
  ],
  ["apps/desktop/test/fixtures/stub-host.ts", ["apps/desktop/test/web-host-robustness.test.ts"]],
  ["apps/desktop/test/fixtures/throwing-host.ts", ["apps/desktop/test/web-host-cleanup.test.ts"]],
  [SIMULATOR_SUITE, ["test/ios-jobs.test.ts", "test/ci-ios-gate.test.ts"]],
  ["apps/mobile/scripts/check.ts", ["test/ci-ios-gate.test.ts"]],
  [
    "packages/agents/test/acp/fake-acp.mjs",
    ["packages/agents/test/acp/binding.test.ts", "packages/agents/test/acp/process.test.ts"],
  ],
  ["packages/agents/test/acp/fake-kiro.mjs", ["packages/agents/test/acp/kiro.test.ts"]],
  [
    "packages/agents/test/acp/fake-opencode.mjs",
    ["packages/agents/test/acp/free-limit.test.ts", "packages/engine/test/free-limit.test.ts"],
  ],
  ["packages/agents/test/codex/fake-codex.mjs", ["packages/agents/test/codex/process.test.ts"]],
  ["packages/agents/test/codex/outlived.mjs", ["packages/agents/test/codex/process.test.ts"]],
  [
    "packages/engine/test/held-start-child.ts",
    ["packages/engine/test/held-start.test.ts", "packages/engine/test/stale-switch-start.test.ts"],
  ],
  ["packages/engine/test/resume-child.ts", ["packages/engine/test/restart-resume.test.ts"]],
  ["packages/engine/test/start-child.ts", ["packages/engine/test/start.test.ts"]],
  ["test/gate-worker.ts", ["test/processes.test.ts"]],
  ["e2e-packaged/first-run/check.ts", ["test/first-run.test.ts"]],
  ["e2e-packaged/engine-real-update/check.ts", ["test/engine-real-update.test.ts"]],
  ["e2e-packaged/real-update/summary.ts", ["test/real-update-verdict.test.ts"]],
  ["e2e-packaged/background-update/summary.ts", ["test/background-update.test.ts"]],
  ["e2e-packaged/background-update/stand-in-codex.mjs", ["test/background-update.test.ts"]],
  ["playwright.packaged.config.ts", ["test/packaged-overlay-diagnostics.test.ts"]],
  ["visual/fixture.ts", ["test/visual-pictures.test.ts"]],
  ["test/iphone-engine.json", ["test/iphone-engine.test.ts"]],
  ["test/settings-parity.json", ["test/settings-parity.test.ts"]],
  ["packages/core/src/bridge.ts", ["test/settings-parity.test.ts"]],
  [
    "packages/ui/src/styles/tokens.css",
    [
      "apps/mobile/test/design.test.ts",
      "packages/ui/test/appearance-paint.test.ts",
      "packages/ui/test/contrast.test.ts",
      "packages/ui/test/secondary-button.test.ts",
    ],
  ],
  [
    "packages/ui/src/styles/app.css",
    ["packages/ui/test/edge-widths.test.ts", "packages/ui/test/secondary-button.test.ts"],
  ],
  ["packages/ui/src/actions/actions.css", ["packages/ui/test/command-line-narrow.test.ts"]],
  ["packages/ui/src/setup/first-run.css", ["packages/ui/test/machine-run-words.test.ts"]],
  [
    "packages/ui/src/work/docx/docx.css",
    ["packages/ui/test/docx-pages.test.ts", "packages/ui/test/docx-styles.test.ts"],
  ],
]);

// These walk the source folders or check who reads what, so no import leads to
// them from the file that breaks them. Together they take a few seconds.
export const RULE_TESTS = [
  "test/addresses.test.ts",
  "test/ci-engine-gate.test.ts",
  "test/ci-ios-gate.test.ts",
  "test/ci-linux-gate.test.ts",
  "test/ci-linux-package-gate.test.ts",
  "test/ci-macos-gate.test.ts",
  "test/ci-plan.test.ts",
  "test/ci-windows-gate.test.ts",
  "test/fast-mode-writes.test.ts",
  "test/iphone-engine.test.ts",
  "test/no-machine-openclaw.test.ts",
  "test/parity.test.ts",
  "test/reader-tools.test.ts",
  "test/require-cycles.test.ts",
  "test/run-temp.test.ts",
  "test/sandboxed-launches.test.ts",
  "test/send-marker-sources.test.ts",
  "test/site-docs.test.ts",
  "apps/desktop/test/no-home-paths.test.ts",
  "apps/desktop/test/secret-box.test.ts",
  "apps/desktop/test/site-workflow.test.ts",
  "apps/mobile/test/presses.test.ts",
  "apps/mobile/test/screen-frame-boundary.test.ts",
  "apps/mobile/test/sheet-turns.test.ts",
  "packages/agents/test/marks.test.ts",
  "packages/engine/test/agent-kinds.test.ts",
  "packages/engine/test/older-releases.test.ts",
  "tools/credits/test/credits.test.ts",
];

function readers(file: string): string[] {
  return [...sharedReaders(file), ...(FILE_TESTS.get(file) ?? [])];
}

function sharedReaders(file: string): string[] {
  if (PHONE_TEST_PROJECTS.has(file)) return ["test/ci-plan.test.ts"];
  if (IPHONE_SWIFT_INPUTS.includes(file))
    return file === "apps/mobile/test/fixtures/brief-vector.json"
      ? ["apps/mobile/test/swift.test.ts", "apps/mobile/test/briefs.test.ts"]
      : ["apps/mobile/test/swift.test.ts"];
  if (file === "apps/mobile/modules/clawtrate-preview/ios/ClawtratePreviewModule.swift")
    return ["apps/mobile/test/document-previews.test.ts"];
  // The recovery check reads each spec and setup file for its instance names.
  if (/^e2e-engine\/.+\.spec\.ts$/.test(file))
    return ["test/e2e-record.test.ts", "test/shared-engine-bots.test.ts"];
  if (/^e2e(?:-engine)?\/[^/]+\.ts$/.test(file)) return ["test/e2e-record.test.ts"];
  if (file.startsWith("e2e-packaged/"))
    return ["test/sandboxed-launches.test.ts", "test/no-machine-openclaw.test.ts"];
  if (file.startsWith("e2e-updates/")) return ["test/no-machine-openclaw.test.ts"];
  const doc = TESTED_DOCS.get(file);
  if (doc) return [doc];
  if (file.startsWith("packages/ui/src/") && file.endsWith(".css"))
    return ["packages/ui/test/colour-literals.test.ts"];
  // The parity check reads the screens' code for the commands they send.
  if (/^packages\/ui\/src\/.+\.tsx?$/.test(file)) return ["test/settings-parity.test.ts"];
  if (/^playwright\.(engine|packaged|updates|visual)\.config\.ts$/.test(file))
    return file === "playwright.visual.config.ts"
      ? ["test/playwright-configs.test.ts", "test/visual-light.test.ts"]
      : ["test/playwright-configs.test.ts"];
  if (file === "visual/durations.json" || file === "e2e-engine/durations.json")
    return ["test/playwright-shard.test.ts"];
  const workflow = /^\.github\/workflows\/(.+\.ya?ml)$/.exec(file);
  if (workflow)
    return ["test/no-machine-openclaw.test.ts", ...(WORKFLOW_TESTS.get(workflow[1]!) ?? [])];
  if (file === "site/install.sh")
    return [
      "test/site-install-command.test.ts",
      "test/site-install-animation.test.ts",
      "apps/desktop/test/site-feed.test.ts",
    ];
  // The pages link to one another and their assets. Check the linked destinations too.
  if (file.startsWith("site/"))
    return [
      "test/site-docs.test.ts",
      "test/site-linux-download.test.ts",
      "test/site-seo.test.ts",
      "test/site-studio.test.ts",
      "test/site-use-cases.test.ts",
      "test/site-windows-download.test.ts",
      "tools/brand/test/cards.test.ts",
      "tools/credits/test/credits.test.ts",
      ...(file === "site/index.html" || file === "site/download/mac/index.html"
        ? ["test/site-install-command.test.ts"]
        : []),
    ];
  return [];
}

type Changes = ReturnType<typeof changes>;

// Nothing links a source file to the browser specs that show it. The specs that
// past merges changed with it are the best guess. Filling the
// list to six named a real failure in 15 of 42 failed runs. The edited specs
// alone named one in 9.
const LIKELY_SPECS = 6;
export function likelySpecs(cwd: string, { base, files, deleted }: Changes): string[] {
  const suite = (file: string) => /^(?:visual|e2e-engine)\/.+\.spec\.ts$/.test(file);
  const edited = files.filter(suite);
  const sources = new Set(
    [...files, ...deleted].filter(
      (file) =>
        /^(?:(?:apps|packages)\/[^/]+\/src|site)\//.test(file) && !file.startsWith("apps/mobile/"),
    ),
  );
  if (!sources.size) return edited;
  const log = spawnSync(
    "git",
    ["log", "--first-parent", "--no-renames", "--name-only", "--format=%x00", "-n", "1000", base],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const weights = new Map<string, number>();
  for (const entry of (log.stdout ?? "").split("\0")) {
    const paths = entry.split("\n").filter(Boolean);
    // A sweep across the repository says little about any one file.
    if (paths.length > 120) continue;
    const shared = paths.filter((file) => sources.has(file)).length;
    if (!shared) continue;
    for (const file of paths.filter(suite))
      weights.set(file, (weights.get(file) ?? 0) + shared / Math.sqrt(paths.length));
  }
  const others = [...weights]
    .filter(([file]) => !edited.includes(file) && existsSync(join(cwd, file)))
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([file]) => file);
  return [...edited, ...others.slice(0, Math.max(0, LIKELY_SPECS - edited.length))];
}

function suggestSpecs(cwd: string, inputs: Changes) {
  const specs = likelySpecs(cwd, inputs);
  if (!specs.length) return;
  console.log("[check:changed] No browser spec ran. Start with these, edited ones first:");
  for (const [dir, command] of [
    ["visual/", "pnpm visual"],
    ["e2e-engine/", "pnpm e2e:engine"],
  ] as const) {
    const own = specs.filter((file) => file.startsWith(dir));
    if (own.length) console.log(`  ${command} ${own.join(" ")}`);
  }
}

// A moved helper can be checked through its new path and its edited callers.
// If Git can't identify the move or any untouched file still names the module,
// there may be a consumer that Vitest's current import graph cannot see.
function coveredRemovals(cwd: string, { base, files, deleted }: Changes): boolean {
  const removed = deleted.filter(scriptFile);
  const names = new Set(files);
  const pairs = spawnSync(
    "git",
    ["diff", "--find-renames", "--name-status", "--diff-filter=R", "-z", base, "--"],
    { cwd, encoding: "utf8" },
  );
  if (pairs.status !== 0) return false;
  const fields = pairs.stdout.split("\0");
  const moved = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const next = fields[i + 2]!;
    const before = fields[i + 1]!;
    if (scriptFile(next) && names.has(next) && !unitTestFile(next)) moved.add(before);
  }
  const patterns: string[] = [];
  for (const file of removed) {
    const stem = basename(file, extname(file));
    // Index imports may just name the directory. Declarations can affect unrelated files.
    if (!stem || stem === "index" || stem.endsWith(".d") || stem.endsWith(".config")) return false;
    if (!unitTestFile(file) && !moved.has(file)) return false;
    patterns.push("-e", stem);
  }
  const matches = spawnSync(
    "git",
    [
      "grep",
      "-I",
      "--files-with-matches",
      "--ignore-case",
      "--null",
      "--fixed-strings",
      ...patterns,
      "--",
    ],
    {
      cwd,
      encoding: "utf8",
    },
  );
  return (
    matches.status === 1 ||
    (matches.status === 0 && matches.stdout.split("\0").every((file) => !file || names.has(file)))
  );
}

/** The merge base identifies untouched files. Keep source bytes, tracked paths,
 * the install and runtime together. Identify each test separately so inserting a
 * new test before a checked one cannot give it the other file's result. */
function fingerprint(cwd: string, inputs: Changes): string | undefined {
  if (process.env.CI || process.env.CLAWTRATE_TEST_EXCLUDE || process.env.CLAWTRATE_REAL_AGENTS)
    return;
  const env = Object.keys(process.env)
    .filter((name) => /^(?:CLAWTRATE_|VITEST_|NODE_|TSGO_|PATH$|LANG$|LC_|TZ$)/.test(name))
    .sort()
    .map((name) => [name, process.env[name]]);
  const runtime = [cwd, process.version, process.platform, process.arch, env];
  // Unit tests are entry points. Staging one changes the inventory seen by
  // repository checks, so keep all tracked paths in the shared key.
  const additions = new Set(inputs.untracked.filter(unitTestFile));
  const shared = (file: string) => !additions.has(file);
  const inventory = {
    ...inputs,
    files: inputs.files.filter(shared),
    untracked: inputs.untracked.filter(shared),
  };
  const common = createHash("sha256").update(JSON.stringify([runtime, inventory]));
  const tests: string[] = [];
  try {
    for (const file of [
      ...inputs.files,
      "node_modules/.modules.yaml",
      "node_modules/.pnpm/lock.yaml",
    ]) {
      const path = join(cwd, file);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return;
      const hash = testEntry(file) ? createHash("sha256") : common;
      const data = readFileSync(path);
      hash.update(`\0${stat.mode}:${data.length}\0`).update(data);
      if (hash !== common) {
        const name = createHash("sha256").update(file).digest("hex");
        tests.push(name + " " + hash.digest("hex"));
      }
    }
    return [common.digest("hex"), ...tests].join("\n");
  } catch {
    return;
  }
}

/** Only a full pass can be reused across test edits. An edit can remove
 * the last direct import and require discovery for the whole change. */
function lastPass(cache: string, key: string, files: string[]): string[] | "direct" | undefined {
  try {
    const saved = readFileSync(cache, "utf8");
    if (saved === `direct\n${key}`) return "direct";
    const [before, ...prior] = saved.split("\n");
    const [after, ...current] = key.split("\n");
    if (before !== after) return;
    // Removing or renaming a test still requires the normal plan.
    const name = (entry: string) => entry.split(" ", 1)[0]!;
    const present = new Set(current.map(name));
    if (prior.some((entry) => !present.has(name(entry)))) return;
    const passed = new Set(prior);
    return files.filter(testEntry).filter((_, i) => !passed.has(current[i]!));
  } catch {
    return;
  }
}

function remember(cache: string, key: string): void {
  const temp = `${cache}.${process.pid}`;
  try {
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(temp, key, { flag: "wx" });
    renameSync(temp, cache);
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      /* Best effort in a read-only install. */
    }
    console.warn("[check:changed] Could not save the result. The next check will run again.");
  }
}

// Playwright accepts a batch as long as one file contains a test. Its JSON
// reporter names each collected file relative to the suite's test directory.
export function checkBrowserList(files: string[], output: string) {
  const { suites, errors } = JSON.parse(output) as {
    suites: { file: string }[];
    errors: { message: string }[];
  };
  if (errors.length) throw new Error(errors.map((error) => error.message).join("\n"));
  const listed = new Set(suites.map((suite) => suite.file.replaceAll("\\", "/")));
  const empty = files.filter((file) => !listed.has(file.slice(file.indexOf("/") + 1)));
  if (empty.length) throw new Error("Playwright found no tests in " + empty.join(", "));
}

function counted(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function step(cwd: string, label: string, script: string, args: string[], specs?: string[]): void {
  if (label === "vitest") {
    const scope =
      args.length === 1
        ? "all unit tests"
        : args[0] === "related"
          ? `tests related to ${counted(args.length - 3, "path")}`
          : counted(args.length - 1, "test file");
    console.log(`[check:changed] Running ${scope}…`);
  }
  const started = performance.now();
  // Positional filters are regular expressions against absolute paths.
  const filters = specs?.map(
    (file) => ("/" + file).replace(/[.*+?^$(){}|[\]\\]/g, "\\$&").replaceAll("/", "[/\\\\]") + "$",
  );
  const result = spawnSync(process.execPath, [join(cwd, script), ...args, ...(filters ?? [])], {
    cwd,
    encoding: "utf8",
    stdio: specs ? ["inherit", "pipe", "inherit"] : "inherit",
    maxBuffer: 64 * 1024 * 1024,
    env: specs
      ? {
          ...process.env,
          CLAWTRATE_PLAYWRIGHT_SHARD: "1/1",
          CLAWTRATE_PLAYWRIGHT_SPEC: undefined,
          CLAWTRATE_VISUAL_LIGHT: undefined,
          CLAWTRATE_VISUAL_SITE_ONLY: undefined,
          CLAWTRATE_VISUAL_PICTURES: undefined,
          PLAYWRIGHT_JSON_OUTPUT_FILE: undefined,
          PLAYWRIGHT_JSON_OUTPUT_NAME: undefined,
        }
      : process.env,
  });
  if (specs && !result.error && (result.status === 0 || result.stdout)) {
    checkBrowserList(specs, result.stdout);
    const scope = specs.length === 1 ? specs[0] : `${specs.length} browser specs`;
    console.log(`[check:changed] Listed the tests in ${scope} without running them`);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) {
    console.error(
      `[check:changed] ${label} failed after ${seconds}s.`,
      result.error?.message ?? "",
    );
    process.exit(result.status ?? 1);
  }
  console.log(`[check:changed] ${label} passed (${seconds}s)`);
}

type Runner = (name: string, script: string, args: string[], specs?: string[]) => void;

// A local first pass can stop at tests that import the changed sources. If
// even one source has no direct test, leave discovery to Vitest for the batch.
async function directTests(cwd: string, targets: string[]) {
  const sources = targets.filter((file) => !unitTestFile(file));
  if (
    !sources.length ||
    !sources.every((file) => /^(?:apps|packages|tools)\/[^/]+\/src\/.+\.tsx?$/.test(file))
  )
    return;
  const { readImports } = await import("../test/ci-gate.ts");
  const wanted = new Set(sources.map((file) => resolve(cwd, file)));
  const found = new Set<string>();
  const tests = new Set(targets.filter(unitTestFile));
  const entries = globSync(["test/**/*.test.ts", "{apps,packages,tools}/*/test/**/*.test.ts"], {
    cwd,
    exclude: ["**/node_modules/**"],
  });
  for (const entry of entries) {
    const file = resolve(cwd, entry);
    const path = entry.split(sep).join("/");
    if (!lstatSync(file).isFile()) continue;
    for (const dependency of readImports(file, cwd)) {
      if (!wanted.has(dependency)) continue;
      found.add(dependency);
      tests.add(path);
    }
  }
  if (found.size === wanted.size) return [...tests].sort();
}

async function check(cwd: string, inputs: Changes, run: Runner, preview: boolean, direct = false) {
  const { files, deleted } = inputs;
  const scripts = files.filter(scriptFile);
  const paths = (list: string[]) => list.map((file) => `./${file}`);
  const tests = files.filter(checkedTest);
  if (tests.length) {
    if (preview) console.log(`[check:changed] test titles (${tests.length})`);
    else {
      const problems = checkTitles(
        cwd,
        tests.filter((file) => lstatSync(join(cwd, file)).isFile()),
      );
      if (problems.length) throw new Error(problems.join("\n"));
    }
  }
  if (scripts.length) run("oxlint", "node_modules/oxlint/bin/oxlint", paths(scripts));
  if ([...files, ...deleted].some((file) => file.startsWith("packages/machines/src/"))) {
    if (preview) console.log("[check:changed] machines guard");
    else {
      const { checkMachinesBoxGuard } = await import("./lint.ts");
      const failures = checkMachinesBoxGuard(join(cwd, "packages/machines/src"));
      if (failures.length) throw new Error(failures.join("\n"));
    }
  }
  if (files.length)
    run("oxfmt", "node_modules/oxfmt/bin/oxfmt", [
      "--check",
      "--no-error-on-unmatched-pattern",
      ...paths(files),
    ]);

  // The phone's two test projects split the same tests between runtimes.
  // Check both when a file moves between them. Vitest uses neither project.
  const sources = files.filter((file) => typed(file) || PHONE_TEST_PROJECTS.has(file));
  const removed = deleted.some(scriptFile);
  const all =
    files.some((file) => projectConfig(file) && !PHONE_TEST_PROJECTS.has(file)) ||
    deleted.some(projectConfig) ||
    (removed && !coveredRemovals(cwd, inputs));
  const filters = (paths: string[]) => [
    ...new Set(
      paths.map((file) => file.match(/^(?:packages|apps|tools)\/[^/]+\//)?.[0] ?? "tsconfig.json"),
    ),
  ];
  // Test entry points have no downstream consumers. Shared library changes can
  // affect every workspace, so keep checking the full graph in that case.
  const broad =
    all || removed || sources.some((file) => file.startsWith("packages/") && !unitTestFile(file));
  if (sources.length || broad) {
    let projects = broad ? [] : filters(sources);
    const entries = sources.filter(unitTestFile);
    if (entries.some((file) => !file.startsWith("test/"))) {
      // A new test may not be tracked yet, so the repository guard cannot see it.
      const owners = await testProjects(cwd, entries, filters(entries));
      if (!broad && entries.length === sources.length) projects = owners;
    }
    run("typecheck", "tools/typecheck.ts", projects);
  }

  // Collect the edited specs once per suite. Vitest still runs their file readers.
  const specs = scripts.filter(
    (file) => browserTestFile(file) && lstatSync(join(cwd, file)).isFile(),
  );
  for (const [dir, config] of PLAYWRIGHT_SUITES) {
    const selected = specs.filter((file) => file.startsWith(dir));
    if (!selected.length) continue;
    run(
      "playwright",
      "node_modules/@playwright/test/cli.js",
      ["test", "-c", config, "--list", "--forbid-only", "--reporter=json"],
      selected,
    );
  }
  const guards = removed ? ["test/parity.test.ts", "test/no-machine-openclaw.test.ts"] : [];
  const rules =
    !direct && [...files, ...deleted].some((file) => scriptFile(file) && !testEntry(file))
      ? RULE_TESTS.filter((file) => existsSync(join(cwd, file)))
      : [];
  const targets = [
    ...new Set([
      // The Simulator suite has its own Vitest root. The job check lists it
      // there, and the CI gate checks its imports. Helpers still use related.
      ...scripts.filter((file) => file !== SIMULATOR_SUITE && !specs.includes(file)),
      ...files.flatMap(readers),
      ...deleted.flatMap(readers),
      ...guards,
      ...rules,
    ]),
  ];
  if (!targets.length && !all) return;

  const selected = direct && !all && !deleted.length ? await directTests(cwd, targets) : undefined;
  if (selected)
    console.log("[check:changed] Direct tests only. Omit --direct for the full related checks.");
  const entries = selected ?? targets;
  const args = all
    ? ["run"]
    : entries.every(unitTestFile)
      ? ["run", ...paths(entries)]
      : ["related", "--run", "--passWithNoTests", ...paths(entries)];
  run("vitest", "node_modules/vitest/vitest.mjs", args);
}

export async function checkChanged(
  cwd: string,
  args: string[],
  run: Runner = step.bind(null, cwd),
) {
  const cache = join(cwd, "node_modules/.cache/check-changed");
  const preview = args.includes("--plan");
  const refs = args.filter((arg) => arg !== "--fresh" && arg !== "--plan" && arg !== "--direct");
  if (refs.length > 1 || refs[0]?.startsWith("-"))
    throw new Error("Usage: pnpm check:changed [base] [--fresh] [--direct] [--plan]");
  if (preview) {
    console.log("[check:changed] Preview only. No checks will run.");
    run = (name, _script, options, specs = []) => {
      const args = [...options, ...specs].map((arg) =>
        /\s/.test(arg) ? JSON.stringify(arg) : arg,
      );
      console.log([name, ...args].join(" "));
    };
  }
  const ref = refs[0] ?? defaultBase(cwd);
  const inputs = changes(cwd, ref);
  const count = inputs.files.length + inputs.deleted.length;
  if (!count) {
    console.log(`[check:changed] No changes relative to ${ref}.`);
    return;
  }
  const key = fingerprint(cwd, inputs);
  const previous = key ? lastPass(cache, key, inputs.files) : undefined;
  const fresh = args.includes("--fresh");
  const direct = !!key && args.includes("--direct") && !fresh;
  if (direct && previous === "direct") {
    console.log(
      "[check:changed] Reusing the direct pass. Omit --direct for the full related checks.",
    );
    return;
  }
  const tests = previous === "direct" ? undefined : previous;
  if (!preview && (previous === "direct" || (fresh && tests))) rmSync(cache, { force: true });
  if (!fresh && tests?.length === 0) {
    console.log(
      `[check:changed] Reusing the last pass for ${counted(count, "unchanged input")}. Use --fresh to rerun.`,
    );
    return;
  }
  if (!fresh && tests) {
    const edited = tests.length === 1 ? tests[0] : `${tests.length} edited test files`;
    console.log(`[check:changed] Rechecking ${edited} since the last pass.`);
    await check(cwd, { ...inputs, files: tests, deleted: [] }, run, preview);
  } else {
    console.log(`[check:changed] Checking ${count} changed paths against ${ref}`);
    await check(cwd, inputs, run, preview, direct);
  }
  if (!direct) suggestSpecs(cwd, inputs);
  if (preview || !key) return;
  if (fingerprint(cwd, changes(cwd, ref)) !== key) {
    throw new Error("Inputs changed during the check. Run again to check the latest edits.");
  }
  if (!direct) remember(cache, key);
  else if (!tests) remember(cache, `direct\n${key}`);
}

if (import.meta.main) await checkChanged(ROOT, process.argv.slice(2));
