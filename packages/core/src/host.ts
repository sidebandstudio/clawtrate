// What a host process provides to the core. Core itself uses no DOM and no
// Node APIs, so the same code runs in Electron's main process, plain Node and Expo.

/**
 * The computer the app runs on, as a sentence names it, by its host's `process.platform`: "this
 * computer" on another system, and while the host hasn't said.
 */
export const computerOn = (platform: string | undefined): string =>
  platform === "darwin" ? "this Mac" : platform === "win32" ? "this PC" : "this computer";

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
