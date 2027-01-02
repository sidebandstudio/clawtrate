// A session's model, mode and effort, as the agent offers them: each a setting of `category`
// "model", "mode" or "thought_level" in its config options. An older agent sends a model list instead of a model setting;
// one that sends neither has no model to choose, and none is guessed for it.

import type { AgentModel } from "../adapter.ts";
import { isRecord, text, type SessionSetup } from "./protocol.ts";

/** One of the session's settings that takes a value from a list. */
export interface Setting {
  /**
   * How it is set: a config option by its id, or the older model list, which the adapter reads
   * but never sets, as nothing confirms what a set through it took.
   */
  readonly route: { readonly configId: string } | "model-list";
  readonly current?: string;
  /** What the agent lists; a value it does not list may still be sent, and it may refuse it. */
  readonly values: readonly string[];
}

export interface SessionSettings {
  readonly model?: Setting;
  readonly mode?: Setting;
  readonly effort?: Setting;
}

export type SettingName = keyof SessionSettings;

const valueOf = (choice: unknown): string[] => {
  const value = isRecord(choice) ? text(choice.value) : undefined;
  return value === undefined ? [] : [value];
};

const choices = (options: unknown): string[] =>
  (Array.isArray(options) ? options : []).flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    // A group of choices, or a choice.
    if (Array.isArray(entry.options)) return (entry.options as unknown[]).flatMap(valueOf);
    return valueOf(entry);
  });

/**
 * The first `select` config option of `category`, read as a setting; else, when the agent names
 * its id for it, the first `select` option of that id that gives no category.
 */
function optionSetting(
  options: readonly unknown[],
  category: string,
  id?: string,
): Setting | undefined {
  const byCategory = (option: Record<string, unknown>) => option.category === category;
  const byId = (option: Record<string, unknown>) =>
    id !== undefined && option.category === undefined && option.id === id;
  return pick(options, byCategory) ?? pick(options, byId);
}

/** The first `select` config option `matches` keeps, read as a setting. */
function pick(
  options: readonly unknown[],
  matches: (option: Record<string, unknown>) => boolean,
): Setting | undefined {
  for (const option of options) {
    if (!isRecord(option) || !matches(option) || option.type !== "select") continue;
    const configId = text(option.id);
    if (configId === undefined || configId === "") continue;
    const current = text(option.currentValue);
    return {
      route: { configId },
      ...(current === undefined ? {} : { current }),
      values: choices(option.options),
    };
  }
  return undefined;
}

function modelListSetting(models: unknown): Setting | undefined {
  if (!isRecord(models)) return undefined;
  const current = text(models.currentModelId);
  const listed = Array.isArray(models.availableModels) ? models.availableModels : [];
  const values = listed.flatMap((model: unknown) => {
    const id = isRecord(model) ? text(model.modelId) : undefined;
    return id === undefined ? [] : [id];
  });
  if (current === undefined && values.length === 0) return undefined;
  return { route: "model-list", ...(current === undefined ? {} : { current }), values };
}

/**
 * The settings a `session/new`, `session/load` or `session/resume` answer gives, or a
 * `config_option_update` (`{ configOptions }`). A config option wins over a model list. `ids` are
 * the agent's own ids for a setting it gives with no category.
 */
export function readSettings(
  setup: SessionSetup | undefined,
  ids: Partial<Record<SettingName, string>> = {},
): SessionSettings {
  const options = Array.isArray(setup?.configOptions) ? setup.configOptions : [];
  const model = optionSetting(options, "model", ids.model) ?? modelListSetting(setup?.models);
  const mode = optionSetting(options, "mode", ids.mode);
  const effort = optionSetting(options, "thought_level", ids.effort);
  return { ...(model ? { model } : {}), ...(mode ? { mode } : {}), ...(effort ? { effort } : {}) };
}

/**
 * `models` as a look gives them, with the levels of a session's effort setting given to
 * `current`, the model that session was on, and its value in force as that model's own. A change
 * of model can change the levels the agent offers, so they are known of that model alone. A model
 * that has levels of its own keeps them; with no effort setting, or no model it is of, `models`
 * stays as it is.
 */
export function withEfforts(
  models: readonly AgentModel[],
  current: string | undefined,
  effort: Pick<Setting, "current" | "values"> | undefined,
): readonly AgentModel[] {
  const efforts = [...new Set(effort?.values ?? [])].filter((value) => value.trim() !== "");
  if (current === undefined || efforts.length === 0) return models;
  const own = effort?.current;
  const defaultEffort = own !== undefined && efforts.includes(own) ? { defaultEffort: own } : {};
  return models.map((model) =>
    model.id !== current || model.efforts.length > 0
      ? model
      : { ...model, efforts, ...defaultEffort },
  );
}

/** The request that sets the config option `configId` to `value` in session `sessionId`. */
export function settingRequest(
  sessionId: string,
  configId: string,
  value: string,
): { readonly method: string; readonly params: unknown } {
  return { method: "session/set_config_option", params: { sessionId, configId, value } };
}
