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

import { openClawAtLeast } from "./gateway-version.ts";
import { asRecord } from "./mapping.ts";
import type { GatewayStamp } from "./types.ts";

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

/** What `change` did with an edit. */
/**
 * What `change` did with an edit: it waits (`staged`), left the foot (`unstaged`), was written and
 * a read showed it running (`applied`), was written and not confirmed (`unconfirmed`), or a newer
 * edit of the same setting took its place before it finished (`superseded`).
 */
export type SettingChange = "staged" | "unstaged" | "applied" | "unconfirmed" | "superseded";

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

/** Whether a value carries the redaction marker anywhere: it holds a secret. */
export function holdsSecret(value: unknown): boolean {
  if (value === REDACTED_SECRET) return true;
  if (Array.isArray(value)) return value.some(holdsSecret);
  const record = asRecord(value);
  return record !== null && Object.values(record).some(holdsSecret);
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

/** Thrown when a change waits on the person: nothing was written. */
export const SINCE_CHANGED =
  "Changed on another device since you started. Choose which value to keep, then save.";
/** Said for every setting that holds a secret, or would: nothing of the value is kept. */
export const SECRET_REFUSED = "A setting that holds a secret can't be changed here.";
export const SAVE_UNDER_WAY = "A save is under way. Try again when it has ended.";
/** A press for a conflict that is no longer the one waiting: nothing changes. */
export const SETTLE_OUT_OF_DATE = "That choice is out of date. Look at the change again.";
/** Every setting but a switch or a choice, and every value that isn't one it takes. */
export const CANT_CHANGE_HERE = "Clawtrate can't change that setting here yet.";
