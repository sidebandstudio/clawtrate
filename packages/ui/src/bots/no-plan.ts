// After a first message that the account a program is signed in with can't send for want of a paid
// plan: whether that is the case, and the other program that needs the fewest steps from here. No
// React and no DOM. What the program itself wrote of the failure is never read.
import type { Bot, ClawtrateState, EngineAgent, GatewayAccount, Run } from "@clawtrate/core";
import { carryOnElsewhere, ranOn } from "./runs-on-words.ts";
import { cantAskLine } from "./words.ts";

export const NO_PLAN_WORDS = {
  line: "Claude Code didn't name a paid Claude plan for this account. It needs one to answer.",
};

type Source = Pick<ClawtrateState, "connection" | "accounts"> & {
  engineAgents?: EngineAgent[] | undefined;
};

/** Whether the run left anything: words, a step, or a reply in its chat. */
export const didAnything = (run: Run, replied: boolean): boolean =>
  replied || run.steps.length > 0 || run.omittedSteps > 0 || run.text !== "";

/**
 * A first message Claude Code couldn't answer. Before a move, only a later check can say
 * it named no paid plan. A sign-in failure still needs a way to retry after the bot
 * changes program. Other failures already have one on the card that says what happened.
 */
export function firstFailurePlan(
  run: Run,
  replied: boolean,
  current: string,
  { connection, accounts, engineAgents }: Source,
): GatewayAccount | undefined {
  const { error, endedAt } = run;
  if (connection.engine !== true || endedAt === null || error === null) return undefined;
  // One on another computer, and one that Clawtrate ended itself with its own way on, say their own.
  if (error.worksOn !== undefined || error.rules || error.detail !== undefined) return undefined;
  if (error.kind !== "not-signed-in" && error.kind !== "other") return undefined;
  if (didAnything(run, replied)) return undefined;
  const account = ranOn(run, accounts.accounts);
  if (!account) return undefined;
  if (account.id !== current) {
    const to = accounts.accounts.find((each) => each.id === current);
    if (!to) return undefined;
    if (
      error.kind === "not-signed-in" &&
      account.provider === "claude" &&
      to.provider !== account.provider
    ) {
      if (run.handoffs?.length || run.closedCards.length) return undefined;
      return account;
    }
  }
  if (account.namesNoPaidPlan !== true) return undefined;
  const row = engineAgents?.find((each) => each.agent === account.provider);
  const lookedAt =
    account.subscription === account.provider
      ? (row?.state === "needs-plan" || row?.state === "ready") && row.checkFailed === undefined
        ? row.lookedAt
        : undefined
      : account.ownSignIn === "needs-plan" || account.ownSignIn === "ready"
        ? account.ownLookedAt
        : undefined;
  return typeof lookedAt === "number" && lookedAt > endedAt ? account : undefined;
}

/** The way on: a move to a program that is ready, or a step in setup before one is. */
export type WayOn = { kind: "move"; to: GatewayAccount } | { kind: "set-up"; agent: "codex" };

/** A program whose version there runs no bot. */
const isOff = (row: EngineAgent): boolean =>
  row.programNeeds === "runs" || row.programUntried !== undefined || row.updateBroke === true;

/**
 * The program that needs the fewest steps: one `bot` can go on with now; then Codex, for a sign-in;
 * then Codex, for an install before it. Null with none.
 */
export function wayOn(
  bot: Pick<Bot, "permissions" | "worksOn" | "google">,
  from: GatewayAccount,
  { accounts, engineAgents = [] }: Source,
  now: number,
): WayOn | null {
  const ready = carryOnElsewhere(bot, from, accounts.accounts, now);
  if (ready) return { kind: "move", to: ready };
  /** Its row, where setting it up would help this bot: it runs one there, and asks first if it does. */
  const rowOf = (agent: string) => {
    const own = accounts.accounts.find((each) => each.provider === agent);
    if (own && bot.permissions === "ask" && cantAskLine(own, "") !== null) return undefined;
    return engineAgents.find((each) => each.agent === agent && !isOff(each));
  };
  const codex = rowOf("codex");
  const startable =
    codex?.state === "not-signed-in"
      ? codex.canSignIn || codex.signsInBy !== undefined
      : codex?.state === "not-found" && codex.canInstall;
  return startable ? { kind: "set-up", agent: "codex" } : null;
}
