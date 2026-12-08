// The models an agent's program listed, as the engine keeps and shows them. The texts come from a
// program on the person's computer: each is made one line and cut, and the list is bounded; a
// model or an effort whose id cannot be named as it is is left out. Nothing here refuses.
import type { AgentModel } from "@clawtrate/agents";
import { graphemes } from "../tasks/commands.ts";
import {
  MODEL_EFFORTS_MAX,
  MODEL_TEXT_MAX_CHARS,
  MODELS_MAX,
  NOT_ONE_LINE,
  type ShellModel,
} from "../wire/frames.ts";

const BREAKS = new RegExp(NOT_ONE_LINE.source, "gu");

/**
 * Every text taken from a program, made one line and cut: to `MODEL_TEXT_MAX_CHARS` characters as
 * a person sees them, then to as many code points, since one character can hold any number of
 * marks. Empty when nothing of it is left.
 */
function cleanText(value: string): string {
  const line = value.replace(BREAKS, " ").replace(/\s+/gu, " ").trim();
  const seen = graphemes(line).slice(0, MODEL_TEXT_MAX_CHARS).join("");
  return [...seen].slice(0, MODEL_TEXT_MAX_CHARS).join("").trim();
}

/** An id as the program takes it: text that cleaning leaves as it is. */
const isId = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && cleanText(value) === value;

/** A name, cleaned; `fallback` when nothing of it shows. */
function nameOf(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? cleanText(value) : "";
  return name === "" ? fallback : name;
}

/** The program's list as the shell shows it; null when the program gave none. */
export function shellModels(given: readonly AgentModel[] | undefined): ShellModel[] | null {
  if (!Array.isArray(given)) return null;
  const models: ShellModel[] = [];
  const seen = new Set<string>();
  let hasDefault = false;
  for (const model of given as readonly unknown[]) {
    if (models.length === MODELS_MAX) break;
    if (typeof model !== "object" || model === null) continue;
    const { id, name, isDefault, efforts, defaultEffort, fast } = model as Partial<AgentModel>;
    if (!isId(id) || seen.has(id)) continue;
    seen.add(id);
    const listed = [...new Set(Array.isArray(efforts) ? efforts.filter(isId) : [])].slice(
      0,
      MODEL_EFFORTS_MAX,
    );
    const marked: boolean = isDefault === true && !hasDefault;
    hasDefault ||= marked;
    models.push({
      id,
      name: nameOf(name, id),
      isDefault: marked,
      efforts: listed,
      defaultEffort: isId(defaultEffort) && listed.includes(defaultEffort) ? defaultEffort : null,
      fast: fast === true,
    });
  }
  return models;
}

/**
 * Whether the list says `model` can run fast: the model named, or the list's default when none is.
 * A model the list does not have cannot be said to.
 */
export function canRunFast(models: readonly ShellModel[] | null, model: string | undefined) {
  const entry = models?.find((each) => (model === undefined ? each.isDefault : each.id === model));
  return entry?.fast === true;
}
