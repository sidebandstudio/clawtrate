// A chat on the engine that was writable, while its connection comes back (#2569): the composer
// stays with its draft. The person sends again once the same engine is back and this chat has
// caught up. Keeping the composer never widens what the connection may do (`canOperate`).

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
 * Why nothing goes out while the engine is away, or null where it isn't: nothing keeps a message for
 * later, so Send waits whenever this says why, and the line at the box says the same words.
 * `restarting`: the engine is known to restart on its update (`engineRestart`).
 */
export function awayReason(
  connection: Pick<ConnectionState, "engine" | "status" | "diskFull">,
  restarting: boolean,
): string | null {
  if (connection.engine !== true || connection.status === "connected") return null;
  if (connection.diskFull) return OTHER_WORDS.awayDiskFull;
  return restarting ? OTHER_WORDS.awayRestarting : OTHER_WORDS.away;
}

/**
 * Why Send waits in this task's chat while its engine connection comes back, or null when it doesn't:
 * - offline, on the engine the task was confirmed on, while the connection is only away (no error,
 *   no refusal: those keep their own screens);
 * - back and writable, until this chat's catch-up on the new connection has come, when it was
 *   confirmed on an earlier connection (another `target` or `hello`, whatever the clocks say), and
 *   always while it is explicitly `behind`.
 * Never on a gateway, a kept view's wait (`syncHold`), another engine, or a task
 * not confirmed: a task first opened on this connection is as before.
 */
export function reconnectHold(at: {
  connection: Pick<
    ConnectionState,
    | "engine"
    | "status"
    | "gatewayId"
    | "saved"
    | "connectedAt"
    | "error"
    | "target"
    | "hello"
    | "diskFull"
  >;
  interactive: boolean;
  confirmed: Confirmed | null | undefined;
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined;
  restarting?: boolean;
}): string | null {
  const { connection, confirmed } = at;
  if (connection.engine !== true || connection.saved !== undefined) return null;
  if (!confirmed || connection.gatewayId !== confirmed.engineId) return null;
  if (connection.status !== "connected")
    return connection.status === "error" || connection.error
      ? null
      : awayReason(connection, at.restarting === true);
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

/** Each task this window saw writable and in sync on the engine, by task key. */
export type Confirmations = ReadonlyMap<string, Confirmed>;

/**
 * The confirmations after this draw, the same map when nothing changed. The open task is confirmed
 * while it is writable and in sync; every other task keeps its own. A connected engine that isn't
 * writable takes them all back, another engine connected takes back the ones of the engine before,
 * and an ended session or a forgotten engine takes them all. Kept by the shell, in this window's
 * memory only, so a chat left for Settings or Routines finds its own on return.
 */
export function nextConfirmations(
  confirmations: Confirmations,
  connection: Pick<
    ConnectionState,
    "engine" | "status" | "gatewayId" | "connectedAt" | "target" | "hello" | "error"
  >,
  interactive: boolean,
  taskKey: string | null,
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined,
): Confirmations {
  // Access ended there, or the engine forgotten here: nothing confirmed stays.
  const gone =
    connection.error?.code === "DEVICE_SESSION_ENDED" ||
    (connection.status === "disconnected" && connection.gatewayId === null);
  if (gone) return confirmations.size > 0 ? new Map() : confirmations;
  if (connection.engine !== true || connection.status !== "connected") return confirmations;
  if (!interactive) return confirmations.size > 0 ? new Map() : confirmations;
  let next: Map<string, Confirmed> | null = null;
  for (const [key, each] of confirmations)
    if (each.engineId !== connection.gatewayId) (next ??= new Map(confirmations)).delete(key);
  const now = taskKey ? confirmedNow(connection, interactive, transcript) : null;
  const held = taskKey ? (next ?? confirmations).get(taskKey) : undefined;
  if (
    taskKey &&
    now !== null &&
    (held?.engineId !== now.engineId || held.target !== now.target || held.hello !== now.hello)
  )
    (next ??= new Map(confirmations)).set(taskKey, now);
  return next ?? confirmations;
}
