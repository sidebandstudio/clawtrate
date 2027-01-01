// The app's end of an engine's `/key` and of its key on the local network: the engine package's own
// checks (`key-check.ts`), on the app's kind of socket.

import type { KeyFound } from "@clawtrate/core";
import type { EngineSocket } from "@clawtrate/engine-client";
import * as check from "@clawtrate/engine/key-check";
import type { LookupFunction } from "node:net";
import type { WebSocket } from "ws";

export { keyUrl } from "@clawtrate/engine/key-check";

/** `check.keyedSocket`: a socket that opens only at the engine that shows `key`. */
export const keyedSocket = (
  carrier: EngineSocket,
  key: string,
  found?: (what: KeyFound | null) => void,
  slow?: boolean,
): EngineSocket =>
  check.keyedSocket(
    carrier as unknown as WebSocket,
    key,
    found,
    {},
    slow,
  ) as unknown as EngineSocket;

/** `check.pinnedSocket`: a socket that opens only where the connection itself shows `pin`'s key. */
export const pinnedSocket = (
  url: string,
  pin: string,
  other?: () => void,
  failed?: (code: string | undefined) => void,
  lookup?: LookupFunction,
): EngineSocket =>
  check.pinnedSocket(url, pin, other, undefined, failed, lookup) as unknown as EngineSocket;

/** Whether `socket`, one of those, opens: the engine there shows its key. It is closed again. */
export const showsKey = (socket: EngineSocket): Promise<boolean> =>
  check.showsKey(socket as unknown as WebSocket);
