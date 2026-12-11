// A loopback proxy to the check's engine socket, which a check cuts (every socket closed, nothing
// listening) and restores at the same port. It passes WebSockets only: each connection's one
// request is the socket's upgrade, whose head names the engine's address, in its Host and Origin,
// instead of the proxy's, since the engine lets in only its own; after it come frames. A connection
// that asks for anything else is closed unanswered.
import { createServer, Socket, type Server } from "node:net";

export class EngineProxy {
  #server: Server | null = null;
  readonly #sockets = new Set<Socket>();
  readonly #target: number;
  port = 0;

  constructor(target: number) {
    this.#target = target;
  }

  /** Listens, and resolves with the engine's address `url` as the app reaches it through here. */
  async start(url: string): Promise<string> {
    await this.#listen(0);
    const through = new URL(url);
    through.port = String(this.port);
    return through.toString();
  }

  /** The connection drops, and the engine cannot be reached until `restore`. */
  async cut() {
    const server = this.#server;
    this.#server = null;
    for (const socket of this.#sockets) socket.destroy();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  restore() {
    return this.#listen(this.port);
  }

  #listen(port: number) {
    const server = createServer((client) => {
      const upstream = new Socket();
      for (const socket of [client, upstream]) {
        this.#sockets.add(socket);
        socket.on("close", () => this.#sockets.delete(socket));
        socket.on("error", () => {
          client.destroy();
          upstream.destroy();
        });
      }
      upstream.connect(this.#target, "127.0.0.1");
      // The upgrade's head goes upstream naming the engine's address, then the frames as they come.
      let held = Buffer.alloc(0);
      const rename = (chunk: Buffer) => {
        held = Buffer.concat([held, chunk]);
        const end = held.indexOf("\r\n\r\n");
        if (end < 0 && held.length < 16_384) return;
        client.off("data", rename);
        const at = end < 0 ? held.length : end;
        if (
          !/\r\nupgrade:[ \t]*websocket[ \t]*\r\n/i.test(
            held.subarray(0, at + 2).toString("latin1"),
          )
        ) {
          client.destroy();
          upstream.destroy();
          return;
        }
        const head = held
          .subarray(0, at)
          .toString("latin1")
          .replaceAll(`127.0.0.1:${this.port}`, `127.0.0.1:${this.#target}`);
        upstream.write(Buffer.concat([Buffer.from(head, "latin1"), held.subarray(at)]));
        client.pipe(upstream);
      };
      client.on("data", rename);
      upstream.pipe(client);
    });
    this.#server = server;
    return new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        this.port = (server.address() as { port: number }).port;
        resolve();
      });
    });
  }
}
