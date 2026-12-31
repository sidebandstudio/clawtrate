// A stand-in for an engine that shows a key of its own at `/key`, for the app's end of it.
import type { EngineSocket } from "@clawtrate/engine-client";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import { onTestFinished } from "vitest";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";
import { certificateOf, pinOf } from "../../../packages/engine/src/lan/key.ts";

/**
 * An engine with a key of its own at `/key`: what it heard in each session, and `answers`, what it
 * does at each message there. `first`: what it says in one piece with its answer to a request.
 */
export async function engineWithKey(
  answers: (socket: WebSocket, said: string) => void = (socket) => socket.send("welcome"),
  first?: string,
) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const secureContext = createSecureContext({
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: certificateOf(privateKey),
    minVersion: "TLSv1.3",
  });
  const heard: string[] = [];
  const sockets = new WebSocketServer({ noServer: true });
  sockets.on("connection", (socket) =>
    socket.on("message", (data) => {
      heard.push(String(data));
      answers(socket, String(data));
    }),
  );
  const inner = createServer().on("upgrade", (request, socket, head) => {
    heard.push(`upgrade ${request.url}`);
    socket.cork();
    sockets.handleUpgrade(request, socket, head, (each) => {
      if (first !== undefined) each.send(first);
      sockets.emit("connection", each);
    });
    socket.uncork();
  });
  const server = createServer();
  const carriers = new WebSocketServer({ server, path: "/key" });
  carriers.on("connection", (carrier) => {
    const session = new TLSSocket(createWebSocketStream(carrier), {
      isServer: true,
      secureContext,
    });
    session.on("error", () => {});
    inner.emit("connection", session);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    for (const each of carriers.clients) each.terminate();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    key: pinOf(publicKey),
    port,
    heard,
    dial: () => new WebSocket(`ws://127.0.0.1:${port}/key`) as unknown as EngineSocket,
  };
}
