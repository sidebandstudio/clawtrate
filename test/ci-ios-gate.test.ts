// The iOS workflow runs on a pull request only when the pull request changes one of its
// pull_request paths. A pull request's job runs the engine checks jobs.ts's PR_CHECKS names, and
// starts no development gateway. This checks those paths against what that job loads: every file
// the workflow's steps run, the app the build bundles, the checks in the Simulator folder (Vitest
// loads them all for any check), and every file those import. The walk stops at packages/: the
// paths name the engine's packages, and the nightlies check the rest of the shared code on main.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { key as keyOf, files as readByJob } from "../.github/scripts/ios-pr-files.ts";
import { ENGINE_JOBS, JOBS, PR_CHECKS } from "../apps/mobile/simulator/jobs.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";
import { tempDir } from "./temp-dir.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  if?: string;
  "runs-on"?: string;
  env?: Record<string, string>;
  steps: Step[];
  "timeout-minutes"?: number | string;
};
type Input = { description: string; type: string; default: unknown };
const TEXT = readFileSync(join(ROOT, ".github/workflows/ios.yml"), "utf8");
const workflow = yaml.load(TEXT) as {
  on: {
    pull_request: { paths: string[] };
    schedule?: { cron: string }[];
    workflow_dispatch: { inputs: Record<string, Input> };
  };
  jobs: {
    resolve: Job & { outputs: Record<string, string> };
    simulator: Job & { strategy: { matrix: { job: string } } };
  } & Record<string, Job>;
};
const PATHS = workflow.on.pull_request.paths;
const included = PATHS.filter((path) => !path.startsWith("!"));
const covered = new Set(
  tracked(
    ...PATHS.map((path) =>
      path.startsWith("!") ? `:(glob,exclude)${path.slice(1)}` : `:(glob)${path}`,
    ),
  ),
);
const SCRIPTS = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts as Record<
  string,
  string
>;

/** The repository files a step's command runs: `node <file>`, or a root script that does. */
function runs(command: string): string[] {
  const files = [...command.matchAll(/\bnode (\S+\.ts)\b/g)].map((match) => match[1]!);
  for (const [, name] of command.matchAll(/\bpnpm (\S+)/g)) {
    const script = SCRIPTS[name!];
    if (script) files.push(...[...script.matchAll(/\bnode (\S+\.ts)\b/g)].map((m) => m[1]!));
  }
  return files;
}

const stepFiles = workflow.jobs.simulator.steps.flatMap((step) => runs(step.run ?? ""));
/** `pnpm mobile:check` runs Vitest in the Simulator folder, so every file there runs. */
const SIMULATOR = "apps/mobile/simulator";
/** `pnpm mobile:build` bundles the app from its package's entry. */
const APP_ENTRY = `apps/mobile/${JSON.parse(readFileSync(join(ROOT, "apps/mobile/package.json"), "utf8")).main}`;

/**
 * Files a reached file starts by path rather than imports: `new URL("./x.ts", import.meta.url)`,
 * a path from its own folder (as in metro.config.js's `join(__dirname, "scripts/page-host.mts")`),
 * or a string that is a tracked TypeScript file's path from the repository root (as in
 * `join(REPO, "tools/dev-gateway/src/cli.ts")`).
 */
function startedBy(file: string): string[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  const own = [
    ...text.matchAll(/new URL\(\s*"(\.{1,2}\/[^"]+\.m?ts)",\s*import\.meta\.url/g),
    ...text.matchAll(/join\((?:__dirname|import\.meta\.dirname),\s*"([^"]+\.m?[jt]s)"\)/g),
  ];
  const found = own
    .map((match) => relative(ROOT, resolve(dirname(join(ROOT, file)), match[1]!)))
    .map((path) => path.split("\\").join("/"));
  for (const [, path] of text.matchAll(/"((?:apps|tools|e2e|plugins|scripts)\/[^"\s]+\.m?ts)"/g))
    found.push(path!);
  return found.filter((path) => tracked(path).length > 0);
}

/** Every file a pull request's job loads outside packages/: the files its steps run import. */
function importedByChecks(): Set<string> {
  return reached([...stepFiles, APP_ENTRY, ...tracked(SIMULATOR)]);
}

/**
 * Every file the scheduled jobs' checks reach outside packages/, following imports and files
 * started by path (the development gateway and the scripts it starts). With `packages`, inside
 * packages/ too.
 */
function reachedByChecks(
  from = [...stepFiles, APP_ENTRY, ...tracked(SIMULATOR)],
  { packages = false } = {},
): Set<string> {
  let entries = [...new Set(from)];
  for (;;) {
    const files = reached(entries, { packages });
    const more = [...files].filter((file) => /\.[cm]?[jt]s$/.test(file)).flatMap(startedBy);
    const next = [...new Set([...entries, ...more])];
    if (next.length === entries.length) return files;
    entries = next;
  }
}

describe("the iOS workflow's gate", () => {
  it("runs on a pull request for its paths, and nightly on main", () => {
    expect(PATHS).toContain(".github/workflows/ios.yml");
    expect(PATHS).toContain("apps/mobile/**");
    expect(workflow.on.schedule?.length).toBeGreaterThan(0);
  });

  it("runs one daily nightly on main with no OpenClaw schedule", () => {
    expect(workflow.on.schedule!.map((entry) => entry.cron)).toEqual(["0 9 * * *"]);
  });

  it("finds what the Simulator job runs", () => {
    expect(stepFiles).toContain("apps/mobile/scripts/build.ts");
    expect(stepFiles).toContain("apps/mobile/scripts/check.ts");
    expect(readFileSync(join(ROOT, "apps/mobile/scripts/check.ts"), "utf8")).toContain(
      '"../simulator"',
    );
    for (const file of stepFiles) expect(tracked(file), `${file} exists`).toEqual([file]);
    expect(tracked(APP_ENTRY)).toEqual([APP_ENTRY]);
  });

  it("runs the Simulator checks only through check.ts, which pins their time zone and locale (#945)", () => {
    const commands = workflow.jobs.simulator.steps.map((step) => step.run ?? "");
    expect(commands.filter((command) => /\bvitest\b/.test(command))).toEqual([]);
    expect(commands.filter((command) => /\bpnpm mobile:check\b/.test(command))).toHaveLength(1);
    expect(SCRIPTS["mobile:check"]).toBe("node apps/mobile/scripts/check.ts");
  });

  it("follows the development gateway and the scripts it starts", () => {
    const files = reachedByChecks();
    for (const file of [
      "tools/dev-gateway/src/cli.ts",
      "tools/dev-gateway/src/seed-data.ts",
      "tools/dev-gateway/src/provider-main.ts",
      "tools/dev-gateway/src/coding-agent-mcp.ts",
    ])
      expect(files.has(file), file).toBe(true);
  });

  it("lists every file a pull request's checks import outside apps/mobile/ and packages/", () => {
    const missing = [...importedByChecks()].filter((file) => !covered.has(file));
    expect(missing, "files the Simulator checks import that ios.yml's paths leave out").toEqual([]);
  });

  it("lists the engine's packages, which the phone runs on", () => {
    expect(PATHS).toContain("packages/engine*/**");
    for (const file of ["packages/engine/package.json", "packages/engine-client/package.json"])
      expect(covered.has(file), file).toBe(true);
  });

  it("#2761: Simulator runs exclude only standalone tests in the engine packages", () => {
    expect(PATHS.indexOf("!packages/engine*/test/**/*.test.ts")).toBeGreaterThan(
      PATHS.indexOf("packages/engine*/**"),
    );
    const tests = tracked(":(glob)packages/engine*/test/**/*.test.ts");
    expect(tests.length).toBeGreaterThan(0);
    expect(tests.filter((file) => covered.has(file))).toEqual([]);
    const imports = reached([...stepFiles, APP_ENTRY, ...tracked(SIMULATOR)], { packages: true });
    expect(tests.filter((file) => imports.has(file))).toEqual([]);
  });

  it("lists nothing else that a pull request's checks don't import", () => {
    const imported = importedByChecks();
    const own = [".github/workflows/ios.yml", "apps/mobile/**", "packages/engine*/**"];
    for (const path of included.filter((path) => !own.includes(path)))
      expect(
        tracked(`:(glob)${path}`).some((file) => imported.has(file)),
        `${path} holds a file the checks import`,
      ).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of included)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});

describe("a pull request's Simulator job, which reuses a pass on the same files (#3207)", () => {
  const { simulator, report } = workflow.jobs;
  const lookup = workflow.jobs.resolve;
  const steps = simulator.steps;
  const files = lookup.steps.find((step) => step.id === "files")!;
  const reuse = lookup.steps.find((step) => step.id === "reuse")!;
  const listed = new Set(readByJob());
  const ALL = new Set(tracked());

  /** The tsconfig.json nearest a file with those it extends, and the package.json nearest it. */
  function configs(file: string): string[] {
    const nearest = (name: string) => {
      for (let dir = dirname(file); ; dir = dirname(dir)) {
        const path = dir === "." ? name : `${dir}/${name}`;
        if (ALL.has(path)) return path;
        if (dir === ".") return undefined;
      }
    };
    const found = [nearest("package.json")];
    for (let config = nearest("tsconfig.json"); config;) {
      found.push(config);
      const base = ts.readConfigFile(join(ROOT, config), ts.sys.readFile).config?.extends;
      config =
        typeof base === "string" && base.startsWith(".")
          ? relative(ROOT, resolve(ROOT, dirname(config), base))
              .split("\\")
              .join("/")
          : undefined;
    }
    return found.filter((path): path is string => path !== undefined);
  }

  /**
   * What the job reads: the files its steps run, the app and its build's own scripts and config
   * (apps/mobile but its unit tests, which pnpm test runs), the Simulator checks, everything those
   * import or start, in packages/ too, the config each of those is built with, what pnpm install
   * reads, and this workflow. The app's scripts no step runs are read, but not followed.
   */
  function reads(): Set<string> {
    const app = tracked("apps/mobile", ":(exclude)apps/mobile/test");
    const run = app.filter((file) => !file.startsWith("apps/mobile/scripts/"));
    const code = reachedByChecks([...stepFiles, ...run], { packages: true });
    const workspace = (
      yaml.load(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8")) as { packages: string[] }
    ).packages.flatMap((glob) => tracked(`:(glob)${glob}/package.json`));
    const install = [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      ...workspace,
    ];
    const all = new Set([...code, ...app, ...install, ".github/workflows/ios.yml"]);
    for (const file of [...all]) for (const config of configs(file)) all.add(config);
    return all;
  }

  /** The files step's key on HEAD's files after `change` edits a copy of the index. */
  function key(
    change: (git: (...args: string[]) => string, index: string) => void = () => {},
    pr = "7",
  ) {
    const dir = tempDir("ios-key-");
    const env = {
      ...process.env,
      GIT_INDEX_FILE: join(dir, "index"),
      GITHUB_OUTPUT: join(dir, "output"),
      PR: pr,
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, env }).toString();
    git("read-tree", "HEAD");
    change(git, env.GIT_INDEX_FILE);
    writeFileSync(env.GITHUB_OUTPUT, "");
    execFileSync("bash", ["-eo", "pipefail", "-c", files.run!], { cwd: ROOT, env, stdio: "pipe" });
    return /^key=(.+)$/m.exec(readFileSync(env.GITHUB_OUTPUT, "utf8"))?.[1];
  }
  /** Points `path` in the index at another file's content, adding it if it is new. */
  const swap = (path: string) => (git: (...args: string[]) => string) => {
    const other = git("rev-parse", "HEAD:LICENSE").trim();
    git("update-index", "--add", "--cacheinfo", `100644,${other},${path}`);
  };

  it("keys on every file the job reads, followed through its imports", () => {
    const read = reads();
    for (const file of [
      "apps/mobile/simulator/harness.ts",
      "packages/engine/src/index.ts",
      // Metro's config starts page-host.mts, one of the app's scripts, which imports this.
      "packages/engine/pages/build.ts",
    ])
      expect(read.has(file), file).toBe(true);
    expect([...read].filter((file) => !listed.has(file))).toEqual([]);
    // What expo prebuild, pod install and Metro read, which no import names.
    for (const file of [
      "apps/mobile/app.json",
      "apps/mobile/metro.config.js",
      "apps/mobile/config/with-briefs.mjs",
      "apps/mobile/modules/clawtrate-layout/expo-module.config.json",
      "apps/mobile/scripts/desktop-view.mjs",
      "packages/engine/pages/build.ts",
      "pnpm-lock.yaml",
      ".gitattributes",
    ])
      expect(listed.has(file), file).toBe(true);
    expect([...listed].filter((file) => file.startsWith("apps/mobile/test/"))).toEqual([]);
  });

  it("is the same key for the same files, and for a change to a file the job doesn't read", () => {
    const same = key();
    expect(same).toMatch(/^ios-pr-7-[0-9a-f]{64}$/);
    expect(key()).toBe(same);
    const desktop = tracked("apps/desktop/src").find((file) => !listed.has(file))!;
    expect(key(swap(desktop))).toBe(same);
    expect(key(swap("apps/desktop/src/new-file.ts"))).toBe(same);
    expect(key(swap("docs/new-file.md"))).toBe(same);
  }, 60_000);

  it("is the same key for a change to shared desktop code the app doesn't reach", () => {
    const same = key();
    // The app names Shell.tsx only in a comment.
    expect(listed.has("packages/ui/src/Shell.tsx")).toBe(false);
    expect(key(swap("packages/ui/src/Shell.tsx"))).toBe(same);
    expect(key(swap("packages/ui/src/new-file.ts"))).toBe(same);
  }, 60_000);

  it("is a new key for a change to the app, a package it imports, the lockfile or this workflow", () => {
    const same = key();
    for (const path of [
      "apps/mobile/src/App.tsx",
      "apps/mobile/src/new-file.ts",
      "packages/engine/src/index.ts",
      "packages/ui/src/format.ts",
      "apps/mobile/modules/clawtrate-layout/ios/ClawtrateMenu.swift",
      "pnpm-lock.yaml",
      ".github/workflows/ios.yml",
      "apps/desktop/src/host/runtime.ts",
    ])
      expect(key(swap(path)), path).not.toBe(same);
    expect(key(undefined, "8")).not.toBe(same);
  }, 60_000);

  it("follows an app script that no step runs once something the job reads starts it", () => {
    const dir = tempDir("ios-key-repo-");
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_INDEX_FILE: undefined } });
    write("package.json", '{ "scripts": {} }');
    write("pnpm-workspace.yaml", "packages:\n  - apps/*\n  - packages/*\n");
    write(".github/workflows/ios.yml", "");
    write("apps/mobile/metro.config.js", 'join(__dirname, "scripts/page-host.mts");\n');
    write("apps/mobile/scripts/page-host.mts", 'import "../../../packages/ui/src/only-here.ts";\n');
    write("packages/ui/src/only-here.ts", "export {};\n");
    write("packages/ui/src/Shell.tsx", "export {};\n");
    git("init", "-q");
    git("add", "-A");
    expect(readByJob(dir)).toContain("packages/ui/src/only-here.ts");
    const same = keyOf(dir);
    write("packages/ui/src/Shell.tsx", "export const changed = true;\n");
    git("add", "-A");
    expect(keyOf(dir)).toBe(same);
    write("packages/ui/src/only-here.ts", "export const changed = true;\n");
    git("add", "-A");
    expect(keyOf(dir)).not.toBe(same);
  });

  it("is a new key when a file the job reads is gone", () => {
    const gone = key((git) => void git("update-index", "--force-remove", "tools/brand/src/png.ts"));
    expect(gone).toMatch(/^ios-pr-7-/);
    expect(gone).not.toBe(key());
  }, 60_000);

  it("gives no key, so the job runs, when the files can't be worked out", () => {
    expect(key((_, index) => writeFileSync(index, "not an index"))).toBe(undefined);
  });

  it("looks the pass up on Linux and then skips the macOS job, after saying whose pass it reused", () => {
    expect(lookup["runs-on"]).toBe("ubuntu-latest");
    expect(files.if).toBe("github.event_name == 'pull_request'");
    expect(files.env!.PR).toBe("${{ github.event.pull_request.number }}");
    expect(reuse).toEqual({
      id: "reuse",
      if: "steps.files.outputs.key",
      uses: "actions/cache/restore@v6",
      with: {
        path: "apps/mobile/build/pr-pass.txt",
        key: "${{ steps.files.outputs.key }}",
        enableCrossOsArchive: true,
      },
    });
    const notice = lookup.steps[lookup.steps.indexOf(reuse) + 1]!;
    expect(notice.if).toBe("steps.reuse.outputs.cache-hit == 'true'");
    expect(notice.run).toContain(`run=$(head -n 1 ${reuse.with!.path})`);
    expect(notice.run).toContain("Reused the pass of $run");
    expect(notice.run).toContain('echo "::notice::$line"');
    expect(lookup.outputs).toMatchObject({
      key: "${{ steps.files.outputs.key }}",
      reused: "${{ steps.reuse.outputs.cache-hit }}",
      "reused-run": "${{ steps.reused.outputs.run }}",
    });
    // The whole Simulator job is skipped, so it never waits for the macOS runner. Every other
    // run has no key, so it never reuses a pass.
    expect(simulator.if).toBe("needs.resolve.outputs.reused != 'true'");
    expect(JSON.stringify(steps)).not.toMatch(/steps\.(?:files|reuse)\./);
    // The nightly report, the one job that reads the Simulator's result, never sees a reuse.
    expect(report!.if).toContain("github.event_name == 'schedule'");
    expect(report!.steps[0]!.run).toContain('[ "$RESULT" = skipped ] && exit 0');
  });

  it("saves a pass only after every step of a pull request's job passed", () => {
    const [record, save] = steps.slice(-2);
    expect(record!.if).toBe("needs.resolve.outputs.key");
    expect(record!.run).toBe(`echo "run $RUN_URL" > ${reuse.with!.path}`);
    // The attempt that passed, which a re-run of the whole workflow doesn't overwrite.
    expect(record!.env!.RUN_URL).toMatch(
      /\/actions\/runs\/\$\{\{ github\.run_id \}\}\/attempts\/\$\{\{ github\.run_attempt \}\}$/,
    );
    expect(save).toEqual({
      if: "needs.resolve.outputs.key",
      uses: "actions/cache/save@v6",
      with: {
        path: reuse.with!.path,
        key: "${{ needs.resolve.outputs.key }}",
        enableCrossOsArchive: true,
      },
    });
  });
});

describe("the iOS workflow's pictures and one-check runs (#1198)", () => {
  const { inputs } = workflow.on.workflow_dispatch;
  const { resolve, simulator } = workflow.jobs;
  const steps = simulator.steps;
  const checks = steps.find((step) => step.run?.includes("pnpm mobile:check"))!;

  it("are off unless a run started by hand asks: pull requests and schedules never set them", () => {
    expect(inputs.shots).toMatchObject({ type: "boolean", default: false });
    expect(inputs.check).toMatchObject({ type: "string", default: "" });
    expect(inputs.duo).toMatchObject({ type: "boolean", default: false });
    // github.event.inputs holds a boolean as the string "false", which an expression reads as true.
    expect(TEXT).not.toContain("github.event.inputs");
    // Every place an input acts. A pull request's or a schedule's run has no inputs, so each
    // reads as off there: a skipped step, an empty value, the event's default jobs, no upload.
    const acting = TEXT.split("\n")
      .map((line) => line.trim().replace(/^- /, ""))
      .filter((line) => !line.startsWith("#"))
      .filter((line) =>
        /\binputs\.(?:shots|check|duo)\b|\boutputs\.(?:check|pattern)\b/.test(line),
      );
    expect(acting).toEqual([
      "check: ${{ steps.check.outputs.check }}",
      "if: inputs.check",
      "CHECK: ${{ inputs.check }}",
      `job: \${{ fromJSON(needs.resolve.outputs.check && '["check"]' || (github.event_name == 'pull_request' && '["pr"]' || '["engine-1", "engine-2", "engine-3", "engine-4", "engine-5", "engine-6", "engine-7", "engine-8", "engine-9", "engine-10", "engine-11", "engine-12", "engine-13", "duo"]')) }}`,
      "EXPO_PUBLIC_CLAWTRATE_BRIEFS: ${{ contains(needs.resolve.outputs.check, 'F-724') && '1' || '' }}",
      "if: matrix.job == 'duo' || startsWith(needs.resolve.outputs.check, 'F-622') || (inputs.duo && needs.resolve.outputs.check)",
      "if: needs.resolve.outputs.check",
      "CHECK: ${{ needs.resolve.outputs.check }}",
      "ONE_CHECK: ${{ steps.one.outputs.pattern }}",
      "CLAWTRATE_IOS_SHOTS: ${{ inputs.shots && format('{0}/ios-shots', runner.temp) || '' }}",
      "if: ${{ !cancelled() && inputs.shots }}",
    ]);
  });

  it("runs one named check, the short set for a pull request, and the engine's jobs and Duo otherwise", () => {
    const matrix =
      /^\$\{\{ fromJSON\(needs\.resolve\.outputs\.check && '([^']+)' \|\| \(github\.event_name == 'pull_request' && '([^']+)' \|\| '([^']+)'\)\) \}\}$/.exec(
        simulator.strategy.matrix.job,
      );
    expect(matrix, "the matrix checks for a pull request before the full suite").not.toBeNull();
    const [, named, pullRequest, otherwise] = matrix!;
    const numbered = JOBS.map((_, i) => i + 1);
    const engine = ENGINE_JOBS.map((_, i) => `engine-${i + 1}`);
    expect(JSON.parse(named!)).toEqual(["check"]);
    expect(JSON.parse(pullRequest!)).toEqual(["pr"]);
    expect(JSON.parse(otherwise!)).toEqual([...numbered, ...engine, "duo"]);
    expect(PR_CHECKS.length).toBeGreaterThan(0);
    // The pull request's job within two hours; every other within three.
    expect(simulator["timeout-minutes"]).toBe("${{ matrix.job == 'pr' && 120 || 180 }}");
  });

  it("installs no OpenClaw in any Simulator job", () => {
    const openclaw = steps.filter((step) => /openclaw|OPENCLAW/.test(step.run ?? ""));
    expect(openclaw).toEqual([]);
    for (const entry of PR_CHECKS) expect(entry.startsWith("on the engine:"), entry).toBe(true);
  });

  it("boots the Simulator in a step of its own after the app builds, never during the build", () => {
    const at = (find: (step: Step) => boolean) => steps.findIndex(find);
    const duo = at((step) => step.name === "Select iPhone Duo on iOS 27.1");
    const build = at((step) => step.run === "pnpm mobile:build");
    const boot = at((step) => step.name === "Boot the Simulator");
    const run = at((step) => step === checks);
    // The Duo's device type is chosen before the boot, which boots that kind.
    expect([duo < build, build < boot, boot < run]).toEqual([true, true, true]);
    expect(steps[boot]!.if).toBeUndefined();
    // A failed boot doesn't end the job: the checks boot once more.
    expect(steps[boot]!.run).toBe(
      'node apps/mobile/scripts/check.ts --boot || echo "::warning::The boot failed; the checks boot once more."',
    );
    expect(steps.filter((step) => /nohup/.test(step.run ?? ""))).toEqual([]);
  });

  it("pass the check to a shell only as a quoted variable, after resolve checks its form", () => {
    // The only expression a command interpolates is the matrix's own job.
    const interpolated = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.flatMap((step) => step.run?.match(/\$\{\{[^}]*\}\}/g) ?? []),
    );
    expect(new Set(interpolated)).toEqual(new Set(["${{ matrix.job }}"]));
    const check = resolve.steps.find((step) => step.id === "check")!;
    expect(check.env).toEqual({ CHECK: "${{ inputs.check }}" });
    expect(check.run).toContain('if [[ ${#CHECK} -gt 400 || ! "$CHECK" =~ $form ]]; then');
    expect(check.run!.trimEnd().split("\n").at(-1)).toBe('echo "check=$CHECK" >> "$GITHUB_OUTPUT"');
    // The starts the job lists use pass; what a shell, or a line of output, would read doesn't.
    const form = new RegExp(/form="([^"]+)"/.exec(check.run!)![1]!);
    for (const entry of JOBS.flat()) expect(form.test(entry), entry).toBe(true);
    // New checks start with their issue number.
    expect(form.test("on the engine: #3222: on iPhone")).toBe(true);
    for (const bad of [
      "",
      "$(id)",
      "`id`",
      'a"b',
      "a|b",
      "a>b",
      "a&b",
      "a\\b",
      "a\nb",
      "a(b)",
      "a*",
    ])
      expect(form.test(bad), bad).toBe(false);

    const one = steps.findIndex((step) => step.id === "one");
    expect(steps[one]!.env).toEqual({ CHECK: "${{ needs.resolve.outputs.check }}" });
    expect(steps[one]!.run).toContain(
      'pattern=$(node apps/mobile/simulator/jobs.ts check "$CHECK")',
    );
    // Resolve selects the device before Vitest lists the checks for it. The selection
    // step only writes fixed values and probes the runner's inventory.
    expect(steps[one - 2]!.run).toBe("pnpm install --frozen-lockfile");
    expect(steps[one - 1]).toEqual({
      name: "Select iPhone Duo on iOS 27.1",
      if: "matrix.job == 'duo' || startsWith(needs.resolve.outputs.check, 'F-622') || (inputs.duo && needs.resolve.outputs.check)",
      run: [
        'echo "CLAWTRATE_IOS_DEVICE_TYPE=iPhone Duo" >> "$GITHUB_ENV"',
        'echo "CLAWTRATE_IOS_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-27-1" >> "$GITHUB_ENV"',
        "xcrun simctl list runtimes -j | jq -e '",
        '  .runtimes[] | select(.isAvailable and .identifier == "com.apple.CoreSimulator.SimRuntime.iOS-27-1")',
        '  | .supportedDeviceTypes[] | select(.identifier == "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo")',
        "' > /dev/null",
        "",
      ].join("\n"),
    });
    expect(one).toBeLessThan(steps.findIndex((step) => step.run === "pnpm mobile:build"));
    expect(checks.run).toContain("pattern=$ONE_CHECK\n");
    expect(checks.run).toContain('--testNamePattern="$pattern"');
    const checkReads = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.flatMap((step) =>
        (step.run ?? "")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /\$(?:\{#?)?(?:CHECK|ONE_CHECK)\b/.test(line)),
      ),
    );
    expect(checkReads).toEqual([
      'if [[ ${#CHECK} -gt 400 || ! "$CHECK" =~ $form ]]; then',
      'echo "check=$CHECK" >> "$GITHUB_OUTPUT"',
      'if ! pattern=$(node apps/mobile/simulator/jobs.ts check "$CHECK"); then',
      'if [ -n "$ONE_CHECK" ]; then',
      "pattern=$ONE_CHECK",
    ]);
  });

  it("upload the pictures' folder alone, for 3 days, also when a check fails", () => {
    const folder = /format\('\{0\}\/([\w-]+)', runner\.temp\)/.exec(
      checks.env!.CLAWTRATE_IOS_SHOTS!,
    )![1]!;
    const pictures = steps.filter((step) => String(step.with?.path).includes(folder));
    expect(pictures).toEqual([
      {
        if: "${{ !cancelled() && inputs.shots }}",
        uses: "actions/upload-artifact@v7",
        with: {
          name: "ios-shots-${{ matrix.job }}",
          path: `\${{ runner.temp }}/${folder}/*.png`,
          "retention-days": 3,
        },
      },
    ]);
    // The checks' step alone sets the folder ...
    const setting = Object.values(workflow.jobs).flatMap((job) => [
      job.env,
      ...job.steps.map((step) => step.env),
    ]);
    expect(setting.filter((env) => env && "CLAWTRATE_IOS_SHOTS" in env)).toEqual([checks.env]);
    // ... and only shoot() reads it, writing nothing there but its light and dark pictures.
    const code = ["apps", "tools"].flatMap((dir) => [`${dir}/**/*.ts`, `${dir}/**/*.mts`]);
    const readers = tracked(...code.map((glob) => `:(glob)${glob}`)).filter((file) =>
      /CLAWTRATE_IOS_SHOTS\b/.test(
        readFileSync(join(ROOT, file), "utf8").replace(/^\s*(?:\/\/|\*).*$/gm, ""),
      ),
    );
    expect(readers).toEqual(["apps/mobile/simulator/harness.ts"]);
    const harness = readFileSync(join(ROOT, readers[0]!), "utf8");
    expect(harness.match(/env\.CLAWTRATE_IOS_SHOTS/g)).toHaveLength(1);
    const shoot = harness.slice(harness.indexOf("export async function shoot("));
    const body = shoot.slice(0, shoot.indexOf("\n}\n"));
    // Its four uses of the folder: read it, return without it, make it, and name each picture.
    expect(body.match(/\bdir\b/g)).toHaveLength(4);
    expect(body).toContain("const dir = process.env.CLAWTRATE_IOS_SHOTS;");
    expect(body).toContain("if (!dir) return;");
    expect(body).toContain("mkdirSync(dir, { recursive: true });");
    expect(body).toContain("const file = join(dir, `${name}-${appearance}.png`);");
    // A picture is the screen, or the app switcher's snapshot of the app that a check read.
    expect(body).toContain("if (picture) copyFileSync(picture, file);\n    else screenshot(file);");
  });

  it("keeps the Maestro screenshots, hierarchies and development logs for 3 days on failure", () => {
    expect(steps.filter((step) => String(step.with?.path).includes("build/maestro"))).toEqual([
      {
        if: "failure()",
        uses: "actions/upload-artifact@v7",
        with: {
          name: "ios-maestro-${{ matrix.job }}",
          path: [
            "apps/mobile/build/maestro/**/screenshots/*.png",
            "apps/mobile/build/maestro/**/screen-hierarchy/*.json",
            "apps/mobile/build/maestro/logs/gateway.log",
            "apps/mobile/build/maestro/logs/provider.log",
            "apps/mobile/build/maestro/logs/ordinary/gateway.log",
            "apps/mobile/build/maestro/logs/ordinary/provider.log",
            "apps/mobile/build/maestro/logs/profile/gateway.log",
            "apps/mobile/build/maestro/logs/profile/provider.log",
            "",
          ].join("\n"),
          "include-hidden-files": true,
          "retention-days": 3,
        },
      },
    ]);
  });
});
