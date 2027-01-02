// Dialling an engine through what a machine reached over SSH is held by: the forward's Unix socket,
// which `ssh -L` leads to the engine's port on the machine, or on Windows a stream of its own.

import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { EngineSocket } from "@clawtrate/engine-client";
import type { Forward, ForwardFailed } from "@clawtrate/machines";
import { WebSocket } from "ws";

/** `socket`, saying how many bytes came in on its connection, and whether it is `timed`. */
function counted(socket: WebSocket, timed = false): EngineSocket {
  let received = 0;
  // Only from `open` on: what came in one piece with the engine's answer goes to the first reader,
  // which has to be `ws`. From then on ahead of `ws`: counted after it, a message's own bytes would
  // look like more that came in since.
  socket.once("upgrade", ({ socket: way }) =>
    socket.once("open", () =>
      way.prependListener("data", (chunk: Buffer) => (received += chunk.length)),
    ),
  );
  return Object.assign(socket, { received: () => received, timed }) as unknown as EngineSocket;
}

/**
 * A socket to an engine through the Unix socket at `socketPath`. It says the `Host` of the address
 * it is given (`127.0.0.1:<the engine's port>`): over a socket path the engine answers to no other.
 * Pairing and every later connection go the same way.
 */
export function throughSocket(socketPath: string, url: string): EngineSocket {
  const { host, pathname } = new URL(url);
  return counted(new WebSocket(`ws+unix://${socketPath}:${pathname}`, { headers: { host } }));
}

/**
 * A socket to an engine over a forward of its own, which `make` makes and which goes with it: the
 * forward in use may be what died. `ended`: once nothing of either is left, after its close.
 */
export function overOwnForward(
  make: (signal: AbortSignal) => Promise<Forward | ForwardFailed>,
  dial: (forward: Forward) => EngineSocket,
): { socket: EngineSocket; ended: Promise<void> } {
  const stop = new AbortController();
  const ended = Promise.withResolvers<void>();
  let under: EngineSocket | null = null;
  let forward: Forward | null = null;
  const socket: EngineSocket = {
    get readyState() {
      return under?.readyState ?? (stop.signal.aborted ? WebSocket.CLOSED : WebSocket.CONNECTING);
    },
    send: (data) => under?.send(data),
    close: () => end(),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const end = () => {
    if (stop.signal.aborted) return;
    stop.abort();
    if (under !== null) {
      under.onopen = under.onclose = null;
      under.close();
    }
    // One still being made ends by the signal, and what came of it is closed below.
    if (forward !== null) void forward.close().then(ended.resolve, ended.resolve);
    socket.onclose?.(undefined as never);
  };
  void make(stop.signal).then(
    async (made) => {
      if (made.state !== "forwarded" || stop.signal.aborted) {
        if (made.state === "forwarded") await made.close().catch(() => {});
        ended.resolve();
        return end();
      }
      forward = made;
      under = dial(made);
      under.onerror = () => {};
      under.onclose = end;
      under.onopen = () => socket.onopen?.(undefined as never);
    },
    () => {
      ended.resolve();
      end();
    },
  );
  return { socket, ended: ended.promise };
}

/**
 * The same through the stream `dial` opens, which is all it connects by: `url` gives only its `Host`
 * and path. It ends when it isn't open after `limitMs`. `opened`: once the engine answered in it.
 */
export function throughStream(
  dial: () => object,
  url: string,
  limitMs: number,
  opened: () => void,
): EngineSocket {
  const { hostname, port } = new URL(url);
  const socket = new WebSocket(url, {
    // Node's HTTP client takes any duplex stream here; `ws` declares only a socket.
    createConnection: () => dial() as Duplex as Socket,
    // The engine compares the port too, where a URL leaves out the one its scheme has anyway.
    headers: { host: `${hostname}:${port || 80}` },
  });
  const late = setTimeout(() => socket.terminate(), limitMs);
  socket.once("close", () => clearTimeout(late));
  socket.once("open", () => {
    clearTimeout(late);
    opened();
  });
  return counted(socket, true);
}
