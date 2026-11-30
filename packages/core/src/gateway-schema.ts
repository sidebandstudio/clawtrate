// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): the
// gateway's own schema (`config.schema`, read once per connection) as a bounded list of settings,
// each with its label, help, group and kind, and the check a value meets before it is sent.
//
// A control is offered only for a switch or a closed choice that can hold no secret. Every other
// setting is shown with its value and not offered; a setting that can hold a secret shows only
// whether it is set. Whether a setting can hold
// a secret is decided by the checks the engine already has: the schema's `sensitive` mark at the
// setting or anywhere below it, the key names OpenClaw redacts (`sensitiveSettingPath`), and the
// owners' table (`ownedElsewhere`). A setting another part of Clawtrate writes is shown read-only.

import { asRecord } from "./mapping.ts";
import {
  controlOf,
  fitsControl,
  holdsSecret,
  MAX_SETTING_LABEL_CHARS,
  MAX_SETTING_PATH_CHARS,
  MAX_SETTING_VALUE_CHARS,
  ownedElsewhere,
  decidesReach,
  sensitiveSettingPath,
  type ReadValue,
  type SettingValue,
} from "./gateway-settings.ts";

/** At most this many settings are kept from one gateway's schema. */
export const MAX_INDEXED_SETTINGS = 8_000;
/** At most this many settings are answered for one search. */
export const MAX_SHOWN_SETTINGS = 40;
/** The longest help text kept for one setting. */
export const MAX_SETTING_HELP_CHARS = 400;
/** The most choices kept for one setting; a setting with more is not offered. */
export const MAX_SETTING_CHOICES = 32;
/** The longest text a text control takes, whatever the schema allows. */
export const MAX_SETTING_TEXT_CHARS = 200;
/** The most entries a list control takes, whatever the schema allows. */
export const MAX_SETTING_LIST_ENTRIES = 32;
/** The longest pattern kept to check a text before it is sent. */
const MAX_PATTERN_CHARS = 200;
/**
 * The most JSON characters one listed setting takes: its key, label, help and group, its choices,
 * its pattern, and room for its field names, bounds and flags. A number, not a sum of the imported
 * bounds, so it is whole whichever module loads first; a test holds it above that sum.
 */
export const MAX_SCHEMA_SETTING_CHARS = 4_400;
/** The deepest a setting's key goes in the walk. */
const MAX_DEPTH = 12;

/** The control a setting gets. `listed` is shown with its label and offers nothing. */
export type SettingKind = "switch" | "choice" | "number" | "text" | "list" | "listed";

/** What a value must be, for the kinds that are offered. */
export type SettingCheck = {
  choices?: Array<string | number>;
  min?: number;
  max?: number;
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
  /** Whether the config holds the setting: all that is said of a secret. */
  set: boolean;
  /** The value, only when it is plain (`shownValue`) and the setting holds no secret. */
  value?: SettingValue;
  /** `reloadKind` from `config.schema.lookup`: "restart", "hot", "none", or null when unknown. */
  reload: string | null;
  /** A control is offered and may be pressed. */
  offered: boolean;
};

/** A setting's row from what the config holds there: a secret's value is never put in it. */
export function rowOf(setting: SchemaSetting, read: ReadValue, reload: string | null): SettingRow {
  const shown = setting.secret ? undefined : shownValue(read);
  return {
    ...setting,
    set: read.set,
    ...(shown?.set ? { value: shown.value } : {}),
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

/** The bounds of a number, from `minimum`, `maximum` and their exclusive forms. */
function numberCheck(node: Record<string, unknown>, integer: boolean): SettingCheck {
  const check: SettingCheck = integer ? { integer: true } : {};
  const step = integer ? 1 : 0;
  if (typeof node.minimum === "number") check.min = node.minimum;
  else if (typeof node.exclusiveMinimum === "number") check.min = node.exclusiveMinimum + step;
  if (typeof node.maximum === "number") check.max = node.maximum;
  else if (typeof node.exclusiveMaximum === "number") check.max = node.exclusiveMaximum - step;
  return check;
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
  if (node.type === "boolean") return null;
  if (node.type === "integer") return { kind: "number", check: numberCheck(node, true) };
  if (node.type === "number") return { kind: "number", check: numberCheck(node, false) };
  if (node.type === "string") return { kind: "text", check: textCheck(node) };
  return null;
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

/** Whether a hint's key covers `path` or something under it (`*` and `[]` match one part). */
function hintCovers(hintPath: string, path: string): boolean {
  const hint = hintPath.replace(/\[\]/g, ".*").split(".");
  const parts = path.split(".");
  if (hint.length < parts.length) return false;
  return parts.every((part, i) => hint[i] === "*" || hint[i] === part);
}

/**
 * The settings of a `config.schema` answer, in the schema's order: each named setting the
 * schema's properties reach, down to a value; a map, a list of objects or any other shape is one
 * listed setting. Bounded by `MAX_INDEXED_SETTINGS`; nothing of any value is read here.
 */
export function settingsOfSchema(answer: unknown): SchemaSetting[] {
  const response = asRecord(answer);
  const root = asRecord(response?.schema);
  const hints = asRecord(response?.uiHints) ?? {};
  if (!root) return [];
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
    if (out.length >= MAX_INDEXED_SETTINGS) return;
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
    const secret =
      sensitiveSettingPath(path) ||
      sensitiveHints.some((each) => hintCovers(each, path)) ||
      secretNameBelow(node, path);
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
  return out;
}

/**
 * Whether a setting is offered a control: a switch or a closed choice, holding no secret, that no
 * other part of Clawtrate writes and that does not decide who can reach OpenClaw (`decidesReach`).
 * Numbers, texts and lists are shown with their value and come in a later step.
 */
export function offered(setting: SchemaSetting): boolean {
  return (
    (setting.kind === "switch" || setting.kind === "choice") &&
    !setting.secret &&
    setting.owner === null &&
    !decidesReach(setting.path)
  );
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
 * A value as the row may show it: only a plain value (a boolean, a number, a short text or a list
 * of them) that holds no secret marker; otherwise absent.
 */
export function shownValue(read: ReadValue): ReadValue | undefined {
  if (!read.set) return read;
  const plain = (each: unknown) =>
    typeof each === "boolean" ||
    (typeof each === "number" && Number.isFinite(each)) ||
    (typeof each === "string" && each.length <= MAX_SETTING_TEXT_CHARS);
  const value = read.value;
  const ok = Array.isArray(value)
    ? value.length <= MAX_SETTING_LIST_ENTRIES && value.every(plain)
    : plain(value);
  if (!ok || holdsSecret(value) || JSON.stringify(value).length > MAX_SETTING_VALUE_CHARS)
    return undefined;
  return read;
}

const NOTHING = " Nothing was changed.";

/** What is wrong with a value for a setting, in a person's words; null when it may be sent. */
export function settingProblem(setting: SchemaSetting, value: SettingValue): string | null {
  if (!offered(setting)) return "This setting can't be changed here." + NOTHING;
  if (setting.kind === "switch")
    return fitsControl({ kind: "switch" }, value) ? null : "Choose on or off." + NOTHING;
  return fitsControl({ kind: "choice", choices: setting.check.choices ?? [] }, value)
    ? null
    : "Choose one of the offered values." + NOTHING;
}
