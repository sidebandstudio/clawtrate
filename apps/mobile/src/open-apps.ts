// The apps open on this device (`AppFrame.tsx`): one session each, shared by every place the app
// shows. And what this device alone keeps for one, through a restart of its page and of Clawtrate:
// the entries the engine doesn't have yet, and what is half typed (`useDraft`). Both are the
// person's own words, so they are in the Keychain as drafts are, one item for all of them.

import {
  countStoredAppWrites,
  createAppSession,
  gatewayStamp,
  hasQueuedAppWrites,
  pageValuesOf,
  type AppCollection,
  type AppLink,
  type AppSession,
  type BridgeCommand,
  type KeyValueStore,
  type PageValues,
} from "@clawtrate/core";
import type { Runtime } from "./runtime.ts";

export type OpenApp = {
  session: AppSession;
  /** What its page starts with. */
  values(): PageValues;
  /** What its page has now. The session has it too, for an app that was a page. */
  keep(values: unknown): void;
};

export type OpenApps = {
  waitingEntries(appId?: string): Promise<number | null>;
  purge(command: Extract<BridgeCommand, { type: "purgeApp" }>): Promise<void>;
  /**
   * Opens the app, once its engine is there. With `trial`, a design's own collections, it is on a
   * copy of the records that goes with `release`; else every place that holds it has the same one.
   */
  hold(appId: string, trial?: AppCollection[]): { opened: Promise<OpenApp>; release(): void };
  saveBeforePairing(): Promise<void>;
  handOver(): Promise<void>;
  /** Retry a read on reconnect for as long as its page needs it. */
  whenConnected<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T>;
  reload(): Promise<void>;
  forget(): Promise<void>;
};

type Opened = OpenApp & {
  /** A refusal waits for the person to open the app. */
  waits(): boolean;
};
type Kept = Record<string, { writes?: string; drafts?: PageValues }>;

function keptOf(stored: string | null): Kept {
  const given: unknown = JSON.parse(stored ?? "{}");
  const kept: Kept = {};
  for (const [appId, each] of Object.entries((given ?? {}) as Kept)) {
    const drafts = pageValuesOf(each.drafts);
    kept[appId] = {
      ...(typeof each.writes === "string" && { writes: each.writes }),
      ...(drafts && { drafts }),
    };
  }
  return kept;
}

export function createOpenApps(
  store: KeyValueStore,
  client: Pick<Runtime["client"], "store">,
  send: Runtime["send"],
  scope = "",
): OpenApps {
  const item = `engine.apps.${scope}`;
  const sessions = new Set<AppSession>();
  const shared = new Map<
    string,
    { places: number; opened: Promise<Opened>; opening: AbortController | null }
  >();
  const reconnect = new Set<() => void>();
  let reading: Promise<Kept> | null = null;
  let saving = Promise.resolve();
  let waiting = false;
  let unsaved = false;
  let forgotten = false;
  const stamp = () => gatewayStamp(client.store.get().connection);
  const here = () => client.store.get().connection.status === "connected";

  async function whenConnected<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    for (;;) {
      if (signal.aborted) throw new Error("The app was closed.");
      if (!here()) {
        await new Promise<void>((resolve) => {
          const wake = () => {
            reconnect.delete(wake);
            signal.removeEventListener("abort", wake);
            resolve();
          };
          reconnect.add(wake);
          signal.addEventListener("abort", wake);
        });
        continue;
      }
      try {
        return await read();
      } catch (error) {
        if (here()) throw error;
      }
    }
  }
  /** Forget can ask before the engine is there to say which apps it still has. */
  const read = () =>
    (reading ??= store.get(item).then(
      (stored) => {
        loaded = keptOf(stored);
        sync();
        return loaded;
      },
      (error: unknown) => {
        reading = null;
        throw error;
      },
    ));
  const save = (kept: Kept) => {
    if (waiting) return;
    waiting = true;
    saving = saving
      .then(() => {
        waiting = false;
        unsaved = false;
        if (!forgotten) return store.set(item, JSON.stringify(kept));
      })
      .catch(() => {
        unsaved = true;
      });
  };

  let loaded: Kept | undefined;
  let listed: ReturnType<typeof client.store.get>["apps"];
  function sync(previous?: typeof listed) {
    if (forgotten || !loaded || !listed) return;
    const live = new Set(listed.map(({ id }) => id));
    for (const [id, mine] of Object.entries(loaded)) {
      if (live.has(id)) {
        // A failed start waits for another connection, even if the list changes meanwhile.
        if (
          mine.writes &&
          !shared.has(id) &&
          !previous?.some((app) => app.id === id) &&
          hasQueuedAppWrites(mine.writes)
        )
          open.hold(id).release();
        continue;
      }
      shared.delete(id);
      if (!mine.drafts && mine.writes) continue;
      // The session keeps waiting entries for an app that can still be restored.
      delete mine.drafts;
      if (!mine.writes) delete loaded[id];
      save(loaded);
    }
  }
  function follow() {
    const state = client.store.get();
    for (const session of sessions) {
      session.follow(state);
      if (session.state.status === "closed") sessions.delete(session);
    }
    if (here()) for (const wake of reconnect) wake();
    if (!here() || !state.apps) {
      listed = undefined;
      return;
    }
    if (listed === state.apps || forgotten) return;
    const previous = listed;
    listed = state.apps;
    if (loaded) sync(previous);
    else void read().catch(() => {});
  }

  const linkTo = (appId: string): AppLink => ({
    values: async () => (await send({ type: "readApp", appId, stamp: stamp() })).values!,
    records: (after) =>
      send({
        type: "readAppRecords",
        appId,
        ...(after !== undefined && { after }),
        stamp: stamp(),
      }),
    changes: (after) => send({ type: "readAppChanges", appId, after, stamp: stamp() }),
    async write(writeId, change) {
      if (forgotten) return { outcome: "unsent" };
      return send({
        ...("ops" in change
          ? { type: "writeApp", ops: change.ops }
          : { type: "setAppValues", ...change }),
        appId,
        writeId,
        stamp: stamp(),
      });
    },
  });
  async function start(
    appId: string,
    signal: AbortSignal,
    trial?: AppCollection[],
    current?: () => boolean,
  ): Promise<Opened> {
    const [kept, { values }] = await whenConnected(signal, () =>
      Promise.all([read(), send({ type: "readApp", appId, stamp: stamp() })]),
    );
    if (forgotten) throw new Error("This computer was forgotten.");
    if (current && !current()) throw new Error("This app was removed.");
    const mine = trial ? {} : (kept[appId] ??= {});
    const session = createAppSession({
      appId,
      gatewayId: stamp().gatewayId!,
      link: linkTo(appId),
      ...(values && { values }),
      ...(trial
        ? { trial }
        : {
            store: {
              read: () => mine.writes ?? null,
              write(writes) {
                if (writes === null) delete mine.writes;
                else mine.writes = writes;
                save(kept);
                leave(appId);
              },
            },
          }),
    });
    if (forgotten) throw new Error("This computer is no longer connected.");
    sessions.add(session);
    session.follow(client.store.get());
    return {
      session,
      values: () => (values ? session.values() : (mine.drafts ?? [])),
      keep(now) {
        const drafts = pageValuesOf(now);
        if (values || trial || drafts === null || session.state.status === "closed") return;
        mine.drafts = drafts;
        save(kept);
      },
      waits: () => mine.writes !== undefined && hasQueuedAppWrites(mine.writes),
    };
  }
  const end = (session: AppSession) => {
    sessions.delete(session);
    session.close();
  };
  /** Keep an app shown nowhere only while it can still send entries. */
  const leave = (appId: string) => {
    const app = shared.get(appId);
    void app?.opened.then(
      ({ session, waits }) => {
        if (app.places > 0 || shared.get(appId) !== app) return;
        if (waits() && session.state.status !== "closed") return;
        shared.delete(appId);
        end(session);
      },
      () => {},
    );
  };

  const open: OpenApps = {
    whenConnected,
    async saveBeforePairing() {
      await saving;
      if (!unsaved || !loaded) return;
      save(loaded);
      await saving;
      if (unsaved) throw new Error("The app entries could not be saved.");
    },
    async handOver() {
      await this.saveBeforePairing().catch(() => {});
      while (waiting) await saving;
      forgotten = true;
      for (const session of [...sessions]) end(session);
      await saving;
    },
    hold(appId, trial) {
      const opening = new AbortController();
      if (trial) {
        const opened = start(appId, opening.signal, trial);
        return {
          opened,
          release() {
            opening.abort();
            void opened.then(
              ({ session }) => end(session),
              () => {},
            );
          },
        };
      }
      const current = shared.get(appId);
      const left = !current || current.opening?.signal.aborted;
      const app = left
        ? {
            places: 0,
            opening,
            opened: start(appId, opening.signal, trial, (): boolean => shared.get(appId) === app),
          }
        : current;
      if (left) {
        shared.set(appId, app);
        void app.opened.then(
          () => {
            app.opening = null;
          },
          () => shared.get(appId) === app && shared.delete(appId),
        );
      }
      app.places += 1;
      let held = true;
      return {
        opened: app.opened,
        release() {
          if (!held) return;
          held = false;
          app.places -= 1;
          if (app.places) return;
          // A read on its way still counts, for entries that wait to be sent; it isn't tried again.
          app.opening?.abort();
          leave(appId);
        },
      };
    },
    async reload() {
      if (!loaded && listed && !forgotten) await read();
      await saving;
      if (unsaved && loaded && !forgotten) save(loaded);
      return saving;
    },
    async forget() {
      forgotten = true;
      for (const session of [...sessions]) end(session);
      await saving;
      await store.delete(item);
      reading = Promise.resolve({});
    },
    async purge(command) {
      const { appId } = command;
      const writes = loaded?.[appId]?.writes;
      await send(command);
      if (!writes || loaded?.[appId]?.writes !== writes) return;
      delete loaded[appId];
      save(loaded);
      await saving;
    },
    async waitingEntries(appId) {
      const kept = await read().catch(() => null);
      if (!kept) return null;
      let count = 0;
      for (const [id, { writes }] of Object.entries(kept)) {
        if (appId !== undefined && id !== appId) continue;
        if (writes === undefined) continue;
        const entries = countStoredAppWrites(writes);
        // Restoring skips damaged entries. Forget needs the whole count.
        if (!entries || entries !== JSON.parse(writes).length) return null;
        count += entries;
      }
      return count;
    },
  };
  client.store.subscribe(follow);
  follow();
  return open;
}
