// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): the
// gateway's own schema (`config.schema`, read once per connection) as a bounded list of settings,
// each with its label, help, group and kind, and the check a value meets before it is sent.
//
// A control is offered only for a switch, a closed choice or a number that can hold no secret, that
// no other part of Clawtrate writes, and that is outside the subtrees this part never changes
// (`closedHere`); the bridge's command refuses every other change by the same function
// (`changeRefusal`). A choice one of whose options looks like a link carrying a credential is
// read-only, its options never shown. A row carries a value
// only when it is a boolean, a number, or a closed choice's own listed value: every text, list, map
// and object is only "set" or "not set". Whether a setting can hold a secret is decided by the
// schema's `sensitive` mark or `url-secret` tag at the setting, above it or below it, and the key
// names OpenClaw redacts (`sensitiveSettingPath`). A setting another part writes is shown read-only.

import {
  CANT_CHANGE_HERE,
  closedHere,
  fitsControl,
  SECRET_REFUSED,
  settingPathProblem,
  type ReadValue,
  type SettingControl,
  type SettingsStamp,
  type SettingValue,
} from "./gateway-settings.ts";
/** At most this many settings are answered for one search. */
export const MAX_SHOWN_SETTINGS = 40;
/** Said for a change to a setting the schema read on this connection doesn't list. */
export const NOT_LISTED = "OpenClaw doesn't list that setting. Nothing was changed.";

/** The control a setting gets. `listed` is shown with its label and offers nothing. */
export type SettingKind = "switch" | "choice" | "number" | "text" | "list" | "listed";

/** What a value must be, for the kinds that are offered. */
export type SettingCheck = {
  choices?: Array<string | number>;
  min?: number;
  /** `min` is exclusive: the number must be more than it. */
  minExclusive?: boolean;
  max?: number;
  /** `max` is exclusive: the number must be less than it. */
  maxExclusive?: boolean;
  multipleOf?: number;
  integer?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  /** For a list: what kind each entry is, and what it must be. */
  itemKind?: "choice" | "number" | "text";
  item?: Omit<SettingCheck, "item" | "itemKind" | "maxItems">;
  maxItems?: number;
};

/** One setting of the schema, as All OpenClaw settings lists it. */
export type SchemaSetting = {
  path: string;
  /** OpenClaw's label, or null: then the key is shown, last in its group. */
  label: string | null;
  help: string | null;
  group: string;
  kind: SettingKind;
  check: SettingCheck;
  /** The schema marks it, or something under it, a secret; or its name does. Never read out. */
  secret: boolean;
  /** Another part of Clawtrate writes it (section 2): read-only here, with where to change it. */
  owner: string | null;
};

/** One row a search answers: the setting and, only where it may be shown, its value. */
export type SettingRow = SchemaSetting & {
  /** Whether the config holds the setting: all that is said of a secret, a text, a list or a map. */
  set: boolean;
  /** The value, only when it is a boolean, a number or the choice's own listed value (`rowValue`). */
  value?: boolean | number | string;
  /** `reloadKind` from `config.schema.lookup`: "restart", "hot", "none", or null when unknown. */
  reload: string | null;
  /** A control is offered and may be pressed. */
  offered: boolean;
};

/**
 * What a row may carry of a value: a boolean, a finite number, or a closed choice's current value
 * when it is one of the schema's own listed values. Never a secret's, and never a text, list, map
 * or object: those are only set or not.
 */
export function rowValue(
  setting: SchemaSetting,
  read: ReadValue,
): boolean | number | string | undefined {
  if (!read.set || read.other || setting.secret) return undefined;
  const value = read.value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && setting.kind === "choice")
    return (setting.check.choices ?? []).find((each) => each === value);
  return undefined;
}

/** A setting's row from what the config holds there: no text of the config is put in it. */
export function rowOf(setting: SchemaSetting, read: ReadValue, reload: string | null): SettingRow {
  const value = rowValue(setting, read);
  return {
    ...setting,
    set: read.set,
    ...(value === undefined ? {} : { value }),
    reload,
    offered: offered(setting),
  };
}

/** What one search answers. */
export type SettingsSearch = {
  rows: SettingRow[];
  /** Each group that matched: how many matched, of how many it has. */
  groups: Array<{ group: string; matched: number; total: number }>;
  matched: number;
  total: number;
  /** The schema named more settings than are kept: the list says so. */
  more: boolean;
  /** The connection the rows were read on: a press on one of them is sent with it. */
  stamp: SettingsStamp;
};

/** The control a listed setting is offered, as the engine checks a value for it; null for none. */
export function settingControl(setting: SchemaSetting): SettingControl | null {
  if (setting.kind === "switch") return { kind: "switch" };
  if (setting.kind === "choice") return { kind: "choice", choices: setting.check.choices ?? [] };
  if (setting.kind !== "number") return null;
  const { check } = setting;
  return {
    kind: "number",
    integer: check.integer === true,
    ...(check.min === undefined ? {} : { min: check.min }),
    ...(check.minExclusive ? { minExclusive: true } : {}),
    ...(check.max === undefined ? {} : { max: check.max }),
    ...(check.maxExclusive ? { maxExclusive: true } : {}),
    ...(check.multipleOf === undefined ? {} : { multipleOf: check.multipleOf }),
  };
}

/**
 * A number's range in a person's words, or null when the schema gives none: "0 to 100",
 * "at least 1", "more than 0 and at most 10", "in steps of 5".
 */
export function rangeWords(check: SettingCheck): string | null {
  const parts: string[] = [];
  const { min, max } = check;
  if (min !== undefined && max !== undefined && !check.minExclusive && !check.maxExclusive)
    parts.push(`${min} to ${max}`);
  else {
    if (min !== undefined) parts.push(`${check.minExclusive ? "more than" : "at least"} ${min}`);
    if (max !== undefined) parts.push(`${check.maxExclusive ? "less than" : "at most"} ${max}`);
  }
  const range = parts.join(" and ");
  if (check.multipleOf === undefined) return range || null;
  return range ? `${range}, in steps of ${check.multipleOf}` : `in steps of ${check.multipleOf}`;
}

/**
 * Why a setting gets no control here, or null when it gets one: the one rule the list and the
 * bridge's command share. Only a switch, a closed choice or a number, holding no secret, that no
 * other part of Clawtrate writes, spelled as a key Clawtrate writes, outside `gateway`, `hooks`,
 * `plugins` and the settings that decide who can reach OpenClaw (`closedHere`). A setting the
 * schema doesn't list (null) is refused. Texts and lists are shown and come in a later step.
 */
export function changeRefusal(setting: SchemaSetting | null | undefined): string | null {
  if (!setting) return NOT_LISTED;
  if (setting.secret) return SECRET_REFUSED;
  if (setting.owner !== null) return `This setting is changed in ${setting.owner}.`;
  if (
    settingPathProblem(setting.path) ||
    closedHere(setting.path) ||
    (setting.kind !== "switch" && setting.kind !== "choice" && setting.kind !== "number")
  )
    return CANT_CHANGE_HERE;
  return null;
}

/** Whether a setting is offered a control (`changeRefusal`). */
export function offered(setting: SchemaSetting): boolean {
  return changeRefusal(setting) === null;
}

/**
 * The settings that match `query` (every word in the label, help or key), in the schema's order
 * with unlabeled ones last in each group, at most `MAX_SHOWN_SETTINGS`, and each group's counts.
 */
export function searchSettings(
  settings: readonly SchemaSetting[],
  query: string,
): { shown: SchemaSetting[]; groups: SettingsSearch["groups"]; matched: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const totals = new Map<string, number>();
  for (const each of settings) totals.set(each.group, (totals.get(each.group) ?? 0) + 1);
  const matches = settings.filter((each) => {
    const text = `${each.label ?? ""} ${each.help ?? ""} ${each.path}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const order = [...totals.keys()];
  const sorted = matches
    .map((each, i) => ({ each, i }))
    .sort(
      (a, b) =>
        order.indexOf(a.each.group) - order.indexOf(b.each.group) ||
        Number(a.each.label === null) - Number(b.each.label === null) ||
        a.i - b.i,
    )
    .map(({ each }) => each);
  const counted = new Map<string, number>();
  for (const each of matches) counted.set(each.group, (counted.get(each.group) ?? 0) + 1);
  return {
    shown: sorted.slice(0, MAX_SHOWN_SETTINGS),
    groups: order
      .filter((group) => counted.has(group))
      .map((group) => ({ group, matched: counted.get(group)!, total: totals.get(group)! })),
    matched: matches.length,
  };
}

const NOTHING = " Nothing was changed.";

/** What is wrong with a value for a setting, in a person's words; null when it may be sent. */
export function settingProblem(setting: SchemaSetting, value: SettingValue): string | null {
  if (!offered(setting)) return "This setting can't be changed here." + NOTHING;
  if (setting.kind === "switch")
    return fitsControl({ kind: "switch" }, value) ? null : "Choose on or off." + NOTHING;
  if (setting.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "Use a number." + NOTHING;
    if (setting.check.integer && !Number.isInteger(value)) return "Use a whole number." + NOTHING;
    if (fitsControl(settingControl(setting)!, value)) return null;
    const range = rangeWords(setting.check);
    // "Use a number from 0 to 100.", "… that is at least 1.", "… in steps of 5."; a number past
    // the safe range of a setting with no bounds of its own: "Use a smaller number."
    const lead = /^-?\d/.test(range ?? "")
      ? "from "
      : range?.startsWith("in steps")
        ? ""
        : "that is ";
    return (range ? `Use a number ${lead}${range}.` : "Use a smaller number.") + NOTHING;
  }
  return fitsControl({ kind: "choice", choices: setting.check.choices ?? [] }, value)
    ? null
    : "Choose one of the offered values." + NOTHING;
}
