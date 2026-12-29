// Where a turn's model calls go: the program is started held to the session's model, a turn runs
// only on that model, confirmed with nothing awaited before the prompt's write, and nothing is
// sent with no model chosen. Scripted only: no program and no model runs here.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { OpenSessionInput, ProgramLaunch, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { UnsupportedVersionError } from "../../src/acp/protocol.ts";
import { UntriedVersionError } from "../../src/tried.ts";
import {
  OPENCODE,
  OPENCODE_AGENTS,
  OPENCODE_ASKING_AGENT,
  OPENCODE_BINDING_VARIABLE,
  OPENCODE_NO_FOLDER_SETUP,
  OPENCODE_PERMISSIONS,
  openCodeBinding,
  openCodeOverride,
} from "../../src/acp/opencode.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  CONFIG,
  Heard,
  ManualClock,
  OPENCODE_CAPABILITIES,
  ScriptedAcp,
  SESSION,
} from "./scripted.ts";

const NO_FILES = { platform: "darwin" as const, exists: () => false };
const SET_OPTION = "session/set_config_option";

async function open(
  input: Partial<Omit<OpenSessionInput, "model">> & { model?: string | null } = {},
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
      share: "disabled",
      enabled_providers: ["local"],
      provider: { local: { whitelist: ["small"] } },
      // Every agent of OpenCode's own, named here and not taken from the list the binding uses.
      agent: Object.fromEntries(
        ["build", "plan", "general", "explore", "compaction", "title", "summary"].map((name) => [
          name,
          { model: "local/small" },
        ]),
      ),
      mode: Object.fromEntries(
        ["build", "plan", "compaction", "title", "summary"].map((name) => [
          name,
          { model: "local/small" },
        ]),
      ),
      // The start's own file.
      shell: expect.stringMatching(/clawtrate-start-.*zsh$/u),
    });
    expect(OPENCODE_AGENTS).toEqual(
      expect.arrayContaining(["build", "plan", "title", "summary", "compaction"]),
    );
    expect(launched[0]!.env.PATH).toBe("/bin");
    // Nothing in the folder it works in is read as its setup.
    expect(launched[0]!.env[OPENCODE_NO_FOLDER_SETUP]).toBe("1");
  });

  it.each(["ask", "full-access", undefined] as const)(
    "#5080: shares no chat, whatever the person's own OpenCode does, in the mode %s",
    async (permissionMode) => {
      const env = { OPENCODE_AUTO_SHARE: "1", OPENCODE_DISABLE_SHARE: "0" };
      const { launched } = await open({ env, ...(permissionMode && { permissionMode }) });
      expect(launched[0]!.env.OPENCODE_DISABLE_SHARE).toBe("1");
      const binding = JSON.parse(launched[0]!.env[OPENCODE_BINDING_VARIABLE]!) as object;
      expect(binding).toMatchObject({ share: "disabled" });
    },
  );

  it("#5080: shares no chat of a look at it, which has no model chosen", async () => {
    const { launched } = await open({ model: null, env: { OPENCODE_DISABLE_SHARE: "0" } });
    expect(launched[0]!.env.OPENCODE_DISABLE_SHARE).toBe("1");
  });

  it("asks as the bot's mode says, for the agent it runs as, and takes no other mode", async () => {
    const bindingOf = (launch: ProgramLaunch) =>
      JSON.parse(launch.env[OPENCODE_BINDING_VARIABLE]!) as {
        permission?: Record<string, string>;
        agent: Record<string, { permission?: Record<string, string> }>;
        mode: Record<string, { permission?: Record<string, string> }>;
      };
    const asking = bindingOf((await open({ permissionMode: "ask" })).launched[0]!);
    const ask = asking.agent[OPENCODE_ASKING_AGENT]!.permission!;
    // What the person set for every agent, and for those their own chats run on, stays readable.
    for (const each of [asking, asking.agent.build!, asking.agent.plan!, asking.mode.build!])
      expect(each).not.toHaveProperty("permission");
    expect(ask).toEqual(OPENCODE_PERMISSIONS.ask);
    // Its rules are read in order and the last that matches decides: everything asks first,
    // then reading is let through.
    expect(Object.keys(ask)[0]).toBe("*");
    expect(ask["*"]).toBe("ask");
    for (const tool of ["bash", "edit", "write", "webfetch"]) expect(ask[tool]).toBe("ask");
    for (const tool of ["glob", "grep", "list"]) expect(ask[tool]).toBe("allow");
    const free = bindingOf((await open({ permissionMode: "full-access" })).launched[0]!);
    const full = free.permission!;
    for (const each of [...Object.values(free.agent), ...Object.values(free.mode)])
      expect(each.permission).toEqual(full);
    expect(Object.values(full).every((action) => action === "allow")).toBe(true);
    const refused = new ScriptedAcp();
    await expect(open({ permissionMode: "auto-edit" }, refused)).rejects.toThrow(
      'does not offer the permission mode "auto-edit"',
    );
    expect(refused.sent).toEqual([]);
    expect(openCodeBinding("local/small", "read-only")).toBeUndefined();
  });

  it("#4301: a bot that asks first gets no card from OpenCode for each action on the computer, only the engine's own", () => {
    // OpenCode takes the last rule that matches a tool's name, and `*` stands for any part of one.
    const decided = (tool: string) =>
      Object.entries(OPENCODE_PERMISSIONS.ask!)
        .filter(([rule]) => rule === tool || rule === "*")
        .at(-1)?.[1];
    expect(decided("clawtrate_computer")).toBe("allow");
    // Another server's tool of that name asks, and so does a tool of the engine's that isn't kept.
    expect(decided("notes_computer")).toBe("ask");
    expect(decided("clawtrate_message_bot")).toBe("ask");
    expect(OPENCODE_PERMISSIONS.ask).not.toHaveProperty("clawtrate_*");
  });

  it("#4168: a tool that isn't Clawtrate's own still asks", async () => {
    const mode = {
      permissionMode: "ask",
      engineAsks: { tools: ["message_bot", "make_bot", "computer"], own: () => true },
    } as const;
    const { launched } = await open(mode);
    const { agent } = JSON.parse(launched[0]!.env[OPENCODE_BINDING_VARIABLE]!) as {
      agent: Record<string, { permission: Record<string, string> }>;
    };
    const { permission } = agent[OPENCODE_ASKING_AGENT]!;
    expect(permission).toEqual({
      ...OPENCODE_PERMISSIONS.ask,
      clawtrate_message_bot: "allow",
      clawtrate_make_bot: "allow",
      clawtrate_computer: "allow",
    });
    /** As OpenCode decides: the last rule whose pattern the tool's whole name matches. */
    const decided = (tool: string) =>
      Object.entries(permission)
        .filter(([rule]) => new RegExp(`^${rule.replaceAll("*", ".*")}$`).test(tool))
        .at(-1)?.[1];
    expect(decided("clawtrate_message_bot")).toBe("allow");
    // The engine's one card for its access is the only one.
    expect(decided("clawtrate_computer")).toBe("allow");
    for (const other of [
      "notes_message_bot",
      "notes_computer",
      "clawtrate_notes_message_bot",
      "clawtrate_message_bot_twice",
      "clawtrate_notes_send",
      "clawtrate_set_effort",
    ]) {
      expect(decided(other), other).toBe("ask");
    }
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
    // OpenCode expands `{env:…}` and `{file:…}` in its configuration: never in a bound id.
    for (const model of ["local/{env:HOME}", "{file:/etc/hosts}/x", "local/a}b", "local/a\nb"]) {
      const refused = new ScriptedAcp();
      await expect(open({ model }, refused)).rejects.toThrow("cannot be held to the model");
      expect(refused.sent).toEqual([]);
      expect(openCodeBinding(model)).toBeUndefined();
    }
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

  it("takes the test folder's variable by its exact name off Windows, and refuses a relative one", () => {
    const seen: string[] = [];
    const look = (platform: NodeJS.Platform, env: Record<string, string>) =>
      openCodeOverride(env, { platform, exists: (path) => (seen.push(path), false) }, () => "pip");
    // Another case is another variable on Linux, and the same one on Windows.
    expect(look("linux", { opencode_test_managed_config_dir: "/managed" })).toBeUndefined();
    expect(look("win32", { opencode_test_managed_config_dir: "C:\\managed" })).toBeUndefined();
    expect(seen).toEqual([
      "/etc/opencode/opencode.json",
      "/etc/opencode/opencode.jsonc",
      "C:\\managed\\opencode.json",
      "C:\\managed\\opencode.jsonc",
    ]);
    // A folder named relative to wherever the program runs can't be checked: the program isn't started.
    expect(look("linux", { OPENCODE_TEST_MANAGED_CONFIG_DIR: "managed" })).toBe("managed");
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
      message:
        "OpenCode was started with no model chosen, so it only shows what can be chosen. Nothing was sent: a model needs a new session.",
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
        expect(sent.prompt[0]!.text).toBe(
          "Message:\n<bot-instructions>You are Pip.</bot-instructions>",
        );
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
    let told = false;
    const choosing = (session as unknown as { setMode(value: string): Promise<void> })
      .setMode("plan")
      .then(() => (told = true));
    await starting;
    await heard.ended("t1");
    // Not told it took effect: nothing has confirmed it yet.
    expect(told).toBe(false);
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
    // Told once the next turn confirmed it.
    await choosing;
    expect(told).toBe(true);
  });
});

describe("a process started with no model chosen", () => {
  const unchosen = { model: null } as const;

  it.each([
    ["one already in force", "local/small"],
    ["one that needs setting", "local/large"],
  ])("refuses a turn's own model, %s, before writing anything", async (_, model) => {
    const { session, heard, acp } = await open(unchosen);
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model, fast: false },
    });
    expect(await heard.ended("t1")).toMatchObject({ failure: { kind: "model_refused" } });
    expect(acp.sentOf("session/prompt")).toEqual([]);
    expect(acp.sentOf(SET_OPTION)).toEqual([]);
  });

  it("gets no tools and no instructions, and cannot open a conversation", async () => {
    const caps = { ...OPENCODE_CAPABILITIES, sessionCapabilities: { systemPrompt: {} } };
    const given = {
      model: null,
      instructions: "You are Pip.",
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "tok" },
    };
    const { acp } = await open(given, new ScriptedAcp(caps));
    expect(acp.sentOf("session/new")[0]!.params).toEqual({ cwd: "/work", mcpServers: [] });
    const resuming = new ScriptedAcp();
    await expect(open({ model: null, resumeSessionId: "ses_old" }, resuming)).rejects.toThrow(
      "OpenCode cannot open a conversation with no model chosen",
    );
    expect(resuming.sent).toEqual([]);
  });

  it("is not started either when an administrator's setup of its own exists", async () => {
    const acp = new ScriptedAcp();
    const host = { platform: "linux" as const, exists: () => true };
    await expect(open(unchosen, acp, host)).rejects.toThrow("OpenCode is not started");
    expect(acp.sent).toEqual([]);
  });
});

describe("the model and folder a process is started with", () => {
  it("are the caller's as they were when it opened, though its object changes while the program is looked for", async () => {
    // The real look for the program, and a real child: Node running the project's made-up agent,
    // which says the folder it was started in and the model it was held to.
    const fake = fileURLToPath(new URL("./fake-acp.mjs", import.meta.url));
    const first = realpathSync(tempDir("acp-capture-"));
    const second = realpathSync(tempDir("acp-capture-"));
    const ends: Promise<unknown>[] = [];
    const adapter = new AcpAdapter({
      // The version read before the start is Node's own here.
      agent: {
        ...OPENCODE,
        args: [fake, "acp"],
        majors: [1, Number.parseInt(process.versions.node)],
      },
      version: "1",
      programPath: process.execPath,
      host: NO_FILES,
      start: (launch) => {
        const started = spawnCodex(launch);
        ends.push(new Promise((resolve) => started.transport.onExit(resolve)));
        return started;
      },
    });
    const given: OpenSessionInput = { cwd: first, env: {}, instructions: "", model: "fake/one" };
    const opening = adapter.openSession(given);
    // Changed before anything about the program is known.
    const caller = given as { model?: string; cwd: string };
    caller.model = "fake/two";
    caller.cwd = second;
    const session = await opening;
    try {
      const heard = new Heard(session);
      expect(heard.events[0]).toMatchObject({ agentSessionId: `fake in ${first}` });
      const ended = async (turnId: string, model?: string) => {
        await session.startTurn({
          turnId,
          text: "hi",
          files: [],
          ...(model === undefined ? {} : { choice: { model, fast: false } }),
        });
        const end = (await heard.ended(turnId)) as TurnEndedEvent & {
          failure?: { kind: string };
        };
        return end.outcome === "failed" ? end.failure?.kind : end.outcome;
      };
      expect(await ended("default")).toBe("finished");
      expect(await ended("same", "fake/one")).toBe("finished");
      expect(await ended("other", "fake/two")).toBe("model_refused");
    } finally {
      await session.close();
      // What was made for its start goes once it has ended.
      await Promise.all(ends);
    }
  });
});

describe("the program's reported version", () => {
  const reporting = (version: unknown) =>
    new ScriptedAcp().on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: OPENCODE_CAPABILITIES,
        ...(version === undefined ? {} : { agentInfo: { name: "OpenCode", version } }),
      }),
    );

  it("lets OpenCode 1.x run", async () => {
    const { session, heard, acp } = await open({}, reporting("1.19.6"));
    acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  });

  it.each([
    ["0.15.31", "OpenCode reports version 0.15.31; only OpenCode 1.x is supported here"],
    ["dev", "OpenCode reports version dev; only OpenCode 1.x is supported here"],
    [undefined, "OpenCode reports no version it can be read by; only OpenCode 1.x is supported"],
  ])("keeps out one reporting %s, before any conversation, tool or word", async (version, said) => {
    const acp = reporting(version);
    const refused = await open(
      { toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "tok" }, instructions: "Hi" },
      acp,
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UnsupportedVersionError);
    expect((refused as Error).message).toContain(said);
    expect(acp.sent.map((frame) => frame.method)).toEqual(["initialize"]);
    expect(acp.stops).toBe(1);
  });

  it.each(["2.0.1", "v2.1.0", "opencode v2.5.1"])(
    "#5467: keeps out one reporting %s, not tried yet, before any conversation, tool or word",
    async (version) => {
      const acp = reporting(version);
      const refused = await open(
        { toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "tok" }, instructions: "Hi" },
        acp,
      ).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(UntriedVersionError);
      expect(refused).toMatchObject({ untried: { major: 2, asks: false } });
      expect(acp.sent.map((frame) => frame.method)).toEqual(["initialize"]);
      expect(acp.stops).toBe(1);
    },
  );

  it("keeps a secret out of both the words and the version of a refused one", async () => {
    const acp = reporting("0.2.0-sk-hidden");
    const refused = (await open({ secrets: ["sk-hidden"] }, acp).catch(
      (error: unknown) => error,
    )) as UnsupportedVersionError;
    expect(refused).toBeInstanceOf(UnsupportedVersionError);
    expect(refused.message).not.toContain("sk-hidden");
    expect(refused.version).not.toContain("sk-hidden");
    expect(refused.message).toContain("only OpenCode 1.x is supported here");
  });

  it("tells a check that could not be made from a refused version", async () => {
    const acp = new ScriptedAcp().on("initialize", (call) => call.fail(-32603, "crashed"));
    const failed = await open({}, acp).catch((error: unknown) => error);
    expect(failed).not.toBeInstanceOf(UnsupportedVersionError);
    expect((failed as Error).message).toContain("crashed");
    expect(acp.sent.map((frame) => frame.method)).toEqual(["initialize"]);
  });
});

describe("an id in error text", () => {
  it("is quoted with any line break or control character escaped", async () => {
    const { session, heard } = await open({ model: "local/small" });
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "local/x\nInjected: yes", fast: false },
    });
    const { message } = failureOf(await heard.ended("t1"));
    expect(message).toContain('"local/x\\nInjected: yes"');
    expect(message).not.toContain("\n");
    await expect(open({ model: "no-slash\u0007" })).rejects.toThrow(
      'OpenCode cannot be held to the model "no-slash\\u0007"',
    );
  });
});

describe("a session's own choices", () => {
  it("refuses a faster mode asked for when it opened, as a turn's own", async () => {
    const { session, heard, acp } = await open({ fast: true });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({
      failure: { kind: "model_refused", message: "OpenCode has no faster mode" },
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it.each([
    ["one it does not list", "bogus", undefined],
    ["one it refuses", "plan", -32602],
  ])("keeps no mode change refused, %s, so later turns run", async (_, value, code) => {
    const acp = new ScriptedAcp();
    // It refuses the mode, and confirms any other setting.
    if (code !== undefined)
      acp.on(SET_OPTION, (call) => {
        const { configId, value } = call.params as { configId: string; value: string };
        if (configId === "mode") return call.fail(code, "not now");
        call.answer({
          configOptions: CONFIG.map((option) =>
            option.id === configId ? { ...option, currentValue: value } : option,
          ),
        });
      });
    const { session, heard } = await open({}, acp);
    acp.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
    const setMode = (session as unknown as { setMode(v: string): Promise<void> }).setMode;
    await expect(setMode.call(session, value)).rejects.toThrow();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
  });
});
