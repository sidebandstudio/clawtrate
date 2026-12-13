// The ACP adapter against a scripted agent: a turn's words, Stop, a resumed conversation, the
// handshake, the session's settings, and how instructions and the engine's tools reach the agent.
// Scripted only: no program and no model runs here.

import { describe, expect, it } from "vitest";
import type { MessageEvent, OpenSessionInput, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { CANCEL_WAIT_MS } from "../../src/acp/session.ts";
import {
  CONFIG,
  flush,
  Heard,
  ManualClock,
  OPENCODE_CAPABILITIES,
  ScriptedAcp,
  SESSION,
} from "./scripted.ts";

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {} };

async function open(acp = new ScriptedAcp(), input: Partial<OpenSessionInput> = {}) {
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1.2.3",
    start: () => acp.process,
    clock,
  });
  const session = await adapter.openSession({ ...BASE, ...input });
  return { session, heard: new Heard(session), acp, clock };
}

const words = (heard: Heard, turnId: string) =>
  heard.of("message").filter((event) => event.turnId === turnId);

const promptText = (call: { params: Record<string, unknown> }) =>
  (call.params.prompt as { text: string }[]).map((block) => block.text).join("\n");

describe("a turn's words", () => {
  it("stream once: no copy from the end of the turn or from an update after it", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: "text", text: "hi" }],
    });
    acp.say("Hel");
    acp.say("lo");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    acp.say(" again");
    await flush();
    expect(words(heard, "t1").map(({ text, streaming }) => [text, streaming])).toEqual([
      ["Hel", true],
      ["Hello", true],
      ["Hello", false],
    ]);
    expect(new Set(words(heard, "t1").map((event) => event.id)).size).toBe(1);
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("are cut into a new message around a tool call, as each part of the answer", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("Looking.");
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Read a.ts",
      kind: "read",
      status: "in_progress",
    });
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    acp.say("Done.");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    const finals = words(heard, "t1").filter((event) => !event.streaming);
    expect(finals.map((event) => event.text)).toEqual(["Looking.", "Done."]);
    expect(heard.of("work_item").at(-1)).toMatchObject({
      kind: "tool_call",
      status: "completed",
      title: "Read a.ts",
    });
  });

  it("are nobody's when said outside a prompt", async () => {
    const { heard, acp } = await open();
    acp.say("unprompted");
    await flush();
    expect(heard.of("message")).toEqual([]);
  });
});

describe("Stop", () => {
  // T3 Code's "waits for native cancellation and drains final updates before another prompt".
  it("drains the stopped turn's last updates into it before another prompt, and drops later ones", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "first", files: [] });
    const first = await acp.next("session/prompt");
    acp.say("Working");
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run tests",
      kind: "execute",
      status: "in_progress",
    });
    const stopping = session.interruptTurn();
    await flush();
    expect(acp.sentOf("session/cancel")).toEqual([
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: SESSION } },
    ]);
    // The agent's last words for the stopped turn, sent after the cancel and before its answer.
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
    acp.say(" (cancelled)");
    // Not ended yet: another prompt cannot go out ahead of the agent's answer.
    await expect(session.startTurn({ turnId: "t2", text: "second", files: [] })).rejects.toThrow(
      "still running",
    );
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
    first.answer({ stopReason: "cancelled" });
    await stopping;
    acp.say("LATE");
    await session.startTurn({ turnId: "t2", text: "second", files: [] });
    const second = await acp.next("session/prompt");
    acp.say("Second answer");
    second.answer({ stopReason: "end_turn" });
    await heard.ended("t2");

    // The tool call between them makes the last words a message of their own, as T3 Code's do.
    const finals = words(heard, "t1").filter((event) => !event.streaming);
    expect(finals.map((event) => event.text)).toEqual(["Working", " (cancelled)"]);
    expect(
      heard.of("work_item").find((item) => item.turnId === "t1" && item.status === "failed"),
    ).toBeDefined();
    expect(heard.of("turn_ended")[0]).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "stopped",
    });
    expect(words(heard, "t2").map((event) => event.text)).toEqual([
      "Second answer",
      "Second answer",
    ]);
    expect(heard.events.some((event) => JSON.stringify(event).includes("LATE"))).toBe(false);
  });

  it("before the prompt is sent sends no prompt", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", undefined);
    const { session, heard } = await open(acp);
    const starting = session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "local/large", fast: false },
    });
    const setting = await acp.next("session/set_config_option");
    const stopping = session.interruptTurn();
    setting.answer({ configOptions: CONFIG });
    await starting;
    await stopping;
    expect(acp.sentOf("session/prompt")).toEqual([]);
    expect(acp.sentOf("session/cancel")).toEqual([]);
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
  });

  it("ends a turn whose agent never answers after its wait, and ends its program", async () => {
    const { session, heard, acp, clock } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    const stopping = session.interruptTurn();
    clock.pass(CANCEL_WAIT_MS);
    await stopping;
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    await flush();
    expect(acp.stops).toBe(1);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });
});

describe("a resumed conversation", () => {
  const replay = (acp: ScriptedAcp) =>
    acp.on("session/load", (call) => {
      // The history, as the agent replays it before it answers.
      acp.update({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "old question" },
      });
      acp.say("old answer");
      acp.update({
        sessionUpdate: "tool_call",
        toolCallId: "old",
        title: "Old call",
        status: "completed",
      });
      call.answer({ configOptions: CONFIG });
    });

  it("is loaded without its replay showing, and the next turn has only its own words", async () => {
    const { session, heard, acp } = await open(replay(new ScriptedAcp()), {
      resumeSessionId: "ses_old",
    });
    expect(acp.sentOf("session/load")[0]).toMatchObject({
      params: { sessionId: "ses_old", cwd: "/work", mcpServers: [] },
    });
    expect(acp.sentOf("session/new")).toEqual([]);
    expect(heard.events[0]).toEqual({
      type: "session",
      status: "ready",
      agentSessionId: "ses_old",
      model: "local/small",
    });
    await session.startTurn({ turnId: "t1", text: "new", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("new answer", "ses_old");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(heard.of("message").map((event) => event.text)).toEqual(["new answer", "new answer"]);
    expect(heard.of("work_item")).toEqual([]);
  });

  it("is resumed through session/resume when the agent offers that and not load", async () => {
    const { loadSession: _, ...caps } = OPENCODE_CAPABILITIES;
    const acp = new ScriptedAcp(caps).on("session/resume", (call) =>
      call.answer({ configOptions: CONFIG }),
    );
    const { heard } = await open(acp, { resumeSessionId: "ses_old" });
    expect(acp.sentOf("session/resume")).toHaveLength(1);
    expect(acp.sentOf("session/load")).toEqual([]);
    expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: "ses_old" });
  });

  it("is refused by an agent that offers neither, never assumed", async () => {
    const acp = new ScriptedAcp({ mcpCapabilities: { http: true } });
    await expect(open(acp, { resumeSessionId: "ses_old" })).rejects.toThrow(
      "does not offer to load or resume",
    );
    expect(acp.sentOf("session/new")).toEqual([]);
    expect(acp.stops).toBe(1);
  });

  it("starts a new conversation in place of one the agent no longer has", async () => {
    const acp = new ScriptedAcp().on("session/load", (call) =>
      call.fail(-32002, "Session not found"),
    );
    const { heard } = await open(acp, { resumeSessionId: "ses_gone" });
    expect(heard.events[0]).toMatchObject({
      status: "ready",
      agentSessionId: SESSION,
      conversationGone: true,
    });
  });

  // T3 Code's "fails session startup when session/load returns an error".
  it("fails to open when loading fails otherwise", async () => {
    const acp = new ScriptedAcp().on("session/load", (call) => call.fail(-32603, "disk on fire"));
    await expect(open(acp, { resumeSessionId: "ses_old" })).rejects.toThrow("disk on fire");
    expect(acp.sentOf("session/new")).toEqual([]);
  });
});

describe("the handshake", () => {
  it("asks for the version it speaks and takes the agent's answer of it", async () => {
    const { heard, acp } = await open();
    expect(acp.sentOf("initialize")[0]).toMatchObject({
      params: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
        },
        clientInfo: { name: "clawtrate", version: "1.2.3" },
      },
    });
    expect(heard.events[0]).toMatchObject({ status: "ready" });
  });

  it.each([2, 0, "1", null])(
    "fails to open, saying so, when the agent answers version %j",
    async (version) => {
      const acp = new ScriptedAcp().on("initialize", (call) =>
        call.answer({ protocolVersion: version, agentCapabilities: OPENCODE_CAPABILITIES }),
      );
      await expect(open(acp)).rejects.toThrow(
        `OpenCode answered with ACP version ${JSON.stringify(version)}; Clawtrate speaks version 1`,
      );
      expect(acp.sentOf("session/new")).toEqual([]);
      expect(acp.stops).toBe(1);
    },
  );
});

describe("the session's settings", () => {
  it("are read from the agent's config options on a new and on a loaded conversation", async () => {
    const fresh = await open();
    expect(fresh.heard.events[0]).toMatchObject({ model: "local/small" });
    const loaded = await open(new ScriptedAcp(), { resumeSessionId: "ses_old" });
    expect(loaded.heard.events[0]).toMatchObject({ model: "local/small" });
  });

  it("set a turn's model through the agent's own model option, then send the prompt", async () => {
    const { session, acp } = await open();
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "local/large", fast: false },
    });
    expect(acp.sentOf("session/set_config_option")[0]).toMatchObject({
      params: { sessionId: SESSION, configId: "model", value: "local/large" },
    });
    await acp.next("session/prompt");
    // The same model again sets nothing.
    expect(acp.sentOf("session/set_config_option")).toHaveLength(1);
  });

  it("set the mode through the agent's own mode option", async () => {
    const { session, acp } = await open();
    await (session as unknown as { setMode(value: string): Promise<void> }).setMode("plan");
    expect(acp.sentOf("session/set_config_option")[0]).toMatchObject({
      params: { configId: "mode", value: "plan" },
    });
  });

  it("set the model through an older agent's model list when it sends one instead", async () => {
    const acp = new ScriptedAcp()
      .on("session/new", (call) =>
        call.answer({
          sessionId: SESSION,
          models: { currentModelId: "a", availableModels: [{ modelId: "a" }, { modelId: "b" }] },
        }),
      )
      .on("session/set_model", (call) => call.answer({}));
    const { session, heard } = await open(acp);
    expect(heard.events[0]).toMatchObject({ model: "a" });
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "b", fast: false },
    });
    expect(acp.sentOf("session/set_model")[0]).toMatchObject({
      params: { sessionId: SESSION, modelId: "b" },
    });
    expect(acp.sentOf("session/set_config_option")).toEqual([]);
  });

  it("fail a turn whose model the agent offers no way to set, sending nothing", async () => {
    const acp = new ScriptedAcp().on("session/new", (call) => call.answer({ sessionId: SESSION }));
    const { session, heard } = await open(acp);
    expect(heard.events[0]).not.toHaveProperty("model");
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "x", fast: false },
    });
    expect((heard.of("turn_ended")[0] as TurnEndedEvent & { failure: unknown }).failure).toEqual({
      kind: "model_refused",
      message: "OpenCode offers no model to set",
    });
    expect(acp.sent.filter((frame) => String(frame.method).startsWith("session/set"))).toEqual([]);
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("fail a turn whose model the agent refuses, in its words", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", (call) =>
      call.fail(-32602, "unknown model x"),
    );
    const { session, heard } = await open(acp);
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "x", fast: false },
    });
    expect(heard.of("turn_ended")[0]).toMatchObject({
      outcome: "failed",
      failure: { kind: "model_refused", message: "unknown model x" },
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });
});

describe("the bot's instructions and the engine's tools", () => {
  const toolServer = { url: "http://127.0.0.1:4791/mcp", bearerToken: "tok-secret-123" };

  it("go as an HTTP tool server the agent advertises, with its token in a header and in no event", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { toolServer });
    expect(acp.sentOf("session/new")[0]).toMatchObject({
      params: {
        mcpServers: [
          {
            type: "http",
            name: "clawtrate",
            url: toolServer.url,
            headers: [{ name: "Authorization", value: "Bearer tok-secret-123" }],
          },
        ],
      },
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("the token is tok-secret-123");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(JSON.stringify(heard.events)).not.toContain("tok-secret-123");
    expect(heard.of("notice")).toEqual([]);
  });

  it("are said not to reach an agent that takes no HTTP tool server", async () => {
    const { mcpCapabilities: _, ...caps } = OPENCODE_CAPABILITIES;
    const { heard, acp } = await open(new ScriptedAcp(caps), { toolServer });
    expect(acp.sentOf("session/new")[0]).toMatchObject({ params: { mcpServers: [] } });
    expect(heard.of("notice")).toEqual([
      { type: "notice", notice: { kind: "tool_server_failed", name: "clawtrate" } },
    ]);
  });

  it("go again with the next prompt when the agent refused the one that carried them", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { instructions: "You are Pip." });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32603, "busy");
    await heard.ended("t1");
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    expect(promptText(await acp.next("session/prompt"))).toBe(
      "<bot-instructions>You are Pip.</bot-instructions>\nagain",
    );
  });

  it("go ahead of the first prompt of the program, marked, when the agent takes no system prompt", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { instructions: "You are Pip." });
    expect(acp.sentOf("session/new")[0]!.params).not.toHaveProperty("systemPrompt");
    for (const turnId of ["t1", "t2"]) {
      await session.startTurn({ turnId, text: `hi ${turnId}`, files: [] });
      const prompt = await acp.next("session/prompt");
      expect(promptText(prompt)).toBe(
        turnId === "t1" ? "<bot-instructions>You are Pip.</bot-instructions>\nhi t1" : "hi t2",
      );
      prompt.answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
  });

  it("go with the session, and not in a prompt, when the agent takes a system prompt", async () => {
    const caps = { ...OPENCODE_CAPABILITIES, sessionCapabilities: { systemPrompt: {} } };
    const { session, acp } = await open(new ScriptedAcp(caps), { instructions: "You are Pip." });
    expect(acp.sentOf("session/new")[0]).toMatchObject({
      params: {
        systemPrompt: { mode: "append", content: [{ type: "text", text: "You are Pip." }] },
      },
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(promptText(await acp.next("session/prompt"))).toBe("hi");
  });
});

describe("a turn that cannot finish", () => {
  it("fails when the agent says it must be signed in", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32000, "Authentication required");
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "not_signed_in" },
    });
  });

  it("fails when the agent refuses to go on", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).answer({ stopReason: "refusal" });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", message: "OpenCode refused to go on" },
    });
  });

  it("fails when the program dies, and the session closes", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    acp.say("partial");
    acp.exit({ status: "error", error: { code: 1 } });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "process_ended", message: "OpenCode stopped unexpectedly" },
    });
    expect(heard.of("message").at(-1)).toMatchObject({ text: "partial", streaming: false });
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    await expect(session.startTurn({ turnId: "t2", text: "hi", files: [] })).rejects.toThrow(
      "not ready",
    );
  });
});

describe("what OpenCode is not offered", () => {
  it("has no folder of its own to be given, a permission mode, or steering", async () => {
    await expect(open(new ScriptedAcp(), { home: "/elsewhere" })).rejects.toThrow(
      "OpenCode has no setting for a folder of its own",
    );
    await expect(open(new ScriptedAcp(), { permissionMode: "ask" })).rejects.toThrow(
      'does not offer the permission mode "ask"',
    );
    const { session } = await open();
    await expect(session.steerTurn({ text: "more" })).rejects.toThrow();
  });

  it("answers a request the protocol lets it turn down with the protocol's error", async () => {
    const { acp } = await open();
    const answer = await acp.ask("fs/read_text_file", { sessionId: SESSION, path: "/etc/hosts" });
    expect(answer).toMatchObject({ error: { code: -32601 } });
  });
});

// The type is used so a refactor that renames it fails here.
export type _Message = MessageEvent;
