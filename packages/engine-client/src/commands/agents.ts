// An agent's program on the engine's computer, from the first-run page: its maker's installer,
// and the program's own sign-in, started and stopped by the engine; from another computer, the
// sign-in by code. What each did reaches the page with the next shell.
import type { AgentInstallEnd, AgentSignInStart } from "@clawtrate/core";
import type { Handlers } from "../session.ts";

export const AGENT_COMMANDS = {
  async installAgent({ agent }, { client }) {
    return (await client.call("agent.install", { agent })) as AgentInstallEnd;
  },
  // Away, for a person at another computer: what the answer holds goes to the screen alone.
  async signInAgent({ agent, away }, { client }) {
    const kind = away === true ? "agent.sign-in.away" : "agent.sign-in";
    return (await client.call(kind, { agent })) as AgentSignInStart;
  },
  async stopAgentSignIn({ agent, away }, { client }) {
    await client.call(away === true ? "agent.sign-in.away.stop" : "agent.sign-in.stop", { agent });
  },
  // A call is never sent twice: the code goes in one frame, once.
  async sendAgentSignInCode({ agent, code }, { client }) {
    await client.call("agent.sign-in.code", { agent, code });
  },
} satisfies Handlers;
