// A chat on the engine that was writable, while its connection comes back (#2569): the composer
// stays, with its draft, and Send waits, said by the same words as a kept view's wait. Nothing is
// sent offline, queued, or sent by itself when the connection returns: the person sends again once
// the same engine is back and this chat's own catch-up has come. Presentation only: what the
// connection may do (`canWrite`) is never widened by it.

import type { ConnectionState, Transcript } from "@clawtrate/core";
import { transcriptInSync } from "./live-flags.ts";
import { OTHER_WORDS } from "./OtherComputer.tsx";

/** Errors after which the connection is not coming back as it was: they keep their own screens. */
const NOT_COMING_BACK = new Set(["DEVICE_SESSION_ENDED", "PROTOCOL_MISMATCH"]);

/**
 * The engine whose chat may keep its composer: the one this connection was last confirmed
 * writable on, by its verified id. Null on a gateway, on a connection that isn't writable, or
 * before the engine said who it is.
 */
export function writableOwner(
  connection: Pick<ConnectionState, "engine" | "status" | "gatewayId">,
  interactive: boolean,
): string | null {
  return connection.engine === true && connection.status === "connected" && interactive
    ? connection.gatewayId
    : null;
}

/**
 * Why Send waits in a chat whose engine connection is coming back, or null when it doesn't:
 * - offline, on the same engine `owner` was last confirmed writable on, unless the connection was
 *   ended or its engine refused this app's version;
 * - back, while a hold is under way (`holding`), until this chat's catch-up on the new connection
 *   has come (`transcriptInSync`) and the connection is writable again.
 * Never on a gateway, a read-only host, a kept view's wait (`syncHold`), or another engine.
 */
export function reconnectHold(at: {
  connection: Pick<
    ConnectionState,
    "engine" | "status" | "gatewayId" | "saved" | "connectedAt" | "error"
  >;
  readOnly: boolean;
  interactive: boolean;
  owner: string | null;
  holding: boolean;
  transcript: Pick<Transcript, "status" | "loadedAt" | "behind"> | undefined;
}): string | null {
  const { connection } = at;
  if (connection.engine !== true || connection.saved !== undefined || at.readOnly) return null;
  if (at.owner === null || connection.gatewayId !== at.owner) return null;
  if (connection.status !== "connected") {
    const code = connection.error?.code;
    return code !== undefined && NOT_COMING_BACK.has(code) ? null : OTHER_WORDS.holding;
  }
  if (!at.holding || !at.interactive) return null;
  return transcriptInSync(connection, at.transcript) ? null : OTHER_WORDS.holding;
}
