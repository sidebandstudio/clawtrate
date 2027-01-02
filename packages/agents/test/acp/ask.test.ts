// One question asked of an agent that speaks ACP. Only an agent whose program its own settings hold
// to no tools at all (`AcpAgent.ask`) can be asked; none of the three the engine knows is, so these
// checks use a scripted agent given one. Whatever the program is, the question's session offers no
// tool server and no client capability, and a tool call or a request it begins fails the question
// and ends the program. Nothing here runs a program or a model.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProgramLaunch } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { ACP_ERRORS } from "../../src/acp/protocol.ts";
import { askPrompt } from "../../src/ask.ts";
import { CONFIG, ManualClock, ScriptedAcp, SESSION, type Call } from "./scripted.ts";

/** An agent that can be asked: started with what holds it to no tools. */
const HELD: AcpAgent = {
  kind: "scripted",
  name: "Scripted",
  program: "scripted",
  args: ["acp"],
  canResumeAfterRestart: false,
  ownCommands: { asWritten: "it has none" },
  // A form to ask with, which a question's session never offers.
  questionForm: () => undefined,
  ask: { args: ["--no-tools"], env: { SCRIPTED_TOOLS: "none" } },
};

const CAPABILITIES = {
  loadSession: false,
  mcpCapabilities: { http: true },
  sessionCapabilities: { delete: {} },
};

function adapter(agent: AcpAgent = HELD, acp = new ScriptedAcp(CAPABILITIES)) {
  acp.on("session/delete", (call) => call.answer({}));
  const launches: ProgramLaunch[] = [];
  const asking = new AcpAdapter({
    agent,
    version: "1.2.3",
    start: (launch) => {
      launches.push(launch);
      return acp.process;
    },
    clock: new ManualClock(),
  });
  return { asking, acp, launches };
}

const input = {
  prompt: "A warm theme?",
  model: "local/large",
  env: { PATH: "/usr/bin" },
  cwd: "/tmp/ask-empty",
};

/** The question's prompt once it is sent. */
const prompted = (acp: ScriptedAcp) => acp.next("session/prompt");

describe("F-777: which agents that speak ACP can be asked", () => {
  it("none of OpenCode, Kiro or GitHub Copilot: none is held to no tools by its own settings", () => {
    for (const agent of [OPENCODE, KIRO, COPILOT]) {
      expect(agent.ask).toBeUndefined();
      expect(new AcpAdapter({ agent, version: "1.2.3" }).askOnce).toBeUndefined();
    }
  });

  it("an agent given a launch that holds it to no tools", () => {
    expect(adapter().asking.askOnce).toBeTypeOf("function");
  });
});

describe("F-777: a question of an agent that speaks ACP", () => {
  it("is one prompt on the chosen model, with no tools, then the conversation removed and the program ended", async () => {
    const { asking, acp, launches } = adapter();
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    // Started as `ask` holds it, in the empty folder given, with nothing of a bot's.
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      args: ["acp", "--no-tools"],
      cwd: "/tmp/ask-empty",
      env: { PATH: "/usr/bin", SCRIPTED_TOOLS: "none" },
    });
    // It offers no file, terminal or form to the agent, and no tool server.
    expect(acp.sentOf("initialize")[0]?.params).toMatchObject({
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    expect(
      (acp.sentOf("initialize")[0]?.params as { clientCapabilities: object }).clientCapabilities,
    ).not.toHaveProperty("elicitation");
    expect(acp.sentOf("session/new")[0]?.params).toMatchObject({ mcpServers: [] });
    expect(acp.sentOf("session/new")[0]?.params).not.toHaveProperty("systemPrompt");
    // On the model chosen.
    expect(acp.sentOf("session/set_config_option")[0]?.params).toMatchObject({
      configId: "model",
      value: "local/large",
    });
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: "text", text: askPrompt("A warm theme?") }],
    });
    acp.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hmm." } });
    acp.say('{"accent":');
    acp.say('"#d08a2c"}');
    prompt.answer({ stopReason: "end_turn" });
    await expect(asked).resolves.toEqual({ answer: '{"accent":"#d08a2c"}' });
    await expect.poll(() => acp.sentOf("session/delete")).toHaveLength(1);
    await expect.poll(() => acp.stops).toBeGreaterThan(0);
  });

  /** A program whose sessions offer a thinking level, low or high, each setting taken as set. */
  function thinking(): ScriptedAcp {
    const level = {
      id: "thinking",
      name: "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: "low",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    };
    let settings = [...CONFIG, level];
    return new ScriptedAcp(CAPABILITIES)
      .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: settings }))
      .on("session/set_config_option", (call) => {
        const { configId, value } = call.params;
        settings = settings.map((option) =>
          option.id === configId ? { ...option, currentValue: String(value) } : option,
        );
        call.answer({ configOptions: settings });
      });
  }

  it("#6989: is asked at the effort chosen, set on its session after the model and before the prompt", async () => {
    const { asking, acp } = adapter(HELD, thinking());
    const asked = asking.askOnce!({ ...input, effort: "high" });
    const prompt = await prompted(acp);
    expect(acp.sentOf("session/set_config_option").map(({ params }) => params)).toEqual([
      { sessionId: SESSION, configId: "model", value: "local/large" },
      { sessionId: SESSION, configId: "thinking", value: "high" },
    ]);
    acp.say("Amber.");
    prompt.answer({ stopReason: "end_turn" });
    await expect(asked).resolves.toEqual({ answer: "Amber." });
  });

  it.each([
    ["offers no thinking level", () => new ScriptedAcp(CAPABILITIES), "high"],
    ["doesn't list the level", thinking, "max"],
  ])(
    "#6989: an effort is refused as one, and nothing is asked, when its session %s",
    async (_, program, effort) => {
      const { asking, acp } = adapter(HELD, program());
      expect(await asking.askOnce!({ ...input, effort })).toEqual({
        failure: { kind: "effort_refused" },
      });
      expect(acp.sentOf("session/prompt")).toEqual([]);
    },
  );

  it("#6989: a model its session doesn't list is refused as the model, though an effort is asked too", async () => {
    const { asking, acp } = adapter(HELD, thinking());
    expect(await asking.askOnce!({ ...input, model: "local/huge", effort: "high" })).toEqual({
      failure: { kind: "model_refused" },
    });
    expect(acp.sentOf("session/set_config_option")).toEqual([]);
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5467: gets a start of its own, as any session does", async () => {
    const { asking, acp, launches } = adapter({ ...HELD, ownStart: OPENCODE.ownStart! });
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    expect(launches).toHaveLength(1);
    const { args, env } = launches[0]!;
    expect(args.slice(0, 2)).toEqual(["acp", "--no-tools"]);
    expect(args.join(" ")).toMatch(/ --port \d+/u);
    expect(env).toMatchObject({ PATH: "/usr/bin", SCRIPTED_TOOLS: "none" });
    expect(env.OPENCODE_SERVER_PASSWORD).toMatch(/^.{32,}$/u);
    acp.say("Amber.");
    prompt.answer({ stopReason: "end_turn" });
    await expect(asked).resolves.toEqual({ answer: "Amber." });
  });

  it.each(["agent_thought_chunk", "agent_message_chunk"])(
    "F-787: reports the first %s once and discards thinking",
    async (sessionUpdate) => {
      const { asking, acp } = adapter();
      const first = vi.fn();
      const started = vi.fn();
      expect(asking.reportsFirstOutput).toBe(true);
      const asked = asking.askOnce!({ ...input, onProgramStart: started, onFirstOutput: first });
      const prompt = await prompted(acp);
      expect(started).toHaveBeenCalledTimes(1);
      acp.say("");
      expect(first).not.toHaveBeenCalled();
      acp.update({ sessionUpdate, content: { type: "text", text: "First" } });
      await expect.poll(() => first.mock.calls.length).toBe(1);
      acp.update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "x".repeat(100_000) },
      });
      acp.say("Amber.");
      prompt.answer({ stopReason: "end_turn" });
      expect(await asked).toEqual({
        answer: sessionUpdate === "agent_message_chunk" ? "First\n\nAmber." : "Amber.",
      });
      expect(first).toHaveBeenCalledTimes(1);
    },
  );

  it("F-787: drops a partial answer when the program exits before ending the turn", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    await prompted(acp);
    acp.say("Partial");
    acp.exit({ status: "success" });
    expect(await asked).toEqual({ failure: { kind: "incomplete" } });
  });

  it("F-787: refuses a reply too large to keep", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    acp.say("x".repeat(100_000));
    prompt.answer({ stopReason: "end_turn" });
    expect(await asked).toEqual({ failure: { kind: "answer_too_long" } });
  });

  it("F-787: stops the program even while it is opening the conversation", async () => {
    const { asking, acp } = adapter();
    acp.on("session/new", undefined);
    const stop = new AbortController();
    const asked = asking.askOnce!({ ...input, signal: stop.signal });
    await acp.next("session/new");
    stop.abort();
    await expect(asked).rejects.toThrow("was stopped");
    expect(acp.stops).toBe(1);
  });

  it("fails at the first tool call the agent begins, ends the program, and keeps nothing it said", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    await prompted(acp);
    acp.say("Let me look.");
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      title: "Read notes.md",
      kind: "read",
      status: "pending",
    });
    await expect(asked).rejects.toThrow("Scripted began to use a tool, so its answer is not used");
    expect(acp.stops).toBeGreaterThan(0);
    expect(acp.sentOf("session/delete")).toHaveLength(0);
  });

  it("#6070: fails at a tool call right behind its answer too", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    const { id } = await prompted(acp);
    acp.say("Amber.");
    acp.send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    acp.update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Run ls" });
    await expect(asked).rejects.toThrow("Scripted began to use a tool, so its answer is not used");
  });

  it("refuses a permission request, fails, and ends the program", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    await prompted(acp);
    const answer = acp.ask("session/request_permission", {
      sessionId: SESSION,
      toolCall: { toolCallId: "call-2", title: "Run ls", kind: "execute" },
      options: [
        { optionId: "allow", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    await expect(asked).rejects.toThrow("Scripted asked for something, so its answer is not used");
    expect(acp.stops).toBeGreaterThan(0);
    // Its request was answered as cancelled: nothing was allowed.
    const frame = await answer;
    expect(frame.result).toMatchObject({ outcome: { outcome: "cancelled" } });
  });

  it("refuses any file or terminal request with no answer to give", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    const read = await acp.ask("fs/read_text_file", { sessionId: SESSION, path: "/etc/hosts" });
    expect(read.error).toMatchObject({ code: ACP_ERRORS.methodNotFound });
    const run = await acp.ask("terminal/create", { sessionId: SESSION, command: "ls" });
    expect(run.error).toMatchObject({ code: ACP_ERRORS.methodNotFound });
    acp.say("Amber.");
    prompt.answer({ stopReason: "end_turn" });
    await expect(asked).resolves.toEqual({ answer: "Amber." });
  });

  it("is ended at its deadline and by its signal, and ends the program", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const late = adapter();
    const lateAsk = late.asking.askOnce!({ ...input, deadlineMs: 20 });
    await prompted(late.acp);
    vi.advanceTimersByTime(20);
    await expect(lateAsk).rejects.toThrow("in time");
    expect(late.acp.stops).toBeGreaterThan(0);

    const stopped = adapter();
    const stop = new AbortController();
    const stoppedAsk = stopped.asking.askOnce!({ ...input, signal: stop.signal });
    await prompted(stopped.acp);
    stop.abort();
    await expect(stoppedAsk).rejects.toThrow("was stopped");
    expect(stopped.acp.stops).toBeGreaterThan(0);
  });

  it("says a sign-in is needed when the agent refuses the conversation for one", async () => {
    const acp = new ScriptedAcp(CAPABILITIES);
    acp.on("session/new", (call: Call) => call.fail(ACP_ERRORS.authRequired, "sign in"));
    const { asking } = adapter(HELD, acp);
    await expect(asking.askOnce!(input)).resolves.toEqual({ failure: { kind: "not_signed_in" } });
  });

  it("F-787: recognises the agent's own request limit only from the prompt response", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    acp.say("A partial answer");
    prompt.answer({ stopReason: "max_turn_requests" });
    await expect(asked).resolves.toEqual({ failure: { kind: "program_limit" } });
  });

  it("never carries what the program said in an error", async () => {
    const { asking, acp } = adapter();
    const asked = asking.askOnce!(input);
    const prompt = await prompted(acp);
    prompt.fail(ACP_ERRORS.internal, "secret token sk-123 in /srv/private/notes");
    const error = await asked.catch((caught: unknown) => caught as Error);
    expect(String(error)).not.toContain("sk-123");
    expect(String(error)).not.toContain("/srv/private");
  });
});
