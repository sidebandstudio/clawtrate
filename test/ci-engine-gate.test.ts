// The engine-package job in ci.yml runs on a pull request only when the pull request changes a
// file `pnpm engine:package` uses: one of the changes job's ENGINE_PATHS. This checks that list
// against the script: every file it reaches through imports, the engine and the workspace
// packages the engine bundles, the machines package whose macOS floor it reads, the notices it
// ships, the install script whose team it reads, and the root files it installs from, .npmrc
// among them. It also checks the job's steps, once for each Linux target on its own architecture:
// patchelf at its pinned version installed before the packaging, and the packaged engine run in a
// plain Ubuntu 24.04 container after it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENGINE_PATCHELF_VERSION } from "../apps/desktop/packaging/engine-pins.ts";
import { reached, ROOT, tracked } from "./ci-gate.ts";

const yaml = createRequire(join(ROOT, "apps/desktop/package.json"))("js-yaml") as {
  load(text: string): unknown;
};

type Job = {
  needs?: string | string[];
  if?: string;
  "runs-on"?: string;
  strategy?: { matrix: { include: Record<string, string | string[]>[] } };
  env?: Record<string, string>;
  steps: { name?: string; run?: string; env?: Record<string, string> }[];
};
const workflow = yaml.load(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
  jobs: Record<string, Job>;
};
const gate = workflow.jobs.changes!.steps.find((step) => step.env?.ENGINE_PATHS)!;
const ENGINE_PATHS = gate.env!.ENGINE_PATHS!.split("\n").filter(Boolean);
const covered = new Set(tracked(...ENGINE_PATHS.map((path) => `:(glob)${path}`)));

const ENTRY = "apps/desktop/packaging/engine-package.ts";
const SCRIPT = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts[
  "engine:package"
];

describe("the engine-package job's gate", () => {
  it("runs the job when the changes job says so, and counts it in one check", () => {
    const job = workflow.jobs["engine-package"]!;
    expect(job.if).toBe("needs.changes.outputs.engine == 'true'");
    // Each Linux target on a runner of its own architecture, with that architecture's patchelf.
    expect(job["runs-on"]).toBe("${{ matrix.runner }}");
    expect(job.env!.TARGET).toBe("${{ matrix.target }}");
    const matrix = job.strategy!.matrix.include;
    expect(matrix.map(({ target, runner, patchelf }) => [target, runner, patchelf])).toEqual([
      ["linux-x64", "ubuntu-24.04", `patchelf-${ENGINE_PATCHELF_VERSION}-x86_64.tar.gz`],
      ["linux-arm64", "ubuntu-24.04-arm", `patchelf-${ENGINE_PATCHELF_VERSION}-aarch64.tar.gz`],
    ]);
    for (const leg of matrix) {
      const [first, second, ...rest] = leg["patchelf-sha256"] as string[];
      expect([first, second, rest]).toEqual([
        expect.stringMatching(/^[0-9a-f]{32}$/),
        expect.stringMatching(/^[0-9a-f]{32}$/),
        [],
      ]);
    }
    expect(job.steps.map((step) => step.run).filter(Boolean)).toContain(
      'pnpm engine:package --unsigned --targets "$TARGET" --version 0.0.0-ci.1',
    );
    expect(SCRIPT).toBe(`node ${ENTRY}`);
    const runs = job.steps.map((step) => step.run ?? "");
    const at = (text: string) => runs.findIndex((run) => run.includes(text));
    const packaging = at("pnpm engine:package");
    // patchelf from the pinned release, checked by SHA-256, before the packaging; never apt's.
    const patchelf = at(
      `https://github.com/NixOS/patchelf/releases/download/${ENGINE_PATCHELF_VERSION}/$PATCHELF`,
    );
    expect(patchelf).toBeGreaterThan(-1);
    expect(patchelf).toBeLessThan(packaging);
    expect(runs[patchelf]).toContain(
      'echo "$PATCHELF_SHA256  $RUNNER_TEMP/$PATCHELF" | sha256sum -c -',
    );
    expect(job.steps[patchelf]!.env).toEqual({
      PATCHELF: "${{ matrix.patchelf }}",
      PATCHELF_SHA256: "${{ join(matrix.patchelf-sha256, '') }}",
    });
    expect(runs.join("\n")).not.toContain("apt-get install -y patchelf");
    // After the run on the runner, the same link layout in a container with no libatomic.
    const local = at('said=$("$home/bin/clawtrate-engine" --version --json)');
    const container = at(
      'docker run --rm -v "$home:/engine:ro" ubuntu:24.04 /engine/bin/clawtrate-engine --version --json',
    );
    expect(local).toBeGreaterThan(packaging);
    expect(container).toBeGreaterThan(local);
    expect(runs[container]).toContain("libatomic.so.1");
    expect(runs[container]).toContain('v !== "0.0.0-ci.1"');
    expect(runs[local]).toContain('v !== "0.0.0-ci.1"');
    expect(runs[local]).toContain("clawtrate-engine-0.0.0-ci.1-$TARGET.tar.gz");
    const aggregate = workflow.jobs.engine!;
    expect(aggregate.needs).toEqual(["changes", "engine-package"]);
    expect(aggregate.if).toBe("always()");
    const check = aggregate.steps.map((step) => step.run ?? "").join("\n");
    expect(check).toContain('[ "$CHANGES" = "success" ]');
    expect(check).toContain('[ "$RESULT" = "success" ] || [ "$RESULT" = "skipped" ]');
  });

  it("lists every file the script reaches outside packages/", () => {
    const missing = [...reached([ENTRY])].filter((file) => !covered.has(file));
    expect(missing, "files pnpm engine:package uses that ENGINE_PATHS leaves out").toEqual([]);
  });

  it("lists the engine, the workspace packages it bundles, the notices and the team's script", () => {
    const engine = JSON.parse(readFileSync(join(ROOT, "packages/engine/package.json"), "utf8"));
    const workspace = Object.entries(engine.dependencies as Record<string, string>)
      .filter(([, spec]) => spec.startsWith("workspace:"))
      .map(([name]) => `packages/${name.replace("@clawtrate/", "")}/package.json`);
    for (const file of [
      "packages/engine/package.json",
      ...workspace,
      "packages/engine/third-party-notices.txt",
      // The packaging holds the macOS Node.js to its MACOS_OLDEST.
      "packages/machines/src/look.ts",
      "site/install.sh",
      ".npmrc",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ])
      expect(covered.has(file), file).toBe(true);
  });

  it("lists no path that matches nothing", () => {
    for (const path of ENGINE_PATHS)
      expect(tracked(`:(glob)${path}`).length, `${path} matches a file`).toBeGreaterThan(0);
  });
});
