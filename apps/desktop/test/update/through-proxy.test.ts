// The check, the download and the builds' list through a proxy the system names (#8656). The proxy
// and the servers are the test's own on 127.0.0.1. Their names end in .test, which no DNS answers,
// so what reaches them came through the proxy. A throwaway authority signs their certificate.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import { createServer, type Server } from "node:https";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import type * as Tls from "node:tls";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NEXT_PROXY_MS } from "../../../../packages/engine/src/desktop-transfer.ts";
import {
  UpdateEngine,
  type UpdateEngineOptions,
  type UpdateState,
} from "../../src/main/update/engine.ts";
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
let servers: Record<"good" | "stranger", Server>;
let authority: string;
/** What the servers were asked for, as `host/path`. */
const asked: string[] = [];
const routes = new Map<string, Buffer | { location: string } | "half">();
const cleanups: (() => void)[] = [];

const listen = (server: { listen: Server["listen"]; address: Server["address"] }) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** An authority, and the servers' certificate signed by it. */
function certificate(name: string) {
  const at = (end: string) => join(dir.path, `${name}.${end}`);
  const openssl = (...args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
  const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  openssl(
    ...["req", "-x509", ...curve, "-days", "1", "-subj", `/CN=${name} authority`],
    ...["-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"],
    ...["-keyout", at("ca.key"), "-out", at("ca.pem")],
  );
  openssl(
    ...["req", "-new", ...curve, "-subj", "/CN=feed.test"],
    ...["-keyout", at("key"), "-out", at("csr")],
  );
  writeFileSync(
    at("ext"),
    "subjectAltName=DNS:feed.test,DNS:github.test,DNS:assets.test,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n",
  );
  openssl(
    ...["x509", "-req", "-in", at("csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key")],
    ...["-set_serial", "1", "-days", "1", "-extfile", at("ext"), "-out", at("pem")],
  );
  return {
    authority: readFileSync(at("ca.pem"), "utf8"),
    pair: { key: readFileSync(at("key")), cert: readFileSync(at("pem")) },
  };
}

type Answer = "tunnel" | "silent" | "tunnel, then silent" | (string & {});
interface Proxy {
  /** The way to it, as the system names it. */
  way: string;
  /** Each tunnel asked for: its address and every header. */
  asked: { to: string; headers: IncomingHttpHeaders }[];
  /** Its connections that are still open. */
  open(): number;
}

/** A proxy that answers each request for a tunnel with `answer`: one of the words, or raw bytes. */
async function proxyThat(
  answer: Answer,
  {
    to = "good" as keyof typeof servers,
    secure = undefined as keyof typeof servers | undefined,
  } = {},
): Promise<Proxy> {
  const open = new Set<Socket>();
  const tunnels: Proxy["asked"] = [];
  const server = secure
    ? createServer({ ...pairs[secure] })
    : (createHttpServer() as unknown as Server);
  server.on("connection", (socket: Socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  server.on("connect", (request, client: Socket) => {
    tunnels.push({ to: request.url!, headers: request.headers });
    client.on("error", () => {});
    client.on("end", () => client.destroy());
    client.resume();
    if (answer === "silent") return;
    // It leaves a connection it refused open, so that only the app can close it.
    if (answer !== "tunnel" && answer !== "tunnel, then silent") return client.write(answer);
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    if (answer !== "tunnel") return;
    const far = connect(portOf(servers[to]), "127.0.0.1");
    far.on("error", () => client.destroy());
    client.on("close", () => far.destroy());
    client.on("data", (bytes: Buffer) => far.write(bytes));
    far.on("data", (bytes: Buffer) => client.write(bytes));
    far.on("close", () => client.end());
  });
  const port = await listen(server);
  cleanups.push(() => {
    for (const socket of open) socket.destroy();
    server.close();
  });
  return {
    way: `${secure ? "HTTPS" : "PROXY"} 127.0.0.1:${port}`,
    asked: tunnels,
    open: () => open.size,
  };
}

/** A port on which nothing listens. */
async function goneWay() {
  const server = createTcpServer();
  const port = await listen(server as unknown as Server);
  await new Promise((resolve) => server.close(resolve));
  return `PROXY 127.0.0.1:${port}`;
}

const pairs = {} as Record<keyof typeof servers, { key: Buffer; cert: Buffer }>;
beforeAll(async () => {
  dir = tempDir();
  for (const name of ["good", "stranger"] as const) {
    const made = certificate(name);
    pairs[name] = made.pair;
    if (name === "good") authority = made.authority;
  }
  const serve = (pair: { key: Buffer; cert: Buffer }) =>
    createServer(pair, (request, response) => {
      const at = `${request.headers.host}${request.url}`;
      asked.push(at);
      const body = routes.get(at.replace(/^127\.0\.0\.1:\d+/, "feed.test"));
      if (!body) return response.writeHead(404).end();
      if (body === "half") {
        response.writeHead(200, { "content-length": file.body.length });
        return response.write(file.body.subarray(0, 1000));
      }
      if ("location" in body) return response.writeHead(302, { location: body.location }).end();
      response.writeHead(200, { "content-length": body.length });
      return response.end(body);
    });
  servers = { good: serve(pairs.good), stranger: serve(pairs.stranger) };
  await Promise.all([listen(servers.good), listen(servers.stranger)]);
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

  it("#8656: a proxy reached over TLS works too", async () => {
    const proxy = await proxyThat("tunnel", { secure: "good" });
    expect((await engineWith(by(proxy.way)).check()).kind).toBe("available");
    expect(proxy.asked).toHaveLength(1);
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
    const feedAddress = `https://127.0.0.1:${portOf(servers.good)}/feed.json`;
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
  ])("#8656: a proxy that %s ends the check, asked once", async (_what, answer, cause) => {
    const [proxy, other] = [await proxyThat(answer), await proxyThat("tunnel")];
    const engine = engineWith(by(`${proxy.way};${other.way};DIRECT`));
    expect(await soon(engine.check())).toEqual(failed(cause));
    expect(proxy.asked).toHaveLength(1);
    expect(proxy.asked[0]!.headers).not.toHaveProperty("proxy-authorization");
    expect([other.asked, asked]).toEqual([[], []]);
    await vi.waitFor(() => expect(proxy.open()).toBe(0));
  });

  it("#8656: a SOCKS proxy, or one with no address, can't be used", async () => {
    for (const way of ["SOCKS5 127.0.0.1:1080", "SOCKS 127.0.0.1:1080", "PROXY", "NONSENSE x"])
      expect(await engineWith(by(way)).check()).toEqual(failed("proxy-unsupported"));
  });

  it("#8656: the next way is taken only when a proxy doesn't answer, after four seconds of silence", async () => {
    const silent = await proxyThat("silent");
    const proxy = await proxyThat("tunnel");
    const ways = [await goneWay(), silent.way, "SOCKS5 127.0.0.1:1", proxy.way].join("; ");
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const late = new AbortController();
      setTimeout(() => late.abort(), 100);
      return late.signal;
    });
    expect(await soon(engineWith(by(ways)).check())).toMatchObject({ kind: "available" });
    // The last one has the whole of the request's own time.
    expect(limit.mock.calls).toEqual([[NEXT_PROXY_MS], [NEXT_PROXY_MS]]);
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
      const engine = engineWith(by(proxy.way), { limits: { feedTimeoutMs: 200 } });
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
        limits: stops === "idle" ? { idleTimeoutMs: 300 } : {},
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
});
