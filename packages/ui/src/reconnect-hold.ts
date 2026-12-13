// A chat on the engine that was writable, while its connection comes back (#2569): the composer
// stays, with its draft, and Send waits, said by the same words as a kept view's wait. Nothing is
// sent offline, queued, or sent by itself when the connection returns: the person sends again once
// the same engine is back and this chat's own catch-up has come. Presentation only: what the
// connection may do (`canWrite`) is never widened by it.

import type { ConnectionState, Transcript } from "@clawtrate/core";
import { transcriptInSync } from "./live-flags.ts";
import { OTHER_WORDS } from "./OtherComputer.tsx";

/**
 * A task this window saw writable and in sync on the engine: by the engine's verified id, and the
 * connection it was seen on (its `connectedAt`).
 */
export type Confirmed = { engineId: string; connectedAt: number | null };

/**
 * The task's confirmation as of now: set while it is writable and in sync on the engine, kept as it
 * was otherwise. Null on a gateway or before the engine said who it is.
 */
export function confirmedNow(
  connection: Pick<ConnectionState, "engine" | "status" | "gatewayId" | "connectedAt">,
  interactive: boolean,
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined,
): Confirmed | null {
  if (connection.engine !== true || connection.status !== "connected" || !interactive) return null;
  if (connection.gatewayId === null || !transcriptInSync(connection, transcript)) return null;
  return { engineId: connection.gatewayId, connectedAt: connection.connectedAt };
}

/**
 * Why Send waits in this task's chat while its engine connection comes back, or null when it doesn't:
 * - offline, on the engine the task was confirmed on, while the connection is only away (no error,
 *   no refusal: those keep their own screens);
 * - back and writable, until this chat's catch-up on the new connection has come, when it was
 *   confirmed on an earlier connection.
 * Never on a gateway, a read-only host, a kept view's wait (`syncHold`), another engine, or a task
 * not confirmed: a task first opened on this connection is as before.
 */
export function reconnectHold(at: {
  connection: Pick<
    ConnectionState,
    "engine" | "status" | "gatewayId" | "saved" | "connectedAt" | "error"
  >;
  readOnly: boolean;
  interactive: boolean;
  confirmed: Confirmed | null | undefined;
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined;
}): string | null {
  const { connection, confirmed } = at;
  if (connection.engine !== true || connection.saved !== undefined || at.readOnly) return null;
  if (!confirmed || connection.gatewayId !== confirmed.engineId) return null;
  if (connection.status !== "connected")
    return connection.status === "error" || connection.error ? null : OTHER_WORDS.holding;
  if (!at.interactive || transcriptInSync(connection, at.transcript)) return null;
  return (confirmed.connectedAt ?? 0) < (connection.connectedAt ?? 0) ? OTHER_WORDS.holding : null;
}
