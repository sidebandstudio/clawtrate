// The connection's part of the state: what the engine said when it let this client in, or why it
// did not.
import type { ConnectionError, ConnectionState } from "@clawtrate/core";
import {
  DEVICE_NAME_MAX_CHARS,
  ENGINE_PROTOCOL,
  type RefusedReason,
  type ServerFrame,
} from "@clawtrate/engine/wire";

type Welcome = Extract<ServerFrame, { t: "welcome" }>;

export function welcomed(
  connection: ConnectionState,
  frame: Welcome,
  now: number,
): ConnectionState {
  const operate = frame.scopes.includes("operate");
  return {
    ...connection,
    status: "connected",
    gatewayId: frame.engineId,
    serverVersion: frame.version,
    protocol: frame.protocol,
    scopes: [...frame.scopes],
    canWrite: operate,
    canAnswer: operate,
    canApprove: operate,
    canAdmin: frame.scopes.includes("manage"),
    error: null,
    retryAt: null,
    connectedAt: now,
    hello: connection.hello + 1,
    paired: true,
    engine: true,
  };
}

/** The code of the error for a device whose session was revoked or expired, or whose code was not taken. */
export const DEVICE_SESSION_ENDED = "DEVICE_SESSION_ENDED";
/** The code of the error for a device name the engine would not take: nothing is dialled. */
export const DEVICE_NAME_INVALID = "DEVICE_NAME_INVALID";

export const DEVICE_NAME_ERROR: ConnectionError = {
  code: DEVICE_NAME_INVALID,
  message: `This device's name can't be used. Give it one line of at most ${DEVICE_NAME_MAX_CHARS} characters.`,
  hint: null,
};

/**
 * A refusal is not retried: the person has to act. `device` says the client spoke for a device
 * session, whose credential is refused only once it has ended: it is paired again.
 */
export function refusal(reason: RefusedReason, device = false): ConnectionError {
  if (reason === "revoked" || (device && reason === "credential")) {
    return {
      code: DEVICE_SESSION_ENDED,
      message: "This device is no longer let in to the engine. Pair it again.",
      hint: null,
    };
  }
  switch (reason) {
    case "protocol":
      return {
        code: "PROTOCOL_MISMATCH",
        message: `This engine does not speak protocol ${ENGINE_PROTOCOL}, the one this version of Clawtrate speaks.`,
        hint: null,
        protocol: { gateway: null, client: ENGINE_PROTOCOL },
      };
    case "credential":
      return {
        code: "AUTH_TOKEN_MISMATCH",
        message: "The engine did not take this app's key.",
        hint: null,
      };
    case "malformed":
      return {
        code: "MALFORMED",
        message: "The engine could not read what this app sent.",
        hint: null,
      };
  }
}
