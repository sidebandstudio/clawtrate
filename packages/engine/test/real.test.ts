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

describe("the installers' folders on the agents' PATH", () => {
  const HOME = "/people/someone";
  const LOCAL = `${HOME}/.local/bin`;

  it("comes after the PATH's own entries, which keep their order", () => {
    const env = ownEnvironment({ PATH: "/b:/a", HOME }, "darwin", "/elsewhere");
    expect(env.PATH).toBe(`/b:/a:${LOCAL}`);
  });

  it("is not added again when the PATH has it, with or without a trailing slash", () => {
    expect(ownEnvironment({ PATH: `${LOCAL}/:/a`, HOME }, "linux", HOME).PATH).toBe(`${LOCAL}/:/a`);
  });

  it("is named from the given home when the environment has none", () => {
    expect(ownEnvironment({ PATH: "/a" }, "darwin", HOME).PATH).toBe(`/a:${LOCAL}`);
  });

  it("leaves an environment without a PATH as it is, and fills an empty one", () => {
    expect(ownEnvironment({ HOME }, "darwin", HOME)).toEqual({ HOME });
    expect(ownEnvironment({ PATH: "", HOME }, "darwin", HOME).PATH).toBe(LOCAL);
  });

  it("names each installer's folder on Windows once, whatever the case of the PATH", () => {
    const env = ownEnvironment(
      { Path: "D:\\Tools;d:\\people\\someone\\.local\\bin", USERPROFILE: "D:\\People\\Someone" },
      "win32",
      "D:\\Elsewhere",
    );
    expect(env).toEqual({
      Path: [
        "D:\\Tools",
        "d:\\people\\someone\\.local\\bin",
        "D:\\People\\Someone\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin",
      ].join(";"),
      USERPROFILE: "D:\\People\\Someone",
    });
  });
});
