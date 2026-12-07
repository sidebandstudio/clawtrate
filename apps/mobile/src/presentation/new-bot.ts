import {
  firstChoice,
  labelKey,
  pictureWithChoice,
  type AccountsState,
  type AvatarChoice,
  type BotCreationState,
  type BridgeCommand,
  type GatewayAccount,
  type GatewayStamp,
} from "@clawtrate/core";
import { useState } from "react";
import { CREATE_AND_SET_UP, setupAskFor } from "../../../../packages/ui/src/bots/setup-ask.ts";
import {
  accountParts,
  defaultRef,
  firstEffort,
  firstModel,
  GATEWAY_CHOICE,
  providerName,
  sharedAccounts,
} from "../../../../packages/ui/src/bots/words.ts";

export const STARTER = firstChoice("clawling", "blue");
export const PICTURE_FAILED = "Couldn't draw that picture. Choose it again, or choose another.";
export const NO_ACCOUNTS_POINTER =
  "Connect an account in Clawtrate's Settings › Accounts on a computer connected to this gateway.";
export const READ_ACCOUNTS_AGAIN = "Read again";
export const READING_ACCOUNTS = "Reading…";

/**
 * An account row's label and, only when another shown row would read the same without it, its id
 * on the gateway (UI standard rule 18).
 */
export function newBotAccountParts(
  account: GatewayAccount,
  shown: readonly GatewayAccount[],
  labels: boolean,
): { label: string | null; id: string | null } {
  const list = [...shown];
  const { label } = accountParts(account, { labels, accounts: list });
  const reads = (each: GatewayAccount) => {
    const own = accountParts(each, { labels, accounts: list }).label;
    return `${labelKey(providerName(each.provider))}\0${own ? labelKey(own) : ""}`;
  };
  const mine = reads(account);
  const twin = shown.some((other) => other.id !== account.id && reads(other) === mine);
  return { label, id: twin ? account.id : null };
}

export type NewBotDraft = {
  step: "look" | "account";
  name: string;
  job: string;
  submittedJob: { text: string; gatewayId: string; name: string; botId: string | null } | null;
  picture: AvatarChoice | null;
  account: string | null;
};

export const freshNewBot = (): NewBotDraft => ({
  step: "look",
  name: "",
  job: "",
  submittedJob: null,
  picture: null,
  account: null,
});

export function newBotSetup(botId: string, job: string, stamp: GatewayStamp, automatic: boolean) {
  const ask = setupAskFor(botId, job, stamp);
  // Even an ask waiting for a press belongs to the gateway that made the bot.
  return ask && !automatic ? { ...ask, state: "unasked" as const } : ask;
}

export function useNewBotDraft(gatewayId: string | null) {
  const [draft, setDraft] = useState(freshNewBot);
  const [gateway, setGateway] = useState(gatewayId);
  if (gatewayId !== null && gatewayId !== gateway) {
    setGateway(gatewayId);
    if (gateway !== null)
      setDraft((current) => ({ ...current, account: null, submittedJob: null }));
  }
  return {
    draft,
    patch: (patch: Partial<NewBotDraft>) => setDraft((current) => ({ ...current, ...patch })),
    reset: () => setDraft(freshNewBot()),
  };
}

export function accountPlan(
  accounts: AccountsState,
  choice: string | null,
): Pick<
  Extract<BridgeCommand, { type: "createBot" }>,
  "account" | "provider" | "model" | "effort"
> | null {
  if (choice === null) return null;
  const gateway = choice === GATEWAY_CHOICE;
  const ref = defaultRef(accounts);
  const provider = gateway
    ? ref?.provider
    : sharedAccounts(accounts).find((a) => a.id === choice)?.provider;
  // A shared account needs the models read too, as the desktop's New bot does.
  if (!provider || (!gateway && (accounts.status !== "ready" || accounts.modelsStatus !== "ready")))
    return null;
  const model = gateway ? ref?.model : firstModel(accounts, provider);
  return model
    ? {
        account: gateway ? null : choice,
        provider,
        model,
        effort: firstEffort(accounts, provider, model),
      }
    : null;
}

export async function drawBotPicture(
  choice: AvatarChoice | null,
  capture: () => Promise<string>,
): Promise<string | null> {
  if (!choice) return null;
  const base64 = await capture();
  const picture = pictureWithChoice(`data:image/png;base64,${base64.trim()}`, choice);
  if (!picture) throw new Error(PICTURE_FAILED);
  return picture;
}

export function newBotFoot(
  creation: BotCreationState | null,
  pending: boolean,
  failed: boolean,
  ready: boolean,
) {
  const busy = pending || creation?.status === "creating" || creation?.status === "checking";
  return {
    busy,
    label: busy ? "Creating…" : CREATE_AND_SET_UP,
    disabled: busy || !ready || creation?.status === "partial" || creation?.status === "created",
    note: busy
      ? creation?.slow
        ? "Still creating. What you entered is kept."
        : null
      : creation?.status === "failed" && creation.uncertain
        ? `The gateway didn't confirm whether it made your bot. ${CREATE_AND_SET_UP} checks before trying again.`
        : failed || creation?.status === "failed"
          ? "Could not create the bot. Please try again."
          : null,
  };
}
