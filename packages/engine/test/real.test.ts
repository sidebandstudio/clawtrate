import { describe, expect, it } from "vitest";
import { ownEnvironment, realAgents } from "../src/real.ts";
import { AGENTS } from "../src/wire/frames.ts";

describe("what a real engine is started with", () => {
  it("has an adapter for every agent kind a bot can run on, and no other", () => {
    const agents = realAgents();
    expect([...agents.keys()].toSorted()).toEqual([...AGENTS].toSorted());
    for (const [kind, adapter] of agents) expect(adapter.kind).toBe(kind);
  });

  it("builds new adapters each time, so two engines share none", () => {
    expect(realAgents().get("codex")).not.toBe(realAgents().get("codex"));
  });

  it("passes on the environment's set values only", () => {
    expect(ownEnvironment({ A: "1", B: undefined, C: "" })).toEqual({ A: "1", C: "" });
  });
});
