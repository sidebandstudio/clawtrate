// Whether a turn's message reached the agent's program, as the engine says it live: a turn that
// failed after its message was given has it, one whose program never started doesn't. The turns
// here are made after the task opened, so the client knows them from events alone.
import type { ScriptStep } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "./engine.ts";

const FAIL: ScriptStep[] = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
];

/** A task's first message, whose turn fails; `start: false` makes the agent's program not start. */
async function failedTurn(start: boolean) {
  const { address, agent } = await engine([FAIL]);
  if (!start) {
    const open = agent.openSession.bind(agent);
    let refuse = true;
    agent.openSession = (input) => {
      if (!refuse) return open(input);
      refuse = false;
      return Promise.reject(new Error("The program didn't start."));
    };
  }
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await me.apply({ type: "openSession", key });
  const { messageId } = await me.apply({
    type: "sendMessage",
    key,
    text: "Look at the beds",
    mode: "auto",
    attachmentIds: [],
  });
  return until(me.client, () => {
    const found = me.client.record(key)?.turns.find((turn) => turn.messageId === messageId);
    return found?.status === "failed" && found;
  });
}

describe("a turn's message given to the agent, live on the engine", () => {
  it("is so for a turn that failed after its message was given", async () => {
    expect((await failedTurn(true)).handed).toBe(true);
  });

  it("is not so for a turn whose program never started", async () => {
    expect((await failedTurn(false)).handed).toBe(false);
  });
});
