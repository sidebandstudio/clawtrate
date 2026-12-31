/** Time, injected so tests never wait for it. */
export interface Clock {
  /** Once `signal` is aborted nobody waits any more: it may never resolve, and keeps no timer. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
