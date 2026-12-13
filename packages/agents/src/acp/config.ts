// A session's model, mode and effort, as the agent offers them: each a setting of `category`
// "model", "mode" or "thought_level" in its config options. An older agent sends a model list instead of a model setting;
// one that sends neither has no model to choose, and none is guessed for it.

import { isRecord, text, type SessionSetup } from "./protocol.ts";

/** One of the session's settings that takes a value from a list. */
export interface Setting {
  /** How it is set: a config option by its id, or the older model list. */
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

/** The request that sets `setting` to `value` in session `sessionId`. */
export function settingRequest(
  sessionId: string,
  setting: Setting,
  value: string,
): { readonly method: string; readonly params: unknown } {
  if (setting.route === "model-list")
    return { method: "session/set_model", params: { sessionId, modelId: value } };
  return {
    method: "session/set_config_option",
    params: { sessionId, configId: setting.route.configId, value },
  };
}
