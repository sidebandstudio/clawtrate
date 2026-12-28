// The apps open in this window: one session for each, shared by every place that draws it, so an
// entry logged in the chat is in the app's own page at once. A few stay open after their last place
// is gone, so going back to one draws it at once, and one with an entry that isn't in always does.
import {
  createAppSession,
  MAX_APP_WRITES,
  type AppLink,
  type AppSession,
  type AppSource,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { storage } from "../kept-drafts.ts";

/** How many stay open with no place that draws them. */
const MOST_RESTING = 6;

export interface OpenApp {
  /** Another one once its session is: a frame belongs to one session. */
  readonly key: string;
  readonly session: AppSession;
  /** The page it was made from keeps what is set on it in the engine (`AppDetail.values`). */
  readonly keepsValues: boolean;
  readonly sources: Map<number, AppSource>;
  places: number;
  stop(): void;
}

/** In the order each was last drawn. */
const open = new Map<string, OpenApp>();
let made = 0;

// Each window only edits the writes it saw. A new entry in another tab has a key of its own.
const unsaved = new Map<string, Map<string, string>>();
function storeOf(id: string) {
  const prefix = `clawtrate.app-writes.${id}:`;
  let seen = new Map<string, string>();
  function current(key: string) {
    return unsaved.get(id)?.has(key) || storage().getItem(key) === seen.get(key);
  }
  return {
    current(writeId: string) {
      try {
        return current(prefix + writeId);
      } catch {
        return true;
      }
    },
    read(): string | null {
      seen = new Map(unsaved.get(id));
      try {
        const local = storage();
        for (let i = 0; i < local.length && seen.size < MAX_APP_WRITES; i++) {
          const key = local.key(i);
          if (!key?.startsWith(prefix) || seen.has(key)) continue;
          const value = local.getItem(key);
          if (!value) continue;
          try {
            if (prefix + JSON.parse(value)?.id === key) seen.set(key, value);
          } catch {
            // One damaged entry leaves the others readable.
          }
        }
      } catch {
        // Storage may be unavailable.
      }
      return seen.size ? `[${[...seen.values()].join(",")}]` : null;
    },
    write(kept: string | null) {
      const next = new Map<string, string>();
      for (const entry of JSON.parse(kept ?? "[]") as { id: string }[])
        next.set(prefix + entry.id, JSON.stringify(entry));
      try {
        for (const key of seen.keys())
          if (!next.has(key) && current(key)) storage().removeItem(key);
        for (const [key, value] of next) {
          if (seen.has(key) && !current(key)) next.set(key, seen.get(key)!);
          else if (seen.get(key) !== value || unsaved.get(id)?.has(key))
            storage().setItem(key, value);
        }
        seen = next;
        unsaved.delete(id);
      } catch {
        // If storage fills up, keep the entry in this window.
        unsaved.set(id, next);
      }
    },
  };
}

function linkOf(bridge: ClawtrateBridge, gatewayId: string, appId: string): AppLink {
  const on = () => ({
    appId,
    stamp: { gatewayId, target: bridge.getState().connection.target },
  });
  return {
    records: (after) =>
      bridge.invoke({ type: "readAppRecords", ...on(), ...(after !== undefined && { after }) }),
    changes: (after) => bridge.invoke({ type: "readAppChanges", ...on(), after }),
    write: (writeId, change) =>
      "ops" in change
        ? bridge.invoke({ type: "writeApp", ...on(), writeId, ...change })
        : bridge.invoke({ type: "setAppValues", ...on(), writeId, ...change }),
  };
}

const nameOf = (gatewayId: string, appId: string) => `${gatewayId}.${appId}`;

/** The app as it is open already, with version `n` read; null when either has to be read. */
export function openAlready(gatewayId: string, appId: string, n: number): OpenApp | null {
  const app = open.get(nameOf(gatewayId, appId));
  // One that keeps values starts with the newest, which another device may have set.
  if (!app || app.session.state.status === "closed" || !app.sources.has(n)) return null;
  return app.keepsValues && app.places === 0 ? null : app;
}

const opening = new Map<string, Promise<OpenApp>>();
/**
 * Opens the app with the source of version `n`. With `trial`, a session of its own on a copy of the
 * records, which nobody else draws.
 */
export function openApp(
  bridge: ClawtrateBridge,
  gatewayId: string,
  appId: string,
  n: number,
  trial: boolean,
): Promise<OpenApp> {
  if (trial) return readApp(bridge, gatewayId, appId, n, true);
  const already = openAlready(gatewayId, appId, n);
  if (already) return Promise.resolve(already);
  const asked = `${nameOf(gatewayId, appId)}.${n}`;
  const going =
    opening.get(asked) ??
    readApp(bridge, gatewayId, appId, n, false).finally(() => opening.delete(asked));
  opening.set(asked, going);
  return going;
}

async function readApp(
  bridge: ClawtrateBridge,
  gatewayId: string,
  appId: string,
  n: number,
  trial: boolean,
): Promise<OpenApp> {
  const on = { appId, stamp: { gatewayId, target: bridge.getState().connection.target } };
  const id = nameOf(gatewayId, appId);
  const store = storeOf(id);
  const [source, detail] = await Promise.all([
    bridge.invoke({ type: "readAppSource", ...on, n }),
    bridge.invoke({ type: "readApp", ...on }),
  ]);
  const now = trial ? undefined : open.get(id);
  const { values } = detail;
  const goesOn =
    now &&
    now.session.state.status !== "closed" &&
    (values === undefined || now.places > 0 || store.read() !== null);
  if (goesOn) {
    now.sources.set(n, source);
    return now;
  }
  now?.stop();
  const session = createAppSession({
    ...{ appId, gatewayId, link: linkOf(bridge, gatewayId, appId) },
    ...(values && { values }),
    ...(trial ? { trial: source.collections } : { store }),
  });
  session.follow(bridge.getState());
  const unfollow = bridge.subscribe((state) => session.follow(state));
  const app: OpenApp = {
    ...{ key: String(++made), session, keepsValues: values !== undefined, places: 0 },
    sources: new Map([[n, source]]),
    stop() {
      unfollow();
      session.close();
      if (open.get(id) === app) open.delete(id);
    },
  };
  if (!trial) open.set(id, app);
  return app;
}

/** Says that a place draws the app, until what this returns is called. */
export function drawApp(app: OpenApp, gatewayId: string, appId: string): () => void {
  const id = nameOf(gatewayId, appId);
  app.places += 1;
  if (open.get(id) === app) {
    open.delete(id);
    open.set(id, app);
  }
  // A moment later: a place that is drawn anew leaves and comes back at once.
  const rest = () => {
    if (app.places > 0) return;
    if (open.get(id) !== app) return app.stop();
    const resting = [...open].filter(
      ([each, { places }]) => places === 0 && storeOf(each).read() === null,
    );
    for (const [, { stop }] of resting.slice(0, -MOST_RESTING)) stop();
  };
  return () => {
    app.places -= 1;
    queueMicrotask(rest);
  };
}
