// What a bot can be made to ask about before each use (#4320): what `bot.update` takes into its
// `askFirst`, and what its row in the shell offers an app. Both go by `canAsk` here, which goes by
// what the turn runner holds (`asksHeld`), so an app is offered what the engine takes, and no more.
// How well what is on the list holds is `askStatus` here, by the same answers.
import {
  ASK_FIRST_TOOLS,
  type AgentCapabilities,
  type AskStatuses,
  type BotRules,
  askStatuses,
  asksHeld,
  heldByEngine,
  notAsked,
  RULES_ENFORCED,
  serverOf,
  TOOL_SERVER_NAME,
} from "@clawtrate/agents";
import { AGENT_NAMES, type BotAgent, type CanAsk } from "../wire/frames.ts";

/** The bot as it is, or as a `bot.update` would leave it. */
export interface AskingBot {
  readonly id: string;
  readonly agent: string;
  readonly worksOn?: string | null | undefined;
  readonly rules?: BotRules | null | undefined;
}

/** What an agent's adapter says it can do; undefined where nobody knows. */
type Says = Partial<AgentCapabilities> | undefined;

/** Where bots run, as the engine knows it now. */
export interface AskingWhere {
  /** What an agent's adapter on this computer says. */
  here(agent: string): Says;
  /**
   * What the bot's says on `worksOn`, the other computer it works on. Undefined for one that isn't
   * connected: its program is then asked as a turn opens.
   */
  there(worksOn: string, bot: AskingBot): Says;
  /** The engine's tools a session of the bot hasn't got, as a rule names them. */
  notGiven(bot: AskingBot, here: (agent: string) => Says): readonly string[];
}

/** Each call gives a fresh answer for any number of bots: an adapter here is asked once in it. */
export const canAsk = (where: AskingWhere) => (): ((bot: AskingBot) => CanAsk) => {
  const here = askedOnce(where.here);
  return (bot) => {
    const says = bot.worksOn == null ? here(bot.agent) : where.there(bot.worksOn, bot);
    const held = asksHeld(bot.agent, says);
    const missing = where.notGiven(bot, here);
    const without = held.includes("own")
      ? ASK_FIRST_TOOLS.filter((tool) => missing.includes(`mcp__${TOOL_SERVER_NAME}__${tool}`))
      : [...ASK_FIRST_TOOLS];
    const can = (connected: CanAsk["connected"]): CanAsk => ({
      ...(without.length > 0 && { without }),
      connected,
    });
    if (!asksHeld(bot.agent).includes("connected")) return can(false);
    // Its program can, and only the engine it works on is too old to have it ask.
    if (!held.includes("connected")) return can(bot.worksOn == null ? false : "needs-update-there");
    // Not looked at yet: a turn asks it as it opens.
    const asks = says?.asksEveryTime ?? "unknown";
    const connected = can(asks === "unknown" || asks);
    // The engine there asks about connected tools, but is from before commands and the web.
    return held.includes("shell") ? connected : { ...connected, shellAndWeb: "needs-update-there" };
  };
};

/**
 * How well each tool on a bot's `askFirst` holds where the bot works, as `canAsk` gives what can go
 * on it; undefined for a bot with none on it.
 */
export const askStatus = (where: Pick<AskingWhere, "here" | "there">) => () => {
  const here = askedOnce(where.here);
  return (bot: AskingBot & { readonly askFirst?: readonly string[] }): AskStatuses | undefined => {
    if (bot.askFirst === undefined || bot.askFirst.length === 0) return undefined;
    const says = bot.worksOn == null ? here(bot.agent) : where.there(bot.worksOn, bot);
    const held = asksHeld(bot.agent, says);
    // The engine asks about its own tools itself. The rest goes by the program's version.
    const asks = says?.asksEveryTime ?? "unknown";
    return askStatuses(bot.askFirst, bot.rules, RULES_ENFORCED[bot.agent] ?? [], (kind) =>
      !held.includes(kind)
        ? false
        : kind === "own"
          ? true
          : asks === "unknown"
            ? asks
            : asks === true,
    );
  };
};

/** `read`, which reads each agent once and gives that again. */
export function askedOnce<T>(read: (agent: string) => T): (agent: string) => T {
  const said = new Map<string, T>();
  return (agent) => {
    if (!said.has(agent)) said.set(agent, read(agent));
    return said.get(agent) as T;
  };
}

/** Why `added` can't go on the list of the bot `name`, as `can` has it; undefined if all of it can. */
export function askRefused(
  name: string,
  agent: BotAgent,
  added: readonly string[],
  can: CanAsk,
): string | undefined {
  const missing = added
    .flatMap((pattern) => (heldByEngine(pattern) ? (serverOf(pattern).tool ?? []) : []))
    .filter((tool) => can.without?.includes(tool));
  if (missing.length > 0) return `${name} isn't given ${missing.join(", ")}.`;
  const [cannot, why] =
    can.connected === true
      ? [notAsked(added, ["own", "connected"]), can.shellAndWeb ?? true]
      : [notAsked(added, ["own"]), can.connected];
  if (cannot.length === 0 || why === true) return undefined;
  const until = {
    "needs-update": ` until ${AGENT_NAMES[agent]} is updated`,
    "needs-update-there": " until Clawtrate is updated on the computer it works on",
  };
  return `${name} can't be held to ${cannot.join(", ")}${why === false ? "" : until[why]}.`;
}
