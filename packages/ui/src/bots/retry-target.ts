import type {
  Bot,
  BotBinding,
  ConnectionState,
  RetryTarget,
  GatewayAccount,
  WorkMachine,
} from "@clawtrate/core";
import { providerName } from "./runs-on-words.ts";
import { ranOnComputer } from "./works-on-words.ts";

/** The plan and computer shown for the bot, which its retry names. */
export function retryTarget(
  connection: ConnectionState | undefined,
  bot: Pick<Bot, "worksOn">,
  binding: BotBinding | undefined,
  machines: readonly WorkMachine[] | undefined,
): RetryTarget | undefined {
  // The shell omits both the list and worksOn for a Member. Absence then says nothing about home.
  if (machines === undefined) return;
  if (!connection?.retryTargets || !binding?.provider || !binding.account) return;
  // The engine's account id is provider:subscription, even for a plan on another computer.
  const prefix = `${binding.provider}:`;
  if (!binding.account.startsWith(prefix)) return;
  const subscription = binding.account.slice(prefix.length);
  return subscription ? { subscription, worksOn: bot.worksOn ?? null } : undefined;
}

/** Name the current destination without promising a held message can go there. */
export function retryPlace(
  target: RetryTarget | undefined,
  binding: BotBinding | undefined,
  accounts: readonly GatewayAccount[],
  machines: readonly WorkMachine[] | undefined,
  connection: ConnectionState,
): string | null {
  if (!target) return null;
  const account = accounts.find((each) => each.id === binding?.account);
  const place =
    target.worksOn === null ? connection.computer : ranOnComputer(machines, target.worksOn);
  const plan = account && providerName(account, accounts);
  if (plan && place) return `The bot uses ${plan} on ${place}.`;
  if (plan) return `The bot uses ${plan}.`;
  return place ? `The bot works on ${place}.` : null;
}
