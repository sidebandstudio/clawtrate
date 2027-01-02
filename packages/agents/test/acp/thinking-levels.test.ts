// An agent's thinking level over ACP (#6989). A session can offer a setting of category
// "thought_level". A look gives its levels to the model that session was on, with the level in force
// as that model's own, for every agent that speaks ACP; a turn's effort, chosen from them, is set
// with `session/set_config_option` and confirmed before its prompt. An agent that offers no such
// setting lists its models with no levels, as before. The agents are scripted, or Kiro's stand-in
// program (`fake-kiro.mjs`) run for real: no real agent program runs here.
import { chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentModel, LookInput, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { withEfforts } from "../../src/acp/config.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-kiro.mjs", import.meta.url));

/** A model setting, its first model current. */
const MODEL = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "auto",
  options: [
    { value: "auto", name: "Auto" },
    { value: "claude-sonnet", name: "Claude Sonnet" },
  ],
};

/** A thinking level of the current model, under an id of the agent's own, its middle one in force. */
const THINKING = {
  id: "thinking",
  name: "Thinking",
  category: "thought_level",
  type: "select",
  currentValue: "medium",
  options: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
  ],
};

const LEVELS = ["low", "medium", "high"];

const CAPABILITIES = {
  loadSession: true,
  mcpCapabilities: { http: true },
  sessionCapabilities: { close: {}, delete: {} },
};

/**
 * A scripted agent whose sessions offer `options`, each set as asked and all said in its answer; a
 * conversation it is asked to load it doesn't have.
 */
function scripted(options: readonly Record<string, unknown>[] = [MODEL, THINKING]): ScriptedAcp {
  let settings = options;
  return new ScriptedAcp(CAPABILITIES)
    .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: settings }))
    .on("session/load", (call) => call.fail(-32002, "Resource not found"))
    .on("session/delete", (call) => call.answer({}))
    .on("session/set_config_option", (call) => {
      const { configId, value } = call.params;
      settings = settings.map((option) =>
        option.id === configId ? { ...option, currentValue: value } : option,
      );
      call.answer({ configOptions: settings });
    });
}

/** An adapter for `agent` on scripted programs that offer `options`, each kept as it starts. */
function looking(agent: AcpAgent, options?: readonly Record<string, unknown>[]) {
  const started: ScriptedAcp[] = [];
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    // Any program that is there: the scripted one stands in for it.
    programPath: process.execPath,
    // Kiro's `whoami`, signed in; nothing else is run.
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: "Logged in with Builder ID\n" }),
      stop() {},
    }),
    start: () => {
      const acp = scripted(options);
      started.push(acp);
      return acp.process;
    },
  });
  return { adapter, started };
}

const lookOf = (env: Record<string, string> = {}): LookInput => ({
  env,
  cwd: tempDir("levels-look-"),
  signal: new AbortController().signal,
});

const model = (id: string, isDefault: boolean, more: Partial<AgentModel> = {}): AgentModel => ({
  id,
  name: id,
  isDefault,
  efforts: [],
  fast: false,
  ...more,
});

describe("the levels a look reads", () => {
  it.each([KIRO, COPILOT])(
    "#6989: $name's look gives its session's levels to the model it was on, the one in force as that model's own",
    async (agent) => {
      const { adapter, started } = looking(agent);
      expect(await adapter.look(lookOf())).toEqual({
        found: true,
        signedIn: true,
        models: [
          model("auto", true, { efforts: LEVELS, defaultEffort: "medium" }),
          // A change of model can change them: another model's aren't known.
          model("claude-sonnet", false),
        ],
      });
      // Read, never set: nothing is sent but what opens and ends the session.
      expect(started.flatMap((acp) => acp.sentOf("session/set_config_option"))).toEqual([]);
      expect(started.flatMap((acp) => acp.sentOf("session/prompt"))).toEqual([]);
    },
  );

  it.each([KIRO, COPILOT])(
    "#6989: $name lists its models with no levels, as before, when its session offers no thinking level",
    async (agent) => {
      const look = await looking(agent, [MODEL]).adapter.look(lookOf());
      expect(look).toEqual({
        found: true,
        signedIn: true,
        models: [model("auto", true), model("claude-sonnet", false)],
      });
    },
  );

  it("#6989: an agent's reader is given the effort setting, and the levels it gives each model stand", async () => {
    const given: unknown[] = [];
    // An agent known to offer the same levels on every model.
    const everyModel: AcpAgent = {
      ...KIRO,
      sessionModels: (values, current, effort) => {
        given.push(effort && { values: effort.values, current: effort.current });
        return values.map((id) => model(id, id === current, { efforts: ["low", "high"] }));
      },
    };
    const look = await looking(everyModel).adapter.look(lookOf());
    expect(given).toEqual([{ values: LEVELS, current: "medium" }]);
    expect(look).toMatchObject({
      models: [
        model("auto", true, { efforts: ["low", "high"] }),
        model("claude-sonnet", false, { efforts: ["low", "high"] }),
      ],
    });
  });

  it("#6989: gives the levels once each, and the one in force only where they list it", () => {
    const models = [model("auto", true), model("claude-sonnet", false)];
    const levels = { values: ["low", "high", "low", " ", ""], current: "max" };
    expect(withEfforts(models, "auto", levels)).toEqual([
      model("auto", true, { efforts: ["low", "high"] }),
      model("claude-sonnet", false),
    ]);
    // With no model the session names, no setting, or no level, nothing is given.
    expect(withEfforts(models, undefined, levels)).toBe(models);
    expect(withEfforts(models, "auto", undefined)).toBe(models);
    expect(withEfforts(models, "auto", { values: [" "], current: " " })).toBe(models);
    // A model the session names that the list doesn't have gives none to another.
    expect(withEfforts(models, "gone", levels)).toEqual(models);
  });
});

describe("a turn's effort", () => {
  /** A Kiro session on a scripted program offering `options`, opened for the model `auto`. */
  async function opened(options?: readonly Record<string, unknown>[]) {
    const acp = scripted(options);
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      start: () => acp.process,
      clock: new ManualClock(),
    });
    const session = await adapter.openSession({
      cwd: "/work",
      instructions: "",
      env: {},
      model: "auto",
    });
    return { acp, session, heard: new Heard(session) };
  }

  it("#6989: is set with the session's own setting before the prompt, confirmed, and reported with the prompt", async () => {
    const { acp, session, heard } = await opened();
    await session.startTurn({
      turnId: "t1",
      text: "hello",
      files: [],
      choice: { model: "auto", effort: "high", fast: false },
    });
    const prompt = await acp.next("session/prompt");
    // The model is already the one chosen: only the effort is written, by the option's own id.
    const writes = acp.sent.filter((frame) =>
      ["session/set_config_option", "session/prompt"].includes(String(frame.method)),
    );
    expect(writes.map(({ method, params }) => [method, params])).toEqual([
      ["session/set_config_option", { sessionId: SESSION, configId: "thinking", value: "high" }],
      ["session/prompt", expect.objectContaining({ sessionId: SESSION })],
    ]);
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(heard.of("turn_settings")).toEqual([
      { type: "turn_settings", turnId: "t1", model: "auto", effort: "high" },
    ]);

    // The level in force already: nothing more is written for the next turn.
    await session.startTurn({
      turnId: "t2",
      text: "again",
      files: [],
      choice: { model: "auto", effort: "high", fast: false },
    });
    (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
    await heard.ended("t2");
    expect(acp.sentOf("session/set_config_option")).toHaveLength(1);
  });

  it.each([
    ["a level the session doesn't list", [MODEL, THINKING], 'Kiro does not list the effort "max"'],
    ["an agent with no thinking level", [MODEL], "Kiro offers no effort to set"],
  ])(
    "#6989: is refused, as the effort, before anything is sent, for %s",
    async (_, options, message) => {
      const { acp, session, heard } = await opened(options);
      await session.startTurn({
        turnId: "t1",
        text: "hello",
        files: [],
        choice: { model: "auto", effort: "max", fast: false },
      });
      const ended = (await heard.ended("t1")) as TurnEndedEvent & { failure: unknown };
      expect(ended.failure).toEqual({ kind: "model_refused", message, effort: true });
      expect(acp.sentOf("session/set_config_option")).toEqual([]);
      expect(acp.sentOf("session/prompt")).toEqual([]);
    },
  );

  it("#6989: is refused as the effort, in the agent's words, when the agent won't take a level it lists", async () => {
    const { acp, session, heard } = await opened();
    acp.on("session/set_config_option", (call) =>
      call.fail(-32602, "thinking high is unavailable"),
    );
    await session.startTurn({
      turnId: "t1",
      text: "hello",
      files: [],
      choice: { model: "auto", effort: "high", fast: false },
    });
    const ended = (await heard.ended("t1")) as TurnEndedEvent & { failure: unknown };
    expect(ended.failure).toEqual({
      kind: "model_refused",
      message: "thinking high is unavailable",
      effort: true,
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });
});

describe("Kiro's stand-in program with a thinking level, run for real", () => {
  const env = { PATH: process.env.PATH ?? "", FAKE_KIRO_EFFORTS: "1" };

  it("#6989: a look lists the levels on its current model, and a turn runs at the level chosen", async () => {
    chmodSync(FAKE, 0o755);
    const adapter = new AcpAdapter({ agent: KIRO, version: "1", programPath: FAKE });
    expect(await adapter.look(lookOf(env))).toEqual({
      found: true,
      signedIn: true,
      models: [
        model("auto", true, { efforts: LEVELS, defaultEffort: "medium" }),
        model("claude-sonnet", false),
      ],
    });
    const session = await adapter.openSession({
      cwd: tempDir("levels-work-"),
      instructions: "",
      env,
      model: "auto",
    });
    const heard = new Heard(session);
    try {
      for (const [turnId, effort] of [
        ["t1", undefined],
        ["t2", "high"],
      ] as const) {
        await session.startTurn({
          turnId,
          text: "hello",
          files: [],
          choice: { model: "auto", ...(effort && { effort }), fast: false },
        });
        expect(await heard.ended(turnId)).toMatchObject({ outcome: "finished" });
      }
      // Its own level with none chosen, then the one chosen.
      const said = heard.of("message").filter(({ streaming }) => !streaming);
      expect(said.map(({ text }) => text)).toEqual([
        "On auto, thinking medium.",
        "On auto, thinking high.",
      ]);
    } finally {
      await session.close();
    }
  });
});
