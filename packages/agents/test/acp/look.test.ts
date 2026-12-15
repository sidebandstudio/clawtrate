// A look at an ACP agent's program: found as a session finds it, its models from one short run of
// it, and nothing said of its sign-in. The run is a stand-in; the program found is a file that
// nothing runs.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { COULD_NOT_LOOK, type ProgramCall, type ProgramResult } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE, openCodeModels } from "../../src/acp/opencode.ts";
import { flush, ScriptedAcp } from "./scripted.ts";

/** A folder with a file named like the program, which nothing runs. */
function withProgram(): string {
  const folder = tempDir("acp-look-");
  const path = join(folder, "opencode");
  writeFileSync(path, "#!/bin/sh\nexit 3\n");
  chmodSync(path, 0o755);
  return folder;
}

/** An adapter whose look's run answers `result`, keeping each call. */
function looking(result: ProgramResult | "never" | "throws") {
  const calls: ProgramCall[] = [];
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "0.0.0-test",
    host: { platform: "darwin", exists: () => false },
    startProgram: (call) => {
      calls.push(call);
      if (result === "throws") throw new Error("PATH=/secret could not start");
      return {
        ended: result === "never" ? new Promise(() => {}) : Promise.resolve(result),
        stop() {},
      };
    },
  });
  return { adapter, calls };
}

const LISTED = "opencode/big-pickle\nbravo/large\nbravo/small\n";

describe("a look at OpenCode", () => {
  it("is not found when no program is on the PATH, and runs nothing", async () => {
    const { adapter, calls } = looking({ code: 0, stdout: LISTED });
    const env = { PATH: tempDir("empty-path-") };
    const look = await adapter.look({ env, cwd: "/", signal: new AbortController().signal });
    expect(look).toEqual({ found: false });
    expect(calls).toEqual([]);
  });

  it("lists its models from `opencode models` and says nothing of its sign-in", async () => {
    const folder = withProgram();
    const { adapter, calls } = looking({ code: 0, stdout: LISTED, stderr: "a warning" });
    const env = { PATH: folder, KEPT: "yes" };
    const cwd = tempDir("engine-cwd-");
    const look = await adapter.look({ env, cwd, signal: new AbortController().signal });
    expect(look).toEqual({
      found: true,
      models: ["opencode/big-pickle", "bravo/large", "bravo/small"].map((id) => ({
        id,
        name: id,
        isDefault: false,
        efforts: [],
        fast: false,
      })),
    });
    expect("signedIn" in look).toBe(false);
    expect(calls).toEqual([
      { command: join(folder, "opencode"), args: ["models"], cwd, env, stdin: "" },
    ]);
  });

  it("could not look when the run fails, prints something else, is stopped or never starts", async () => {
    const folder = withProgram();
    const input = (signal = new AbortController().signal) => ({
      env: { PATH: folder },
      cwd: "/",
      signal,
    });
    for (const result of [
      { code: 1, stdout: LISTED },
      { code: 0, stdout: "Error: something went wrong\n" },
    ]) {
      expect(await looking(result).adapter.look(input())).toEqual(COULD_NOT_LOOK);
    }
    expect(await looking("throws").adapter.look(input())).toEqual(COULD_NOT_LOOK);
    const stop = new AbortController();
    const pending = looking("never").adapter.look(input(stop.signal));
    stop.abort();
    expect(await pending).toEqual(COULD_NOT_LOOK);
    const stopped = new AbortController();
    stopped.abort();
    const { adapter, calls } = looking({ code: 0, stdout: LISTED });
    expect(await adapter.look(input(stopped.signal))).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("never looks at a folder of its own: OpenCode has no setting for one", async () => {
    const { adapter, calls } = looking({ code: 0, stdout: LISTED });
    const look = await adapter.look({
      env: { PATH: withProgram() },
      home: tempDir("home-"),
      cwd: "/",
      signal: new AbortController().signal,
    });
    expect(look).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("starts no sign-in of its own, takes no permission mode, and keeps its model a session", () => {
    const { adapter } = looking({ code: 0, stdout: "" });
    expect("signInLaunch" in adapter).toBe(false);
    expect(adapter.capabilities()).toMatchObject({
      permissionModes: [],
      ownPermissions: true,
      modelPerSession: true,
      hasSpeedOption: false,
    });
  });
});

describe("OpenCode's list of models, read", () => {
  it("keeps each model the binding can hold it to, once, in its order", () => {
    const read = openCodeModels("a/one\r\n\n  b/two/three  \na/one\nc/{env:X}\n");
    expect(read?.map((model) => model.id)).toEqual(["a/one", "b/two/three"]);
    expect(openCodeModels("")).toEqual([]);
  });

  it("reads nothing from output that is not a list of models", () => {
    for (const stdout of ["a/one\nNot a model\n", "no-provider\n", "/model\n", "a/one two\n"])
      expect(openCodeModels(stdout), stdout).toBeUndefined();
  });
});

describe("OpenCode's starts, one at a time", () => {
  it("starts a session, a look's run and the next session each once the one before is done", async () => {
    const folder = withProgram();
    const programs: ScriptedAcp[] = [];
    const runs: ProgramCall[] = [];
    let endRun: (result: ProgramResult) => void = () => {};
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "0.0.0-test",
      host: { platform: "darwin", exists: () => false },
      start: () => {
        const program = new ScriptedAcp().on("initialize", undefined);
        programs.push(program);
        return program.process;
      },
      startProgram: (call) => {
        runs.push(call);
        return { ended: new Promise((resolve) => (endRun = resolve)), stop() {} };
      },
    });
    const input = { cwd: "/", instructions: "", env: { PATH: folder }, model: "local/small" };
    const signal = new AbortController().signal;

    const first = adapter.openSession(input);
    await flush();
    expect(programs).toHaveLength(1);
    const look = adapter.look({ env: { PATH: folder }, cwd: "/", signal });
    const second = adapter.openSession(input);
    // The look has found the program and waits its turn.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Nothing else starts while the first opens.
    expect(runs).toEqual([]);
    expect(programs).toHaveLength(1);

    const answer = async (program: ScriptedAcp) =>
      (await program.next("initialize")).answer({
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "Scripted", version: "1.19.6" },
        authMethods: [],
      });
    // Each in the order it asked: the second session, then the look.
    await answer(programs[0]!);
    await first;
    await flush();
    expect(programs).toHaveLength(2);
    expect(runs).toEqual([]);
    await answer(programs[1]!);
    await second;
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    endRun({ code: 0, stdout: "local/small\n" });
    expect(await look).toMatchObject({ found: true });
  });

  it("a look stopped while it waits its turn starts nothing", async () => {
    const folder = withProgram();
    const runs: ProgramCall[] = [];
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "0.0.0-test",
      host: { platform: "darwin", exists: () => false },
      start: () => new ScriptedAcp().on("initialize", undefined).process,
      startProgram: (call) => {
        runs.push(call);
        return { ended: Promise.resolve({ code: 0, stdout: "" }), stop() {} };
      },
    });
    void adapter
      .openSession({ cwd: "/", instructions: "", env: { PATH: folder }, model: "local/small" })
      .catch(() => {});
    await flush();
    const stop = new AbortController();
    const look = adapter.look({ env: { PATH: folder }, cwd: "/", signal: stop.signal });
    stop.abort();
    expect(await look).toEqual(COULD_NOT_LOOK);
    expect(runs).toEqual([]);
  });
});
