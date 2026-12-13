// What a session says of itself when it is ready, how often the bot's instructions go into a
// conversation, settings a load leaves unsaid, and what can be chosen, read from an empty
// conversation. Scripted only: no program and no model runs here.

import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OpenSessionInput, ProgramLaunch, SessionEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import {
  CONFIG,
  flush,
  Heard,
  ManualClock,
  OPENCODE_CAPABILITIES,
  ScriptedAcp,
  SESSION,
} from "./scripted.ts";

const NO_FILES = { platform: "darwin" as const, exists: () => false };
const SET = "session/set_config_option";

/** A session whose program, each time it starts, is a new scripted agent `make` prepares. */
async function open(
  input: Partial<OpenSessionInput> = {},
  make: (agent: ScriptedAcp, index: number) => void = () => {},
  capabilities: Record<string, unknown> = OPENCODE_CAPABILITIES,
) {
  const agents: ScriptedAcp[] = [];
  const launched: ProgramLaunch[] = [];
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    clock,
    host: NO_FILES,
    start: (launch) => {
      const agent = new ScriptedAcp(capabilities);
      agent.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
      make(agent, agents.length);
      agents.push(agent);
      launched.push(launch);
      return agent.process;
    },
  });
  const session = await adapter.openSession({
    cwd: "/work",
    instructions: "",
    env: {},
    model: "local/small",
    ...input,
  });
  return { adapter, session, heard: new Heard(session), agents, launched, clock };
}

const ready = (heard: Heard) =>
  heard.of("session").filter((event) => event.status === "ready") as SessionEvent[];

/** The text of each prompt `agent` was sent, its blocks joined. */
const prompts = (agent: ScriptedAcp) =>
  agent
    .sentOf("session/prompt")
    .map((frame) =>
      (frame.params as { prompt: { text: string }[] }).prompt.map((block) => block.text).join("\n"),
    );

describe("a ready session", () => {
  it("says what it can do, as the program said at its start", async () => {
    const { heard } = await open();
    expect(ready(heard)[0]!.capabilities).toEqual({
      resume: "load",
      toolServer: "http",
      instructions: "first_prompt",
      permissionModes: [],
      reportsLimits: false,
      canSteer: false,
    });
  });

  it("says so for a program that resumes only, takes instructions with a session and no HTTP tools", async () => {
    const caps = { sessionCapabilities: { resume: {}, systemPrompt: {} } };
    const { heard } = await open({}, () => {}, caps);
    expect(ready(heard)[0]!.capabilities).toMatchObject({
      resume: "resume",
      toolServer: "none",
      instructions: "with_session",
    });
  });

  it("says no tools reach a process started with no model chosen", async () => {
    const { heard } = await open(
      { toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "tool-token-1" } },
      () => {},
    );
    expect(ready(heard)[0]!.capabilities?.toolServer).toBe("http");
    const unchosen = { cwd: "/work", instructions: "", env: {} };
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      clock: new ManualClock(),
      host: NO_FILES,
      start: () => new ScriptedAcp().process,
    });
    const session = await adapter.openSession(unchosen);
    expect(new Heard(session).of("session")[0]!.capabilities?.toolServer).toBe("none");
  });
});

describe("the bot's instructions", () => {
  const instructions = "You are Pip.";

  it("go into a new conversation once, and the session says it holds them", async () => {
    const { session, heard, agents } = await open({ instructions });
    expect(ready(heard)[0]).not.toHaveProperty("instructionsGiven");
    for (const turnId of ["t1", "t2"]) {
      await session.startTurn({ turnId, text: turnId, files: [] });
      await heard.ended(turnId);
    }
    expect(prompts(agents[0]!)).toEqual([
      `<bot-instructions>${instructions}</bot-instructions>\nt1`,
      "t2",
    ]);
    expect(heard.of("session").filter((event) => event.instructionsGiven)).toHaveLength(1);
  });

  it("are not given again to a resumed conversation that holds them", async () => {
    const { session, heard, agents } = await open({
      instructions,
      resumeSessionId: "ses_old",
      instructionsGiven: instructions,
    });
    expect(ready(heard)[0]!.instructionsGiven).toBe(true);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    expect(prompts(agents[0]!)).toEqual(["hi"]);
  });

  it.each([
    ["were changed since", "You were Pip."],
    ["are not known to be there", undefined],
  ])("are given again to a resumed conversation whose instructions %s", async (_, before) => {
    const { session, heard, agents } = await open({
      instructions,
      resumeSessionId: "ses_old",
      ...(before === undefined ? {} : { instructionsGiven: before }),
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    expect(prompts(agents[0]!)).toEqual([
      `<bot-instructions>${instructions}</bot-instructions>\nhi`,
    ]);
  });

  it("are not given again when the same conversation is opened on a new process", async () => {
    const { session, heard, agents, clock } = await open({ instructions, model: "local/large" });
    await session.startTurn({ turnId: "t1", text: "first", files: [] });
    await heard.ended("t1");
    // The program says it is back on its default, and the write that sets it again goes
    // unanswered: the process is retired and replaced.
    agents[0]!.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
    agents[0]!.on(SET, undefined);
    const second = session.startTurn({ turnId: "t2", text: "second", files: [] });
    await agents[0]!.next(SET);
    clock.pass(30_000);
    await second;
    await session.startTurn({ turnId: "t3", text: "third", files: [] });
    await heard.ended("t3");
    expect(prompts(agents[0]!)).toEqual([
      `<bot-instructions>${instructions}</bot-instructions>\nfirst`,
    ]);
    expect(prompts(agents[1]!)).toEqual(["third"]);
    expect(ready(heard).at(-1)).toMatchObject({ retired: true, instructionsGiven: true });
  });

  it("go with each session, never in a prompt, when the program takes them that way", async () => {
    const caps = { ...OPENCODE_CAPABILITIES, sessionCapabilities: { systemPrompt: {} } };
    const { session, heard, agents } = await open({ instructions }, () => {}, caps);
    expect(ready(heard)[0]!.instructionsGiven).toBe(true);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    expect(prompts(agents[0]!)).toEqual(["hi"]);
  });

  it("carry no secret, and never show among the conversation's own words", async () => {
    const toolServer = { url: "http://127.0.0.1:1/mcp", bearerToken: "tok-in-instructions" };
    const { session, heard, agents } = await open({
      instructions: "Use tok-in-instructions when asked.",
      toolServer,
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    expect(prompts(agents[0]!)[0]).toContain("Use [hidden] when asked.");
    expect(JSON.stringify(agents[0]!.sentOf("session/prompt"))).not.toContain(
      "tok-in-instructions",
    );
    expect(heard.of("message")).toEqual([]);
  });
});

describe("a load that names no settings", () => {
  it("keeps the settings the program sent while it loaded", async () => {
    const { heard } = await open({ resumeSessionId: "ses_old" }, (agent) =>
      agent.on("session/load", (call) => {
        agent.update(
          {
            sessionUpdate: "config_option_update",
            configOptions: CONFIG.map((option) =>
              option.id === "model" ? { ...option, currentValue: "local/large" } : option,
            ),
          },
          "ses_old",
        );
        call.answer({});
      }),
    );
    expect(ready(heard)[0]).toMatchObject({ model: "local/large" });
  });
});

describe("what can be chosen", () => {
  it("is read from an empty conversation in an empty folder, with no tools, instructions or prompt", async () => {
    const { adapter, agents, launched } = await open();
    agents.length = 0;
    const choices = await adapter.discover({ env: { PATH: "/bin" } });
    const folder = launched.at(-1)!.cwd;
    const agent = agents.at(-1)!;
    expect(agent.sentOf("session/new")[0]!.params).toEqual({ cwd: folder, mcpServers: [] });
    expect(launched.at(-1)!.env).not.toHaveProperty("OPENCODE_CONFIG_CONTENT");
    expect(agent.sentOf("session/prompt")).toEqual([]);
    expect(agent.sentOf(SET)).toEqual([]);
    expect(agent.stops).toBe(1);
    expect(existsSync(folder)).toBe(false);
    expect(choices).toEqual({
      models: [
        { id: "local/small", name: "Small" },
        { id: "local/large", name: "Large" },
      ],
      reportedModel: "local/small",
      modes: [
        { id: "build", name: "Build" },
        { id: "plan", name: "Plan" },
      ],
      reportedMode: "build",
      efforts: [],
    });
  });

  it("finds the folder empty when the program starts", async () => {
    const seen: string[][] = [];
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      clock: new ManualClock(),
      host: NO_FILES,
      start: (launch) => {
        seen.push(readdirSync(launch.cwd));
        return new ScriptedAcp().process;
      },
    });
    await adapter.discover({ env: {} });
    expect(seen).toEqual([[]]);
  });

  it("is read from an older program's model list when it has no model setting", async () => {
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      clock: new ManualClock(),
      host: NO_FILES,
      start: () =>
        new ScriptedAcp().on("session/new", (call) =>
          call.answer({
            sessionId: SESSION,
            models: {
              currentModelId: "p/a",
              availableModels: [{ modelId: "p/a", name: "A" }, { modelId: "p/b" }],
            },
          }),
        ).process,
    });
    expect(await adapter.discover({ env: {} })).toEqual({
      models: [{ id: "p/a", name: "A" }, { id: "p/b" }],
      reportedModel: "p/a",
      modes: [],
      efforts: [],
    });
  });

  it("is not read from a program with an administrator's setup of its own", async () => {
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      clock: new ManualClock(),
      host: { platform: "linux", exists: () => true },
      start: () => {
        throw new Error("not started");
      },
    });
    await expect(adapter.discover({ env: {} })).rejects.toThrow("OpenCode is not started");
    await flush();
  });
});
