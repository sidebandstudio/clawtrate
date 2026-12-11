// Scripted agents, so no agent program runs: the only ones the web host's engine mode has, and the
// desktop's engine for any launch that isn't a person's own (`engineAgents`). Each turn plays the
// script its message picks, so the end-to-end specs choose what the bot does by what they send.

import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { AGENTS } from "@clawtrate/engine/wire";

/** Long enough that only Stop ends the turn. */
const WAIT_MS = 10 * 60_000;

/** The script a turn plays, by a word in its message. */
export function scriptFor(text: string): ScriptStep[] {
  if (/\bquestion\b/i.test(text))
    return [
      {
        type: "ask",
        id: "bed",
        kind: "question",
        prompt: "Which bed should I water?",
        options: [
          { id: "north", label: "North bed" },
          { id: "south", label: "South bed" },
        ],
      },
      { type: "say", pieces: ["Watered", " the bed you chose."] },
    ];
  if (/\bapproval\b/i.test(text))
    return [
      {
        type: "ask",
        id: "hose",
        kind: "approval",
        prompt: "Turn on the hose?",
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
      },
      { type: "say", pieces: ["The hose", " is on."] },
    ];
  if (/\bwait\b/i.test(text))
    return [
      { type: "say", pieces: ["Working on it."] },
      { type: "pause", ms: WAIT_MS },
    ];
  return [{ type: "say", pieces: ["Hello", " from", " the", " scripted", " bot."] }];
}

const clock = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
};

/** One scripted agent for each agent kind a bot can name. */
export function scriptedAgents(): Map<string, AgentAdapter> {
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      // The script agent reads its turns when each starts: this session's grows by one a turn.
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, clock }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(scriptFor(turn.text));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return new Map(AGENTS.map((kind) => [kind, adapter]));
}
