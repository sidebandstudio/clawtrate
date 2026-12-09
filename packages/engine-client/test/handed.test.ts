// Whether a turn's message reached the agent's program, as the engine says it live: a turn that
// failed after its message was given has it, and its card is the ordinary failed one; one whose
// program never started doesn't, and its card is the one for a message that never ran, which
// removes it. The turns here are made after the task opened, so the client knows them from events
// alone.
import type { ScriptStep } from "@clawtrate/agents";
import type { Bot, ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { endingOf } from "../../ui/src/live.ts";
import { RunEnding } from "../../ui/src/LiveTurn.tsx";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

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
  const turn = await until(me.client, () => {
    const found = me.client.record(key)?.turns.find((each) => each.messageId === messageId);
    return found?.status === "failed" && found;
  });
  const run = me.client.state.transcripts[key]!.runs.find((each) => each.id === turn.id)!;
  return { me, key, turn, run };
}

/** The card the conversation draws under the run, from the client's state. */
function card(me: Peer, key: string, runId: string) {
  const { state } = me.client;
  const transcript = state.transcripts[key]!;
  const bridge = { getState: () => state, info: { readOnly: false } };
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridge as unknown as ClawtrateBridge,
      children: createElement(RunEnding, {
        run: transcript.runs.find((each) => each.id === runId)!,
        bot: { id: "ada", name: "Ada" } as Bot,
        transcript,
        taskKey: key,
      }),
    }),
  );
}

describe("a turn's message given to the agent, live on the engine", () => {
  it("is so for a turn that failed after its message was given: the ordinary failed card", async () => {
    const { me, key, turn, run } = await failedTurn(true);
    expect(turn.handed).toBe(true);
    expect(endingOf(run)?.kind).toBe("failed");
    expect(card(me, key, run.id)).not.toContain("data-not-run");
  });

  it("is not so for a turn whose program never started: the not-run card, which removes it", async () => {
    const { me, key, turn, run } = await failedTurn(false);
    expect(turn.handed).toBe(false);
    expect(endingOf(run)?.kind).toBe("not-run");
    const drawn = card(me, key, run.id);
    expect(drawn).toContain("data-not-run");
    expect(drawn).toContain("The gateway couldn&#x27;t run this message");
    expect(drawn).toContain(">Try again<");
    expect(drawn).toContain('aria-label="Dismiss this error"');
    // Its dismiss removes the message that never ran.
    await me.apply({ type: "dismissNotRun", key, runId: run.id, stamp: stamp(me.client) });
    await until(me.client, () => me.client.record(key)?.messages.length === 0);
  });
});
