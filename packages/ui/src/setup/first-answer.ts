// The default for a new bot, before there is a bot. A program being first on the page,
// or a subscription having a title, says nothing about the choice or the plan.
import { withModelsOf, type AccountsState, type EngineAgent } from "@clawtrate/core";
import { peekForm } from "../bots/bot-forms.ts";
import { firstDraft } from "../bots/first-request.ts";
import { onCreates } from "../bots/first-request-window.ts";
import { recall } from "../bots/memory.ts";
import { providerName, providerPlan } from "../bots/runs-on-words.ts";
import { firstBotStart, modelsOf } from "../bots/words.ts";
import { AGENT_FACTS, modelPrice } from "./first-run-words.ts";

/** A refused Create can return the form here. Edits in another window arrive through storage. */
export function onFirstPlan(listener: () => void) {
  const stop = onCreates(listener);
  const changed = ({ key }: StorageEvent) => {
    if (key === null || key.includes("|new-bot")) listener();
  };
  globalThis.addEventListener?.("storage", changed);
  return () => {
    globalThis.removeEventListener?.("storage", changed);
    stop();
  };
}

/** The explicit choice, or the subscription shown while the person typed. */
export function savedFirstPlan(on: string): string | null {
  const form =
    recall<{ account?: string | null; start?: string; firstOpenCodeModel?: string }>(
      firstDraft(on),
    ) ?? peekForm(on);
  return form?.account ?? (form?.firstOpenCodeModel ? "opencode:opencode" : (form?.start ?? null));
}

export function firstAnswer(
  usable: readonly EngineAgent[],
  computer: string,
  accounts: AccountsState | null,
  now: number,
  saved: string | null = null,
  warnings: readonly { account: string }[] = [],
): string | null {
  const where = computer === "this computer" ? "your bot's computer" : computer;
  if (!usable.length) return null;
  const { firstChoice: choice } = firstBotStart(accounts, computer, now, { signedIn: saved });
  if (saved && !choice) return null;
  const row = choice
    ? usable.find((each) => each.agent === choice.account.provider)
    : usable.length === 1
      ? usable[0]
      : undefined;
  if (!row || (row.state !== "ready" && row.freeModels !== "chosen")) return null;
  const account = choice?.account.id ?? `${row.agent}:${row.agent}`;
  if (warnings.some((each) => each.account === account)) return null;
  // Before the models arrive a single ready program can stand in for the choice.
  const unpaid = choice
    ? choice.account.namesNoPaidPlan
    : accounts?.accounts.some((each) => each.provider === row.agent && each.namesNoPaidPlan);
  if (unpaid) return null;
  const name =
    choice && accounts
      ? providerName(choice.account, accounts.accounts)
      : AGENT_FACTS[row.agent].name;
  const lead = (detail = "") =>
    `Your first bot runs on ${name}${detail}. Clawtrate keeps its chats on ${where}.`;
  if (row.freeModels === "chosen") {
    // The saved model can differ from today’s suggestion.
    if (saved) return lead();
    const model =
      choice &&
      accounts &&
      modelsOf(withModelsOf(accounts, choice.account.id), row.agent).find(
        (each) => each.available && each.id === choice.model,
      );
    // The consent also covers models with an unknown price. Check the price of
    // this model alone. OpenCode often lists its name as provider/model.
    const short = model?.name?.replace(/^opencode\//u, "").trim();
    if (
      choice?.account.freeModels === "chosen" &&
      short &&
      !short.includes("/") &&
      model &&
      modelPrice(model) === "free"
    )
      return lead(` (${short}, free)`);
    return lead();
  }
  const plan = choice && providerPlan(choice.account);
  return lead(plan ? `, with ${plan}` : "");
}
