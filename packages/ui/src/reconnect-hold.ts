// A chat on the engine that was writable, while its connection comes back (#2569): the composer
// stays, with its draft, and Send waits, said by the same words as a kept view's wait. Nothing is
// sent offline, queued, or sent by itself when the connection returns: the person sends again once
// the same engine is back and this chat's own catch-up has come. Presentation only: what the
// connection may do (`canWrite`) is never widened by it.

import type { ConnectionState, Transcript } from "@clawtrate/core";
import { OTHER_WORDS } from "./OtherComputer.tsx";

/**
 * A task this window saw writable and in sync on the engine: by the engine's verified id, and the
 * connection it was seen on, by the connection's own counters (its `target` and `hello`), never a
 * clock: two connections never share both.
 */
export type Confirmed = { engineId: string; target: number; hello: number };

/**
 * The task's confirmation as of now: set while it is writable and in sync on the engine, kept as it
 * was otherwise. Null on a gateway or before the engine said who it is.
 */
export function confirmedNow(
  connection: Pick<
    ConnectionState,
    "engine" | "status" | "gatewayId" | "connectedAt" | "target" | "hello"
  >,
  interactive: boolean,
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined,
): Confirmed | null {
  if (connection.engine !== true || connection.status !== "connected" || !interactive) return null;
  // In sync by its answer on this connection, not by a clock: ready and not `behind`.
  if (connection.gatewayId === null || transcript?.status !== "ready" || transcript.behind)
    return null;
  return { engineId: connection.gatewayId, target: connection.target, hello: connection.hello };
}

/**
 * Why Send waits in this task's chat while its engine connection comes back, or null when it doesn't:
 * - offline, on the engine the task was confirmed on, while the connection is only away (no error,
 *   no refusal: those keep their own screens);
 * - back and writable, until this chat's catch-up on the new connection has come, when it was
 *   confirmed on an earlier connection (another `target` or `hello`, whatever the clocks say), and
 *   always while it is explicitly `behind`.
 * Never on a gateway, a read-only host, a kept view's wait (`syncHold`), another engine, or a task
 * not confirmed: a task first opened on this connection is as before.
 */
export function reconnectHold(at: {
  connection: Pick<
    ConnectionState,
    "engine" | "status" | "gatewayId" | "saved" | "connectedAt" | "error" | "target" | "hello"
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
  if (!at.interactive) return null;
  // Confirmed on this very connection and still ready: nothing came back, nothing to wait for.
  const same = confirmed.target === connection.target && confirmed.hello === connection.hello;
  // Its follow on this connection not answered yet, or its history not ready: what it shows is from
  // before. The client marks it `behind` at the welcome and clears that with the answer, so no
  // clock decides this.
  if (at.transcript?.behind === true) return OTHER_WORDS.holding;
  if (at.transcript?.status !== "ready") return same ? null : OTHER_WORDS.holding;
  return null;
}
