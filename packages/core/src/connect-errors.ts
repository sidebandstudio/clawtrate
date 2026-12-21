// What a failed connect means, read from the gateway's error details and what its socket
// reported, and the short history of failed attempts Get help shows (#1756). Pure, so the
// end-to-end tests can feed it a real gateway's payload.

import { PROTOCOL_VERSION } from "@openclaw/gateway-client/browser";
import { ConnectErrorDetailCodes } from "@openclaw/gateway-protocol/connect-error-details";
import { asRecord } from "./mapping.ts";

export type ProtocolMismatch = { gateway: number | null; client: number };

/**
 * A `PROTOCOL_MISMATCH` connect error: the gateway names the protocol it
 * speaks (`expectedProtocol`) and echoes the range the client offered.
 */
export function protocolMismatch(details: unknown): ProtocolMismatch | null {
  const record = asRecord(details);
  if (record?.code !== "PROTOCOL_MISMATCH") return null;
  const gateway = record.expectedProtocol;
  return {
    gateway: typeof gateway === "number" && Number.isFinite(gateway) ? gateway : null,
    client: PROTOCOL_VERSION,
  };
}

export function protocolMessage(mismatch: ProtocolMismatch): string {
  return mismatch.gateway === null
    ? `This gateway does not speak protocol ${mismatch.client}, the one this version of Clawtrate speaks.`
    : `This gateway speaks protocol ${mismatch.gateway}. This version of Clawtrate speaks protocol ${mismatch.client}.`;
}

/**
 * A pairing request this client was waiting on, followed by a pairing error
 * for a different request: the first request is no longer pending. The
 * gateway's owner rejected it, or it expired after no attempt refreshed it.
 * OpenClaw sends a client that is not its Control UI no result for its
 * request, and a new connect gets a new request either way, so the client
 * cannot tell which happened (the capability map, "Rejected or expired
 * pairing"). It says only what it knows.
 */
export function pairingEnded(previous: string | null, requestId: string): boolean {
  return previous !== null && previous !== "" && requestId !== "" && previous !== requestId;
}

/** The refusal codes an ordinary connection publishes as they are: the pinned protocol's named ones. */
export const NAMED_CONNECT_CODES: ReadonlySet<string> = new Set(
  Object.values(ConnectErrorDetailCodes),
);

/** Fixed sentence for any gateway refusal whose code Clawtrate doesn't name on Connect. */
export const GENERIC_CONNECT_REFUSAL = "The gateway refused this connection.";
/** An ordinary connection's refusal whose code the pinned protocol doesn't name. A code of the client's own. */
export const CONNECT_REFUSED = "CONNECT_REFUSED";

const TAILSCALE_IDENTITY_REFUSAL = "The gateway couldn't verify this device's Tailscale identity.";
const PROXY_SIGN_IN_REFUSAL = "The gateway asked for a verified sign-in through its proxy.";
const DEVICE_AUTH_REFUSAL = "The gateway couldn't verify this device's identity. Try again.";
const VERSION_MISMATCH_REFUSAL =
  "This build of Clawtrate doesn't match what the gateway expects. Update Clawtrate or OpenClaw, then try again.";

/** Fixed sentence shown on Connect when opening the socket stops on this device (`STOPPED`). */
export const CONNECTION_STOPPED_LINE = "The connection stopped. Try again.";

export type ConnectErrorSurface = "form" | "setup";

/**
 * Fixed sentences shown on Connect for each refusal code the pinned protocol names
 * (`ConnectErrorDetailCodes`), #1738. State first, then what to do; the gateway's own code and
 * scrubbed words sit behind the info button.
 */
export const CONNECT_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  [ConnectErrorDetailCodes.AUTH_REQUIRED]:
    "The gateway asked for credentials. Enter the gateway token and try again.",
  [ConnectErrorDetailCodes.AUTH_UNAUTHORIZED]:
    "The gateway refused this device's credentials. Check the gateway token and try again.",
  [ConnectErrorDetailCodes.AUTH_TOKEN_MISSING]:
    "The gateway asked for a token. Enter the gateway token and try again.",
  [ConnectErrorDetailCodes.AUTH_TOKEN_MISMATCH]:
    "The gateway refused the token. Check the gateway token and try again.",
  [ConnectErrorDetailCodes.AUTH_TOKEN_NOT_CONFIGURED]:
    "The gateway has no token configured. Set a token on the gateway and try again.",
  [ConnectErrorDetailCodes.AUTH_PASSWORD_MISSING]: "The gateway asked for a password.",
  [ConnectErrorDetailCodes.AUTH_PASSWORD_MISMATCH]: "The gateway refused the password.",
  [ConnectErrorDetailCodes.AUTH_PASSWORD_NOT_CONFIGURED]: "The gateway has no password configured.",
  [ConnectErrorDetailCodes.AUTH_BOOTSTRAP_TOKEN_INVALID]: "The one-time code didn't work.",
  [ConnectErrorDetailCodes.AUTH_DEVICE_TOKEN_MISMATCH]:
    "The gateway refused this device's saved pairing. Enter the gateway token to pair again.",
  [ConnectErrorDetailCodes.AUTH_SCOPE_MISMATCH]:
    "The gateway refused the access this device asked for.",
  [ConnectErrorDetailCodes.AUTH_RATE_LIMITED]:
    "The gateway asked this device to wait after too many attempts. Try again in a moment.",
  [ConnectErrorDetailCodes.AUTH_TAILSCALE_IDENTITY_MISSING]: TAILSCALE_IDENTITY_REFUSAL,
  [ConnectErrorDetailCodes.AUTH_TAILSCALE_PROXY_MISSING]: TAILSCALE_IDENTITY_REFUSAL,
  [ConnectErrorDetailCodes.AUTH_TAILSCALE_WHOIS_FAILED]: TAILSCALE_IDENTITY_REFUSAL,
  [ConnectErrorDetailCodes.AUTH_TAILSCALE_IDENTITY_MISMATCH]: TAILSCALE_IDENTITY_REFUSAL,
  [ConnectErrorDetailCodes.AUTH_IDENTITY_HEADER_REQUIRED]: PROXY_SIGN_IN_REFUSAL,
  [ConnectErrorDetailCodes.AUTH_VERIFIED_USER_REQUIRED]: PROXY_SIGN_IN_REFUSAL,
  [ConnectErrorDetailCodes.AUTHENTICATED_PROFILE_UNAVAILABLE]: PROXY_SIGN_IN_REFUSAL,
  [ConnectErrorDetailCodes.OPERATOR_ACCESS_DENIED]:
    "The gateway refused operator access for this device.",
  [ConnectErrorDetailCodes.CONTROL_UI_BUILD_MISMATCH]: VERSION_MISMATCH_REFUSAL,
  [ConnectErrorDetailCodes.CONTROL_UI_ORIGIN_NOT_ALLOWED]:
    "The gateway doesn't allow connections from this origin.",
  [ConnectErrorDetailCodes.PROTOCOL_MISMATCH]:
    "This gateway speaks another version of the protocol.",
  [ConnectErrorDetailCodes.CONTROL_UI_DEVICE_IDENTITY_REQUIRED]:
    "The gateway asked for this device's identity.",
  [ConnectErrorDetailCodes.DEVICE_IDENTITY_REQUIRED]:
    "The gateway asked for this device's identity.",
  [ConnectErrorDetailCodes.DEVICE_AUTH_INVALID]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.DEVICE_AUTH_DEVICE_ID_MISMATCH]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.DEVICE_AUTH_SIGNATURE_EXPIRED]:
    "This device's sign-in proof expired. Check this device's clock and try again.",
  [ConnectErrorDetailCodes.DEVICE_AUTH_NONCE_REQUIRED]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.DEVICE_AUTH_NONCE_MISMATCH]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.DEVICE_AUTH_SIGNATURE_INVALID]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.DEVICE_AUTH_PUBLIC_KEY_INVALID]: DEVICE_AUTH_REFUSAL,
  [ConnectErrorDetailCodes.PAIRING_REQUIRED]:
    "This device needs approval on the gateway before it can connect.",
  [ConnectErrorDetailCodes.PAIRING_REJECTED]:
    "The gateway rejected this device's pairing. Try again to send a new request.",
  [ConnectErrorDetailCodes.PAIRING_EXPIRED]:
    "This device's pairing request expired. Try again to send a new request.",
  [ConnectErrorDetailCodes.CLIENT_VERSION_MISMATCH]: VERSION_MISMATCH_REFUSAL,
};

/**
 * Setup-panel refusal lines where the form's wording refers to its token field (#1738):
 * the setup panel offers only Try again and Use another gateway, never a token field.
 */
export const SETUP_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  [ConnectErrorDetailCodes.AUTH_REQUIRED]:
    "The gateway asked for credentials. Choose Use another gateway to enter a token.",
  [ConnectErrorDetailCodes.AUTH_UNAUTHORIZED]:
    "The gateway refused this device's credentials. Choose Use another gateway to enter another token.",
  [ConnectErrorDetailCodes.AUTH_TOKEN_MISSING]:
    "The gateway asked for a token. Choose Use another gateway to enter one.",
  [ConnectErrorDetailCodes.AUTH_TOKEN_MISMATCH]:
    "The gateway refused the token. Choose Use another gateway to enter another token.",
  [ConnectErrorDetailCodes.AUTH_DEVICE_TOKEN_MISMATCH]:
    "The gateway refused this device's saved pairing. Choose Use another gateway to pair again.",
};

/** Fixed Clawtrate sentence for a gateway refusal code, or the generic refusal for any other. */
export function connectRefusalLine(
  code: string | null | undefined,
  surface: ConnectErrorSurface = "form",
): string {
  if (typeof code === "string") {
    if (surface === "setup" && Object.hasOwn(SETUP_REFUSAL_WORDS, code))
      return SETUP_REFUSAL_WORDS[code]!;
    if (Object.hasOwn(CONNECT_REFUSAL_WORDS, code)) return CONNECT_REFUSAL_WORDS[code]!;
  }
  return GENERIC_CONNECT_REFUSAL;
}

/** The error for a pairing request that is no longer pending. A code of the client's own. */
export const PAIRING_ENDED = {
  code: "PAIRING_ENDED",
  message:
    "It was rejected, or it expired before anyone approved it; the gateway does not say which. Try again to send a new request, then approve it on the gateway.",
} as const;

/**
 * Why an attempt to connect failed, as far as what was reported says: nothing listening at the
 * address, no answer in time, a name that didn't resolve, the secure connection, the gateway
 * refusing this device's credentials, wanting it approved, or refusing it otherwise. Anything
 * else, or no report at all, is `unknown`: never a guess.
 */
export type ConnectFailureKind =
  | "not-listening"
  | "no-answer"
  | "name"
  | "secure"
  | "credentials"
  | "approval"
  | "refused"
  | "unknown";

/** How far an attempt got: no connection opened, one opened, or this device asked to connect. */
export type ConnectStage = "socket" | "open" | "asked";

/** One failed attempt to connect, as kept: no address, credential or gateway words in it. */
export type ConnectAttempt = {
  /** Epoch ms of the failure. */
  at: number;
  stage: ConnectStage;
  kind: ConnectFailureKind;
  /** The system's code for a socket that didn't open, or the gateway's named refusal code. */
  code: string | null;
  /** The WebSocket close code. */
  close: number | null;
};

/** The most attempts kept, newest first, and how long one is kept. */
export const MAX_CONNECT_ATTEMPTS = 10;
export const CONNECT_ATTEMPT_MS = 7 * 24 * 60 * 60_000;
const REPEAT_ATTEMPT_MS = 10 * 60_000;

const STAGES: readonly ConnectStage[] = ["socket", "open", "asked"];
const KINDS: readonly ConnectFailureKind[] = [
  "not-listening",
  "no-answer",
  "name",
  "secure",
  "credentials",
  "approval",
  "refused",
  "unknown",
];
const APPROVAL = /^(?:PAIRING_(?:REQUIRED|EXPIRED)|DEVICE_IDENTITY_REQUIRED)$/;
const CREDENTIALS =
  /^(?:AUTH_(?:(?:DEVICE_)?TOKEN|PASSWORD|BOOTSTRAP_TOKEN)_(?:MISMATCH|MISSING|INVALID)|AUTH_(?:UNAUTHORIZED|REQUIRED)|DEVICE_AUTH_[A-Z_]+)$/;
const SYSTEM_CONNECT_CODES = new Map<string, ConnectFailureKind>([
  ["ECONNREFUSED", "not-listening"],
  ["ETIMEDOUT", "no-answer"],
  ["UND_ERR_CONNECT_TIMEOUT", "no-answer"],
  ["ENOTFOUND", "name"],
  ["EAI_AGAIN", "name"],
  ["EAI_FAIL", "name"],
  ["EAI_NONAME", "name"],
  ["CERT_HAS_EXPIRED", "secure"],
  ["CERT_NOT_YET_VALID", "secure"],
  ["CERT_REJECTED", "secure"],
  ["CERT_REVOKED", "secure"],
  ["CERT_SIGNATURE_FAILURE", "secure"],
  ["CERT_UNTRUSTED", "secure"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "secure"],
  ["ERR_SSL_CERTIFICATE_VERIFY_FAILED", "secure"],
  ["ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE", "secure"],
  ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", "secure"],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "secure"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "secure"],
  ["ERR_TLS_HANDSHAKE_TIMEOUT", "secure"],
  ["HOSTNAME_MISMATCH", "secure"],
  ["SELF_SIGNED_CERT_IN_CHAIN", "secure"],
  ["UNABLE_TO_GET_ISSUER_CERT", "secure"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "secure"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "secure"],
  ["ECONNRESET", "unknown"],
  ["EHOSTUNREACH", "unknown"],
  ["ENETUNREACH", "unknown"],
  ["UND_ERR_SOCKET", "unknown"],
]);

export function connectAttemptCode(value: unknown): string | null {
  return typeof value === "string" &&
    (NAMED_CONNECT_CODES.has(value) || SYSTEM_CONNECT_CODES.has(value))
    ? value
    : null;
}

const closeCode = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 1000 && (value as number) <= 4999
    ? (value as number)
    : null;

/**
 * A failed attempt, from what its socket and the gateway reported: the gateway's typed refusal
 * (`refusal`, its code kept only when the pinned protocol names it), the protocol client's own
 * time limits, closed as `(1008, "connect challenge timeout")` and `(4000, "connect timeout")`,
 * and the system's code for a socket that didn't open (`failure`, where the host tells it).
 */
export function failedAttempt(
  report: {
    socketOpened: boolean;
    connectRequestSent: boolean;
    code: number;
    reason: string;
    refusal: { code: unknown } | null;
    failure: unknown;
  },
  at: number,
): ConnectAttempt {
  const stage = !report.socketOpened ? "socket" : !report.connectRequestSent ? "open" : "asked";
  const close = closeCode(report.code);
  if (report.refusal) {
    const raw = report.refusal.code;
    const code = typeof raw === "string" && NAMED_CONNECT_CODES.has(raw) ? raw : null;
    const kind =
      code && APPROVAL.test(code)
        ? "approval"
        : code && CREDENTIALS.test(code)
          ? "credentials"
          : "refused";
    return { at, stage, kind, code, close };
  }
  if (
    (report.code === 1008 && report.reason === "connect challenge timeout") ||
    (report.code === 4000 && report.reason === "connect timeout")
  )
    return { at, stage, kind: "no-answer", code: null, close };
  const code =
    stage === "socket" &&
    typeof report.failure === "string" &&
    SYSTEM_CONNECT_CODES.has(report.failure)
      ? report.failure
      : null;
  return { at, stage, kind: (code && SYSTEM_CONNECT_CODES.get(code)) || "unknown", code, close };
}

function attemptOf(value: unknown): ConnectAttempt | null {
  const record = asRecord(value);
  const at = record?.at;
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    !STAGES.includes(record!.stage as ConnectStage) ||
    !KINDS.includes(record!.kind as ConnectFailureKind)
  )
    return null;
  const code = connectAttemptCode(record!.code);
  return {
    at,
    stage: record!.stage as ConnectStage,
    kind: code === "PAIRING_REJECTED" ? "refused" : (record!.kind as ConnectFailureKind),
    code,
    close: closeCode(record!.close),
  };
}

/** Read or add to one gateway's history. Only write back when the stored record would change. */
export function connectHistory(
  raw: string | null,
  gateway: string,
  now: number,
  next?: ConnectAttempt,
): { attempts: ConnectAttempt[]; update: string | null } {
  let record: ReturnType<typeof asRecord>;
  try {
    record = asRecord(JSON.parse(raw ?? "null"));
  } catch {
    record = null;
  }
  const stored =
    record?.gateway === gateway && Array.isArray(record.attempts)
      ? (record.attempts as unknown[])
      : null;
  if (!stored && !next) return { attempts: [], update: null };
  const attempts = stored
    ? stored
        .map(attemptOf)
        .filter(
          (each): each is ConnectAttempt =>
            each !== null && each.at <= now && now - each.at < CONNECT_ATTEMPT_MS,
        )
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_CONNECT_ATTEMPTS)
    : [];
  const last = attempts[0];
  const repeated =
    next &&
    last &&
    next.at >= last.at &&
    next.at - last.at < REPEAT_ATTEMPT_MS &&
    next.stage === last.stage &&
    next.kind === last.kind &&
    next.code === last.code &&
    next.close === last.close;
  if (next && !repeated) {
    attempts.unshift(next);
    if (attempts.length > MAX_CONNECT_ATTEMPTS) attempts.pop();
  }
  const update = JSON.stringify({ gateway, attempts });
  return { attempts, update: update === raw ? null : update };
}
