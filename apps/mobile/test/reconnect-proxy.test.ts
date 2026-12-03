// The Settings check's rule for Reconnect (#611), and the proxy's view of the gateway's hello it
// rests on. The Simulator check only ever sees the rule pass, so its failing cases are proven here,
// with what its failure says about which side closed each connection (#1145).

import { createServer, Socket, type Server } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeWatcher,
  connectionLines,
  describeConnections,
  gatewayRpcTrace,
  helloWatcher,
  Proxy,
  reconnectedOnce,
  reconnectFailure,
  reconnecting,
  reconnectNotice,
  type ProxiedClose,
  type ProxiedConnection,
} from "../simulator/harness.ts";

const at = (hello: boolean, closed: boolean, openedAt = 0): ProxiedConnection => ({
  upgrade: true,
  hello,
  closed,
  openedAt,
  closedAt: closed ? openedAt + 100 : null,
});
/** A connection as `at` makes it, with which side the proxy saw close it. */
const by = (connection: ProxiedConnection, close: ProxiedClose): ProxiedConnection => ({
  ...connection,
  close,
});

describe("reconnectedOnce", () => {
  it("passes one connection that got hello", () => {
    expect(reconnectedOnce([at(true, false)])).toBe(true);
  });

  it("fails one connection that got hello and has since closed: it dropped", () => {
    expect(reconnectedOnce([at(true, true)])).toBe(false);
  });

  it("passes a first connect closed without hello, then one with hello still open", () => {
    expect(reconnectedOnce([at(false, true), at(true, false)])).toBe(true);
  });

  it("fails two connections that each got hello: a drop and a reconnect", () => {
    expect(reconnectedOnce([at(true, true), at(true, false)])).toBe(false);
  });

  it("passes two connects closed without hello, then one with hello still open (#1032)", () => {
    expect(reconnectedOnce([at(false, true), at(false, true), at(true, false)])).toBe(true);
  });

  it("passes three connects closed without hello, then one with hello still open", () => {
    expect(
      reconnectedOnce([at(false, true), at(false, true), at(false, true), at(true, false)]),
    ).toBe(true);
  });

  it("fails four connects closed without hello, then one with hello still open: a retry storm", () => {
    expect(
      reconnectedOnce([
        at(false, true),
        at(false, true),
        at(false, true),
        at(false, true),
        at(true, false),
      ]),
    ).toBe(false);
  });

  it("fails two connects closed without hello, then one that got hello and closed: it dropped", () => {
    expect(reconnectedOnce([at(false, true), at(false, true), at(true, true)])).toBe(false);
  });

  it("fails a connect closed without hello, then two that each got hello: a drop and a reconnect", () => {
    expect(reconnectedOnce([at(false, true), at(true, true), at(true, false)])).toBe(false);
  });

  it("fails when the first connect without hello is still open", () => {
    expect(reconnectedOnce([at(false, false), at(true, false)])).toBe(false);
  });

  it("fails one connection that never got hello", () => {
    expect(reconnectedOnce([at(false, false)])).toBe(false);
  });

  it("fails no connection", () => {
    expect(reconnectedOnce([])).toBe(false);
  });

  it("keeps its rule whatever the proxy saw close a connection, or when it saw nothing", () => {
    const closes: ProxiedClose[] = [
      { by: "app", frame: { code: 4000, reason: "tick timeout" } },
      { by: "gateway", frame: { code: 1012, reason: "service restart" } },
      { by: "gateway", frame: null },
      { by: "proxy", frame: null },
    ];
    for (const close of closes) {
      expect(reconnectedOnce([by(at(true, true), close), at(true, false)])).toBe(false);
      expect(reconnectedOnce([by(at(false, true), close), at(true, false)])).toBe(true);
    }
  });
});

describe("describeConnections", () => {
  it("lists each connection's request, hello, state and times from the tap", () => {
    expect(describeConnections([at(false, true, 1_200), at(true, false, 1_500)], 1_000)).toBe(
      [
        "1. WebSocket: no hello, opened at +200 ms, closed at +300 ms",
        "2. WebSocket: hello, opened at +500 ms, open",
      ].join("\n"),
    );
  });

  it("says which side closed each connection, its close code and its reason", () => {
    const connections = [
      by(at(false, true, 1_100), { by: "app", frame: { code: 4000, reason: "connect timeout" } }),
      by(at(false, true, 1_200), { by: "gateway", frame: { code: 1000, reason: "" } }),
      by(at(false, true, 1_300), { by: "gateway", frame: { code: 4001, reason: null } }),
      by(at(false, true, 1_400), { by: "app", frame: { code: null, reason: "" } }),
      by(at(false, true, 1_500), { by: "gateway", frame: null }),
      by(at(true, true, 1_600), { by: "proxy", frame: null }),
      by(at(true, false, 1_700), { by: "app", frame: { code: 1000, reason: "superseded" } }),
      by(at(false, true, 1_800), { by: "unknown", frame: null, failed: "gateway" }),
    ];
    expect(describeConnections(connections, 1_000)).toBe(
      [
        "1. WebSocket: no hello, opened at +100 ms, closed at +200 ms by the app, close code 4000 (connect timeout)",
        "2. WebSocket: no hello, opened at +200 ms, closed at +300 ms by the gateway, close code 1000 (no reason)",
        "3. WebSocket: no hello, opened at +300 ms, closed at +400 ms by the gateway, close code 4001 (reason not shown)",
        "4. WebSocket: no hello, opened at +400 ms, closed at +500 ms by the app, with no close code",
        "5. WebSocket: no hello, opened at +500 ms, closed at +600 ms by the gateway, with no close frame",
        "6. WebSocket: hello, opened at +600 ms, closed at +700 ms by the check's proxy",
        "7. WebSocket: hello, opened at +700 ms, open, closing by the app, close code 1000 (superseded)",
        "8. WebSocket: no hello, opened at +800 ms, closed at +900 ms after an error on the gateway's socket, by which side unknown",
      ].join("\n"),
    );
  });
});

/** An unmasked text frame, as a server sends one. */
function frame(text: string): Buffer {
  const payload = Buffer.from(text);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length);
  return Buffer.concat([Buffer.from([0x81, 126]), length, payload]);
}

const HELLO_FRAME = frame(
  JSON.stringify({ type: "res", id: "1", ok: true, payload: { type: "hello-ok", protocol: 4 } }),
);
const CHALLENGE_FRAME = frame(
  JSON.stringify({ type: "event", event: "connect.challenge", payload: { nonce: "n" } }),
);
const SWITCHING =
  "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";

describe("helloWatcher", () => {
  it("finds hello split across two chunks", () => {
    const watch = helloWatcher();
    const cut = HELLO_FRAME.indexOf("hello-ok") + 3;
    expect(watch(Buffer.concat([Buffer.from(SWITCHING), HELLO_FRAME.subarray(0, cut)]))).toBe(
      false,
    );
    expect(watch(HELLO_FRAME.subarray(cut))).toBe(true);
  });

  it("finds hello split one byte at a time", () => {
    const watch = helloWatcher();
    let seen = false;
    for (const byte of HELLO_FRAME) seen = watch(Buffer.from([byte]));
    expect(seen).toBe(true);
  });

  it("does not take the challenge or another answer for hello", () => {
    const watch = helloWatcher();
    expect(watch(CHALLENGE_FRAME)).toBe(false);
    expect(watch(frame(JSON.stringify({ type: "res", id: "1", ok: false })))).toBe(false);
  });
});

describe("Proxy", () => {
  let gateway: Server | null = null;
  let proxy: Proxy | null = null;
  afterEach(async () => {
    await proxy?.stop();
    await new Promise<void>((resolve) => (gateway ? gateway.close(() => resolve()) : resolve()));
    gateway = proxy = null;
  });

  it("records hello the gateway sends in two parts, and the connection's close", async () => {
    const cut = HELLO_FRAME.indexOf("hello-ok") + 3;
    gateway = createServer((socket) => {
      socket.once("data", () => {
        socket.write(Buffer.concat([Buffer.from(SWITCHING), HELLO_FRAME.subarray(0, cut)]));
        setTimeout(() => socket.write(HELLO_FRAME.subarray(cut)), 50);
      });
    });
    await new Promise<void>((resolve) => gateway!.listen(0, "127.0.0.1", resolve));
    proxy = new Proxy((gateway.address() as { port: number }).port);
    const url = new URL(await proxy.start());

    const app = new Socket();
    const received: Buffer[] = [];
    app.on("data", (chunk) =>
      received.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk),
    );
    await new Promise<void>((resolve) => app.connect(Number(url.port), "127.0.0.1", resolve));
    app.write("GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    await expect.poll(() => proxy!.requests[0]?.hello, { timeout: 5_000 }).toBe(true);
    // The app still gets every byte.
    await expect
      .poll(() => Buffer.concat(received).length, { timeout: 5_000 })
      .toBe(SWITCHING.length + HELLO_FRAME.length);

    const [record] = proxy.requests;
    expect(record).toMatchObject({ upgrade: true, closed: false });
    app.destroy();
    await expect.poll(() => record!.closed, { timeout: 5_000 }).toBe(true);
    expect(record!.closedAt).toBeGreaterThanOrEqual(record!.openedAt);
  });
});

/** A close frame: unmasked as the gateway sends one, or masked with `mask` as the app does. */
function closeFrame(code: number | null, reason = "", mask?: Buffer): Buffer {
  const payload = Buffer.alloc(code === null ? 0 : 2 + Buffer.byteLength(reason));
  if (code !== null) {
    payload.writeUInt16BE(code);
    payload.write(reason, 2);
  }
  if (!mask) return Buffer.concat([Buffer.from([0x88, payload.length]), payload]);
  const masked = payload.map((byte, i) => byte ^ mask[i % 4]!);
  return Buffer.concat([Buffer.from([0x88, 0x80 | payload.length]), mask, masked]);
}

/** A text frame of `payload` with the 16-bit or 64-bit length its size needs, masked as the app's. */
function longFrame(payload: Buffer): Buffer {
  const mask = Buffer.from([9, 8, 7, 6]);
  const length =
    payload.length < 65_536
      ? Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
      : Buffer.concat([Buffer.from([0x81, 0x80 | 127]), Buffer.alloc(8)]);
  if (payload.length >= 65_536) length.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([length, mask, payload.map((byte, i) => byte ^ mask[i % 4]!)]);
}

const UPGRADE = "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";
const MASK = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);

it("F-427: the failure report gives RPC timings and the last gateway tick", () => {
  let now = 1_000;
  const trace = gatewayRpcTrace(() => now);
  const upgrade = { accepted: false, deflate: false };
  const watchApp = closeWatcher("app", upgrade, trace.request);
  const watchGateway = closeWatcher("gateway", upgrade, trace.reply);
  watchApp(Buffer.from(UPGRADE));
  watchGateway(Buffer.from(SWITCHING));
  const send = (id: string, method: string) => {
    const frame = longFrame(
      Buffer.from(
        JSON.stringify({ type: "req", id, method, params: { text: "private".repeat(80) } }),
      ),
    );
    watchApp(frame.subarray(0, 27));
    watchApp(frame.subarray(27));
  };
  const receive = (value: object) => {
    const payload = Buffer.from(JSON.stringify(value));
    watchGateway(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
  };
  send("3:request-id", "sessions.messages.subscribe");
  now += 30;
  receive({ type: "res", id: "3:request-id", ok: true });
  send("4:request-id", "chat.history");
  send("5:request-id", "private-method");
  now += 500;
  receive({ type: "event", event: "tick" });
  expect(trace.describe(1_000)).toEqual([
    "Last gateway tick at +530 ms.",
    "+0 ms sessions.messages.subscribe: ok reply header after 30 ms",
    "+30 ms chat.history: no reply header after 500 ms",
  ]);
  expect(watchGateway(closeFrame(1012, "service restart"))).toEqual({
    code: 1012,
    reason: "service restart",
  });
});

/** A watcher of one side of a connection the gateway accepted, with compression or without. */
const accepted = (side: "app" | "gateway", deflate = false) => {
  const watch = closeWatcher(side, { accepted: true, deflate });
  const answer = deflate
    ? SWITCHING.replace(
        "Connection",
        "Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover\r\nConnection",
      )
    : SWITCHING;
  watch(Buffer.from(side === "app" ? UPGRADE : answer));
  return watch;
};

describe("closeWatcher", () => {
  const RESTART = closeFrame(1012, "service restart");

  it("finds the gateway's close frame after its 101 answer and hello, fed one byte at a time", () => {
    const watch = closeWatcher("gateway", { accepted: false, deflate: false });
    const bytes = Buffer.concat([Buffer.from(SWITCHING), HELLO_FRAME, RESTART]);
    const seen = [...bytes].map((byte) => watch(Buffer.from([byte])));
    expect(seen.slice(0, -1).every((each) => each === null)).toBe(true);
    expect(seen.at(-1)).toEqual({ code: 1012, reason: "service restart" });
  });

  it("finds it wherever the bytes are split in two, and in one piece with what comes before it", () => {
    const bytes = Buffer.concat([Buffer.from(SWITCHING), HELLO_FRAME, RESTART]);
    for (let cut = 0; cut <= bytes.length; cut += 1) {
      const watch = closeWatcher("gateway", { accepted: false, deflate: false });
      watch(bytes.subarray(0, cut));
      expect(watch(bytes.subarray(cut)), `cut at ${cut}`).toEqual({
        code: 1012,
        reason: "service restart",
      });
    }
  });

  it("unmasks the app's close frame, past frames whose payload holds a close frame's bytes", () => {
    const watch = accepted("app");
    const lookalike = Buffer.concat(Array.from({ length: 40 }, () => closeFrame(1000, "x")));
    expect(watch(longFrame(lookalike))).toBeNull();
    expect(watch(longFrame(Buffer.alloc(70_000, 0x88)))).toBeNull();
    expect(watch(closeFrame(4000, "tick timeout", MASK))).toEqual({
      code: 4000,
      reason: "tick timeout",
    });
  });

  it("finds a close frame with no code", () => {
    expect(accepted("gateway")(closeFrame(null))).toEqual({ code: null, reason: "" });
  });

  it("goes on past a fragmented message with a ping inside, and a compressed one it agreed to", () => {
    const watch = accepted("gateway", true);
    const parts = [
      Buffer.from([0x01, 2, 0x7b, 0x7d]), // a text frame, more to come
      Buffer.from([0x89, 1, 0x70]), // a ping between the parts
      Buffer.from([0x80, 1, 0x20]), // its last continuation
      Buffer.from([0xc2, 2, 0x88, 0x00]), // a compressed binary frame
    ];
    for (const part of parts) expect(watch(part)).toBeNull();
    expect(watch(RESTART)).toEqual({ code: 1012, reason: "service restart" });
  });

  it("finds it after a head with spaces or tabs around the upgrade's word, in any case", () => {
    const upgrade = { accepted: false, deflate: false };
    const answer = SWITCHING.replace("Upgrade: websocket", "UPGRADE:\t WebSocket \t");
    const gateway = closeWatcher("gateway", upgrade);
    expect(gateway(Buffer.concat([Buffer.from(answer), RESTART]))).toMatchObject({ code: 1012 });
    const app = closeWatcher("app", upgrade);
    app(Buffer.from(UPGRADE.replace("websocket", "websocket ")));
    expect(app(closeFrame(1000, "", MASK))).toEqual({ code: 1000, reason: "" });
  });

  it("finds no frame after a head that doesn't open a WebSocket", () => {
    for (const [side, head] of [
      ["gateway", "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"],
      ["gateway", "HTTP/1.1 403 Forbidden\r\nUpgrade: websocket\r\n\r\n"],
      ["app", "GET / HTTP/1.1\r\nHost: x\r\n\r\n"],
      ["app", "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n"],
      ["gateway", UPGRADE],
      ["gateway", SWITCHING.replace("websocket", "websocket-2")],
    ] as const) {
      const upgrade = { accepted: side === "app", deflate: false };
      const watch = closeWatcher(side, upgrade);
      const frame = closeFrame(1000, "superseded", side === "app" ? MASK : undefined);
      expect(watch(Buffer.concat([Buffer.from(head), frame])), head).toBeNull();
      expect(upgrade.accepted).toBe(side === "app");
    }
  });

  it("finds no frame of the app's until the gateway has accepted the WebSocket, nor after one it sent too early", () => {
    const refused = { accepted: false, deflate: false };
    const app = closeWatcher("app", refused);
    const gateway = closeWatcher("gateway", refused);
    app(Buffer.from(UPGRADE));
    gateway(Buffer.from("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"));
    expect(app(closeFrame(1000, "superseded", MASK))).toBeNull();

    const early = { accepted: false, deflate: false };
    const watch = closeWatcher("app", early);
    watch(Buffer.concat([Buffer.from(UPGRADE), closeFrame(1000, "", MASK)]));
    closeWatcher("gateway", early)(Buffer.from(SWITCHING));
    expect(early.accepted).toBe(true);
    expect(watch(closeFrame(1000, "superseded", MASK))).toBeNull();
  });

  it("stops at the first frame the other side would reject, and finds no close in or after it", () => {
    const close = (first: number, payload: number[]) =>
      Buffer.from([first, payload.length, ...payload]);
    const normal = [0x03, 0xe8];
    const bad: Record<string, Buffer> = {
      "a close in fragments": close(0x08, normal),
      "a close with RSV1": close(0xc8, normal),
      "a close with RSV2": close(0xa8, normal),
      "a close with RSV3": close(0x98, normal),
      "a one-byte close": close(0x88, [0x03]),
      "a close with a reserved code": close(0x88, [0x03, 0xed]),
      "a close with a code below 1000": close(0x88, [0x00, 0x01]),
      "a close with a code of no range": close(0x88, [0x07, 0xd0]),
      "a close whose reason isn't UTF-8": close(0x88, [...normal, 0xff]),
      "a close too long for a control frame": Buffer.concat([
        Buffer.from([0x88, 126, 0, 126]),
        Buffer.alloc(126, 0x03),
      ]),
      "a ping too long for a control frame": Buffer.concat([
        Buffer.from([0x89, 126, 0, 126]),
        Buffer.alloc(126),
      ]),
      "a ping in fragments": Buffer.from([0x09, 0]),
      "an unknown opcode": Buffer.from([0x83, 0]),
      "an unknown control opcode": Buffer.from([0x8b, 0]),
      "a continuation of nothing": Buffer.from([0x80, 0]),
      "a message inside another": Buffer.from([0x01, 0, 0x81, 0]),
      "a compressed frame it didn't agree to": Buffer.from([0xc1, 0]),
      "a masked frame": Buffer.concat([Buffer.from([0x81, 0x80]), MASK]),
      "a masked close": closeFrame(1000, "superseded", MASK),
      "a length past any real one": Buffer.from([0x82, 127, 0x80, 0, 0, 0, 0, 0, 0, 0]),
    };
    for (const [name, bytes] of Object.entries(bad)) {
      const watch = accepted("gateway");
      expect(watch(bytes), name).toBeNull();
      expect(watch(RESTART), `after ${name}`).toBeNull();
    }
    const unmasked = accepted("app");
    expect(unmasked(RESTART)).toBeNull();
    expect(unmasked(closeFrame(1000, "", MASK))).toBeNull();
  });

  it("looks at nothing after a frame longer than any receiver takes", () => {
    for (const length of ["8000000000000000", "0020000000000000"]) {
      const watch = accepted("gateway");
      const header = Buffer.concat([Buffer.from([0x82, 127]), Buffer.from(length, "hex")]);
      expect(watch(header)).toBeNull();
      const copy = vi.spyOn(Buffer.prototype, "copy");
      try {
        expect(watch(RESTART)).toBeNull();
        expect(copy, `a length of 0x${length}`).not.toHaveBeenCalled();
      } finally {
        copy.mockRestore();
      }
    }
  });

  it("copies no more than a frame's header, and the payload of a close", () => {
    const watch = accepted("app");
    const copied: number[] = [];
    const copy = Buffer.prototype.copy;
    const counting = vi.spyOn(Buffer.prototype, "copy").mockImplementation(function (
      this: Buffer,
      ...args: Parameters<typeof copy>
    ) {
      const bytes = copy.apply(this, args);
      copied.push(bytes);
      return bytes;
    });
    const concat = vi.spyOn(Buffer, "concat");
    try {
      const big = longFrameOf(1_048_576);
      for (let from = 0; from < big.length; from += 65_536)
        watch(big.subarray(from, from + 65_536));
      expect(concat).not.toHaveBeenCalled();
    } finally {
      counting.mockRestore();
      concat.mockRestore();
    }
    expect(copied.reduce((sum, bytes) => sum + bytes, 0)).toBe(14);
    expect(watch(closeFrame(1000, "superseded", MASK))).toEqual({
      code: 1000,
      reason: "superseded",
    });
  });
});

/** The app's binary frame of `size` zero bytes, masked with zeros. */
function longFrameOf(size: number): Buffer {
  const bytes = Buffer.alloc(14 + size);
  bytes[0] = 0x82;
  bytes[1] = 0x80 | 127;
  bytes.writeBigUInt64BE(BigInt(size), 2);
  return bytes;
}

// Made at run time: the repository names no home folder, and no token that looks real.
const PATH = ["", "Users", "pat", "Library", "Clawtrate"].join("/");
const TOKEN = ["ct", "dev", "Q2xhd3RyYXRlIHRva2VuIHNoYXBl".repeat(2)].join("_");
const SESSION = ["agent", "otto", "ios-reconnect-1a2b"].join(":");
const HOST = ["pats-mac", "local"].join(".");
const PRIVATE = [PATH, TOKEN, SESSION, HOST];

describe("Proxy: which side closed a connection", () => {
  let gateway: Server | null = null;
  let proxy: Proxy | null = null;
  const sockets: Socket[] = [];
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await proxy?.stop();
    await new Promise<void>((resolve) => (gateway ? gateway.close(() => resolve()) : resolve()));
    gateway = proxy = null;
  });

  /** A WebSocket through the proxy that got hello: the app's end, the gateway's end, its record. */
  async function helloConnection() {
    const upstream = new Promise<Socket>((resolve) => {
      gateway = createServer((socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        socket.once("data", () => {
          socket.write(Buffer.concat([Buffer.from(SWITCHING), HELLO_FRAME]));
          resolve(socket);
        });
      });
    });
    await new Promise<void>((resolve) => gateway!.listen(0, "127.0.0.1", resolve));
    proxy = new Proxy((gateway!.address() as { port: number }).port);
    const url = new URL(await proxy.start());
    const app = new Socket();
    sockets.push(app);
    app.on("error", () => {});
    app.resume();
    await new Promise<void>((resolve) => app.connect(Number(url.port), "127.0.0.1", resolve));
    app.write(UPGRADE);
    await expect.poll(() => proxy!.requests[0]?.hello, { timeout: 5_000 }).toBe(true);
    return { app, upstream: await upstream, record: proxy.requests[0]! };
  }

  const closed = (record: ProxiedConnection) =>
    expect.poll(() => record.closed, { timeout: 5_000 }).toBe(true);

  it("a connection with hello that the app closed: by the app, with its code and reason", async () => {
    const { app, record } = await helloConnection();
    app.end(closeFrame(4000, "tick timeout", MASK));
    await closed(record);
    expect(record.close).toEqual({ by: "app", frame: { code: 4000, reason: "tick timeout" } });
    expect(describeConnections([record], record.openedAt)).toMatch(
      /^1\. WebSocket: hello, opened at \+0 ms, closed at \+\d+ ms by the app, close code 4000 \(tick timeout\)$/,
    );
  });

  it("a connection with hello that the gateway closed with a code: by the gateway", async () => {
    const { upstream, record } = await helloConnection();
    upstream.end(closeFrame(1012, "service restart"));
    await closed(record);
    expect(record.close).toEqual({
      by: "gateway",
      frame: { code: 1012, reason: "service restart" },
    });
    expect(await reconnectFailure([record], record.openedAt, () => "")).toMatch(
      /^1\. WebSocket: hello, opened at \+0 ms, closed at \+\d+ ms by the gateway, close code 1012 \(service restart\)$/m,
    );
  });

  it("a close with a reason that isn't a known word: its code, and the reason not kept or shown", async () => {
    const { upstream, record } = await helloConnection();
    const reason = `${PATH} ${TOKEN}`;
    upstream.end(closeFrame(4001, reason));
    await closed(record);
    expect(record.close).toEqual({ by: "gateway", frame: { code: 4001, reason: null } });
    const text = await reconnectFailure([record], record.openedAt, () => "");
    expect(text).toContain("by the gateway, close code 4001 (reason not shown)");
    for (const words of [reason, ...PRIVATE]) expect(text).not.toContain(words);
  });

  it("a gateway that ends its socket with no close frame", async () => {
    const { upstream, record } = await helloConnection();
    upstream.end();
    await closed(record);
    expect(record.close).toEqual({ by: "gateway", frame: null });
  });

  it("a socket that failed before either side closed it: by which side unknown, and whose socket", async () => {
    let upstream: Socket | undefined;
    gateway = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      upstream = socket;
    });
    await new Promise<void>((resolve) => gateway!.listen(0, "127.0.0.1", resolve));
    proxy = new Proxy((gateway.address() as { port: number }).port);
    const url = new URL(await proxy.start());
    const app = new Socket();
    sockets.push(app);
    app.on("error", () => {});
    app.connect(Number(url.port), "127.0.0.1", () => app.write(UPGRADE));
    await expect
      .poll(() => proxy!.requests.length > 0 && upstream, { timeout: 5_000 })
      .toBeTruthy();
    const record = proxy.requests[0]!;
    upstream!.resetAndDestroy();
    await closed(record);
    expect(record.close).toEqual({ by: "unknown", frame: null, failed: "gateway" });
    const text = describeConnections([record], record.openedAt);
    expect(text).toMatch(/after an error on the gateway's socket, by which side unknown$/);
    expect(text).not.toContain("by the gateway");
  });

  it("a connection whose socket failed after a close was seen: by the side that closed it", async () => {
    const { app, upstream, record } = await helloConnection();
    upstream.write(closeFrame(1012, "service restart"));
    await expect.poll(() => record.close, { timeout: 5_000 }).toBeDefined();
    app.resetAndDestroy();
    await closed(record);
    expect(record.close).toMatchObject({ by: "gateway", frame: { code: 1012 } });
  });

  it("what the app asked for is in nothing the check prints", async () => {
    const { app } = await helloConnection();
    const url = new URL(`ws://127.0.0.1:${proxy!.port}`);
    const other = new Socket();
    sockets.push(other);
    other.on("error", () => {});
    const target = `${PATH}/${SESSION}?ticket=${TOKEN}`;
    other.connect(Number(url.port), "127.0.0.1", () =>
      other.write(UPGRADE.replace("GET / ", `GET ${target} `)),
    );
    await expect.poll(() => proxy!.requests.length, { timeout: 5_000 }).toBe(2);
    other.destroy();
    app.destroy();
    await expect
      .poll(() => proxy!.requests.every((each) => each.closed), { timeout: 5_000 })
      .toBe(true);
    const all = [
      describeConnections(proxy!.requests, 0),
      await reconnectFailure(proxy!.requests, 0, () => ""),
      reconnectNotice(proxy!.requests).message,
      JSON.stringify(proxy!.requests),
    ].join("\n");
    for (const words of [...PRIVATE, "ticket"]) expect(all).not.toContain(words);
  });

  it("a connection the check's proxy cut: by the proxy", async () => {
    const { record } = await helloConnection();
    await proxy!.cut();
    await closed(record);
    expect(record.close).toEqual({ by: "proxy", frame: null });
  });
});

describe("what a failed Reconnect says", () => {
  // The tap, and the app's records as `log show --style ndjson` gives them, in the device's zone.
  const TAPPED = Date.parse("2026-11-10T12:00:00.000-05:00");
  const line = (time: string, words: string, zone = "-0500") =>
    JSON.stringify({
      timestamp: `2026-11-10 ${time}412${zone}`,
      messageType: "Error",
      subsystem: "com.facebook.react.log",
      category: "javascript",
      eventMessage: words,
    });
  const dropped = [
    by(at(true, true, TAPPED + 87_833), {
      by: "gateway",
      frame: { code: 1012, reason: "service restart" },
    }),
    at(true, false, TAPPED + 127_816),
  ];
  // A number in a record could be anyone's: none is shown.
  const NUMBERS = ["48213", "902177364501928"];
  const LOG = [
    line("12:00:01.250", "[core] connection attempt failed: WebSocket error"),
    line(
      "12:00:12.000",
      `[core] connection attempt failed: gateway connect challenge timeout after ${NUMBERS[0]}ms`,
    ),
    line("12:02:06.900", "[core] usage.status: gateway closed (1012): service restart"),
    line(
      "12:02:06.950",
      `[core] could not read ${SESSION}'s history: gateway closed (1012): ${PATH}`,
    ),
    line("12:02:06.960", `[core] budgets: gateway closed (${NUMBERS[0]}): ${TOKEN}`),
    line("12:02:06.970", `[core] event gap: expected ${NUMBERS[1]}, received 43`),
    line("12:02:07.000", "[core] Could not reconnect to the gateway; trying again."),
    // Records that hold a path, a token, a session key or an address, about anything else, or whose
    // message only holds one of core's: in other words, or on a later line.
    line("12:00:02.000", `[core] connection attempt failed: ws://${HOST}:18789 refused`),
    line("12:00:03.000", `[core] connection attempt failed: WebSocket error ${TOKEN}`),
    line("12:00:04.000", `[core] ${SESSION}: event gap: expected 1, received 3`),
    line("12:00:05.000", `[core] could not start: ${PATH} is not readable`),
    line("12:00:06.000", `nw_read_request_report [C3] Receive failed for ${HOST}`),
    line("12:00:07.000", `[core] Authorization: Bearer ${TOKEN}`),
    line(
      "12:00:08.000",
      `[core] ${PATH}\n[core] event gap: expected ${NUMBERS[1]}, received ${NUMBERS[0]}`,
    ),
    line("12:00:08.500", `${HOST}\n[core] event gap: expected 1, received 2`),
    line("12:00:09.000", `${PATH} [core] Could not reconnect to the gateway; trying again.`),
    `${PATH} [core] Could not reconnect to the gateway; trying again.`,
    '{"count":15,"finished":1}',
    "null",
    "",
  ].join("\n");

  it("lists each connection, and keeps only the app's records about its connection: no path, token, session key or address", async () => {
    const text = await reconnectFailure(dropped, TAPPED, () => LOG);
    expect(text).toBe(
      [
        "1. WebSocket: hello, opened at +87833 ms, closed at +87933 ms by the gateway, close code 1012 (service restart)",
        "2. WebSocket: hello, opened at +127816 ms, open",
        "The app's lines about its connection since Reconnect was tapped:",
        "+1250 ms [core] connection attempt failed: WebSocket error",
        "+12000 ms [core] connection attempt failed: gateway connect challenge timeout",
        "+126900 ms [core] gateway closed: service restart",
        "+126950 ms [core] gateway closed: reason not shown",
        "+126960 ms [core] gateway closed: reason not shown",
        "+126970 ms [core] event gap",
        "+127000 ms [core] Could not reconnect to the gateway; trying again.",
      ].join("\n"),
    );
    const notice = reconnectNotice(dropped).message;
    for (const words of [...PRIVATE, ...NUMBERS]) {
      expect(LOG).toContain(words);
      expect(text).not.toContain(words);
      expect(notice).not.toContain(words);
    }
  });

  it("holds the last twenty of the app's lines, and says how many came before", async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      line(`12:00:${String(i + 10)}.000`, "[core] connection attempt failed: WebSocket error"),
    ).join("\n");
    const lines = (await reconnectFailure([at(true, false, TAPPED)], TAPPED, () => many)).split(
      "\n",
    );
    expect(lines.slice(1, 4)).toEqual([
      "The app's lines about its connection since Reconnect was tapped:",
      "(and 5 earlier)",
      "+15000 ms [core] connection attempt failed: WebSocket error",
    ]);
    expect(lines.at(-1)).toBe("+34000 ms [core] connection attempt failed: WebSocket error");
    expect(lines).toHaveLength(23);
  });

  it("says so when the proxy saw no side close a connection, or the app's log has none of its lines", async () => {
    const unexplained = [at(true, true, TAPPED + 87_833), at(true, false, TAPPED + 127_816)];
    expect(reconnectedOnce(unexplained)).toBe(reconnectedOnce(dropped));
    expect(await reconnectFailure(unexplained, TAPPED, () => "")).toBe(
      [
        "1. WebSocket: hello, opened at +87833 ms, closed at +87933 ms",
        "2. WebSocket: hello, opened at +127816 ms, open",
        "1. the proxy didn't see which side closed it",
        "The app's lines about its connection since Reconnect was tapped:",
        "(none in the app's log)",
      ].join("\n"),
    );
  });

  it("says so when the app's log couldn't be read: it threw, or ran past its time", async () => {
    const threw = await reconnectFailure(dropped, TAPPED, () => {
      throw new Error(`log show failed in ${PATH}`);
    });
    expect(threw.split("\n").slice(-2)).toEqual([
      "The app's lines about its connection since Reconnect was tapped:",
      "(the app's log couldn't be read: it threw)",
    ]);
    expect(threw).not.toContain(PATH);
    const late = await reconnectFailure(dropped, TAPPED, () => new Promise<string>(() => {}), 50);
    expect(late.split("\n").at(-1)).toBe("(the app's log couldn't be read: it timed out)");
    // What the proxy saw is said all the same.
    expect(late).toContain("by the gateway, close code 1012 (service restart)");
  });

  it("drops a record from before the tap, which the log's whole second can start with", () => {
    const words = "[core] usage.status: gateway closed (1012): service restart";
    const log = [line("11:59:59.600", words), line("12:00:00.000", words)].join("\n");
    expect(connectionLines(log, TAPPED)).toEqual(["+0 ms [core] gateway closed: service restart"]);
  });

  it("times a record by the zone the device wrote it in, whatever this computer's is", () => {
    const words = "[core] connection attempt failed: WebSocket error";
    const log = [
      line("17:00:01.250", words, "+0000"),
      line("12:00:01.250", words),
      line("09:00:01.250", words, "-0800"),
      line("22:45:01.250", words, "+0545"),
    ].join("\n");
    expect(connectionLines(log, TAPPED)).toEqual(
      Array.from({ length: 4 }, () => `+1250 ms ${words}`),
    );
  });
});

describe("reconnecting", () => {
  const TAPPED = 1_000;
  const settled = [at(false, true, 1_100), at(true, false, 1_500)];
  const dropped = [at(true, true, 1_100), at(true, false, 1_500)];
  const noted: string[] = [];
  afterEach(() => void noted.splice(0));
  const note = async (message: string) => noted.push(message);
  const noLog = () => {
    throw new Error("the log was read");
  };
  const failing = (run: Promise<unknown>) =>
    run.then(
      () => expect.unreachable(),
      (error: unknown) => error as Error,
    );

  it("returns the connections in words, with the count noted, and doesn't read the log", async () => {
    const read = { log: 0 };
    const log = () => ((read.log += 1), "");
    expect(
      await reconnecting(
        async () => {},
        () => settled,
        TAPPED,
        log,
        note,
      ),
    ).toBe(describeConnections(settled, TAPPED));
    expect(noted).toEqual(["Reconnect: 2 connections since the tap, none with hello closed"]);
    expect(read.log).toBe(0);
  });

  it("fails when it didn't settle, with what a failure says, and the count noted", async () => {
    const error = await failing(
      reconnecting(
        async () => {},
        () => dropped,
        TAPPED,
        () => "",
        note,
      ),
    );
    expect(error.message).toBe(
      `Reconnect did not settle on one connection:\n${await reconnectFailure(dropped, TAPPED, () => "")}`,
    );
    expect(noted).toEqual(["Reconnect: 2 connections since the tap, 1 with hello closed"]);
  });

  it("fails as steps that failed did, with what a failure says below their own message, and the count noted", async () => {
    const maestro = new Error('Steps "reconnect" failed:\nconnection-dot-connected is not visible');
    const error = await failing(
      reconnecting(
        () => Promise.reject(maestro),
        () => settled,
        TAPPED,
        noLog,
        note,
      ),
    );
    expect(error.cause).toBe(maestro);
    expect(error.message).toBe(
      `${maestro.message}\n${await reconnectFailure(settled, TAPPED, noLog)}`,
    );
    expect(noted).toEqual(["Reconnect: 2 connections since the tap, none with hello closed"]);
  });

  it("judges, counts and describes the connections as they were when the steps ended", async () => {
    // One drops while the check is reporting: in the notice, or while the log is read.
    const live = settled.map((each) => ({ ...each }));
    const drop = () => Object.assign(live[1]!, { closed: true, closedAt: 9_000 });
    const words = describeConnections(settled, TAPPED);
    const annotate = async (message: string) => (drop(), note(message));
    expect(
      await reconnecting(
        async () => {},
        () => live,
        TAPPED,
        noLog,
        annotate,
      ),
    ).toBe(words);
    expect(noted).toEqual(["Reconnect: 2 connections since the tap, none with hello closed"]);

    const storm = [at(true, false, 1_100), at(true, false, 1_500)];
    const before = describeConnections(storm, TAPPED);
    const error = await failing(
      reconnecting(
        async () => {},
        () => storm,
        TAPPED,
        () => (Object.assign(storm[0]!, { closed: true, closedAt: 9_000 }), ""),
        note,
      ),
    );
    expect(error.message).toContain(before);
    expect(noted.at(-1)).toBe("Reconnect: 2 connections since the tap, none with hello closed");
  });

  it("a notice that fails never replaces the check's failure, and fails a check that passed", async () => {
    const unnoted = () => Promise.reject(new Error("no reporter"));
    const error = await failing(
      reconnecting(
        async () => {},
        () => dropped,
        TAPPED,
        () => "",
        unnoted,
      ),
    );
    expect(error.message).toContain("Reconnect did not settle on one connection:");
    await expect(
      reconnecting(
        async () => {},
        () => settled,
        TAPPED,
        noLog,
        unnoted,
      ),
    ).rejects.toThrow("no reporter");
  });
});

describe("reconnectNotice", () => {
  it("says how many connections opened and how many with hello closed, pass or fail", () => {
    expect(reconnectNotice([at(true, false)])).toEqual({
      message: "Reconnect: 1 connection since the tap, none with hello closed",
      type: "notice",
    });
    expect(reconnectNotice([at(false, true), at(false, true), at(true, false)]).message).toBe(
      "Reconnect: 3 connections since the tap, none with hello closed",
    );
    expect(reconnectNotice([at(true, true), at(true, false)]).message).toBe(
      "Reconnect: 2 connections since the tap, 1 with hello closed",
    );
    expect(reconnectNotice([]).message).toBe(
      "Reconnect: 0 connections since the tap, none with hello closed",
    );
  });
});
