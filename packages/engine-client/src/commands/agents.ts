// An agent's program on the engine's computer, from the first-run page: its maker's installer,
// and the program's own sign-in, started and stopped by the engine. What each did reaches the
// page with the next shell; the answer says only how the call ended.
import type { AgentInstallEnd, AgentSignInStart } from "@clawtrate/core";
import type { Handlers } from "../session.ts";

export const AGENT_COMMANDS = {
  async installAgent({ agent }, { client }) {
    return (await client.call("agent.install", { agent })) as AgentInstallEnd;
  },
  async signInAgent({ agent }, { client }) {
    return (await client.call("agent.sign-in", { agent })) as AgentSignInStart;
  },
  async stopAgentSignIn({ agent }, { client }) {
    await client.call("agent.sign-in.stop", { agent });
  },
} satisfies Handlers;
