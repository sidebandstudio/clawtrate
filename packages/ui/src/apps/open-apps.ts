// The apps open in this window: one session for each, shared by every place that draws it, so an
// entry logged in the chat is in the app's own page at once. A few stay open after their last place
// is gone, so going back to one draws it at once, and one with an entry that isn't in always does.
import {
  countStoredAppWrites,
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
type Unsaved = { value: string; saved: string | null };
const unsaved = new Map<string, Map<string, Unsaved>>();
function storeOf(id: string) {
  const prefix = `clawtrate.app-writes.${id}:`;
  let seen = new Map<string, string>();
  function stored(key: string) {
    const local = unsaved.get(id)?.get(key);
    if (local?.saved === null) return local.value;
    const raw = storage().getItem(key);
    return local?.saved === raw ? local.value : raw;
  }
  return {
    current(writeId: string) {
      try {
        const key = prefix + writeId;
        const raw = stored(key);
        if (raw === seen.get(key)) return true;
        if (!raw) return false;
        const entry = JSON.parse(raw);
        if (entry?.id !== writeId || typeof entry.refused !== "string") {
          seen.delete(key);
          return false;
        }
        seen.set(key, raw);
        return { refused: entry.refused as string };
      } catch (error) {
        return !(error instanceof SyntaxError);
      }
    },
    read(): string | null {
      seen = new Map();
      for (const [key, entry] of unsaved.get(id) ?? []) seen.set(key, entry.value);
      try {
        for (const key of seen.keys()) if (!stored(key)) seen.delete(key);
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
      const memory = new Map<string, Unsaved>();
      for (const key of seen.keys()) {
        if (next.has(key)) continue;
        try {
          storage().removeItem(key);
        } catch {
          // Storage may be unavailable.
        }
      }
      for (const [key, value] of next) {
        const old = seen.get(key);
        const local = unsaved.get(id)?.get(key);
        if (old === value && !local) continue;
        try {
          if (old && stored(key) !== old) next.set(key, old);
          else storage().setItem(key, value);
        } catch {
          memory.set(key, { value, saved: local ? local.saved : (old ?? null) });
        }
      }
      seen = next;
      if (memory.size) unsaved.set(id, memory);
      else unsaved.delete(id);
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

// Export can still read the entries when the page itself didn't load.
export function pendingAppWrites(gatewayId: string, appId: string): number {
  const id = nameOf(gatewayId, appId);
  const session = open.get(id)?.session;
  if (session && session.state.status !== "closed") return session.state.pending;
  return countStoredAppWrites(storeOf(id).read());
}

/** The entries waiting for that app, or for any app of an engine that was removed, go for good. */
export function forgetAppWrites(gatewayId: string, appId?: string): void {
  const start = appId === undefined ? `${gatewayId}.` : `${nameOf(gatewayId, appId)}:`;
  for (const id of unsaved.keys()) if (`${id}:`.startsWith(start)) unsaved.delete(id);
  try {
    const local = storage();
    const keys = Array.from({ length: local.length }, (_, i) => local.key(i));
    for (const key of keys)
      if (key?.startsWith(`clawtrate.app-writes.${start}`)) local.removeItem(key);
  } catch {
    // Storage may be unavailable.
  }
}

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
