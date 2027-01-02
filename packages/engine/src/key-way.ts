// A way to the engine's socket for a device that knows the engine's key. Whatever reaches the engine
// on its loopback listener (a tunnel, a proxy, SSH) carries the binary messages of a WebSocket at
// `/key`. In them is one TLS 1.3 session with the engine's own key, and in that the same upgrade to
// `/ws` as anywhere. The device checks the key before it says anything, so what carries the session
// can neither read it nor answer in the engine's place. Node's own TLS does both halves of the work.
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { createSecureContext, TLSSocket, type SecureContext } from "node:tls";
import { createWebSocketStream, WebSocketServer, type WebSocket } from "ws";
import type { LanMaterial } from "./lan/key.ts";
import type { ServerClock } from "./server.ts";

export const KEY_PATH = "/key";
/** How long a device may take over its session and its upgrade; then it has its hello's deadline. */
export const KEY_SESSION_MS = 10_000;
/** One message of what carries a session: a few TLS records, whatever is said inside. */
const CARRIED_BYTES = 1024 * 1024;

/** Gets the upgrade in a session, and says `taken` once the engine's own socket has it. */
type Inside = (request: IncomingMessage, session: Duplex, head: Buffer, taken: () => void) => void;

export interface KeyWay {
  /** Takes an upgrade at `/key`, already let in by its host and origin; `inside` gets the one in it. */
  open(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    key: LanMaterial,
    inside: Inside,
  ): void;
  /** The sessions no socket of the engine's has taken yet: each holds a pending place. */
  pending(): number;
  /** Ends the sessions not taken yet; the others end with the engine's sockets. */
  close(): void;
  /** Cuts whatever still carries a session: its own close may wait 30 seconds for the other side. */
  cut(): void;
}

export function createKeyWay(clock: ServerClock): KeyWay {
  const carriers = new WebSocketServer({ noServer: true, maxPayload: CARRIED_BYTES });
  /** Each session not taken yet: what it is handed to, and what ends it with its carrier. */
  const waiting = new Map<Duplex, { inside: Inside; taken: () => void; end: () => void }>();
  let context: { of: LanMaterial; secure: SecureContext } | undefined;

  // Never listens: it reads the one upgrade in a session, and answers anything else as no page.
  const inner = createServer((_request, response) => {
    response.writeHead(404, { Connection: "close" }).end();
  });
  inner.on("upgrade", (request: IncomingMessage, session: Duplex, head: Buffer) => {
    const held = waiting.get(session);
    if (held === undefined) session.destroy();
    else held.inside(request, session, head, held.taken);
  });

  const carry = (carrier: WebSocket, key: LanMaterial, inside: Inside): void => {
    if (context?.of !== key) {
      const secure = createSecureContext({ key: key.key, cert: key.cert, minVersion: "TLSv1.3" });
      context = { of: key, secure };
    }
    const under = createWebSocketStream(carrier);
    const session = new TLSSocket(under, { isServer: true, secureContext: context.secure });
    const taken = (): void => {
      cancel();
      waiting.delete(session);
    };
    // Both halves: a session whose carrier was cut in its handshake never closes by itself, and an
    // answer the device doesn't read keeps both open.
    const end = (): void => {
      taken();
      session.destroy();
      carrier.terminate();
    };
    const cancel = clock.after(KEY_SESSION_MS, end);
    waiting.set(session, { inside, taken, end });
    carrier.on("close", () => {
      if (waiting.has(session)) end();
    });
    // Once taken, Node and `ws` end each with the other. Node listens for an error on both, so a
    // device that breaks its session throws nothing here.
    inner.emit("connection", session);
  };

  return {
    open(request, socket, head, key, inside) {
      carriers.handleUpgrade(request, socket, head, (carrier) => carry(carrier, key, inside));
    },
    pending: () => waiting.size,
    close() {
      for (const { end } of waiting.values()) end();
    },
    cut() {
      for (const carrier of carriers.clients) carrier.terminate();
    },
  };
}
