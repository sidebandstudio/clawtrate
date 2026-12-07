// Which OpenClaw an iPhone job ran on (#1115, simulator/openclaw-version.ts): the version a
// stand-in gateway reports in its hello, read through a client of the check's own as the checks
// read it, beside the command line's. Only a version is ever printed, and nothing fails the check.
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { OperatorSession } from "../../../tools/dev-gateway/src/operator.ts";
import {
  helloVersion,
  printedVersion,
  ranOn,
  type HelloClient,
} from "../simulator/openclaw-version.ts";

type Req = { type: "req"; id: string; method: string };

/** A gateway on loopback that answers connect with hello, naming `version`, and nothing else. */
async function standIn(version: string) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const sockets: WebSocket[] = [];
  server.on("connection", (socket) => {
    sockets.push(socket);
    socket.send(
      JSON.stringify({
        type: "event",
        event: "connect.challenge",
        payload: { nonce: "nonce-1", ts: Date.now() },
      }),
    );
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Req;
      if (frame.type !== "req" || frame.method !== "connect") return;
      socket.send(
        JSON.stringify({
          type: "res",
          id: frame.id,
          ok: true,
          payload: {
            type: "hello-ok",
            protocol: 4,
            server: { version, connId: "conn-1" },
            features: { methods: [], events: [] },
            snapshot: { uptimeMs: 1 },
            auth: { role: "operator", scopes: ["operator.read"] },
            policy: { maxPayload: 1_048_576, maxBufferedBytes: 1_048_576, tickIntervalMs: 30_000 },
          },
        }),
      );
    });
  });
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("not listening");
  return {
    url: `ws://127.0.0.1:${address.port}`,
    sockets,
    close: () => {
      for (const socket of server.clients) socket.terminate();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let gateway: Awaited<ReturnType<typeof standIn>> | null = null;
afterEach(async () => {
  await gateway?.close();
  gateway = null;
});

const version = (value: string | null) => () => Promise.resolve(value);
const failing = (message: string) => () => Promise.reject(new Error(message));

describe("the line saying which OpenClaw a job ran on", () => {
  it("names the version a gateway's hello reported to a client of the check's own, which is then closed and unpaired", async () => {
    gateway = await standIn("2026.11.10");
    const url = gateway.url;
    const unpair = vi.fn((_deviceId: string) => Promise.resolve());
    let deviceId = "";
    const line = await ranOn({
      hello: () =>
        helloVersion(async () => {
          const session = await OperatorSession.open({
            url,
            token: "stand-in-token",
            scopes: ["operator.read"],
            caps: [],
            displayName: "Clawtrate version check",
            approvePairing: () => Promise.reject(new Error("no pairing in this test")),
          });
          deviceId = session.deviceId;
          return session;
        }, unpair),
      cli: version("2026.11.10"),
    });
    expect(line).toEqual({
      message:
        "These checks ran on OpenClaw 2026.11.10: the gateway's hello and openclaw --version both say so",
      type: "notice",
    });
    expect(unpair.mock.calls).toEqual([[deviceId]]);
    // The client closed its connection.
    expect(gateway.sockets).toHaveLength(1);
    const socket = gateway.sockets[0]!;
    if (socket.readyState !== socket.CLOSED)
      await new Promise((resolve) => socket.once("close", resolve));
  });

  it("says the version couldn't be read in time, as a warning, when a read never settles, and ends what it started", async () => {
    const started: AbortSignal[] = [];
    const never = (signal: AbortSignal) => {
      started.push(signal);
      return new Promise<string | null>(() => {});
    };
    const from = Date.now();
    expect(await ranOn({ hello: never, cli: never }, 50)).toEqual({
      message: "The OpenClaw version couldn't be read within 0 s",
      type: "warning",
    });
    expect(Date.now() - from).toBeLessThan(5_000);
    expect(started).toHaveLength(2);
    expect(started.every((signal) => signal.aborted)).toBe(true);
  });

  it("keeps the hello's version when the cleanup after it never ends", async () => {
    const client = {
      serverVersion: "2026.11.10",
      deviceId: "device-1",
      close: () => new Promise<void>(() => {}),
    } as unknown as HelloClient;
    expect(
      await ranOn(
        {
          hello: (_signal, seen) =>
            helloVersion(
              () => Promise.resolve(client),
              () => Promise.resolve(),
              seen,
            ),
          cli: version("2026.11.10"),
        },
        50,
      ),
    ).toEqual({
      message:
        "These checks ran on OpenClaw 2026.11.10, as the gateway's hello says; the rest wasn't read within 0 s",
      type: "warning",
    });
  });

  it("reads a prerelease with a hyphen in its name", async () => {
    expect(
      await ranOn({ hello: version("2026.12.1-beta-2"), cli: version("2026.12.1-beta-2") }),
    ).toEqual({
      message:
        "These checks ran on OpenClaw 2026.12.1-beta-2: the gateway's hello and openclaw --version both say so",
      type: "notice",
    });
  });

  it("keeps the hello's version when only openclaw --version never ends", async () => {
    const never = () => new Promise<string | null>(() => {});
    expect(await ranOn({ hello: version("2026.11.10"), cli: never }, 50)).toEqual({
      message:
        "These checks ran on OpenClaw 2026.11.10, as the gateway's hello says; the rest wasn't read within 0 s",
      type: "warning",
    });
  });

  it("says so when openclaw --version names another version, or none", async () => {
    expect(await ranOn({ hello: version("2026.11.10"), cli: version("2026.10.6") })).toEqual({
      message:
        "These checks ran on OpenClaw 2026.11.10, as the gateway's hello says, but openclaw --version says 2026.10.6",
      type: "warning",
    });
    for (const cli of [version(null), failing("openclaw --version failed")])
      expect(await ranOn({ hello: version("2026.10.6"), cli })).toEqual({
        message:
          "These checks ran on OpenClaw 2026.10.6, as the gateway's hello says; openclaw --version couldn't be read",
        type: "notice",
      });
  });

  it("says plainly that the hello couldn't be read, without failing, and prints nothing but a version", async () => {
    const unread = {
      message:
        "The OpenClaw version couldn't be read, from the gateway's hello or from openclaw --version",
      type: "warning",
    };
    // An error's words, or a value that isn't only a version, never reach the line.
    const leaky = "wss://gateway.example/?token=stand-in-token in state/openclaw.json";
    expect(await ranOn({ hello: failing(leaky), cli: failing(leaky) })).toEqual(unread);
    expect(await ranOn({ hello: version(`2026.10.6 ${leaky}`), cli: version(leaky) })).toEqual(
      unread,
    );
    expect(await ranOn({ hello: version(null), cli: version("") })).toEqual(unread);
    expect(await ranOn({ hello: failing(leaky), cli: version("2026.10.6") })).toEqual({
      message:
        "The gateway's hello couldn't be read for its OpenClaw version; openclaw --version says 2026.10.6",
      type: "warning",
    });
    // A prerelease is a version.
    expect((await ranOn({ hello: version("2026.12.1-beta.2"), cli: version(null) })).message).toBe(
      "These checks ran on OpenClaw 2026.12.1-beta.2, as the gateway's hello says; openclaw --version couldn't be read",
    );
  });

  it("closes and unpairs the client whatever the hello said, and an unpair that fails fails nothing", async () => {
    const close = vi.fn(() => Promise.resolve());
    const client: HelloClient = { serverVersion: null, deviceId: "device-1", close };
    const unpair = vi.fn((_deviceId: string) => Promise.reject(new Error("devices remove failed")));
    expect(await helloVersion(() => Promise.resolve(client), unpair)).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    expect(unpair.mock.calls).toEqual([["device-1"]]);
  });
});

describe("the version openclaw --version printed", () => {
  it.each([
    ["OpenClaw 2026.11.10 (4c0a8f1)\n", "2026.11.10"],
    ["2026.12.1-beta.2\n", "2026.12.1-beta.2"],
    ["OpenClaw 2026.12.1-beta-2 (4c0a8f1)\n", "2026.12.1-beta-2"],
    ["openclaw v2026.12.1-beta.2 (build 7)", "2026.12.1-beta.2"],
    ["openclaw: command not found", null],
    ["", null],
  ])("is read whole from %j", (stdout, version) => {
    expect(printedVersion(stdout)).toBe(version);
  });
});
