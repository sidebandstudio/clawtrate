// A loopback proxy to the check's engine socket, which a check cuts (every socket closed, nothing
// listening) and restores at the same port. A pairing code names the proxy, so the engine must
// receive that address. Tests using the engine's own session instead need its own address and
// record the messages for their assertions. Both modes accept WebSocket upgrades only.
import { createServer, Socket, type Server } from "node:net";

export class EngineProxy {
  #server: Server | null = null;
  readonly #sockets = new Set<Socket>();
  /** Each connection's way from the engine to the app. */
  readonly #links = new Set<[Socket, Socket]>();
  #holding = false;
  readonly #target: URL;
  readonly #record: boolean;
  /** When each connection that requested a WebSocket upgrade opened. */
  readonly upgrades: number[] = [];
  port = 0;
  /**
   * Each connection's first request head, as the app sent it, in the order they came. Only that
   * head is read and renamed: enough while every connection is an upgrade to the engine's socket,
   * which has no second request (F-557's check asserts it of each head here).
   */
  readonly heads: string[] = [];
  /** Each text message the app sent the engine through here, whole, in the order it came. */
  readonly sent: string[] = [];
  /** Hold the next earlier page and everything behind it until the check lets them through together. */
  holdHistory: Promise<void> | null = null;

  constructor(url: string, mode: "pair" | "record") {
    this.#target = new URL(url);
    this.#record = mode === "record";
  }

  /** Listens, and resolves with the engine's address as the app reaches it through here. */
  async start(): Promise<string> {
    await this.#listen(0);
    const through = new URL(this.#target);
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

  /** What the engine sends the app waits here, in order, until `release`; the app's frames go. */
  hold() {
    this.#holding = true;
    for (const [upstream, client] of this.#links) upstream.unpipe(client);
  }

  release() {
    if (!this.#holding) return;
    this.#holding = false;
    for (const [upstream, client] of this.#links) upstream.pipe(client);
  }

  /**
   * Reads the app's WebSocket frames as they pass, into `sent`: each frame masked, as a client's
   * are, and none compressed, as the engine offers no compression.
   */
  #messages(upstream: Socket): (chunk: Buffer) => void {
    let pending = Buffer.alloc(0);
    let parts: Buffer[] = [];
    let text = false;
    return (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (pending.length < 2) return;
        const fin = (pending[0]! & 0x80) !== 0;
        const opcode = pending[0]! & 0x0f;
        let length = pending[1]! & 0x7f;
        let at = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          at = 4;
        } else if (length === 127) {
          if (pending.length < 10) return;
          length = Number(pending.readBigUInt64BE(2));
          at = 10;
        }
        const masked = (pending[1]! & 0x80) !== 0;
        if (masked && pending.length < at + 4) return;
        const mask = pending.subarray(at, masked ? at + 4 : at);
        at += mask.length;
        if (pending.length < at + length) return;
        const payload = Buffer.from(pending.subarray(at, at + length));
        pending = pending.subarray(at + length);
        if (masked)
          for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
        if (opcode === 1) text = true;
        if (opcode !== 0 && opcode !== 1 && opcode !== 2) continue;
        parts.push(payload);
        if (!fin) continue;
        if (text) {
          const message = Buffer.concat(parts).toString("utf8");
          this.sent.push(message);
          if (this.holdHistory && JSON.parse(message).kind === "task.history") {
            upstream.pause();
            void this.holdHistory.then(() => upstream.resume());
            this.holdHistory = null;
          }
        }
        parts = [];
        text = false;
      }
    };
  }

  #listen(port: number) {
    const server = createServer((client) => {
      const openedAt = Date.now();
      const upstream = new Socket();
      for (const socket of [client, upstream]) {
        this.#sockets.add(socket);
        socket.on("close", () => this.#sockets.delete(socket));
        socket.on("error", () => {
          client.destroy();
          upstream.destroy();
        });
      }
      upstream.connect(Number(this.#target.port), "127.0.0.1");
      let held = Buffer.alloc(0);
      const upgrade = (chunk: Buffer) => {
        held = Buffer.concat([held, chunk]);
        const end = held.indexOf("\r\n\r\n");
        if (end < 0 && held.length < 16_384) return;
        client.off("data", upgrade);
        const at = end < 0 ? held.length : end;
        const sent = held.subarray(0, at).toString("latin1");
        if (this.#record) this.heads.push(sent);
        if (!/\r\nupgrade:[ \t]*websocket[ \t]*\r\n/i.test(`${sent}\r\n`)) {
          client.destroy();
          upstream.destroy();
          return;
        }
        this.upgrades.push(openedAt);
        if (!this.#record) {
          upstream.write(held);
          client.pipe(upstream);
          return;
        }
        const head = sent.replaceAll(`127.0.0.1:${this.port}`, `127.0.0.1:${this.#target.port}`);
        upstream.write(Buffer.concat([Buffer.from(head, "latin1"), held.subarray(at)]));
        if (end >= 0) {
          const read = this.#messages(upstream);
          read(held.subarray(at + 4));
          client.on("data", read);
        }
        client.pipe(upstream);
      };
      client.on("data", upgrade);
      const link: [Socket, Socket] = [upstream, client];
      this.#links.add(link);
      client.on("close", () => this.#links.delete(link));
      if (!this.#holding) upstream.pipe(client);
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
