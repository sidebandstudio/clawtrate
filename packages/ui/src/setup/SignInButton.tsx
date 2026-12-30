import type { ClawtrateState } from "@clawtrate/core";
import { runsComputer } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { requestProvidersPage } from "../bots/providers-page.ts";
import { requestAgentsPage } from "./agents-page.ts";

/** Only the plan that failed, even after the bot has switched plans. */
export function signInTarget(
  { connection, accounts, engineAgents }: ClawtrateState,
  subscription: string,
) {
  if (
    !connection.engine ||
    connection.status !== "connected" ||
    !connection.canManage ||
    !runsComputer(connection)
  )
    return null;
  const account = accounts.accounts.find((each) => each.subscription === subscription);
  const row = engineAgents?.find((each) => each.agent === account?.provider);
  if (!account || !row || account.homeChanged) return null;
  return account.subscription === row.agent ? { agent: row.agent } : { account: account.id };
}

export function SignInButton({ subscription }: { subscription: string }) {
  const state = useClawtrateState();
  const bridge = useBridge();
  if (!signInTarget(state, subscription)) return null;
  const open = () => {
    const current = bridge.getState();
    if (
      current.connection.gatewayId !== state.connection.gatewayId ||
      current.connection.target !== state.connection.target
    )
      return;
    const target = signInTarget(current, subscription);
    if (!target) return;
    if (target.agent !== undefined) requestAgentsPage(target.agent);
    else requestProvidersPage(target.account);
  };
  return (
    <button type="button" className="button" data-size="sm" onClick={open}>
      Sign in
    </button>
  );
}
