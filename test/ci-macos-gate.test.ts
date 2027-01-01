// Check the test and installer jobs separately. Each step names the inputs
// it reads from disk. Follow their imports to check the job's path list.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { globMatcher, MACOS_PACKAGE_PATHS, MACOS_PATHS } from "../.github/scripts/ci-plan.ts";
import { reached, requiredFiles, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Step = { uses?: string; run?: string };
type Concurrency = { group: string; queue?: string; "cancel-in-progress"?: unknown };
type Job = {
  if?: string;
  needs?: string | string[];
  "runs-on"?: string;
  strategy?: { matrix: Record<string, unknown> };
  concurrency?: Concurrency;
  steps: Step[];
};
type Workflow = {
  on: Record<string, { types?: string[]; paths?: string[] } | null>;
  concurrency?: Concurrency;
  jobs: Record<string, Job>;
};
const read = (name: string) =>
  yaml.load(readFileSync(join(ROOT, ".github/workflows", name), "utf8")) as Workflow;
const workflow = read("ci.yml");
const jobs = [
  ["macos", MACOS_PATHS],
  ["macos-package", MACOS_PACKAGE_PATHS],
] as const;
const macosSteps = jobs.flatMap(([name]) => workflow.jobs[name]!.steps);

/** The built app, from the entries electron-vite builds for main, preload and renderer. */
const APP = [
  "apps/desktop/package.json",
  "apps/desktop/electron.vite.config.ts",
  "apps/desktop/src/main/index.ts",
  "apps/desktop/src/preload/index.ts",
  "apps/desktop/src/renderer",
];

/** The packaged app's launch checks. */
const SPECS = tracked("e2e-packaged/*.spec.ts");

/** What each step uses besides the test files its command names. A path may be a folder. */
const STEPS: { step: string; uses: string[] }[] = [
  { step: "actions/checkout", uses: [] },
  { step: "pnpm/action-setup", uses: ["package.json"] },
  { step: "actions/setup-node", uses: ["pnpm-lock.yaml"] },
  {
    step: "pnpm install --frozen-lockfile",
    uses: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/desktop/package.json"],
  },
  {
    step: "vitest run apps/desktop/test/update/mac-inspection.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/packaging/mac", "apps/desktop/test/mac/first-app.m"],
  },
  {
    step: "vitest run apps/desktop/test/computer-link.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/desktop/packaging/mac",
      "apps/desktop/test/mac/link-channel.c",
      "apps/desktop/test/mac/link-policy.m",
      "apps/desktop/test/mac/paired-frame.m",
      "apps/desktop/test/mac/person-dialog.m",
      "apps/desktop/test/mac/retire-host.m",
      "apps/desktop/test/mac/retire-host.ts",
      "packages/engine/src/mac/packaged.ts",
    ],
  },
  {
    step: "vitest run apps/desktop/test/mac/pmset-real.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/src/main/low-power.ts"],
  },
  {
    step: "vitest run apps/desktop/test/mac/speech-helper.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/desktop/packaging/mac",
      "apps/desktop/test/mac/fixtures/speech-session-driver.m",
    ],
  },
  {
    step: "vitest run apps/desktop/test/mac/engine-launcher.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/packaging/mac"],
  },
  {
    step: "vitest run apps/mobile/test/swift.test.ts",
    uses: [
      "vitest.config.ts",
      "apps/mobile/config/briefs/Brief.swift",
      "apps/mobile/config/widgets/ShownWidget.swift",
      "apps/mobile/modules/clawtrate-fetch/ios/ClawtrateSetupSockets.swift",
      "apps/mobile/modules/clawtrate-layout/ios/VerticalBarInstallation.swift",
      "apps/mobile/modules/clawtrate-preview/ios/PictureBudget.swift",
      "apps/mobile/modules/clawtrate-preview/ios/ReadOnlyPDF.swift",
      "apps/mobile/test/fixtures/brief-names.swift",
      "apps/mobile/test/fixtures/brief-open.swift",
      "apps/mobile/test/fixtures/brief-vector.json",
      "apps/mobile/test/fixtures/engine-pin.swift",
      "apps/mobile/test/fixtures/pdf-form.swift",
      "apps/mobile/test/fixtures/picture-budget.swift",
      "apps/mobile/test/fixtures/vertical-bar.swift",
      "apps/mobile/test/fixtures/widget-privacy.swift",
      "apps/mobile/test/fixtures/widget-timeline.swift",
      "apps/mobile/test/fixtures/widget-working.swift",
    ],
  },
  {
    step: "vitest run packages/engine/test/lan-certificate.test.ts",
    uses: ["vitest.config.ts"],
  },
  { step: "actions/cache", uses: [] },
  { step: "require('electron')", uses: ["apps/desktop/package.json"] },
  {
    step: "vitest run apps/desktop/test/update/asar-trees.test.ts",
    uses: ["vitest.config.ts", "apps/desktop/test/update/asar-trees.electron.ts"],
  },
  {
    step: "pnpm test:desktop-updates",
    uses: ["playwright.updates.config.ts", "e2e-updates", ...APP],
  },
  {
    step: "pnpm package:mac",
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
  {
    step: "pnpm check:packaged",
    uses: ["playwright.packaged.config.ts", "e2e-packaged/global-setup.ts", ...SPECS],
  },
  { step: "actions/upload-artifact", uses: [] },
];

describe("the macos job's gate", () => {
  it("runs the job when the changes job says so", () => {
    for (const [name] of jobs)
      expect(workflow.jobs[name]!.if).toBe(
        `needs.changes.outputs.${name} == 'true' && github.event_name != 'pull_request'`,
      );
  });

  it("names what each of the job's steps uses", () => {
    for (const step of macosSteps) {
      const text = step.uses ?? step.run ?? "";
      const named = STEPS.filter((entry) => text.includes(entry.step));
      expect(named.length, `the macos step "${text.split("\n")[0]}" is named here once`).toBe(1);
    }
    for (const entry of STEPS) {
      const steps = macosSteps.filter((step) => (step.uses ?? step.run ?? "").includes(entry.step));
      expect(
        steps.length,
        `"${entry.step}" names at least one step of the macos jobs`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(jobs)("#2761: %s covers the inputs of each step", (name, paths) => {
    const covered = new Set(tracked(...paths.map((path) => `:(glob)${path}`)));
    const missing = new Set<string>();
    for (const entry of STEPS) {
      const matching = workflow.jobs[name]!.steps.filter((each) =>
        (each.uses ?? each.run ?? "").includes(entry.step),
      );
      if (!matching.length) continue;
      const tests = matching.flatMap((step) => (step.run ?? "").match(/\S+\.test\.ts/g) ?? []);
      const files = requiredFiles(entry.uses, entry.step);
      for (const file of reached([...tests, ...files]))
        if (!covered.has(file)) missing.add(`${file} (${entry.step})`);
    }
    expect([...missing], `files missing from ${name}`).toEqual([]);
  });

  it("lists no path that matches nothing", () => {
    const paths = [...new Set(jobs.flatMap(([, paths]) => paths))];
    requiredFiles(paths.map((path) => `:(glob)${path}`));
  });
});

/** A waiting line's name, as GitHub would write it for this run. Its `&&` and `||` are JavaScript's. */
function group(
  job: Pick<Job, "concurrency">,
  event: string,
  number?: number,
  matrix: Record<string, unknown> = {},
) {
  const payload = { number, pull_request: { number } };
  const github = { event_name: event, run_id: `run ${event}`, event: payload };
  const endsWith = (text: unknown, end: string) => String(text ?? "").endsWith(end);
  const format = (text: string, ...values: unknown[]) =>
    text.replace(/\{(\d)\}/g, (_, i: string) => String(values[Number(i)]));
  return job.concurrency!.group.replace(/\$\{\{(.+?)\}\}/gs, (_, expression: string) =>
    String(
      new Function("github", "matrix", "endsWith", "format", `return (${expression});`)(
        github,
        matrix,
        endsWith,
        format,
      ),
    ),
  );
}

describe("#5693: pull requests give way on the Macs", () => {
  const LINES = [1, 2, 3, 4, 5, 6].map((line) => `mac-of-six-${line}`);
  /** A pull request's own jobs on a Mac, which one push can start together. */
  const WAITING = [
    ["ci.yml", "macos-package-pr"],
    ["ci.yml", "macos-pr"],
    ["engine-proofs.yml", "proofs"],
    ["first-run.yml", "first-run"],
    ["mark-proof.yml", "mark"],
  ] as const;
  /** Every last digit, and the step from 9 to the next 0. */
  const NUMBERS = Array.from({ length: 11 }, (_, i) => 5690 + i);
  /** On a pull request it runs only when its own files change, and a release waits for it. */
  const OWN_FILES_ONLY = "engine-real-update.yml";

  it.each(["macos", "macos-package"])(
    "a pull request's %s runs the same steps, once its quick checks passed",
    (name) => {
      const { if: _, needs: __, ...queue } = workflow.jobs[name]!;
      const { if: when, needs, concurrency, ...own } = workflow.jobs[`${name}-pr`]!;
      expect(own).toEqual(queue);
      expect(concurrency!.queue).toBe("max");
      expect(concurrency).not.toHaveProperty("cancel-in-progress");
      expect(needs).toEqual(["changes", "lint", "typecheck", "test"]);
      expect(when).toBe(
        `!cancelled() && needs.changes.outputs.${name} == 'true' && ` +
          "github.event_name == 'pull_request' && " +
          "!contains(needs.*.result, 'failure') && !contains(needs.*.result, 'cancelled')",
      );
    },
  );

  it("a pull request's Mac jobs stand in different lines, and each line gets its share", () => {
    const line = ([file, id]: (typeof WAITING)[number], number: number) =>
      group(read(file).jobs[id]!, "pull_request", number, { os: "macos-15" });
    for (const number of NUMBERS) {
      const own = WAITING.map((job) => line(job, number));
      expect(new Set(own).size, `${number}: ${own.join(", ")}`).toBe(WAITING.length);
    }
    for (const job of WAITING) {
      const taken = NUMBERS.map((number) => line(job, number));
      expect([...new Set(taken)].sort(), job.join(" ")).toEqual(LINES);
      for (let i = 1; i < taken.length; i++)
        expect(taken[i], `${job.join(" ")}: ${NUMBERS[i]} after its neighbour`).not.toBe(
          taken[i - 1],
        );
      // Ten digits on six lines: no line takes more than two of them.
      for (const each of LINES)
        expect(
          taken.slice(0, 10).filter((one) => one === each).length,
          `${job.join(" ")} in ${each}`,
        ).toBeLessThanOrEqual(2);
    }
  });

  it("every job on a Mac stands in a line for pull requests only, or never runs on one", () => {
    const waiting: string[] = [];
    for (const file of tracked(".github/workflows/*.yml")) {
      const name = file.slice(".github/workflows/".length);
      const { on, jobs: all } = read(name);
      for (const [id, job] of Object.entries(all)) {
        const mac = /\bmacos-\d/.test(JSON.stringify([job["runs-on"], job.strategy?.matrix ?? ""]));
        if (!mac) continue;
        const label = `${name} ${id}`;
        if (!("pull_request" in on)) {
          expect(job, label).not.toHaveProperty("concurrency");
          continue;
        }
        if (name === OWN_FILES_ONLY) {
          expect(on.pull_request?.paths).toEqual([
            `.github/workflows/${name}`,
            "e2e-packaged/engine-real-update/**",
          ]);
          continue;
        }
        // The plan never picks it for a pull request (test/ci-plan.test.ts).
        if (job.if === "needs.changes.outputs.keychain == 'true'") continue;
        if (job.if?.endsWith("&& github.event_name != 'pull_request'")) {
          expect(job, label).not.toHaveProperty("concurrency");
          continue;
        }
        waiting.push(label);
        expect(job.concurrency?.queue, label).toBe("max");
        const systems = (job.strategy?.matrix.os as string[] | undefined) ?? ["macos-15"];
        for (const os of systems) {
          const line = group(job, "pull_request", 5693, { os });
          if (os === "macos-15") expect(LINES, label).toContain(line);
          else expect(line, label).toContain("run pull_request");
        }
        // Main, a release and a run by hand each keep to themselves, and so does each of a run's jobs.
        for (const event of ["push", "schedule", "workflow_dispatch", "merge_group"]) {
          if (job.if?.includes("github.event_name == 'pull_request'")) continue;
          const own = systems.map((os) => group(job, event, undefined, { os }));
          expect(new Set(own).size, label).toBe(systems.length);
          for (const line of own) expect(line, label).toContain(`run ${event}`);
        }
      }
    }
    expect(waiting.sort()).toEqual(WAITING.map((job) => job.join(" ")));
  });
});

describe("#6637: Packaged first run waits until a pull request is ready", () => {
  const firstRun = read("first-run.yml");
  const job = firstRun.jobs["first-run"]!;
  const WALKED = "packages/ui/src/Shell.tsx";

  /** Whether the job's own condition lets it run. Its operators are JavaScript's. */
  const allowed = (event: string, draft?: boolean): boolean =>
    new Function("github", `return (${job.if ?? true});`)({
      event_name: event,
      event: { pull_request: { draft } },
    });
  /** Whether GitHub runs the job for this pull request event, with `file` changed. */
  const runs = (action: string, draft: boolean, file = WALKED): boolean => {
    // What GitHub listens to where a workflow names no types.
    const { types = ["opened", "synchronize", "reopened"], paths = [] } = firstRun.on.pull_request!;
    // The last matching pattern wins.
    const rule = paths.findLast((path) => globMatcher(path.replace(/^!/, ""))(file));
    const matches = rule !== undefined && !rule.startsWith("!");
    return types.includes(action) && matches && allowed("pull_request", draft);
  };

  it("a matching draft skips it, and marking that draft ready runs it without another commit", () => {
    expect(runs("opened", true)).toBe(false);
    expect(runs("ready_for_review", false)).toBe(true);
  });

  it.each(["opened", "synchronize", "reopened"])("a ready pull request %s runs it", (action) => {
    expect(runs(action, false)).toBe(true);
  });

  it.each(["synchronize", "reopened", "labeled"])("a draft %s does not run it", (action) => {
    expect(runs(action, true)).toBe(false);
  });

  it.each(["docs/README.md", "packages/engine/test/lan-certificate.test.ts"])(
    "a ready pull request that changes only %s does not run it",
    (file) => {
      for (const action of ["opened", "synchronize", "reopened", "ready_for_review"])
        expect(runs(action, false, file), action).toBe(false);
    },
  );

  it("the draft rule never stops main or a run by hand, and each has groups of its own", () => {
    for (const level of [firstRun, job]) {
      const own = ["push", "workflow_dispatch"].map((event) => {
        expect(firstRun.on).toHaveProperty(event);
        expect(allowed(event), event).toBe(true);
        const line = group(level, event);
        expect(line).toContain(`run ${event}`);
        return line;
      });
      expect(new Set([...own, group(level, "pull_request", 6637)]).size).toBe(3);
    }
  });
});
