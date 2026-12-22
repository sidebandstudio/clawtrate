import type { ConnectionState } from "@clawtrate/core";

/**
 * May this connection write: send, stop, answer, create? It decides the
 * composer's form, Stop and every "New" control (conversation.md, section 3).
 * The interactive tier is the gateway's grant of `operator.write`; approving
 * and answering have scopes of their own and never stand in for it. While
 * the connection is down, the scopes this device means to hold decide, so the
 * composer keeps its place in its offline form instead of the access bar. An
 * engine client asks for no scopes, so there the `operate` its last welcome
 * granted decides, until the engine refuses this device.
 */
export function canWrite(connection: ConnectionState): boolean {
  if (connection.status === "connected") return connection.canWrite;
  if (connection.engine === true) return !connection.error && connection.scopes.includes("operate");
  return connection.requestedScopes.includes("operator.write");
}
