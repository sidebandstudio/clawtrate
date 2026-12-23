// A stand-in device that checks the engine's key before it says anything, and a stand-in proxy
// between them, as Tailscale or a person's own is: it ends the outer WebSocket and copies on.
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect as connectTls } from "node:tls";
import { onTestFinished } from "vitest";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";
import { pinOf } from "../src/lan/key.ts";
import { peerOf, type Peer } from "./socket.ts";

export class WrongKey extends Error {}

/** What carries a session: a WebSocket at `/key`, open. */
export async function carrierTo(
  port: number,
  { host, path = "/key" }: { host?: string; path?: string } = {},
): Promise<WebSocket> {
  const carrier = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
    ...(host !== undefined && { headers: { host } }),
  });
  onTestFinished(() => carrier.terminate());
  await once(carrier, "open");
  carrier.on("error", () => {});
  return carrier;
}

/** The TLS session in a carrier, its key checked: nothing is said to an engine with another. */
export async function sessionIn(carrier: WebSocket, pin: string) {
  const session = connectTls({
    socket: createWebSocketStream(carrier),
    rejectUnauthorized: false,
    minVersion: "TLSv1.3",
  });
  await once(session, "secureConnect");
  session.on("error", () => {});
  const shown = session.getPeerX509Certificate();
  if (shown === undefined || pinOf(shown.publicKey) !== pin) {
    session.destroy();
    carrier.terminate();
    throw new WrongKey("Another key: nothing was said.");
  }
  return session;
}

/** A device's connection by `/key`: past the key it speaks to `/ws` as on any other. */
export async function keyConnect(
  port: number,
  pin: string,
  options: { host?: string; inner?: string; path?: string } = {},
): Promise<Peer & { carrier: WebSocket }> {
  const { host, inner = "engine", path = "/ws" } = options;
  const carrier = await carrierTo(port, host === undefined ? {} : { host });
  const session = await sessionIn(carrier, pin);
  const socket = new WebSocket(`ws://${inner}${path}`, { createConnection: () => session });
  return { ...(await peerOf(socket)), carrier };
}

/** Listens for `host` and copies to and from the engine at `to`; `seen` is every byte it carried. */
export async function proxyTo(to: number, host: string) {
  const seen: Buffer[] = [];
  const server = createServer();
  const ways = new WebSocketServer({ server });
  ways.on("connection", (near, request) => {
    const far = new WebSocket(`ws://127.0.0.1:${to}${request.url}`, { headers: { host } });
    const early: { data: Buffer; binary: boolean }[] = [];
    near.on("message", (data: Buffer, binary) => {
      seen.push(data);
      if (far.readyState === WebSocket.OPEN) far.send(data, { binary });
      else early.push({ data, binary });
    });
    far.on("open", () => early.splice(0).forEach(({ data, binary }) => far.send(data, { binary })));
    far.on("message", (data: Buffer, binary) => {
      seen.push(data);
      near.send(data, { binary });
    });
    near.on("close", () => far.terminate());
    far.on("close", () => near.terminate());
    near.on("error", () => {});
    far.on("error", () => near.terminate());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    for (const each of ways.clients) each.terminate();
    server.close();
  });
  return {
    port: (server.address() as AddressInfo).port,
    saw: () => Buffer.concat(seen).toString("latin1"),
  };
}
