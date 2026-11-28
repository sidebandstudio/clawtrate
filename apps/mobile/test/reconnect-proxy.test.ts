// The Settings check's rule for Reconnect (#611), and the proxy's view of the gateway's hello it
// rests on. The Simulator check only ever sees the rule pass, so its failing cases are proven here,
// with what its failure says about which side closed each connection (#1145).

import { createServer, Socket, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeWatcher,
  connectionLines,
  describeConnections,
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
  line: "GET / HTTP/1.1",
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
        "1. GET / HTTP/1.1: no hello, opened at +200 ms, closed at +300 ms",
        "2. GET / HTTP/1.1: hello, opened at +500 ms, open",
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
    ];
    expect(describeConnections(connections, 1_000)).toBe(
      [
        "1. GET / HTTP/1.1: no hello, opened at +100 ms, closed at +200 ms by the app, close code 4000 (connect timeout)",
        "2. GET / HTTP/1.1: no hello, opened at +200 ms, closed at +300 ms by the gateway, close code 1000 (no reason)",
        "3. GET / HTTP/1.1: no hello, opened at +300 ms, closed at +400 ms by the gateway, close code 4001 (reason not shown)",
        "4. GET / HTTP/1.1: no hello, opened at +400 ms, closed at +500 ms by the app, with no close code",
        "5. GET / HTTP/1.1: no hello, opened at +500 ms, closed at +600 ms by the gateway, with no close frame",
        "6. GET / HTTP/1.1: hello, opened at +600 ms, closed at +700 ms by the check's proxy",
        "7. GET / HTTP/1.1: hello, opened at +700 ms, open, closing by the app, close code 1000 (superseded)",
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
    expect(record).toMatchObject({ line: "GET / HTTP/1.1", upgrade: true, closed: false });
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

describe("closeWatcher", () => {
  it("finds the gateway's close frame after its 101 answer and hello, fed one byte at a time", () => {
    const watch = closeWatcher();
    const bytes = Buffer.concat([
      Buffer.from(SWITCHING),
      HELLO_FRAME,
      closeFrame(1012, "service restart"),
    ]);
    const seen = [...bytes].map((byte) => watch(Buffer.from([byte])));
    expect(seen.slice(0, -1).every((each) => each === null)).toBe(true);
    expect(seen.at(-1)).toEqual({ code: 1012, reason: "service restart" });
  });

  it("unmasks the app's close frame, past frames whose payload holds a close frame's bytes", () => {
    const watch = closeWatcher();
    const lookalike = Buffer.concat(Array.from({ length: 40 }, () => closeFrame(1000, "x")));
    expect(watch(Buffer.from(UPGRADE))).toBeNull();
    expect(watch(longFrame(lookalike))).toBeNull();
    expect(watch(longFrame(Buffer.alloc(70_000, 0x88)))).toBeNull();
    expect(watch(closeFrame(4000, "tick timeout", MASK))).toEqual({
      code: 4000,
      reason: "tick timeout",
    });
  });

  it("finds a close frame with no code", () => {
    const watch = closeWatcher();
    expect(watch(Buffer.concat([Buffer.from(SWITCHING), closeFrame(null)]))).toEqual({
      code: null,
      reason: "",
    });
  });

  it("finds no frame after a head that doesn't open a WebSocket", () => {
    for (const head of [
      "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n",
      "GET / HTTP/1.1\r\nHost: x\r\n\r\n",
    ]) {
      const watch = closeWatcher();
      expect(watch(Buffer.concat([Buffer.from(head), closeFrame(1000, "superseded")]))).toBeNull();
    }
  });
});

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
      /^1\. GET \/ HTTP\/1\.1: hello, opened at \+0 ms, closed at \+\d+ ms by the app, close code 4000 \(tick timeout\)$/,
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
      /^1\. GET \/ HTTP\/1\.1: hello, opened at \+0 ms, closed at \+\d+ ms by the gateway, close code 1012 \(service restart\)$/m,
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

  it("a connection the check's proxy cut: by the proxy", async () => {
    const { record } = await helloConnection();
    await proxy!.cut();
    await closed(record);
    expect(record.close).toEqual({ by: "proxy", frame: null });
  });
});

describe("what a failed Reconnect says", () => {
  // The tap, and the device's log at times after it, in this Mac's local time as `log show` gives.
  const TAPPED = new Date(2026, 10, 10, 12, 0, 0, 0).getTime();
  const line = (time: string, words: string) =>
    `2026-11-10 ${time} E  Clawtrate[4021:7f1a] [com.facebook.react.log:javascript] ${words}`;
  const dropped = [
    by(at(true, true, TAPPED + 87_833), {
      by: "gateway",
      frame: { code: 1012, reason: "service restart" },
    }),
    at(true, false, TAPPED + 127_816),
  ];
  const LOG = [
    line("12:00:01.250", "[core] connection attempt failed: WebSocket error"),
    line(
      "12:00:12.000",
      "[core] connection attempt failed: gateway connect challenge timeout after 10000ms",
    ),
    line("12:02:06.900", "[core] usage.status: gateway closed (1012): service restart"),
    line(
      "12:02:06.950",
      `[core] could not read ${SESSION}'s history: gateway closed (1012): ${PATH}`,
    ),
    line("12:02:06.960", `[core] budgets: gateway closed (4001): ${TOKEN}`),
    line("12:02:06.970", "[core] event gap: expected 41, received 43"),
    line("12:02:07.000", "[core] Could not reconnect to the gateway; trying again."),
    // Lines that hold a path, a token, a session key or an address, and lines about anything else.
    line("12:00:02.000", `[core] connection attempt failed: ws://${HOST}:18789 refused`),
    line("12:00:03.000", `[core] connection attempt failed: WebSocket error ${TOKEN}`),
    line("12:00:04.000", `[core] ${SESSION}: event gap: expected 1, received 3`),
    line("12:00:05.000", `[core] could not start: ${PATH} is not readable`),
    line("12:00:06.000", `nw_read_request_report [C3] Receive failed for ${HOST}`),
    line("12:00:07.000", `[core] Authorization: Bearer ${TOKEN}`),
    `${PATH} [core] Could not reconnect to the gateway; trying again. ${SESSION}`,
  ].join("\n");

  it("lists each connection, and keeps only the app's records about its connection: no path, token, session key or address", async () => {
    const text = await reconnectFailure(dropped, TAPPED, () => LOG);
    expect(text).toBe(
      [
        "1. GET / HTTP/1.1: hello, opened at +87833 ms, closed at +87933 ms by the gateway, close code 1012 (service restart)",
        "2. GET / HTTP/1.1: hello, opened at +127816 ms, open",
        "The app's lines about its connection since Reconnect was tapped:",
        "+1250 ms [core] connection attempt failed: WebSocket error",
        "+12000 ms [core] connection attempt failed: gateway connect challenge timeout after 10000ms",
        "+126900 ms [core] gateway closed (1012): service restart",
        "+126950 ms [core] gateway closed (1012): reason not shown",
        "+126960 ms [core] gateway closed (4001): reason not shown",
        "+126970 ms [core] event gap: expected 41, received 43",
        "+127000 ms [core] Could not reconnect to the gateway; trying again.",
      ].join("\n"),
    );
    const notice = reconnectNotice(dropped).message;
    for (const words of PRIVATE) {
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
        "1. GET / HTTP/1.1: hello, opened at +87833 ms, closed at +87933 ms",
        "2. GET / HTTP/1.1: hello, opened at +127816 ms, open",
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

  it("drops a line from before the tap, which the log's whole second can start with", () => {
    const words = "[core] usage.status: gateway closed (1012): service restart";
    const log = [line("11:59:59.600", words), line("12:00:00.000", words)].join("\n");
    expect(connectionLines(log, TAPPED)).toEqual([
      "+0 ms [core] gateway closed (1012): service restart",
    ]);
  });

  it("is said of steps that fail too, below their own message, with the count noted", async () => {
    const notices: string[] = [];
    const noted = async (message: string) => notices.push(message);
    const maestro = new Error('Steps "reconnect" failed:\nconnection-dot-connected is not visible');
    let reads = 0;
    const failed = await reconnecting(
      () => Promise.reject(maestro),
      () => dropped,
      TAPPED,
      () => ((reads += 1), LOG),
      noted,
    ).catch((error: unknown) => error as Error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).cause).toBe(maestro);
    expect((failed as Error).message).toBe(
      `${maestro.message}\n${await reconnectFailure(dropped, TAPPED, () => LOG)}`,
    );
    expect(notices).toEqual(["Reconnect: 2 connections since the tap, 1 with hello closed"]);
    // Steps that pass give the connections and note the count, and the log isn't read.
    expect(
      await reconnecting(
        async () => {},
        () => dropped,
        TAPPED,
        () => ((reads += 1), LOG),
        noted,
      ),
    ).toBe(dropped);
    expect(notices).toHaveLength(2);
    expect(reads).toBe(1);
  });

  it("keeps a line with no log time, without a time", () => {
    expect(connectionLines("[core] event gap: expected 1, received 2", TAPPED)).toEqual([
      "[core] event gap: expected 1, received 2",
    ]);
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
