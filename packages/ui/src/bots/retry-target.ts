import type {
  Bot,
  BotBinding,
  ConnectionState,
  RetryTarget,
  Run,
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

/**
 * Whether the bot is still on the plan and computer the failed run ran on, as far as this app is
 * told: a Member isn't told of computers. The engine checks both (`runsAsItRan`).
 */
export const stillAsItRan = (
  bot: Pick<Bot, "worksOn">,
  binding: BotBinding | undefined,
  machines: readonly WorkMachine[] | undefined,
  run: Run,
): boolean =>
  run.error?.subscription !== undefined &&
  binding !== undefined &&
  binding.account === `${binding.provider}:${run.error.subscription}` &&
  (machines === undefined || bot.worksOn === (run.failedOn ?? run.error.worksOn));

/** Whether a retry must ask for the failed run's original plan and computer. */
export function shouldRetryAsRun(
  connection: ConnectionState,
  bot: Pick<Bot, "worksOn">,
  binding: BotBinding | undefined,
  machines: readonly WorkMachine[] | undefined,
  run: Run,
): boolean {
  const signIn =
    run.error?.kind === "not-found" ||
    run.error?.kind === "not-signed-in" ||
    run.error?.kind === "auth-required";
  // With a current engine other failures use retryOn. A Member isn't told of computers,
  // so only the engine can compare them, including after a move the app hasn't heard of.
  if (machines !== undefined && connection.retryTargets) return signIn;
  if (machines === undefined && signIn) return true;
  // The client also checks support before sending, including after a reconnect.
  return (
    (connection.sendsAsRun === true || signIn) &&
    run.state === "failed" &&
    stillAsItRan(bot, binding, machines, run)
  );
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
