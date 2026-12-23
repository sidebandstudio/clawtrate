// "‹name› was marked as yours on ‹computer›.": each other device marked as the owner's own, as every
// engine this app is a marked device of says it, one at a time until a window has said it. One from
// while this device was away can be told again by its engine, and is said once a launch.

import type { DeviceMarked, EngineClient } from "@clawtrate/engine-client";

/** The most that wait to be said; the oldest go first. */
const MAX_WAITING = 8;

/** One to say: `homeId` is the computer's, in the app's list. */
export type Mark = { id: string; homeId: string; client: EngineClient; name: string; app: boolean };

export interface DeviceMarks {
  /** Follows these computers' engines, and no longer any other. */
  follow(clients: ReadonlyMap<string, EngineClient>): void;
  /** The one to say now. */
  next(): Mark | null;
  /** It was said. */
  said(id: string): void;
  stop(): void;
}

/** `changed`: there is another one to say. */
export function deviceMarks(changed: () => void): DeviceMarks {
  const followed = new Map<string, { client: EngineClient; stop: () => void }>();
  const told = new Set<string>();
  let waiting: Mark[] = [];
  let made = 0;
  const unfollow = (homeId: string) => {
    followed.get(homeId)?.stop();
    followed.delete(homeId);
  };
  const take = (homeId: string, client: EngineClient, marked: DeviceMarked) => {
    const key = `${client.state.connection.gatewayId} ${marked.deviceId}`;
    if (marked.missed && told.has(key)) return;
    told.add(key);
    const { name, app } = marked;
    waiting = [...waiting, { id: `marked-${++made}`, homeId, client, name, app }].slice(
      -MAX_WAITING,
    );
    changed();
  };
  return {
    follow(clients) {
      for (const [homeId, { client }] of followed)
        if (clients.get(homeId) !== client) unfollow(homeId);
      for (const [homeId, client] of clients) {
        if (followed.has(homeId)) continue;
        // In the list before it is heard: one held for the first to listen comes at once.
        const entry = { client, stop: () => {} };
        followed.set(homeId, entry);
        entry.stop = client.onDeviceMarked((marked) => take(homeId, client, marked));
      }
    },
    next: () => waiting[0] ?? null,
    said(id) {
      if (!waiting.some((each) => each.id === id)) return;
      waiting = waiting.filter((each) => each.id !== id);
      changed();
    },
    stop() {
      for (const homeId of [...followed.keys()]) unfollow(homeId);
    },
  };
}
