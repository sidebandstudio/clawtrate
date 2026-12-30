// Whether the new bots of one bringing over ask before changes: New bot's choice, in New bot's
// words and with New bot's start, once for all of them. Bots already here have no part in it.
import type { ClawtrateState, EngineAgentKind, ReviewedStart } from "@clawtrate/core";
import { asksNotYetFact } from "../bots/asks-not-yet.ts";
import { AskFirstChoice } from "../bots/AskFirstChoice.tsx";
import { DECIDES_WORDS, decidesItself } from "../bots/decides-itself.ts";
import { DecidesItselfRow } from "../bots/DecidesItself.tsx";
import { ROUTINE_WAITS } from "../bots/rule-words.ts";
import { ASK_FIRST_LABEL, cantAskLine, NEW_BOT_ASKS, worksFreeLine } from "../bots/words.ts";
import { agentWord } from "../bots/works-on-words.ts";
import type { BringRun } from "./run.ts";

export type Asks = ReviewedStart["permissions"];
type State = Pick<ClawtrateState, "accounts" | "engineAgents" | "reviewsStarts">;
/** A new bot that goes over, on the agent it is to start on. */
type NewOne = { name: string; agent: EngineAgentKind; schedules: number };

/** What a run's bots were sent with, for the same bots chosen again. */
export const asksOf = (run: BringRun | null): Asks =>
  run?.bots.some(({ starts }) => starts?.permissions === "ask") ? "ask" : NEW_BOT_ASKS;

/** How the choice stands for `bots`: which agents decide it themselves, and what of it can't be. */
export function askingOf(bots: readonly NewOne[], state: State | null, asks: Asks, where: string) {
  const agents = [...new Set(bots.map((bot) => bot.agent))];
  const decides = agents.filter((agent) => decidesItself(state?.engineAgents, agent));
  const held = bots.filter((bot) => !decides.includes(bot.agent));
  // An engine from before takes no choice: every bot it brings over works without asking.
  const tooOld = held.length > 0 && state !== null && state.reviewsStarts !== true;
  const account = (agent: string) =>
    state?.accounts.accounts.find((each) => each.provider === agent) ?? null;
  const notYet = held.filter((bot) => account(bot.agent)?.asksNotYet === true);
  const cant = held.flatMap(({ agent }) => {
    const on = held.filter((bot) => bot.agent === agent);
    return cantAskLine(account(agent), where, on.length > 1 ? "these bots" : on[0]!.name) ?? [];
  })[0];
  const why = tooOld ? `Update Clawtrate on ${where} to use ${ASK_FIRST_LABEL}.` : (cant ?? null);
  return {
    decides,
    held,
    /** No bot of these can be held to it. */
    off: tooOld || (held.length > 0 && notYet.length === held.length),
    /** Asking was chosen, and can't be for one of them: the press waits. */
    waits: asks === "ask" && why !== null,
    why:
      asks === "ask" || tooOld
        ? why
        : notYet.length > 0
          ? asksNotYetFact(agentWord(notYet[0]!.agent))
          : null,
    routines: asks === "ask" && why === null && held.some((bot) => bot.schedules > 0),
    free:
      asks === "full" && held.length > 0
        ? worksFreeLine(
            where,
            held.map((bot) => bot.name),
          )
        : null,
  };
}

export function BringAsks({
  asking,
  asks,
  onAsks,
}: {
  asking: ReturnType<typeof askingOf>;
  asks: Asks;
  onAsks: (asks: Asks) => void;
}) {
  const { decides, held, off, why, routines } = asking;
  if (held.length === 0)
    return (
      <>
        {decides.map((agent) => (
          <DecidesItselfRow key={agent} agent={agent} />
        ))}
      </>
    );
  return (
    <>
      <AskFirstChoice value={asks} notYet={off} why={why} disabled={false} onChoose={onAsks} />
      {routines && (
        <p className="b-hint" data-testid="bring-routines-wait">
          {ROUTINE_WAITS}
        </p>
      )}
      {decides.map((agent) => (
        <p key={agent} className="b-hint" data-testid="bring-decides-itself">
          {DECIDES_WORDS.row(agentWord(agent))}
        </p>
      ))}
    </>
  );
}
