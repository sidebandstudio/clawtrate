// "Connect a phone" (F-506; docs/design/setup.md §12): a limited setup code made through the
// gateway's own `device.pair.setupCode`, after the host's dialog, and what became of it
// (`device.pair.setupStatus`). Plain functions over what the gateway answered; the client calls
// them (`makePhoneCode`, `readPhoneCodeUse`).
//
// A code is a credential. It goes back only as the answer to the command that asked for it, to
// be drawn and read on that screen; it is never in the client's state, its storage or a log line.

import { loopbackHost } from "./gateway-url.ts";
import { parseSetupCode } from "./setup-code.ts";

/**
 * What holding a code means, said in the host's dialog before it is made and again under it: what
 * the gateway grants anyone who presents a limited code (OpenClaw 2026.10.6 and 2026.11.12), not
 * only what Clawtrate's phone asks for. A device that says it is OpenClaw's own phone app is let
 * in by the code alone, as a node, with sending, approving commands and reading Talk's secrets.
 */
export const PHONE_CODE_HOLDING =
  "Anyone who has this code in the next 10 minutes can connect without your approval, send to your bots, approve their commands, act as one of your devices and read your voice settings with their keys. Show it only to your own phone.";

/** The host's dialog before a code is made, for the gateway it names. */
export function phoneCodeConfirmation(gateway: string): {
  message: string;
  detail: string;
  confirm: string;
} {
  return {
    message: `Make a code to connect a phone to ${gateway}?`,
    detail: PHONE_CODE_HOLDING,
    confirm: "Make Code",
  };
}

/** Why a phone code's command was refused: the connection it was made on is gone. */
export const PHONE_CODE_CONNECTION_ENDED = "The connection this code was made on has ended.";

/** How long a code may live as the gateway gives it: OpenClaw's codes live 10 minutes. */
export const MAX_PHONE_CODE_LIFE_MS = 11 * 60_000;
/**
 * The longest setup code taken from the gateway; OpenClaw's are a few hundred characters. No more
 * than the QR can draw with its envelope (`toqr` draws about 2,900 such characters).
 */
export const MAX_PHONE_CODE_CHARS = 2048;
/**
 * Reads of a code's use that may fail in a row before the code is taken off the screen: past
 * them, Clawtrate can no longer tell whether it was used.
 */
export const MAX_PHONE_CODE_READ_FAILURES = 3;
/** The longest setup id or device id kept from the gateway. */
export const MAX_PHONE_CODE_ID_CHARS = 128;
/** The longest device name shown, after control and format characters are removed. */
export const MAX_PHONE_CODE_NAME_CHARS = 64;
/** The longest host name shown for the code's address. */
export const MAX_PHONE_CODE_HOST_CHARS = 253;

/**
 * What kind of address a code leads to, said without promising the phone can reach it: a
 * Tailscale name or an encrypted address. A code for any other is never shown: Clawtrate's phone
 * refuses it.
 */
export type PhoneCodeAddress = { kind: "tailscale" | "encrypted"; host: string };

/** A code the gateway made, as the screen shows it. */
export type PhoneCode = {
  /** The gateway's id for this code, to ask what became of it. */
  setupId: string;
  /** The code as the person reads and types it. */
  text: string;
  /** What the QR carries: the code with the ceiling the gateway said it has. */
  qr: string;
  expiresAtMs: number;
  address: PhoneCodeAddress;
};

/** What asking for a code ended in. */
export type PhoneCodeAnswer =
  | { kind: "made"; code: PhoneCode }
  /** The host's dialog was answered No: nothing was asked of the gateway. */
  | { kind: "cancelled" }
  /** The gateway listens only on its own computer: it made no code. */
  | { kind: "loopback" }
  /**
   * The gateway refused, or answered with something that isn't a limited code Clawtrate's phone
   * can use: none is shown, and nothing of the gateway's words.
   */
  | { kind: "refused" }
  /** The code's address is one Clawtrate's phone refuses (not encrypted, or not valid). */
  | { kind: "unusable-address" }
  /** The connection the code was asked on ended before it came back: none is shown. */
  | { kind: "ended" };

/** What became of a code, as the gateway says. */
export type PhoneCodeUse =
  | { used: false }
  | {
      used: true;
      deviceId: string;
      /** The name the device reported, or null. */
      name: string | null;
      /** The gateway couldn't confirm the device got its pairing. */
      uncertain: boolean;
    };

/** The gateway's refusal when it listens only on loopback: a typed code on 2026.11.12, words on 2026.10.6. */
export function isLoopbackOnlyRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { details, message } = error as { details?: { code?: unknown }; message?: unknown };
  if (details?.code === "DEVICE_PAIR_GATEWAY_LOOPBACK_ONLY") return true;
  return typeof message === "string" && message.startsWith("Gateway is only bound to loopback");
}

/**
 * The kind of address, or null for one a phone can't use (loopback, or not `wss://`). A Tailscale
 * name is told by where the gateway says it took the address from (`gateway.tailscale.mode=serve`
 * or `=funnel`, both versions), not by the name's spelling.
 */
export function phoneCodeAddress(url: string, urlSource?: unknown): PhoneCodeAddress | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host.length > MAX_PHONE_CODE_HOST_CHARS) return null;
  if (loopbackHost(host)) return null;
  if (parsed.protocol === "wss:")
    return {
      kind:
        typeof urlSource === "string" && urlSource.startsWith("gateway.tailscale.mode=")
          ? "tailscale"
          : "encrypted",
      host,
    };
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const boundedId = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_PHONE_CODE_ID_CHARS
    ? value
    : null;

/**
 * `device.pair.setupCode`'s answer as a code to show, or the reason none is shown. Only a code
 * the gateway calls `limited`, that lives no longer than OpenClaw's codes do, that Clawtrate's
 * own phone accepts (`parseSetupCode`, the phone's parser), is shown; anything else is dropped
 * here. A code for this computer's own loopback address is the loopback answer.
 */
export function phoneCodeOf(result: unknown, now: number): PhoneCodeAnswer {
  if (!isRecord(result)) return { kind: "refused" };
  const { setupCode, access, expiresAtMs, gatewayUrl, urlSource } = result;
  const setupId = boundedId(result.setupId);
  if (
    typeof setupCode !== "string" ||
    setupCode.length === 0 ||
    setupCode.length > MAX_PHONE_CODE_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(setupCode) ||
    setupId === null ||
    access !== "limited" ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= now ||
    expiresAtMs > now + MAX_PHONE_CODE_LIFE_MS ||
    typeof gatewayUrl !== "string"
  )
    return { kind: "refused" };
  let host = "";
  try {
    host = new URL(gatewayUrl).hostname;
  } catch {
    return { kind: "unusable-address" };
  }
  if (loopbackHost(host)) return { kind: "loopback" };
  const qr = JSON.stringify({ setupCode, access });
  // The phone's own parser: a code it would refuse is never shown.
  const phone = parseSetupCode(qr, now);
  if (phone.kind === "ready") phone.code.discard();
  else if (phone.kind === "cleartext" || phone.kind === "unsafe-address")
    return { kind: "unusable-address" };
  else return { kind: "refused" };
  const address = phoneCodeAddress(gatewayUrl, urlSource);
  if (address === null) return { kind: "unusable-address" };
  return { kind: "made", code: { setupId, text: setupCode, qr, expiresAtMs, address } };
}

/** A device's reported name, one line, without control or format characters, bounded. */
function reportedName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  if (!clean) return null;
  return clean.length > MAX_PHONE_CODE_NAME_CHARS
    ? `${clean.slice(0, MAX_PHONE_CODE_NAME_CHARS - 1)}…`
    : clean;
}

/**
 * `device.pair.setupStatus`'s answer for the code `setupId`: used, by which device, or not yet.
 * The gateway reports a code used when it paired a device by the code alone, without anyone
 * approving it. An answer is taken only when it names this code and a limited one.
 */
export function phoneCodeUseOf(result: unknown, setupId: string): PhoneCodeUse {
  if (!isRecord(result)) return { used: false };
  const confirmed = isRecord(result.completion) ? result.completion : null;
  const record =
    confirmed ?? (isRecord(result.deliveryUncertain) ? result.deliveryUncertain : null);
  const deviceId = record ? boundedId(record.deviceId) : null;
  if (!record || deviceId === null || record.setupId !== setupId || record.access !== "limited")
    return { used: false };
  return {
    used: true,
    deviceId,
    name: reportedName(record.deviceName),
    uncertain: confirmed === null,
  };
}
