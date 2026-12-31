import {
  STARTER_BOTS,
  type GatewayStamp,
  type ReviewedStart,
  type StarterBot,
  type StarterBotId,
} from "@clawtrate/core";

export const STARTERS_HEADING = "Add starter bots too";

/** The ticked starters with `id` ticked or not, always in the order they are listed. */
export function withStarter(
  ticked: readonly StarterBotId[],
  id: StarterBotId,
  on: boolean,
): StarterBotId[] {
  return STARTER_BOTS.flatMap((starter) =>
    (starter.id === id ? on : ticked.includes(starter.id)) ? [starter.id] : [],
  );
}

/** Under the first bot's name, while a ticked starter bot has the same one: only one could be made. */
export const starterNamed = (name: string) =>
  `The starter bot you ticked is called ${name} too. Choose another name, or untick it.`;

/** The account and model the first bot was made and checked with, and where. */
export type StarterUse = {
  account: string;
  provider: string;
  model: string;
  effort: string | null;
  /** Whether they ask before changes, as the first bot was made. Left out, the engine's own: ask. */
  permissions?: "full" | "ask";
  /** All of it as the first bot's press showed it, which the engine holds each of them to. */
  reviewed?: ReviewedStart | undefined;
  stamp: GatewayStamp;
};

export function starterCommand(starter: StarterBot, use: StarterUse, avatar: string | null) {
  const { reviewed, ...on } = use;
  const bot = { type: "createBot" as const, name: starter.name, job: starter.job, avatar, ...on };
  return reviewed === undefined ? bot : { ...bot, reviewed };
}
