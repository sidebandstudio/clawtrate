// The connection's part of the state: what the engine said when it let this client in, or why it
// did not.
import type { ConnectionError, ConnectionState } from "@clawtrate/core";
import { ENGINE_PROTOCOL, type RefusedReason, type ServerFrame } from "@clawtrate/engine/wire";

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

/** A refusal is not retried: the person has to act. */
export function refusal(reason: RefusedReason): ConnectionError {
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
