// What a subscription is called, in one place for the engine, the app and the phone. The engine's
// sentences and the Mac name its agent's program ("Codex · Work", `programNameOf`); the phone's own
// lists name the plan a person pays for ("Your ChatGPT plan · Work", `subscriptionNameOf`).
// Its own module, with no values from the wire, so a screen can name one without loading the engine's wire.

import type { BotAgent } from "./frames.ts";

/** Each agent's program as a person knows it: what a line in a task names it. */
export const AGENT_NAMES: Readonly<Record<BotAgent, string>> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  kiro: "Kiro",
  copilot: "GitHub Copilot",
};

/**
 * What the engine's sentences call a subscription, anywhere in one: its agent's program, then the
 * name a person gave it ("Codex · Work"); the program alone for the agent's own. No-break spaces,
 * so a sentence never breaks there.
 */
export const programNameOf = (agent: BotAgent, given: string | null): string =>
  given === null ? AGENT_NAMES[agent] : `${AGENT_NAMES[agent]}\u00a0·\u00a0${given}`;

/** The service a person pays for, by the agent that runs on it: what a plan is named after. */
export const PLAN_SERVICES: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "ChatGPT",
};

/** The plans' short names an agent reports, as a person reads them; any other is not shown. */
const PLAN_WORDS: Readonly<Record<string, string>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  max: "Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu",
};

/** The plan's name ("Max"), when it is one Clawtrate knows; null otherwise. */
export const planWordOf = (plan: string | null | undefined): string | null =>
  plan != null && Object.hasOwn(PLAN_WORDS, plan) ? PLAN_WORDS[plan]! : null;

/** What the agent's own is called beside another of its agent's, with no plan's name to go by. */
export const DEFAULT_NAME = "Default";

/** Only for comparing names. Keep the spelling and spacing the person chose. */
export const subscriptionNameKey = (name: string): string =>
  name.trim().replace(/\s+/gu, " ").normalize("NFC").toLowerCase();

/** What names one: its agent, the name the person gave it, and the plan its agent reported. */
export interface NamedSubscription {
  readonly id: string;
  readonly agent: string;
  /** Null for the agent's own, which has no name of its own. */
  readonly name: string | null;
  readonly plan: string | null | undefined;
}

/**
 * The part of a subscription's name after its plan's: the name the person gave it. The agent's own
 * alone has none (null); beside another of its agent's it is its reported plan ("Plus"), or
 * "Default" when it reported none, or when a named one has that name: never a guessed plan, and
 * never two alike.
 */
export function ownPart(one: NamedSubscription, all: readonly NamedSubscription[]): string | null {
  if (one.name !== null) return one.name;
  const others = all.filter((each) => each.agent === one.agent && each.id !== one.id);
  if (others.length === 0) return null;
  const plan = planWordOf(one.plan);
  // As the engine tells names apart: trimmed, whatever their case.
  const taken = others.some((each) => each.name?.trim().toLowerCase() === plan?.toLowerCase());
  return plan === null || taken ? DEFAULT_NAME : plan;
}

/**
 * Where a name stands: at the start of a sentence, in a list or as a title, or inside a sentence,
 * where "Your" is "your". A name the person gave is never changed.
 */
export type NamePlace = "start" | "inside";

/**
 * A subscription's one name for the place it stands in: "Your ChatGPT plan · Work", or "your
 * ChatGPT plan · Work" inside a sentence; `own` is `ownPart`'s. An agent with no plan of its own
 * name goes by its program's ("OpenCode · Work"). No-break spaces around the "·", so a sentence
 * never breaks a name there.
 */
export function subscriptionNameOf(agent: string, own: string | null, place: NamePlace): string {
  const plan = Object.hasOwn(PLAN_SERVICES, agent)
    ? `${place === "inside" ? "your" : "Your"} ${PLAN_SERVICES[agent]} plan`
    : Object.hasOwn(AGENT_NAMES, agent)
      ? AGENT_NAMES[agent as BotAgent]
      : agent;
  return own === null ? plan : `${plan}\u00a0·\u00a0${own}`;
}
