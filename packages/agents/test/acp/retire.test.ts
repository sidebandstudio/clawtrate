// A process whose state can no longer be known is retired before anything else happens, and the
// same conversation is opened again on a new one. Nothing reaches the old process after it, a
// turn started from a turn's end goes to the new one, and nothing is resent. Scripted only.

import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent, OpenSessionInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { CANCEL_WAIT_MS, CLOSED_EXIT_MS, RETIRED_EXIT_MS } from "../../src/acp/session.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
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

  it("retires it at Stop when a write is out and unanswered, before the stop is heard", async () => {
    const { session, heard, agents } = await restartable({ model: "local/large" }, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    const [old] = agents;
    let atStop:
      | { status: string | undefined; stops: number; model: string | undefined }
      | undefined;
    let second: Promise<void> | undefined;
    session.subscribe((event: AgentEvent) => {
      if (event.type !== "turn_ended" || event.turnId !== "t1") return;
      const last = heard.of("session").at(-1);
      const { settings } = session as unknown as { settings: { model?: { current?: string } } };
      atStop = { status: last?.status, stops: old!.stops, model: settings.model?.current };
      // A turn started from the stop goes to the new process, once.
      second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const unanswered = await old!.next(SET);
    await session.interruptTurn();
    expect(atStop).toEqual({ status: "starting", stops: 1, model: undefined });
    expect(sessionEvents(heard).slice(0, 2)).toEqual(["ready", "starting retired"]);
    expect(heard.of("turn_ended")[0]).toMatchObject({ turnId: "t1", outcome: "stopped" });
    await first;
    await second;
    await heard.ended("t2");
    // Its answer, late, reaches no one.
    unanswered.answer({ configOptions: CONFIG });
    await flush();
    expect(prompts(old)).toBe(0);
    expect(agents[1]!.sentOf("session/load")).toHaveLength(1);
    expect(prompts(agents[1])).toBe(1);
    expect(heard.of("turn_ended")[1]).toMatchObject({ turnId: "t2", outcome: "finished" });
  });

  it("is not relaunched when the session is closed from the stop's end", async () => {
    const { session, heard, agents } = await restartable({ model: "local/large" }, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    session.subscribe((event: AgentEvent) => {
      if (event.type === "turn_ended") void session.close();
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    await session.interruptTurn();
    await first;
    await flush();
    expect(agents).toHaveLength(1);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    expect(prompts(agents[0])).toBe(0);
  });

  it.each([
    ["before any write went out", "none"],
    ["after its write was answered", "answered"],
    ["after its prompt went out", "prompted"],
  ])("is not retired by a Stop %s", async (_, when) => {
    const { session, heard, agents } = await restartable(
      { model: when === "none" ? "local/small" : "local/large" },
      (agent) => {
        if (when === "prompted") agent.on("session/prompt", undefined);
      },
    );
    const [only] = agents;
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    if (when === "prompted") {
      const prompt = await only!.next("session/prompt");
      const stopping = session.interruptTurn();
      prompt.answer({ stopReason: "cancelled" });
      await stopping;
    } else await session.interruptTurn();
    await first;
    expect(heard.of("turn_ended")).toMatchObject([{ turnId: "t1", outcome: "stopped" }]);
    expect(only!.stops).toBe(0);
    expect(sessionEvents(heard)).toEqual(["ready"]);
    expect(agents).toHaveLength(1);
    expect(prompts(only)).toBe(when === "prompted" ? 1 : 0);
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
    // Nothing of the old process: its model, or how it was opened.
    expect(heard.of("session").slice(1)).toEqual([
      { type: "session", status: "starting", retired: true, agentSessionId: SESSION },
      { type: "session", status: "closed", retired: true, agentSessionId: SESSION },
    ]);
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

describe("a session shut down while Stop reads what has arrived", () => {
  it.each([
    ["closed", "close"],
    ["whose program exits", "exit"],
  ])("when %s, ends the stopped turn once, and starts none from its end", async (_, how) => {
    const { session, heard, agents } = await restartable({ model: "local/large" }, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    const refused: string[] = [];
    session.subscribe((event: AgentEvent) => {
      if (event.type === "turn_ended")
        session.startTurn({ turnId: "t2", text: "again", files: [] }).catch((error: Error) => {
          refused.push(error.message);
        });
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    const stopping = session.interruptTurn();
    // Within Stop's one turn of the event loop.
    if (how === "close") void session.close();
    else agents[0]!.exit({ status: "error", error: { code: 1 } });
    await stopping;
    await first;
    await flush();
    expect(heard.of("turn_started").map((event) => event.turnId)).toEqual(["t1"]);
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    expect(refused).toEqual(["the session is not ready"]);
    expect(agents).toHaveLength(1);
    expect(prompts(agents[0])).toBe(0);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });
});

describe("a session whose conversation cannot be opened again", () => {
  it("ends every turn it started, and starts none from a turn's end", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
        else agent.on("session/load", (call) => call.fail(-32603, "gone"));
      },
    );
    const refused: string[] = [];
    session.subscribe((event: AgentEvent) => {
      if (event.type === "turn_ended")
        session
          .startTurn({ turnId: `after ${event.turnId}`, text: "x", files: [] })
          .catch((error: Error) => {
            refused.push(error.message);
          });
    });
    // The first turn's write goes unanswered; a second turn waits for the replacement.
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await heard.next((event) => event.type === "session" && event.status === "closed");
    await flush();
    const started = heard.of("turn_started").map((event) => event.turnId);
    const ended = heard.of("turn_ended").map((event) => event.turnId);
    expect(ended).toEqual(started);
    expect(refused.length).toBeGreaterThan(0);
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

  it("is not reloaded for a turn stopped during its mode change", async () => {
    const { session, heard, agents } = await restartable(
      { model: "p/a", mode: "plan" },
      (agent, n) => {
        listing("plan")(agent);
        if (n === 0) agent.on(SET, undefined);
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const write = await agents[0]!.next(SET);
    const stopping = session.interruptTurn();
    // Answered before Stop is handled: the write is resolved, and the turn is still stopped.
    write.answer({ configOptions: [{ ...CONFIG[1]!, currentValue: "plan" }] });
    await stopping;
    await first;
    await flush();
    expect(heard.of("turn_ended")).toMatchObject([{ turnId: "t1", outcome: "stopped" }]);
    expect(agents).toHaveLength(1);
    expect(prompts(agents[0])).toBe(0);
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

describe("a retired program that has not ended yet", () => {
  it("is waited for: its replacement starts only once it has ended, and nothing it says counts", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) {
          agent.on(SET, undefined);
          agent.exitsOnStop = false;
        }
      },
    );
    const [old] = agents;
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    // A turn started now waits for the replacement, which waits for the old program to end.
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    expect(old!.stops).toBe(1);
    expect(agents).toHaveLength(1);
    // What it says while it lingers reaches no one.
    old!.say("from the lingering program");
    old!.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
    old!.exit({ status: "cancelled" });
    await second;
    await heard.ended("t2");
    expect(agents).toHaveLength(2);
    expect(JSON.stringify(heard.events)).not.toContain("from the lingering program");
    expect(agents[1]!.sentOf(SET)).toMatchObject([{ params: { value: "local/large" } }]);
    expect(agents.map(prompts)).toEqual([0, 1]);
  });

  it("#2531: a replacement loads nothing after leaving during its handshake", async () => {
    let left = false;
    const { session, heard, agents, clock } = await restartable(
      {
        model: "local/large",
        beforeActing: () => {
          if (left) throw new Error("Left");
        },
      },
      (agent, n) => agent.on(n === 0 ? SET : "initialize", undefined),
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await vi.waitFor(() => expect(agents).toHaveLength(2));
    const init = await agents[1]!.next("initialize");
    left = true;
    init.answer({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { version: "1.19.6" },
    });
    await flush();
    expect(agents[1]!.sentOf("session/load")).toEqual([]);
    expect(sessionEvents(heard).at(-1)).toBe("closed retired");
  });

  it("#2531: starts no replacement once the session may no longer act", async () => {
    let left = false;
    const { session, heard, agents, clock } = await restartable(
      {
        model: "local/large",
        beforeActing: () => {
          if (left) throw new Error("Not here now.");
        },
      },
      (agent, n) => {
        if (n === 0) {
          agent.on(SET, undefined);
          agent.exitsOnStop = false;
        }
      },
    );
    const [old] = agents;
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    left = true;
    old!.exit({ status: "cancelled" });
    await second;
    await heard.ended("t2");
    expect(agents).toHaveLength(1);
  });

  it("#2531: sends no prompt that waited on a setting once the session may no longer act", async () => {
    let left = false;
    const { session, heard, agents } = await restartable(
      {
        model: "local/large",
        beforeActing: () => {
          if (left) throw new Error("Not here now.");
        },
      },
      (agent) => agent.on(SET, undefined),
    );
    const [only] = agents;
    const starting = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const set = await only!.next(SET);
    left = true;
    const large = CONFIG.map((option) =>
      option.id === "model" ? { ...option, currentValue: "local/large" } : option,
    );
    set.answer({ configOptions: large });
    await starting;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "failed" });
    expect(prompts(only)).toBe(0);
  });

  it("closes the session, starting no other, when it doesn't end in time", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) {
          agent.on(SET, undefined);
          agent.exitsOnStop = false;
        }
      },
    );
    const [old] = agents;
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await old!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    clock.pass(RETIRED_EXIT_MS);
    await second;
    const ended = await heard.ended("t2");
    expect(ended).toMatchObject({ outcome: "failed", failure: { kind: "process_ended" } });
    expect(JSON.stringify(ended)).toContain("its earlier program did not end in time");
    expect(sessionEvents(heard)).toEqual(["ready", "starting retired", "closed retired"]);
    expect(agents).toHaveLength(1);
    // Late words of the old program, and its end, change nothing.
    old!.say("late");
    old!.exit({ status: "cancelled" });
    await flush();
    expect(agents).toHaveLength(1);
    expect(JSON.stringify(heard.events)).not.toContain("late");
    expect(prompts(old)).toBe(0);
  });

  it("lets a turn started from the retired event wait for the replacement", async () => {
    const { session, heard, agents, clock } = await restartable({}, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    let started: Promise<void> | undefined;
    session.subscribe((event: AgentEvent) => {
      if (event.type === "session" && event.retired && event.status === "starting")
        started = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    });
    const setting = (session as unknown as { setMode(value: string): Promise<void> }).setMode(
      "plan",
    );
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await expect(setting).rejects.toThrow("did not answer");
    await started;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(agents.map(prompts)).toEqual([0, 1]);
  });
});

describe("Stop while a mode write of its own is out", () => {
  it("retires the process, and tells that mode's caller it isn't confirmed; the next process sets it", async () => {
    const { session, heard, agents } = await restartable({}, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    const setting = (session as unknown as { setMode(value: string): Promise<void> }).setMode(
      "plan",
    );
    await agents[0]!.next(SET);
    // A turn queued behind that write, stopped before its prompt.
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await session.interruptTurn();
    await first;
    await expect(setting).rejects.toThrow(
      'OpenCode was restarted before it confirmed the mode "plan"',
    );
    expect(heard.of("turn_ended")).toMatchObject([{ turnId: "t1", outcome: "stopped" }]);
    // The new process gets the mode set and confirmed before its first prompt, and a Stop there
    // with nothing out retires nothing.
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    expect(agents[1]!.sentOf(SET)).toMatchObject([{ params: { configId: "mode", value: "plan" } }]);
    const third = session.startTurn({ turnId: "t3", text: "more", files: [] });
    await session.interruptTurn();
    await third;
    expect(agents).toHaveLength(2);
  });
});

describe("modes chosen one after another", () => {
  it("keeps the later choice when an earlier write is answered after it", async () => {
    const { session, heard, agents } = await restartable({}, (agent, n) => {
      if (n === 0) agent.on(SET, undefined);
    });
    const [only] = agents;
    const setMode = (value: string) =>
      (session as unknown as { setMode(value: string): Promise<void> }).setMode(value);
    const plan = setMode("plan");
    const write = await only!.next(SET);
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    // Chosen while that turn waits: kept for the next one.
    const build = setMode("build");
    write.answer({
      configOptions: CONFIG.map((o) => (o.id === "mode" ? { ...o, currentValue: "plan" } : o)),
    });
    await plan;
    await first;
    await heard.ended("t1");
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    const next = await only!.next(SET);
    expect(next.params).toMatchObject({ configId: "mode", value: "build" });
    next.answer({
      configOptions: CONFIG.map((o) => (o.id === "mode" ? { ...o, currentValue: "build" } : o)),
    });
    await second;
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    await build;
  });

  it("drops a mode chosen during a turn that the next turn's write is refused, and tells its caller", async () => {
    const { session, heard, agents } = await restartable({}, (agent) => {
      agent.on(SET, (call) => {
        if (call.params.configId === "mode") return call.fail(-32602, "not now");
        call.answer({ configOptions: CONFIG });
      });
    });
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const choosing = (session as unknown as { setMode(value: string): Promise<void> }).setMode(
      "plan",
    );
    await first;
    await heard.ended("t1");
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    expect(await heard.ended("t2")).toMatchObject({ failure: { kind: "model_refused" } });
    await expect(choosing).rejects.toThrow();
    // Later turns ask for the mode chosen before (none), and run.
    await session.startTurn({ turnId: "t3", text: "more", files: [] });
    expect(await heard.ended("t3")).toMatchObject({ outcome: "finished" });
    expect(
      agents[0]!.sentOf(SET).filter((f) => (f.params as { configId?: string }).configId === "mode"),
    ).toHaveLength(1);
  });
});

describe("a conversation opened again whose answer names no settings", () => {
  it.each([
    ["keeps those its updates said while it opened", true],
    ["has none, and refuses a model it can't confirm, sending nothing", false],
  ])("%s", async (_, updates) => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
        else
          agent.on("session/load", (call) => {
            if (updates)
              agent.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
            call.answer({});
          });
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    const ended = await heard.ended("t2");
    if (updates) expect(ended).toMatchObject({ outcome: "finished" });
    else {
      expect(ended).toMatchObject({ failure: { kind: "model_refused" } });
      expect(prompts(agents[1])).toBe(0);
    }
  });
});

describe("a restore that fails", () => {
  it("names why on an older agent's model-list path", async () => {
    const options = (mode: string) => [{ ...CONFIG[1]!, currentValue: mode }];
    const models = { currentModelId: "p/a", availableModels: [{ modelId: "p/a" }] };
    const { session, heard, agents } = await restartable(
      { model: "p/a", mode: "plan" },
      (agent, n) => {
        agent
          .on("session/new", (call) =>
            call.answer({ sessionId: SESSION, models, configOptions: options("build") }),
          )
          .on(SET, (call) => call.answer({ configOptions: options(String(call.params.value)) }));
        if (n === 1) agent.on("session/load", (call) => call.fail(-32603, "gone"));
      },
    );
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const ended = await heard.ended("t1");
    expect(ended).toMatchObject({ outcome: "failed", failure: { kind: "process_ended" } });
    expect(JSON.stringify(ended)).toContain("the conversation could not be opened again");
    expect(agents.map(prompts)).toEqual([0, 0]);
  });

  it("ends the waiting turn once when the replacement exits while it opens", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) agent.on(SET, undefined);
        else agent.on("session/load", () => agent.exit({ status: "error", error: { code: 1 } }));
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await second;
    await heard.next((event) => event.type === "session" && event.status === "closed");
    await flush();
    expect(heard.of("turn_ended").filter((e) => e.turnId === "t2")).toHaveLength(1);
    expect(agents.map(prompts)).toEqual([0, 0]);
  });
});

describe("a retired program behind the real transport", () => {
  /**
   * The child process transport around a stand-in child: asked to stop, it refuses the kill as
   * the system can (the child's `error`, no `exit`), or takes it and ends when the test says.
   */
  function standIn(refuses: boolean) {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill() {
        if (refuses)
          queueMicrotask(() =>
            child.emit("error", Object.assign(new Error("kill EPERM"), { code: "EPERM" })),
          );
        return !refuses;
      },
      end() {
        child.signalCode = "SIGTERM";
        child.emit("exit", null, "SIGTERM");
      },
    });
    const process = spawnCodex(
      { command: "stand-in", args: [], cwd: "/work", env: {} },
      (() => child) as unknown as typeof spawn,
    );
    return { child, process };
  }

  it.each([
    ["ends after its stop", false],
    ["refuses the kill, so its end is never seen", true],
  ])("starts the replacement only once it is seen to end: one that %s", async (_, refuses) => {
    const old = standIn(refuses);
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n !== 0) return;
        agent.on(SET, undefined);
        // Its end is what the real transport reports of the stand-in child, not the script's.
        Object.assign(agent.process.transport, { onExit: old.process.transport.onExit });
        Object.assign(agent.process, { stop: old.process.stop });
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    const second = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    // Asked to stop, and nothing started in its place yet.
    expect(agents).toHaveLength(1);
    if (refuses) clock.pass(RETIRED_EXIT_MS);
    else old.child.end();
    await second;
    const ended = await heard.ended("t2");
    if (refuses) {
      // The kill failed: no replacement, no prompt, and the session closes as retired.
      expect(ended).toMatchObject({ outcome: "failed", failure: { kind: "process_ended" } });
      expect(agents).toHaveLength(1);
      expect(agents.map(prompts)).toEqual([0]);
      expect(sessionEvents(heard).at(-1)).toBe("closed retired");
    } else {
      expect(ended).toMatchObject({ outcome: "finished" });
      expect(agents.map(prompts)).toEqual([0, 1]);
    }
  });
});

describe("#3024: a closed session's program", () => {
  /** Closes `session` twice, and counts the closes that are done. */
  const closing = (session: { close(): Promise<void> }) => {
    const done = { count: 0 };
    const both = [session.close(), session.close()].map((close) => close.then(() => done.count++));
    return { done, both: Promise.all(both) };
  };
  const lingers = (agent: ScriptedAcp) => (agent.exitsOnStop = false);

  it("#3024: is waited for by every close, though the session's end is said at once", async () => {
    const { session, heard, agents } = await restartable({}, lingers);
    const { done, both } = closing(session);
    expect(sessionEvents(heard)).toEqual(["ready", "closed"]);
    await flush();
    expect([agents[0]!.stops, done.count]).toEqual([1, 0]);
    agents[0]!.exit({ status: "cancelled" });
    await both;
    expect(done.count).toBe(2);
  });

  it("#3024: that never ends holds a close no longer than its limit", async () => {
    const { session, clock } = await restartable({}, lingers);
    const { done, both } = closing(session);
    await flush();
    expect(done.count).toBe(0);
    clock.pass(CLOSED_EXIT_MS);
    await both;
  });

  it("#3024: is waited for after a Stop it never answered", async () => {
    const { session, heard, agents, clock } = await restartable({}, (agent) => {
      lingers(agent);
      agent.on("session/prompt", undefined);
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next("session/prompt");
    const stopping = session.interruptTurn();
    clock.pass(CANCEL_WAIT_MS);
    await stopping;
    expect(heard.of("turn_ended")).toMatchObject([{ outcome: "stopped" }]);
    const { done, both } = closing(session);
    await flush();
    expect([agents[0]!.stops, done.count]).toEqual([1, 0]);
    agents[0]!.exit({ status: "cancelled" });
    await both;
  });

  it("#3024: that replaced a retired one and couldn't open is waited for too", async () => {
    const { session, heard, agents, clock } = await restartable(
      { model: "local/large" },
      (agent, n) => {
        if (n === 0) return agent.on(SET, undefined);
        lingers(agent);
        agent.on("session/load", (call) => call.fail(-32603, "no"));
      },
    );
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await agents[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await vi.waitFor(() => expect(sessionEvents(heard).at(-1)).toBe("closed retired"));
    const { done, both } = closing(session);
    await flush();
    expect([agents[1]!.stops, done.count]).toEqual([1, 0]);
    agents[1]!.exit({ status: "cancelled" });
    await both;
  });

  it("#3024: that ended by itself is waited for no more", async () => {
    const { session, agents } = await restartable();
    agents[0]!.exit({ status: "error", error: "spawn ENOENT" });
    await session.close();
    expect(agents[0]!.stops).toBe(0);
  });
});
