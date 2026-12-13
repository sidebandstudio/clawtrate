// The stamp a screen's write carries back (`GatewayStamp`): the gateway's identity and the host's
// target when the screen was drawn. Right after a connect the identity is not read yet; a write
// from a screen drawn then waits for it, on the connection the screen was drawn on, rather than
// going without one, which the host refuses.

import {
  CONNECTION_CHANGED,
  type ConnectionState,
  type DiscoveryState,
  type GatewayStamp,
} from "@clawtrate/core";

/** How long a write waits for the gateway to name itself before it is sent without its name. */
export const IDENTITY_WAIT_MS = 15_000;

/** Where a screen was drawn: its stamp, and the connection (its hello) it was drawn on. */
export type ShownStamp = GatewayStamp & { connectedAt: number | null };

/** The stamp of a screen drawn on the connection as it is now. */
export const shownStamp = (
  connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">,
): ShownStamp => ({
  gatewayId: connection.gatewayId,
  target: connection.target,
  connectedAt: connection.connectedAt,
});

/**
 * Where the bots shown now were read, for a write that changes one of them (its name or label,
 * bots.md section 25): the bot list's own read (`discovery.botsRead`), and only while that read is
 * of the connection live now (its target, its socket and its gateway) and the gateway has named
 * itself. Null otherwise: then nothing that edits a bot is offered, and a field already open sends
 * nothing.
 */
export function botListStamp(
  connection: Pick<ConnectionState, "status" | "gatewayId" | "target" | "connectedAt">,
  discovery: Pick<DiscoveryState, "botsRead">,
): ShownStamp | null {
  const read = discovery.botsRead ?? null;
  if (connection.status !== "connected" || !read || read.gatewayId === null) return null;
  if (
    read.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  return { gatewayId: read.gatewayId, target: read.target, connectedAt: read.connectedAt };
}

/** Whether two reads are the same read: the same gateway, target and connection. */
export const sameShown = (a: ShownStamp, b: ShownStamp) =>
  a.gatewayId === b.gatewayId && a.target === b.target && a.connectedAt === b.connectedAt;

/**
 * The stamp a bot edit's field sends at its press: the read it was opened on, only while the bot
 * list shown now is still that read. Otherwise nothing is sent, and the field says so.
 */
export function editStamp(
  state: { connection: ConnectionState; discovery: Pick<DiscoveryState, "botsRead"> },
  opened: ShownStamp,
): GatewayStamp {
  const now = botListStamp(state.connection, state.discovery);
  if (!now || !sameShown(now, opened) || opened.gatewayId === null)
    throw new Error(CONNECTION_CHANGED);
  return { gatewayId: opened.gatewayId, target: opened.target };
}

type StateSource = {
  getState(): { connection: ConnectionState };
  subscribe(listener: (state: { connection: ConnectionState }) => void): () => void;
};

/**
 * The stamp a write from a screen drawn at `shown` sends. A screen that knew its gateway sends
 * that, as drawn, whatever is connected now: the host compares it with the gateway it has. A
 * screen drawn before the gateway named itself waits for the name on the connection it was
 * drawn on; once the target or the connection has moved on, it sends no name, and the host
 * refuses it.
 */
export function screenStamp(
  bridge: StateSource,
  shown: ShownStamp,
  waitMs = IDENTITY_WAIT_MS,
): Promise<GatewayStamp> {
  const { gatewayId, target } = shown;
  if (gatewayId !== null) return Promise.resolve({ gatewayId, target });
  const settled = (): GatewayStamp | null => {
    const connection = bridge.getState().connection;
    if (connection.target !== target || connection.connectedAt !== shown.connectedAt)
      return { gatewayId: null, target };
    return connection.gatewayId !== null ? { gatewayId: connection.gatewayId, target } : null;
  };
  const now = settled();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    const finish = (stamp: GatewayStamp) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(stamp);
    };
    unsubscribe = bridge.subscribe(() => {
      const stamp = settled();
      if (stamp) finish(stamp);
    });
    // A bridge that calls a new listener at once may have settled it already.
    if (done) unsubscribe();
    else timer = setTimeout(() => finish({ gatewayId: null, target }), waitMs);
  });
}
