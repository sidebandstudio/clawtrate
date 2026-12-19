// Dialling an engine over SSH. Both routes send the engine's own loopback Host.

import type { EngineSocket } from "@clawtrate/engine-client";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocket } from "ws";

/** The URL supplies the Host and path. Only ssh opens a connection. */
export function throughStream(dial: () => Duplex, url: string, onOpen?: () => void): EngineSocket {
  const { hostname, port } = new URL(url);
  const socket = new WebSocket(url, {
    // The ws declaration expects a net.Socket. Node's HTTP client accepts a Duplex here.
    createConnection: () => dial() as Socket,
    // Even a default port belongs in the loopback name the engine compares.
    headers: { host: `${hostname}:${port || "80"}` },
  });
  if (onOpen) {
    const opened = () => {
      socket.off("close", closed);
      onOpen();
    };
    const closed = () => socket.off("open", opened);
    socket.once("open", opened);
    socket.once("close", closed);
  }
  return socket as unknown as EngineSocket;
}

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
