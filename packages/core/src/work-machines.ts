// Settings › Computers on the engine in use: a code for another computer to join it and run its
// bots, and Remove. The computers themselves are the shell's (`ClawtrateState.workMachines`).

import { PIN_PATTERN, savedEngineUrl } from "./engine-address.ts";
import type { KeyMissing } from "./phone-wifi.ts";

/**
 * A work code as `machine.code.create` made it, good once until `expiresAt`, with what the joining
 * computer needs to reach the engine: its host (null when it named none), the pin for one on the
 * local network, the engine's key, and the engine's id.
 */
export type WorkCode =
  | {
      kind: "made";
      code: string;
      expiresAt: number;
      host: string | null;
      pin?: string;
      key?: string;
      engineId: string;
    }
  | KeyMissing
  | { kind: "failed" };

export type WorkMachineRemoval = { kind: "removed" } | { kind: "failed" };

/** Only on the private desktop channel. Never return the address, key or session token. */
export type LocalWorkHome = { id: string; name: string };
export type LocalWorkRequest = { kind: "read" } | { kind: "leave"; home: LocalWorkHome };
export type LocalWorkResult = LocalWorkHome | null | "unavailable";

/** Clipboard text only. No URL scheme, link handler, or fallback to pairing. */
const WORK_PREFIX = "Clawtrate-work-1|";
/** Keep even an unfinished invitation off the ordinary setup-link path. */
export const isWorkInvitationText = (text: string): boolean =>
  text.trimStart().startsWith(WORK_PREFIX);
export type WorkInvitation = {
  host: string;
  engineId: string;
  code: string;
  via: "pin" | "key";
  fingerprint: string;
};

export function readWorkInvitation(value: unknown): WorkInvitation | null {
  if (typeof value !== "string" || value.length > 512) return null;
  const text = value.trim();
  if (!isWorkInvitationText(text)) return null;
  const fields = text.slice(WORK_PREFIX.length).split("|");
  const [host, engineId, via, fingerprint, code] = fields;
  if (
    fields.length !== 5 ||
    !host ||
    host.length > 261 ||
    !savedEngineUrl(host, false) ||
    /^(?:localhost(?::|$)|127\.|\[::ffff:7f[\da-f]{2}:)/i.test(host) ||
    !engineId ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(engineId) ||
    (via !== "key" && via !== "pin") ||
    !fingerprint ||
    !PIN_PATTERN.test(fingerprint) ||
    !code ||
    !/^[A-Z2-7]{20}$/.test(code)
  )
    return null;
  return { host, engineId, via, fingerprint, code };
}

export function workInvitation({
  host,
  engineId,
  code,
  pin,
  key,
}: Extract<WorkCode, { kind: "made" }>): string | null {
  if (!host || (!pin && !key) || (pin !== undefined && key !== undefined && pin !== key))
    return null;
  const text =
    WORK_PREFIX + [host, engineId, pin === undefined ? "key" : "pin", pin ?? key, code].join("|");
  return readWorkInvitation(text) ? text : null;
}

export type WorkJoinResult =
  | "joined"
  | "unconfirmed"
  | "leaving"
  | "occupied"
  | "unavailable"
  | "failed";
