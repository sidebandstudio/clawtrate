// A process whose state can no longer be known is retired before anything else happens, and the
// same conversation is opened again on a new one. Nothing reaches the old process after it, a
// turn started from a turn's end goes to the new one, and nothing is resent. Scripted only.

import { describe, expect, it } from "vitest";
import type { AgentEvent, OpenSessionInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { CONFIG, flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const NO_FILES = { platform: "darwin" as const, exists: () => false };
const SET = "session/set_config_option";
const ANSWER_WAIT_MS = 30_000;

/** A session whose program, each time it is started, is a new scripted agent `make` prepares. */
async function restartable(
  input: Partial<OpenSessionInput> = {},
  make: (agent: ScriptedAcp, index: number) => void = () => {},
  host: { platform: NodeJS.Platform; exists: (path: string) => boolean } = NO_FILES,
) {
  const agents: ScriptedAcp[] = [];
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    clock,
    host,
    start: () => {
      const agent = new ScriptedAcp();
      agent.on("session/prompt", (call) => call.answer({ stopReason: "end_turn" }));
      make(agent, agents.length);
      agents.push(agent);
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
  return { session, heard: new Heard(session), agents, clock };
}

const prompts = (agent: ScriptedAcp | undefined) => agent?.sentOf("session/prompt").length ?? 0;
const sessionEvents = (heard: Heard) =>
  heard.of("session").map(({ status, retired }) => (retired ? `${status} retired` : status));

describe("a process retired for a setting it left unanswered", () => {
  it("takes a turn started from the failed turn's end to a new process on the same conversation", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
      },
    );
    const [old] = agents;
    let second: Promise<void> | undefined;
    session.subscribe((event: AgentEvent) => {
      if (event.type === "turn_ended" && event.turnId === "t1") {
        // The process is already retired when the end is heard.
        expect(old!.stops).toBe(1);
        second = session.startTurn({ turnId: "t2", text: "again", files: [] });
      }
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const unanswered = await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await second;
    await heard.ended("t2");
    // Its late answer reaches no one.
    unanswered.answer({ configOptions: CONFIG });
    await flush();
    expect(heard.of("turn_ended")).toMatchObject([
      { turnId: "t1", outcome: "failed", failure: { kind: "no_answer" } },
      { turnId: "t2", outcome: "finished" },
    ]);
    expect(prompts(old)).toBe(0);
    expect(agents).toHaveLength(2);
    expect(agents[1]!.sentOf("session/load")).toMatchObject([{ params: { sessionId: SESSION } }]);
    expect(agents[1]!.sentOf("session/new")).toEqual([]);
    expect(agents[1]!.sentOf(SET)).toMatchObject([{ params: { value: "local/large" } }]);
    expect(prompts(agents[1])).toBe(1);
    expect(sessionEvents(heard)).toEqual(["ready", "starting retired", "ready retired"]);
  });

  it("retires it too when Stop came first, and the next turn waits for the new process", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
      },
    );
    const [old] = agents;
    let second: Promise<void> | undefined;
    session.subscribe((event: AgentEvent) => {
      if (event.type === "turn_ended" && event.turnId === "t1")
        second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await old!.next(SET);
    await session.interruptTurn();
    expect(heard.of("turn_ended")[0]).toMatchObject({ turnId: "t1", outcome: "stopped" });
    // The next turn's writes wait behind the unanswered one.
    await flush();
    expect(old!.sentOf(SET)).toHaveLength(1);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await second;
    await heard.ended("t2");
    expect(old!.stops).toBe(1);
    expect(prompts(old)).toBe(0);
    expect(prompts(agents[1])).toBe(1);
    expect(heard.of("turn_ended")[1]).toMatchObject({ turnId: "t2", outcome: "finished" });
  });

  it("retires it when a mode change goes unanswered, and the next turn sets the mode on the new process", async () => {
    const { session, heard, agents, clock } = await restartable({}, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    const [old] = agents;
    const setting = (session as unknown as { setMode(value: string): Promise<void> }).setMode(
      "plan",
    );
    await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await expect(setting).rejects.toThrow("did not answer session/set_config_option in time");
    expect(old!.stops).toBe(1);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    expect(prompts(old)).toBe(0);
    expect(agents[1]!.sentOf(SET)).toMatchObject([{ params: { configId: "mode", value: "plan" } }]);
    expect(prompts(agents[1])).toBe(1);
  });

  it("closes the session, sending nothing, when the conversation cannot be opened again", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
        else agent.on("session/load", (call) => call.fail(-32002, "Session not found"));
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await heard.next((event) => event.type === "session" && event.status === "closed");
    expect(sessionEvents(heard)).toEqual(["ready", "starting retired", "closed retired"]);
    expect(agents[1]!.sentOf("session/new")).toEqual([]);
    expect(agents[1]!.stops).toBe(1);
    expect(agents.map(prompts)).toEqual([0, 0]);
    await expect(session.startTurn({ turnId: "t2", text: "hi", files: [] })).rejects.toThrow(
      "not ready",
    );
  });

  it("lets nothing the old process says later change the new one", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
      },
    );
    const [old] = agents;
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    // A late update of the old process, saying another model is in force.
    old!.update({
      sessionUpdate: "config_option_update",
      configOptions: CONFIG.map((option) =>
        option.id === "model" ? { ...option, currentValue: "local/small" } : option,
      ),
    });
    old!.say("from the old process");
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    await heard.ended("t2");
    expect(agents[1]!.sentOf(SET)).toMatchObject([{ params: { value: "local/large" } }]);
    expect(JSON.stringify(heard.events)).not.toContain("from the old process");
    expect(agents.map(prompts)).toEqual([0, 1]);
  });
});

describe("a retired process's replacement", () => {
  it("is not started when an administrator's setup appeared since the first launch", async () => {
    let managed = false;
    const host = { platform: "linux" as const, exists: () => managed };
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
      },
      host,
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    managed = true;
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await heard.next((event) => event.type === "session" && event.status === "closed");
    expect(agents).toHaveLength(1);
    expect(sessionEvents(heard)).toEqual(["ready", "starting retired", "closed retired"]);
    expect(prompts(agents[0])).toBe(0);
  });

  it("is not started for a session closed as it was retired", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
      },
    );
    session.subscribe((event: AgentEvent) => {
      if (event.type === "session" && event.retired) void session.close();
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await flush();
    expect(agents).toHaveLength(1);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    expect(prompts(agents[0])).toBe(0);
  });
});

describe("an older agent's model list after a mode change", () => {
  /** An agent with its model only as a list, and a mode it opens in, `opensIn`. */
  const listing = (opensIn: string) => (agent: ScriptedAcp) => {
    const options = (mode: string) => [{ ...CONFIG[1]!, currentValue: mode }];
    const models = { currentModelId: "p/a", availableModels: [{ modelId: "p/a" }] };
    agent
      .on("session/new", (call) =>
        call.answer({ sessionId: SESSION, models, configOptions: options("build") }),
      )
      .on("session/load", (call) => call.answer({ models, configOptions: options(opensIn) }))
      .on(SET, (call) => call.answer({ configOptions: options(String(call.params.value)) }));
  };

  it("is known again from opening the conversation on a new process, and the turn runs there", async () => {
    const { session, heard, agents } = await restartable(
      { model: "p/a", mode: "plan" },
      listing("plan"),
    );
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(agents.map(prompts)).toEqual([0, 1]);
    expect(agents[1]!.sentOf(SET)).toEqual([]);
  });

  it("refuses the turn in plain words, sending nothing, when the new process still leaves it unknown", async () => {
    const { session, heard, agents } = await restartable(
      { model: "p/a", mode: "plan" },
      listing("build"),
    );
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const ended = await heard.ended("t1");
    expect(ended).toMatchObject({ outcome: "failed", failure: { kind: "model_refused" } });
    expect(JSON.stringify(ended)).toContain("Keep the mode it opens in");
    // One restore, no loop.
    expect(agents).toHaveLength(2);
    expect(agents.map(prompts)).toEqual([0, 0]);
  });
});
