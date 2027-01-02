// The check, the download and the builds' list through a proxy the system names (#8656). The proxy
// and the servers are the test's own on 127.0.0.1. Their names end in .test, which no DNS answers,
// so what reaches them came through the proxy. A throwaway authority signs the certificates, and the
// proxy has its own.

import type { UpdateRoom } from "@clawtrate/core";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import dns from "node:dns";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import { createServer, type Server } from "node:https";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import type * as Tls from "node:tls";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NEXT_PROXY_MS } from "../../../../packages/engine/src/desktop-transfer.ts";
import { lookUpBy } from "../../src/main/look-up.ts";
import {
  UpdateEngine,
  type UpdateEngineOptions,
  type UpdateState,
} from "../../src/main/update/engine.ts";
import type { UpdateInstaller } from "../../src/main/update/install.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { readWhatsNew } from "../../src/main/update/whats-new-read.ts";
import { feedFor, payload, tempDir } from "./harness.ts";

const trusted = vi.hoisted(() => ({ system: [] as string[], bundled: [] as string[] }));
vi.mock("node:tls", async (importOriginal) => {
  const tls = await importOriginal<typeof Tls>();
  return {
    ...tls,
    // Node's own list, which a public server's authority would be in.
    get rootCertificates() {
      return [...tls.rootCertificates.slice(0, 1), ...trusted.bundled];
    },
    getCACertificates: () => trusted.system,
  };
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const releaseKey = publicKey.export({ type: "spki", format: "pem" }).toString();
const file = payload(1_500_000);
const sized = { size: file.body.length, sha512: file.sha512 };
const FEED = "https://feed.test/feed.json";
const RELEASES = {
  downloadPrefix: "https://github.test/r/",
  assetOrigins: ["https://assets.test"],
};

let dir: ReturnType<typeof tempDir>;
let servers: Record<"good" | "stranger" | "direct", Server>;
let authority: string;
/** What the servers were asked for, as `host/path`, and the name each connection asked for. */
const asked: string[] = [];
const named: unknown[] = [];
const routes = new Map<string, Buffer | { location: string } | "half">();
const cleanups: (() => void)[] = [];

const listen = (server: { listen: Server["listen"]; address: Server["address"] }) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const portOf = (server: Server) => (server.address() as AddressInfo).port;

const openssl = (...args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
const at = (name: string) => join(dir.path, name);

function makeAuthority(name: string) {
  openssl(
    ...["req", "-x509", ...curve, "-days", "1", "-subj", `/CN=${name}`],
    ...["-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"],
    ...["-keyout", at(`${name}.key`), "-out", at(`${name}.pem`)],
  );
  return readFileSync(at(`${name}.pem`), "utf8");
}

/** A certificate for `names` alone, signed by the authority `by`. */
function makePair(name: string, by: string, names: string) {
  openssl(
    ...["req", "-new", ...curve, "-subj", `/CN=${name}`],
    ...["-keyout", at(`${name}.key`), "-out", at(`${name}.csr`)],
  );
  writeFileSync(at(`${name}.ext`), `subjectAltName=${names}\nbasicConstraints=CA:FALSE\n`);
  openssl(
    ...[
      "x509",
      "-req",
      "-in",
      at(`${name}.csr`),
      "-CA",
      at(`${by}.pem`),
      "-CAkey",
      at(`${by}.key`),
    ],
    ...["-set_serial", "1", "-days", "1", "-extfile", at(`${name}.ext`), "-out", at(`${name}.pem`)],
  );
  return { key: readFileSync(at(`${name}.key`)), cert: readFileSync(at(`${name}.pem`)) };
}

type Answer = "tunnel" | "silent" | "tunnel, then silent" | (string & {});
interface Proxy {
  /** The way to it, as the system names it. */
  way: string;
  /** Each tunnel asked for: its address and every header. */
  asked: { to: string; headers: IncomingHttpHeaders }[];
  /** The name each TLS connection to it asked for, false for none. */
  named: unknown[];
  /** Its connections that are still open. */
  open(): number;
}

/** Listens until the test ends: its port, and how many of its connections are still open. */
async function listening(server: Pick<Server, "on" | "listen" | "address" | "close">) {
  const open = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    open.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => open.delete(socket));
  });
  const port = await listen(server);
  cleanups.push(() => {
    for (const socket of open) socket.destroy();
    server.close();
  });
  return { port, open: () => open.size };
}

/**
 * A proxy that answers each request for a tunnel with `answer`: one of the words, or raw bytes.
 * `secure`: over TLS, with that certificate. `ends`: it closes the connection after the answer.
 */
async function proxyThat(
  answer: Answer,
  {
    to = "good" as keyof typeof servers,
    secure = undefined as keyof typeof pairs | undefined,
    host = "127.0.0.1",
    ends = false,
    maxVersion = undefined as Tls.SecureVersion | undefined,
  } = {},
): Promise<Proxy> {
  const tunnels: Proxy["asked"] = [];
  const names: unknown[] = [];
  const server = secure
    ? createServer({ ...pairs[secure], maxVersion })
    : (createHttpServer() as unknown as Server);
  server.on("secureConnection", (socket) => names.push(socket.servername));
  server.on("connect", (request, client: Socket) => {
    tunnels.push({ to: request.url!, headers: request.headers });
    client.on("error", () => {});
    client.on("end", () => client.destroy());
    client.resume();
    if (answer === "silent") return;
    // It leaves a connection it refused open, so that only the app can close it.
    if (answer !== "tunnel" && answer !== "tunnel, then silent") {
      if (ends) client.end(answer);
      else client.write(answer);
      return;
    }
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (answer !== "tunnel") return;
    const far = connect(portOf(servers[to]), "127.0.0.1");
    far.on("error", () => client.destroy());
    client.on("close", () => far.destroy());
    client.on("data", (bytes: Buffer) => far.write(bytes));
    far.on("data", (bytes: Buffer) => client.write(bytes));
    far.on("close", () => client.end());
  });
  const { port, open } = await listening(server);
  return {
    way: `${secure ? "HTTPS" : "PROXY"} ${host}:${port}`,
    asked: tunnels,
    named: names,
    open,
  };
}

/**
 * What the system names as a proxy with TLS, but answers a connection's first bytes with `bytes` as
 * they are. Without any it sends nothing. `ends`: it closes the connection after that.
 */
async function rawTlsProxy(bytes?: string | Buffer, ends = false) {
  const { port, open } = await listening(
    createTcpServer((client) =>
      client.once("data", () => {
        if (bytes) client.write(bytes);
        if (ends) client.end();
      }),
    ) as unknown as Server,
  );
  return { way: `HTTPS 127.0.0.1:${port}`, open };
}

/** A proxy with TLS whose refusal lacks its last byte: the connection closes before it. */
async function cutTlsProxy() {
  const refusal = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n";
  // With 1.2 the handshake is over before the refusal, so what follows the request is the refusal.
  const proxy = await proxyThat(refusal, { secure: "address", maxVersion: "TLSv1.2" });
  const { port, open } = await listening(
    createTcpServer((client) => {
      const far = connect(Number(proxy.way.split(":")[1]), "127.0.0.1");
      far.on("error", () => client.destroy());
      client.on("close", () => far.destroy());
      client.on("data", (bytes) => far.write(bytes));
      far.on("data", (bytes: Buffer) => {
        if (proxy.asked.length === 0) client.write(bytes);
        else client.end(bytes.subarray(0, -1));
      });
    }) as unknown as Server,
  );
  return { way: `HTTPS 127.0.0.1:${port}`, open };
}

/** A port on which nothing listens. */
async function goneWay() {
  const server = createTcpServer();
  const port = await listen(server as unknown as Server);
  await new Promise((resolve) => server.close(resolve));
  return `PROXY 127.0.0.1:${port}`;
}

const pairs = {} as Record<
  /** Two servers', and one for each way to name a proxy or a server on this computer. */
  "good" | "stranger" | "localhost" | "address",
  { key: Buffer; cert: Buffer }
>;
beforeAll(async () => {
  dir = tempDir();
  authority = makeAuthority("public");
  makeAuthority("unknown");
  const web = "DNS:feed.test,DNS:github.test,DNS:assets.test";
  pairs.good = makePair("good", "public", web);
  pairs.stranger = makePair("stranger", "unknown", `${web},IP:127.0.0.1`);
  pairs.localhost = makePair("localhost", "public", "DNS:localhost");
  pairs.address = makePair("address", "public", "IP:127.0.0.1");
  const serve = (pair: { key: Buffer; cert: Buffer }) =>
    createServer(pair, (request, response) => {
      const address = `${request.headers.host}${request.url}`;
      asked.push(address);
      const body = routes.get(address.replace(/^127\.0\.0\.1:\d+/, "feed.test"));
      if (!body) return response.writeHead(404).end();
      if (body === "half") {
        response.writeHead(200, { "content-length": file.body.length });
        return response.write(file.body.subarray(0, 1000));
      }
      if ("location" in body) return response.writeHead(302, { location: body.location }).end();
      response.writeHead(200, { "content-length": body.length });
      return response.end(body);
    });
  servers = {
    good: serve(pairs.good),
    stranger: serve(pairs.stranger),
    direct: serve(pairs.address),
  };
  servers.good.on("secureConnection", (socket) => named.push(socket.servername));
  await Promise.all(Object.values(servers).map(listen));
});
afterAll(() => {
  for (const server of Object.values(servers)) {
    server.closeAllConnections();
    server.close();
  }
  dir.remove();
});
beforeEach(() => {
  trusted.bundled = [authority];
  trusted.system = [];
  asked.length = 0;
  named.length = 0;
  routes.clear();
  const url = `${RELEASES.downloadPrefix}v0.3.0/app.zip`;
  const feed = feedFor("https://github.test", "0.3.0", { ...sized, path: "/r/v0.3.0/app.zip" });
  routes.set("feed.test/feed.json", Buffer.from(JSON.stringify(feed)));
  routes.set(url.slice("https://".length), { location: "https://assets.test/bytes?key=1" });
  routes.set("assets.test/bytes?key=1", file.body);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const clean of cleanups.splice(0)) clean();
});

const engineWith = (
  findProxy: UpdateEngineOptions["findProxy"],
  more: Partial<UpdateEngineOptions> = {},
) =>
  new UpdateEngine({
    feedAddress: FEED,
    currentVersion: "0.1.0",
    downloadDir: join(dir.path, "downloads"),
    platform: "darwin",
    arch: "arm64",
    releaseAssetsForTests: RELEASES,
    ...(findProxy && { findProxy }),
    ...more,
  });
const by = (way: string) => vi.fn(async (_url: URL) => way);
/** What `work` comes to, or that it goes on well past the limit a test set. */
const soon = <T>(work: Promise<T>) =>
  Promise.race([work, new Promise<"still going">((r) => setTimeout(r, 3000, "still going"))]);
/** The address of `server` on this computer, for the direct way. */
const directly = (server: keyof typeof servers, path = "/feed.json") =>
  `https://127.0.0.1:${portOf(servers[server])}${path}`;
/** The app's wait for a proxy that has another way after it, cut short to `ms`. */
const shortWait = (ms = 100) =>
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const late = new AbortController();
    setTimeout(() => late.abort(), ms);
    return late.signal;
  });
/** For a wait that may not run out before the proxy has answered, on a busy computer too. */
const ANSWERED_MS = 1000;
/** The name `localhost` has an IPv6 address, where no proxy listens, and 127.0.0.1: `when` says so. */
function lookUpLocalhost(when: (answer: () => void) => void) {
  const real = dns.lookup as (...asked: unknown[]) => void;
  vi.spyOn(dns, "lookup").mockImplementation(((...asked: unknown[]) => {
    if (asked[0] !== "localhost") return real(...asked);
    const answer = asked.at(-1) as (error: null, addresses: object[]) => void;
    const both = [
      { address: "::1", family: 6 },
      { address: "127.0.0.1", family: 4 },
    ];
    when(() => answer(null, both));
  }) as typeof dns.lookup);
}
const failed = (cause: string, stage = "check"): UpdateState =>
  ({ kind: "failed", stage, cause }) as UpdateState;

describe("updates through the system's proxy", () => {
  it("#8656: the check, the download and its redirect each go the way the system names", async () => {
    const proxy = await proxyThat("tunnel");
    const findProxy = by(`${proxy.way};DIRECT`);
    const engine = engineWith(findProxy);
    expect(await engine.check()).toMatchObject({ kind: "available", version: "0.3.0" });
    const ready = await engine.download();
    expect(ready.kind).toBe("ready");
    expect(readFileSync((ready as { path: string }).path)).toEqual(file.body);
    expect(asked).toEqual([
      "feed.test/feed.json",
      "github.test/r/v0.3.0/app.zip",
      "assets.test/bytes?key=1",
    ]);
    expect(findProxy.mock.calls.map(([url]) => url.host)).toEqual([
      "feed.test",
      "github.test",
      "assets.test",
    ]);
    // The proxy learns a name and a port. No path, no version of the app and no sign-in.
    expect(proxy.asked).toEqual(
      ["feed.test:443", "github.test:443", "assets.test:443"].map((to) => ({
        to,
        headers: { host: to, connection: "close" },
      })),
    );
    await vi.waitFor(() => expect(proxy.open()).toBe(0));
  });

  it.each([
    ["name", "localhost", "localhost"],
    ["address", "127.0.0.1", false],
  ] as const)(
    "#8656: a proxy reached over TLS by its %s is checked for that, and the server inside for its own",
    async (_by, host, sent) => {
      const secure = host === "localhost" ? "localhost" : "address";
      const proxy = await proxyThat("tunnel", { secure, host });
      expect((await engineWith(by(proxy.way)).check()).kind).toBe("available");
      expect(proxy.named).toEqual([sent]);
      expect(proxy.asked).toEqual([
        { to: "feed.test:443", headers: { host: "feed.test:443", connection: "close" } },
      ]);
      expect(named).toEqual(["feed.test"]);
    },
  );

  it("#8656: a proxy reached over TLS whose name has two addresses is reached by the one that answers", async () => {
    lookUpLocalhost((answer) => setImmediate(answer));
    const proxy = await proxyThat("tunnel", { secure: "localhost", host: "localhost" });
    expect((await engineWith(by(proxy.way)).check()).kind).toBe("available");
    expect(proxy.named).toEqual(["localhost"]);
  });

  it("#8656: one whose name is found only after its time is left alone, and the next way is taken", async () => {
    let found = () => {};
    lookUpLocalhost((answer) => (found = answer));
    shortWait();
    const [late, next] = [
      await proxyThat("tunnel", { secure: "localhost", host: "localhost" }),
      await proxyThat("tunnel"),
    ];
    const engine = engineWith(by(`${late.way};${next.way}`));
    expect(await soon(engine.check())).toMatchObject({ kind: "available" });
    found();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([late.open(), late.named]).toEqual([0, []]);
  });

  it("#8656: a proxy reached over TLS that shows the server's certificate, or another one, is refused before it is asked", async () => {
    for (const [host, secure] of [
      ["localhost", "good"],
      ["127.0.0.1", "good"],
      ["localhost", "address"],
      ["127.0.0.1", "localhost"],
    ] as const) {
      const proxy = await proxyThat("tunnel", { secure, host });
      expect(await engineWith(by(`${proxy.way};DIRECT`)).check()).toEqual(
        failed("certificate-refused"),
      );
      expect(proxy.asked).toEqual([]);
    }
    expect(asked).toEqual([]);
  });

  it("#8656: a setting changed while the app runs counts at the next check", async () => {
    const proxy = await proxyThat("tunnel");
    const findProxy = by(await goneWay());
    const engine = engineWith(findProxy);
    expect(await engine.check()).toEqual(failed("proxy-unreachable"));
    findProxy.mockResolvedValue(proxy.way);
    expect((await engine.check()).kind).toBe("available");
  });

  it("#8656: with no proxy, or no answer about one, the connection is direct", async () => {
    const feedAddress = directly("direct");
    const ways = [
      by("DIRECT"),
      by(""),
      by(`${await goneWay()}; DIRECT`),
      vi.fn(async () => Promise.reject(Error("no answer"))),
      undefined,
    ];
    for (const findProxy of ways)
      expect(await engineWith(findProxy, { feedAddress }).check()).toMatchObject({
        kind: "available",
      });
    expect(asked).toHaveLength(ways.length);
  });

  it.each([
    [
      "asks for a sign-in",
      'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="x"\r\nProxy-Authenticate: NTLM\r\nContent-Length: 4\r\n\r\npage',
      "proxy-sign-in",
    ],
    ["shows a page", "HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\n\r\n<html>", "proxy-refused"],
    [
      "sends the browser to a page",
      "HTTP/1.1 302 Found\r\nLocation: https://login.test/\r\nContent-Length: 0\r\n\r\n",
      "proxy-refused",
    ],
    ["says yes and shows a page", "HTTP/1.1 200 OK\r\n\r\n<html>", "proxy-refused"],
    ["refuses with a broken header", "HTTP/1.1 403 No\r\nbroken header\r\n\r\n", "proxy-refused"],
    ["says something unreadable", "nonsense\r\n\r\n", "proxy-refused"],
    ["breaks off in its answer", "HTTP/1.1 403 Forb", "proxy-refused", true],
    ["stops in the middle of its answer", "HTTP/1.1 403 Forb", "proxy-refused"],
  ])(
    "#8656: a proxy that %s ends the check, asked once",
    async (_what, answer, cause, ends = false) => {
      shortWait(ANSWERED_MS);
      for (const secure of [undefined, "address"] as const) {
        const [proxy, other] = [
          await proxyThat(answer, { secure, ends }),
          await proxyThat("tunnel", { to: "direct" }),
        ];
        // Each way after it leads to the server.
        for (const next of [`${other.way};DIRECT`, "DIRECT"]) {
          const engine = engineWith(by(`${proxy.way};${next}`), {
            feedAddress: directly("direct"),
          });
          expect(await soon(engine.check())).toEqual(failed(cause));
        }
        expect(proxy.asked).toHaveLength(2);
        expect(proxy.asked[0]!.headers).not.toHaveProperty("proxy-authorization");
        expect([other.asked, asked]).toEqual([[], []]);
        await vi.waitFor(() => expect(proxy.open()).toBe(0));
      }
    },
  );

  it("#8656: so does one that answers without TLS where the system says it has it", async () => {
    const { way } = await proxyThat("tunnel");
    const engine = engineWith(by(`${way.replace("PROXY", "HTTPS")};DIRECT`), {
      feedAddress: directly("direct"),
    });
    expect(await engine.check()).toEqual(failed("proxy-refused"));
    expect(asked).toEqual([]);
  });

  it.each<[string, () => Promise<Pick<Proxy, "way" | "open">>]>([
    ["sends four bytes and closes", () => rawTlsProxy("HTTP", true)],
    ["sends four bytes and stays open", () => rawTlsProxy("HTTP")],
    [
      "closes in the middle of a TLS record",
      () => rawTlsProxy(Buffer.from([22, 3, 3, 0, 80, 2, 0]), true),
    ],
    ["closes one byte before its refusal is whole", cutTlsProxy],
    [
      "finishes the handshake and then says nothing",
      () => proxyThat("silent", { secure: "address" }),
    ],
  ])("#8656: no other way is tried after a proxy with TLS that %s", async (_what, start) => {
    shortWait(ANSWERED_MS);
    const [proxy, other] = [await start(), await proxyThat("tunnel", { to: "direct" })];
    // Each way after it leads to the server.
    for (const next of [`${other.way};DIRECT`, "DIRECT"]) {
      const engine = engineWith(by(`${proxy.way};${next}`), { feedAddress: directly("direct") });
      expect(await soon(engine.check())).toEqual(failed("proxy-refused"));
    }
    expect([other.asked, asked]).toEqual([[], []]);
    await vi.waitFor(() => expect(proxy.open()).toBe(0));
  });

  it("#8656: the next way is taken after a proxy with TLS that never sends a byte", async () => {
    const [silent, closes] = [await rawTlsProxy(), await rawTlsProxy(undefined, true)];
    const gone = (await goneWay()).replace("PROXY", "HTTPS");
    shortWait();
    for (const way of [silent.way, closes.way, gone]) {
      const proxy = await proxyThat("tunnel");
      const engine = engineWith(by(`${way};${proxy.way}`));
      expect(await soon(engine.check())).toMatchObject({ kind: "available" });
      expect(proxy.asked).toHaveLength(1);
    }
    await vi.waitFor(() => expect([silent.open(), closes.open()]).toEqual([0, 0]));
  });

  it("#8656: a SOCKS proxy, or one with no address, can't be used", async () => {
    for (const way of ["SOCKS5 127.0.0.1:1080", "SOCKS 127.0.0.1:1080", "PROXY", "NONSENSE x"])
      expect(await engineWith(by(way)).check()).toEqual(failed("proxy-unsupported"));
  });

  it("#8656: the next way is taken only when a proxy doesn't answer, after four seconds of silence", async () => {
    const silent = await proxyThat("silent");
    const closes = await proxyThat("", { ends: true });
    const proxy = await proxyThat("tunnel");
    const ways = [
      await goneWay(),
      silent.way,
      closes.way,
      "SOCKS5 127.0.0.1:1",
      "NONSENSE",
      proxy.way,
    ].join("; ");
    const limit = shortWait();
    expect(await soon(engineWith(by(ways)).check())).toMatchObject({ kind: "available" });
    // The last one has the whole of the request's own time.
    expect(limit.mock.calls).toEqual([[NEXT_PROXY_MS], [NEXT_PROXY_MS], [NEXT_PROXY_MS]]);
    expect(NEXT_PROXY_MS).toBe(4000);
    expect(proxy.asked).toHaveLength(1);
    await vi.waitFor(() => expect(silent.open()).toBe(0));
  });

  it.each([
    ["before it opens the tunnel", "silent", "proxy-unreachable"],
    ["after it opened the tunnel", "tunnel, then silent", "timed-out"],
  ])(
    "#8656: the time limit ends a check when the proxy goes silent %s",
    async (_when, answer, cause) => {
      const proxy = await proxyThat(answer);
      const engine = engineWith(by(proxy.way), { limits: { feedTimeoutMs: ANSWERED_MS } });
      expect(await soon(engine.check())).toEqual(failed(cause));
      await vi.waitFor(() => expect(proxy.open()).toBe(0));
    },
  );

  it("#8656: the time limit ends a check when the system never says which proxy", async () => {
    const engine = engineWith(() => new Promise(() => {}), { limits: { feedTimeoutMs: 100 } });
    expect(await soon(engine.check())).toEqual(failed("timed-out"));
  });

  it("#8656: a download whose bytes stop, and one that is cancelled, let go of the proxy", async () => {
    routes.set("assets.test/bytes?key=1", "half");
    for (const stops of ["idle", "cancel"]) {
      const proxy = await proxyThat("tunnel");
      const engine = engineWith(by(proxy.way), {
        limits: stops === "idle" ? { idleTimeoutMs: ANSWERED_MS } : {},
      });
      await engine.check();
      asked.length = 0;
      const download = engine.download();
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      if (stops === "cancel") engine.cancel();
      expect(await download).toEqual(
        failed(stops === "idle" ? "timed-out" : "unreachable", "download"),
      );
      await vi.waitFor(() => expect(proxy.open()).toBe(0));
    }
    expect(readdirSync(join(dir.path, "downloads")).filter((n) => n.includes("partial"))).toEqual(
      [],
    );
  });

  it("#8656: a server nobody vouches for is refused inside the tunnel, whatever the environment says", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const proxy = await proxyThat("tunnel", { to: "stranger" });
    expect(await engineWith(by(proxy.way)).check()).toEqual(failed("certificate-refused"));
    const wrongName = engineWith(by((await proxyThat("tunnel")).way), {
      feedAddress: "https://other.test/feed.json",
    });
    expect(await wrongName.check()).toEqual(failed("certificate-refused"));
    expect(asked).toEqual([]);
  });

  it("#8656: so is a proxy reached over TLS, before it is asked for anything", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const proxy = await proxyThat("tunnel", { secure: "stranger" });
    expect(await engineWith(by(proxy.way)).check()).toEqual(failed("certificate-refused"));
    expect(proxy.asked).toEqual([]);
  });

  it("#8656: a certificate that doesn't pass on the direct way after a proxy is named, and a direct request's isn't", async () => {
    const feedAddress = directly("stranger");
    for (const [way, cause] of [
      [`${await goneWay()};DIRECT`, "certificate-refused"],
      ["SOCKS5 127.0.0.1:1;DIRECT", "certificate-refused"],
      ["DIRECT", "unreachable"],
      ["", "unreachable"],
    ] as const)
      expect(await engineWith(by(way), { feedAddress }).check()).toEqual(failed(cause));
    expect(asked).toEqual([]);
  });

  it.each([
    ["after a proxy that didn't answer", "certificate-refused", true],
    ["with no proxy", "unreachable", false],
  ] as const)(
    "#8656: on Windows a download whose server isn't verified, direct %s, fails with %s",
    async (_way, reason, proxied) => {
      // The proxy leads to a server that passes, the direct way to one that doesn't.
      const { way } = await proxyThat("tunnel", { to: "direct" });
      const findProxy = by(way);
      const feed = feedFor(new URL(directly("stranger")).origin, "0.3.0", sized);
      const body = Buffer.from(
        JSON.stringify({
          format: 1,
          product: "dev.clawtrate.desktop",
          platform: "win-x64",
          track: "stable",
          version: "0.3.0",
          releaseDate: feed["releaseDate"],
          files: { "win-x64": { url: directly("stranger", "/app.exe"), ...sized } },
        }),
      );
      routes.set("feed.test/feed.json", body);
      routes.set(
        "feed.test/feed.json.sig",
        Buffer.from(sign(null, body, privateKey).toString("base64") + "\n"),
      );
      routes.set("feed.test/app.exe", file.body);
      const service = await DesktopUpdateService.start({
        version: "0.1.0",
        packaged: true,
        platform: "win32",
        arch: "x64",
        downloadDir: join(dir.path, `windows-${proxied}`),
        feeds: { stable: directly("stranger"), nightly: null },
        signedFeedKeys: [releaseKey],
        releaseDate: null,
        store: { get: async () => null, set: async () => {} },
        changed() {},
        findProxy,
      });
      try {
        await service.check("stable", service.get().revision);
        const { state } = service.get();
        expect(state).toMatchObject({ kind: "offered", version: "0.3.0" });
        findProxy.mockResolvedValue(proxied ? `${await goneWay()};DIRECT` : "DIRECT");
        await service.download((state as { offerId: string }).offerId);
        expect(asked.filter((each) => each.endsWith("/app.exe"))).toEqual([]);
        expect(service.get().state).toMatchObject({
          kind: "failed",
          stage: "download",
          reason,
        });
      } finally {
        service.shutdown();
      }
    },
  );

  it("#8656: a proxy that opens the traffic with a company's certificate passes only for a signed feed on Windows", async () => {
    // The company's authority is in the system's store and not among the public ones.
    trusted.bundled = [];
    trusted.system = [authority];
    const { way } = await proxyThat("tunnel");
    expect(await engineWith(by(way)).check()).toEqual(failed("certificate-refused"));

    const url = `${RELEASES.downloadPrefix}v0.3.0/app.zip`;
    const feed = Buffer.from(
      JSON.stringify({
        format: 1,
        product: "dev.clawtrate.desktop",
        platform: "win-x64",
        track: "stable",
        version: "0.3.0",
        releaseDate: "2026-12-01T00:00:00.000Z",
        files: { "win-x64": { url, ...sized } },
      }),
    );
    const signature = Buffer.from(sign(null, feed, privateKey).toString("base64") + "\n");
    routes.set("feed.test/feed.json", feed);
    routes.set("feed.test/feed.json.sig", signature);
    const windows = { platform: "win32", arch: "x64", signedFeedKeys: [releaseKey] };
    const engine = engineWith(by(way), windows);
    expect((await engine.check()).kind).toBe("available");
    expect((await engine.download()).kind).toBe("ready");

    // The builds' list carries no signature.
    routes.set("feed.test/whats-new.json", Buffer.from('{"format":1,"builds":[]}'));
    asked.length = 0;
    expect(await readWhatsNew(new URL(FEED), "Clawtrate/0.1.0", {}, by(way))).toBeNull();
    expect(asked).toEqual([]);
  });

  it("#8656: through a proxy the limits, the redirect rule and the checksum stay as they are", async () => {
    const { way } = await proxyThat("tunnel");
    const small = engineWith(by(way), { limits: { maxFeedBytes: 100 } });
    expect(await small.check()).toEqual(failed("too-large"));

    const engine = engineWith(by(way));
    await engine.check();
    routes.set("assets.test/bytes?key=1", payload(file.body.length).body);
    expect(await engine.download()).toEqual(failed("hash-mismatch", "download"));

    await engine.check();
    asked.length = 0;
    routes.set("github.test/r/v0.3.0/app.zip", { location: "https://feed.test/feed.json" });
    expect(await engine.download()).toEqual({
      ...failed("redirect-refused", "download"),
      status: 302,
    });
    expect(asked).toEqual(["github.test/r/v0.3.0/app.zip"]);
  });

  it("#8656: the app's own check and the builds' list go through the proxy, and a refusal says only which", async () => {
    const proxy = await proxyThat("tunnel");
    const findProxy = by("PROXY 127.0.0.1:1");
    // The service takes files from the project's own releases, or from the feed's own host.
    const feed = feedFor("https://feed.test", "0.3.0", sized);
    routes.set("feed.test/feed.json", Buffer.from(JSON.stringify(feed)));
    const service = await DesktopUpdateService.start({
      version: "0.1.0",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      downloadDir: join(dir.path, "service"),
      feeds: { stable: FEED, nightly: null },
      releaseDate: null,
      store: { get: async () => null, set: async () => {} },
      changed() {},
      findProxy,
    });
    try {
      await service.check("stable", service.get().revision);
      expect(service.get().state).toEqual({
        kind: "failed",
        stage: "check",
        reason: "proxy-unreachable",
      });
      expect(JSON.stringify(service.get())).not.toContain("127.0.0.1");
      findProxy.mockResolvedValue(proxy.way);
      await service.check("stable", service.get().revision);
      await vi.waitFor(() =>
        expect(asked).toEqual(["feed.test/feed.json", "feed.test/whats-new.json"]),
      );
    } finally {
      service.shutdown();
    }
  });

  it("#9361: no name an update needs is looked up by Node, which a quit would wait for", async () => {
    const proxy = await proxyThat("tunnel", { host: "proxy.test" });
    // A server that listens looks its own address up: only what comes after counts.
    const node = vi.spyOn(dns, "lookup");
    const port = portOf(servers.good);
    const feed = feedFor(`https://feed.test:${port}`, "0.3.0", { ...sized, path: "/app.zip" });
    routes.set(`feed.test:${port}/feed.json`, Buffer.from(JSON.stringify(feed)));
    routes.set(`feed.test:${port}/app.zip`, file.body);
    const names: string[] = [];
    const findProxy = by("DIRECT");
    const service = await DesktopUpdateService.start({
      version: "0.1.0",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      downloadDir: join(dir.path, "named"),
      feeds: { stable: `https://feed.test:${port}/feed.json`, nightly: null },
      releaseDate: null,
      store: { get: async () => null, set: async () => {} },
      changed() {},
      findProxy,
      lookup: lookUpBy(async (host) => {
        names.push(host);
        return { endpoints: [{ address: "127.0.0.1", family: "ipv4" }] };
      }),
    });
    try {
      await service.check("stable", service.get().revision);
      const { state } = service.get();
      expect(state).toMatchObject({ kind: "offered", version: "0.3.0" });
      // The feed and the builds' list, each on its way straight to the server.
      await vi.waitFor(() => expect(names).toEqual(["feed.test", "feed.test"]));
      await service.download((state as { offerId: string }).offerId);
      expect(asked.at(-1)).toBe(`feed.test:${port}/app.zip`);
      expect(names.splice(0)).toHaveLength(3);
      findProxy.mockResolvedValue(proxy.way);
      await service.check("stable", service.get().revision);
      await vi.waitFor(() => expect(proxy.asked.length).toBeGreaterThan(0));
      expect(new Set(names)).toEqual(new Set(["proxy.test"]));
      expect(node).not.toHaveBeenCalled();
    } finally {
      service.shutdown();
    }
  });

  it("#8656: on a Mac that is nearly full, an update that came through the proxy waits for room, then goes in", async () => {
    const proxy = await proxyThat("tunnel");
    const feed = feedFor("https://feed.test", "0.3.0", sized, { track: "stable", record: 135 });
    const { url } = (feed["files"] as Record<string, { url: string }>)["mac-arm64"]!;
    routes.set("feed.test/feed.json", Buffer.from(JSON.stringify(feed)));
    routes.set(url.slice("https://".length), file.body);
    const launch = vi.fn<UpdateInstaller["launch"]>(async (_file, _signal, hand) => {
      await hand();
      return null;
    });
    const installer = { unavailable: null, inspect: async () => null, launch };
    vi.stubGlobal("__CLAWTRATE_UPDATE_FEED__", FEED);
    vi.stubGlobal("__CLAWTRATE_SIGNED_MAC__", true);
    vi.doMock("../../src/main/mac-install.ts", () => ({ macInstaller: () => installer }));
    vi.resetModules();
    cleanups.push(() => {
      vi.doUnmock("../../src/main/mac-install.ts");
      vi.unstubAllGlobals();
    });
    // As the app itself starts it.
    const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
    const short = { needed: 3_000, free: 1_000 };
    const room = vi.fn<(record: number) => Promise<UpdateRoom | null>>(async () => short);
    const service = await startDesktopUpdates({
      version: "0.1.0",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      downloadDir: join(dir.path, "nearly-full"),
      store: { get: async () => null, set: async () => {} },
      changed() {},
      findProxy: by(proxy.way),
      room,
    });
    cleanups.push(() => service.shutdown());
    await service.check("stable", service.get().revision);
    const { offerId } = service.get().state as { offerId: string };
    await service.download(offerId);
    expect(service.get()).toMatchObject({
      state: { kind: "verified", version: "0.3.0" },
      install: { kind: "restart-available", offerId },
    });
    await service.restart(offerId);
    expect(room).toHaveBeenCalledWith(135);
    expect(service.get().install).toMatchObject({ needsRoom: short });
    expect(launch).not.toHaveBeenCalled();
    room.mockResolvedValue(null);
    await service.restart(offerId);
    expect(launch).toHaveBeenCalledOnce();
    // One download for both, and everything of it through the proxy.
    expect(asked.filter((each) => each === url.slice("https://".length))).toHaveLength(1);
  });
});
