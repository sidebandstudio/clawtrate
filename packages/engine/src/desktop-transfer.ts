// One bounded GET: an overall deadline and an idle deadline, and a refusal
// typed by its cause. No redirect is followed unless the caller passes a
// `follow` rule, and then at most one. The caller has already checked the
// address and decides which origins are permitted.

import { once } from "node:events";
import { get as httpGet, request as httpRequest, type IncomingMessage } from "node:http";
import { get as httpsGet, request as httpsRequest } from "node:https";
import { connect, isIP, type LookupFunction, type Socket } from "node:net";
import { getCACertificates, rootCertificates, TLSSocket } from "node:tls";

export const MAX_FEED_BYTES = 64 * 1024;
export const FEED_TIMEOUT_MS = 15_000;
export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
export const IDLE_TIMEOUT_MS = 60_000;
/** How long a proxy may take to open a tunnel while the system names another way after it. */
export const NEXT_PROXY_MS = 4_000;

export type FetchCause =
  | "unreachable"
  | "timed-out"
  | "http-status"
  | "redirect-refused"
  | "too-large"
  /** Only through a proxy. It asked for a sign-in; it answered with anything else but a tunnel. */
  | "proxy-sign-in"
  | "proxy-refused"
  /** Nothing answered at the proxy's address, or not in time. */
  | "proxy-unreachable"
  /** A kind of proxy other than HTTP and HTTPS, as SOCKS. */
  | "proxy-unsupported"
  /**
   * The certificate of the server, or of the proxy itself, didn't pass, where the system names a
   * proxy. Also on the direct way it names after one.
   */
  | "certificate-refused";

export class FetchRefused extends Error {
  readonly reason: FetchCause;
  readonly status: number | undefined;
  constructor(reason: FetchCause, status?: number) {
    super(status === undefined ? reason : `${reason} ${status}`);
    this.reason = reason;
    this.status = status;
  }
}

/**
 * The life of one transfer: its abort signal, the cause it was stopped for,
 * and the two deadlines. `touch` restarts the idle one; `done` clears both.
 */
export class Transfer {
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private stoppedFor: FetchCause | undefined;
  private readonly overall: ReturnType<typeof setTimeout>;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly idleMs: number;

  constructor(timeoutMs: number, idleMs: number) {
    this.signal = this.controller.signal;
    this.idleMs = idleMs;
    this.overall = setTimeout(() => this.stop("timed-out"), timeoutMs);
    this.overall.unref?.();
    this.touch();
  }

  recordCause(cause: FetchCause): void {
    this.stoppedFor ??= cause;
  }

  stop(cause: FetchCause): void {
    this.recordCause(cause);
    this.done();
    this.controller.abort();
  }

  /** Why the transfer was stopped, or `fallback` when it failed by itself. */
  cause(fallback: FetchCause = "unreachable"): FetchCause {
    return this.stoppedFor ?? fallback;
  }

  touch(): void {
    if (this.signal.aborted) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop("timed-out"), this.idleMs);
    this.idle.unref?.();
  }

  done(): void {
    clearTimeout(this.overall);
    clearTimeout(this.idle);
  }
}

/**
 * The certificate authorities a request trusts. `bundled` is Node's own list only. `system` adds
 * the operating system's store, and is only for a request whose answer the caller checks against
 * a signature. docs/decisions.md, "Updates and release signing", has the reasons.
 */
export type Trust = "bundled" | "system";

/** The authorities `trust` names, read when a request starts. */
export function authorities(trust: Trust): string[] {
  return trust === "system"
    ? [...rootCertificates, ...getCACertificates("system")]
    : [...rootCertificates];
}

/**
 * The way the system names for an address, in the words of `resolveProxy` in Electron and of a
 * setup script: `DIRECT`, or `PROXY host:port; HTTPS host:port; DIRECT`, the first one first.
 */
export type FindProxy = (url: URL) => Promise<string>;

/**
 * A connection to `target` that `proxy` opened, before any TLS on it. The proxy learns the server's
 * name and port and nothing else. It is given no sign-in.
 */
async function tunnel(
  target: URL,
  proxy: URL,
  transfer: Transfer,
  limitMs: number | undefined,
  ca: string[],
  lookup: LookupFunction | undefined,
): Promise<Socket> {
  const to = `${target.hostname}:${target.port || 443}`;
  const secure = proxy.protocol === "https:";
  const host = proxy.hostname.replace(/^\[|\]$/g, "");
  const port = Number(proxy.port) || (secure ? 443 : 80);
  const signal =
    limitMs === undefined
      ? transfer.signal
      : AbortSignal.any([transfer.signal, AbortSignal.timeout(limitMs)]);
  // The connection below the proxy's own TLS. It counts every byte the proxy sent, the handshake
  // too, where the TLS socket counts only what it could read.
  const below = secure ? connect({ host, port, ...(lookup && { lookup }) }) : undefined;
  const refusal = (socket?: Socket | null): FetchRefused => {
    if (certificateRefused(socket)) return new FetchRefused("certificate-refused");
    const cause = transfer.cause("proxy-unreachable");
    if (cause !== "proxy-unreachable" && cause !== "timed-out") return new FetchRefused(cause);
    // Anything the proxy sent is an answer, also one that breaks off or can't be read. Without a
    // byte, our own limit ran out or there was no connection: the proxy is what didn't answer.
    const answered = ((below ?? socket)?.bytesRead ?? 0) > 0;
    return new FetchRefused(answered ? "proxy-refused" : "proxy-unreachable");
  };
  // TLS waits until it stands. A name can have several addresses, and Node changes the connection's
  // handle for each one it tries: TLS that already holds the first one crashes the whole process.
  if (below)
    try {
      await once(below, "connect", { signal });
    } catch {
      below.destroy();
      throw refusal();
    }
  return new Promise((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)({
      host,
      port,
      ...(lookup && { lookup }),
      method: "CONNECT",
      path: to,
      headers: { host: to },
      agent: false,
      signal,
      // Its certificate is for its own name, where Node would go by the Host header. An address isn't
      // sent as a name, and is then what the certificate is held to.
      ...(below && {
        socket: below,
        servername: isIP(host) ? "" : host,
        rejectUnauthorized: true,
        ca,
      }),
    });
    request.on("connect", ({ statusCode }, socket, early) => {
      // A server says nothing before the client does, so early bytes are the proxy's own page.
      if (statusCode === 200 && early.length === 0) return resolve(socket);
      socket.destroy();
      reject(new FetchRefused(statusCode === 407 ? "proxy-sign-in" : "proxy-refused"));
    });
    request.on("error", () => reject(refusal(request.socket)));
    request.end();
  });
}

/** Whether `socket` was closed because the certificate it was shown didn't pass. */
const certificateRefused = (socket: Socket | null | undefined): boolean =>
  socket instanceof TLSSocket && Boolean(socket.authorizationError);

/**
 * The tunnel to `target` by the first way that answers, or none for a direct connection. A proxy
 * that sends anything but a tunnel ends it, and one reached over TLS also when it sent no more than
 * its part of the handshake. Another way is only for one that can't be reached or never sends a
 * byte, or that the app can't use or read. `proxied`: the system named a proxy, also when the
 * direct way after it is the one taken.
 */
async function throughProxy(
  target: URL,
  transfer: Transfer,
  findProxy: FindProxy,
  ca: string[],
  lookup: LookupFunction | undefined,
): Promise<{ socket?: Socket; proxied: boolean }> {
  const { signal } = transfer;
  const stopped = new Promise<never>((_, reject) => {
    const stop = () => reject(new FetchRefused(transfer.cause()));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  // Without an answer from the system the connection is direct, as it is with no proxy set.
  const said = await Promise.race([findProxy(target).catch(() => "DIRECT"), stopped]);
  const ways = said.split(";").flatMap((way) => way.trim() || []);
  let refused: FetchRefused | undefined;
  for (const [at, way] of ways.entries()) {
    const [kind = "", address = ""] = way.split(/\s+/);
    if (kind === "DIRECT") return { proxied: at > 0 };
    const proxy = URL.parse(`${kind === "HTTPS" ? "https" : "http"}://${address}`);
    if ((kind !== "PROXY" && kind !== "HTTPS") || !proxy) {
      refused = new FetchRefused("proxy-unsupported");
      continue;
    }
    const limit = at < ways.length - 1 ? NEXT_PROXY_MS : undefined;
    try {
      return { socket: await tunnel(target, proxy, transfer, limit, ca, lookup), proxied: true };
    } catch (error) {
      refused = error as FetchRefused;
      if (signal.aborted || refused.reason !== "proxy-unreachable") break;
    }
  }
  if (refused) throw refused;
  return { proxied: false };
}

/** Statuses that carry a `Location` to follow. 304 and 300 are not redirects to a file. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Opens `url` and resolves with a 200 response whose declared length, if any,
 * is at most `maxBytes`. Every other answer is refused, a redirect included,
 * except one redirect that `follow` turns into an address. That address gets
 * the same request and no further redirect.
 *
 * With `findProxy`, each https address goes the way the system names for it, asked anew each time.
 * TLS runs from here to the server inside the proxy's tunnel, so every check here is the same.
 * `lookup`: how a name is looked up, for an app whose quit may not wait for Node's own way.
 */
export function open(
  url: URL,
  transfer: Transfer,
  maxBytes: number,
  userAgent: string,
  follow?: (location: string | undefined) => URL | null,
  trust: Trust = "bundled",
  findProxy?: FindProxy,
  lookup?: LookupFunction,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const options = {
      signal: transfer.signal,
      agent: false,
      ...(lookup && { lookup }),
      headers: { accept: "*/*", "accept-encoding": "identity", "user-agent": userAgent },
    };
    // Only the request now in flight can fail the open: the redirect's own
    // connection is closed when its replacement starts.
    let current = 0;
    const get = (target: URL, redirect: typeof follow) => {
      const attempt = ++current;
      const onResponse = (response: IncomingMessage) => {
        transfer.touch();
        const status = response.statusCode ?? 0;
        const refuse = (cause: FetchCause, code?: number) => {
          response.destroy();
          reject(new FetchRefused(cause, code));
        };
        if (status >= 300 && status < 400) {
          const next =
            redirect && REDIRECTS.has(status) ? redirect(response.headers.location) : null;
          if (!next) return refuse("redirect-refused", status);
          response.destroy();
          return get(next, undefined);
        }
        if (status !== 200) return refuse("http-status", status);
        const declared = Number(response.headers["content-length"] ?? NaN);
        if (Number.isFinite(declared) && declared > maxBytes) return refuse("too-large");
        resolve(response);
      };
      // The certificate is always verified, against the authorities `trust`
      // names only: NODE_TLS_REJECT_UNAUTHORIZED=0 cannot turn the check off,
      // and NODE_EXTRA_CA_CERTS adds nothing. The system's store counts only
      // when `trust` is `system`.
      const ca = target.protocol === "https:" ? authorities(trust) : [];
      const send = ({ socket, proxied }: { socket?: Socket; proxied: boolean }) => {
        const request =
          target.protocol === "https:"
            ? httpsGet(
                target,
                { ...options, rejectUnauthorized: true, ca, ...(socket && { socket }) },
                onResponse,
              )
            : httpGet(target, options, onResponse);
        request.on("error", () => {
          if (attempt !== current) return;
          const refused = proxied && certificateRefused(request.socket);
          reject(new FetchRefused(transfer.cause(refused ? "certificate-refused" : undefined)));
        });
      };
      if (!findProxy || target.protocol !== "https:") return send({ proxied: false });
      throughProxy(target, transfer, findProxy, ca, lookup).then(send, reject);
    };
    get(url, follow);
  });
}

/** Reads a whole response of at most `maxBytes`. */
export function readAll(
  response: IncomingMessage,
  transfer: Transfer,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const body = Buffer.alloc(maxBytes);
    let length = 0;
    response.on("data", (chunk: Buffer) => {
      transfer.touch();
      if (length + chunk.length > maxBytes) {
        // Settled here: an `end` already queued must not resolve a cut body.
        transfer.stop("too-large");
        reject(new FetchRefused("too-large"));
        return;
      }
      chunk.copy(body, length);
      length += chunk.length;
    });
    response.on("end", () => {
      if (response.complete) resolve(body.subarray(0, length));
      else reject(new FetchRefused(transfer.cause()));
    });
    response.on("error", () => reject(new FetchRefused(transfer.cause())));
    // A complete HTTP message can still have unread bytes when cancellation
    // closes the stream. Only "end" settles a successful read.
    response.on("close", () => {
      if (!response.readableEnded) reject(new FetchRefused(transfer.cause()));
    });
  });
}
