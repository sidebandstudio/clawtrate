// The apps open on this device (`AppFrame.tsx`): one session each, shared by every place the app
// shows. And what this device alone keeps for one, through a restart of its page and of Clawtrate:
// the entries the engine doesn't have yet, and what is half typed (`useDraft`). Both are the
// person's own words, so they are in the Keychain as drafts are, one item for all of them.

import {
  createAppSession,
  gatewayStamp,
  pageValuesOf,
  randomId,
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
  /**
   * Opens the app, once its engine is there. With `trial`, a design's own collections, it is on a
   * copy of the records that goes with `release`; else every place that holds it has the same one.
   */
  hold(appId: string, trial?: AppCollection[]): { opened: Promise<OpenApp>; release(): void };
  /** Settles once this device's engine is there, and rejects only with what the engine said. */
  whenConnected<T>(read: () => Promise<T>): Promise<T>;
  /** Makes an app of a chat's page, with what the person set on it there. */
  savePage(
    command: Extract<BridgeCommand, { type: "savePageAsApp" }>,
    values: PageValues,
  ): Promise<void>;
  forget(): Promise<void>;
};

type Opened = OpenApp & {
  /** Whether something entered isn't in the engine yet. */
  waits(): boolean;
};
type Kept = Record<string, { writes?: string; drafts?: PageValues }>;

function keptOf(stored: string | null, listed: ReadonlySet<string>): Kept {
  const given: unknown = JSON.parse(stored ?? "{}");
  const kept: Kept = {};
  for (const [appId, each] of Object.entries((given ?? {}) as Kept)) {
    // One removed on another device since: its words don't stay here.
    if (!listed.has(appId)) continue;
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
  client: Runtime["client"],
  send: Runtime["send"],
  scope = "",
): OpenApps {
  const item = `engine.apps.${scope}`;
  const sessions = new Set<AppSession>();
  const shared = new Map<string, { places: number; opened: Promise<Opened> }>();
  let reading: Promise<Kept> | null = null;
  let saving = Promise.resolve();
  let waiting = false;
  let forgotten = false;
  /** An app opens only once a page being saved has its values there. */
  let making = Promise.resolve();
  const stamp = () => gatewayStamp(client.store.get().connection);
  const here = () => client.store.get().connection.status === "connected";
  client.store.subscribe(() => {
    for (const session of sessions) session.follow(client.store.get());
  });

  async function whenConnected<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      if (!here())
        await new Promise<void>((resolve) => {
          const stop = client.store.subscribe(() => {
            if (!here()) return;
            stop();
            resolve();
          });
        });
      try {
        return await read();
      } catch (error) {
        if (here()) throw error;
      }
    }
  }
  /** Read once, with the engine there to say which apps it still has. */
  const read = () =>
    (reading ??= store.get(item).then(
      (stored) => keptOf(stored, new Set(client.store.get().apps?.map(({ id }) => id))),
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
        if (!forgotten) return store.set(item, JSON.stringify(kept));
      })
      // What the Keychain refuses still lives while the app runs.
      .catch(() => {});
  };

  const linkTo = (appId: string): AppLink => ({
    records: (after) =>
      send({
        type: "readAppRecords",
        appId,
        ...(after !== undefined && { after }),
        stamp: stamp(),
      }),
    changes: (after) => send({ type: "readAppChanges", appId, after, stamp: stamp() }),
    write: (writeId, change) =>
      send({
        ...("ops" in change
          ? { type: "writeApp", ops: change.ops }
          : { type: "setAppValues", values: change.values }),
        appId,
        writeId,
        stamp: stamp(),
      }),
  });
  async function start(appId: string, trial?: AppCollection[]): Promise<Opened> {
    await making;
    const [kept, { values }] = await whenConnected(() =>
      Promise.all([read(), send({ type: "readApp", appId, stamp: stamp() })]),
    );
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
    sessions.add(session);
    session.follow(client.store.get());
    return {
      session,
      values: () => (values ? session.values() : (mine.drafts ?? [])),
      keep(now) {
        const drafts = pageValuesOf(now);
        if (values || trial || drafts === null) return;
        mine.drafts = drafts;
        save(kept);
      },
      waits: () => mine.writes !== undefined,
    };
  }
  const end = (session: AppSession) => {
    sessions.delete(session);
    session.close();
  };
  /** An app shown nowhere goes on until the engine has all that was entered. */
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

  return {
    whenConnected,
    hold(appId, trial) {
      if (trial) {
        const opened = start(appId, trial);
        return {
          opened,
          release: () =>
            void opened.then(
              ({ session }) => end(session),
              () => {},
            ),
        };
      }
      const app = shared.get(appId) ?? { places: 0, opened: start(appId) };
      shared.set(appId, app);
      app.opened.catch(() => shared.get(appId) === app && shared.delete(appId));
      app.places += 1;
      let held = true;
      return {
        opened: app.opened,
        release() {
          if (!held) return;
          held = false;
          app.places -= 1;
          leave(appId);
        },
      };
    },
    savePage(command, values) {
      const made = making.then(async () => {
        const { appId } = await send(command);
        if (values.length === 0) return;
        const write = { type: "setAppValues", appId, writeId: randomId(), values } as const;
        await send({ ...write, stamp: stamp() });
      });
      making = made.catch(() => {});
      return made;
    },
    async forget() {
      forgotten = true;
      for (const session of [...sessions]) end(session);
      await saving;
      await store.delete(item);
    },
  };
}
