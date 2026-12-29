// Keep just the reviewed settings and the starter choices. No request, job or picture goes
// here. The engine's receipts, including the first bot's, decide what is still to be added.
import {
  DEFAULT_MODEL,
  STARTER_BOTS,
  type ClawtrateBridge,
  type GatewayStamp,
  type ReviewedStart,
  type StarterBotId,
} from "@clawtrate/core";
import { keepWords, keptWords, letGoTyped, unkeptDrafts, wordKeys } from "../kept-drafts.ts";
import type { CreateAttempt } from "./first-request.ts";
import { readMade } from "./first-request-window.ts";
import type { StarterUse } from "./starter-make.ts";

const prefix = (on: string) => `engine:${on}|starter-bots|`;
export type StarterPlan = {
  id: string;
  reviewed: ReviewedStart;
  starters: readonly StarterBotId[];
};

export function keepStarters({ on, id, choices }: CreateAttempt): StarterPlan | null {
  const { starters, reviewed } = choices;
  if (!starters?.length || !reviewed || reviewed.engine !== on) return null;
  const plan = { id, reviewed, starters };
  keepWords(prefix(on) + id, JSON.stringify(plan));
  return plan;
}
export function forgetStarters(plan: StarterPlan | null) {
  if (plan) keepWords(prefix(plan.reviewed.engine) + plan.id, "");
}
/** Close in another window ends the offer even if this window still has a copy. */
export function stillOffered(plan: StarterPlan): boolean {
  const key = prefix(plan.reviewed.engine) + plan.id;
  const at = `kept/${key}`;
  if (!unkeptDrafts().has(at)) letGoTyped(at);
  return keptWords(key) !== "";
}
function starterPlans(on: string): StarterPlan[] {
  const start = prefix(on);
  return wordKeys().flatMap((key) => {
    if (!key.startsWith(start)) return [];
    try {
      const plan = JSON.parse(keptWords(key)) as StarterPlan;
      if (plan.reviewed.engine !== on || key !== start + plan.id || !Array.isArray(plan.starters))
        return [];
      const starters = STARTER_BOTS.filter((s) => plan.starters.includes(s.id)).map((s) => s.id);
      return starters.length ? [{ id: plan.id, reviewed: plan.reviewed, starters }] : [];
    } catch {
      return [];
    }
  });
}

export function starterUse({ reviewed }: StarterPlan, stamp: GatewayStamp): StarterUse {
  const { agent, subscription, model, effort, permissions } = reviewed;
  return {
    account: `${agent}:${subscription}`,
    provider: agent,
    model: model ?? DEFAULT_MODEL,
    effort,
    permissions,
    reviewed,
    stamp,
  };
}

export const starterId = (plan: StarterPlan, id: StarterBotId) => `${plan.id}-${id}`;
type Reader = Pick<ClawtrateBridge, "invoke">;
/** A refusal is final under its id. Only a confirmed refusal lets a new press use another id. */
export async function starterLeft(
  bridge: Reader,
  stamp: GatewayStamp,
  plan: StarterPlan,
  id: StarterBotId,
) {
  const key = starterId(plan, id);
  for (let attempt = 0; ; attempt++) {
    const commandId = attempt === 0 ? key : `${key}-${attempt}`;
    const result = await readMade(bridge, stamp, commandId);
    if (result.kind === "none") return commandId;
    if (result.kind === "made" || result.kind === "removed") return null;
    if (result.kind !== "refused") return undefined;
  }
}
export type StarterOffer = { plan: StarterPlan; stamp: GatewayStamp; missing: StarterBotId[] };
export async function missingStarters(
  bridge: Reader,
  stamp: GatewayStamp,
): Promise<StarterOffer | null> {
  if (!stamp.gatewayId) return null;
  for (const plan of starterPlans(stamp.gatewayId)) {
    const first = await readMade(bridge, stamp, plan.id);
    if (first.kind === "removed" || first.kind === "refused") {
      forgetStarters(plan);
      continue;
    }
    if (first.kind !== "made") continue;
    const missing: StarterBotId[] = [];
    for (const id of plan.starters) {
      const left = await starterLeft(bridge, stamp, plan, id);
      if (left === undefined) return null;
      if (left !== null) missing.push(id);
    }
    if (missing.length) return { plan, stamp, missing };
    forgetStarters(plan);
  }
  return null;
}
