// Ensures tools/e2e-engine-shard.ts partitions every e2e-engine spec across shards with zero drops or duplicates.
import { describe, expect, it } from "vitest";
import { e2eEngineShards } from "../tools/e2e-engine-shard.ts";
import { tracked } from "./ci-gate.ts";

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
});
