// The app's end of an engine's `/key` (`packages/engine/src/key-way.ts`): a socket to an engine that
// has to show its own key first. Nothing is said to one that shows another, a code least of all.

import type { KeyFound } from "@clawtrate/core";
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

/**
 * The session in `carrier`, an engine's `/key`, once that engine showed `key`; rejects for another,
 * after `other`.
 */
async function sessionIn(carrier: WebSocket, key: string, other: () => void): Promise<Duplex> {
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
      if (isKey(session.getPeerX509Certificate(), key)) return resolve(session);
      other();
      session.destroy();
    });
  });
}

/**
 * A socket to the engine behind `carrier`, a connection to its `/key`. It opens only once that
 * engine showed `key`, inside the same connection; for any other it closes, with nothing said.
 * `found`: told once what was there in place of that key, before it closes unopened: another one,
 * `none`, as an engine with no key to show answers that it has no such page, or null when nothing
 * said either. Null too as it opens.
 */
export function keyedSocket(
  carrier: EngineSocket,
  key: string,
  found: (what: KeyFound | null) => void = () => {},
): EngineSocket {
  let told = false;
  const tell = (what: KeyFound | null) => {
    if (!told) found(what);
    told = true;
  };
  const under = carrier as unknown as WebSocket;
  under.on("error", () => {});
  under.once("unexpected-response", (_request, response) => {
    if (response.statusCode === 404) tell("none");
    response.resume();
    under.terminate();
  });
  const late = setTimeout(() => under.terminate(), SHOW_MS);
  const socket = new WebSocket("ws://engine/ws", {
    createConnection: ((_: unknown, done: (error: Error | null, session?: Duplex) => void) => {
      sessionIn(under, key, () => tell("other")).then(
        (session) => done(null, session),
        () => done(new Error("Another key, or none.")),
      );
    }) as never,
  });
  socket.on("error", () => {});
  socket.once("open", () => {
    tell(null);
    clearTimeout(late);
  });
  socket.once("close", () => {
    tell(null);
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
