/** Time, injected so tests never wait for it. */
export interface Clock {
  sleep(ms: number): Promise<void>;
}
