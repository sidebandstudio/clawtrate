// The iOS workflow runs on a pull request only when the pull request changes one of its
// pull_request paths. A pull request's job runs the engine checks jobs.ts's PR_CHECKS names, and
// starts no development gateway. This checks those paths against what that job loads: every file
// the workflow's steps run, the app the build bundles, the checks in the Simulator folder (Vitest
// loads them all for any check), and every file those import. The exclusions are checked through
// the engine packages too. The nightlies check the rest of the shared code on main.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { plan } from "../.github/scripts/ci-plan.ts";
import { DUO_JOBS, ENGINE_JOBS, PR_CHECKS } from "../apps/mobile/simulator/jobs.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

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
  "continue-on-error"?: boolean;
};
type Job = { env?: Record<string, string>; steps: Step[]; "timeout-minutes"?: number | string };
type Input = { description: string; type: string; default: unknown };
const TEXT = readFileSync(join(ROOT, ".github/workflows/ios.yml"), "utf8");
const workflow = yaml.load(TEXT) as {
  concurrency: { group: string };
  on: {
    pull_request: { paths: string[]; types: string[] };
    schedule?: { cron: string }[];
    workflow_dispatch: { inputs: Record<string, Input> };
  };
  jobs: {
    resolve: Job & { if: string; outputs: Record<string, string> };
    build: Job & { if: string };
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
 * or a string that is a tracked TypeScript file's path from the repository root.
 */
function startedBy(file: string): string[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  const found = [...text.matchAll(/new URL\(\s*"(\.{1,2}\/[^"]+\.m?ts)",\s*import\.meta\.url/g)]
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
 * started by path.
 */
function reachedByChecks(): Set<string> {
  let entries = [...new Set([...stepFiles, APP_ENTRY, ...tracked(SIMULATOR)])];
  for (;;) {
    const files = reached(entries);
    const more = [...files].filter((file) => /\.m?ts$/.test(file)).flatMap(startedBy);
    const next = [...new Set([...entries, ...more])];
    if (next.length === entries.length) return files;
    entries = next;
  }
}

describe("the iOS workflow's gate", () => {
  const files = reachedByChecks();
  const inputs = reached([...files, ...tracked("apps/mobile/scripts")], { packages: true });

  it("runs on a pull request for its paths, and nightly on main", () => {
    expect(PATHS).toContain(".github/workflows/ios.yml");
    expect(PATHS).toContain("apps/mobile/**");
    expect(workflow.on.schedule?.length).toBeGreaterThan(0);
  });

  it("waits for readiness or full checks and leaves a running Simulator alone on other labels", () => {
    const { types } = workflow.on.pull_request;
    expect(types).toEqual(["opened", "synchronize", "reopened", "ready_for_review", "labeled"]);
    expect(workflow.concurrency).toMatchObject({ "cancel-in-progress": true });
    expect(workflow.jobs.simulator).toMatchObject({
      needs: ["resolve", "build"],
      if:
        "!cancelled() && needs.resolve.result == 'success' && " +
        "(needs.build.result == 'success' || needs.build.result == 'skipped')",
    });

    const condition = workflow.jobs.resolve.if;
    const group = workflow.concurrency.group.match(/^ios-\$\{\{(.+?)\}\}$/)![1];
    const run = new Function(
      "github",
      "contains",
      "format",
      `return [${condition}, ${group}]`.replaceAll("labels.*.name", "labels"),
    );
    const check = (action: string, draft?: boolean, labels: string[] = [], id = 9) =>
      run(
        {
          event_name: draft === undefined ? action : "pull_request",
          event: {
            action,
            pull_request: draft === undefined ? {} : { number: 7, draft, labels },
            label: { name: labels.at(-1) },
          },
          run_id: id,
        },
        (names: string[], name: string) => names.includes(name),
        (pattern: string, id: number) => pattern.replace("{0}", String(id)),
      );
    for (const action of ["opened", "reopened", "synchronize"]) {
      expect(check(action, true)).toEqual([false, "run-9"]);
      expect(check(action, false)).toEqual([true, "pr-7"]);
      expect(check(action, true, ["full checks"])).toEqual([true, "pr-7"]);
    }
    expect(check("ready_for_review", false)).toEqual([true, "pr-7"]);
    expect(check("labeled", true, ["full checks"])).toEqual([true, "pr-7"]);
    expect(check("labeled", true, ["full checks", "other"])).toEqual([false, "run-9"]);
    expect(check("labeled", false, ["full checks"])).toEqual([false, "run-9"]);
    expect(check("schedule")).toEqual([true, "run-9"]);
    expect(check("workflow_dispatch", undefined, [], 10)).toEqual([true, "run-10"]);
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

  it("#2337: the phone's engine fixture builds its files without loading the development gateway", () => {
    const files = reached(["apps/mobile/simulator/engine-fixture.ts"]);
    expect([...files].filter((file) => file.startsWith("tools/dev-gateway/"))).toEqual([]);
    expect(files.has("tools/scripted-files.ts")).toBe(true);
  });

  it("#3707: Simulator checks and their CI triggers are independent of the development gateway", () => {
    expect(files.has("apps/mobile/simulator/engine-fixture.ts")).toBe(true);
    for (const paths of [files, covered])
      expect([...paths].filter((file) => file.startsWith("tools/dev-gateway/"))).toEqual([]);
  });

  it("lists every file a pull request's checks import outside apps/mobile/ and packages/", () => {
    const missing = [...importedByChecks()].filter((file) => !covered.has(file));
    expect(missing, "files the Simulator checks import that ios.yml's paths leave out").toEqual([]);
  });

  it("lists the core's source and the engine's packages, which the phone runs on, and not the interface's", () => {
    expect(PATHS).toContain("packages/core/src/**");
    expect(PATHS).toContain("packages/engine*/**");
    for (const file of [
      "packages/core/src/index.ts",
      "packages/engine/package.json",
      "packages/engine-client/package.json",
    ])
      expect(covered.has(file), file).toBe(true);
    expect([...covered].filter((file) => file.startsWith("packages/ui/"))).toEqual([]);
  });

  it("#2761: a Mac driver, packaging or released-client edit keeps its own checks without booting a phone", () => {
    for (const path of [
      "packages/engine/src/mac/**/*.ts",
      "packages/engine/scripts/build.ts",
      "packages/engine/scripts/computer-build.ts",
      "packages/engine/third-party-notices.txt",
      "packages/engine/test/older-client.mjs",
      "packages/engine/test/older-clients-prepare.sh",
      "packages/engine/test/older-releases.json",
    ]) {
      expect(PATHS.indexOf("!" + path), path).toBeGreaterThan(PATHS.indexOf("packages/engine*/**"));
      const files = tracked(":(glob)" + path);
      expect(files.length, path).toBeGreaterThan(0);
      for (const file of files) {
        expect(inputs.has(file) || covered.has(file), file).toBe(false);
        const { plan: jobs } = plan({ event: "pull_request", files: [file] });
        expect(jobs.test, file).toBe(true);
        if (file.includes("/test/")) expect(jobs.older, file).toBe(true);
        else if (file.includes("/src/mac/")) expect(jobs.macos, file).toBe(true);
        else expect(jobs.engine, file).toBe(true);
      }
    }
    for (const file of [
      "packages/engine/src/start.ts",
      "packages/engine/src/tools/page-preview.ts",
      "packages/engine/pages/build.ts",
      "packages/engine-client/src/index.ts",
      "apps/mobile/simulator/engine-fixture.ts",
    ])
      expect(covered.has(file), file).toBe(true);
  });

  it("#2761: TypeScript test helpers keep their unit checks without starting a Simulator", () => {
    const separate = ["apps/mobile/tsconfig.node.json", "apps/mobile/tsconfig.render.json"];
    for (const file of separate)
      expect(PATHS.indexOf(`!${file}`)).toBeGreaterThan(PATHS.indexOf("apps/mobile/**"));
    for (const root of ["apps/mobile", "packages/engine*"]) {
      const pattern = `${root}/test/**/*.ts`;
      expect(PATHS.indexOf(`!${pattern}`)).toBeGreaterThan(PATHS.indexOf(`${root}/**`));
      separate.push(...tracked(`:(glob)${pattern}`));
    }
    expect(separate).toContain("apps/mobile/test/fixtures/waits.ts");
    expect(separate).toContain("packages/engine-client/test/engine.ts");
    expect(separate.filter((file) => covered.has(file) || inputs.has(file))).toEqual([]);
    for (const file of separate) {
      const { plan: jobs } = plan({ event: "pull_request", files: [file] });
      expect(jobs.lint && jobs.typecheck && jobs.test, file).toBe(true);
    }
    for (const file of [
      "apps/mobile/tsconfig.json",
      "apps/mobile/test/fixtures/vertical-bar.swift",
      "apps/mobile/simulator/ios.test.ts",
      "apps/mobile/simulator/engine-fixture.ts",
      "packages/engine/src/start.ts",
    ])
      expect(covered.has(file), file).toBe(true);
  });

  it("lists nothing else that a pull request's checks don't import", () => {
    const imported = importedByChecks();
    const own = [
      ".github/workflows/ios.yml",
      "apps/mobile/**",
      "packages/core/src/**",
      "packages/engine*/**",
    ];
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
      "if: github.event_name != 'pull_request' && !needs.resolve.outputs.check",
      `job: \${{ fromJSON(needs.resolve.outputs.check && '["check"]' || (github.event_name == 'pull_request' && '["pr"]' || '["engine-1", "engine-2", "engine-3", "engine-4", "engine-5", "engine-6", "engine-7", "engine-8", "engine-9", "engine-10", "engine-11", "engine-12", "engine-13", "engine-14", "engine-15", "duo-1", "duo-2"]')) }}`,
      "EXPO_PUBLIC_CLAWTRATE_BRIEFS: ${{ contains(needs.resolve.outputs.check, 'F-724') && '1' || '' }}",
      `if: "startsWith(matrix.job, 'duo-') || startsWith(needs.resolve.outputs.check, 'on the engine: F-622') || (inputs.duo && needs.resolve.outputs.check)"`,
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
    const engine = ENGINE_JOBS.map((_, i) => `engine-${i + 1}`);
    expect(JSON.parse(named!)).toEqual(["check"]);
    expect(JSON.parse(pullRequest!)).toEqual(["pr"]);
    expect(JSON.parse(otherwise!)).toEqual([...engine, ...DUO_JOBS.map((_, i) => `duo-${i + 1}`)]);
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
    const shared = workflow.jobs.build;
    expect(shared.if).toBe("github.event_name != 'pull_request' && !needs.resolve.outputs.check");
    expect(shared.steps.some((step) => step.run === "pnpm mobile:build")).toBe(true);
    expect(steps[build]!.if).toBe("needs.build.result == 'skipped'");
    const download = at((step) => step.uses === "actions/download-artifact@v8");
    expect(steps[download]!.with?.name).toBe(shared.steps.at(-1)!.with?.name);
    expect(steps[download]!.if).toBe("needs.build.result == 'success'");
    expect(steps[download + 1]!.run).toContain("tar -xf");
    expect(steps[download + 1]!.if).toBe(steps[download]!.if);
    expect(download + 1).toBeLessThan(boot);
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
    for (const entry of ENGINE_JOBS.flat()) expect(form.test(entry), entry).toBe(true);
    // New checks start with their issue number.
    expect(form.test("on the engine: #3222: on iPhone")).toBe(true);
    expect(form.test("on the engine: F-235: + on the engine: F-648:")).toBe(true);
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
      if: "startsWith(matrix.job, 'duo-') || startsWith(needs.resolve.outputs.check, 'on the engine: F-622') || (inputs.duo && needs.resolve.outputs.check)",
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
    // The beginning it looks for is one the Duo's checks have, and none of the ordinary iPhone's.
    const begins = (title: string) => title.startsWith("on the engine: F-622");
    expect(DUO_JOBS.flat().filter(begins)).toHaveLength(4);
    expect(ENGINE_JOBS.flat().filter(begins)).toEqual([]);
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

  it("keeps the Maestro screenshots and hierarchies for 3 days on failure", () => {
    expect(steps.filter((step) => String(step.with?.path).includes("build/maestro"))).toEqual([
      {
        if: "failure()",
        uses: "actions/upload-artifact@v7",
        with: {
          name: "ios-maestro-${{ matrix.job }}",
          path: [
            "apps/mobile/build/maestro/**/screenshots/*.png",
            "apps/mobile/build/maestro/**/screen-hierarchy/*.json",
            "",
          ].join("\n"),
          "include-hidden-files": true,
          "retention-days": 3,
        },
      },
    ]);
  });
});

describe("the iOS workflow's set-up", () => {
  it("#4771: tries setting up pnpm once more when the first try fails, and no other step", () => {
    const setUp = (job: Job) =>
      job.steps.flatMap((step, at) => (step.uses?.startsWith("pnpm/action-setup@") ? [at] : []));
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (name !== "build" && name !== "simulator") {
        expect(setUp(job), name).toEqual([]);
        continue;
      }
      // Straight after the checkout, before anything is built, booted or opened.
      expect(setUp(job), name).toEqual([1, 2]);
      expect(job.steps[0]!.uses, name).toBe("actions/checkout@v7");
      expect(job.steps[1], name).toEqual({
        id: "pnpm",
        uses: "pnpm/action-setup@v6",
        "continue-on-error": true,
      });
      // The second try only after a failed first, with nothing changed; its failure stops the job.
      expect(job.steps[2], name).toEqual({
        if: "steps.pnpm.outcome == 'failure'",
        uses: "pnpm/action-setup@v6",
      });
      expect(
        job.steps.filter((step) => /steps\.pnpm\b/.test(step.if ?? "")),
        name,
      ).toHaveLength(1);
    }
  });
});
