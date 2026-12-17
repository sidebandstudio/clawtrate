// The web host: serves the renderer to a browser and bridges it to a core client
// running in this Node process. The browser never holds the device key, the
// gateway token or the gateway socket; it only receives state and sends commands.

import {
  ACCESS_REFUSED_CLOSE_CODE,
  AttachmentTooLargeError,
  batchSnapshots,
  BRIDGE_PATCHES_PARAM,
  type HostInfo,
  type AttachmentReservation,
  MAX_BRIDGE_FRAME_BYTES,
  bridgeFrameLimit,
  MAX_IMAGE_FRAME_BYTES,
  MAX_VIEWER_PENDING_COMMANDS,
  type ClawtrateState,
  createBridgeSession,
  diffState,
  parseBridgeCommand,
  refusalFields,
  type BridgeServerMessage,
} from "@clawtrate/core";
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { EngineHostRuntime, HostRuntime } from "../host/runtime.ts";
import {
  createAttemptLimit,
  hostNames,
  MAX_AUTH_BODY_BYTES,
  type PrivateAccess,
  safeEqual,
  SESSION_MAX_AGE_S,
  signSession,
  verifySession,
} from "./access.ts";

/** Why this host refuses the commands of Connect a phone (F-506). */
export const NO_PHONE_CODES_HERE = "Connecting a phone is done in the desktop app.";
/** Why this host refuses a pasted setup code's commands (F-508). */
export const NO_SETUP_CODES_HERE = "A setup code is used in the desktop app.";
export const ACCESS_COOKIE = "clawtrate_access";
export const ATTACHMENTS_PATH = "/attachments";
/** Bridge sockets served at once. */
export const MAX_WEB_VIEWERS = 8;
/** Longest command id a viewer may use; it is echoed back in the result. */
export const MAX_COMMAND_ID_CHARS = 64;
/**
 * Viewers that may hold a written snapshot their socket has not yet accepted,
 * at once. Each holds at most one; the rest wait, keeping only a reference to
 * the newest state, never a copy.
 */
export const MAX_SNAPSHOTS_IN_FLIGHT = 2;
/** A viewer whose socket does not accept its snapshot within this is dropped. */
export const SNAPSHOT_DRAIN_TIMEOUT_MS = 30_000;
/**
 * Longest command result written to a viewer, in JSON characters. A longer
 * one is answered with an error instead, so a full value read on demand
 * (`readApprovalText`, `readHistoryItem`) that is longer stays unread.
 */
export const MAX_RESULT_CHARS = 262_144;
/** Room in a result frame for its envelope (type, the viewer's command id, ok); the value gets the rest. */
const RESULT_ENVELOPE_CHARS = 512;
/**
 * Results a viewer may leave unaccepted: written since its socket last had
 * nothing buffered. One more closes it. This is its command slots, so a
 * viewer that keeps its slots busy and never reads holds at most this many.
 */
export const MAX_UNACCEPTED_RESULTS = MAX_VIEWER_PENDING_COMMANDS;
/** How often a waiting snapshot, and a draining socket, are looked at again. */
const SNAPSHOT_RETRY_MS = 50;
/**
 * How long one upload may take from its headers to its last byte. Its room is
 * held meanwhile, so a body that never ends gives it back at this deadline
 * and is answered 408; nothing of it is kept.
 */
export const UPLOAD_DEADLINE_MS = 60_000;

type ViewerSocket = {
  readonly readyState: number;
  readonly OPEN: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  /** Drops the connection and what is buffered on it at once (`ws` has it; a close would wait to flush). */
  terminate?(): void;
};

/** The snapshots written to viewers' sockets and not yet accepted, shared by every viewer of one host. */
export type SnapshotGate = { holders: Set<object>; max: number };

export function createSnapshotGate(max = MAX_SNAPSHOTS_IN_FLIGHT): SnapshotGate {
  return { holders: new Set(), max };
}

/**
 * Sending to one viewer within a fixed bound. A snapshot is written only once
 * the socket has accepted the one before (`bufferedAmount` back to 0), and
 * only while fewer than `gate.max` viewers hold one unaccepted; until then
 * the viewer keeps a reference to the newest state, so no older snapshot is
 * held once a newer one exists. A socket that does not accept its snapshot
 * within `SNAPSHOT_DRAIN_TIMEOUT_MS` is dropped, with what it left buffered. A command result is at most
 * `MAX_RESULT_CHARS`, and a socket left with more than `MAX_UNACCEPTED_RESULTS`
 * of them unaccepted is dropped. Only a viewer that asked for them (`patches`)
 * gets an update as a patch against the last state written to it; any other
 * gets the whole state, as a viewer from before patches expects.
 */
export function createViewerChannel(
  ws: ViewerSocket,
  gate: SnapshotGate = createSnapshotGate(),
  view: (state: ClawtrateState) => ClawtrateState = (state) => state,
  drainTimeoutMs = SNAPSHOT_DRAIN_TIMEOUT_MS,
  patches = false,
) {
  const self = {};
  let latest: { state: ClawtrateState; hello: HostInfo | null } | null = null;
  let lastSent: ClawtrateState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writtenAt = 0;
  let stopped = false;
  let unacceptedResults = 0;
  /** A viewer that does not read is dropped with what it left buffered, not left to flush. */
  const tooSlow = () => {
    if (ws.terminate) ws.terminate();
    else ws.close(1013, "viewer too slow");
  };
  const write = (message: BridgeServerMessage) => {
    if (stopped || ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify(message));
  };
  const sendResult = (message: BridgeServerMessage) => {
    if (stopped || ws.readyState !== ws.OPEN || message.type !== "result") return;
    if (ws.bufferedAmount === 0) unacceptedResults = 0;
    if (unacceptedResults >= MAX_UNACCEPTED_RESULTS) {
      tooSlow();
      return;
    }
    let text = JSON.stringify(message);
    if (text.length > MAX_RESULT_CHARS) {
      text = JSON.stringify({
        type: "result",
        id: message.id,
        ok: false,
        error: "result too large",
      });
    }
    unacceptedResults += 1;
    ws.send(text);
  };
  const schedule = () => {
    if (!timer && !stopped) timer = setTimeout(flush, SNAPSHOT_RETRY_MS);
  };
  const flush = () => {
    timer = null;
    if (stopped || ws.readyState !== ws.OPEN) return;
    if (gate.holders.has(self)) {
      if (ws.bufferedAmount > 0) {
        if (Date.now() - writtenAt > drainTimeoutMs) {
          tooSlow();
          return;
        }
        schedule();
        return;
      }
      gate.holders.delete(self);
    }
    if (!latest) return;
    if (ws.bufferedAmount > 0 || gate.holders.size >= gate.max) {
      schedule();
      return;
    }
    const { state, hello } = latest;
    latest = null;
    const projected = view(state);
    let message: BridgeServerMessage;
    if (hello) {
      message = { type: "hello", info: hello, state: projected };
    } else if (patches && lastSent !== null) {
      const patch = diffState(lastSent, projected);
      if (patch === null) return;
      message = { type: "patch", patch };
    } else {
      message = { type: "state", state: projected };
    }
    if (patches) lastSent = projected;
    gate.holders.add(self);
    writtenAt = Date.now();
    write(message);
    schedule();
  };
  return {
    send: sendResult,
    sendHello(info: HostInfo, state: ClawtrateState) {
      latest = { state, hello: info };
      flush();
    },
    sendState(state: ClawtrateState) {
      // A hello not yet written carries the newest state instead.
      latest = { state, hello: latest?.hello ?? null };
      if (!timer) flush();
    },
    /** As `sendState`, without waiting out the retry: written now if the socket took the last. */
    sendStateNow(state: ClawtrateState) {
      latest = { state, hello: latest?.hello ?? null };
      if (timer) clearTimeout(timer);
      flush();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      latest = null;
      lastSent = null;
      gate.holders.delete(self);
    },
  };
}

/**
 * A viewer's snapshot: the shared state with only the tasks that viewer has
 * open, and of the Computer tab's panes only its own.
 */
export function viewerState(
  state: ClawtrateState,
  open: ReadonlySet<string>,
  viewer: string | null = null,
): ClawtrateState {
  const transcripts: ClawtrateState["transcripts"] = {};
  for (const key of open) {
    const transcript = state.transcripts[key];
    if (transcript) transcripts[key] = transcript;
  }
  const computer = state.computer;
  if (!computer) return { ...state, transcripts };
  const own = viewer ? computer.panes[viewer] : undefined;
  return {
    ...state,
    transcripts,
    computer: { ...computer, panes: own && viewer ? { [viewer]: own } : {} },
  };
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

export function createAccessToken(): string {
  return randomBytes(24).toString("base64url");
}

/** A cookie's value, or null when it is absent or not validly encoded. */
export function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(rest.join("="));
    } catch {
      return null; // a malformed escape is an invalid credential, not an error
    }
  }
  return null;
}

/**
 * Same-origin check for the bridge socket, so another site cannot drive the
 * host. A private host's `--public-origin` is its own too: the HTTPS proxy in
 * front of it may pass on its own `Host`.
 */
function sameOrigin(req: IncomingMessage, publicOrigin: string | null): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients send no Origin; they still need the token.
  if (origin === publicOrigin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * The origin policy for uploads, sign-in and sign-out, stricter than the
 * bridge's. A browser sends `Origin` with every POST, so one without it is
 * refused, and the origin must be exactly this plain-HTTP listener's own (same
 * scheme, host and port) or a private host's `--public-origin`. The host
 * terminates no TLS, so any other `https` origin is not its own.
 */
export function uploadOriginAllowed(
  req: IncomingMessage,
  publicOrigin: string | null = null,
): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin) return false;
  if (origin === publicOrigin) return true;
  if (!host) return false;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && url.host === host && url.origin === origin;
  } catch {
    return false;
  }
}

const SIGN_IN_HEADERS = {
  ...SECURITY_HEADERS,
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // The form's POST must carry its Origin; `no-referrer` would send `Origin: null`.
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function signInPage(problem: string | null): string {
  return (
    `<!doctype html><html lang="en"><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in · Clawtrate</title>` +
    `<style>body{font:15px/1.4 system-ui,sans-serif;background:#0b0e14;color:#e6ebe9;display:grid;place-items:center;min-height:100vh;margin:0;padding:0 16px;box-sizing:border-box}` +
    `form{width:100%;max-width:360px;display:grid;gap:12px}h1{font-size:20px;margin:0}p{margin:0;color:#a9b3b0}` +
    `input,button{font:inherit;border-radius:8px;padding:10px 12px;border:1px solid #2a313b}` +
    `input{background:#151a22;color:inherit}button{background:#e6ebe9;color:#0b0e14;cursor:pointer}` +
    `.problem{color:#f2a49b}</style>` +
    `<form method="post" action="/auth"><h1>Sign in</h1>` +
    `<p>Enter this host's access secret. It was printed when the host first started in private mode.</p>` +
    (problem ? `<p class="problem" role="alert">${problem}</p>` : "") +
    `<label for="secret">Access secret</label>` +
    `<input id="secret" name="secret" type="password" autocomplete="current-password" required autofocus>` +
    `<button type="submit">Sign in</button></form></html>`
  );
}

export type WebHostOptions = {
  runtime: HostRuntime | EngineHostRuntime;
  staticDir: string;
  host: string;
  port: number;
  /**
   * The startup token, private mode's secret, or null, which disables the
   * access check (only allowed against the development gateway).
   */
  accessToken: string | PrivateAccess | null;
  /** `UPLOAD_DEADLINE_MS` unless a test shortens it. */
  uploadDeadlineMs?: number;
  /** `SNAPSHOT_DRAIN_TIMEOUT_MS` unless a test shortens it. */
  snapshotDrainTimeoutMs?: number;
};

export function startWebHost(options: WebHostOptions) {
  const { runtime, accessToken } = options;
  const uploadDeadlineMs = options.uploadDeadlineMs ?? UPLOAD_DEADLINE_MS;
  const staticRoot = resolve(options.staticDir);

  const privateAccess = typeof accessToken === "object" ? accessToken : null;
  const publicOrigin = privateAccess?.publicOrigin ?? null;
  const attempts = createAttemptLimit();
  const secure = publicOrigin ? "; Secure" : "";
  // Set once listening: a closed listener has no address, and a sign-in may still be answered then.
  let cookieName = ACCESS_COOKIE;
  let ownOrigins: string[] = [];
  /**
   * A private host answers only to its own names: a page that rebinds its own name to this
   * address sends that name as `Host`, and the origin checks would take it as same-origin.
   * `localhost` is resolved by the browser itself, so no page can rebind it.
   */
  const hostAllowed = (req: IncomingMessage): boolean =>
    !privateAccess || ownOrigins.some((origin) => hostNames(req.headers.host, origin));

  /** Until when the request's cookie admits it, in milliseconds, or null when it admits nothing. */
  const admittedUntil = (req: IncomingMessage): number | null => {
    if (accessToken === null) return Infinity;
    const fromCookie = readCookie(req, cookieName);
    if (!fromCookie) return null;
    if (typeof accessToken !== "string") return verifySession(accessToken.secret, fromCookie);
    return safeEqual(fromCookie, accessToken) ? Infinity : null;
  };
  const cookieValid = (req: IncomingMessage) => admittedUntil(req) !== null;

  // A private host takes no token in the URL: its bare address is the bookmark.
  const tokenInUrl = (url: URL): boolean => {
    if (typeof accessToken !== "string") return false;
    const fromQuery = url.searchParams.get("token");
    return fromQuery !== null && safeEqual(fromQuery, accessToken);
  };
  // The token in the URL is looked at first, so the startup link always redirects to the clean URL.
  const authorized = (req: IncomingMessage, url: URL): "ok" | "redirect" | "denied" =>
    tokenInUrl(url) ? "redirect" : cookieValid(req) ? "ok" : "denied";

  const signIn = async (req: IncomingMessage, res: ServerResponse, secret: string) => {
    const answer = (status: number, problem: string, extra: Record<string, string> = {}) => {
      res.writeHead(status, { ...SIGN_IN_HEADERS, connection: "close", ...extra });
      res.end(signInPage(problem));
      req.resume();
    };
    if (req.method !== "POST") return answer(405, "Sign in with the form.", { allow: "POST" });
    if (!uploadOriginAllowed(req, publicOrigin))
      return answer(403, "Sign in from this host's own page.");
    // Counted before the body is read, so attempts in flight count too.
    if (!attempts.allow()) {
      return answer(429, "Too many attempts. Wait a minute, then try again.", {
        "retry-after": "60",
      });
    }
    const declared = Number(req.headers["content-length"]);
    if (!Number.isSafeInteger(declared) || declared > MAX_AUTH_BODY_BYTES) {
      return answer(413, "That was not a sign-in form.");
    }
    const chunks: Buffer[] = [];
    let received = 0;
    const complete = await new Promise<boolean>((resolveRead) => {
      req.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > declared) {
          req.destroy();
          resolveRead(false);
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolveRead(received === declared));
      req.on("close", () => resolveRead(false));
      req.on("error", () => resolveRead(false));
    });
    if (!complete) {
      if (!res.headersSent && !req.destroyed) answer(400, "That was not a sign-in form.");
      return;
    }
    const given = new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("secret")?.trim();
    if (!given || !safeEqual(given, secret)) return answer(401, "That secret is not right.");
    res.writeHead(303, {
      ...SECURITY_HEADERS,
      "cache-control": "no-store",
      "set-cookie": `${cookieName}=${signSession(secret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_S}${secure}`,
      location: "/",
    });
    res.end();
  };

  const signOut = (req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    if (req.method !== "POST") {
      res.writeHead(405, { ...SECURITY_HEADERS, allow: "POST" }).end();
      return;
    }
    if (!uploadOriginAllowed(req, publicOrigin)) {
      res.writeHead(403, SECURITY_HEADERS).end();
      return;
    }
    res.writeHead(204, {
      ...SECURITY_HEADERS,
      "cache-control": "no-store",
      "set-cookie": `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
    });
    res.end();
  };

  const serveStatic = async (res: ServerResponse, pathname: string) => {
    const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
    let file = resolve(staticRoot, relative);
    if (file !== staticRoot && !file.startsWith(staticRoot + sep)) {
      res.writeHead(404, SECURITY_HEADERS).end();
      return;
    }
    try {
      if (!(await stat(file)).isFile()) file = join(staticRoot, "index.html");
    } catch {
      file = join(staticRoot, "index.html");
    }
    const body = await readFile(file);
    const type = CONTENT_TYPES[extname(file)] ?? "application/octet-stream";
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": type,
      "cache-control": file.endsWith("index.html") ? "no-store" : "public, max-age=3600",
    });
    res.end(body);
  };

  const server = createServer((req, res) => {
    void (async () => {
      if (!hostAllowed(req)) {
        res.writeHead(421, { ...SECURITY_HEADERS, connection: "close" }).end();
        req.resume();
        return;
      }
      const url = new URL(req.url ?? "/", "http://placeholder");
      if (url.pathname === "/healthz") {
        res.writeHead(200, { ...SECURITY_HEADERS, "content-type": "text/plain" }).end("ok");
        return;
      }
      if (url.pathname === ATTACHMENTS_PATH) {
        // Only the cookie admits an upload; the access link's token only establishes the cookie.
        await receiveAttachment(
          req,
          res,
          url,
          cookieValid(req) && uploadOriginAllowed(req, publicOrigin),
        );
        return;
      }
      if (privateAccess && url.pathname === "/auth") {
        await signIn(req, res, privateAccess.secret);
        return;
      }
      if (privateAccess && url.pathname === "/logout") {
        signOut(req, res);
        return;
      }
      const access = authorized(req, url);
      if (access === "denied" && privateAccess) {
        res.writeHead(401, SIGN_IN_HEADERS).end(signInPage(null));
        return;
      }
      if (access === "denied") {
        res.writeHead(401, { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>Clawtrate</title>` +
            `<body style="font:14px system-ui;background:#0b0e14;color:#e6ebe9;display:grid;place-items:center;height:100vh;margin:0">` +
            `<p>This preview needs its access link. Open the URL the host printed when it started.</p>`,
        );
        return;
      }
      if (access === "redirect") {
        url.searchParams.delete("token");
        res.writeHead(302, {
          ...SECURITY_HEADERS,
          "set-cookie": `${ACCESS_COOKIE}=${encodeURIComponent(accessToken as string)}; HttpOnly; SameSite=Strict; Path=/`,
          location: `${url.pathname}${url.search}`,
        });
        res.end();
        return;
      }
      await serveStatic(res, url.pathname);
    })().catch((error: unknown) => {
      console.error(`[web-host] ${String(error)}`);
      if (!res.headersSent) res.writeHead(500, SECURITY_HEADERS);
      res.end();
    });
  });

  /**
   * `POST /attachments?name=<file name>&type=<mime type>` with the raw file as
   * the body. Needs the access cookie (a token in the URL is not accepted
   * here) and this listener's exact origin (`uploadOriginAllowed`). The
   * declared length is checked against the gateway's ceiling for that type
   * before any byte is read, the count is enforced while reading, and the
   * whole body must arrive within the upload deadline.
   */
  const receiveAttachment = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    allowed: boolean,
  ) => {
    const reply = (status: number, body: unknown, close = false) => {
      res.writeHead(status, {
        ...SECURITY_HEADERS,
        "content-type": "application/json",
        ...(close ? { connection: "close" } : {}),
      });
      res.end(JSON.stringify(body));
    };
    // Refused before the body is read: answer, then close rather than read a body that is not wanted.
    const refuse = (status: number, error: string) => {
      reply(status, { error }, true);
      req.resume();
    };
    if (!allowed) return refuse(401, "This preview needs its access link.");
    if (req.method !== "POST") return refuse(405, "Use POST.");
    const store = runtime.policy.attachments;
    if (!store) return refuse(503, "This host does not take files.");
    const declared = Number(req.headers["content-length"]);
    if (!req.headers["content-length"] || !Number.isSafeInteger(declared)) {
      return refuse(411, "A content length is required.");
    }
    const meta = { fileName: url.searchParams.get("name"), mimeType: url.searchParams.get("type") };
    // Room is held before any byte is read, so uploads at the same time cannot together exceed the bounds.
    let reservation: AttachmentReservation;
    try {
      reservation = store.reserve(meta, declared);
    } catch (error) {
      const status = error instanceof AttachmentTooLargeError ? 413 : 400;
      return refuse(status, error instanceof Error ? error.message : String(error));
    }
    let chunks: Buffer[] = [];
    let received = 0;
    let overflow = false;
    let late = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolveRead, rejectRead) => {
        deadline = setTimeout(() => {
          late = true;
          chunks = [];
          reservation.release();
          reply(408, { error: "The file did not arrive in time." }, true);
          req.destroy();
          resolveRead();
        }, uploadDeadlineMs);
        req.on("data", (chunk: Buffer) => {
          if (late) return;
          received += chunk.length;
          if (received > declared) {
            overflow = true;
            req.destroy();
            resolveRead();
            return;
          }
          chunks.push(chunk);
        });
        req.on("end", () => resolveRead());
        req.on("close", () => resolveRead());
        req.on("error", (error) => (overflow || late ? resolveRead() : rejectRead(error)));
      });
    } catch (error) {
      reservation.release();
      throw error;
    } finally {
      clearTimeout(deadline);
    }
    if (late) return;
    if (overflow || received !== declared) {
      reservation.release();
      if (!res.headersSent) reply(400, { error: "The body does not match its declared length." });
      return;
    }
    try {
      const data = Buffer.concat(chunks, received);
      reply(
        200,
        reservation.commit(() => data.toString("base64")),
      );
    } catch (error) {
      reservation.release();
      const status = error instanceof AttachmentTooLargeError ? 413 : 400;
      reply(status, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_IMAGE_FRAME_BYTES });
  const gate = createSnapshotGate();

  const refuseUpgrade = (
    socket: Duplex,
    status: "400 Bad Request" | "401 Unauthorized" | "421 Misdirected Request",
  ) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    // Everything about an unauthenticated upgrade is untrusted input: any
    // parsing failure is answered and the socket closed, never thrown.
    if (!hostAllowed(req)) {
      refuseUpgrade(socket, "421 Misdirected Request");
      return;
    }
    // The cookie is read once: a session that expires during the upgrade admits nothing, and
    // only the startup token's link admits without a cookie, never expiring.
    let until: number | null = null;
    let patches = false;
    try {
      const url = new URL(req.url ?? "/", "http://placeholder");
      patches = url.searchParams.get(BRIDGE_PATCHES_PARAM) === "1";
      // A private host takes a page without a session only to close it with 4401, so the page
      // reloads to sign in: a browser reports a refused upgrade as 1006 and would retry for ever.
      if (url.pathname === "/bridge" && sameOrigin(req, publicOrigin))
        until = admittedUntil(req) ?? (tokenInUrl(url) ? Infinity : privateAccess ? 0 : null);
    } catch {
      refuseUpgrade(socket, "400 Bad Request");
      return;
    }
    if (until === null) {
      refuseUpgrade(socket, "401 Unauthorized");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) =>
      sockets.emit("connection", ws, until, patches),
    );
  });

  /** The sockets admitted as viewers: one accepted only to be closed takes no viewer's place. */
  let viewers = 0;
  /** Closes a socket that is no viewer. What it still sends must not take the host down. */
  const turnAway = (ws: WebSocket, code: number, reason: string) => {
    ws.on("error", () => ws.terminate());
    ws.close(code, reason);
  };

  sockets.on("connection", (ws: WebSocket, until: number, patches: boolean) => {
    // A session that ended, or expired since it was checked, gets nothing of the host's state.
    if (Date.now() >= until) {
      turnAway(ws, ACCESS_REFUSED_CLOSE_CODE, "session expired");
      return;
    }
    if (viewers >= MAX_WEB_VIEWERS) {
      turnAway(ws, 1013, "too many viewers");
      return;
    }
    viewers += 1;
    ws.once("close", () => (viewers -= 1));
    // Each tab is its own viewer: its open transcripts are released when it goes away.
    // A whole value this channel cannot carry is not given, so it is never recorded as read.
    const policy = { ...runtime.policy, maxResultChars: MAX_RESULT_CHARS - RESULT_ENVELOPE_CHARS };
    const session =
      "session" in runtime ? runtime.session(policy) : createBridgeSession(runtime.client, policy);
    // Its snapshots carry only the tasks it has open; they go out through the host's snapshot gate.
    const channel = createViewerChannel(
      ws,
      gate,
      (state) => viewerState(state, session.openTasks(), session.computerViewer()),
      options.snapshotDrainTimeoutMs ?? SNAPSHOT_DRAIN_TIMEOUT_MS,
      patches,
    );
    channel.sendHello(runtime.info, runtime.client.state);
    const stop = batchSnapshots(runtime.client.store.subscribe, (state) => {
      if (Date.now() < until) channel.sendState(state);
    });
    // A private session admits its socket only until the session expires.
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const watchExpiry = () => {
      const left = until - Date.now();
      if (left <= 0) return ws.close(ACCESS_REFUSED_CLOSE_CODE, "session expired");
      // setTimeout fires at once past 2^31 - 1 ms, which is shorter than a session.
      expiry = setTimeout(watchExpiry, Math.min(left, 2 ** 31 - 1));
    };
    if (Number.isFinite(until)) watchExpiry();
    let ended = false;
    /**
     * Release everything this viewer held. Each step runs even if another
     * throws, and a failure is logged, never thrown: the socket's close or
     * error callback must not take the host down.
     */
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(expiry);
      for (const [name, step] of [
        ["snapshots", stop],
        ["channel", () => channel.stop()],
        ["session", () => session.dispose()],
      ] as const) {
        try {
          step();
        } catch (error) {
          console.error(`[web-host] releasing a viewer's ${name} failed: ${String(error)}`);
        }
      }
    };
    ws.on("message", (data) => {
      // Between the deadline and the socket's close, a command is not run.
      if (Date.now() >= until) return;
      let id = "";
      const text = String(data);
      try {
        const message = JSON.parse(text) as {
          type?: unknown;
          id?: unknown;
          command?: unknown;
        };
        if (
          message.type !== "command" ||
          typeof message.id !== "string" ||
          message.id.length > MAX_COMMAND_ID_CHARS
        ) {
          throw new Error("invalid message");
        }
        id = message.id;
        const command = parseBridgeCommand(message.command);
        if (Buffer.byteLength(text) > bridgeFrameLimit(command))
          throw new Error("command too large");
        // Connect a phone (F-506) needs the desktop's own dialog: a browser neither makes a code
        // nor follows one nor removes the device it let in.
        if (
          command.type === "makePhoneCode" ||
          command.type === "readPhoneCodeUse" ||
          command.type === "removePhoneCodeDevice"
        )
          throw new Error(NO_PHONE_CODES_HERE);
        // A pasted setup code (F-508) is read and held only by the desktop's own host.
        if (
          command.type === "setupReadCode" ||
          command.type === "setupConnectCode" ||
          command.type === "setupCancelCode"
        )
          throw new Error(NO_SETUP_CODES_HERE);
        const applied = session.apply(command);
        // A send's message is in the state once its handler has begun, a microtask on: it goes
        // now, before the engine takes the send up. An engine in this process holds the snapshot's
        // timers while it works, past a second on a busy machine (#2994).
        if (command.type === "sendMessage")
          queueMicrotask(() => channel.sendStateNow(runtime.client.state));
        applied.then(
          (value) => {
            // Opening a task the host already follows changes no state, so no snapshot would
            // carry it: this viewer gets its transcript now, whatever else happens.
            if (command.type === "openSession") channel.sendState(runtime.client.state);
            channel.send(
              value === undefined
                ? { type: "result", id, ok: true }
                : { type: "result", id, ok: true, value },
            );
          },
          (error: unknown) =>
            channel.send({
              type: "result",
              id,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              // The one task a refusal is for, and why, when it names one (a thread it can't link).
              ...refusalFields(error),
            }),
        );
      } catch (error) {
        if (Buffer.byteLength(text) > MAX_BRIDGE_FRAME_BYTES) {
          ws.close(1009);
          return;
        }
        channel.send({
          type: "result",
          id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
    // An oversized or malformed frame surfaces here; the viewer goes, the host stays.
    ws.on("error", () => {
      try {
        end();
      } finally {
        ws.terminate();
      }
    });
    ws.on("close", end);
  });

  server.once("listening", () => {
    const port = (server.address() as AddressInfo).port;
    const own = options.host.includes(":") ? `[${options.host}]` : options.host;
    ownOrigins = [`http://${own}:${port}`, `http://localhost:${port}`];
    if (publicOrigin) ownOrigins.push(publicOrigin);
    // Browsers scope a cookie by host name, not port, so two hosts on one loopback address would
    // replace each other's. The name carries the port the browser sees: a public origin's stays
    // the same when the port behind it changes.
    const seen = publicOrigin ? new URL(publicOrigin).port || "443" : port;
    if (privateAccess) cookieName = `${ACCESS_COOKIE}_${seen}`;
  });
  /**
   * The connections nothing has been asked on yet: a browser's spares among them. This host serves
   * no TLS itself: with TLS, `connection` would give the raw socket and `req.socket` the TLS one.
   */
  const unasked = new Set<Duplex>();
  server.on("connection", (socket) => {
    unasked.add(socket);
    socket.once("close", () => unasked.delete(socket));
  });
  server.on("request", (req) => unasked.delete(req.socket));
  server.on("upgrade", (req) => unasked.delete(req.socket));
  server.listen(options.port, options.host);
  return {
    server,
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const client of sockets.clients) client.terminate();
        sockets.close();
        server.close(() => resolveClose());
        // A connection a browser opened and never sent a request on would keep the close waiting
        // for as long as the browser keeps it: it goes. One with a request under way finishes it.
        for (const socket of unasked) socket.destroy();
      }),
  };
}
