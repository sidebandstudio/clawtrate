// An agent's program on the engine's computer, from the first-run page: its maker's installer,
// and the program's own sign-in, started and stopped by the engine; from another computer, the
// sign-in by code; each for a named subscription too. What each did reaches the page with the next
// shell.
import {
  CHANGED_WHILE_CHOOSING,
  CONNECTION_CHANGED,
  gatewayStamp,
  randomId,
  sameStamp,
  type AgentInstallEnd,
  type AgentSignInStart,
  type GatewayStamp,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { ACCOUNT_GONE, heldTo, heldToHello } from "./bots.ts";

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

// A viewer's reference never goes to the engine. The client chooses the attempt before
// dispatch, so it can stop just that start even if the answer carrying its code is lost.
type Away = {
  agent: string;
  profileId: string | undefined;
  target: ReturnType<typeof signInOf>;
  ref: string | undefined;
  signal: AbortSignal;
  stamp: GatewayStamp;
  attempt: string | undefined;
  cancel?: () => Promise<void> | void;
  stopping?: Promise<void>;
  retry?: true;
  leave(): void;
};
const awaySignIns = new WeakMap<EngineClient, Set<Away>>();

function forget(client: EngineClient, page: Away) {
  awaySignIns.get(client)?.delete(page);
  page.signal.removeEventListener("abort", page.leave);
}

export function forgetSignIns(client: EngineClient) {
  for (const page of awaySignIns.get(client) ?? []) forget(client, page);
}

// Once per welcome, before a press on the new connection can start another sign-in.
export function finishSignInStops(client: EngineClient) {
  const { connection } = client.state;
  for (const page of awaySignIns.get(client) ?? []) {
    if (
      !page.attempt ||
      !connection.signInAttempts ||
      !connection.canManage ||
      page.stamp.gatewayId !== connection.gatewayId
    ) {
      forget(client, page);
      continue;
    }
    // The host can dial a new port for the same engine with the same credential.
    page.stamp = gatewayStamp(connection);
    if (page.retry) {
      delete page.retry;
      delete page.stopping;
      page.leave();
    }
  }
}

function stopAway(client: EngineClient, page: Away): Promise<void> | void {
  if (page.cancel) return page.cancel();
  if (page.stopping) return page.stopping;
  const { connection } = client.state;
  const { attempt } = page;
  // An engine without attempts is stopped by agent or subscription, on this connection alone: the
  // next welcome forgets the page. There a paired device can stop only its own sign-in.
  if (!attempt) {
    page.stopping = client
      .call("agent.sign-in.away.stop", page.target)
      .then(() => {})
      .finally(() => forget(client, page));
    return page.stopping;
  }
  if (!client.sendsNow()) {
    page.retry = true;
    return Promise.reject(new Error(NOT_CONNECTED));
  }
  if (!sameStamp(page.stamp, connection) || !connection.canManage) return forget(client, page);
  page.stopping = client.call("agent.sign-in.away.stop", { attempt }).then(
    () => forget(client, page),
    (error: unknown) => {
      if (error instanceof OutcomeUnknownError || !client.sendsNow()) page.retry = true;
      else forget(client, page);
      throw error;
    },
  );
  return page.stopping;
}

export const AGENT_COMMANDS = {
  async installAgent({ agent, stamp }, { client }) {
    if (stamp !== undefined) heldToHello(client, stamp, CONNECTION_CHANGED);
    return (await client.call("agent.install", { agent })) as AgentInstallEnd;
  },
  async updateAgent({ agent, stamp }, { client }) {
    if (stamp !== undefined) heldToHello(client, stamp, CONNECTION_CHANGED);
    return (await client.call("agent.update", { agent })) as AgentInstallEnd;
  },
  // Then its list as it is now: one read right after an install can still have models that are gone.
  async useFreeModels({ stamp }, { client }) {
    if (stamp) heldTo(client, stamp);
    await client.command("settings.set", { freeModels: true });
    await client.call("agents.look", { fresh: true });
  },
  async resetFreeModels({ stamp }, { client }) {
    heldTo(client, stamp);
    if (client.state.freeModelChoice === "legacy")
      throw new Error("Update Clawtrate on the bot's computer to change this choice.");
    if (client.state.freeModelChoice === "chosen")
      await client.command("settings.set", { resetFreeModels: true });
  },
  // Away, for a person at another computer: what the answer holds goes to the screen alone.
  async signInAgent({ agent, away, profileId, account, ref, attempt: own }, { client, signal }) {
    const target = signInOf(client, agent, profileId);
    const chosen = account === undefined ? {} : { account };
    if (!away)
      return (await client.call("agent.sign-in", {
        ...target,
        ...chosen,
        ...(own !== undefined && { attempt: own }),
      })) as AgentSignInStart;
    const { connection } = client.state;
    if (!client.sendsNow() || signal.aborted) throw new Error(NOT_CONNECTED);
    let pages = awaySignIns.get(client);
    if (!pages) awaySignIns.set(client, (pages = new Set()));
    const attempt = connection.signInAttempts ? randomId() : undefined;
    const page: Away = {
      agent,
      profileId,
      target,
      ref,
      signal,
      stamp: gatewayStamp(connection),
      attempt,
      leave: () => {
        void stopAway(client, page)?.catch(() => {});
      },
    };
    // The engine allows one sign-in per agent across all subscriptions and windows.
    const before = [...pages].filter(
      (other) => other.agent === agent && sameStamp(other.stamp, connection),
    );
    pages.add(page);
    signal.addEventListener("abort", page.leave);
    try {
      const stops = before.flatMap((other) => other.stopping ?? []);
      if (stops.length) {
        const cancelled = new Promise<never>((_, reject) => {
          page.cancel = () => {
            forget(client, page);
            reject(new Error(CHANGED_WHILE_CHOOSING));
          };
        });
        await Promise.race([Promise.all(stops), cancelled]);
        delete page.cancel;
        if (!pages.has(page)) throw new Error(CHANGED_WHILE_CHOOSING);
        heldToHello(client, connection);
      }
      const start = client.call("agent.sign-in.away", {
        ...target,
        ...chosen,
        ...(attempt && { attempt }),
      });
      // The stop goes at once, ahead of any other device's replacement, so a late answer never
      // sends one. While an earlier sign-in of this client may run, this start is likely refused
      // and a stop would end that one: then only a start that answers started is stopped.
      if (!attempt)
        page.cancel = () => {
          delete page.cancel;
          if (!before.some((other) => pages.has(other) && !other.stopping))
            return stopAway(client, page);
          page.stopping = start
            .then(
              (answer) =>
                (answer as AgentSignInStart).result === "started"
                  ? client.call("agent.sign-in.away.stop", target)
                  : undefined,
              () => {},
            )
            .then(() => {})
            .finally(() => forget(client, page));
          return page.stopping;
        };
      const answer = (await start) as AgentSignInStart;
      delete page.cancel;
      // A legacy stop forgets its page once it settles: a press until then waits for it.
      if (!attempt && page.stopping) return answer;
      if (answer.result !== "started") forget(client, page);
      else if (pages.has(page)) {
        for (const old of before) if (!old.stopping) forget(client, old);
      }
      return answer;
    } catch (error) {
      if (!page.cancel && attempt && error instanceof OutcomeUnknownError && pages.has(page))
        page.leave();
      else if (!page.stopping) forget(client, page);
      throw error;
    }
  },
  async stopAgentSignIn({ agent, away, profileId, ref, attempt }, { client, signal }) {
    if (!away) {
      // By its mark alone: an older engine, or another computer's, then stops nothing.
      await client.call(
        "agent.sign-in.stop",
        attempt === undefined ? signInOf(client, agent, profileId) : { attempt },
      );
      return;
    }
    const page = [...(awaySignIns.get(client) ?? [])].findLast(
      (each) =>
        each.signal === signal &&
        each.agent === agent &&
        each.profileId === profileId &&
        each.ref === ref,
    );
    if (page) await stopAway(client, page);
  },
  // A call is never sent twice: the code goes in one frame, once.
  async sendAgentSignInCode({ agent, code, attempt, profileId }, { client }) {
    await client.call("agent.sign-in.code", {
      ...signInOf(client, agent, profileId),
      code,
      ...(attempt !== undefined && { attempt }),
    });
  },
} satisfies Handlers;
