// Where a turn's model calls go: the program is started held to the session's model, a turn runs
// only on that model, confirmed with nothing awaited before the prompt's write, and nothing is
// sent with no model chosen. Scripted only: no program and no model runs here.

import { describe, expect, it } from "vitest";
import type { OpenSessionInput, ProgramLaunch, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import {
  OPENCODE,
  OPENCODE_AGENTS,
  OPENCODE_BINDING_VARIABLE,
  openCodeBinding,
  openCodeOverride,
} from "../../src/acp/opencode.ts";
import { CONFIG, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const NO_FILES = { platform: "darwin" as const, exists: () => false };

async function open(
  input: Partial<OpenSessionInput> | { model: null } = {},
  acp = new ScriptedAcp(),
  host: { platform: NodeJS.Platform; exists: (path: string) => boolean } = NO_FILES,
) {
  const launched: ProgramLaunch[] = [];
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    clock: new ManualClock(),
    host,
    start: (launch) => (launched.push(launch), acp.process),
  });
  // `model: null` opens with no model chosen.
  const { model = "local/small", ...rest } = input as Partial<OpenSessionInput> & {
    model?: string | null;
  };
  const chosen = model === null ? {} : { model };
  const session = await adapter.openSession({
    cwd: "/work",
    instructions: "",
    env: {},
    ...chosen,
    ...rest,
  });
  return { session, heard: new Heard(session), acp, launched };
}

const failureOf = (event: unknown) =>
  (event as TurnEndedEvent & { failure: { kind: string; message: string } }).failure;

describe("the program", () => {
  it("is started held to the session's model for every call: its agents, one provider, one model", async () => {
    const { launched } = await open({ env: { PATH: "/bin" } });
    const binding = JSON.parse(launched[0]!.env[OPENCODE_BINDING_VARIABLE]!) as Record<
      string,
      unknown
    >;
    expect(binding).toEqual({
      model: "local/small",
      small_model: "local/small",
      enabled_providers: ["local"],
      provider: { local: { whitelist: ["small"] } },
      agent: Object.fromEntries(OPENCODE_AGENTS.map((name) => [name, { model: "local/small" }])),
    });
    expect(OPENCODE_AGENTS).toEqual(
      expect.arrayContaining(["build", "plan", "title", "summary", "compaction"]),
    );
    expect(launched[0]!.env.PATH).toBe("/bin");
  });

  it("is not held to anything with no model chosen", async () => {
    const { launched } = await open({ model: "local/small" });
    const none = await open({ model: null });
    expect(launched[0]!.env).toHaveProperty(OPENCODE_BINDING_VARIABLE);
    expect(none.launched[0]!.env).not.toHaveProperty(OPENCODE_BINDING_VARIABLE);
  });

  it("is not started for a model it cannot be held to", async () => {
    const acp = new ScriptedAcp();
    await expect(open({ model: "small" }, acp)).rejects.toThrow(
      'OpenCode cannot be held to the model "small"',
    );
    expect(acp.sent).toEqual([]);
    expect(openCodeBinding("local/")).toBeUndefined();
    expect(openCodeBinding("/small")).toBeUndefined();
  });

  it("is not started when an administrator's setup of its own could send a call elsewhere", async () => {
    const managed = "/Library/Application Support/opencode/opencode.json";
    const acp = new ScriptedAcp();
    const host = { platform: "darwin" as const, exists: (path: string) => path === managed };
    await expect(open({}, acp, host)).rejects.toThrow(
      `OpenCode is not started: its setup at ${managed} can send a call to another model than the one chosen`,
    );
    expect(acp.sent).toEqual([]);
  });

  it("finds that setup where OpenCode looks on each system, by its path alone", () => {
    const seen: string[] = [];
    const look = (platform: NodeJS.Platform, env: Record<string, string> = {}) =>
      openCodeOverride(env, { platform, exists: (path) => (seen.push(path), false) }, () => "pip");
    look("darwin");
    look("win32", { ProgramData: "D:\\Data" });
    look("linux");
    expect(seen).toEqual([
      "/Library/Application Support/opencode/opencode.json",
      "/Library/Application Support/opencode/opencode.jsonc",
      "/Library/Managed Preferences/pip/ai.opencode.managed.plist",
      "/Library/Managed Preferences/ai.opencode.managed.plist",
      "D:\\Data\\opencode\\opencode.json",
      "D:\\Data\\opencode\\opencode.jsonc",
      "/etc/opencode/opencode.json",
      "/etc/opencode/opencode.jsonc",
    ]);
  });
});

describe("a turn's model", () => {
  it("is the session's when the turn names none, set and confirmed before the prompt", async () => {
    const acp = new ScriptedAcp().on("session/new", (call) =>
      call.answer({
        sessionId: SESSION,
        configOptions: CONFIG.map((option) =>
          option.id === "model" ? { ...option, currentValue: "local/large" } : option,
        ),
      }),
    );
    const { session } = await open({}, acp);
    await session.startTurn({ turnId: "t1", text: "hi", files: [], choice: { fast: false } });
    await acp.next("session/prompt");
    expect(acp.sentOf("session/set_config_option")).toMatchObject([
      { params: { configId: "model", value: "local/small" } },
    ]);
  });

  it("is refused with none chosen anywhere, and nothing is sent", async () => {
    const { session, heard, acp } = await open({ model: null });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(failureOf(await heard.ended("t1"))).toEqual({
      kind: "model_refused",
      message: "No model is chosen for OpenCode, so nothing was sent",
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("is refused when it is not the one the program is held to: a new session is needed", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "other/small", fast: false },
    });
    expect(failureOf(await heard.ended("t1"))).toEqual({
      kind: "model_refused",
      message:
        'OpenCode is held to "local/small" in this process: "other/small" needs a new session',
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
    expect(acp.sentOf("session/set_config_option")).toEqual([]);
  });
});

describe("the check at the prompt's write", () => {
  const model = CONFIG[0]!;
  const cases = [
    ["unchanged", model, SESSION, 1],
    ["changed to another model", { ...model, currentValue: "local/large" }, SESSION, 0],
    ["no longer listing it", { ...model, options: model.options.slice(1) }, SESSION, 0],
    ["for another session", { ...model, currentValue: "local/large" }, "ses_other", 1],
  ] as const;

  it.each(cases)(
    "sees an update that arrives as the turn starts, %s",
    async (_, option, sessionId, prompts) => {
      const { session, heard, acp } = await open({ instructions: "You are Pip." });
      acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
      const starting = session.startTurn({ turnId: "t1", text: "hi", files: [] });
      acp.update(
        { sessionUpdate: "config_option_update", configOptions: [option, CONFIG[1]] },
        sessionId,
      );
      await starting;
      await heard.ended("t1");
      expect(acp.sentOf("session/prompt")).toHaveLength(prompts);
      if (prompts === 0) {
        expect(failureOf(heard.of("turn_ended")[0])).toMatchObject({ kind: "model_refused" });
        // The instructions were not used up: the next prompt the program gets carries them.
        acp.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
        await session.startTurn({ turnId: "t2", text: "again", files: [] });
        await heard.ended("t2");
        const sent = acp.sentOf("session/prompt")[0]!.params as { prompt: { text: string }[] };
        expect(sent.prompt[0]!.text).toBe("<bot-instructions>You are Pip.</bot-instructions>");
      }
    },
  );
});

describe("settings written one after another with the prompt", () => {
  it("stop a turn at once before its prompt, writing no further setting for it", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", undefined);
    const { session, heard } = await open({ model: "local/large", mode: "plan" }, acp);
    const starting = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const mode = await acp.next("session/set_config_option");
    // Stop does not wait for the mode's answer.
    await session.interruptTurn();
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    mode.answer({
      configOptions: CONFIG.map((option) =>
        option.id === "mode" ? { ...option, currentValue: "plan" } : option,
      ),
    });
    await starting;
    expect(acp.sentOf("session/set_config_option")).toHaveLength(1);
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("keep a mode chosen while a turn starts for the next turn, which sets and confirms it", async () => {
    const acp = new ScriptedAcp();
    const { session, heard } = await open({ model: "local/large" }, acp);
    acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
    const starting = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await (session as unknown as { setMode(value: string): Promise<void> }).setMode("plan");
    await starting;
    await heard.ended("t1");
    // Nothing was written for the mode while the turn started, so its prompt ran as checked.
    expect(acp.sentOf("session/set_config_option")).toMatchObject([
      { params: { configId: "model", value: "local/large" } },
    ]);
    await session.startTurn({ turnId: "t2", text: "hi", files: [] });
    await heard.ended("t2");
    expect(acp.sentOf("session/set_config_option").at(-1)).toMatchObject({
      params: { configId: "mode", value: "plan" },
    });
    expect(acp.sentOf("session/prompt")).toHaveLength(2);
  });
});
