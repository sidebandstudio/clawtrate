// Whether the new bots of one bringing over ask before changes: New bot's choice, in New bot's
// words, once for all of them. Bots already here have no part in it.
import type {
  ClawtrateState,
  EngineAgentKind,
  ImportBotPreview,
  ReviewedStart,
} from "@clawtrate/core";
import { featureUpdate } from "../feature-update.tsx";
import { asksNotYetFact } from "../bots/asks-not-yet.ts";
import { AskFirstChoice } from "../bots/AskFirstChoice.tsx";
import { DECIDES_WORDS, decidesItself } from "../bots/decides-itself.ts";
import { DecidesItselfRow } from "../bots/DecidesItself.tsx";
import { ROUTINE_WAITS } from "../bots/rule-words.ts";
import { cantAskLine, NEW_BOT_ASKS, worksFreeLine } from "../bots/words.ts";
import { agentWord } from "../bots/works-on-words.ts";
import type { BringRun } from "./run.ts";
import { BRING_WORDS } from "./words.ts";

type Asks = ReviewedStart["permissions"];
export type AskChoice = { value: Asks; limited: Set<string> };
export const hasLimits = (bot: ImportBotPreview) => !bot.before && !!bot.limits?.length;

/** Full access only covers the limited bots selected when the person chose it. */
export const choiceOf = (value: Asks, bots: ImportBotPreview[]): AskChoice => ({
  value,
  limited: new Set(bots.filter(hasLimits).map((bot) => bot.source)),
});
type State = Pick<ClawtrateState, "accounts" | "engineAgents" | "reviewsStarts">;
/** A new bot that goes over, on the agent it is to start on. */
type NewOne = { bot: ImportBotPreview; agent: EngineAgentKind };

/** What a run's bots were sent with, for the same bots chosen again. */
export function asksOf(run: BringRun | null): AskChoice | undefined {
  if (!run) return undefined;
  const asks = run.bots.some(({ starts }) => starts?.permissions === "ask");
  return choiceOf(asks ? "ask" : NEW_BOT_ASKS, run.bots);
}

/** How the choice stands for `bots`: which agents decide it themselves, and what of it can't be. */
export function askingOf(
  bots: readonly NewOne[],
  state: State | null,
  choice: AskChoice | undefined,
  where: string,
) {
  const limited = bots.filter(({ bot }) => hasLimits(bot));
  const automatic =
    choice?.value !== "ask" && limited.some(({ bot }) => !choice?.limited.has(bot.source));
  const asks: Asks = automatic ? "ask" : (choice?.value ?? NEW_BOT_ASKS);
  const agents = [...new Set(bots.map((bot) => bot.agent))];
  const decides = agents.filter((agent) => decidesItself(state?.engineAgents, agent));
  const held = bots.filter((bot) => !decides.includes(bot.agent));
  // Never silently send a limited bot as "full" when its agent decides for itself.
  const unheld = limited.some((bot) => decides.includes(bot.agent));
  // An engine from before takes no choice: every bot it brings over works without asking.
  const tooOld = held.length > 0 && state !== null && state.reviewsStarts !== true;
  const account = (agent: string) =>
    state?.accounts.accounts.find((each) => each.provider === agent) ?? null;
  const notYet = held.filter((bot) => account(bot.agent)?.asksNotYet === true);
  const cant = held.flatMap(({ agent }) => {
    const on = held.filter((bot) => bot.agent === agent);
    return cantAskLine(account(agent), where, on.length > 1 ? "these bots" : on[0]!.bot.name) ?? [];
  })[0];
  const why = tooOld ? featureUpdate("import", where).line : (cant ?? null);
  const off = unheld || tooOld || (held.length > 0 && notYet.length === held.length);
  const reason =
    automatic && !off
      ? BRING_WORDS.chosenFor(
          limited.map(({ bot }) => bot.name),
          limited.some(({ bot }) => bot.limits?.every((kind) => kind === "included")),
        )
      : null;
  return {
    asks,
    tooOld,
    showChoice: held.length > 0 || unheld,
    decides,
    off,
    /** Asking was chosen, and can't be for one of them: the press waits. */
    waits: asks === "ask" && (unheld || why !== null),
    why:
      asks === "ask" || tooOld
        ? [reason, why].filter(Boolean).join(" ") || null
        : notYet.length > 0
          ? asksNotYetFact(agentWord(notYet[0]!.agent))
          : null,
    routines: asks === "ask" && !off && why === null && held.some(({ bot }) => bot.schedules > 0),
    free:
      asks === "full" && held.length > 0
        ? worksFreeLine(
            where,
            held.map(({ bot }) => bot.name),
          )
        : null,
  };
}

export function BringAsks({
  asking,
  onAsks,
}: {
  asking: ReturnType<typeof askingOf>;
  onAsks: (asks: Asks) => void;
}) {
  const { decides, asks, off, why, routines } = asking;
  if (!asking.showChoice)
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
