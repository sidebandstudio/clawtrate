// The Clawtrate tool that opens an agent's sign-in page, for its own subscription or a named one.
// It starts the sign-in the Sign in button of Settings › Providers starts, and nothing else:
// the person signs in on that page, and the tool waits until that has really ended. The bot is
// told how it ended and never anything the page or the program showed. Only the owner's own
// message lets it start.
import { z } from "zod";
import { signedInBy } from "../agents/installers.ts";
import type { SignInOutcome } from "../agents/setup.ts";
import { settingRefusal } from "../setting-refusal.ts";
import type { EngineRecord } from "../record.ts";
import { subscriptionName } from "../subscriptions/record.ts";
import type { StateView } from "../types.ts";
import { AGENT_NAMES, isOffered, type BotAgent } from "../wire/frames.ts";
import { agentRow, ownListed, refusedCopy, SUBSCRIPTION_REFUSALS } from "./subscriptions.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** Every sentence of this tool, `name` and `signIn` as `signInFor` gives them: none holds anything else. */
export const SIGN_IN_WORDS = {
  signedIn: (name: string) => `${name} is signed in.`,
  already: (name: string) => `${name} was already signed in.`,
  stopped: (signIn: string) => `The ${signIn} was stopped.`,
  notFinished: (signIn: string) => `The ${signIn} ended before it was finished.`,
  timedOut: (signIn: string) => `The ${signIn} ran out of time.`,
  couldNotStart: (signIn: string) => `The ${signIn} couldn't start.`,
  notHere: (name: string) => `${name} isn't on the bot's computer.`,
  needsCode: "This sign-in needs a code that only the person can enter.",
  /** The person ended one in this turn: it doesn't open again until they ask in a new one. */
  endedThisTurn: (signIn: string) => `The ${signIn} ended and can't reopen during this run.`,
  notTheOwner: "A bot can open a sign-in page only when the owner asks from the bot's computer.",
  personOnly: (name: string) => `Only the person can sign in to ${name} on the bot's computer.`,
  /** The approval card of a bot that asks before changes: a named one's says which it is for. */
  card: (program: string, name = program) =>
    `Open ${name === program ? `${program}'s sign-in page` : `the sign-in page for ${name}`} on the bot's computer`,
  noAgent: "That agent isn't listed. Call list_subscriptions for the ids.",
  notSetUp: "Clawtrate can't start this sign-in.",
} as const;

/**
 * The subscription a call for `agent` signs in, by its id, and what the card and the words call it
 * and its sign-in: the agent's own by its `program` ("Codex", "Codex sign-in") without
 * `subscription` or with the agent's id; else the named one of that agent with that id ("Codex ·
 * Work"). Undefined when the record has no such named one of `agent`.
 */
export function signInFor(
  state: StateView,
  agent: BotAgent,
  subscription?: unknown,
): { subscription: string; program: string; name: string; signIn: string } | undefined {
  const program = AGENT_NAMES[agent];
  if (subscription === undefined || subscription === agent)
    return { subscription: agent, program, name: program, signIn: `${program} sign-in` };
  if (typeof subscription !== "string") return undefined;
  const named = state.subscription(subscription);
  if (named === undefined || named.agent !== agent || named.isDefault) return undefined;
  const name = subscriptionName(named);
  return { subscription: named.id, program, name, signIn: `sign-in for ${name}` };
}

/** What a turn has left of a subscription's sign-in, which holds until the turn ends. */
export type TurnSignIn =
  /** Its line is in the task. */
  | "said"
  /** Stopped, closed or out of time: it doesn't open again. */
  | "ended"
  /** Asked for by someone else's words: refused whatever joins or leaves the turn after. */
  | "refused";

/**
 * Each running turn's `TurnSignIn`s, by the turn's id, kept by the engine's tool endpoint and not
 * by a session: a turn that goes on in another session keeps them. They go when the turn ends.
 */
export function createTurnSignIns(record: EngineRecord) {
  const turns = new Map<string, Map<string, TurnSignIn>>();
  const running = (turnId: string) =>
    record.view((state) => state.turn(turnId))?.status === "running";
  const stop = record.subscribe(({ kind }) => {
    if (kind !== "turn.ended" && kind !== "task.deleted") return;
    for (const turnId of turns.keys()) if (!running(turnId)) turns.delete(turnId);
  });
  return {
    of(turnId: string): Map<string, TurnSignIn> {
      const kept = turns.get(turnId) ?? new Map<string, TurnSignIn>();
      // A call can end after its turn did: nothing would let go of what it left.
      if (running(turnId)) turns.set(turnId, kept);
      return kept;
    },
    /** How many turns are held. */
    get size() {
      return turns.size;
    },
    close() {
      stop();
      turns.clear();
    },
  };
}

/**
 * Why a call can't open `agent`'s sign-in now, or undefined when it may. The tool asks it before
 * its card and again as it runs. While the turn runs it gives the same refusal again: it follows
 * from the agent or the engine alone, or the turn keeps it (`TurnSignIn`).
 */
function signInRefusal(
  agent: string,
  wanted: string | undefined,
  context: ToolContext,
  keep = true,
): string | undefined {
  const { programs, turnId } = context;
  if (programs === undefined) return SUBSCRIPTION_REFUSALS.noPrograms;
  if (!isOffered(agent)) return SIGN_IN_WORDS.noAgent;
  const target = context.record.view((s) => signInFor(s, agent, wanted));
  // Said only while it holds: one added later in the turn is there to sign in.
  if (target === undefined) return SUBSCRIPTION_REFUSALS.noSubscription;
  const turn = turnId === undefined ? undefined : context.record.view((s) => s.turn(turnId));
  if (turn?.status !== "running") return SIGN_IN_WORDS.notTheOwner;
  const { subscription, name, signIn } = target;
  if (turn.stopRequested) return SIGN_IN_WORDS.stopped(signIn);
  const signIns = context.signInsOf(turn.id);
  const kept = signIns.get(subscription);
  if (kept === "ended") return SIGN_IN_WORDS.endedThisTurn(signIn);
  if (kept === "refused" || context.ownerOnly?.(turn.id) !== true) {
    if (keep) signIns.set(subscription, "refused");
    return SIGN_IN_WORDS.notTheOwner;
  }
  if (signedInBy(agent) === "person") return SIGN_IN_WORDS.personOnly(name);
  if (signedInBy(agent) === "code") return SIGN_IN_WORDS.needsCode;
  return undefined;
}

/**
 * Whether `sign_in_agent` may open the sign-in of `agent`'s subscription `wanted` in this call's
 * turn now, as its own check says, keeping nothing for the turn: another tool's answer says so.
 */
export const signInOpens = (agent: string, wanted: string, context: ToolContext): boolean =>
  signInRefusal(agent, wanted, context, false) === undefined;

/** The failed result of a sign-in of `program`, called `signIn`, that ended `outcome`. */
const FAILED: Readonly<
  Record<
    Exclude<SignInOutcome, "signed-in" | "already">,
    (signIn: string, program: string) => string
  >
> = {
  stopped: SIGN_IN_WORDS.stopped,
  "not-finished": SIGN_IN_WORDS.notFinished,
  "timed-out": SIGN_IN_WORDS.timedOut,
  "could-not-start": SIGN_IN_WORDS.couldNotStart,
  "not-found": (_signIn, program) => SIGN_IN_WORDS.notHere(program),
  "needs-code": () => SIGN_IN_WORDS.needsCode,
  "not-supported": () => SIGN_IN_WORDS.notSetUp,
};

/** The ends after which the page doesn't open again in the same turn. */
const ENDED: readonly SignInOutcome[] = ["stopped", "not-finished", "timed-out"];

/** Before a card and again when the call runs. Only a subscription we found gets a link. */
function checkSignIn(
  agent: string,
  wanted: string | undefined,
  context: ToolContext,
): string | undefined {
  const reason = signInRefusal(agent, wanted, context);
  if (reason === undefined || !context.programs || !isOffered(agent)) return reason;
  const target = context.record.view((state) => signInFor(state, agent, wanted));
  if (!target) return reason;
  return refuse(
    settingRefusal(
      reason,
      target.subscription === agent
        ? { place: "agent", id: agent }
        : { place: "subscription", id: target.subscription },
    ),
  );
}

export const signInAgent = defineTool({
  name: "sign_in_agent",
  description:
    "Opens an agent's sign-in page on the bot's computer and waits until the person has " +
    "finished there. It signs in " +
    "the agent's own subscription, or with subscription a named one of that agent. Call it only " +
    "when the person asks to sign in or agrees to, or when add_subscription or set_bot_model says " +
    "to open it. The person signs in on that page: never ask " +
    "for a password, a code or a key in the chat. Returns whether that subscription is signed " +
    "in, or why not. Once it ended without a sign-in, don't call it again in the same turn.",
  input: {
    agent: z.string().describe("The agent's id, from list_subscriptions, such as claude or codex."),
    subscription: z
      .string()
      .optional()
      .describe(
        "A named subscription's id, from list_subscriptions. Leave it out for the agent's own.",
      ),
  },
  // The subscription's name as Clawtrate has it, so the card says whose sign-in it is from its start.
  title: ({ agent, subscription }, record) =>
    isOffered(agent) ? record.view((s) => signInFor(s, agent, subscription))?.name : undefined,
  refusal: ({ agent, subscription }, context) => checkSignIn(agent, subscription, context),
  async run({ agent, subscription: wanted }, context) {
    const refused = checkSignIn(agent, wanted, context);
    if (refused !== undefined) return refuse(refused);
    const { programs, turnId } = context;
    const target = isOffered(agent)
      ? context.record.view((s) => signInFor(s, agent, wanted))
      : undefined;
    // Refused above without any of these.
    if (programs === undefined || turnId === undefined || target === undefined)
      return refuse(SIGN_IN_WORDS.notSetUp);
    const { subscription, program, name, signIn } = target;
    // A Stop of the turn, its end, or the call given up reaches the sign-in itself.
    const over = new AbortController();
    void context
      .nextEvent(
        ({ kind, taskId, payload }) =>
          (kind === "task.deleted" && taskId === context.taskId) ||
          ((kind === "turn.stopping" || kind === "turn.ended") && payload.turnId === turnId),
      )
      .then(() => over.abort());
    const outcome = await programs.signInUntilEnded(subscription, over.signal);
    // Another of the agent's subscriptions is signing in: none started, and it may once that ends.
    if (typeof outcome === "object") {
      const moved = context.record.view((state) => state.subscription(subscription)?.homeChanged);
      return refuse(
        moved
          ? settingRefusal(outcome.line, { place: "confirm-folder", id: subscription })
          : outcome.line,
      );
    }
    const signIns = context.signInsOf(turnId);
    if (ENDED.includes(outcome)) signIns.set(subscription, "ended");
    // Named again: the person may have renamed it while its page was open.
    const called = context.record.view((state) => {
      const found = state.subscription(subscription);
      return found === undefined ? name : subscriptionName(found);
    });
    if (outcome === "already") return SIGN_IN_WORDS.already(called);
    if (outcome !== "signed-in")
      return refuse(
        settingRefusal(
          outcome === "not-found" && agentRow(programs, agent as BotAgent)?.launcherRefused
            ? `${refusedCopy(agent as BotAgent)}.`
            : FAILED[outcome](signIn, program),
          outcome === "not-found" || subscription === agent
            ? { place: "agent", id: agent }
            : { place: "subscription", id: subscription },
        ),
      );
    context.checks?.repaired(context, (bot) => bot.subscription === subscription);
    // Only a look of the engine's own that found it signed in gets here: the task says so, once.
    if (signIns.get(subscription) !== "said") {
      signIns.set(subscription, "said");
      // The models its own look listed: the agent's for its own, a named one's for that one.
      const kept = context.record.view((state) => state.subscription(subscription));
      const listed = kept === undefined ? null : ownListed(context, programs, kept);
      context.commit("subscription.checked", {
        taskId: context.taskId,
        subscriptionId: subscription,
        check: "signed-in",
        models: listed?.length ?? 0,
      });
    }
    return SIGN_IN_WORDS.signedIn(called);
  },
});
