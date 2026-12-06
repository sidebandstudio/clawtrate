import { fromBase64, sha256Hex, toBase64, utf8Bytes } from "./bytes.ts";
import { SETUP_PAIRING_APPEARED, type ClawtrateClient } from "./client.ts";
import { loopbackHost } from "./gateway-url.ts";
import type { WebSocketFactory } from "./host.ts";
import type { ConnectionState } from "./types.ts";

export type SetupCodeProblem =
  | "invalid"
  | "expired"
  | "cleartext"
  | "unsafe-address"
  /** The code says it gives full access (`access: "full"`): Clawtrate takes only a limited one. */
  | "full-access";

export type SetupCodeOutcome =
  | { kind: "waiting"; url: string; deviceCode: string | null }
  | { kind: "paired"; url: string }
  | {
      kind:
        | SetupCodeProblem
        | "cancelled"
        | "pairing-ended"
        | "pairing-appeared"
        | "code-refused"
        | "unreachable"
        | "too-old"
        | "failed";
    };

/**
 * Reserves a credential's digest before any socket. `url` is the one address the attempt dials,
 * as the code spells it (`SetupCode.urls`), or null when it may try several.
 */
export type SetupCodeClaim = (
  digest: string,
  expiresAtMs: number,
  url: string | null,
) => Promise<boolean>;

export type SetupCodeOpenOptions = {
  /** Validates TLS for the given name and never follows a redirect. Required on every attempt. */
  createSocket: WebSocketFactory;
  /**
   * Whether the attempt may still go on (the page that asked is still there): asked with no wait
   * before each socket, the frame that carries the code and the point of no return, just before
   * the pairing's first write. A no ends the attempt as `cancelled`, with nothing more sent and
   * nothing stored. Past that point it is no longer asked: the pairing is saved as any pairing is.
   */
  allowed?: () => boolean;
  /**
   * An address the person confirmed, drawn from this code: the only one dialled. Omit to try its
   * addresses in order.
   */
  url?: string;
  /** Optionally reserve the credential's digest across screens before any socket. */
  claim?: SetupCodeClaim;
  /**
   * Called with the claimed digest when the attempt ended cancelled or unreachable at its one
   * confirmed address: the gateway refused nothing, so this device may send the same code to that
   * address again, and to no other. The host keeps the address it claimed with. The gateway binds
   * a code to the first device that sends it and accepts that device's retries until its hello or
   * the code's expiry (docs/research/setup-flow.md §3).
   */
  release?: (digest: string) => void;
  onWaiting?: (outcome: Extract<SetupCodeOutcome, { kind: "waiting" }>) => void;
  now?: () => number;
};

export type SetupCodeAttempt = {
  result: Promise<Exclude<SetupCodeOutcome, { kind: "waiting" }>>;
  /**
   * Ends the attempt, if it hasn't reached its point of no return: true when it was cancelled,
   * false when the gateway's grant is already being saved (it then ends paired, as any pairing).
   */
  cancel(): Promise<boolean>;
};

export type SetupCodeParseResult = { kind: "ready"; code: SetupCode } | { kind: SetupCodeProblem };

/**
 * The token lives in a private slot. It cannot enter a view, a snapshot or a JSON value. An
 * attempt given a confirmed address dials that one only; `url` is the first of `urls`.
 */
class ParsedSetupCode {
  #token: string | null;
  readonly url: string;
  readonly urls: readonly string[];
  readonly expiresAtMs: number;
  readonly access: "limited" | "unknown";

  constructor(
    urls: readonly string[],
    expiresAtMs: number,
    access: "limited" | "unknown",
    token: string,
  ) {
    this.#token = token;
    this.url = urls[0]!;
    this.urls = Object.freeze([...urls]);
    this.expiresAtMs = expiresAtMs;
    this.access = access;
    Object.freeze(this);
  }

  discard(): void {
    this.#token = null;
  }

  open(client: ClawtrateClient, options: SetupCodeOpenOptions): SetupCodeAttempt {
    const token = this.#token;
    this.discard();
    return openParsedCode(client, this, token, options);
  }
}

export type SetupCode = ParsedSetupCode;

const MAX_CODE_CHARS = 8192;
const MAX_CODE_URLS = 8;
const MAX_CODE_LIFETIME_MS = 600_000;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decode(encoded: string): Record<string, unknown> | null {
  if (!BASE64URL.test(encoded) || encoded.length % 4 === 1) return null;
  const standard = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = fromBase64(standard.padEnd(Math.ceil(standard.length / 4) * 4, "="));
  if (!bytes || toBase64(bytes).replace(/=+$/, "") !== standard) return null;
  // decodeURIComponent rejects malformed UTF-8, including a truncated sequence.
  const escaped = Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
  return object(JSON.parse(decodeURIComponent(escaped)));
}

function route(raw: unknown): URL | null {
  // Check the original spelling too, since URL would normalize empty credentials and dot paths.
  if (typeof raw !== "string" || !/^wss?:\/\/[^\s/@?#\\]+\/?$/iu.test(raw)) return null;
  const url = new URL(raw);
  return url.hostname && !loopbackHost(url.hostname) ? url : null;
}

/**
 * A bare OpenClaw code has an unknown ceiling. A share can preserve the gateway's
 * access declaration with a JSON object containing setupCode and access. An explicit
 * declaration other than limited is refused before a socket is opened: `full-access` for the
 * gateway's own word for a code that isn't limited (`"full"`), `invalid` for any other.
 */
export function parseSetupCode(value: string, now = Date.now()): SetupCodeParseResult {
  if (value.length > MAX_CODE_CHARS) return { kind: "invalid" };
  try {
    const text = value.trim();
    const envelope = text.startsWith("{") ? object(JSON.parse(text)) : null;
    const raw = envelope ? envelope.setupCode : text;
    if (typeof raw !== "string") return { kind: "invalid" };
    const payload = decode(raw.replace(/^oc-pair:\/\//i, ""));
    if (!payload) return { kind: "invalid" };
    const { bootstrapToken, expiresAtMs, url, urls, tlsFingerprint } = payload;
    if (
      typeof bootstrapToken !== "string" ||
      !/^[A-Za-z0-9_-]{32,128}$/u.test(bootstrapToken) ||
      typeof expiresAtMs !== "number" ||
      !Number.isSafeInteger(expiresAtMs) ||
      expiresAtMs <= 0 ||
      expiresAtMs > now + MAX_CODE_LIFETIME_MS ||
      (urls !== undefined &&
        (!Array.isArray(urls) || urls.length === 0 || urls.length > MAX_CODE_URLS))
    ) {
      return { kind: "invalid" };
    }
    const declared = [
      ...(envelope && "access" in envelope ? [envelope.access] : []),
      ...("access" in payload ? [payload.access] : []),
    ];
    if (declared.some((access) => access !== "limited")) {
      return declared.every((access) => access === "full" || access === "limited")
        ? { kind: "full-access" }
        : { kind: "invalid" };
    }
    const access =
      envelope?.access === "limited" || payload.access === "limited" ? "limited" : "unknown";
    if (expiresAtMs <= now) return { kind: "expired" };
    // This interface uses platform TLS validation. A supplied pin needs a pin-aware route.
    if (tlsFingerprint !== undefined) return { kind: "unsafe-address" };
    const routes: string[] = [];
    for (const rawUrl of [url, ...(Array.isArray(urls) ? urls : [])]) {
      const address = route(rawUrl);
      if (!address) return { kind: "unsafe-address" };
      if (address.protocol === "ws:") return { kind: "cleartext" };
      const normalized = address.toString().replace(/\/$/, "");
      // An address displayed to the person must not repeat the code's credential.
      if (normalized.toLowerCase().includes(bootstrapToken.toLowerCase()))
        return { kind: "unsafe-address" };
      if (!routes.includes(normalized)) routes.push(normalized);
    }
    if (routes.length > MAX_CODE_URLS) return { kind: "invalid" };
    return {
      kind: "ready",
      code: new ParsedSetupCode(routes, expiresAtMs, access, bootstrapToken),
    };
  } catch {
    return { kind: "invalid" };
  }
}

export function openSetupCode(
  client: ClawtrateClient,
  code: SetupCode,
  options: SetupCodeOpenOptions,
): SetupCodeAttempt {
  return code.open(client, options);
}

type Finished = Awaited<SetupCodeAttempt["result"]>;

function failure(error: ConnectionState["error"]): Finished {
  switch (error?.code) {
    case SETUP_PAIRING_APPEARED:
      return { kind: "pairing-appeared" };
    case "UNREACHABLE":
    case "SETUP_ENDPOINT_CHANGED":
      return { kind: "unreachable" };
    case "PAIRING_ENDED":
      // This gateway gives no separate answer for rejection and a vanished request.
      return { kind: "pairing-ended" };
    case "AUTH_BOOTSTRAP_TOKEN_INVALID":
      // Invalid, expired, revoked and used all have the same gateway response.
      return { kind: "code-refused" };
    case "PROTOCOL_MISMATCH":
      return error.protocol?.gateway !== null &&
        error.protocol?.gateway !== undefined &&
        error.protocol.gateway < error.protocol.client
        ? { kind: "too-old" }
        : { kind: "failed" };
    default:
      return { kind: "failed" };
  }
}

function openParsedCode(
  client: ClawtrateClient,
  code: SetupCode,
  token: string | null,
  {
    createSocket,
    allowed,
    url: confirmed,
    claim,
    release,
    onWaiting,
    now = Date.now,
  }: SetupCodeOpenOptions,
): SetupCodeAttempt {
  const controller = new AbortController();
  const { signal } = controller;
  let sent = false;
  const external = {
    signal,
    onCredential: () => {
      sent = true;
    },
    committed: false,
    // Set by the client at the attempt's point of no return, just before its first write.
    committing: false,
    // Called by the client when the writes begun there have ended, saved or failed.
    onSettled: () => {},
    // Ends the attempt: the client calls this when the person leaves it by any way (Disconnect
    // included) or, with `allowed`, at the frame that carries the code or its point of no return
    // when it says no. Past that point it does nothing: the pairing is saved, as any pairing is.
    stop: () => {
      if (!external.committing && !external.committed) controller.abort();
    },
    ...(allowed ? { allowed } : {}),
  };
  let expired = false;
  let finished = false;
  let claimed: string | null = null;
  const terminal = (): Finished => ({ kind: expired ? "expired" : "cancelled" });
  const cancel = async () => {
    if (external.committed || external.committing) return false;
    controller.abort();
    await client.cancelExternalSetupCode(signal);
    return true;
  };

  async function wait(url: string): Promise<Finished> {
    return new Promise((resolve) => {
      let pairing: string | null | undefined;
      let ended = false;
      const done = (outcome: Finished) => {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", abort);
        unsubscribe();
        resolve(outcome);
      };
      const abort = () => done(terminal());
      const inspect = () => {
        const connection = client.state.connection;
        // Past the point of no return the attempt ends as its writes do: saved is paired, whatever
        // ended the connection or the page since; a failed write ends below, as any failure.
        if (external.committed) {
          // Saved: it ends paired once connected, or at once if it no longer owns the connection.
          if (
            connection.status === "connected" ||
            signal.aborted ||
            !client.ownsExternalSetupCode(signal)
          )
            return done({ kind: "paired", url });
          return;
        }
        if (external.committing) return;
        if (signal.aborted || !client.ownsExternalSetupCode(signal)) return done(terminal());
        if (connection.status === "connected") return done({ kind: "paired", url });
        if (connection.status === "error")
          return done(now() >= code.expiresAtMs ? { kind: "expired" } : failure(connection.error));
        if (connection.status === "pairing" && connection.pairing?.code !== pairing) {
          pairing = connection.pairing?.code ?? null;
          try {
            onWaiting?.({ kind: "waiting", url, deviceCode: pairing });
          } catch {
            // The observer does not own the pairing or its credential.
          }
        }
      };
      const unsubscribe = client.store.subscribe(inspect);
      external.onSettled = inspect;
      signal.addEventListener("abort", abort, { once: true });
      inspect();
    });
  }

  async function run(): Promise<Finished> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      if (!token || (confirmed !== undefined && !code.urls.includes(confirmed)))
        return { kind: "invalid" };
      if (code.expiresAtMs <= now()) return { kind: "expired" };
      const digest = sha256Hex(utf8Bytes(token));
      if (claim && !(await claim(digest, code.expiresAtMs, confirmed ?? null)))
        return { kind: "code-refused" };
      claimed = digest;
      timer = setTimeout(
        () => {
          if (external.committed || external.committing) return;
          expired = true;
          void cancel().catch(() => {});
        },
        Math.max(0, code.expiresAtMs - now()),
      );
      // The address confirmed is the only one dialled, its retries included.
      for (const url of confirmed === undefined ? code.urls : [confirmed]) {
        if (signal.aborted) return terminal();
        if (now() >= code.expiresAtMs) return { kind: "expired" };
        if (allowed && !allowed()) {
          controller.abort();
          return terminal();
        }
        await client.connectWithSetupCode(
          { url, bootstrapToken: token, expiresAtMs: code.expiresAtMs },
          { createSocket },
          external,
        );
        const outcome = await wait(url);
        if (outcome.kind === "cancelled" || (expired && outcome.kind === "expired")) {
          // The socket can go away while a storage write is out. Wait for its queue to settle.
          await client.cancelExternalSetupCode(signal);
          return outcome;
        }
        // A second address may belong to a different gateway. Once a frame could have
        // carried the credential, keep this address alone, even if it stopped answering.
        if (outcome.kind !== "unreachable" || sent) return outcome;
      }
      return { kind: "unreachable" };
    } catch {
      await client.cancelExternalSetupCode(signal).catch(() => {});
      return signal.aborted ? terminal() : { kind: "failed" };
    } finally {
      if (timer !== null) clearTimeout(timer);
      token = null;
      finished = true;
    }
  }
  return {
    result: run().then((outcome) => {
      // Released only where a retry dials the one address the code may have gone to.
      if (
        claimed !== null &&
        confirmed !== undefined &&
        (outcome.kind === "cancelled" || outcome.kind === "unreachable")
      )
        release?.(claimed);
      return outcome;
    }),
    cancel: async () => {
      if (!finished) return cancel();
      await client.cancelExternalSetupCode(signal);
      return !external.committed && !external.committing;
    },
  };
}
