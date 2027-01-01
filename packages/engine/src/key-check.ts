// The other end of an engine's `/key` (`key-way.ts`), and of its listener on the local network
// (`lan/lan.ts`): a socket to an engine that has to show its own key first. Nothing is said to one
// that shows another, a code least of all. The desktop app checks a computer elsewhere with it, and
// a computer that works for another engine checks that one.

import type { X509Certificate } from "node:crypto";
import { isIP, type LookupFunction } from "node:net";
import type { Duplex } from "node:stream";
import { connect } from "node:tls";
import { createWebSocketStream, WebSocket, type ClientOptions } from "ws";
import { pinOf } from "./lan/key.ts";

/** How long an engine has to show its key: what it gives a session itself (`KEY_SESSION_MS`). */
export const SHOW_MS = 10_000;

/** The address beside `url`'s where an engine shows its key. */
export const keyUrl = (url: string): string => new URL("/key", url).href;

/** Whether the key a session showed is `key`, written as the engine writes its pin. */
const isKey = (shown: X509Certificate | undefined, key: string): boolean =>
  shown !== undefined && pinOf(shown.publicKey) === key;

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
 * said either. Null too as it opens. `options`: the socket's own. `slow`: the carrier takes its own
 * time to open, and ends by itself if it doesn't, so the engine's time starts once it did.
 */
export function keyedSocket(
  carrier: WebSocket,
  key: string,
  found: (what: "other" | "none" | null) => void = () => {},
  options: ClientOptions = {},
  slow = false,
): WebSocket {
  let told = false;
  const tell = (what: "other" | "none" | null) => {
    if (!told) found(what);
    told = true;
  };
  carrier.on("error", () => {});
  carrier.once("unexpected-response", (_request, response) => {
    if (response.statusCode === 404) tell("none");
    response.resume();
    carrier.terminate();
  });
  const limit = () => setTimeout(() => carrier.terminate(), SHOW_MS);
  let late = slow ? undefined : limit();
  if (slow) carrier.once("open", () => (late = limit()));
  const socket = new WebSocket("ws://engine/ws", {
    ...options,
    createConnection: ((_: unknown, done: (error: Error | null, session?: Duplex) => void) => {
      sessionIn(carrier, key, () => tell("other")).then(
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
    carrier.terminate();
  });
  return socket;
}

/**
 * A socket to an engine whose connection shows its key itself, as on the local network. The
 * certificate is the engine's own, so its key alone decides, once the encryption stands and before
 * even the request for the socket goes: for any key but `pin` it closes, with nothing said, after
 * `other`. `failed`: told why a connection wasn't made, by the system's own code. `lookup`: how a
 * name is looked up, where Node's own way won't do.
 */
export function pinnedSocket(
  url: string,
  pin: string,
  other: () => void = () => {},
  options: ClientOptions = {},
  failed: (code: string | undefined) => void = () => {},
  lookup?: LookupFunction,
): WebSocket {
  const { hostname, port } = new URL(url);
  const host = hostname.replace(/^\[|\]$/g, "");
  const session = connect({
    host,
    port: Number(port || 443),
    ...(isIP(host) === 0 && { servername: host }),
    ...(lookup && { lookup }),
    rejectUnauthorized: false,
    minVersion: "TLSv1.3",
  });
  const late = setTimeout(() => session.destroy(), SHOW_MS);
  const socket = new WebSocket(url, {
    ...options,
    createConnection: ((_: unknown, done: (error: Error | null, session?: Duplex) => void) => {
      session.once("secureConnect", () => {
        if (isKey(session.getPeerX509Certificate(), pin)) return done(null, session);
        other();
        session.destroy();
      });
      session.once("error", (error: NodeJS.ErrnoException) => failed(error.code));
      session.once("close", () => done(new Error("Another key, or no answer.")));
    }) as never,
  });
  // Every failure also closes the socket.
  session.on("error", () => {});
  socket.on("error", () => {});
  socket.once("open", () => clearTimeout(late));
  socket.once("close", () => {
    clearTimeout(late);
    session.destroy();
  });
  return socket;
}

/** Whether `socket`, one of those, opens: the engine there shows its key. It is closed again. */
export const showsKey = (
  socket: Pick<WebSocket, "onopen" | "onclose" | "close">,
): Promise<boolean> =>
  new Promise((resolve) => {
    socket.onclose = () => resolve(false);
    socket.onopen = () => {
      resolve(true);
      socket.close();
    };
  });
