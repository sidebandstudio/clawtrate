// "Connect a phone" (F-506; docs/design/setup.md §12): a limited setup code made through the
// gateway's own `device.pair.setupCode`, after the host's dialog, and what became of it
// (`device.pair.setupStatus`). Plain functions over what the gateway answered; the client calls
// them (`makePhoneCode`, `readPhoneCodeUse`).
//
// A code is a credential. It goes back only as the answer to the command that asked for it, to
// be drawn and read on that screen; it is never in the client's state, its storage or a log line.

/**
 * What holding a code means, said in the host's dialog before it is made and again under it. A
 * limited code lets a device that says it is OpenClaw's own phone app in without approval.
 */
export const PHONE_CODE_HOLDING =
  "Anyone who has this code in the next 10 minutes can connect without your approval, send to your bots and approve their commands. Show it only to your own phone.";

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

/** How long a code may live as the gateway gives it: OpenClaw's codes live 10 minutes. */
export const MAX_PHONE_CODE_LIFE_MS = 11 * 60_000;
/** The longest setup code taken from the gateway; OpenClaw's are a few hundred characters. */
export const MAX_PHONE_CODE_CHARS = 4096;
/** The longest setup id or device id kept from the gateway. */
export const MAX_PHONE_CODE_ID_CHARS = 128;
/** The longest device name shown, after control and format characters are removed. */
export const MAX_PHONE_CODE_NAME_CHARS = 64;
/** The longest host name shown for the code's address. */
export const MAX_PHONE_CODE_HOST_CHARS = 253;

/**
 * What kind of address a code leads to, said without promising the phone can reach it: a
 * Tailscale name, an encrypted address, or a local address that isn't encrypted until pairing.
 */
export type PhoneCodeAddress = { kind: "tailscale" | "encrypted" | "local"; host: string };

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
  /** The gateway refused, or answered with something that isn't a limited code: none is shown. */
  | { kind: "refused"; message: string };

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

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * The kind of address, or null for one a phone can't use from elsewhere (loopback, not ws). A
 * Tailscale name is told by where the gateway says it took the address from
 * (`gateway.tailscale.mode=serve` or `=funnel`, both versions), not by the name's spelling.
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
  if (LOOPBACK_HOSTS.has(host) || host.startsWith("127.")) return null;
  if (parsed.protocol === "wss:")
    return {
      kind:
        typeof urlSource === "string" && urlSource.startsWith("gateway.tailscale.mode=")
          ? "tailscale"
          : "encrypted",
      host,
    };
  if (parsed.protocol === "ws:") return { kind: "local", host };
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
 * the gateway calls `limited`, that lives no longer than OpenClaw's codes do, for an address a
 * phone could reach from elsewhere, is shown; anything else is dropped here.
 */
export function phoneCodeOf(result: unknown, now: number): PhoneCodeAnswer {
  const refused = (message: string): PhoneCodeAnswer => ({ kind: "refused", message });
  if (!isRecord(result)) return refused("The gateway didn't answer with a code.");
  const { setupCode, access, expiresAtMs, gatewayUrl, urlSource } = result;
  const setupId = boundedId(result.setupId);
  if (
    typeof setupCode !== "string" ||
    setupCode.length === 0 ||
    setupCode.length > MAX_PHONE_CODE_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(setupCode) ||
    setupId === null
  )
    return refused("The gateway didn't answer with a code.");
  if (access !== "limited") return refused("The gateway made a code with more access than asked.");
  if (
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= now ||
    expiresAtMs > now + MAX_PHONE_CODE_LIFE_MS
  )
    return refused("The gateway's code doesn't say when it expires.");
  const address = typeof gatewayUrl === "string" ? phoneCodeAddress(gatewayUrl, urlSource) : null;
  if (address === null) return { kind: "loopback" };
  return {
    kind: "made",
    code: {
      setupId,
      text: setupCode,
      qr: JSON.stringify({ setupCode, access }),
      expiresAtMs,
      address,
    },
  };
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
 * `device.pair.setupStatus`'s answer: used, by which device, or not yet. The gateway reports a
 * code used when it paired a device by the code alone, without anyone approving it.
 */
export function phoneCodeUseOf(result: unknown): PhoneCodeUse {
  if (!isRecord(result)) return { used: false };
  const confirmed = isRecord(result.completion) ? result.completion : null;
  const record =
    confirmed ?? (isRecord(result.deliveryUncertain) ? result.deliveryUncertain : null);
  const deviceId = record ? boundedId(record.deviceId) : null;
  if (!record || deviceId === null) return { used: false };
  return {
    used: true,
    deviceId,
    name: reportedName(record.deviceName),
    uncertain: confirmed === null,
  };
}
