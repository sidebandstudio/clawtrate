// The app's end of an engine's `/key` (`packages/engine/src/key-way.ts`): a socket to an engine that
// has to show its own key first. Nothing is said to one that shows another, a code least of all.

import type { EngineSocket } from "@clawtrate/engine-client";
import { createHash, type X509Certificate } from "node:crypto";
import type { Duplex } from "node:stream";
import { connect } from "node:tls";
import { createWebSocketStream, WebSocket } from "ws";

/** How long an engine has to show its key: what it gives a session itself (`KEY_SESSION_MS`). */
const SHOW_MS = 10_000;

/** The address beside `url`'s where an engine shows its key. */
export const keyUrl = (url: string): string => new URL("/key", url).href;

/** Whether the key a session showed is `key`, written as the engine writes its pin (`pinOf`). */
const isKey = (shown: X509Certificate | undefined, key: string): boolean =>
  shown !== undefined &&
  createHash("sha256")
    .update(shown.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64url") === key;

/** The session in `carrier`, an engine's `/key`, once that engine showed `key`; rejects for another. */
async function sessionIn(carrier: WebSocket, key: string): Promise<Duplex> {
  await new Promise<void>((resolve, reject) => {
    carrier.once("open", resolve).once("error", reject).once("close", reject);
  });
  return new Promise((resolve, reject) => {
    const session = connect({
      socket: createWebSocketStream(carrier),
      // The certificate is the engine's own: its key is what is checked.
      rejectUnauthorized: false,
      minVersion: "TLSv1.3",
    });
    session.on("error", reject).once("close", reject);
    // Cut off, a session doesn't end by itself.
    carrier.once("close", () => session.destroy());
    session.once("secureConnect", () => {
      if (isKey(session.getPeerX509Certificate(), key)) resolve(session);
      else session.destroy();
    });
  });
}

/**
 * A socket to the engine behind `carrier`, a connection to its `/key`. It opens only once that
 * engine showed `key`, inside the same connection; for any other it closes, with nothing said.
 */
export function keyedSocket(carrier: EngineSocket, key: string): EngineSocket {
  const under = carrier as unknown as WebSocket;
  under.on("error", () => {});
  const late = setTimeout(() => under.terminate(), SHOW_MS);
  const socket = new WebSocket("ws://engine/ws", {
    createConnection: ((_: unknown, done: (error: Error | null, session?: Duplex) => void) => {
      sessionIn(under, key).then(
        (session) => done(null, session),
        () => done(new Error("Another key, or none.")),
      );
    }) as never,
  });
  socket.on("error", () => {});
  socket.once("open", () => clearTimeout(late));
  socket.once("close", () => {
    clearTimeout(late);
    under.terminate();
  });
  return socket as unknown as EngineSocket;
}

/** Whether `socket`, one of those, opens: the engine there shows its key. It is closed again. */
export const showsKey = (socket: EngineSocket): Promise<boolean> =>
  new Promise((resolve) => {
    socket.onclose = () => resolve(false);
    socket.onopen = () => {
      resolve(true);
      socket.close();
    };
  });
