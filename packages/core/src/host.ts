// What a host process provides to the core. Core itself uses no DOM and no
// Node APIs, so the same code runs in Electron's main process, plain Node and Expo.
import type { ThisMacHost } from "./this-mac.ts";

/**
 * Async key/value persistence. Values are strings; core stores JSON. `set` and
 * `delete` resolve only once the change is kept; a change that could not be kept
 * rejects, and `get` goes on returning what was kept before.
 */
export type KeyValueStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

/**
 * The device's Ed25519 identity. The host keeps the private key; core only asks
 * for signatures. `deviceId` is the hex SHA-256 of the raw 32-byte public key and
 * `publicKey` is that raw key in base64url, as the gateway expects.
 */
export type DeviceSigner = {
  loadIdentity(): Promise<{ deviceId: string; publicKey: string }>;
  /** Ed25519 signature of the UTF-8 payload, base64url encoded. */
  sign(payload: string): Promise<string>;
};

/** The subset of the WHATWG WebSocket that core uses. Browsers, Node 22+ and React Native all provide it. */
export type WebSocketLike = {
  readonly readyState: number;
  /** How binary messages arrive; the computer's stream asks for `arraybuffer`. */
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /**
   * Not WHATWG: the system's code for why this socket couldn't open (`ECONNREFUSED`, `ENOTFOUND`,
   * a certificate code), where the host can tell; read once it has closed. Get help's history.
   */
  readonly failure?: string | null;
};

export type WebSocketFactory = (url: string) => WebSocketLike;

export type ClientIdentity = {
  /** Shown to the gateway operator when approving the device, for example "Clawtrate Desktop". */
  displayName: string;
  version: string;
  /** Runtime platform such as `darwin`, `linux`, `win32`, `ios` or `web`. */
  platform: string;
};

/** The part of a WHATWG `fetch` response core reads: browsers, Node, Electron and React Native have it. */
export type HttpResponseLike = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
    cancel(): Promise<void>;
  } | null;
};

/**
 * An HTTP GET with no cookies and no redirects. Core asks it only for a path on the
 * gateway's own origin that the gateway itself issued, or for the gateway's media route
 * (`pictures.ts`). `headers` carries this device's token, and only on the media route's
 * ticket request at a protected address (`fetchInboundPicture`); no other request has it.
 */
export type HttpFetch = (
  url: string,
  init: {
    method: "GET";
    redirect: "error";
    credentials: "omit";
    signal: AbortSignal;
    headers?: { authorization: string };
  },
) => Promise<HttpResponseLike>;

export type ApprovalInstructions = { command: string; note: string | null };

export function defaultApprovalInstructions(url: string, requestId: string): ApprovalInstructions {
  // OpenClaw's own page approves a device in one click at Settings › Devices (`/settings/devices`
  // in 2026.10.6 and 2026.11.10, docs/web/urls.md), but only from a browser on the gateway's
  // computer that its default local policy lets in; otherwise the page itself asks for a command
  // to approve the browser. So the command stays, for where the page can't be used. Without a
  // request id (a setup connection keeps none), the gateway's pending-devices list.
  const where = `On the computer running OpenClaw, open ${pageAddress(url)}, go to Settings › Devices and approve this device. If that page asks to approve the browser first, or that computer has no browser,`;
  if (requestId === "")
    return {
      command: "openclaw devices list",
      note: `${where} find it with this there instead.`,
    };
  return {
    command: `openclaw devices approve ${requestId}`,
    note: `${where} run this there instead.`,
  };
}

/**
 * OpenClaw's page on the gateway's own computer. A secure address may name a
 * proxy's port, so the note leaves room for a different port on that computer.
 */
function pageAddress(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "ws:") return `http://127.0.0.1:${parsed.port || "80"}`;
    if (parsed.protocol === "wss:")
      return `http://127.0.0.1:${parsed.port || "443"} (or the gateway's own port, if it was set to another)`;
  } catch {
    // An address that doesn't parse names no port.
  }
  return "http://127.0.0.1:18789 (or the gateway's own port, if it was set to another)";
}

export type ClawtrateHost = {
  createWebSocket: WebSocketFactory;
  storage: KeyValueStore;
  signer: DeviceSigner;
  client: ClientIdentity;
  now?: () => number;
  randomId?: () => string;
  log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /**
   * Resolves true only while the host keeps this device's credentials (its device
   * tokens, a saved gateway token and its key) in the system's secure storage.
   * Full access (a first pairing that asks for the six) needs it; without it, a host has none.
   */
  secureCredentials?: () => Promise<boolean>;
  /**
   * Where a host with secure storage keeps those credentials now: sealed, sealed with an
   * earlier clear-text copy still to remove, for this session only, or unreadable.
   */
  credentialStatus?: () => Promise<"secure" | "cleanup-pending" | "session" | "locked">;
  /**
   * How to approve a pairing request on this gateway. The host knows whether the
   * gateway is the local development one; core falls back to the generic command.
   */
  approvalInstructions?: (gatewayUrl: string, requestId: string) => ApprovalInstructions;
  /** Fetches the pictures the gateway serves (`pictures.ts`); without it, none is shown from the gateway. */
  fetch?: HttpFetch;
  /**
   * Additional credentials this host holds beyond the active connection (for example, other saved
   * gateways on iPhone). Joined with core's own so a shorter held token never splits a longer one.
   */
  heldSecrets?: () => readonly string[];
  /** This Mac for the bot (`this-mac.ts`): the desktop app on a Mac; absent elsewhere. */
  thisMac?: ThisMacHost;
};
