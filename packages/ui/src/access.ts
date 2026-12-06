import {
  plainRemoteGatewayUrl,
  READ_SCOPE,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";

/**
 * May this connection write: send, stop, answer, create? It decides the
 * composer's form, Stop and every "New" control (conversation.md, section 3).
 * The interactive tier is the gateway's grant of `operator.write`; approving
 * and answering have scopes of their own and never stand in for it. While
 * the connection is down, the scopes this device means to hold decide, so the
 * composer keeps its place in its offline form instead of the access bar. A
 * host started read-only never writes.
 */
export function canWrite(connection: ConnectionState, info?: Pick<HostInfo, "readOnly">): boolean {
  if (info?.readOnly) return false;
  if (connection.status === "connected") return connection.canWrite;
  return connection.requestedScopes.includes("operator.write");
}

/**
 * Does Clawtrate ask for read alone at this connection's plain ws:// address (#1880)? From the
 * client's own scopes for it (`requestedScopes`), on a host that pairs with full control at a
 * secure address. What it asks for, never why the gateway granted what it did.
 */
export function asksReadAtPlain(
  connection: Pick<ConnectionState, "gatewayUrl" | "requestedScopes">,
  info: Pick<HostInfo, "fullControl" | "readOnly">,
): boolean {
  return (
    info.fullControl === true &&
    !info.readOnly &&
    connection.gatewayUrl !== null &&
    plainRemoteGatewayUrl(connection.gatewayUrl) &&
    connection.requestedScopes.length > 0 &&
    connection.requestedScopes.every((scope) => scope === READ_SCOPE)
  );
}
