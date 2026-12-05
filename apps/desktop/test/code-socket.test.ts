// F-508: the socket a pasted setup code's connect opens (code-socket.ts), against loopback TLS
// fakes of the test's own: a certificate the system doesn't trust ends the attempt before any
// HTTP request reaches the fake, and a redirect ends it without following it, so no frame, and
// no credential, is ever sent. A trusted fake that answers the upgrade opens, so the checks
// above fail for their own reason. The check holds whatever the process says: told to skip
// certificate checks, no socket opens; with the process's own default switched off, an untrusted
// certificate still ends it; and a proxy set for the process is never used. The certificates are
// made with openssl in a temporary folder; every server is a loopback fake of this file's own.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { createServer as createPlainServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { getGlobalDispatcher, ProxyAgent, setGlobalDispatcher } from "undici";
import { WebSocketServer } from "ws";
import { codeSocket, codeSocketFor } from "../src/setup/code-socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";

type Fake = {
  server: Server;
  port: number;
  upgrades: number;
  requests: number;
  bytesAfterUpgrade: number;
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

function certificate(name: string): { key: Buffer; cert: Buffer } {
  const dir = tempDir("clawtrate-code-socket-");
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"],
      ...["-days", "1", "-keyout", key, "-out", cert, "-subj", `/CN=${name}`],
      ...["-addext", `subjectAltName=DNS:${name}`],
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function fake(
  pair: { key: Buffer; cert: Buffer },
  onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer, fake: Fake) => void,
): Promise<Fake> {
  const server = createServer({ key: pair.key, cert: pair.cert });
  servers.push(server);
  const state: Fake = { server, port: 0, upgrades: 0, requests: 0, bytesAfterUpgrade: 0 };
  server.on("request", (_request, response) => {
    state.requests += 1;
    response.writeHead(404).end();
  });
  server.on("upgrade", (request, socket, head) => {
    state.upgrades += 1;
    socket.on("data", (chunk: Buffer) => (state.bytesAfterUpgrade += chunk.length));
    onUpgrade(request, socket, head, state);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.port = (server.address() as { port: number }).port;
  return state;
}

/** Whether the socket opened, or how it ended, within a few seconds. */
function outcome(url: string, factory = codeSocket): Promise<"open" | "error" | "closed"> {
  return new Promise((resolve) => {
    const socket = factory(url) as unknown as WebSocket;
    const timer = setTimeout(() => resolve("closed"), 5000);
    socket.onopen = () => {
      clearTimeout(timer);
      socket.close();
      resolve("open");
    };
    socket.onerror = () => {
      clearTimeout(timer);
      resolve("error");
    };
    socket.onclose = () => {
      clearTimeout(timer);
      resolve("closed");
    };
  });
}

const answer = new WebSocketServer({ noServer: true });

// Every certificate is made, and the trusted ones trusted, before any socket opens: the platform
// WebSocket keeps the trusted roots it first connected with.
let trusted: { key: Buffer; cert: Buffer };
let otherName: { key: Buffer; cert: Buffer };
let untrusted: { key: Buffer; cert: Buffer };
beforeAll(() => {
  trusted = certificate("localhost");
  otherName = certificate("gateway.example");
  untrusted = certificate("localhost");
  setDefaultCACertificates([
    ...getCACertificates("default"),
    trusted.cert.toString(),
    otherName.cert.toString(),
  ]);
});
afterAll(() => setDefaultCACertificates(getCACertificates("default")));

describe("F-508: a setup code's socket", () => {
  it("opens to a trusted certificate for the address's name (the control for the checks below)", async () => {
    const control = await fake(trusted, (request, socket, head) =>
      answer.handleUpgrade(request, socket, head, (ws) => ws.close()),
    );
    expect(await outcome(`wss://localhost:${control.port}`)).toBe("open");
    expect(control.upgrades).toBe(1);
  });

  it("ends at a certificate the system doesn't trust, before any request reaches it", async () => {
    const unknown = await fake(untrusted, () => {});
    expect(await outcome(`wss://localhost:${unknown.port}`)).not.toBe("open");
    expect(unknown.upgrades).toBe(0);
    expect(unknown.requests).toBe(0);
  });

  it("ends at a certificate for another name, before any request reaches it", async () => {
    const misnamed = await fake(otherName, () => {});
    expect(await outcome(`wss://localhost:${misnamed.port}`)).not.toBe("open");
    expect(misnamed.upgrades).toBe(0);
  });

  it("ends at a redirect without following it, and sends nothing after the answer", async () => {
    const target = await fake(trusted, (request, socket, head) =>
      answer.handleUpgrade(request, socket, head, (ws) => ws.close()),
    );
    const redirecting = await fake(trusted, (_request, socket) => {
      socket.end(
        `HTTP/1.1 302 Found\r\nLocation: wss://localhost:${target.port}/\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    expect(await outcome(`wss://localhost:${redirecting.port}`)).not.toBe("open");
    expect(redirecting.upgrades).toBe(1);
    expect(redirecting.bytesAfterUpgrade).toBe(0);
    expect(target.upgrades + target.requests).toBe(0);
  });

  it("in a process told to skip certificate checks, no socket opens and nothing is dialled", async () => {
    const control = await fake(trusted, (request, socket, head) =>
      answer.handleUpgrade(request, socket, head, (ws) => ws.close()),
    );
    const told = codeSocketFor({ NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    expect(() => told(`wss://localhost:${control.port}`)).toThrow(
      "This process doesn't check certificates, so no setup code is sent.",
    );
    expect(control.upgrades + control.requests).toBe(0);
  });

  it("checks the certificate even when the process's own default is switched off", async () => {
    const unknown = await fake(untrusted, () => {});
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    // As if the environment were read wrong: the dispatcher's own check still holds.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      expect(await outcome(`wss://localhost:${unknown.port}`, codeSocketFor({}))).not.toBe("open");
    } finally {
      if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
    }
    expect(unknown.upgrades + unknown.requests).toBe(0);
  });

  it("never goes through a proxy set for the process", async () => {
    const control = await fake(trusted, (request, socket, head) =>
      answer.handleUpgrade(request, socket, head, (ws) => ws.close()),
    );
    // A proxy that tunnels nothing, and counts who asked.
    let asked = 0;
    const proxy = createPlainServer((_request, response) => {
      asked += 1;
      response.writeHead(403).end();
    });
    proxy.on("connect", (_request, socket) => {
      asked += 1;
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const port = (proxy.address() as { port: number }).port;
    const before = getGlobalDispatcher();
    setGlobalDispatcher(new ProxyAgent(`http://127.0.0.1:${port}`));
    try {
      expect(await outcome(`wss://localhost:${control.port}`)).toBe("open");
    } finally {
      setGlobalDispatcher(before);
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
    expect(asked).toBe(0);
    expect(control.upgrades).toBe(1);
  });

  it("refuses an address that isn't encrypted before any socket", () => {
    expect(() => codeSocket("ws://gateway.example")).toThrow(
      "A setup code connects only to an encrypted address.",
    );
  });
});
