// The Clawtrate tool that opens an agent's own sign-in page. It starts the sign-in the Sign in
// button of Settings › Subscriptions starts, and nothing else: the person signs in on that page,
// and the tool waits until that has really ended. The bot is told how it ended and never anything
// the page or the program showed. Only the owner's own message lets it start.
import type { EngineToolRefusal } from "@clawtrate/agents";
import { z } from "zod";
import { signedInBy } from "../agents/installers.ts";
import type { SignInOutcome } from "../agents/setup.ts";
import type { EngineRecord } from "../record.ts";
import { AGENT_NAMES, isOffered, type BotAgent } from "../wire/frames.ts";
import { SUBSCRIPTION_REFUSALS } from "./subscriptions.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

/** Every sentence of this tool, `name` as `signInFor` gives it: none holds anything else. */
export const SIGN_IN_WORDS = {
  signedIn: (name: string) => `${name} is signed in.`,
  already: (name: string) => `${name} was already signed in.`,
  stopped: (name: string) => `The ${name} sign-in was stopped.`,
  notFinished: (name: string) => `The ${name} sign-in ended before it was finished.`,
  timedOut: (name: string) => `The ${name} sign-in ran out of time.`,
  couldNotStart: (name: string) => `The ${name} sign-in couldn't start.`,
  notHere: (name: string) => `${name} isn't on this computer.`,
  needsCode: "This sign-in needs a code. Use Settings › Subscriptions.",
  /** The person ended one in this turn: it doesn't open again until they ask in a new one. */
  endedThisTurn: (name: string) =>
    `The ${name} sign-in was already ended in this turn, so it can't open again now. ` +
    "The person can use Settings › Subscriptions.",
  notTheOwner:
    "A sign-in page opens only when the owner asks for it in Clawtrate on the computer this bot " +
    "runs on. Ask there, or use Settings › Subscriptions.",
  inTerminal: (name: string) =>
    `Only the person can sign in to ${name}, from Terminal on this computer.`,
  /** The approval card of a bot that asks before changes. */
  card: (name: string) => `Open ${name}'s sign-in page on this computer`,
  noAgent: "That agent isn't listed. Call list_subscriptions for the ids.",
  notSetUp: "This engine can't open a sign-in. Use Settings › Subscriptions.",
} as const;

/**
 * The subscription a call for `agent` signs in, by its id, and its name in the card and the words:
 * the agent's own, the only one this tool opens.
 */
export const signInFor = (agent: BotAgent): { subscription: string; name: string } => ({
  subscription: agent,
  name: AGENT_NAMES[agent],
});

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

/** A refusal that holds until the turn ends, whatever joins it: the call may run to be told it. */
const lasting = (refused: string): EngineToolRefusal => ({ refused, lasting: true });

/**
 * Why a call can't open `agent`'s sign-in now, or undefined when it may. The tool asks it before
 * its card and again as it runs. A refusal said to last is one this gives again for the rest of
 * the turn: it follows from the agent or the engine alone, or the turn keeps it (`TurnSignIn`).
 */
function signInRefusal(agent: string, context: ToolContext): EngineToolRefusal | undefined {
  const { programs, turnId } = context;
  if (programs === undefined) return lasting(SUBSCRIPTION_REFUSALS.noPrograms);
  if (!isOffered(agent)) return lasting(SIGN_IN_WORDS.noAgent);
  const turn = turnId === undefined ? undefined : context.record.view((s) => s.turn(turnId));
  if (turn?.status !== "running") return { refused: SIGN_IN_WORDS.notTheOwner };
  const { subscription, name } = signInFor(agent);
  if (turn.stopRequested) return { refused: SIGN_IN_WORDS.stopped(name) };
  const signIns = context.signInsOf(turn.id);
  const kept = signIns.get(subscription);
  if (kept === "ended") return lasting(SIGN_IN_WORDS.endedThisTurn(name));
  if (kept === "refused" || context.ownerOnly?.(turn.id) !== true) {
    signIns.set(subscription, "refused");
    return lasting(SIGN_IN_WORDS.notTheOwner);
  }
  if (signedInBy(agent) === "person") return lasting(SIGN_IN_WORDS.inTerminal(name));
  return undefined;
}

/** The failed result of a sign-in that ended `outcome`. */
const FAILED: Readonly<
  Record<Exclude<SignInOutcome, "signed-in" | "already">, (name: string) => string>
> = {
  stopped: SIGN_IN_WORDS.stopped,
  "not-finished": SIGN_IN_WORDS.notFinished,
  "timed-out": SIGN_IN_WORDS.timedOut,
  "could-not-start": SIGN_IN_WORDS.couldNotStart,
  "not-found": SIGN_IN_WORDS.notHere,
  "needs-code": () => SIGN_IN_WORDS.needsCode,
  "not-supported": () => SIGN_IN_WORDS.notSetUp,
};

/** The ends after which the page doesn't open again in the same turn. */
const ENDED: readonly SignInOutcome[] = ["stopped", "not-finished", "timed-out"];

export const signInAgent = defineTool({
  name: "sign_in_agent",
  description:
    "Opens an agent's own sign-in page on the computer this bot runs on, as Sign in in " +
    "Settings › Subscriptions does, and waits until the person has finished there. It signs in " +
    "the agent's own subscription only: the person signs in a named one from Settings › " +
    "Subscriptions. Call it only when the person asks to sign in or agrees to. The person signs " +
    "in on that page: never ask for a password, a code or a key in the chat. Returns whether the " +
    "agent is signed in, or why not. Once it ended without a sign-in, don't call it again in " +
    "the same turn.",
  input: {
    agent: z.string().describe("The agent's id, from list_subscriptions, such as claude or codex."),
  },
  // The agent's name as Clawtrate has it, so the card says whose sign-in it is from its start.
  title: ({ agent }) => (isOffered(agent) ? signInFor(agent).name : undefined),
  refusal: ({ agent }, context) => signInRefusal(agent, context),
  async run({ agent }, context) {
    const refused = signInRefusal(agent, context);
    if (refused !== undefined) return refuse(refused.refused);
    const { programs, turnId } = context;
    // Refused above without any of these.
    if (programs === undefined || turnId === undefined || !isOffered(agent))
      return refuse(SIGN_IN_WORDS.notSetUp);
    const { subscription, name } = signInFor(agent);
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
    if (typeof outcome === "object") return refuse(outcome.line);
    const signIns = context.signInsOf(turnId);
    if (ENDED.includes(outcome)) signIns.set(subscription, "ended");
    if (outcome === "already") return SIGN_IN_WORDS.already(name);
    if (outcome !== "signed-in") return refuse(FAILED[outcome](name));
    // Only a look of the engine's own that found it signed in gets here: the task says so, once.
    if (signIns.get(subscription) !== "said") {
      signIns.set(subscription, "said");
      const row = programs.list().find((each) => each.agent === agent);
      context.commit("subscription.checked", {
        taskId: context.taskId,
        subscriptionId: subscription,
        check: "signed-in",
        models: row?.modelsListed === true ? row.models.length : 0,
      });
    }
    return SIGN_IN_WORDS.signedIn(name);
  },
});
