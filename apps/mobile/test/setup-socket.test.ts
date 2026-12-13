import { execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { createSetupSocketFactory, type NativeSetupSocket } from "../src/host/setup-socket.ts";

type Listener = Parameters<NativeSetupSocket["addListener"]>[1];

/** Node stands in for the Expo bridge, exercising the phone's JS factory on real TLS sockets. */
function standIn(ca: Buffer): NativeSetupSocket {
  const listeners = new Set<Listener>();
  const sockets = new Map<string, WebSocket>();
  return {
    addListener(_name, listener) {
      listeners.add(listener);
      return { remove: () => void listeners.delete(listener) };
    },
    async openSetupSocket(id, url) {
      const socket = new WebSocket(url, {
        ca,
        rejectUnauthorized: true,
        followRedirects: false,
        handshakeTimeout: 2000,
      });
      sockets.set(id, socket);
      socket.on("open", () => listeners.forEach((listener) => listener({ id, kind: "open" })));
      socket.on("error", () => listeners.forEach((listener) => listener({ id, kind: "failed" })));
      socket.on("close", () => {
        sockets.delete(id);
        listeners.forEach((listener) => listener({ id, kind: "closed" }));
      });
    },
    async sendSetupSocket(id, data) {
      sockets.get(id)?.send(data);
    },
    async closeSetupSocket(id) {
      sockets.get(id)?.close();
    },
  };
}

function certificate(directory: string, name: string) {
  const key = join(directory, `${name}.key`);
  const cert = join(directory, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-x509",
      "-nodes",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function peer(tls: ReturnType<typeof certificate>, redirect?: string) {
  const server = createServer(tls);
  const web = new WebSocketServer({ noServer: true });
  let upgrades = 0;
  let credentialFrames = 0;
  server.on("upgrade", (request, socket, head) => {
    upgrades += 1;
    if (redirect) {
      socket.end(`HTTP/1.1 302 Found\r\nLocation: ${redirect}\r\nConnection: close\r\n\r\n`);
      return;
    }
    web.handleUpgrade(request, socket, head, (client) => {
      client.on("message", () => {
        credentialFrames += 1;
        client.close();
      });
    });
  });
  onTestFinished(async () => {
    for (const client of web.clients) client.terminate();
    web.close();
    await new Promise<void>((done) => server.close(() => done()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("TLS test peer did not bind");
  return {
    url: `wss://127.0.0.1:${address.port}`,
    traffic: () => ({ upgrades, credentialFrames }),
  };
}

function dial(url: string, trust: Buffer) {
  const socket = createSetupSocketFactory(standIn(trust))(url);
  return new Promise<number>((resolve) => {
    socket.onopen = () => socket.send("credential frame from the test");
    socket.onclose = ({ code }) => resolve(code);
  });
}

describe("F-507 setup socket over loopback TLS", () => {
  it("sends no credential frame to a peer with an untrusted certificate", async () => {
    const directory = tempDir("setup-socket-");
    const trusted = certificate(directory, "trusted");
    const untrusted = await peer(certificate(directory, "untrusted"));
    const closed = await dial(untrusted.url, trusted.cert);
    expect(untrusted.traffic()).toEqual({ upgrades: 0, credentialFrames: 0 });
    expect(closed).toBe(1006);
  });

  it("sends no credential frame after a redirect to another trusted peer", async () => {
    const trusted = certificate(tempDir("setup-socket-"), "trusted");
    const destination = await peer(trusted);
    const first = await peer(trusted, destination.url);
    const closed = await dial(first.url, trusted.cert);
    expect(first.traffic()).toEqual({ upgrades: 1, credentialFrames: 0 });
    expect(destination.traffic()).toEqual({ upgrades: 0, credentialFrames: 0 });
    expect(closed).toBe(1006);
    expect(await dial(destination.url, trusted.cert)).toBe(1000);
    expect(destination.traffic().credentialFrames).toBe(1);
  });
});
