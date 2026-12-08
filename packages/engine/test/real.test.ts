import { networkInterfaces, userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { ownEnvironment, realAgents, realEngineOptions } from "../src/real.ts";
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

  it("gives everything else a real engine is started with, and builds new adapters each call", () => {
    // Made up: nothing is read from it.
    const env = { PATH: "/made/up/bin", EMPTY: undefined };
    const options = realEngineOptions(env);
    expect(Object.keys(options).toSorted()).toEqual(["agents", "computer", "env", "importFrom"]);
    expect([...options.agents.keys()].toSorted()).toEqual([...AGENTS].toSorted());
    for (const [kind, adapter] of options.agents) expect(adapter.kind).toBe(kind);
    expect(options.env).toEqual({ PATH: "/made/up/bin" });
    expect(options.importFrom.env).toEqual(env);
    expect(options.importFrom.env).not.toBe(env);
    const again = realEngineOptions(env);
    for (const kind of AGENTS) expect(again.agents.get(kind)).not.toBe(options.agents.get(kind));
  });

  it("tells the computer by its host, system and architecture: no account name, no address", () => {
    const { computer } = realEngineOptions({});
    expect(Object.keys(computer).toSorted()).toEqual(["arch", "host", "os"]);
    const addresses = Object.values(networkInterfaces())
      .flatMap((each) => each ?? [])
      .map((each) => each.address);
    const account = userInfo().username;
    for (const value of Object.values(computer)) {
      expect(value).not.toBe("");
      expect(value).not.toBe(account);
      for (const address of addresses) expect(value).not.toContain(address);
    }
  });
});
