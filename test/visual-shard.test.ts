// Ensures tools/visual-shard.ts partitions every visual spec across shards with zero drops or duplicates.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { visualShards } from "../tools/visual-shard.ts";
import { ROOT, tracked } from "./ci-gate.ts";
import { tempDir } from "./temp-dir.ts";

const script = "tools/visual-shard.ts";

function visualFixture(prefix: string) {
  const root = tempDir(prefix);
  mkdirSync(join(root, "tools"));
  for (const file of [script, "tools/spec-pattern.ts"]) {
    copyFileSync(join(ROOT, file), join(root, file));
  }
  mkdirSync(join(root, "visual/nested"), { recursive: true });
  const cli = join(root, "node_modules/@playwright/test");
  mkdirSync(cli, { recursive: true });
  return { root, cli: join(cli, "cli.js") };
}

describe("visual shard balancer", () => {
  it("covers every tracked visual spec exactly once across 16 balanced shards", () => {
    const allSpecs = tracked("visual/*.spec.ts", "visual/**/*.spec.ts").sort();
    const shards = visualShards(16);
    expect(shards).toHaveLength(16);
    for (const shard of shards) expect(shard.length).toBeGreaterThan(0);
    const flat = shards.flat();
    expect(new Set(flat).size).toBe(flat.length);
    expect([...flat].sort()).toEqual(allSpecs);
  });

  it("isolates an outlier spec with huge test count on its own shard when weighted by count", () => {
    const weights = new Map<string, number>([["visual/legibility.visual.spec.ts", 500]]);
    const shards = visualShards(16, undefined, weights);
    const legibilityShard = shards.find((shard) =>
      shard.includes("visual/legibility.visual.spec.ts"),
    );
    expect(legibilityShard).toEqual(["visual/legibility.visual.spec.ts"]);
  });

  it("#2110: visual shards match literal Windows paths and keep light twin titles intact", () => {
    const { root, cli } = visualFixture("visual shard-");
    writeFileSync(join(root, "visual/a.visual.spec.ts"), "");
    writeFileSync(join(root, "visual/nested/a view (dark)+.visual.spec.ts"), "");

    // The recorded two seconds outweigh the default for a single test, but not the listed pair.
    writeFileSync(
      join(root, "visual/durations.json"),
      JSON.stringify({ "visual\\a.visual.spec.ts": 2 }),
    );

    writeFileSync(
      cli,
      String.raw`
        if (process.argv.includes("--reporter=json")) {
          const title = "nested\\a view (dark)+.visual.spec.ts";
          const specs = [{ title: "view light" }, { title: "view dark" }];
          const timed = { file: "a.visual.spec.ts", specs: [{ tests: [{}, {}, {}] }] };
          const suites = [timed, { file: "visual\\" + title, title, specs }];
          console.log(JSON.stringify({ suites }));
        } else {
          const file = process.env.CLAWTRATE_VISUAL_TWINS_FILE;
          const twins = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
          console.log(JSON.stringify({ args: process.argv.slice(2), twins }));
        }
      `,
    );

    const extra = ["--list", "--grep", "view (dark|dim)$", "other.visual.spec.ts:3"];
    const out = execFileSync(process.execPath, [script, "1", "2", ...extra], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CLAWTRATE_VISUAL_LIGHT: "twinless" },
    });
    const result = JSON.parse(out) as { args: string[]; twins: string[] };
    expect(result).toEqual({
      args: [
        "test",
        "-c",
        "playwright.visual.config.ts",
        ...extra,
        expect.stringMatching(/^\/\^.*\$\/$/),
      ],
      twins: ["chromium nested\\a view (dark)+.visual.spec.ts view light"],
    });
    const filter = new RegExp(result.args.at(-1)!.slice(1, -1));
    const selected = join(realpathSync(root), "visual/nested/a view (dark)+.visual.spec.ts")
      .split(sep)
      .join("/");
    expect(selected).toMatch(filter);
    expect(selected.replace("(dark)+", "dark")).not.toMatch(filter);
    expect(selected.replace(".spec.ts", "Xspec.ts")).not.toMatch(filter);
  });

  it("#2110: one full visual shard fits the Windows command line under a long checkout path", () => {
    const { root, cli } = visualFixture("long checkout [1] ".repeat(6));
    writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)));");
    const files = Array.from(
      { length: 300 },
      (_, i) => `visual/nested/夜 view[1]-${i}.visual.spec.ts`,
    );
    for (const file of files) writeFileSync(join(root, file), "");
    writeFileSync(
      join(root, "visual/durations.json"),
      JSON.stringify(Object.fromEntries(files.map((file) => [file, 1]))),
    );

    const out = execFileSync(process.execPath, [script, "1", "1", "--list"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CLAWTRATE_VISUAL_LIGHT: "" },
    });
    const args = JSON.parse(out) as string[];
    expect(args).toHaveLength(5);
    const pattern = args.at(-1)!;
    // Leave room for Node, the Playwright CLI path and extra options within 32,767 characters.
    expect(pattern.length).toBeLessThan(24_000);
    expect(pattern).toMatch(/^\/\^.*\$\/$/);
    const filter = new RegExp(pattern.slice(1, -1));
    const checkout = realpathSync(root).split(sep).join("/");
    for (const file of files) expect(`${checkout}/${file}`).toMatch(filter);
    const first = `${checkout}/${files[0]}`;
    expect(first.replace("view[1]", "view1")).not.toMatch(filter);
    expect(first.replace("view", "View")).not.toMatch(filter);
    expect(first.replace("checkout [1]", "checkout 1")).not.toMatch(filter);
    expect(`${first}.bak`).not.toMatch(filter);
  });
});
