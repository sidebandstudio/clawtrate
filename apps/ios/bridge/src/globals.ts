// What the engine's client needs of a web runtime that JavaScriptCore lacks, on top of what Swift
// installs as `__native` (`ClawtrateKit/Bridge/Globals.swift`): timers, a socket of the browser's
// shape, secure random numbers and a log. Imported before anything else in the bundle.

type Native = {
  setTimer(callback: () => void, ms: number, repeats: boolean): number;
  clearTimer(id: number): void;
  socketOpen(url: string, socket: NativeSocket): number;
  socketSend(id: number, text: string): void;
  socketClose(id: number, code: number): void;
  randomBytes(count: number): number[];
  log(level: "debug" | "info" | "error", message: string): void;
};

declare const __native: Native;

const scope = globalThis as Record<string, unknown>;

scope.setTimeout = (callback: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
  __native.setTimer(() => callback(...args), Number(ms) || 0, false);
scope.setInterval = (callback: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
  __native.setTimer(() => callback(...args), Number(ms) || 0, true);
scope.clearTimeout = scope.clearInterval = (id: unknown) => {
  if (typeof id === "number") __native.clearTimer(id);
};
scope.queueMicrotask ??= (callback: () => void) => void Promise.resolve().then(callback);

const text = (args: unknown[]) =>
  args
    .map((arg) =>
      arg instanceof Error
        ? (arg.stack ?? arg.message)
        : typeof arg === "string"
          ? arg
          : JSON.stringify(arg),
    )
    .join(" ");
scope.console = {
  debug: (...args: unknown[]) => __native.log("debug", text(args)),
  log: (...args: unknown[]) => __native.log("info", text(args)),
  info: (...args: unknown[]) => __native.log("info", text(args)),
  warn: (...args: unknown[]) => __native.log("error", text(args)),
  error: (...args: unknown[]) => __native.log("error", text(args)),
};

scope.crypto = {
  getRandomValues<T extends Uint8Array>(bytes: T): T {
    bytes.set(__native.randomBytes(bytes.length));
    return bytes;
  },
};

class Signal {
  aborted = false;
  reason: unknown = undefined;
  #listeners = new Set<() => void>();
  addEventListener(_type: "abort", listener: () => void) {
    this.#listeners.add(listener);
  }
  removeEventListener(_type: "abort", listener: () => void) {
    this.#listeners.delete(listener);
  }
  abort(reason: unknown) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason;
    for (const listener of [...this.#listeners]) listener();
  }
}
scope.AbortSignal = Signal;
scope.AbortController = class {
  readonly signal = new Signal();
  abort(reason?: unknown) {
    this.signal.abort(reason);
  }
};

/** Enough of it for the app's link parser (`engine-link.ts`): `get` and `getAll`. */
scope.URLSearchParams = class {
  readonly #fields: [string, string][];
  constructor(query = "") {
    // Throws on a malformed escape, as React Native's does; the parser takes that as no link.
    const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, " "));
    this.#fields = query
      .replace(/^\?/, "")
      .split("&")
      .filter((field) => field !== "")
      .map((field) => {
        const at = field.indexOf("=");
        return at === -1
          ? [decode(field), ""]
          : [decode(field.slice(0, at)), decode(field.slice(at + 1))];
      });
  }
  get(name: string) {
    return this.#fields.find(([key]) => key === name)?.[1] ?? null;
  }
  getAll(name: string) {
    return this.#fields.filter(([key]) => key === name).map(([, value]) => value);
  }
};

type Handler = ((event: unknown) => void) | null;

/** The JavaScript half of the socket; Swift calls its `_open`, `_message` and `_closed`. */
class NativeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: Handler = null;
  onmessage: Handler = null;
  onclose: Handler = null;
  onerror: Handler = null;
  readonly #id: number;
  constructor(url: string) {
    this.#id = __native.socketOpen(url, this);
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error("The socket is not open.");
    __native.socketSend(this.#id, data);
  }
  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    __native.socketClose(this.#id, code);
  }
  _open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  _message(data: string) {
    this.onmessage?.({ data });
  }
  _closed(code: number, reason: string, failed: boolean) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (failed) this.onerror?.({});
    this.onclose?.({ code, reason });
  }
}
scope.WebSocket = NativeSocket;
