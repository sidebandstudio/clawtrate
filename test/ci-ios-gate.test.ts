// The iOS workflow runs on a pull request only when the pull request changes one of its
// pull_request paths. A pull request's job runs the engine checks jobs.ts's PR_CHECKS names, and
// starts no development gateway. This checks those paths against what that job loads: every file
// the workflow's steps run, the app the build bundles, the checks in the Simulator folder (Vitest
// loads them all for any check), and every file those import. The walk stops at packages/: the
// paths name the engine's packages, and the nightlies check the rest of the shared code on main.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ENGINE_JOBS, JOBS, PR_CHECKS } from "../apps/mobile/simulator/jobs.ts";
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
};
type Job = { env?: Record<string, string>; steps: Step[]; "timeout-minutes"?: number | string };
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
const covered = new Set(tracked(...PATHS.map((path) => `:(glob)${path}`)));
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
 * or a string that is a tracked TypeScript file's path from the repository root (as in
 * `join(REPO, "tools/dev-gateway/src/cli.ts")`).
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
 * started by path (the development gateway and the scripts it starts).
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

  it("lists nothing else that a pull request's checks don't import", () => {
    const imported = importedByChecks();
    const own = [".github/workflows/ios.yml", "apps/mobile/**", "packages/engine*/**"];
    for (const path of PATHS.filter((path) => !own.includes(path)))
      expect(
        tracked(`:(glob)${path}`).some((file) => imported.has(file)),
        `${path} holds a file the checks import`,
      ).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});

describe("a pull request's Simulator job, skipped for files it passed on", () => {
  const { resolve, simulator, passed } = workflow.jobs;
  const files = resolve.steps.find((step) => step.id === "files")!;
  const restore = resolve.steps.find((step) => step.id === "passed")!;
  /** Each `git ls-files` command's pathspecs, as the step's shell reads them. */
  const pathspecs = files
    .run!.replace(/\\\n\s*/g, "")
    .split("\n")
    .flatMap((line) => /git ls-files -s -- (.+)$/.exec(line.trim())?.[1] ?? [])
    .map((specs) => specs.split(/\s+/).map((spec) => spec.replace(/^'(.*)'$/, "$1")));
  const hashed = new Set(pathspecs.flatMap((specs) => tracked(...specs)));

  it("keys on every file the job reaches, in packages/ too", () => {
    expect(pathspecs).toHaveLength(2);
    const reach = reached([...reachedByChecks()], { packages: true });
    expect([...reach].filter((file) => !hashed.has(file))).toEqual([]);
    expect(hashed.has(".github/workflows/ios.yml")).toBe(true);
    expect(hashed.has("pnpm-lock.yaml")).toBe(true);
  });

  it("runs unless that key passed, and saves it only after the job passes", () => {
    expect(files.if).toBe("github.event_name == 'pull_request'");
    expect(restore).toMatchObject({
      if: "github.event_name == 'pull_request'",
      uses: "actions/cache/restore@v6",
      with: { key: "${{ steps.files.outputs.key }}", "lookup-only": true },
    });
    expect(resolve.outputs.passed).toBe("${{ steps.passed.outputs.cache-hit }}");
    expect((simulator as Job & { if?: string }).if).toBe("needs.resolve.outputs.passed != 'true'");
    expect((passed as Job & { if?: string }).if).toBe(
      "github.event_name == 'pull_request' && needs.simulator.result == 'success'",
    );
    const save = passed!.steps.find((step) => step.uses === "actions/cache/save@v6")!;
    expect(save.with).toEqual({
      path: restore.with!.path,
      key: "${{ needs.resolve.outputs.key }}",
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
      `job: \${{ fromJSON(needs.resolve.outputs.check && '["check"]' || (github.event_name == 'pull_request' && '["pr"]' || '["engine-1", "engine-2", "engine-3", "engine-4", "engine-5", "engine-6", "duo"]')) }}`,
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
