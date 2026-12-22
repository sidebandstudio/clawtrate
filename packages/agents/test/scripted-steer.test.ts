// A scripted agent made able to steer: a steer of the running turn is kept, and the script's `heed`
// step says what it was steered with, in that turn. One made without it still cannot steer.

import { describe, expect, it } from "vitest";
import { ScriptedAgent, type AgentEvent, type ScriptStep } from "../src/index.ts";

async function open(turns: ScriptStep[][], canSteer = true) {
  const agent = new ScriptedAgent({ turns, capabilities: { canSteer } });
  const session = await agent.openSession();
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { agent, session, events };
}

const turn = { turnId: "t1", text: "hello", files: [] };
const settled = () => new Promise((resolve) => setImmediate(resolve));
const said = (events: AgentEvent[]) =>
  events.flatMap((event) =>
    event.type === "message" && !event.streaming ? [[event.turnId, event.text]] : [],
  );

describe("a scripted agent that can steer", () => {
  it("says it can steer, and an agent made without it still cannot", async () => {
    expect(
      new ScriptedAgent({ turns: [], capabilities: { canSteer: true } }).capabilities(),
    ).toMatchObject({ canSteer: true });
    const plain = new ScriptedAgent({ turns: [] });
    expect(plain.capabilities().canSteer).toBe(false);
    const session = await plain.openSession();
    await expect(session.steerTurn({ text: "faster" })).rejects.toThrow("cannot steer");
    expect(plain.steered).toEqual([]);
  });

  it.each(["start", "steer", "approval"] as const)(
    "#2531: refuses a scripted %s after leaving",
    async (action) => {
      const agent = new ScriptedAgent({
        turns: [[{ type: "ask", id: "gate", kind: "approval", prompt: "Open?" }]],
        capabilities: { canSteer: true },
      });
      let left = false;
      const session = await agent.openSession({
        cwd: "/work",
        instructions: "",
        env: {},
        beforeActing: () => {
          if (left) throw new Error("Left");
        },
      });
      if (action !== "start") await session.startTurn(turn);
      left = true;
      const act = {
        start: () => session.startTurn(turn),
        steer: () => session.steerTurn({ text: "go" }),
        approval: () => session.respond({ requestId: "gate", answer: { optionId: "accept" } }),
      };
      await expect(act[action]()).rejects.toThrow("Left");
      expect(agent.prompts).toEqual(action === "start" ? [] : ["hello"]);
      expect(agent.steered).toEqual([]);
      await session.close();
    },
  );

  it("waits at a heed step for a steer, then says it in the same turn", async () => {
    const { agent, session, events } = await open([
      [
        { type: "say", pieces: ["Listening."] },
        { type: "heed", saying: "Steered: " },
      ],
    ]);
    await session.startTurn(turn);
    await settled();
    // Waiting: the turn has not ended.
    expect(events.at(-1)).toEqual({
      type: "message",
      turnId: "t1",
      id: "t1:message:1",
      text: "Listening.",
      streaming: false,
    });

    await session.steerTurn({ text: "Only the north bed." });
    await settled();
    expect(agent.steered).toEqual(["Only the north bed."]);
    expect(said(events)).toEqual([
      ["t1", "Listening."],
      ["t1", "Steered: Only the north bed."],
    ]);
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "finished" });
  });

  it("keeps a steer taken while an approval waits, leaves the approval open, and heeds it after the answer", async () => {
    const { agent, session, events } = await open([
      [
        { type: "ask", id: "gate", kind: "approval", prompt: "Open the gate?" },
        { type: "say", pieces: ["The gate is open."] },
        { type: "heed", saying: "Steered: " },
      ],
    ]);
    await session.startTurn(turn);
    await session.steerTurn({ text: "Close it after." });
    await settled();
    expect(agent.steered).toEqual(["Close it after."]);
    // The steer answered nothing: the approval is still the last word, open.
    expect(events.at(-1)).toMatchObject({ type: "request", id: "gate", status: "open" });

    await session.respond({ requestId: "gate", answer: { optionId: "accept" } });
    await settled();
    expect(said(events)).toEqual([
      ["t1", "The gate is open."],
      ["t1", "Steered: Close it after."],
    ]);
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "finished" });
  });

  it("heeds each steer in the order it came, one a step", async () => {
    const heed = { type: "heed", saying: "Heard: " } as const;
    const { session, events } = await open([[heed, heed]]);
    await session.startTurn(turn);
    await session.steerTurn({ text: "first" });
    await session.steerTurn({ text: "second" });
    await settled();
    expect(said(events)).toEqual([
      ["t1", "Heard: first"],
      ["t1", "Heard: second"],
    ]);
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "finished" });
  });

  it("refuses a steer with no turn running", async () => {
    const { agent, session } = await open([[{ type: "say", pieces: ["Done."] }]]);
    await expect(session.steerTurn({ text: "too soon" })).rejects.toThrow("no turn is running");
    await session.startTurn(turn);
    await settled();
    await expect(session.steerTurn({ text: "too late" })).rejects.toThrow("no turn is running");
    expect(agent.steered).toEqual([]);
  });

  it("stops while it waits for a steer, and says nothing more", async () => {
    const { session, events } = await open([[{ type: "heed", saying: "Steered: " }]]);
    await session.startTurn(turn);
    await session.interruptTurn();
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "stopped" });
    const count = events.length;
    await settled();
    expect(events).toHaveLength(count);
  });

  it("will not play a heed step on an agent that cannot steer", async () => {
    const { session, events } = await open([[{ type: "heed", saying: "Steered: " }]], false);
    await expect(session.startTurn(turn)).rejects.toThrow("needs an agent that can steer");
    expect(events.map((event) => event.type)).toEqual(["session"]);
  });
});
