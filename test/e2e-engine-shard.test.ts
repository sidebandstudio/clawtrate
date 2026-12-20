// Ensures tools/e2e-engine-shard.ts partitions every e2e-engine spec across shards with zero drops or duplicates.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { e2eEngineShards } from "../tools/e2e-engine-shard.ts";
import { ROOT, tracked } from "./ci-gate.ts";
import { tempDir } from "./temp-dir.ts";

describe("e2e-engine shard balancer", () => {
  it("covers every tracked e2e-engine spec exactly once across 6 balanced shards", () => {
    const allSpecs = tracked("e2e-engine/*.spec.ts", "e2e-engine/**/*.spec.ts").sort();
    const shards = e2eEngineShards(6);
    expect(shards).toHaveLength(6);
    for (const shard of shards) expect(shard.length).toBeGreaterThan(0);
    const flat = shards.flat();
    expect(new Set(flat).size).toBe(flat.length);
    expect([...flat].sort()).toEqual(allSpecs);
  });

  it("isolates a heavy spec on its own shard when weighted by duration", () => {
    const weights = new Map<string, number>([["e2e-engine/gaps-conversation.spec.ts", 200]]);
    const shards = e2eEngineShards(6, undefined, weights);
    const heavyShard = shards.find((shard) =>
      shard.includes("e2e-engine/gaps-conversation.spec.ts"),
    );
    expect(heavyShard).toEqual(["e2e-engine/gaps-conversation.spec.ts"]);
  });

  it("#2110: engine shards match literal Windows duration paths and preserve extra arguments", () => {
    const root = tempDir("engine shard-");
    const script = "tools/e2e-engine-shard.ts";
    mkdirSync(join(root, "tools"));
    for (const file of [script, "tools/spec-pattern.ts"]) {
      copyFileSync(join(ROOT, file), join(root, file));
    }
    const cli = join(root, "node_modules/@playwright/test");
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, "cli.js"), "console.log(JSON.stringify(process.argv.slice(2)));");

    mkdirSync(join(root, "e2e-engine/nested"), { recursive: true });
    writeFileSync(join(root, "e2e-engine/a.spec.ts"), "");
    writeFileSync(join(root, "e2e-engine/z.spec.ts"), "");
    writeFileSync(join(root, "e2e-engine/nested/a task[1].spec.ts"), "");
    writeFileSync(
      join(root, "e2e-engine/durations.json"),
      JSON.stringify({ "e2e-engine\\nested\\a task[1].spec.ts": 10, "e2e-engine/z.spec.ts": 10 }),
    );

    const extra = ["--list", "--grep", "tasks & (messages|replies)", "other.spec.ts:12:4"];
    const out = execFileSync(process.execPath, [script, "1", "2", ...extra], {
      cwd: root,
      encoding: "utf8",
    });
    const args = JSON.parse(out) as string[];
    expect(args).toEqual([
      "test",
      "-c",
      "playwright.engine.config.ts",
      ...extra,
      expect.stringMatching(/^\/\^.*\$\/$/),
    ]);
    const filter = new RegExp(args.at(-1)!.slice(1, -1));
    const selected = join(realpathSync(root), "e2e-engine/nested/a task[1].spec.ts")
      .split(sep)
      .join("/");
    expect(selected).toMatch(filter);
    expect(selected.replace("nested/a task[1]", "a")).toMatch(filter);
    expect(selected.replace("nested/a task[1]", "z")).not.toMatch(filter);
    expect(selected.replace("task", "Task")).not.toMatch(filter);
    expect(selected.replace("task[1]", "task1")).not.toMatch(filter);
    expect(selected.replace(".spec.ts", "Xspec.ts")).not.toMatch(filter);
  });
});
