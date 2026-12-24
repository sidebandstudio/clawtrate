// What the engines of the computers in the app's list tell this device of the person's others, one at
// a time: "‹name› was marked as yours on ‹computer›." for each marked as the owner's own, until a
// window has said it, and "A new device joined as you: ‹name›." for each that joined as this person,
// until they close it or that device is gone.
// One from while this device was away can be told again by its engine, and is said once a launch.

import type { DeviceJoined, DeviceMarked, EngineClient } from "@clawtrate/engine-client";

/** The most that wait to be said, and that are kept after; the oldest go first. */
const MAX_WAITING = 8;

/** One to say: `homeId` is the computer's, in the app's list; `gatewayId` its engine then. */
export type Told<T> = T & {
  id: string;
  homeId: string;
  client: EngineClient;
  gatewayId: string | null;
};

export interface DeviceNews<T> {
  /** Follows these computers' engines, and no longer any other. */
  follow(clients: ReadonlyMap<string, EngineClient>): void;
  /** The one to say now. */
  next(): Told<T> | null;
  /** It was said, or closed. */
  said(id: string): void;
  /** One that waits, or did lately. */
  find(id: string): Told<T> | null;
  stop(): void;
}

/**
 * `listen`: how a client is heard, and told which devices are still there where it says so.
 * `changed`: there is another one to say, or one less.
 */
function deviceNews<T extends { deviceId: string; missed: boolean }>(
  kind: string,
  listen: (
    client: EngineClient,
    take: (news: T) => void,
    here: (deviceIds: ReadonlySet<string>) => void,
  ) => () => void,
  changed: () => void,
): DeviceNews<T> {
  const followed = new Map<string, { client: EngineClient; stop: () => void }>();
  const told = new Set<string>();
  let waiting: Told<T>[] = [];
  let lately: Told<T>[] = [];
  let made = 0;
  const unfollow = (homeId: string) => {
    followed.get(homeId)?.stop();
    followed.delete(homeId);
  };
  const take = (homeId: string, client: EngineClient, news: T) => {
    const { gatewayId } = client.state.connection;
    const key = `${gatewayId} ${news.deviceId}`;
    if (news.missed && told.has(key)) return;
    told.add(key);
    const next = { ...news, id: `${kind}-${++made}`, homeId, client, gatewayId };
    waiting = [...waiting, next].slice(-MAX_WAITING);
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
        entry.stop = listen(
          client,
          (news) => take(homeId, client, news),
          (deviceIds) => {
            const still = waiting.filter(
              (each) => each.client !== client || deviceIds.has(each.deviceId),
            );
            if (still.length === waiting.length) return;
            waiting = still;
            changed();
          },
        );
      }
    },
    next: () => waiting[0] ?? null,
    said(id) {
      const said = waiting.find((each) => each.id === id);
      if (said === undefined) return;
      waiting = waiting.filter((each) => each !== said);
      lately = [...lately, said].slice(-MAX_WAITING);
      changed();
    },
    find: (id) => [...waiting, ...lately].find((each) => each.id === id) ?? null,
    stop() {
      for (const homeId of [...followed.keys()]) unfollow(homeId);
    },
  };
}

export const deviceMarks = (changed: () => void): DeviceNews<DeviceMarked> =>
  deviceNews("marked", (client, take) => client.onDeviceMarked(take), changed);

export const deviceJoins = (changed: () => void): DeviceNews<DeviceJoined> =>
  deviceNews("joined", (client, take, here) => client.onDeviceJoined(take, here), changed);
