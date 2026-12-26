// The few parts of Cloudflare's runtime the Worker uses, by hand: its own types would replace the
// ones the rest of the repository is checked with.

export interface WorkerSocket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Kept with the socket while its object rests. */
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
export interface ObjectStorage {
  /** The SQLite-backed store's own calls, done when they return. */
  kv: {
    get(key: string): unknown;
    put(key: string, value: unknown): void;
    delete(key: string): boolean;
    list(options: { prefix: string }): Iterable<[string, unknown]>;
  };
  setAlarm(time: number): Promise<void>;
  /** Everything, the alarm too: an object with an empty store is gone once it rests. */
  deleteAll(): Promise<void>;
}
export interface ObjectState {
  storage: ObjectStorage;
  waitUntil(work: Promise<unknown>): void;
  acceptWebSocket(socket: WorkerSocket): void;
  getWebSockets(): WorkerSocket[];
  /** A `WebSocketRequestResponsePair`: that one message is answered while the object rests. */
  setWebSocketAutoResponse(pair: unknown): void;
}
export interface ObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init: RequestInit): Promise<Response> };
}
/** Cloudflare's own counter: roughly, and for each of its data centers alone. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
