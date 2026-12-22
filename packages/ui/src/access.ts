import type { ConnectionState } from "@clawtrate/core";

/**
 * May this connection operate: send, stop, answer, create? It decides the
 * composer's form, Stop and every "New" control (conversation.md, section 3).
 * The engine grants it as `operate`. While the connection is down, the
 * `operate` its last welcome granted decides, until the engine refuses this
 * device, so the composer keeps its place in its offline form instead of the
 * access bar. A gateway's tier is `operator.write`; offline there, the scopes
 * this device asks for decide.
 */
export function canOperate(connection: ConnectionState): boolean {
  if (connection.status === "connected") return connection.canOperate;
  if (connection.engine === true) return !connection.error && connection.scopes.includes("operate");
  return connection.gatewayRequestedScopes.includes("operator.write");
}
