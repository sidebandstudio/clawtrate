// What a failed connect means, read from the gateway's error details and what its socket
// reported, and the short history of failed attempts Get help shows (#1756). Pure, so the
// end-to-end tests can feed it a real gateway's payload.

import { ConnectErrorDetailCodes } from "@openclaw/gateway-protocol/connect-error-details";

/** The refusal codes an ordinary connection publishes as they are: the pinned protocol's named ones. */
export const NAMED_CONNECT_CODES: ReadonlySet<string> = new Set(
  Object.values(ConnectErrorDetailCodes),
);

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
