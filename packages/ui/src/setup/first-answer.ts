// The default for a new bot, before there is a bot. A program being first on the page,
// or a subscription having a title, says nothing about the choice or the plan.
import { withModelsOf, type AccountsState, type EngineAgent } from "@clawtrate/core";
import { providerName, providerPlan } from "../bots/runs-on-words.ts";
import { firstBotStart, modelsOf } from "../bots/words.ts";
import { AGENT_FACTS, modelPrice } from "./first-run-words.ts";

export function firstAnswer(
  usable: readonly EngineAgent[],
  computer: string,
  accounts: AccountsState | null,
  now: number,
): string | null {
  const where = computer === "this computer" ? "your bot's computer" : computer;
  if (!usable.length) return null;
  const { firstChoice: choice } = firstBotStart(accounts, computer, now);
  const row = choice
    ? usable.find((each) => each.agent === choice.account.provider)
    : usable.length === 1
      ? usable[0]
      : undefined;
  if (!row || (row.state !== "ready" && row.freeModels !== "chosen")) return null;
  const name =
    choice && accounts
      ? providerName(choice.account, accounts.accounts)
      : AGENT_FACTS[row.agent].name;
  const lead = (detail = "") =>
    `Your first bot runs on ${name}${detail}. Clawtrate keeps its chats on ${where}.`;
  if (row.freeModels === "chosen") {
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
