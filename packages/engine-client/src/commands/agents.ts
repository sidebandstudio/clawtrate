// An agent's program on the engine's computer, from the first-run page: its maker's installer,
// and the program's own sign-in, started and stopped by the engine; from another computer, the
// sign-in by code. What each did reaches the page with the next shell.
import type { AgentInstallEnd, AgentSignInStart } from "@clawtrate/core";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** A sign-in's start, stop or code goes on the connection open now, or not at all (`call`'s `now`). */
const NOW = { now: true } as const;

export const AGENT_COMMANDS = {
  async installAgent({ agent }, { client }) {
    return (await client.call("agent.install", { agent })) as AgentInstallEnd;
  },
  // Away, for a person at another computer: what the answer holds goes to the screen alone. With a
  // stamp, a start, a stop or a code goes to that engine alone, and to another goes nothing. None
  // waits for a connection to come back: the page asks again itself.
  async signInAgent({ agent, away, stamp }, { client }) {
    if (stamp !== undefined) heldTo(client, stamp);
    const kind = away === true ? "agent.sign-in.away" : "agent.sign-in";
    return (await client.call(kind, { agent }, NOW)) as AgentSignInStart;
  },
  async stopAgentSignIn({ agent, away, stamp }, { client }) {
    if (stamp !== undefined) heldTo(client, stamp);
    const kind = away === true ? "agent.sign-in.away.stop" : "agent.sign-in.stop";
    await client.call(kind, { agent }, NOW);
  },
  // A call is never sent twice: the code goes in one frame, once.
  async sendAgentSignInCode({ agent, code, stamp }, { client }) {
    if (stamp !== undefined) heldTo(client, stamp);
    await client.call("agent.sign-in.code", { agent, code }, NOW);
  },
} satisfies Handlers;
