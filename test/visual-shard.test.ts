// Ensures tools/visual-shard.ts partitions every visual spec across shards with zero drops or duplicates.
import { describe, expect, it } from "vitest";
import { visualShards } from "../tools/visual-shard.ts";
import { tracked } from "./ci-gate.ts";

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
});
