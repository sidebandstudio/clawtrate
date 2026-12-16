// A look at an ACP agent's program: found as a session finds it; signed in or not, from
// `opencode auth list`; and, when the engine asks for them, its models from `opencode models`,
// with its own default as a session it opens with no model names it. The runs and the session's
// program are stand-ins; the program found is a file that nothing runs.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  COULD_NOT_LOOK,
  type LookInput,
  type ProgramCall,
  type ProgramResult,
} from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE, openCodeModels, openCodeSignedIn } from "../../src/acp/opencode.ts";
import { CONFIG, flush, ScriptedAcp } from "./scripted.ts";

/** A folder with a file named like the program, which nothing runs. */
function withProgram(): string {
  const folder = tempDir("acp-look-");
  const path = join(folder, "opencode");
  writeFileSync(path, "#!/bin/sh\nexit 3\n");
  chmodSync(path, 0o755);
  return folder;
}

/** `opencode auth list` as OpenCode 1.19 prints it, with and without a provider. */
const SIGNED_IN =
  "\u001b[0m\n┌  Credentials \u001b[90m/somewhere/auth.json\n│\n●  Anthropic \u001b[90mapi\n│\n└  1 credentials\n\n";
const SIGNED_OUT =
  "\u001b[0m\n┌  Credentials \u001b[90m/somewhere/auth.json\n│\n└  0 credentials\n\n";
const BY_ENVIRONMENT = `${SIGNED_OUT}┌  Environment\n│\n●  Anthropic \u001b[90mANTHROPIC_API_KEY\n│\n└  1 environment variable\n`;

const LISTED = "opencode/big-pickle\nbravo/large\nbravo/small\n";

/** Its own model, as a session opened with none names it. */
const OWN = "bravo/large";

type Answer = ProgramResult | "never" | "throws";

/**
 * An adapter whose look's runs answer as given, by their first argument, keeping each call; the
 * session it opens for its own model names `OWN`.
 */
function looking(answers: { auth?: Answer; models?: Answer; own?: "none" | "fails" } = {}) {
  const calls: ProgramCall[] = [];
  const programs: ScriptedAcp[] = [];
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "0.0.0-test",
    host: { platform: "darwin", exists: () => false },
    start: () => {
      const config = CONFIG.flatMap((option) =>
        option.id !== "model"
          ? [option]
          : answers.own === "none"
            ? []
            : [{ ...option, currentValue: OWN, options: [{ value: OWN, name: "Large" }] }],
      );
      const program = new ScriptedAcp().on("session/new", (call) =>
        answers.own === "fails"
          ? call.fail(-32603, "could not start")
          : call.answer({ sessionId: "ses_look", configOptions: config }),
      );
      programs.push(program);
      return program.process;
    },
    startProgram: (call) => {
      calls.push(call);
      const result =
        call.args[0] === "auth"
          ? (answers.auth ?? { code: 0, stdout: SIGNED_IN })
          : (answers.models ?? { code: 0, stdout: LISTED });
      if (result === "throws") throw new Error("PATH=/secret could not start");
      return {
        ended: result === "never" ? new Promise(() => {}) : Promise.resolve(result),
        stop() {},
      };
    },
  });
  return { adapter, calls, programs };
}

const lookOf = (more: Partial<LookInput> = {}): LookInput => ({
  env: { PATH: withProgram() },
  cwd: "/",
  signal: new AbortController().signal,
  ...more,
});

const model = (id: string, isDefault = false) => ({
  id,
  name: id,
  isDefault,
  efforts: [],
  fast: false,
});

describe("a look at OpenCode", () => {
  it("is not found when no program is on the PATH, and runs nothing", async () => {
    const { adapter, calls, programs } = looking();
    const look = await adapter.look(lookOf({ env: { PATH: tempDir("empty-path-") } }));
    expect(look).toEqual({ found: false });
    expect(calls).toEqual([]);
    expect(programs).toEqual([]);
  });

  it("reads its sign-in, its models and its own default, and closes the session it opened", async () => {
    const folder = withProgram();
    const { adapter, calls, programs } = looking();
    const env = { PATH: folder, KEPT: "yes" };
    const cwd = tempDir("engine-cwd-");
    const look = await adapter.look(lookOf({ env, cwd }));
    expect(look).toEqual({
      found: true,
      signedIn: true,
      models: [model("opencode/big-pickle"), model("bravo/large", true), model("bravo/small")],
    });
    const program = join(folder, "opencode");
    expect(calls).toEqual([
      { command: program, args: ["auth", "list"], cwd, env, stdin: "" },
      { command: program, args: ["models"], cwd, env, stdin: "" },
      // The session it opened for that is removed, so the person's list doesn't keep it.
      { command: program, args: ["session", "delete", "ses_look"], cwd, env, stdin: "" },
    ]);
    // The session told no instructions, given no tool and no prompt, and closed.
    expect(programs).toHaveLength(1);
    expect(programs[0]!.sentOf("session/new")[0]).toMatchObject({
      params: { cwd, mcpServers: [] },
    });
    expect(programs[0]!.sentOf("session/prompt")).toEqual([]);
    expect(programs[0]!.stops).toBe(1);
  });

  it("reads no models, and opens no session, when the engine keeps the list it has", async () => {
    const { adapter, calls, programs } = looking({
      auth: { code: 0, stdout: SIGNED_OUT },
      models: { code: 0, stdout: "" },
    });
    const asked: unknown[] = [];
    const look = await adapter.look(lookOf({ readModels: (seen) => (asked.push(seen), false) }));
    expect(look).toEqual({ found: true, signedIn: false });
    expect(asked).toEqual([{ signedIn: false }]);
    // Signed out, and no model it could run: it is listed once, to tell.
    expect(calls.map((call) => call.args)).toEqual([["auth", "list"], ["models"]]);
    expect(programs).toEqual([]);
  });

  it("with no sign-in listed but models it can run, says nothing of its sign-in: it is usable", async () => {
    const { adapter, calls } = looking({ auth: { code: 0, stdout: SIGNED_OUT } });
    const look = await adapter.look(lookOf({ readModels: () => false }));
    expect(look).toEqual({ found: true });
    expect(calls.map((call) => call.args)).toEqual([["auth", "list"], ["models"]]);
    const read = await looking({ auth: { code: 0, stdout: SIGNED_OUT } }).adapter.look(lookOf());
    expect(read).toMatchObject({ found: true, models: expect.any(Array) });
    expect("signedIn" in read).toBe(false);
  });

  it("says nothing of its sign-in when that list can't be read, and still lists its models", async () => {
    for (const auth of [
      { code: 1, stdout: SIGNED_IN },
      { code: 0, stdout: "Unknown command\n" },
    ]) {
      const look = await looking({ auth }).adapter.look(lookOf());
      expect(look).toMatchObject({ found: true });
      expect("signedIn" in look, JSON.stringify(auth)).toBe(false);
    }
  });

  it("has no default when its session names none, or can't be opened", async () => {
    for (const own of ["none", "fails"] as const) {
      const look = await looking({ own }).adapter.look(lookOf());
      expect(look).toMatchObject({ found: true, signedIn: true });
      expect("models" in look && look.models?.map((each) => each.isDefault), own).toEqual([
        false,
        false,
        false,
      ]);
    }
  });

  it("could not look when its models can't be listed, it is stopped or never starts", async () => {
    for (const models of [
      { code: 1, stdout: LISTED },
      { code: 0, stdout: "Error: something went wrong\n" },
    ] as const) {
      expect(await looking({ models }).adapter.look(lookOf())).toEqual(COULD_NOT_LOOK);
    }
    expect(await looking({ auth: "throws" }).adapter.look(lookOf())).toEqual(COULD_NOT_LOOK);
    const stop = new AbortController();
    const pending = looking({ auth: "never" }).adapter.look(lookOf({ signal: stop.signal }));
    stop.abort();
    expect(await pending).toEqual(COULD_NOT_LOOK);
    const stopped = new AbortController();
    stopped.abort();
    const { adapter, calls } = looking();
    expect(await adapter.look(lookOf({ signal: stopped.signal }))).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("never looks at a folder of its own: OpenCode has no setting for one", async () => {
    const { adapter, calls } = looking();
    expect(await adapter.look(lookOf({ home: tempDir("home-") }))).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("starts no sign-in of its own, takes the two modes it holds, and keeps its model a session", () => {
    const { adapter } = looking();
    expect("signInLaunch" in adapter).toBe(false);
    expect(adapter.capabilities()).toMatchObject({
      permissionModes: ["ask", "full-access"],
      modelPerSession: true,
      hasSpeedOption: false,
    });
  });
});

describe("`opencode auth list`, read", () => {
  it("is signed in with a credential it keeps or one its environment gives, and not with none", () => {
    expect(openCodeSignedIn(SIGNED_IN)).toBe(true);
    expect(openCodeSignedIn(BY_ENVIRONMENT)).toBe(true);
    expect(openCodeSignedIn(SIGNED_OUT)).toBe(false);
  });

  it("reads nothing from output that isn't that list", () => {
    for (const stdout of ["", "Unknown command: auth\n", "●  Anthropic api\n"])
      expect(openCodeSignedIn(stdout), stdout).toBeUndefined();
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
    // Its sign-in alone: the engine keeps the models it has.
    const look = adapter.look({ env: { PATH: folder }, cwd: "/", signal, readModels: () => false });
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
    endRun({ code: 0, stdout: SIGNED_IN });
    expect(await look).toEqual({ found: true, signedIn: true });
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
