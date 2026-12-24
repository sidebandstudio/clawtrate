// OpenClaw's own settings, changed from Clawtrate's Settings (docs/design/gateway-settings.md
// sections 2 and 5): a setting's value, the keys Clawtrate writes, and what a setting's own schema
// lets be changed here.

import type { GatewayStamp } from "./types.ts";

/**
 * Where a settings screen was drawn: the gateway, the host's target and the connection's hello
 * count (`ConnectionState.hello`), which two connections never share, unlike a clock value.
 */
export type SettingsStamp = GatewayStamp & { hello: number };

/** The longest config key Clawtrate stages or writes. */
export const MAX_SETTING_PATH_CHARS = 200;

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

/** What `change` did with an edit. */
/**
 * What `change` did with an edit: it waits (`staged`), left the foot (`unstaged`), was written and
 * a read showed it running (`applied`), was written and not confirmed (`unconfirmed`), or a newer
 * edit of the same setting took its place before it finished (`superseded`).
 */
export type SettingChange = "staged" | "unstaged" | "applied" | "unconfirmed" | "superseded";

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

/** Said for every setting that holds a secret, or would: nothing of the value is kept. */
export const SECRET_REFUSED = "A setting that holds a secret can't be changed here.";
/** Every setting but a switch or a choice, and every value that isn't one it takes. */
export const CANT_CHANGE_HERE = "Clawtrate can't change that setting here yet.";
