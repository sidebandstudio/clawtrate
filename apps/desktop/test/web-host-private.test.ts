// Private mode: a secret kept in the data folder, a sign-in page at the bare
// URL, and sessions that last across host restarts until the secret rotates.

import {
  ACCESS_REFUSED_CLOSE_CODE,
  AttachmentStore,
  createRemoteBridge,
  createStore,
  initialState,
  type ClawtrateClient,
  type WebSocketLike,
} from "@clawtrate/core";
import { chmodSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import type { HostRuntime } from "../src/host/runtime.ts";
import {
  ACCESS_SECRET_FILE,
  hostNames,
  listenChoice,
  loadAccessSecret,
  MAX_AUTH_ATTEMPTS,
  MAX_AUTH_BODY_BYTES,
  SESSION_MAX_AGE_S,
  signSession,
} from "../src/web-host/access.ts";
import { ACCESS_COOKIE, MAX_WEB_VIEWERS, startWebHost } from "../src/web-host/server.ts";

// The renderer's bridge is typed against the DOM, which this Node test project leaves out.
const RENDERER_BRIDGE: string = "../src/renderer/bridge-web.ts";
const { createWebBridge } = (await import(RENDERER_BRIDGE)) as {
  createWebBridge: () => Promise<unknown>;
};

const PUBLIC = "https://clawtrate.example";
const hosts: ReturnType<typeof startWebHost>[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
});

async function start(
  dataDir: string,
  options: { publicOrigin?: string | null; rotate?: boolean; token?: string; port?: number } = {},
) {
  const staticDir = tempDir("clawtrate-static-");
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate app</title>");
  const state = createStore(initialState);
  const runtime: HostRuntime = {
    client: {
      store: state,
      get state() {
        return state.get();
      },
      withdraw: () => {},
    } as unknown as ClawtrateClient,
    info: { kind: "web", version: "test", devGateway: null },
    policy: { attachments: new AttachmentStore({ newId: () => "up-1" }) },
  };
  const { secret } = loadAccessSecret(dataDir, options.rotate);
  const host = startWebHost({
    runtime,
    staticDir,
    host: "127.0.0.1",
    port: options.port ?? 0,
    accessToken: options.token ?? { secret, publicOrigin: options.publicOrigin ?? null },
  });
  hosts.push(host);
  await new Promise((resolve) => host.server.once("listening", resolve));
  const port = (host.server.address() as AddressInfo).port;
  return { secret, port, base: `http://127.0.0.1:${port}`, cookieName: `${ACCESS_COOKIE}_${port}` };
}

function post(
  url: string,
  headers: Record<string, string>,
  body = "",
): Promise<{ status: number; cookie: string; location: string; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { "content-length": String(Buffer.byteLength(body)), ...headers },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk: Buffer) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            cookie: res.headers["set-cookie"]?.[0] ?? "",
            location: res.headers.location ?? "",
            text,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const form = { "content-type": "application/x-www-form-urlencoded" };

function signIn(base: string, secret: string, origin = base) {
  return post(`${base}/auth`, { ...form, origin }, `secret=${encodeURIComponent(secret)}`);
}

const pair = (setCookie: string) => setCookie.split(";")[0]!;

function page(base: string, cookie?: string) {
  return fetch(`${base}/`, { headers: cookie ? { cookie } : {} });
}

/** "open" once the host's hello arrives, else the close code or the refused upgrade's status. */
function openBridge(base: string, headers: Record<string, string>): Promise<"open" | number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, { headers });
    socket.once("message", () => {
      resolve("open");
      socket.close();
    });
    socket.once("close", (code) => resolve(code));
    socket.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.once("error", () => {});
  });
}

describe("private web host", () => {
  it("F-617: keeps one secret, owner-only, and a signed-in bookmark works after the host restarts", async () => {
    const dataDir = tempDir("clawtrate-private-");
    const first = await start(dataDir);
    expect(statSync(join(dataDir, ACCESS_SECRET_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    const signedIn = await signIn(first.base, first.secret);
    expect(signedIn.status).toBe(303);
    expect(signedIn.location).toBe("/");
    await hosts.pop()!.close();

    const again = loadAccessSecret(dataDir);
    expect(again).toEqual({ secret: first.secret, created: false });
    // The same port, as a bookmark names it: the cookie's name carries the port.
    const second = await start(dataDir, { port: first.port });
    const bookmark = await page(second.base, pair(signedIn.cookie));
    expect(bookmark.status).toBe(200);
    expect(await bookmark.text()).toContain("Clawtrate app");
    expect(
      await openBridge(second.base, { cookie: pair(signedIn.cookie), origin: second.base }),
    ).toBe("open");
  });

  it("refuses a secret file that is a link or that others can read", () => {
    const dataDir = tempDir("clawtrate-private-");
    const elsewhere = join(tempDir("clawtrate-elsewhere-"), "secret");
    writeFileSync(elsewhere, `${"a".repeat(43)}\n`, { mode: 0o600 });
    symlinkSync(elsewhere, join(dataDir, ACCESS_SECRET_FILE));
    expect(() => loadAccessSecret(dataDir)).toThrow(/link/);

    const open = tempDir("clawtrate-private-");
    loadAccessSecret(open);
    chmodSync(join(open, ACCESS_SECRET_FILE), 0o644);
    expect(() => loadAccessSecret(open)).toThrow(/owner only/);
  });

  it("reuses the paired device in the data folder, through creation and rotation", () => {
    const dataDir = tempDir("clawtrate-private-");
    const key = join(dataDir, "device-key.pem");
    const state = join(dataDir, "state.json");
    writeFileSync(key, "paired device key", { mode: 0o600 });
    writeFileSync(state, '{"deviceToken":"kept"}', { mode: 0o600 });
    chmodSync(dataDir, 0o700);
    const created = loadAccessSecret(dataDir);
    const rotated = loadAccessSecret(dataDir, true);
    expect(rotated.created).toBe(true);
    expect(rotated.secret).not.toBe(created.secret);
    expect(readFileSync(key, "utf8")).toBe("paired device key");
    expect(readFileSync(state, "utf8")).toBe('{"deviceToken":"kept"}');
  });

  it("serves a sign-in form at the bare URL and signs in with the secret, never putting it in the cookie", async () => {
    const { base, secret, cookieName } = await start(tempDir("clawtrate-private-"));
    const signInPage = await page(base);
    expect(signInPage.status).toBe(401);
    expect(signInPage.headers.get("cache-control")).toBe("no-store");
    const html = await signInPage.text();
    expect(html).toContain('action="/auth"');
    expect(html).not.toContain("Clawtrate app");
    expect((await fetch(`${base}/?token=${secret}`, { redirect: "manual" })).status).toBe(401);

    const ok = await signIn(base, `  ${secret}\n`);
    expect(ok.status).toBe(303);
    expect(ok.cookie).toMatch(new RegExp(`^${cookieName}=`));
    expect(ok.cookie).toMatch(/HttpOnly/);
    expect(ok.cookie).toMatch(/SameSite=Strict/);
    expect(ok.cookie).toMatch(/Path=\//);
    expect(ok.cookie).toMatch(/Max-Age=2592000/);
    expect(ok.cookie).not.toMatch(/Secure/);
    expect(ok.cookie).not.toContain(secret);
    expect((await page(base, pair(ok.cookie))).status).toBe(200);

    expect((await page(base, `${cookieName}=${secret}`)).status).toBe(401);
    const forged = pair(ok.cookie).replace(/=\d+\./, "=9999999999.");
    expect((await page(base, forged)).status).toBe(401);
  });

  it("refuses a wrong secret, another origin and an oversized form, and bounds the attempts", async () => {
    const { base, secret } = await start(tempDir("clawtrate-private-"));
    expect((await signIn(base, secret, "http://evil.example")).status).toBe(403);
    const big = await post(
      `${base}/auth`,
      { ...form, origin: base },
      "x".repeat(MAX_AUTH_BODY_BYTES + 1),
    );
    expect(big.status).toBe(413);
    for (let i = 2; i <= MAX_AUTH_ATTEMPTS; i += 1) {
      const wrong = await signIn(base, "wrong");
      expect(wrong.status).toBe(401);
      expect(wrong.cookie).toBe("");
      expect(wrong.text).toContain("That secret is not right.");
    }
    const limited = await signIn(base, secret);
    expect(limited.status).toBe(429);
    expect(limited.cookie).toBe("");
  });

  it("signs one browser out and leaves the others signed in", async () => {
    const { base, secret, cookieName } = await start(tempDir("clawtrate-private-"));
    const one = pair((await signIn(base, secret)).cookie);
    const other = pair((await signIn(base, secret)).cookie);
    expect(
      (await post(`${base}/logout`, { cookie: one, origin: "http://evil.example" })).status,
    ).toBe(403);
    const out = await post(`${base}/logout`, { cookie: one, origin: base });
    expect(out.status).toBe(204);
    expect(out.cookie).toMatch(new RegExp(`^${cookieName}=;`));
    expect(out.cookie).toMatch(/Max-Age=0/);
    expect((await page(base, pair(out.cookie))).status).toBe(401);
    expect((await page(base, other)).status).toBe(200);
  });

  it("signs every browser out when the secret rotates", async () => {
    const dataDir = tempDir("clawtrate-private-");
    const before = await start(dataDir);
    const cookie = pair((await signIn(before.base, before.secret)).cookie);
    await hosts.pop()!.close();
    const after = await start(dataDir, { rotate: true, port: before.port });
    expect(after.secret).not.toBe(before.secret);
    expect((await page(after.base, cookie)).status).toBe(401);
    expect(await openBridge(after.base, { cookie, origin: after.base })).toBe(
      ACCESS_REFUSED_CLOSE_CODE,
    );
    expect((await signIn(after.base, before.secret)).status).toBe(401);
    expect((await signIn(after.base, after.secret)).status).toBe(303);
  });

  it("closes a bridge socket when its session expires, and admits it no more", async () => {
    const { base, secret, cookieName } = await start(tempDir("clawtrate-private-"));
    // Signed almost a whole session ago, so it has about a second left.
    const cookie = `${cookieName}=${signSession(secret, Date.now() - SESSION_MAX_AGE_S * 1000 + 1500)}`;
    const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
      headers: { cookie, origin: base },
    });
    await new Promise((resolve) => socket.once("open", resolve));
    const code = await new Promise<number>((resolve) => socket.once("close", resolve));
    expect(code).toBe(ACCESS_REFUSED_CLOSE_CODE);
    expect(await openBridge(base, { cookie, origin: base })).toBe(ACCESS_REFUSED_CLOSE_CODE);
  });

  it("a session that expires while its bridge is admitted gets a closing socket, never an open-ended one", async () => {
    const { base, secret, cookieName } = await start(tempDir("clawtrate-private-"));
    const real = Date.now();
    // Two seconds left at the first look; every look after it, ten seconds later.
    const cookie = `${cookieName}=${signSession(secret, real - SESSION_MAX_AGE_S * 1000 + 2000)}`;
    let looks = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => (looks++ === 0 ? real : real + 10_000));
    try {
      const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
        headers: { cookie, origin: base },
      });
      const received: unknown[] = [];
      socket.on("message", (data) => received.push(data));
      const code = await new Promise<number>((resolve) => {
        socket.once("close", resolve);
        socket.once("unexpected-response", () => resolve(401));
      });
      expect([ACCESS_REFUSED_CLOSE_CODE, 401]).toContain(code);
      // Not even the hello's snapshot went out after the session expired.
      expect(received).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it("F-617: behind an HTTPS public origin, sets Secure cookies and takes uploads and the bridge from it", async () => {
    const { base, secret } = await start(tempDir("clawtrate-private-"), { publicOrigin: PUBLIC });
    const ok = await signIn(base, secret, PUBLIC);
    expect(ok.status).toBe(303);
    expect(ok.cookie).toMatch(/; Secure/);
    const cookie = pair(ok.cookie);
    const upload = await post(
      `${base}/attachments?name=a.txt&type=text%2Fplain`,
      { cookie, origin: PUBLIC },
      "hello",
    );
    expect(upload.status).toBe(200);
    const signedOut = await post(
      `${base}/attachments?name=a.txt&type=text%2Fplain`,
      { origin: PUBLIC },
      "hello",
    );
    expect(signedOut.status).toBe(401);
    const elsewhere = await post(
      `${base}/attachments?name=a.txt&type=text%2Fplain`,
      { cookie, origin: "https://other.example" },
      "hello",
    );
    expect(elsewhere.status).toBe(401);
    expect(await openBridge(base, { cookie, origin: PUBLIC })).toBe("open");
    expect(await openBridge(base, { cookie, origin: "https://other.example" })).toBe(401);
  });

  it("answers only to its own names, so a page that rebinds its name here cannot spend the sign-ins", async () => {
    const { base, secret, port } = await start(tempDir("clawtrate-private-"), {
      publicOrigin: PUBLIC,
    });
    const rebound = `rebound.example:${port}`;
    for (let i = 0; i <= MAX_AUTH_ATTEMPTS; i += 1) {
      const refused = await post(
        `${base}/auth`,
        { ...form, host: rebound, origin: `http://${rebound}` },
        "secret=wrong",
      );
      expect(refused.status).toBe(421);
    }
    const signedIn = await signIn(base, secret);
    expect(signedIn.status).toBe(303);
    expect(
      await openBridge(base, {
        host: rebound,
        origin: `http://${rebound}`,
        cookie: pair(signedIn.cookie),
      }),
    ).toBe(421);
    const local = `localhost:${port}`;
    expect(
      (await post(`${base}/auth`, { ...form, host: local, origin: `http://${local}` }, "secret=x"))
        .status,
    ).toBe(401);
    expect(
      (
        await post(
          `${base}/auth`,
          { ...form, host: "clawtrate.example", origin: PUBLIC },
          "secret=x",
        )
      ).status,
    ).toBe(401);
  });

  it("keeps its sign-in when another host on the same address sets its own cookie", async () => {
    const own = await start(tempDir("clawtrate-private-"));
    const disposable = await start(tempDir("clawtrate-token-"), { token: "a-token" });
    // A browser keeps one cookie per name for 127.0.0.1, whatever the port.
    const jar = new Map<string, string>();
    const keep = (setCookie: string) => {
      const [name, value] = pair(setCookie).split("=") as [string, string];
      jar.set(name, value);
    };
    keep((await signIn(own.base, own.secret)).cookie);
    const link = await fetch(`${disposable.base}/?token=a-token`, { redirect: "manual" });
    keep(link.headers.get("set-cookie")!);
    const cookies = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    expect((await page(own.base, cookies)).status).toBe(200);
    expect((await page(disposable.base, cookies)).status).toBe(200);
  });

  it("tells the page its session ended when the host closes an admitted bridge with 4401", async () => {
    const { base, secret, cookieName } = await start(tempDir("clawtrate-private-"));
    const cookie = `${cookieName}=${signSession(secret, Date.now() - SESSION_MAX_AGE_S * 1000 + 1500)}`;
    let opened = 0;
    let ended!: () => void;
    const sessionEnded = new Promise<void>((resolve) => (ended = resolve));
    await createRemoteBridge({
      open: () => {
        opened += 1;
        return new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie, origin: base },
        }) as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
      accessEnded: ended,
    });
    await sessionEnded;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(opened).toBe(1);
  });

  it("F-617: an open tab goes back to sign-in when the host restarts with a new secret", async () => {
    const dataDir = tempDir("clawtrate-private-");
    const before = await start(dataDir);
    const cookie = pair((await signIn(before.base, before.secret)).cookie);
    const reload = vi.fn();
    // The browser's socket sends the page's cookie and origin on its own.
    class BrowserSocket extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { cookie, origin: before.base } });
      }
    }
    vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${before.port}`, reload });
    vi.stubGlobal("WebSocket", BrowserSocket);
    try {
      await createWebBridge();
      await hosts.pop()!.close();
      await start(dataDir, { rotate: true, port: before.port });
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce(), { timeout: 5000 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("F-617: a tab whose session ended before its first bridge goes to sign-in too", async () => {
    const { base, port } = await start(tempDir("clawtrate-private-"));
    const reload = vi.fn();
    // The page loaded with a session that the host no longer takes.
    class BrowserSocket extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { cookie: `${ACCESS_COOKIE}_${port}=1.gone`, origin: base } });
      }
    }
    vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${port}`, reload });
    vi.stubGlobal("WebSocket", BrowserSocket);
    try {
      const failed = vi.fn();
      void createWebBridge().catch(failed);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce(), { timeout: 5000 });
      expect(failed).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a page without a session can neither stop the host nor take a viewer's place", async () => {
    const { base, port, secret } = await start(tempDir("clawtrate-private-"));
    const cookie = pair((await signIn(base, secret)).cookie);
    const upgrade = () =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1");
        socket.on("error", reject);
        // The answered upgrade, with the host's 4401 close frame after it: never closed back.
        socket.once("data", () => resolve(socket));
        socket.write(
          `GET /bridge HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${base}\r\n` +
            "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
        );
      });
    const held = await Promise.all(Array.from({ length: MAX_WEB_VIEWERS }, upgrade));
    try {
      expect(await openBridge(base, { cookie, origin: base })).toBe("open");
      // A frame a browser never sends (unmasked): the socket goes, the host stays.
      const gone = new Promise((resolve) => held[0]!.once("close", resolve));
      held[0]!.write(Buffer.from([0x81, 0x01, 0x61]));
      await gone;
      expect(await openBridge(base, { cookie, origin: base })).toBe("open");
    } finally {
      for (const socket of held) socket.destroy();
    }
  });

  it("keeps a public origin's sign-in when the port behind it changes", async () => {
    const dataDir = tempDir("clawtrate-private-");
    const before = await start(dataDir, { publicOrigin: PUBLIC });
    const ok = await signIn(before.base, before.secret, PUBLIC);
    expect(ok.cookie).toMatch(new RegExp(`^${ACCESS_COOKIE}_443=`));
    // Started beside the first, so its port differs.
    const after = await start(dataDir, { publicOrigin: PUBLIC });
    const proxied = await fetch(`${after.base}/`, {
      headers: { cookie: pair(ok.cookie), host: "clawtrate.example" },
    });
    expect(proxied.status).toBe(200);
  });

  it("answers its own name without the default port, as a browser sends it", () => {
    expect(hostNames("localhost", "http://localhost:80")).toBe(true);
    expect(hostNames("localhost:80", "http://localhost:80")).toBe(true);
    expect(hostNames("[::1]", "http://[::1]:80")).toBe(true);
    expect(hostNames("clawtrate.example", PUBLIC)).toBe(true);
    expect(hostNames("clawtrate.example:443", PUBLIC)).toBe(true);
    expect(hostNames("localhost", "http://localhost:5310")).toBe(false);
    expect(hostNames("clawtrate.example:80", PUBLIC)).toBe(false);
    expect(hostNames(undefined, "http://localhost:80")).toBe(false);
  });

  it("finishes a sign-in that is under way while the host shuts down", async () => {
    const { base, secret } = await start(tempDir("clawtrate-private-"));
    const body = `secret=${secret}`;
    const answered = new Promise<number>((resolve, reject) => {
      const req = request(
        `${base}/auth`,
        {
          method: "POST",
          headers: { ...form, origin: base, "content-length": String(body.length) },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.write(body.slice(0, 10));
      // The host stops listening while the form is still arriving.
      setTimeout(() => {
        void hosts.pop()!.close();
        req.end(body.slice(10));
      }, 100);
    });
    expect(await answered).toBe(303);
  });
});

describe("web host listen choice", () => {
  const flags = {
    private: false,
    "rotate-access-secret": false,
    "no-access-token": false,
    "dev-gateway": false,
    "setup-look": false,
  };

  it("listens on loopback with the token off, unless an address is named", () => {
    const tokenOff = { ...flags, "no-access-token": true, "dev-gateway": true };
    expect(listenChoice(tokenOff)).toEqual({ host: "127.0.0.1", publicOrigin: null });
    expect(listenChoice({ ...tokenOff, host: "0.0.0.0" }).host).toBe("0.0.0.0");
    expect(listenChoice({ ...tokenOff, host: "203.0.113.20" }).host).toBe("203.0.113.20");
  });

  it("keeps the disposable mode: every interface, a token per start, no sign-in", async () => {
    expect(listenChoice(flags)).toEqual({ host: "0.0.0.0", publicOrigin: null });
    const { base } = await start(tempDir("clawtrate-token-"), { token: "a-token" });
    const denied = await page(base);
    expect(denied.status).toBe(401);
    expect(await denied.text()).not.toContain("<form");
    expect((await signIn(base, "a-token")).status).toBe(401);
    const link = await fetch(`${base}/?token=a-token`, { redirect: "manual" });
    expect(link.status).toBe(302);
    expect(link.headers.get("set-cookie")).toBe(
      `${ACCESS_COOKIE}=a-token; HttpOnly; SameSite=Strict; Path=/`,
    );
    // A browser that already holds the cookie still has the token taken out of its address bar.
    const reopened = await fetch(`${base}/?token=a-token`, {
      redirect: "manual",
      headers: { cookie: `${ACCESS_COOKIE}=a-token` },
    });
    expect(reopened.status).toBe(302);
    expect(reopened.headers.get("location")).toBe("/");
  });

  it("listens on loopback in private mode and refuses any other plain-HTTP bind", () => {
    const own = { ...flags, private: true };
    expect(listenChoice(own)).toEqual({ host: "127.0.0.1", publicOrigin: null });
    expect(listenChoice({ ...own, host: "::1" }).host).toBe("::1");
    for (const host of ["0.0.0.0", "203.0.113.20", "::", "localhost"]) {
      expect(() => listenChoice({ ...own, host })).toThrow(/loopback/);
    }
    expect(listenChoice({ ...own, "public-origin": PUBLIC })).toEqual({
      host: "127.0.0.1",
      publicOrigin: PUBLIC,
    });
    expect(() => listenChoice({ ...own, host: "0.0.0.0", "public-origin": PUBLIC })).toThrow(
      /loopback/,
    );
    for (const origin of ["http://clawtrate.example", `${PUBLIC}/`, `${PUBLIC}/app`, "nonsense"]) {
      expect(() => listenChoice({ ...own, "public-origin": origin })).toThrow(/https:\/\/host/);
    }
  });

  it("refuses private mode with the disposable flags, and its own flags without it", () => {
    const own = { ...flags, private: true };
    for (const flag of ["no-access-token", "dev-gateway", "setup-look"] as const) {
      expect(() => listenChoice({ ...own, [flag]: true })).toThrow(
        `--private cannot be used with --${flag}`,
      );
    }
    expect(() => listenChoice({ ...flags, "rotate-access-secret": true })).toThrow(
      /only allowed with --private/,
    );
    expect(() => listenChoice({ ...flags, "public-origin": PUBLIC })).toThrow(
      /only allowed with --private/,
    );
  });

  it("refuses private mode on Windows, where it cannot check that the secret is owner-only", () => {
    expect(() => listenChoice({ ...flags, private: true }, "win32")).toThrow(
      "--private is not available on Windows yet",
    );
    expect(listenChoice(flags, "win32")).toEqual({ host: "0.0.0.0", publicOrigin: null });
  });
});
