// Check the test and installer jobs separately. Each step names the inputs
// it reads from disk. Follow their imports to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { plan, WINDOWS_PATHS, WINDOWS_PACKAGE_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
};
type Job = { if?: string; "runs-on"?: string; "timeout-minutes"?: number; steps: Step[] };
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const jobs = [
  ["windows", WINDOWS_PATHS],
  ["windows-package", WINDOWS_PACKAGE_PATHS],
] as const;
const halves = ["windows", "windows-engine"] as const;
const stepsOf = (name: string) =>
  (name === "windows" ? [...halves, "windows-probe"] : [name]).flatMap(
    (each) => workflow.jobs[each]!.steps,
  );
const windowsSteps = jobs.flatMap(([name]) => stepsOf(name));

/** The built app, from the entries electron-vite builds for main, preload, renderer and engine utility. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/engine/utility.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

function stepText(step: Step): string {
  return [step.name, step.uses, step.with?.name, step.run].filter(Boolean).join("\n");
}

const STEPS: { step: string; uses: string[] }[] = [
  { step: "git config --global core.autocrlf false", uses: [] },
  { step: "actions/checkout", uses: [] },
  { step: "pnpm/action-setup", uses: ["package.json"] },
  { step: "actions/setup-node", uses: ["pnpm-lock.yaml"] },
  {
    step: "pnpm install --frozen-lockfile",
    uses: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/desktop/package.json"],
  },
  {
    step: "vitest run ./test/windows.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/update/windows-download-acl.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/update/windows-install-guard.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/windows-attachments.test.ts",
    // The walk stops at packages/, where the engine's and agents' suites are, so the files they
    // import from test/ are named here, with the run's global setup. The engine and agents they run
    // are in WINDOWS_PATHS whole; the desktop app's suites are walked.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/held-start.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    // What the files import is held to the job's paths by the #312 check below.
    step: "vitest run @files",
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  { step: "actions/cache", uses: [] },
  { step: "require('electron')", uses: ["apps/desktop/package.json"] },
  {
    step: "vitest run apps/desktop/test/windows-secure-storage.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "vitest run ./packages/engine/test/tunnel-windows.test.ts",
    // As for the attachments: the walk stops at packages/, so the files it imports from test/ are named here.
    uses: ["vitest.config.ts", "test/run-temp.ts", "test/temp-dir.ts"],
  },
  {
    step: "vitest run ./apps/desktop/test/tailscale-pairing.test.ts",
    uses: ["vitest.config.ts", "test/run-temp.ts"],
  },
  {
    step: "pnpm test:desktop-updates",
    uses: ["playwright.updates.config.ts", "e2e-updates", ...APP],
  },
  {
    step: "vitest run ./apps/desktop/test/windows-trial-native.test.ts",
    uses: ["vitest.config.ts"],
  },
  {
    step: "pnpm package:win",
    uses: [
      ...APP,
      "apps/desktop/packaging",
      "apps/desktop/resources",
      "assets/brand/logo.png",
      "assets/brand/generated.json",
      // The engine it bundles, and the packages the engine runs.
      "packages/engine",
      "packages/agents",
      "packages/import",
      "packages/machines",
    ],
  },
  { step: "windows-installer", uses: [] },
  { step: "Install for the current user, silently", uses: [] },
  {
    step: "Check the Start menu shortcut opens the installed app",
    uses: ["apps/desktop/src/main/identity.ts"],
  },
  {
    step: "pnpm check:packaged",
    uses: ["playwright.packaged.config.ts", "e2e-packaged"],
  },
  { step: "Uninstall silently and check nothing", uses: [] },
  { step: "packaged-results", uses: [] },
];

/** The test files vitest.config.ts runs when no job picks them. */
const UNIT_GLOBS = [
  "packages/*/test/**/*.test.ts",
  "tools/*/test/**/*.test.ts",
  "apps/*/test/**/*.test.ts",
  "test/**/*.test.ts",
];

/** Files the windows job runs whole, by their name alone: no list, count or workflow edit. */
const WINDOWS_FILE = /\.windows\.test\.ts$/;

/** Each other step of the windows job that runs vitest: its test files and its `-t` filter. */
const vitestSteps = stepsOf("windows").flatMap((step) => {
  const command = step.run?.split("\n").find((line) => /vitest run \S+\.test\.ts/.test(line));
  if (!command) return [];
  const filter = new RegExp(/-t "([^"]+)"/.exec(command)?.[1] ?? "");
  const files = command.match(/[\w./-]+\.test\.ts/g)!.map((file) => file.replace(/^\.\//, ""));
  return [{ files, matches: (name: string) => filter.test(name) }];
});

/**
 * The cases a file leaves to Windows alone: under `runIf`, `skipIf`, `skip(condition)`, a `skip`
 * option, a `?:` that picks `.skip` on one side, or an `if (condition) return;` or `skip()` that
 * opens a case.
 * A condition is worked out from `process.platform` and the file's own constants. One that can't be
 * worked out counts when it, or a constant it names, names Windows.
 */
function windowsOnly(file: string, text: string): { line: number; name: string }[] {
  if (!/win32|windows/i.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression | undefined>();
  /** Names taken out of `process` as its platform. */
  const platforms = new Set<string>();
  const gates: { line: number; name: string }[] = [];
  type Value = boolean | string | undefined;
  const on = (node: ts.Expression, system: string, seen: string[] = []): Value => {
    if (ts.isParenthesizedExpression(node)) return on(node.expression, system, seen);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
      return false;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (/^(process\.platform|(\w+\.)?platform\(\))$/.test(node.getText())) return system;
    if (ts.isIdentifier(node)) {
      if (platforms.has(node.text)) return system;
      const given = constants.get(node.text);
      return given && !seen.includes(node.text)
        ? on(given, system, [...seen, node.text])
        : undefined;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const value = on(node.operand, system, seen);
      return value === undefined ? undefined : !value;
    }
    if (ts.isConditionalExpression(node)) {
      const test = on(node.condition, system, seen);
      return test === undefined
        ? undefined
        : on(test ? node.whenTrue : node.whenFalse, system, seen);
    }
    if (!ts.isBinaryExpression(node)) return undefined;
    const [left, right] = [on(node.left, system, seen), on(node.right, system, seen)];
    const op = node.operatorToken.getText();
    if (op === "&&" && (left === false || right === false)) return false;
    if (op === "||" && (left === true || right === true)) return true;
    if (left === undefined || right === undefined) return undefined;
    if (op === "===") return left === right;
    if (op === "!==") return left !== right;
    return undefined;
  };
  /** The condition's own words and those of each constant it names. */
  const words = (condition: ts.Expression) => {
    let all = condition.getText();
    const add = (node: ts.Node) => {
      if (ts.isIdentifier(node)) all += ` ${constants.get(node.text)?.getText() ?? ""}`;
      ts.forEachChild(node, add);
    };
    add(condition);
    return all;
  };
  const gate = (condition: ts.Expression, runs: boolean, at: ts.Node) => {
    const [windows, linux, mac] = ["win32", "linux", "darwin"].map((system) => {
      const value = on(condition, system);
      return value === undefined ? undefined : Boolean(value) === runs;
    });
    const unclear = windows === undefined && linux === undefined && mac === undefined;
    if (
      unclear
        ? !/win32|windows/i.test(words(condition))
        : windows === false || linux !== false || mac !== false
    )
      return;
    const names: string[] = [];
    for (let up: ts.Node = at; up; up = up.parent)
      if (ts.isCallExpression(up) && up.arguments[0] && ts.isStringLiteralLike(up.arguments[0]))
        names.unshift(up.arguments[0].text);
    gates.push({
      line: source.getLineAndCharacterOfPosition(at.getStart()).line + 1,
      name: names.join(" > "),
    });
  };
  const isCase = (node: ts.Node) =>
    ts.isCallExpression(node) && /^(it|test|describe)\b/.test(node.expression.getText());
  const skipped = /^(it|test|describe)\.skip$/;
  const visit = (node: ts.Node, act: (node: ts.Node) => void) => {
    act(node);
    ts.forEachChild(node, (child) => visit(child, act));
  };
  visit(source, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer?.getText() === "process"
    )
      for (const { name, propertyName } of node.name.elements)
        if ((propertyName ?? name).getText() === "platform") platforms.add(name.getText());
    // A name declared twice can't be worked out.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      constants.set(node.name.text, constants.has(node.name.text) ? undefined : node.initializer);
  });
  visit(source, (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const [given, called] = [node.arguments[0], node.expression.name.text];
      // `.skip("title", ...)` names a case; `ctx.skip(condition)` skips one.
      const title = given && (ts.isStringLiteralLike(given) || ts.isTemplateExpression(given));
      if (given && called === "runIf") gate(given, true, node);
      if (given && (called === "skipIf" || (called === "skip" && !title))) gate(given, false, node);
    }
    if (ts.isConditionalExpression(node)) {
      if (skipped.test(node.whenFalse.getText())) gate(node.condition, true, node);
      if (skipped.test(node.whenTrue.getText())) gate(node.condition, false, node);
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === "skip" &&
      isCase(node.parent.parent)
    )
      gate(node.initializer, false, node);
    if (
      ts.isIfStatement(node) &&
      /^\{?\s*(return\b|(\w+\.)?skip\()[^;]*;\s*\}?$/.test(node.thenStatement.getText()) &&
      ts.isBlock(node.parent) &&
      isCase(node.parent.parent.parent)
    )
      gate(node.expression, false, node);
  });
  return gates;
}

/** The test files that `file` opens by a path of its own, `new URL("./x", import.meta.url)`. */
const opened = (file: string): string[] =>
  [
    ...readFileSync(join(ROOT, file), "utf8").matchAll(
      /new URL\(\s*"(\.{1,2}\/[^"]+)",\s*import\.meta\.url,?\s*\)/g,
    ),
  ]
    .map(([, path]) => posix.join(posix.dirname(file), path!))
    .filter((path) => /(^|\/)test\//.test(path));

describe("the windows job's gate", () => {
  it("runs the job when the changes job says so", () => {
    for (const [name] of jobs)
      expect(workflow.jobs[name]!.if).toBe(`needs.changes.outputs.${name} == 'true'`);
    expect(workflow.jobs["windows-probe"]!.if).toBe(workflow.jobs.windows!.if);
  });

  it("#309: the install guard's step fails unless each of the guard's cases ran and passed", () => {
    const path = "apps/desktop/test/update/windows-install-guard.test.ts";
    const steps = workflow.jobs.windows!.steps.filter((step) => step.run?.includes(path));
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    const run = step.run!;
    // Each case is one entry of the file's cases, run by it.each, or one plain it().
    const source = ts.createSourceFile(
      path,
      readFileSync(join(ROOT, path), "utf8"),
      ts.ScriptTarget.Latest,
    );
    let cases = 0;
    let plain = 0;
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "cases")
        cases = (node.initializer as ts.ArrayLiteralExpression).elements.length;
      if (ts.isCallExpression(node) && node.expression.getText(source) === "it") plain++;
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(source.text).toContain("it.each(cases)(");
    const count = cases + plain;
    expect(cases).toBeGreaterThan(0);
    // A skipped case passes vitest, so the step reads its report and checks the count.
    const report = /--reporter=json --outputFile\.json="([^"]+)"/.exec(run)?.[1];
    expect(report).toBeDefined();
    expect(run).toContain(`$ran = Get-Content -Raw "${report}" | ConvertFrom-Json`);
    expect(run).toContain(
      `if ($ran.numPassedTests -ne ${count} -or $ran.numFailedTests -ne 0) {\n  throw "Expected the ${count} cases`,
    );
    expect(step).not.toHaveProperty("continue-on-error");
    expect(workflow.jobs.windows).not.toHaveProperty("continue-on-error");
  });

  it("names what each of the job's steps uses", () => {
    for (const step of windowsSteps) {
      const text = stepText(step);
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the windows step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) {
      const steps = windowsSteps.filter((step) => stepText(step).includes(entry.step));
      expect(
        steps.length,
        `"${entry.step}" names at least one step of the windows jobs`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(jobs)("#2761: %s covers the inputs of each step", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = stepsOf(name).filter((each) => stepText(each).includes(entry.step));
      if (!matching.length) continue;
      const tests = matching.flatMap(
        (step) =>
          (step.run ?? "").match(/\S+\.test\.ts/g)?.map((f) => f.replace(/^\.\//, "")) ?? [],
      );
      const files = entry.uses.flatMap((path) => {
        const found = tracked(path);
        expect(found.length, `${path}, which "${entry.step}" uses, exists`).toBeGreaterThan(0);
        return found;
      });
      for (const file of reached([...tests, ...files]))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], `files missing from ${name}`).toEqual([]);
  });

  it.each(jobs)("#2761: %s covers shared core and ui files with a win32 branch", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const shared = tracked(
      "packages/core/src/**/*.ts",
      "packages/ui/src/**/*.ts",
      "packages/ui/src/**/*.tsx",
    );
    const missing = shared.filter(
      (file) => /\bwin32\b/.test(readFileSync(join(ROOT, file), "utf8")) && !covered.has(file),
    );
    expect(missing, `shared core/ui source files mentioning win32 left out of ${name}`).toEqual([]);
  });

  it("lists no path that matches nothing", () => {
    for (const path of new Set(jobs.flatMap(([, paths]) => paths)))
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });

  it("#4005: runs the first window's probe once, after Electron is fetched, and fails unless every case passes", () => {
    const probeFile = "apps/desktop/test/windows-trial-native.test.ts";
    const variable = "CLAWTRATE_WINDOWS_TRIAL_NATIVE_TESTS";
    const { steps, "runs-on": runner } = workflow.jobs["windows-probe"]!;
    // A GitHub-hosted image. On any other runner the probe fails its first case.
    expect(runner).toMatch(/^windows-\d{4}$/);
    const at = steps.findIndex((step) => step.run?.includes(probeFile));
    expect(at).toBeGreaterThan(
      steps.findIndex((step) => step.run?.includes("require('electron')")),
    );
    // One run in all the workflows, and no other step, job or workflow sets the variable.
    for (const file of tracked(".github/workflows/*.yml")) {
      const text = readFileSync(join(ROOT, file), "utf8");
      const times = file === ".github/workflows/ci.yml" ? 1 : 0;
      expect(text.split(probeFile).length - 1, file).toBe(times);
      expect(text.split(variable).length - 1, file).toBe(times);
    }
    const probe = steps[at]!;
    expect(probe.env).toEqual({ [variable]: "1" });
    expect(probe["timeout-minutes"]).toBe(10);
    expect(probe).not.toHaveProperty("if");
    expect(probe).not.toHaveProperty("continue-on-error");
    // The whole file, with no name filter, retry or pass on no tests, then the count its report gives.
    const [command, report, count] = probe.run!.split("\n");
    expect(command).toBe(
      `pnpm exec vitest run ./${probeFile} --reporter=verbose --reporter=json --outputFile.json="$env:RUNNER_TEMP\\first-window.json"`,
    );
    expect(report).toBe(
      `$ran = Get-Content -Raw "$env:RUNNER_TEMP\\first-window.json" | ConvertFrom-Json`,
    );
    // Each case the file declares, so one that is skipped or missing fails the step.
    const cases = readFileSync(join(ROOT, probeFile), "utf8").match(
      /\bit(?:\.\w+\([^()]*\))?\(\s*"/g,
    );
    expect(count).toBe(
      `if ($ran.numTotalTests -ne ${cases?.length} -or $ran.numPassedTests -ne ${cases?.length}) {`,
    );
  });

  it("#312: a case that runs only on Windows is in a file the windows job runs", () => {
    const missing = tracked(...UNIT_GLOBS.map((glob) => `:(glob)${glob}`))
      .filter((file) => !WINDOWS_FILE.test(file))
      .flatMap((file) =>
        windowsOnly(file, readFileSync(join(ROOT, file), "utf8"))
          .filter(({ name }) => !vitestSteps.some((s) => s.files.includes(file) && s.matches(name)))
          .map(({ line, name }) => `${file}:${line} ${name}`),
      );
    expect(
      missing,
      "These cases run only on Windows, and no step of the windows job runs them. Move each to a file named <what>.windows.test.ts beside its own: the windows job runs every such file whole, with no other change. If a case runs on another system too, write its condition with process.platform, which this check can read",
    ).toEqual([]);
  });

  it("#312: every *.windows.test file is one vitest runs, so the windows job's step finds it", () => {
    const config = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    for (const glob of UNIT_GLOBS) expect(config).toContain(`"${glob}"`);
    const unit = new Set(tracked(...UNIT_GLOBS.map((glob) => `:(glob)${glob}`)));
    expect(
      tracked(":(glob)**/*.windows.test.*").filter((file) => !unit.has(file)),
      "Vitest doesn't run these, so the windows job's step fails. Rename each to <what>.windows.test.ts in a test folder vitest.config.ts includes",
    ).toEqual([]);
  });

  it("#312: the two Windows jobs run each tracked *.windows.test file exactly once", () => {
    const files = tracked(":(glob)**/*.windows.test.*");
    const selected = halves.flatMap((name) => {
      const job = workflow.jobs[name]!;
      expect(job.if).toBe("needs.changes.outputs.windows == 'true'");
      expect(job["runs-on"]).toBe("windows-2025");
      expect(job).not.toHaveProperty("continue-on-error");
      const steps = job.steps.filter((step) => step.run?.includes("vitest run @files"));
      expect(steps, name).toHaveLength(1);
      const step = steps[0]!;
      // Ask Git for the files using the workflow's own pathspecs.
      const specs = [...step.run!.split("\n")[0]!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
      expect(specs.length).toBeGreaterThan(0);
      expect(step.run).toBe(
        [
          `$files = @(git -c core.quotePath=false ls-files -- ${specs.map((spec) => `"${spec}"`).join(" ")})`,
          `if ($LASTEXITCODE -ne 0 -or $files.Count -eq 0) { throw "Could not list Windows tests." }`,
          `pnpm exec vitest run @files --maxWorkers=1 --testTimeout=60000 --reporter=verbose --reporter=json --outputFile.json="$env:RUNNER_TEMP\\windows-files.json"`,
          `$ran = Get-Content -Raw "$env:RUNNER_TEMP\\windows-files.json" | ConvertFrom-Json`,
          `if ($ran.testResults.Count -ne $files.Count -or -not $ran.success -or $ran.numPassedTests -ne $ran.numTotalTests) {`,
          `  throw "Expected every case of the $($files.Count) *.windows.test files to run and pass on Windows; $($ran.numPassedTests) of $($ran.numTotalTests) cases in $($ran.testResults.Count) files passed."`,
          `}`,
          ``,
        ].join("\n"),
      );
      expect(step).not.toHaveProperty("if");
      expect(step).not.toHaveProperty("continue-on-error");
      expect(step).not.toHaveProperty("env");
      const picked = tracked(...specs);
      expect(picked.length).toBeGreaterThan(0);
      if (name === "windows-engine")
        expect(picked).toEqual(files.filter((file) => file.startsWith("packages/engine/")));
      return picked;
    });
    expect(selected.sort()).toEqual(files.sort());
  });

  it("#312: both Windows jobs start for new files and their test helpers", () => {
    const starts = (file: string) =>
      ["pull_request", "merge_group"].every((event) => plan({ event, files: [file] }).plan.windows);
    expect(starts("packages/engine/test/any.windows.test.ts")).toBe(true);
    expect(starts("apps/desktop/test/any.windows.test.ts")).toBe(true);
    // Their helpers in a test folder. Like the job's other steps, it leaves shared package code,
    // such as packages/core, to the lists' own reasons.
    const files = tracked(":(glob)**/*.windows.test.ts");
    expect(
      [...reached(files, { packages: true })]
        .filter((file) => /(^|\/)test\//.test(file))
        .filter((file) => !starts(file)),
      "A change to these doesn't start the windows job. Add them to WINDOWS_PATHS in .github/scripts/ci-plan.ts",
    ).toEqual([]);
  });

  it.each(halves)(
    "#6313: %s has 15 minutes for the *.windows.test.ts files and 35 for the job",
    (name) => {
      const { steps, "timeout-minutes": limit } = workflow.jobs[name]!;
      const step = steps.find((each) => each.run?.includes("vitest run @files"));
      expect(step?.["timeout-minutes"]).toBe(15);
      expect(limit).toBe(35);
    },
  );

  it("#2110: the windows job starts for each test file that a *.windows.test.ts file opens by its path", () => {
    const starts = (file: string) =>
      ["pull_request", "merge_group"].every((event) => plan({ event, files: [file] }).plan.windows);
    const read = reached(tracked(":(glob)**/*.windows.test.ts"), { packages: true });
    const found = new Set<string>();
    // What a file opened so opens is walked too, and what a TypeScript one imports: the loop goes on
    // with what it adds. A path put together at run time isn't seen.
    for (const file of read) {
      if (!/(^|\/)test\//.test(file)) continue;
      for (const path of opened(file)) {
        found.add(path);
        for (const each of reached([path], { packages: true })) read.add(each);
      }
    }
    expect([...found]).toContain("packages/agents/test/acp/fake-kiro.mjs");
    expect(
      [...read].filter((file) => /(^|\/)test\//.test(file) && !starts(file)),
      "A change to these doesn't start the windows job. Add them to WINDOWS_PATHS in .github/scripts/ci-plan.ts",
    ).toEqual([]);
  });
});
