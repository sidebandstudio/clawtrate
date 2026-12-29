// The default for a new bot, before there is a bot. A program being first on the page,
// or a subscription having a title, says nothing about the choice or the plan.
import { withModelsOf, type AccountsState, type EngineAgent } from "@clawtrate/core";
import { providerName, providerPlan } from "../bots/runs-on-words.ts";
import { firstBotStart, modelsOf } from "../bots/words.ts";
import { AGENT_FACTS } from "./first-run-words.ts";

export function firstAnswer(
  usable: readonly EngineAgent[],
  computer: string,
  accounts: AccountsState | null,
  now: number,
): string {
  const where = computer === "this computer" ? "your bot's computer" : computer;
  const kept = `Clawtrate keeps chats on ${where}. `;
  if (!usable.length) return kept + "Setup checks which agent can answer your messages.";
  const { firstChoice: choice } = firstBotStart(accounts, computer, now);
  const row = choice
    ? usable.find((each) => each.agent === choice.account.provider)
    : usable.length === 1
      ? usable[0]
      : undefined;
  if (!row) return kept + "You choose which agent gets your messages.";
  const name =
    choice && accounts
      ? providerName(choice.account, accounts.accounts)
      : AGENT_FACTS[row.agent].name;
  const to = kept + `Messages go to ${name}`;
  if (row.freeModels === "chosen") {
    const model =
      choice &&
      accounts &&
      modelsOf(withModelsOf(accounts, choice.account.id), row.agent).find(
        (each) => each.available && each.id === choice.model,
      );
    // The consent also covers models with an unknown price. Only the model's own
    // line can say it is free. OpenCode often lists its name as provider/model.
    const short = model?.name?.replace(/^opencode\//u, "").trim();
    if (
      choice?.account.freeModels === "chosen" &&
      short &&
      !short.includes("/") &&
      /^Free(?:\.|$)/u.test(model?.note ?? "")
    )
      return `${to} (${short}, free).`;
    return choice?.model === null ? `${to}. Choose a model next.` : `${to}.`;
  }
  if (row.state !== "ready") return `${to} if signed in.`;
  const plan = choice && providerPlan(choice.account);
  return plan ? `${to} on ${plan}.` : `${to}.`;
}
