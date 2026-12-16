// OpenClaw's own settings, changed from Clawtrate's Settings (docs/design/gateway-settings.md
// sections 2, 5 and 7). This module owns reading the config, the staged edits, the write with
// `baseHash`, the read-back and the restart watch for every setting no other engine writes.
//
// A change to a setting that applies at once (`reloadKind` `hot` or `none`, reload not off) is
// written on its own. A change that restarts OpenClaw, or whose `reloadKind` can't be read, or
// any change while `gateway.reload.mode` is `off`, waits with the others in the section's foot,
// each with its baseline: the value read when the person made the edit. "Save and restart" reads
// the config again and writes nothing if another device changed a staged setting since; that
// setting then shows both values until the person settles it. Otherwise every staged edit goes
// in one `config.patch` with the fresh read's hash, so OpenClaw restarts once. A write is never
// sent again: one whose answer was lost is read back, and the line says what Clawtrate found.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { isCertainRefusal } from "./accounts-engine.ts";
import { openClawAtLeast } from "./gateway-version.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import type { GatewayStamp } from "./types.ts";
import {
  indexSchema,
  MAX_INDEXED_SETTINGS,
  rowOf,
  searchSettings,
  type SchemaSetting,
  type SettingsSearch,
} from "./gateway-schema.ts";

/** The longest search kept for All OpenClaw settings. */
export const MAX_SETTINGS_QUERY_CHARS = 80;

/**
 * Where a settings screen was drawn: the gateway, the host's target and the connection's hello
 * count (`ConnectionState.hello`), which two connections never share, unlike a clock value.
 */
export type SettingsStamp = GatewayStamp & { hello: number };

/** At most this many edits wait for one Save and restart. */
export const MAX_STAGED_SETTINGS = 20;
/** The longest config key Clawtrate stages or writes. */
export const MAX_SETTING_PATH_CHARS = 200;
/** The longest name kept for a setting (OpenClaw's label, or its key's last part). */
export const MAX_SETTING_LABEL_CHARS = 80;
/** The most JSON characters one setting's value may take, staged or written. */
export const MAX_SETTING_VALUE_CHARS = 2_000;
/** The longest gateway refusal kept for one setting. */
export const MAX_SETTING_ISSUE_CHARS = 300;
/** The longest revision (`hash`) kept from a write's answer; a longer one identifies nothing. */
export const MAX_SETTING_REVISION_CHARS = 256;

/** What `config.get` sends in place of every secret (section 1.1). */
export const REDACTED_SECRET = "__OPENCLAW_REDACTED__";

/** One setting's value, as JSON. `null` as a staged value removes the setting. */
export type SettingValue =
  | null
  | boolean
  | number
  | string
  | SettingValue[]
  | { [key: string]: SettingValue };

/**
 * A setting's value as one read found it; `set` false when the config doesn't hold it. `other`
 * marks a value kept only as "holds something else": its content stays in the engine (`keptValue`).
 */
export type ReadValue = { value: SettingValue; set: boolean; other?: true };

/** One edit waiting for Save and restart (section 5). */
export type StagedSetting = {
  /** The config key, as `config.schema.lookup` names it. */
  path: string;
  /** What the person reads for it. */
  label: string;
  /** What Save writes. `null` removes it. */
  value: SettingValue;
  /** What the setting held when the person made the edit. */
  baseline: ReadValue;
  /** Another device changed it since the edit: what it holds now. Save waits until it's settled. */
  since?: ReadValue;
  /** OpenClaw's own refusal of this setting, from the last save. */
  issue?: string;
};

/** One write's outcome: a hot change's, or Save and restart's. */
export type SettingsSave = {
  id: string;
  status:
    | "saving"
    | "restarting"
    | "saved"
    | "savedUnconfirmed"
    | "changedSince"
    | "notApplied"
    | "unconfirmed"
    | "unreachable"
    | "failed";
  /** What the write sent, by setting. */
  written: Array<{ path: string; label: string; value: SettingValue }>;
  /** Whether the write restarts OpenClaw. */
  restart: boolean;
  /**
   * After `changedSince`: the settings that read back as something else, and what the foot may
   * keep of what they hold (`keptValue`).
   */
  current: Array<{ path: string; label: string } & ReadValue>;
  /** OpenClaw answered the write: it was saved. */
  acknowledged: boolean;
  /** The saved revision the answer named (`hash`), or null when it named none. */
  revision: string | null;
  error: string | null;
  at: number;
  gatewayId: string | null;
};

export type GatewaySettingsState = {
  /** The gateway the staged edits were made on. */
  gatewayId: string | null;
  staged: StagedSetting[];
  save: SettingsSave | null;
};

export const initialGatewaySettings: GatewaySettingsState = {
  gatewayId: null,
  staged: [],
  save: null,
};

/** What `change` did with an edit. */
/**
 * What `change` did with an edit: it waits (`staged`), left the foot (`unstaged`), was written and
 * a read showed it running (`applied`), was written and not confirmed (`unconfirmed`), or a newer
 * edit of the same setting took its place before it finished (`superseded`).
 */
export type SettingChange = "staged" | "unstaged" | "applied" | "unconfirmed" | "superseded";

export type GatewaySettingsContext = {
  request(method: string, params: unknown): Promise<unknown>;
  get(): GatewaySettingsState;
  update(change: (state: GatewaySettingsState) => GatewaySettingsState): void;
  connected(): boolean;
  admin(): boolean;
  /** The gateway connected now, once named. */
  gatewayNow(): string | null;
  /** The connection's socket number: a read belongs to the socket it was answered on. */
  socketEpoch(): number;
  serverVersion(): string | null;
  now(): number;
  randomId(): string;
  /** Takes credentials out of a gateway's sentence. */
  scrub(text: string): string;
  /** Shorter waits for the read-back (tests): the restart wait and the pause between reads. */
  waits?(): { restartMs: number; pauseMs: number } | undefined;
};

/** Words for running work while OpenClaw restarts, by version (section 7). */
export function restartSentence(version: string | null | undefined): string {
  if (openClawAtLeast(version, 2026, 11, 10))
    return "Saving restarts OpenClaw. Conversations pick up where they left off; tasks a bot started stop and may need starting again.";
  if (openClawAtLeast(version, 2026, 10, 6))
    return "Saving restarts OpenClaw once its bots finish what they're doing, which can take up to 5 minutes.";
  return "Saving restarts OpenClaw. Work running now may be interrupted.";
}

/** The same, said while OpenClaw restarts, after "OpenClaw is restarting to apply …" (section 7). */
export function restartingSentence(version: string | null | undefined): string {
  if (openClawAtLeast(version, 2026, 11, 10))
    return "Conversations pick up where they left off; tasks a bot started stop and may need starting again.";
  if (openClawAtLeast(version, 2026, 10, 6))
    return "It restarts once its bots finish what they're doing, which can take up to 5 minutes.";
  return "Work running now may be interrupted.";
}

/** How long Clawtrate waits for OpenClaw to come back and apply a restart change (section 7). */
export function restartWaitMs(version: string | null | undefined): number {
  // 2026.10.6 drains running work for up to 5 minutes, then starts: a minute more for that.
  return openClawAtLeast(version, 2026, 10, 6) && !openClawAtLeast(version, 2026, 11, 10)
    ? 360_000
    : 60_000;
}

/** A setting's value at `path` in a config object. */
export function valueAt(config: unknown, path: string): ReadValue {
  let node: unknown = config;
  for (const key of path.split(".")) {
    const record = asRecord(node);
    if (!record || Array.isArray(node) || !Object.hasOwn(record, key))
      return { value: null, set: false };
    node = record[key];
  }
  return node === undefined
    ? { value: null, set: false }
    : { value: node as SettingValue, set: true };
}

/**
 * Whether two values are the same JSON. An unset setting matches only a removal; "holds something
 * else" matches only itself.
 */
export function sameValue(a: ReadValue, b: ReadValue): boolean {
  if (a.other || b.other) return a.other === b.other && a.set === b.set;
  if (!a.set || !b.set) return a.set === b.set || (a.value === null && b.value === null);
  return sameJson(a.value, b.value);
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((each, i) => sameJson(each, b[i]))
    );
  const left = asRecord(a);
  const right = asRecord(b);
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

/** What is kept of a value that is neither a switch's nor one of a choice's own values. */
export const OTHER_VALUE: ReadValue = { value: null, set: true, other: true };

/**
 * A value as the foot may keep it (`staged[].since`, `save.current`): a switch's `true` or
 * `false`, or one of a choice's own listed values. Anything else is kept as `OTHER_VALUE`, with
 * no content: no text of the configuration leaves the engine.
 */
export function keptValue(read: ReadValue, control: SettingControl | null | undefined): ReadValue {
  if (!read.set) return { value: null, set: false };
  if (read.other) return OTHER_VALUE;
  const value = read.value;
  return typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (control && control.kind === "choice" && fitsControl(control, value))
    ? { value, set: true }
    : OTHER_VALUE;
}

/** Whether a value carries the redaction marker anywhere: it holds a secret. */
export function holdsSecret(value: unknown): boolean {
  if (value === REDACTED_SECRET) return true;
  if (Array.isArray(value)) return value.some(holdsSecret);
  const record = asRecord(value);
  return record !== null && Object.values(record).some(holdsSecret);
}

/**
 * The settings another part of Clawtrate writes (docs/design/gateway-settings.md section 2, the
 * table "one writer for each setting", which a test reads): All OpenClaw settings never writes
 * them, anything under them, nor a setting that holds one of them. `*` stands for one part of a
 * key (`clawtrate-*` for any part that starts so). Every other setting the gateway's schema has is
 * this engine's.
 */
export const SETTINGS_OWNED_ELSEWHERE: ReadonlyArray<{ path: string; shownIn: string }> = [
  { path: "agents.entries.*", shownIn: "the bot's settings" },
  { path: "agents.entries.*.model", shownIn: "the bot's settings" },
  { path: "agents.entries.*.thinkingDefault", shownIn: "the bot's settings" },
  { path: "auth.*", shownIn: "Accounts" },
  { path: "agents.defaults.model", shownIn: "Default model" },
  { path: "agents.defaults.thinkingDefault", shownIn: "Default model" },
  { path: "agents.entries.*.heartbeat", shownIn: "Check-ins" },
  { path: "agents.entries.*.tools.exec", shownIn: "Computer" },
  { path: "plugins.entries.clawtrate-*", shownIn: "Plugins" },
  { path: "plugins.entries.codex.config.computerUse.enabled", shownIn: "the Computer Use card" },
  { path: "channels.*", shownIn: "Chat apps" },
  { path: "bindings", shownIn: "Chat apps" },
  { path: "commands.ownerAllowFrom", shownIn: "Chat apps" },
];

const partMatches = (pattern: string, part: string) =>
  pattern === "*" ||
  pattern === part ||
  (pattern.endsWith("*") && part.startsWith(pattern.slice(0, -1)));

/** Where a setting another part writes is changed, when `path` is one of them or holds one. */
export function ownedElsewhere(path: string): string | null {
  const parts = path.split(".");
  for (const owned of SETTINGS_OWNED_ELSEWHERE) {
    const pattern = owned.path.replace(/\.\*$/, "").split(".");
    // The setting itself, one under it, or one that holds it: their keys agree as far as both go.
    const shared = Math.min(parts.length, pattern.length);
    if (parts.slice(0, shared).every((part, i) => partMatches(pattern[i]!, part)))
      return owned.shownIn;
  }
  return null;
}

/**
 * Whole subtrees All OpenClaw settings never changes, whatever a version's schema names in them:
 * `gateway` decides whether this app can still reach OpenClaw and who else can; `hooks` opens its
 * webhook endpoint; `plugins` holds plugins' own schemas, which OpenClaw's secret marks don't
 * cover. Named whole, not key by key: a list built from one version lets the next version's new
 * setting through. Each is shown and never changed here until the lock-out ask of
 * gateway-settings.md section 5 exists.
 */
export const CLOSED_SUBTREES = ["gateway", "hooks", "plugins"] as const;

/**
 * Settings outside those subtrees that decide who can reach OpenClaw, held back the same way:
 * MCP Apps opens a listener of its own beside the gateway's.
 */
export const REACH_SETTINGS = ["mcp.apps"] as const;

/** Whether `path` is one of `CLOSED_SUBTREES` or `REACH_SETTINGS`, under one, or holds one. */
export function closedHere(path: string): boolean {
  return [...CLOSED_SUBTREES, ...REACH_SETTINGS].some(
    (each) => path === each || path.startsWith(`${each}.`) || each.startsWith(`${path}.`),
  );
}

/** Key names OpenClaw redacts (`isSensitiveConfigPath`, the same on 2026.10.6 and 2026.11.x). */
const SENSITIVE_KEY_PATTERNS = [
  /token$/i,
  /password/i,
  /secret/i,
  /api.?key/i,
  /encrypt.?key/i,
  /private.?key/i,
  /serviceaccount(?:ref)?$/i,
];
const NOT_SENSITIVE_SUFFIXES = [
  "maxtokens",
  "maxoutputtokens",
  "maxinputtokens",
  "maxcompletiontokens",
  "contexttokens",
  "totaltokens",
  "tokencount",
  "tokenlimit",
  "tokenbudget",
  "passwordfile",
];

/** Whether OpenClaw treats the setting at `path` as a secret by its name, or as a link that can carry one. */
export function sensitiveSettingPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower.includes("localservice.env.")) return true;
  // Links OpenClaw redacts because they can carry a credential (`isSensitiveUrlConfigPath`, the
  // same on 2026.10.6 and 2026.11.x).
  if (
    /\.(?:baseUrl|httpUrl|cdpUrl)$/.test(path) ||
    path.endsWith(".request.proxy.url") ||
    /^(?:nodeHost\.)?mcp\.servers\.(?:\*|[^.]+)\.url$/.test(path)
  )
    return true;
  if (NOT_SENSITIVE_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return false;
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(path));
}

/**
 * A config key Clawtrate writes, spelled one way only: dotted parts of letters, digits, `_` and
 * `-`, none empty, none a list index (all digits), none that reaches a prototype. Brackets,
 * spaces and any other spelling are refused before the gateway is asked.
 */
export function settingPathProblem(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_SETTING_PATH_CHARS)
    return "That isn't a setting Clawtrate can change.";
  const parts = path.split(".");
  if (
    parts.some(
      (part) =>
        !/^[A-Za-z0-9_-]+$/.test(part) ||
        /^\d+$/.test(part) ||
        part === "__proto__" ||
        part === "constructor" ||
        part === "prototype",
    )
  )
    return "That isn't a setting Clawtrate can change.";
  return null;
}

/** The most choices a setting may offer to be changed here. */
export const MAX_CHOICES = 64;

/** A number setting's own bounds, as its schema gives them. */
export type NumberControl = {
  kind: "number";
  /** The schema's type is `integer`. */
  integer: boolean;
  min?: number;
  /** `min` is the schema's `exclusiveMinimum`: the number must be more than it. */
  minExclusive?: boolean;
  max?: number;
  /** `max` is the schema's `exclusiveMaximum`: the number must be less than it. */
  maxExclusive?: boolean;
  multipleOf?: number;
};

/** What a setting's own schema node lets be changed here: a switch, a fixed list of values, or a number. */
export type SettingControl =
  | { kind: "switch" }
  | { kind: "choice"; choices: Array<string | number> }
  | NumberControl;

/** A number's bounds from its node: `minimum`, `maximum`, their exclusive forms and `multipleOf`. */
function numberControlOf(schema: Record<string, unknown>): NumberControl {
  const control: NumberControl = { kind: "number", integer: schema.type === "integer" };
  const finite = (each: unknown): each is number =>
    typeof each === "number" && Number.isFinite(each);
  if (finite(schema.minimum)) control.min = schema.minimum;
  if (
    finite(schema.exclusiveMinimum) &&
    (control.min === undefined || schema.exclusiveMinimum >= control.min)
  ) {
    control.min = schema.exclusiveMinimum;
    control.minExclusive = true;
  }
  if (finite(schema.maximum)) control.max = schema.maximum;
  if (
    finite(schema.exclusiveMaximum) &&
    (control.max === undefined || schema.exclusiveMaximum <= control.max)
  ) {
    control.max = schema.exclusiveMaximum;
    control.maxExclusive = true;
  }
  if (finite(schema.multipleOf) && schema.multipleOf > 0) control.multipleOf = schema.multipleOf;
  return control;
}

/**
 * The control a schema node (as `config.schema.lookup` answers it for that setting) lets this
 * engine change: a boolean, one of a fixed list of plain values (an `enum` of strings or numbers,
 * or alternatives that are each such a `const`), or a number of type `integer` or `number` that
 * lists no values. Null for every other node: no object, list or free text is ever changed here.
 */
export function controlOf(node: unknown): SettingControl | null {
  const schema = asRecord(node);
  if (!schema) return null;
  // A boolean the schema limits to one value (`const`, an `enum` or alternatives) is no switch.
  if (
    schema.type === "boolean" &&
    !("const" in schema) &&
    !("enum" in schema) &&
    !("anyOf" in schema) &&
    !("oneOf" in schema)
  )
    return { kind: "switch" };
  const plain = (each: unknown): each is string | number =>
    typeof each === "string" || (typeof each === "number" && Number.isFinite(each));
  const alternatives = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null;
  // A number whose schema lists its values (`enum`, `const`, alternatives) stays a choice.
  if (
    (schema.type === "integer" || schema.type === "number") &&
    !("enum" in schema) &&
    !("const" in schema) &&
    !("anyOf" in schema) &&
    !("oneOf" in schema)
  )
    return numberControlOf(schema);
  const choices = Array.isArray(schema.enum)
    ? schema.enum
    : alternatives?.map((each) => {
        const record = asRecord(each);
        return record && Object.hasOwn(record, "const") ? record.const : undefined;
      });
  if (!choices || choices.length === 0 || choices.length > MAX_CHOICES || !choices.every(plain))
    return null;
  return { kind: "choice", choices };
}

/** Whether a number is one a number control takes: finite, safe, whole where it must be, in bounds. */
function numberFits(control: NumberControl, value: number): boolean {
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return false;
  if (control.integer && !Number.isInteger(value)) return false;
  if (
    control.min !== undefined &&
    (control.minExclusive ? value <= control.min : value < control.min)
  )
    return false;
  if (
    control.max !== undefined &&
    (control.maxExclusive ? value >= control.max : value > control.max)
  )
    return false;
  if (control.multipleOf !== undefined) {
    const steps = value / control.multipleOf;
    if (Math.abs(steps - Math.round(steps)) > 1e-9) return false;
  }
  return true;
}

/**
 * Whether `value` is one the control takes: `true` or `false`, exactly one of its choices, or a
 * number within its bounds. Nothing of another type.
 */
export function fitsControl(control: SettingControl, value: unknown): boolean {
  if (control.kind === "switch") return typeof value === "boolean";
  if (control.kind === "choice") return control.choices.some((each) => each === value);
  return typeof value === "number" && numberFits(control, value);
}

/**
 * The merge patch that makes `path` hold `next` where it holds `current` now: an object is
 * written key by key, with `null` for each key it no longer has, so nothing another key held
 * survives by merging; an array is written whole and named in `replacePaths`.
 */
export function patchFor(
  path: string,
  current: ReadValue,
  next: SettingValue,
): { patch: RawRecord; replacePaths: string[] } {
  const replacePaths: string[] = [];
  const shape = (at: string, was: unknown, value: SettingValue): SettingValue => {
    if (Array.isArray(value)) {
      replacePaths.push(at);
      return value;
    }
    const record = asRecord(value);
    if (!record) return value;
    const before = asRecord(was) && !Array.isArray(was) ? asRecord(was)! : null;
    const out: Record<string, SettingValue> = {};
    // A key the value no longer has is removed: a merge would keep it.
    if (before)
      for (const key of Object.keys(before)) if (!Object.hasOwn(record, key)) out[key] = null;
    for (const [key, each] of Object.entries(record))
      out[key] = shape(`${at}.${key}`, before?.[key], each as SettingValue);
    // An object replacing a scalar or a list: the merge treats the old value as nothing.
    return out;
  };
  const value = shape(path, current.set ? current.value : undefined, next);
  const parts = path.split(".");
  let patch: RawRecord = { [parts.at(-1)!]: value };
  for (const key of parts.slice(0, -1).reverse()) patch = { [key]: patch };
  return { patch, replacePaths };
}

function mergePatches(a: RawRecord, b: RawRecord): RawRecord {
  const out: RawRecord = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const left = asRecord(out[key]);
    const right = asRecord(value);
    out[key] =
      left && right && !Array.isArray(out[key]) && !Array.isArray(value)
        ? mergePatches(left, right)
        : value;
  }
  return out;
}

/** The waiting edits, less those a write sent as they stand: one edited since stays. */
function withoutWritten(
  staged: StagedSetting[],
  written: ReadonlyArray<{ path: string; value: SettingValue }>,
): StagedSetting[] {
  return staged.filter(
    (each) => !written.some((edit) => edit.path === each.path && sameJson(edit.value, each.value)),
  );
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function certainRefusal(error: unknown): boolean {
  return isCertainRefusal(error) || (error instanceof Error && error.name === "NotSentError");
}

/** The gateway's `details.issues[]`, each with the path it names. */
function issuesOf(error: unknown): Array<{ path: string; message: string }> {
  if (!(error instanceof GatewayProtocolRequestError)) return [];
  const issues = asRecord(error.details)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((each) => {
    const issue = asRecord(each);
    return issue && typeof issue.message === "string"
      ? [{ path: typeof issue.path === "string" ? issue.path : "", message: issue.message }]
      : [];
  });
}

/** Thrown when a change waits on the person: nothing was written. */
export const SINCE_CHANGED =
  "Changed on another device since you started. Choose which value to keep, then save.";
/** Nothing reached OpenClaw. */
export const SETTINGS_NOT_SENT = "Nothing reached OpenClaw, so nothing changed. Try again.";
/** Said for every setting that holds a secret, or would: nothing of the value is kept. */
export const SECRET_REFUSED = "A setting that holds a secret can't be changed here.";
const NOT_ADMIN = "Changing OpenClaw's settings needs admin access.";
export const SAVE_UNDER_WAY = "A save is under way. Try again when it has ended.";
/** A press for a conflict that is no longer the one waiting: nothing changes. */
export const SETTLE_OUT_OF_DATE = "That choice is out of date. Look at the change again.";
/** A change that applies at once, made from a value another device has changed since. */
export const CHANGED_SINCE_SHOWN =
  "Changed on another device since this was shown. Nothing was changed.";
const UNKNOWN_SETTING = "OpenClaw doesn't have that setting.";
/** A lookup that failed for any reason but "no such setting": nothing unchecked waits. */
export const NOT_CHECKED =
  "Clawtrate couldn't check this setting with OpenClaw. Nothing was changed.";
/** Every setting but a switch or a choice, and every value that isn't one it takes. */
export const CANT_CHANGE_HERE = "Clawtrate can't change that setting here yet.";
/** More settings changed at once than are followed. */
const TOO_MANY_EDITS = "Too many changes are under way. Try again in a moment.";
/** The most settings with an edit under way at once. */
export const MAX_EDITS_UNDER_WAY = 32;
/** The settings whose control the engine keeps, to say a value in the foot (`keptValue`). */
export const MAX_KEPT_CONTROLS = 2 * MAX_STAGED_SETTINGS + MAX_EDITS_UNDER_WAY;
/** The reload kinds OpenClaw answers (`config.schema.lookup`'s `reloadKind`); any other is unknown. */
const RELOAD_KINDS = ["restart", "hot", "none"];
/** Said when All OpenClaw settings can't be read, whatever went wrong. */
export const SEARCH_FAILED = "Clawtrate couldn't read OpenClaw's settings. Try again.";
/** Said in place of OpenClaw's words when they aren't safe to show. */
export const REFUSED = "OpenClaw refused this change. Nothing was changed.";
/** What was waiting changed while a save read the config: nothing is sent. */
export const WAITING_CHANGED = "The changes waiting changed while saving. Nothing was changed.";
/** A change over or under a setting already waiting. */
export const overlapsWaiting = (label: string) =>
  `${label} is waiting to be saved and overlaps this change. Save or discard it first.`;
/**
 * An error as it may cross the bridge: OpenClaw's own words never do (a refusal is the fixed
 * sentence); every other error is one of Clawtrate's own sentences.
 */
function kept(error: unknown): Error {
  return new Error(error instanceof GatewayProtocolRequestError ? REFUSED : errorText(error));
}

export class GatewaySettingsEngine {
  /** Bumped when another gateway is here: a write under way publishes nothing more. */
  private resets = 0;
  /** Taken before a save's fresh read, or a change's write, and held to its end: one at a time. */
  private writing = false;
  /** The gateway's settings from its schema, read once per connection (by its socket number). */
  private schemaSettings: SchemaSetting[] = [];
  /** The socket number the schema was read on; null before it is read. */
  private schemaEpoch: number | null = null;
  /** The schema named more settings than are kept (`MAX_INDEXED_SETTINGS`). */
  private schemaMore = false;
  /**
   * The control of each setting with an edit waiting, written or under way, from its lookup: what
   * the foot may say of its value (`keptValue`). Let go on another gateway.
   */
  private readonly controls = new Map<string, SettingControl | null>();
  /** Each listed setting's `reloadKind`, looked up when it is first shown on that connection. */
  private readonly reloads = new Map<string, string | null>();
  /** The newest edit received for each setting with one under way: an older one changes nothing. */
  private readonly latest = new Map<string, number>();
  /** The edits received, counted. */
  private edits = 0;

  private readonly ctx: GatewaySettingsContext;

  constructor(ctx: GatewaySettingsContext) {
    this.ctx = ctx;
  }

  private requireAdmin(): void {
    if (!this.ctx.connected()) throw new Error("Not connected to the gateway.");
    if (!this.ctx.admin()) throw new Error(NOT_ADMIN);
  }

  /** A fresh `config.get`, refused unless it carries a revision to save against. */
  private async read(): Promise<RawRecord & { config: RawRecord; hash: string }> {
    const read = asRecord(await this.ctx.request("config.get", {}));
    if (
      !read ||
      read.valid === false ||
      !asRecord(read.config) ||
      typeof read.hash !== "string" ||
      !read.hash
    )
      throw new Error("OpenClaw didn't provide a configuration revision to save against.");
    return read as RawRecord & { config: RawRecord; hash: string };
  }

  /** The setting's hint, its children and how a change to it applies (`config.schema.lookup`). */
  private async lookup(path: string): Promise<{
    kind: string | null;
    label: string | null;
    sensitive: boolean;
    missing: boolean;
    failed: boolean;
    /** The setting the answer names: exactly the one asked for, or the edit is refused. */
    path: string | null;
    /** What its own schema node lets be changed here. */
    control: SettingControl | null;
  }> {
    let missing = false;
    let failed = false;
    const answer = await this.ctx
      .request("config.schema.lookup", { path })
      .then(asRecord, (error) => {
        missing = /path not found/i.test(errorText(error));
        failed = !missing;
        return null;
      });
    if (!missing && !answer) failed = true;
    const hint = asRecord(answer?.hint);
    // Only a kind the engine knows is kept: any other is unknown.
    const kind =
      typeof answer?.reloadKind === "string" && RELOAD_KINDS.includes(answer.reloadKind)
        ? answer.reloadKind
        : null;
    const label = typeof hint?.label === "string" && hint.label.trim() ? hint.label.trim() : null;
    return {
      kind,
      label,
      sensitive: hint?.sensitive === true,
      missing,
      failed,
      path: typeof answer?.path === "string" ? answer.path : null,
      control: controlOf(answer?.schema),
    };
  }

  /**
   * One edit from a control, with `shown`, the value the control was drawn from. A setting that
   * applies at once is written now, on its own; one that restarts OpenClaw (or whose reload kind
   * can't be read, or any while reload is off) waits in the foot with its baseline. An edit back
   * to its baseline takes it out of the foot. When the gateway holds something other than what
   * was shown, the edit waits with both values; one that applies at once is refused.
   */
  async change(
    path: string,
    value: SettingValue,
    shown: ReadValue,
    label?: string | null,
    beforeSend?: (sent: boolean) => void,
  ): Promise<SettingChange> {
    // The newest edit of a setting wins: from the moment it arrives, any older one still under way
    // changes nothing when it finishes.
    if (!this.latest.has(path) && this.latest.size >= MAX_EDITS_UNDER_WAY)
      throw new Error(TOO_MANY_EDITS);
    const edit = (this.edits += 1);
    this.latest.set(path, edit);
    const newest = () => this.latest.get(path) === edit;
    try {
      return await this.changeNow(path, value, shown, label, beforeSend, newest);
    } catch (error) {
      if (!newest()) return "superseded";
      throw kept(error);
    } finally {
      if (newest()) this.latest.delete(path);
    }
  }

  private async changeNow(
    path: string,
    value: SettingValue,
    shown: ReadValue,
    label?: string | null,
    beforeSend?: (sent: boolean) => void,
    newest: () => boolean = () => true,
  ): Promise<SettingChange> {
    this.requireAdmin();
    const problem = settingPathProblem(path);
    if (problem) throw new Error(problem);
    const owner = ownedElsewhere(path);
    if (owner) throw new Error(`This setting is changed in ${owner}.`);
    this.refuseOverlap(path);
    // Only a switch's `true` or `false`, or one plain value of a choice, is ever taken: no object,
    // list or free text reaches the engine, so nothing in a value is a secret to look for.
    const plain = (each: unknown) =>
      typeof each === "boolean" ||
      (typeof each === "number" && Number.isFinite(each)) ||
      (typeof each === "string" && each.length <= MAX_SETTING_LABEL_CHARS);
    // "Holds something else" (`OTHER_VALUE`) is what a row shows of a value that is neither: a
    // choice made from it replaces it.
    if (!plain(value) || (shown.set && !shown.other && !plain(shown.value)))
      throw new Error(CANT_CHANGE_HERE);
    // A setting the schema or OpenClaw's key-name rules mark a secret: refused on the setting.
    if (sensitiveSettingPath(path)) throw new Error(SECRET_REFUSED);
    if (this.writing || this.saveUnderWay()) throw new Error(SAVE_UNDER_WAY);
    const gatewayId = this.ctx.gatewayNow();
    const resets = this.resets;
    beforeSend?.(false);
    const [read, hint] = await Promise.all([this.read(), this.lookup(path)]);
    beforeSend?.(false);
    if (this.resets !== resets || this.ctx.gatewayNow() !== gatewayId)
      throw new Error("The connection changed before saving.");
    if (hint.missing) throw new Error(UNKNOWN_SETTING);
    // A setting whose schema couldn't be read can't be checked: nothing unchecked waits.
    if (hint.failed) throw new Error(NOT_CHECKED);
    // The answer names exactly the setting asked for, or nothing is changed: one spelling only.
    if (hint.path !== path) throw new Error(CANT_CHANGE_HERE);
    if (hint.sensitive) throw new Error(SECRET_REFUSED);
    const current = valueAt(read.config, path);
    // A switch, a choice or a number, by its own schema node, and what is sent one of the values
    // it takes, by this fresh lookup's own list or bounds. What the screen showed is one of them,
    // any number for a number (one out of bounds is replaced), or "something else"; what OpenClaw
    // holds now is compared as the foot keeps it (`keptValue`).
    const control = hint.control;
    const showable = (each: unknown) =>
      control?.kind === "number"
        ? typeof each === "number" && Number.isFinite(each)
        : control !== null && fitsControl(control, each);
    if (
      !control ||
      !fitsControl(control, value) ||
      (shown.set && !shown.other && !showable(shown.value))
    )
      throw new Error(CANT_CHANGE_HERE);
    const kept = keptValue(current, control);
    beforeSend?.(false);
    if (this.resets !== resets) throw new Error("The connection changed before saving.");
    // A newer edit of this setting arrived while this one looked it up: it has the say.
    if (!newest()) return "superseded";
    this.remember(path, control);
    const name = cut(
      label?.trim() || hint.label || path.split(".").at(-1)!,
      MAX_SETTING_LABEL_CHARS,
    );
    const reloadOff = asRecord(asRecord(read.config.gateway)?.reload)?.mode === "off";
    const restart = reloadOff || (hint.kind !== "hot" && hint.kind !== "none");
    if (!restart) {
      // Written at once, so only from what the screen showed: another device's value isn't lost.
      if (!sameValue(kept, shown)) throw new Error(CHANGED_SINCE_SHOWN);
      if (this.writing || this.saveUnderWay()) throw new Error(SAVE_UNDER_WAY);
      this.writing = true;
      let id: string | null;
      try {
        id = await this.write([{ path, label: name, value }], read, false, beforeSend);
      } finally {
        if (this.resets === resets) this.writing = false;
      }
      // A choice for this setting that waited is replaced by the one written now: it is retired.
      if (this.resets === resets)
        this.ctx.update((state) => ({
          ...state,
          staged: state.staged.filter((each) => each.path !== path),
        }));
      // Applied only when a read showed it running; otherwise said as not confirmed.
      const save = this.ctx.get().save;
      return save?.id === id && save.status === "saved" ? "applied" : "unconfirmed";
    }
    this.refuseOverlap(path);
    // Still the connection the screen was drawn on, as the edit is kept.
    beforeSend?.(false);
    const staged = this.ctx.get().staged;
    const earlier = staged.find((each) => each.path === path);
    // The baseline is what the person saw: the gateway's value now never takes its place.
    const baseline = earlier?.baseline ?? shown;
    // What another device holds there now is kept only as a switch's or a listed choice's value.
    const since = earlier?.since ?? (sameValue(kept, baseline) ? undefined : kept);
    const back = sameValue({ value, set: value !== null }, baseline);
    if (!earlier && back) return "unstaged";
    if (!earlier && staged.length >= MAX_STAGED_SETTINGS)
      throw new Error(`At most ${MAX_STAGED_SETTINGS} changes can wait for one save.`);
    this.ctx.update((state) => {
      const rest = state.staged.filter((each) => each.path !== path);
      const edit: StagedSetting = {
        path,
        label: name,
        value,
        baseline,
        ...(since ? { since } : {}),
      };
      return {
        ...state,
        gatewayId,
        staged: back ? rest : [...rest, edit],
        // A new edit starts a new save: the last one's line has said what it had to.
        save: state.save && !this.saveUnderWay() ? null : state.save,
      };
    });
    return back ? "unstaged" : "staged";
  }

  /**
   * Keeps `path`'s control while an edit of it waits, is written or is under way: one whose choices
   * are longer than a label is kept as none, so only a boolean of it is said.
   */
  private remember(path: string, control: SettingControl): void {
    const short =
      control.kind !== "choice" ||
      (control.choices.length <= MAX_CHOICES &&
        control.choices.every((each) => String(each).length <= MAX_SETTING_LABEL_CHARS));
    this.controls.delete(path);
    this.controls.set(path, short ? control : null);
    if (this.controls.size <= MAX_KEPT_CONTROLS) return;
    const state = this.ctx.get();
    const needed = (key: string) =>
      this.latest.has(key) ||
      state.staged.some((each) => each.path === key) ||
      (state.save?.written ?? []).some((each) => each.path === key);
    for (const key of [...this.controls.keys()])
      if (this.controls.size > MAX_KEPT_CONTROLS && !needed(key)) this.controls.delete(key);
  }

  /**
   * A change over or under a setting already waiting is refused: each waiting setting is written
   * with exactly the value chosen for it.
   */
  private refuseOverlap(path: string): void {
    const other = this.ctx
      .get()
      .staged.find(
        (each) =>
          each.path !== path &&
          (each.path.startsWith(`${path}.`) || path.startsWith(`${each.path}.`)),
      );
    if (other) throw new Error(overlapsWaiting(other.label));
  }

  /**
   * Every staged edit is set aside; nothing is written. Refused while a save holds its latch: the
   * foot never shows the changes gone while a save of them goes out.
   */
  discard(): void {
    if (this.writing || this.saveUnderWay()) throw new Error(SAVE_UNDER_WAY);
    this.ctx.update((state) => ({ ...state, staged: [] }));
  }

  /**
   * A staged setting another device changed since: `mine` keeps the person's value, now against
   * what is there; `theirs` drops the edit, leaving the other device's value. The press names the
   * conflict it answers (the other device's value and the edit's own): for any other, nothing
   * changes and the one waiting stays on screen.
   */
  settle(
    path: string,
    keep: "mine" | "theirs",
    since: ReadValue,
    value: SettingValue,
    sameConnection?: (sent: boolean) => void,
  ): void {
    sameConnection?.(false);
    if (this.writing || this.saveUnderWay()) throw new Error(SAVE_UNDER_WAY);
    const edit = this.ctx.get().staged.find((each) => each.path === path);
    if (!edit?.since) throw new Error("That change has nothing to settle.");
    if (!sameValue(edit.since, since) || !sameJson(edit.value, value))
      throw new Error(SETTLE_OUT_OF_DATE);
    const settled = edit.since;
    this.ctx.update((state) => ({
      ...state,
      staged:
        keep === "theirs"
          ? state.staged.filter((each) => each.path !== path)
          : state.staged.map((each) => {
              if (each.path !== path) return each;
              const { since: _, ...rest } = each;
              return { ...rest, baseline: settled };
            }),
    }));
  }

  /** Save and restart: every staged edit, in one write, unless another device changed one since. */
  async save(beforeSend?: (sent: boolean) => void): Promise<void> {
    try {
      await this.saveNow(beforeSend);
    } catch (error) {
      throw kept(error);
    }
  }

  private async saveNow(beforeSend?: (sent: boolean) => void): Promise<void> {
    this.requireAdmin();
    if (this.writing || this.saveUnderWay()) throw new Error(SAVE_UNDER_WAY);
    const staged = this.ctx.get().staged;
    if (staged.length === 0) throw new Error("Nothing to save.");
    if (staged.some((each) => each.since)) throw new Error(SINCE_CHANGED);
    if (this.ctx.get().gatewayId !== null && this.ctx.gatewayNow() !== this.ctx.get().gatewayId)
      throw new Error("These changes were made on another gateway.");
    // Taken before the read: a second press while this one reads is refused and sends nothing.
    const resets = this.resets;
    this.writing = true;
    try {
      beforeSend?.(false);
      const read = await this.read();
      beforeSend?.(false);
      if (this.resets !== resets) throw new Error("The connection changed before saving.");
      // Each staged setting must still hold the value the person started from (section 5).
      // Told by what the foot may keep of it: another device's value is never kept as it is.
      const moved = staged.flatMap((each) => {
        const now = keptValue(valueAt(read.config, each.path), this.controls.get(each.path));
        return sameValue(now, each.baseline) ? [] : [{ path: each.path, now }];
      });
      if (moved.length > 0) {
        this.ctx.update((state) => ({
          ...state,
          staged: state.staged.map((each) => {
            const found = moved.find((m) => m.path === each.path);
            return found ? { ...each, since: found.now } : each;
          }),
        }));
        throw new Error(SINCE_CHANGED);
      }
      if (staged.some((each) => holdsSecret(valueAt(read.config, each.path).value)))
        throw new Error(SECRET_REFUSED);
      // Each waiting setting is checked once more against the owners before the patch is built.
      for (const each of staged) {
        const problem = settingPathProblem(each.path);
        if (problem) throw new Error(problem);
        const owner = ownedElsewhere(each.path);
        if (owner) throw new Error(`This setting is changed in ${owner}.`);
      }
      // What is sent is what waits at the moment it leaves: nothing the foot no longer shows.
      const sending = staged.map(({ path, value }) => ({ path, value }));
      const stillWaiting = () => {
        const now = this.ctx.get().staged;
        return (
          now.length === sending.length &&
          now.every(
            (each, i) =>
              !each.since &&
              each.path === sending[i]!.path &&
              sameJson(each.value, sending[i]!.value),
          )
        );
      };
      if (!stillWaiting()) throw new Error(WAITING_CHANGED);
      await this.write(
        staged.map(({ path, label, value }) => ({ path, label, value })),
        read,
        true,
        beforeSend,
        stillWaiting,
      );
    } finally {
      if (this.resets === resets) this.writing = false;
    }
  }

  private saveUnderWay(): boolean {
    const status = this.ctx.get().save?.status;
    return status === "saving" || status === "restarting";
  }

  /**
   * One `config.patch` of `edits` against `read`, then the read-back. Never sent twice. The caller
   * holds the latch (`writing`).
   */
  private async write(
    edits: SettingsSave["written"],
    read: RawRecord & { config: RawRecord; hash: string },
    restart: boolean,
    beforeSend?: (sent: boolean) => void,
    stillWaiting: () => boolean = () => true,
  ): Promise<string | null> {
    const ctx = this.ctx;
    const resets = this.resets;
    const gatewayId = ctx.gatewayNow();
    const retired = () => this.resets !== resets;
    let patch: RawRecord = {};
    const replacePaths: string[] = [];
    for (const edit of edits) {
      const made = patchFor(edit.path, valueAt(read.config, edit.path), edit.value);
      patch = mergePatches(patch, made.patch);
      replacePaths.push(...made.replacePaths);
    }
    // Admin access is looked at again after the read, right before the write: once it has gone,
    // nothing is sent and the changes keep waiting.
    if (!ctx.connected()) throw new Error("Not connected to the gateway.");
    if (!ctx.admin()) throw new Error(NOT_ADMIN);
    const save: SettingsSave = {
      id: ctx.randomId(),
      status: "saving",
      written: edits,
      restart,
      current: [],
      acknowledged: false,
      revision: null,
      error: null,
      at: ctx.now(),
      gatewayId,
    };
    let acknowledged = false;
    let reply: RawRecord | null = null;
    if (!stillWaiting()) throw new Error(WAITING_CHANGED);
    ctx.update((state) => ({ ...state, save }));
    try {
      beforeSend?.(false);
      if (!stillWaiting()) throw new Error(WAITING_CHANGED);
    } catch (error) {
      ctx.update((state) => ({ ...state, save: null }));
      throw error;
    }
    try {
      reply = asRecord(
        await ctx.request("config.patch", {
          raw: JSON.stringify(patch),
          baseHash: read.hash,
          ...(replacePaths.length > 0 ? { replacePaths } : {}),
        }),
      );
      acknowledged = true;
    } catch (error) {
      if (!certainRefusal(error)) {
        // An answer from an earlier gateway or connection removes nothing of this one's.
        if (retired()) return null;
        // The answer was lost: the write may have landed. It is read back, never sent again.
        ctx.update((state) => ({ ...state, staged: withoutWritten(state.staged, edits) }));
      } else {
        if (retired()) throw kept(error);
        const said = errorText(error);
        const stale = /changed since last load|config changed/i.test(said);
        const issues = issuesOf(error);
        const unsent = error instanceof Error && error.name === "NotSentError";
        const issueFor = (path: string) =>
          issues.find((issue) => issue.path === path || issue.path.startsWith(`${path}.`))?.message;
        const placed = issues.some((issue) =>
          edits.some((edit) => issueFor(edit.path) === issue.message),
        );
        const line = unsent
          ? SETTINGS_NOT_SENT
          : stale
            ? "Changed on another device while saving. Nothing was changed."
            : placed
              ? REFUSED
              : REFUSED;
        ctx.update((state) => ({
          ...state,
          staged: state.staged.map((each) => {
            const issue = issueFor(each.path);
            const { issue: _, ...rest } = each;
            return issue ? { ...rest, issue: REFUSED } : rest;
          }),
          save: { ...save, status: "failed", error: line, at: ctx.now() },
        }));
        // Only the line kept crosses the bridge: never the gateway's own error, not even as a cause.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(line);
      }
    }
    if (retired()) return null;
    const requiresRestart = asRecord(
      asRecord(asRecord(reply?.sentinel)?.payload)?.stats,
    )?.requiresRestart;
    const restarting =
      acknowledged &&
      reply?.noop !== true &&
      (requiresRestart === true || (requiresRestart === undefined && restart));
    // The revision this write saved: the answer's `hash`, or for a no-op the one it was sent
    // against. Only a read that shows it running says the change applied.
    const named =
      reply?.noop === true ? read.hash : typeof reply?.hash === "string" ? reply.hash : null;
    const revision = named !== null && named.length <= MAX_SETTING_REVISION_CHARS ? named : null;
    ctx.update((state) => ({
      ...state,
      // What was sent is no longer waiting; an edit made while it was sent keeps waiting.
      staged: withoutWritten(state.staged, edits),
      save: {
        ...save,
        status: restarting ? "restarting" : "saving",
        restart: restarting || (!acknowledged && restart),
        acknowledged,
        revision: acknowledged ? revision : null,
        at: ctx.now(),
      },
    }));
    await this.readBack(
      save.id,
      edits,
      acknowledged,
      acknowledged ? revision : null,
      restarting || (!acknowledged && restart),
      retired,
    );
    return save.id;
  }

  /**
   * Read back on the same gateway until a read shows this write's own revision running with what
   * this device wrote, or the wait ends. Nothing is said that no read established: without the
   * answer, or without the gateway's revisions, the line says it can't confirm.
   */
  private async readBack(
    id: string,
    edits: SettingsSave["written"],
    acknowledged: boolean,
    revision: string | null,
    restart: boolean,
    retired: () => boolean,
  ): Promise<void> {
    const ctx = this.ctx;
    const gatewayId = ctx.get().save?.gatewayId ?? null;
    const named = () => gatewayId === null || ctx.gatewayNow() === gatewayId;
    const waitMs =
      ctx.waits?.()?.restartMs ?? (restart ? restartWaitMs(ctx.serverVersion()) : 20_000);
    const started = ctx.now();
    let goneAt: number | null = null;
    let unapplied = false;
    const pause = () =>
      new Promise<void>((done) =>
        setTimeout(done, ctx.waits?.()?.pauseMs ?? (restart ? 500 : 200)),
      );
    const finish = (change: Partial<SettingsSave>) =>
      ctx.update((state) =>
        state.save?.id === id
          ? { ...state, save: { ...state.save, ...change, at: ctx.now() } }
          : state,
      );
    for (let reads = 0; reads < 2_000; reads += 1) {
      if (retired()) return;
      if (ctx.now() - (goneAt ?? started) > waitMs) break;
      if (!ctx.connected() || !named()) {
        goneAt ??= ctx.now();
        unapplied = false;
        await pause();
        continue;
      }
      const epoch = ctx.socketEpoch();
      const read = await ctx.request("config.get", {}).then(asRecord, () => null);
      if (retired()) return;
      const config = asRecord(read?.config);
      if (
        read &&
        config &&
        read.valid !== false &&
        ctx.connected() &&
        named() &&
        epoch === ctx.socketEpoch()
      ) {
        // A lost answer: matching settings show what is there now, not whose write it is.
        if (!acknowledged) return finish({ status: "unconfirmed" });
        const mismatched = edits.filter(
          (edit) =>
            !sameValue(valueAt(config, edit.path), { value: edit.value, set: edit.value !== null }),
        );
        const saved = read.configRevisionHash;
        const running = read.appliedConfigHash;
        const revisions =
          typeof saved === "string" &&
          saved !== "" &&
          typeof running === "string" &&
          running !== "";
        if (revision === null || read.hash === revision) {
          if (revision !== null && revisions && saved === running)
            return finish({ status: mismatched.length === 0 ? "saved" : "unconfirmed" });
          if (revision !== null && revisions) {
            unapplied = true;
            await pause();
            continue;
          }
          // No revision to tell by: what was saved reads back, and that is all that is said.
          return finish({ status: mismatched.length === 0 ? "savedUnconfirmed" : "unconfirmed" });
        }
        // Another write has saved since this one.
        if (mismatched.length === 0) return finish({ status: "savedUnconfirmed" });
        return finish({
          status: "changedSince",
          current: mismatched.map((edit) => ({
            path: edit.path,
            label: edit.label,
            ...keptValue(valueAt(config, edit.path), this.controls.get(edit.path)),
          })),
        });
      }
      await pause();
    }
    if (retired()) return;
    if (unapplied && ctx.connected() && named()) finish({ status: "notApplied" });
    else finish({ status: ctx.connected() && named() ? "unconfirmed" : "unreachable" });
  }

  /**
   * The connection is back. A save whose read-back ended without reaching OpenClaw is read once
   * more, so its line says what OpenClaw holds now (section 7); nothing is written again.
   */
  onHello(): void {
    const save = this.ctx.get().save;
    if (save?.status !== "unreachable" || this.writing) return;
    const resets = this.resets;
    this.writing = true;
    void this.readBack(
      save.id,
      save.written,
      save.acknowledged,
      save.revision,
      false,
      () => this.resets !== resets,
    )
      .catch(() => undefined)
      .finally(() => {
        if (this.resets === resets) this.writing = false;
      });
  }

  /**
   * All OpenClaw settings: the settings that match `query`, each with its value only where it may
   * be shown (a secret's, never), its reload kind, and whether a control is offered. Reads only.
   */
  async search(
    query: string,
    beforeSend?: (sent: boolean) => void,
  ): Promise<Omit<SettingsSearch, "stamp">> {
    try {
      return await this.searchNow(query, beforeSend);
    } catch (error) {
      throw kept(error);
    }
  }

  private async searchNow(
    query: string,
    beforeSend?: (sent: boolean) => void,
  ): Promise<Omit<SettingsSearch, "stamp">> {
    const { resets, epoch } = await this.schemaNow(beforeSend);
    const settings = this.schemaSettings;
    const found = searchSettings(settings, cut(query, MAX_SETTINGS_QUERY_CHARS));
    const read = asRecord(await this.ctx.request("config.get", {}));
    const config = asRecord(read?.config);
    if (!read || !config || read.valid === false)
      throw new Error("OpenClaw didn't provide its settings.");
    await Promise.all(
      found.shown
        .filter((each) => !this.reloads.has(each.path))
        .map(async (each) => {
          const hint = await this.lookup(each.path);
          if (this.reloads.size < MAX_INDEXED_SETTINGS)
            this.reloads.set(each.path, hint.failed || hint.missing ? null : hint.kind);
        }),
    );
    beforeSend?.(false);
    if (this.resets !== resets || this.ctx.socketEpoch() !== epoch)
      throw new Error("The connection changed before the settings were read.");
    return {
      rows: found.shown.map((each) =>
        rowOf(each, valueAt(config, each.path), this.reloads.get(each.path) ?? null),
      ),
      groups: found.groups,
      matched: found.matched,
      total: settings.length,
      more: this.schemaMore,
    };
  }

  /** The schema's settings, read once per connection (by its socket number). */
  private async schemaNow(
    beforeSend?: (sent: boolean) => void,
  ): Promise<{ resets: number; epoch: number }> {
    if (!this.ctx.connected()) throw new Error("Not connected to the gateway.");
    const resets = this.resets;
    const epoch = this.ctx.socketEpoch();
    beforeSend?.(false);
    if (this.schemaEpoch !== epoch) {
      const answer = await this.ctx.request("config.schema", {});
      beforeSend?.(false);
      if (this.resets !== resets || this.ctx.socketEpoch() !== epoch)
        throw new Error("The connection changed before the settings were read.");
      const index = indexSchema(answer);
      this.schemaSettings = index.settings;
      this.schemaMore = index.more;
      this.schemaEpoch = epoch;
      this.reloads.clear();
    }
    return { resets, epoch };
  }

  /**
   * The setting All OpenClaw settings lists at `path` on this connection, exactly as its row was
   * made, or null when the schema lists none there: what the bridge's command judges a change by.
   */
  async listed(path: string, beforeSend?: (sent: boolean) => void): Promise<SchemaSetting | null> {
    try {
      await this.schemaNow(beforeSend);
    } catch (error) {
      throw kept(error);
    }
    return this.schemaSettings.find((each) => each.path === path) ?? null;
  }

  /** Another gateway is here: nothing staged or under way belongs to it. */
  reset(): void {
    this.resets += 1;
    this.writing = false;
    this.schemaSettings = [];
    this.schemaEpoch = null;
    this.schemaMore = false;
    this.reloads.clear();
    this.controls.clear();
    this.ctx.update(() => initialGatewaySettings);
  }

  /** The connection named its gateway: edits made on another are let go. */
  onGateway(id: string): void {
    const state = this.ctx.get();
    if (state.gatewayId !== null && state.gatewayId !== id) this.reset();
  }
}
