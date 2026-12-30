// A loopback proxy to the check's engine socket, which a check cuts (every socket closed, nothing
// listening) and restores at the same port. A pairing code names the proxy, so the engine must
// receive that address. Tests using the engine's own session instead need its own address and
// record the messages for their assertions. Both modes accept WebSocket upgrades only.
import { createServer, Socket, type Server } from "node:net";
import { Transform, type Readable } from "node:stream";

/** Where a WebSocket frame's payload starts and the frame ends, once `bytes` hold all of it. */
function frameAt(bytes: Buffer): { start: number; end: number } | null {
  if (bytes.length < 2) return null;
  let length = bytes[1]! & 0x7f;
  let start = 2;
  if (length === 126) {
    if (bytes.length < 4) return null;
    length = bytes.readUInt16BE(2);
    start = 4;
  } else if (length === 127) {
    if (bytes.length < 10) return null;
    length = Number(bytes.readBigUInt64BE(2));
    start = 10;
  }
  if (bytes[1]! & 0x80) start += 4;
  return bytes.length < start + length ? null : { start, end: start + length };
}

/**
 * What the engine sends the app, passed on in whole frames after the upgrade's answer, so a hold
 * starts between two frames. While held, only the engine's pong goes on: the app lets a connection
 * go that sends it nothing for 45 s (`SILENT_MS`), and a check can hold longer than that.
 */
function engineFrames() {
  let pending = Buffer.alloc(0);
  let upgraded = false;
  let held: Buffer[] | null = null;
  const frames = new Transform({
    transform(chunk: Buffer, _, done) {
      pending = Buffer.concat([pending, chunk]);
      if (!upgraded) {
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return done();
        upgraded = true;
        this.push(pending.subarray(0, end + 4));
        pending = pending.subarray(end + 4);
      }
      for (let at = frameAt(pending); at; at = frameAt(pending)) {
        const frame = pending.subarray(0, at.end);
        pending = pending.subarray(at.end);
        const pong =
          (frame[0]! & 0x0f) === 1 && frame.subarray(at.start).toString() === '{"t":"pong"}';
        if (held && !pong) held.push(frame);
        else this.push(frame);
      }
      done();
    },
  });
  const holdUntil = (until: Promise<void>) => {
    held = [];
    void until.then(() => {
      for (const frame of held!) frames.push(frame);
      held = null;
    });
  };
  return Object.assign(frames, { holdUntil });
}

export class EngineProxy {
  #server: Server | null = null;
  readonly #sockets = new Set<Socket>();
  /** Each connection's way from the engine to the app. */
  readonly #links = new Set<[Readable, Socket]>();
  #holding = false;
  /** The kind of the app's message that starts the hold, while one is asked for. */
  #holdAt: string | null = null;
  /** The engine's sockets of the connections whose app's message waits here. */
  readonly #corked = new Set<Socket>();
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

  /**
   * From the app's next message of `kind` on, everything waits here, in order, until `release`:
   * that message and what follows it, and what the engine sends the app. Until that message comes
   * the connection stays live, however long the app takes to send it.
   */
  holdFrom(kind: string) {
    this.#holdAt = kind;
  }

  /** Whether the message `holdFrom` named has come and waits here. */
  get holding() {
    return this.#holding;
  }

  release() {
    this.#holdAt = null;
    if (!this.#holding) return;
    this.#holding = false;
    for (const [upstream, client] of this.#links) upstream.pipe(client);
    for (const upstream of this.#corked) upstream.uncork();
    this.#corked.clear();
  }

  /**
   * Reads the app's WebSocket frames as they pass, into `sent`: each frame masked, as a client's
   * are, and none compressed, as the engine offers no compression.
   */
  #messages(
    upstream: Socket,
    fromEngine: ReturnType<typeof engineFrames>,
  ): (chunk: Buffer) => void {
    let pending = Buffer.alloc(0);
    let parts: Buffer[] = [];
    let text = false;
    return (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const at = frameAt(pending);
        if (!at) return;
        const fin = (pending[0]! & 0x80) !== 0;
        const opcode = pending[0]! & 0x0f;
        const masked = (pending[1]! & 0x80) !== 0;
        const mask = pending.subarray(masked ? at.start - 4 : at.start, at.start);
        const payload = Buffer.from(pending.subarray(at.start, at.end));
        pending = pending.subarray(at.end);
        if (masked)
          for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
        if (opcode === 1) text = true;
        if (opcode !== 0 && opcode !== 1 && opcode !== 2) continue;
        parts.push(payload);
        if (!fin) continue;
        if (text) {
          const message = Buffer.concat(parts).toString("utf8");
          this.sent.push(message);
          if (this.#holdAt !== null && JSON.parse(message).kind === this.#holdAt) {
            this.#holdAt = null;
            this.#holding = true;
            // This reads each chunk before the pipe writes it, so the message's own end waits too.
            upstream.cork();
            this.#corked.add(upstream);
            for (const [engine, app] of this.#links) engine.unpipe(app);
          }
          if (this.holdHistory && JSON.parse(message).kind === "task.history") {
            fromEngine.holdUntil(this.holdHistory);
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
      const frames = engineFrames();
      const fromEngine = this.#record ? upstream.pipe(frames) : upstream;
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
          const read = this.#messages(upstream, frames);
          read(held.subarray(at + 4));
          client.on("data", read);
        }
        client.pipe(upstream);
      };
      client.on("data", upgrade);
      const link: [Readable, Socket] = [fromEngine, client];
      this.#links.add(link);
      client.on("close", () => this.#links.delete(link));
      if (!this.#holding) fromEngine.pipe(client);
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
