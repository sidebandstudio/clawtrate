// An agent's program on the engine's computer, from the first-run page: its maker's installer,
// and the program's own sign-in, started and stopped by the engine; from another computer, the
// sign-in by code; each for a named subscription too. What each did reaches the page with the next
// shell.
import type { AgentInstallEnd, AgentSignInStart } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";
import { ACCOUNT_GONE } from "./bots.ts";

/**
 * Whose sign-in a command is of: the agent's own, or the named subscription its account names, by
 * the subscription's id as last folded.
 */
function signInOf(client: EngineClient, agent: string, profileId: string | undefined) {
  if (profileId === undefined) return { agent };
  const found = client.state.accounts.accounts.find((each) => each.id === profileId);
  if (found === undefined) throw new Error(ACCOUNT_GONE);
  return { subscription: profileId.slice(found.provider.length + 1) };
}

export const AGENT_COMMANDS = {
  async installAgent({ agent }, { client }) {
    return (await client.call("agent.install", { agent })) as AgentInstallEnd;
  },
  async updateAgent({ agent }, { client }) {
    return (await client.call("agent.update", { agent })) as AgentInstallEnd;
  },
  // Then its list as it is now: one read right after an install can still have models that are gone.
  async useFreeModels(_command, { client }) {
    await client.command("settings.set", { freeModels: true });
    await client.call("agents.look", { fresh: true });
  },
  // Away, for a person at another computer: what the answer holds goes to the screen alone.
  async signInAgent({ agent, away, profileId, account }, { client }) {
    const kind = away === true ? "agent.sign-in.away" : "agent.sign-in";
    return (await client.call(kind, {
      ...signInOf(client, agent, profileId),
      ...(account === undefined ? {} : { account }),
    })) as AgentSignInStart;
  },
  async stopAgentSignIn({ agent, away, profileId }, { client }) {
    await client.call(
      away === true ? "agent.sign-in.away.stop" : "agent.sign-in.stop",
      signInOf(client, agent, profileId),
    );
  },
  // A call is never sent twice: the code goes in one frame, once.
  async sendAgentSignInCode({ agent, code, profileId }, { client }) {
    await client.call("agent.sign-in.code", { ...signInOf(client, agent, profileId), code });
  },
} satisfies Handlers;
