// A Node-only proof with two previously approved public keys. No enrollment, directory,
// credential, engine protocol or listening port. Neither endpoint is used by a build.
import { constants, X509Certificate } from "node:crypto";
import type { Socket } from "node:net";
import { connect, createServer, type TLSSocket } from "node:tls";
import { pinOf, type LanMaterial } from "../src/lan/key.ts";

type PublicPeer = Pick<LanMaterial, "cert" | "pin">;
type Clock = {
  elapsed(): number;
  after(ms: number, fn: () => void): () => void;
};

function identity(own: LanMaterial, peer: PublicPeer) {
  return {
    key: own.key,
    cert: own.cert,
    ca: peer.cert,
    rejectUnauthorized: true,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3",
    secureOptions: constants.SSL_OP_NO_TICKET,
  } as const;
}

/** Dial the fixed relay address separately. The one-use name is never a DNS destination. */
export function connectToEngine(
  outbound: Socket,
  name: string,
  phone: LanMaterial,
  engine: PublicPeer,
): TLSSocket {
  return connect({
    ...identity(phone, engine),
    socket: outbound,
    servername: name,
    checkServerIdentity: (_host, certificate) =>
      pinOf(new X509Certificate(certificate.raw).publicKey) === engine.pin
        ? undefined
        : new Error("This is a different computer."),
  });
}

/** One authorization from an independent clock on the engine, shared by every reconnect. */
export function authorizeDevice(
  engine: LanMaterial,
  device: PublicPeer,
  clock: Clock,
  receive: (bytes: Buffer, connection: TLSSocket) => void,
) {
  const until = clock.elapsed() + 60_000;
  const active = new Set<Socket>();
  let revoked = false;
  const current = () => !revoked && clock.elapsed() < until;
  const revoke = () => {
    revoked = true;
    cancel();
    for (const socket of active) socket.destroy();
    active.clear();
  };
  const cancel = clock.after(60_000, revoke);

  return {
    revoke,
    /** The engine connects out. Only the device at the other end may speak first in TLS. */
    attach(outbound: Socket, name: string) {
      if (!current()) {
        outbound.destroy();
        return;
      }
      active.add(outbound);
      outbound.once("close", () => active.delete(outbound));
      const server = createServer(
        {
          ...identity(engine, device),
          requestCert: true,
          handshakeTimeout: 10_000,
        },
        (socket) => {
          socket.on("error", () => socket.destroy());
          const peer = socket.getPeerX509Certificate();
          if (
            !current() ||
            !socket.authorized ||
            socket.isSessionReused() ||
            socket.servername !== name ||
            !peer ||
            pinOf(peer.publicKey) !== device.pin
          ) {
            socket.destroy();
            return;
          }
          active.delete(outbound);
          active.add(socket);
          socket.once("close", () => active.delete(socket));
          socket.on("data", (bytes: Buffer) => {
            if (!current()) return revoke();
            receive(bytes, socket);
          });
          // The proof's single ready byte lets the phone observe mutual authentication.
          socket.write(Buffer.from([1]));
        },
      );
      server.on("tlsClientError", (_error, socket) => socket.destroy());
      server.emit("connection", outbound);
    },
  };
}
