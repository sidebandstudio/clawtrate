// What a host (the desktop app, the web host, the phone) uses of its client, so it can take the
// engine's client or the gateway's.
import type { ClawtrateState, ConnectionSettings, ConnectOptions, Store } from "@clawtrate/core";

export interface HostClient {
  readonly store: Pick<Store<ClawtrateState>, "get" | "subscribe">;
  readonly state: ClawtrateState;
  start(options?: { resume?: boolean | "disconnected" }): Promise<void>;
  stop(): void;
  connect(options: ConnectOptions): Promise<void>;
  savedSettings(): Promise<ConnectionSettings | null>;
}
