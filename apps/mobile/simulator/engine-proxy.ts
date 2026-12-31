// A loopback proxy to the check's engine socket, which a check cuts (every socket closed, nothing
// listening) and restores at the same port. A pairing code names the proxy, so the engine must
// receive that address. Tests using the engine's own session instead need its own address and
// record the messages for their assertions. Both modes accept WebSocket upgrades only.
import { createServer, Socket, type Server } from "node:net";
import { Transform } from "node:stream";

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
 * starts between two frames. While held, only keepalives go on: the app lets a connection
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
        if (held && !pong && (frame[0]! & 0x0f) < 8) held.push(frame);
        else this.push(frame);
      }
      done();
    },
  });
  const holdUntil = (until: Promise<void>) => {
    if (held) return;
    held = [];
    void until.then(() => {
      if (!frames.writableEnded) for (const frame of held!) frames.push(frame);
      held = null;
    });
  };
  return Object.assign(frames, { holdUntil });
}

export class EngineProxy {
  #server: Server | null = null;
  readonly #sockets = new Set<Socket>();
  /** Each connection's way from the engine to the app. */
  readonly #links = new Set<ReturnType<typeof engineFrames>>();
  #holding: PromiseWithResolvers<void> | null = null;
  /** The kind of the app's message that starts the hold, while one is asked for. */
  #holdAt: string | null = null;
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
  /** Hold earlier pages and what follows them, also if the app reconnects before release. */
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
   * From the app's next message of `kind` on, hold traffic both ways in order until `release`.
   * Only keepalives pass, so a slow screen read doesn't cost the app its connection.
   */
  holdFrom(kind: string) {
    this.#holdAt = kind;
  }

  /** Whether the message `holdFrom` named has come and waits here. */
  get holding() {
    return this.#holding !== null;
  }

  release() {
    this.#holdAt = null;
    this.#holding?.resolve();
    this.#holding = null;
  }

  /**
   * Reads the app's WebSocket frames as they pass, into `sent`: each frame masked, as a client's
   * are, and none compressed, as the engine offers no compression.
   */
  #messages(fromEngine: ReturnType<typeof engineFrames>) {
    let pending = Buffer.alloc(0);
    let parts: Buffer[] = [];
    let text = false;
    // A hold starts at the first frame of a message, even when its kind is in the last.
    let raw: Buffer[] = [];
    const frames = new Transform({
      transform: (chunk: Buffer, _, done) => {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          const at = frameAt(pending);
          if (!at) return done();
          const fin = (pending[0]! & 0x80) !== 0;
          const opcode = pending[0]! & 0x0f;
          const frame = pending.subarray(0, at.end);
          if (opcode >= 8) {
            frames.push(frame);
            pending = pending.subarray(at.end);
            continue;
          }
          raw.push(frame);
          const masked = (pending[1]! & 0x80) !== 0;
          const mask = pending.subarray(masked ? at.start - 4 : at.start, at.start);
          const payload = Buffer.from(pending.subarray(at.start, at.end));
          pending = pending.subarray(at.end);
          if (masked)
            for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
          if (opcode === 1) text = true;
          parts.push(payload);
          if (!fin) continue;
          const message = text ? Buffer.concat(parts).toString("utf8") : null;
          if (message !== null) {
            this.sent.push(message);
            if (this.#holdAt !== null && JSON.parse(message).kind === this.#holdAt) {
              this.#holdAt = null;
              this.#holding = Promise.withResolvers<void>();
              for (const link of this.#links) link.holdUntil(this.#holding.promise);
            }
            if (this.holdHistory && JSON.parse(message).kind === "task.history")
              fromEngine.holdUntil(this.holdHistory);
          }
          const bytes = raw.length === 1 ? frame : Buffer.concat(raw);
          if (this.#holding && message !== '{"t":"ping"}')
            void this.#holding.promise.then(() => {
              if (!frames.writableEnded) frames.push(bytes);
            });
          else frames.push(bytes);
          raw = [];
          parts = [];
          text = false;
        }
      },
    });
    return frames;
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
        upstream.write(head + "\r\n\r\n", "latin1");
        const messages = this.#messages(frames);
        messages.pipe(upstream);
        messages.write(held.subarray(at + 4));
        client.pipe(messages);
      };
      client.on("data", upgrade);
      this.#links.add(frames);
      client.on("close", () => this.#links.delete(frames));
      if (this.#holding) frames.holdUntil(this.#holding.promise);
      fromEngine.pipe(client);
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
