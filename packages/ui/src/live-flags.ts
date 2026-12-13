// Where the shell stands after a connection problem, and what the open task may say about its live
// work then. Pure, so the iPhone app reads it too (apps/mobile/src/screens/Chat.tsx).

import {
  LIVE_UPDATES_NOT_STARTED,
  type ClawtrateState,
  type ConnectionState,
  type Transcript,
} from "@clawtrate/core";

/**
 * Where the shell is after a connection problem: "dropped" from the moment the
 * connection is not connected until the gateway's bots and tasks (and the open
 * task) have loaded again, then "synced" for four seconds. Only a drop leads
 * to "Synced"; a first load never does.
 */
export type SyncPhase = "none" | "dropped" | "synced";

/**
 * The open task's history has loaded since the latest connect. A transcript
 * kept from before the drop still says "ready", so its load time decides.
 */
export function taskInSync(state: ClawtrateState, taskKey: string | null): boolean {
  if (!taskKey) return true;
  return transcriptInSync(state.connection, state.transcripts[taskKey]);
}

/**
 * Whether `transcript` is this connection's: ready, loaded since the connection came, and, on the
 * engine, its follow on this connection answered (`behind` absent), an answer that changed nothing
 * included.
 */
export function transcriptInSync(
  connection: Pick<ConnectionState, "connectedAt">,
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined,
): boolean {
  return (
    transcript?.status === "ready" &&
    transcript.behind !== true &&
    (transcript.loadedAt ?? 0) >= (connection.connectedAt ?? 0)
  );
}

/**
 * What the conversation may say about the connection and about the open task's live work.
 * `connected` is the connection alone: only it makes the composer say "Offline", an outgoing
 * message "Sends when reconnected" and the window read as lost. Loads being tried again, or
 * failed, never do (#592). `current` is that the open task's live work on screen is this
 * connection's: the connection is up, the task's live updates were started, and nothing it
 * shows is from before the connection came back. After a drop the task must have loaded again
 * since; otherwise a history it holds must have been loaded since. Until then, and after that
 * reload failed, the run line and the action cards say what was last seen. Bots and tasks don't hold
 * it: they don't change what the open task shows.
 */
export function liveFlags(
  state: ClawtrateState,
  phase: SyncPhase,
  taskKey: string | null,
): { connected: boolean; current: boolean } {
  const connected = state.connection.status === "connected";
  const transcript = taskKey ? state.transcripts[taskKey] : undefined;
  if (!connected || transcript?.error === LIVE_UPDATES_NOT_STARTED)
    return { connected, current: false };
  if (phase === "dropped") return { connected, current: taskInSync(state, taskKey) };
  // The phase is the window's: a task opened after the open one synced may hold a history from
  // before this connection. Until it loads again, its live work is last seen. One not loaded
  // yet has nothing on screen to call last seen.
  const loadedAt = transcript?.loadedAt ?? null;
  const connectedAt = state.connection.connectedAt;
  return {
    connected,
    current:
      transcript?.behind !== true &&
      (loadedAt === null || connectedAt === null || loadedAt >= connectedAt),
  };
}
