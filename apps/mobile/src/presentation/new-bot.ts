import {
  firstChoice,
  pictureWithChoice,
  type AccountsState,
  type AvatarChoice,
  type BotCreationState,
  type BridgeCommand,
} from "@clawtrate/core";
import { useState } from "react";
import {
  defaultRef,
  firstEffort,
  firstModel,
  GATEWAY_CHOICE,
  sharedAccounts,
} from "../../../../packages/ui/src/bots/words.ts";

export const STARTER = firstChoice("clawling", "blue");
export const PICTURE_FAILED = "Couldn't draw that picture. Choose it again, or choose another.";

export type NewBotDraft = {
  step: "look" | "account";
  name: string;
  picture: AvatarChoice | null;
  account: string | null;
};

export const freshNewBot = (): NewBotDraft => ({
  step: "look",
  name: "",
  picture: null,
  account: null,
});

export function useNewBotDraft(gatewayId: string | null) {
  const [draft, setDraft] = useState(freshNewBot);
  const [gateway, setGateway] = useState(gatewayId);
  if (gatewayId !== null && gatewayId !== gateway) {
    setGateway(gatewayId);
    if (gateway !== null) setDraft((current) => ({ ...current, account: null }));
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
  if (!provider || (!gateway && accounts.status !== "ready")) return null;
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
    label: busy ? "Creating…" : "Create",
    disabled: busy || !ready || creation?.status === "partial" || creation?.status === "created",
    note: busy
      ? creation?.slow
        ? "Still creating. What you entered is kept."
        : null
      : failed || creation?.status === "failed"
        ? "Could not create the bot. Please try again."
        : null,
  };
}
