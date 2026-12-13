// A session's model, mode and effort, as the agent offers them: each a setting of `category`
// "model", "mode" or "thought_level" in its config options. An older agent sends a model list instead of a model setting;
// one that sends neither has no model to choose, and none is guessed for it.

import type { AgentChoice, AgentChoices } from "../adapter.ts";
import { cleanText } from "../text.ts";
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

/** The first `select` config option of `category`, read as a setting. */
function optionSetting(options: readonly unknown[], category: string): Setting | undefined {
  for (const option of options) {
    if (!isRecord(option) || option.category !== category || option.type !== "select") continue;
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
 * `config_option_update` (`{ configOptions }`). A config option wins over a model list.
 */
export function readSettings(setup: SessionSetup | undefined): SessionSettings {
  const options = Array.isArray(setup?.configOptions) ? setup.configOptions : [];
  const model = optionSetting(options, "model") ?? modelListSetting(setup?.models);
  const mode = optionSetting(options, "mode");
  const effort = optionSetting(options, "thought_level");
  return { ...(model ? { model } : {}), ...(mode ? { mode } : {}), ...(effort ? { effort } : {}) };
}

/** The request that sets the config option `configId` to `value` in session `sessionId`. */
export function settingRequest(
  sessionId: string,
  configId: string,
  value: string,
): { readonly method: string; readonly params: unknown } {
  return { method: "session/set_config_option", params: { sessionId, configId, value } };
}

/** The longest name of a choice kept for showing. */
export const CHOICE_NAME_MAX_CHARS = 120;

const choice = (id: unknown, name: unknown): AgentChoice[] => {
  const value = text(id);
  if (value === undefined || value === "") return [];
  const shown = typeof name === "string" ? cleanText(name, CHOICE_NAME_MAX_CHARS) : "";
  return [{ id: value, ...(shown === "" ? {} : { name: shown }) }];
};

/** A `select` option's values, its groups' included, each with its name. */
const listedChoices = (options: unknown): AgentChoice[] =>
  (Array.isArray(options) ? options : []).flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    if (Array.isArray(entry.options))
      return (entry.options as unknown[]).flatMap((each) =>
        isRecord(each) ? choice(each.value, each.name) : [],
      );
    return choice(entry.value, entry.name);
  });

/**
 * What a started conversation offers to choose: from its config options first, its model list
 * second. What it says is current is reported as such, to show; it is not a choice.
 */
export function choicesOf(setup: SessionSetup | undefined): AgentChoices {
  const options = Array.isArray(setup?.configOptions) ? (setup.configOptions as unknown[]) : [];
  const of = (category: string) =>
    options.find(
      (option): option is Record<string, unknown> =>
        isRecord(option) && option.category === category && option.type === "select",
    );
  const reported = (option: Record<string, unknown> | undefined) => text(option?.currentValue);
  const model = of("model");
  const mode = of("mode");
  const effort = of("thought_level");
  const listed = isRecord(setup?.models) ? setup.models : undefined;
  const models = model
    ? listedChoices(model.options)
    : (Array.isArray(listed?.availableModels) ? (listed.availableModels as unknown[]) : []).flatMap(
        (each) => (isRecord(each) ? choice(each.modelId, each.name) : []),
      );
  const reportedModel = model ? reported(model) : text(listed?.currentModelId);
  const reportedMode = reported(mode);
  const reportedEffort = reported(effort);
  return {
    models,
    ...(reportedModel === undefined ? {} : { reportedModel }),
    modes: listedChoices(mode?.options),
    ...(reportedMode === undefined ? {} : { reportedMode }),
    efforts: listedChoices(effort?.options),
    ...(reportedEffort === undefined ? {} : { reportedEffort }),
  };
}
