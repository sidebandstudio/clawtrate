// The engine's subscriptions, and how each agent's program was last found, as the state's accounts:
// one account a subscription, each with one model, the agent's own default.
import type {
  AccountsState,
  CatalogModel,
  ClawtrateState,
  GatewayAccount,
  ReadStamp,
} from "@clawtrate/core";
import type { BotAgent, Shell, ShellSubscription } from "@clawtrate/engine/wire";

/** The agents' names, as a person reads them. */
export const AGENT_NAMES: Readonly<Record<BotAgent, string>> = {
  codex: "Codex",
  claude: "Claude Code",
};

/** The one model an account offers: no model named, so the agent runs its own default. */
export const DEFAULT_MODEL = "default";

/** What that model is called: "Claude Code's default". */
export const defaultModelName = (agent: BotAgent): string => `${AGENT_NAMES[agent]}'s default`;

/** A subscription's account id: `<agent>:<subscription id>`, the shape every account id has. */
export const accountIdOf = (subscription: Pick<ShellSubscription, "agent" | "id">): string =>
  `${subscription.agent}:${subscription.id}`;

/**
 * An account's status from how its agent's program was last found: ready is usable; not found or
 * not signed in is `missing`, as a signed-out account is. While a look runs the account keeps what
 * it had (null before the first). An engine that cannot look at an agent says nothing against it.
 */
function statusOf(shell: Shell, agent: BotAgent, held: GatewayAccount | undefined) {
  const found = shell.agents?.find((each) => each.agent === agent);
  if (found === undefined || found.state === "ready") return "ok";
  if (found.state === "looking") return held?.status ?? null;
  return "missing";
}

function accountOf(
  subscription: ShellSubscription,
  status: string | null,
): GatewayAccount {
  return {
    id: accountIdOf(subscription),
    provider: subscription.agent,
    label: subscription.name,
    type: null,
    status,
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
  };
}

const modelOf = (agent: BotAgent): CatalogModel => ({
  provider: agent,
  id: DEFAULT_MODEL,
  name: defaultModelName(agent),
  available: true,
  levels: [],
  defaultLevel: null,
});

/**
 * The accounts as the shell has them, read on `read`. Ready once every account's program has been
 * found or not; the same object while nothing a screen reads has changed.
 */
export function foldAccounts(
  state: ClawtrateState,
  shell: Shell,
  read: ReadStamp,
  now: number,
): ClawtrateState {
  const held = state.accounts;
  const accounts = shell.subscriptions.map((subscription) =>
    accountOf(
      subscription,
      statusOf(
        shell,
        subscription.agent,
        held.accounts.find((each) => each.id === accountIdOf(subscription)),
      ),
    ),
  );
  const agents = [...new Set(shell.subscriptions.map((each) => each.agent))];
  const status = accounts.every((account) => account.status !== null) ? "ready" : "loading";
  const next: AccountsState = {
    ...held,
    status,
    error: null,
    readOn: read,
    labels: true,
    accounts,
    models: agents.map(modelOf),
    modelsStatus: status,
  };
  const shown = (each: AccountsState) =>
    JSON.stringify([each.status, each.readOn, each.labels, each.accounts, each.models]);
  if (held.modelsStatus === next.modelsStatus && shown(held) === shown(next)) return state;
  return { ...state, accounts: { ...next, readAt: now } };
}
