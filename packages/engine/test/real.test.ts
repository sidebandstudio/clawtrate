import { networkInterfaces, userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { ownEnvironment, realAgents, realEngineOptions } from "../src/real.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";

describe("what a real engine is started with", () => {
  it("has an adapter for every agent kind the engine knows, offered or not, and no other", () => {
    const agents = realAgents();
    expect([...agents.keys()].toSorted()).toEqual([...KNOWN_AGENTS].toSorted());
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
    const env = { PATH: "/made/up/bin", HOME: "/made/up/person", EMPTY: undefined };
    const options = realEngineOptions(env);
    expect(Object.keys(options).toSorted()).toEqual([
      "agents",
      "computer",
      "env",
      "importFrom",
      "trash",
    ]);
    expect([...options.agents.keys()].toSorted()).toEqual([...KNOWN_AGENTS].toSorted());
    for (const [kind, adapter] of options.agents) expect(adapter.kind).toBe(kind);
    // The installers' folders come after the PATH's own; nothing lets it install or sign in.
    expect(options.env).toEqual({
      HOME: "/made/up/person",
      PATH:
        process.platform === "win32"
          ? expect.stringMatching(/^\/made\/up\/bin;/u)
          : "/made/up/bin:/made/up/person/.local/bin",
    });
    expect(options.importFrom.env).toEqual(env);
    expect(options.importFrom.env).not.toBe(env);
    // The person's Trash is in the same home, on this system.
    expect(options.trash).toEqual({
      platform: process.platform,
      home: options.importFrom.home,
      env,
    });
    const again = realEngineOptions(env);
    for (const kind of KNOWN_AGENTS)
      expect(again.agents.get(kind)).not.toBe(options.agents.get(kind));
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
        "D:\\People\\Someone\\AppData\\Local\\Kiro-Cli",
      ].join(";"),
      USERPROFILE: "D:\\People\\Someone",
    });
  });

  it("F-757: keeps a Kiro folder already on Windows PATH in place", () => {
    const Path = "D:\\Tools;d:\\local data\\kiro-cli\\;D:\\More";
    const env = ownEnvironment({ Path, LocalAppData: "D:\\Local Data" }, "win32", "D:\\Home");
    expect(env.Path?.split(";")).toEqual([
      ...Path.split(";"),
      "D:\\Home\\.local\\bin",
      "D:\\Local Data\\Programs\\OpenAI\\Codex\\bin",
    ]);
  });
});
