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

import { asRecord } from "./mapping.ts";
import {
  CANT_CHANGE_HERE,
  closedHere,
  controlOf,
  fitsControl,
  MAX_SETTING_LABEL_CHARS,
  MAX_SETTING_PATH_CHARS,
  ownedElsewhere,
  SECRET_REFUSED,
  sensitiveSettingPath,
  settingPathProblem,
  type NumberControl,
  type ReadValue,
  type SettingControl,
  type SettingsStamp,
  type SettingValue,
} from "./gateway-settings.ts";

/** At most this many settings are kept from one gateway's schema. */
export const MAX_INDEXED_SETTINGS = 8_000;
/** At most this many settings are answered for one search. */
export const MAX_SHOWN_SETTINGS = 40;
/** The longest help text kept for one setting. */
export const MAX_SETTING_HELP_CHARS = 400;
/**
 * The most choices kept for one setting, as many as the engine takes (`MAX_CHOICES`, a test holds
 * them equal); a setting with more is listed with no control. A number, so it is whole whichever
 * module loads first.
 */
export const MAX_SETTING_CHOICES = 64;
/** The longest text a text control takes, whatever the schema allows. */
export const MAX_SETTING_TEXT_CHARS = 200;
/** Said for a change to a setting the schema read on this connection doesn't list. */
export const NOT_LISTED = "OpenClaw doesn't list that setting. Nothing was changed.";
/** The most entries a list control takes, whatever the schema allows. */
export const MAX_SETTING_LIST_ENTRIES = 32;
/** The longest pattern kept to check a text before it is sent. */
const MAX_PATTERN_CHARS = 200;
/**
 * The most JSON characters one listed setting takes: its key, label, help and group, its choices,
 * its pattern, and room for its field names, bounds and flags. A number, not a sum of the imported
 * bounds, so it is whole whichever module loads first; a test holds it above that sum.
 */
export const MAX_SCHEMA_SETTING_CHARS = 7_000;
/** The deepest a setting's key goes in the walk. */
const MAX_DEPTH = 12;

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

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const textOf = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() ? cut(value.trim().replace(/\s+/g, " "), max) : null;

/** A pattern that can be used to check a text here, or null. */
function usablePattern(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_PATTERN_CHARS) return null;
  try {
    new RegExp(value, "u");
    return value;
  } catch {
    return null;
  }
}

/** A number's check from the engine's own control: its bounds, exactly as its schema gives them. */
function numberCheck(control: NumberControl): SettingCheck {
  const { kind: _, integer, ...bounds } = control;
  return { ...(integer ? { integer: true } : {}), ...bounds };
}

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

/** A text's bounds: the schema's, and never more than a text control takes. */
function textCheck(node: Record<string, unknown>): SettingCheck {
  const check: SettingCheck = {
    maxLength: Math.min(
      typeof node.maxLength === "number" ? node.maxLength : MAX_SETTING_TEXT_CHARS,
      MAX_SETTING_TEXT_CHARS,
    ),
  };
  if (typeof node.minLength === "number") check.minLength = node.minLength;
  const pattern = usablePattern(node.pattern);
  if (pattern) check.pattern = pattern;
  return check;
}

/** The kind and checks of a scalar node: a switch, a choice, a number or a text; else null. */
function scalarOf(
  node: Record<string, unknown>,
): { kind: SettingKind; check: SettingCheck } | null {
  // A switch or a choice is told by the engine's own test, the one a change meets.
  const control = controlOf(node);
  if (control?.kind === "switch") return { kind: "switch", check: {} };
  if (control?.kind === "choice")
    return control.choices.length <= MAX_SETTING_CHOICES &&
      control.choices.every((each) => String(each).length <= MAX_SETTING_LABEL_CHARS)
      ? { kind: "choice", check: { choices: control.choices } }
      : null;
  if (control?.kind === "number") return { kind: "number", check: numberCheck(control) };
  if (node.type === "boolean") return null;
  if (node.type === "string") return { kind: "text", check: textCheck(node) };
  return null;
}

/**
 * Whether a text looks like a link carrying a credential: a user part before its host, or a
 * token, key, secret, password, signature or auth in its query.
 */
export function credentialShaped(text: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i.test(text) ||
    /^[a-z][a-z0-9+.-]*:\/\/[^?#]*\?(?:[^#]*[&;])?[^=&;#]*(?:token|key|secret|password|passwd|sig|signature|auth|credential)[^=&;#]*=/i.test(
      text,
    )
  );
}

/** Whether a character is a control or a direction mark, which a choice's words never show. */
function unshown(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x61c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** A choice's words: the schema's own value as text, without control or direction characters. */
export function choiceWords(choice: string | number): string {
  return [...String(choice)].filter((each) => !unshown(each.codePointAt(0)!)).join("");
}

/** A link can carry a credential in it, whatever its name: a text that is one is not offered. */
const linkLike = (path: string, node: Record<string, unknown>) =>
  node.format === "uri" || node.format === "url" || /(?:url|uri|endpoint|webhook)$/i.test(path);

/** The kind and checks of a node: offered kinds, or `listed`. */
function kindOf(node: Record<string, unknown>): { kind: SettingKind; check: SettingCheck } {
  if (node.type === "array") {
    const items = asRecord(node.items);
    const item = items && !Array.isArray(node.items) ? scalarOf(items) : null;
    if (item && item.kind !== "switch") {
      const maxItems = Math.min(
        typeof node.maxItems === "number" ? node.maxItems : MAX_SETTING_LIST_ENTRIES,
        MAX_SETTING_LIST_ENTRIES,
      );
      return {
        kind: "list",
        check: { itemKind: item.kind as "choice" | "number" | "text", item: item.check, maxItems },
      };
    }
    return { kind: "listed", check: {} };
  }
  return scalarOf(node) ?? { kind: "listed", check: {} };
}

/**
 * Whether a key below a node, at any depth of its schema (properties, map entries, list items,
 * alternatives), is one OpenClaw treats as a secret by its name.
 */
function secretNameBelow(node: Record<string, unknown>, path: string, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  const below = (child: unknown, at: string) => {
    const record = asRecord(child);
    return (
      record !== null &&
      !Array.isArray(child) &&
      (sensitiveSettingPath(at) || secretNameBelow(record, at, depth + 1))
    );
  };
  const properties = asRecord(node.properties);
  if (
    properties &&
    Object.entries(properties).some(([key, child]) => below(child, `${path}.${key}`))
  )
    return true;
  if (below(node.additionalProperties, `${path}.*`) || below(node.items, `${path}.*`)) return true;
  return ["anyOf", "oneOf", "allOf"].some(
    (key) =>
      Array.isArray(node[key]) &&
      (node[key] as unknown[]).some(
        (each) => asRecord(each) !== null && secretNameBelow(asRecord(each)!, path, depth + 1),
      ),
  );
}

/**
 * Whether a hint's key is at `path`, above it or below it (`*` and `[]` match one part): a mark on
 * a parent covers each setting under it.
 */
function hintCovers(hintPath: string, path: string): boolean {
  const hint = hintPath.replace(/\[\]/g, ".*").split(".");
  const parts = path.split(".");
  const shared = Math.min(hint.length, parts.length);
  return parts.slice(0, shared).every((part, i) => hint[i] === "*" || hint[i] === part);
}

/** The settings of a `config.schema` answer (`indexSchema`). */
export function settingsOfSchema(answer: unknown): SchemaSetting[] {
  return indexSchema(answer).settings;
}

/**
 * The settings of a `config.schema` answer, in the schema's order: each named setting the
 * schema's properties reach, down to a value; a map, a list of objects or any other shape is one
 * listed setting. Bounded by `MAX_INDEXED_SETTINGS`, with `more` when the schema named more;
 * nothing of any value is read here.
 */
export function indexSchema(answer: unknown): { settings: SchemaSetting[]; more: boolean } {
  const response = asRecord(answer);
  const root = asRecord(response?.schema);
  const hints = asRecord(response?.uiHints) ?? {};
  let more = false;
  if (!root) return { settings: [], more };
  // The schema's secret marks: `sensitive`, and a link OpenClaw tags as carrying one.
  const sensitiveHints = Object.entries(hints)
    .filter(([, each]) => {
      const hint = asRecord(each);
      return (
        hint?.sensitive === true ||
        (Array.isArray(hint?.tags) &&
          hint.tags.some((tag) => typeof tag === "string" && tag.toLowerCase() === "url-secret"))
      );
    })
    .map(([path]) => path);
  const hintOf = (path: string) => asRecord(hints[path]);
  const out: SchemaSetting[] = [];
  const walk = (node: Record<string, unknown>, path: string, group: string, depth: number) => {
    if (out.length >= MAX_INDEXED_SETTINGS) {
      more = true;
      return;
    }
    const properties = asRecord(node.properties);
    if (properties && depth < MAX_DEPTH) {
      for (const [key, child] of Object.entries(properties)) {
        const childNode = asRecord(child);
        if (!childNode || !/^[A-Za-z0-9_-]+$/.test(key)) continue;
        const at = path ? `${path}.${key}` : key;
        if (at.length > MAX_SETTING_PATH_CHARS) continue;
        const named =
          path === ""
            ? (textOf(hintOf(at)?.group, MAX_SETTING_LABEL_CHARS) ??
              textOf(hintOf(at)?.label, MAX_SETTING_LABEL_CHARS) ??
              key)
            : group;
        walk(childNode, at, named, depth + 1);
      }
      return;
    }
    if (path === "") return;
    const hint = hintOf(path);
    const found = kindOf(node);
    const { kind, check } =
      linkLike(path, node) && (found.kind === "text" || found.kind === "list")
        ? { kind: "listed" as SettingKind, check: {} }
        : found;
    // A choice with an option that looks like a link carrying a credential is read-only, its
    // options never kept.
    const secret =
      sensitiveSettingPath(path) ||
      sensitiveHints.some((each) => hintCovers(each, path)) ||
      secretNameBelow(node, path) ||
      (check.choices ?? []).some((each) => typeof each === "string" && credentialShaped(each));
    const owner = ownedElsewhere(path);
    out.push({
      path,
      label:
        textOf(hint?.label, MAX_SETTING_LABEL_CHARS) ?? textOf(node.title, MAX_SETTING_LABEL_CHARS),
      help:
        textOf(hint?.help, MAX_SETTING_HELP_CHARS) ??
        textOf(node.description, MAX_SETTING_HELP_CHARS),
      group,
      // A setting that can hold a secret, or that another part writes, gets no control here.
      kind: secret ? "listed" : kind,
      check: secret ? {} : check,
      secret,
      owner,
    });
  };
  walk(root, "", "", 0);
  return { settings: out, more };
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

/**
 * The command a press on `row` sends: the value shown is the row's ("holds something else" when
 * the row carries none), and the connection is the one the row was read on (`readOn`, its
 * answer's stamp), never the one on screen at the press.
 */
export function pressOf(
  row: SettingRow,
  value: SettingValue,
  readOn: SettingsStamp,
): {
  type: "changeGatewaySetting";
  path: string;
  value: SettingValue;
  shown: ReadValue;
  label?: string;
  stamp: SettingsStamp;
} {
  return {
    type: "changeGatewaySetting",
    path: row.path,
    value,
    shown: !row.set
      ? { value: null, set: false }
      : row.value === undefined
        ? { value: null, set: true, other: true }
        : { value: row.value, set: true },
    ...(row.label ? { label: row.label } : {}),
    stamp: readOn,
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
