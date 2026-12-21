import type { ClawtrateState } from "@clawtrate/core";

/**
 * Which screen to show. Once there is anything to read, the shell stays up
 * through every reconnect, failure and retry; only a new pairing request or a
 * first connection with nothing loaded shows the connection screen.
 */
export function screenFor(state: ClawtrateState): "connect" | "shell" {
  const { status, error, target, connectedAt } = state.connection;
  if (status === "pairing") return "connect";
  // A gateway on another protocol gets a full-window notice, whatever is cached.
  if (error?.code === "PROTOCOL_MISMATCH") return "connect";
  if (state.bots.length > 0) return "shell";
  // A roster this target already read, empty or not, keeps the shell (and first setup's sheet)
  // through a reconnect: while the socket is down, and on a later connection until its bots load.
  // A connection whose own first read is still loading shows the setup steps as before.
  const read = state.discovery.tasksRead;
  if (
    read?.target === target &&
    (status === "reconnecting" ||
      status === "connecting" ||
      status === "error" ||
      (status === "connected" &&
        connectedAt !== null &&
        read.connectedAt !== null &&
        read.connectedAt !== connectedAt))
  )
    return "shell";
  // The setup steps stay until the bots have loaded; then the app opens.
  if (status === "connected" && state.discovery.status === "loading") return "connect";
  return status === "connected" ? "shell" : "connect";
}
