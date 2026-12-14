// Dialling an engine through a forward's Unix socket, as a machine reached over SSH is dialled:
// `ssh -L` holds the socket on this computer, and leads it to the engine's port on the machine.

import type { EngineSocket } from "@clawtrate/engine-client";
import { WebSocket } from "ws";

/**
 * A socket to an engine through the Unix socket at `socketPath`. It says the `Host` of the address
 * it is given (`127.0.0.1:<the engine's port>`): over a socket path the engine answers to no other.
 * Pairing and every later connection go the same way.
 */
export function throughSocket(socketPath: string, url: string): EngineSocket {
  const { host, pathname } = new URL(url);
  return new WebSocket(`ws+unix://${socketPath}:${pathname}`, {
    headers: { host },
  }) as unknown as EngineSocket;
}
