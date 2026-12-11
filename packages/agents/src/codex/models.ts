// The models Codex offers, as its app-server lists them, and how a turn's choice is sent.

import type { AgentModel, TurnChoice } from "../adapter.ts";
import type { Model } from "./protocol/v2/Model.ts";
import type { ModelListParams } from "./protocol/v2/ModelListParams.ts";
import type { ModelListResponse } from "./protocol/v2/ModelListResponse.ts";
import type { Rpc } from "./rpc.ts";

/** Pages of `model/list` read at most; a list longer than that is cut. */
export const CODEX_MODEL_PAGES = 5;

/** What a turn sends for standard speed, as the protocol names it. */
export const CODEX_STANDARD_TIER = "default";
/** What a turn sends for the faster tier when the model's list names none: Codex's own name. */
export const CODEX_FAST_TIER = "fast";
/**
 * The ids Codex takes for its faster tier, by its source at rust-v0.171.0
 * (`ServiceTier::from_request_value`: "fast" or "priority"); the protocol's types give none.
 */
export const CODEX_FAST_TIERS: readonly string[] = ["fast", "priority"];

/** One model as the adapter reports it. */
export function codexModel(model: Model): AgentModel {
  const efforts = (model.supportedReasoningEfforts ?? []).map((each) => each.reasoningEffort);
  const defaultEffort = efforts.includes(model.defaultReasoningEffort)
    ? model.defaultReasoningEffort
    : undefined;
  // A slower or other tier is not the faster one: only Codex's fast tier makes a model fast.
  const tiers = [
    ...(model.serviceTiers ?? []).map((tier) => tier.id),
    ...(model.additionalSpeedTiers ?? []),
  ];
  const fastTier = tiers.find((id) => CODEX_FAST_TIERS.includes(id));
  return {
    id: model.model,
    name: model.displayName || model.model,
    ...(model.description ? { description: model.description } : {}),
    isDefault: model.isDefault === true,
    efforts,
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
    fast: fastTier !== undefined,
    ...(fastTier === undefined ? {} : { fastTier }),
  };
}

/**
 * Every page of `model/list`, up to `CODEX_MODEL_PAGES`, without the models Codex marks hidden;
 * rejects when Codex answers none.
 */
export async function readCodexModels(rpc: Rpc): Promise<AgentModel[]> {
  const models: AgentModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < CODEX_MODEL_PAGES; page++) {
    const params: ModelListParams = cursor === null ? {} : { cursor };
    const response = await rpc.request<ModelListResponse>("model/list", params);
    if (!Array.isArray(response?.data)) throw new Error("Codex gave no list of models");
    models.push(...response.data.filter((model) => model.hidden !== true).map(codexModel));
    cursor = typeof response.nextCursor === "string" ? response.nextCursor : null;
    if (cursor === null) break;
  }
  return models;
}

/**
 * What `turn/start` carries of the choice: its model and effort only when chosen, and always the
 * speed, so a model whose own default is its faster tier runs at standard unless asked.
 */
export function codexTurnChoice(choice: TurnChoice): Record<string, string> {
  return {
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
    serviceTier: choice.fast ? (choice.fastTier ?? CODEX_FAST_TIER) : CODEX_STANDARD_TIER,
  };
}
