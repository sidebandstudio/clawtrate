// The apps open in this window: one session for each, shared by every place that draws it, so an
// entry logged in the chat is in the app's own page at once. A few stay open after their last place
// is gone, so going back to one draws it at once, and one with an entry that isn't in always does.
import {
  countStoredAppWrites,
  createAppSession,
  hasQueuedAppWrites,
  MAX_APP_WRITES,
  type AppLink,
  type AppSession,
  type AppSource,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { storage } from "../kept-drafts.ts";
import { atRisk, dropEntry, extraEntries, extraEntry, keepEntry } from "./entry-copy.ts";

/** How many stay open with no place that draws them. */
const MOST_RESTING = 6;

export interface OpenApp {
  /** Another one once its session is: a frame belongs to one session. */
  readonly key: string;
  readonly pairing: string;
  readonly session: AppSession;
  readonly sources: Map<number, AppSource>;
  places: number;
  atRisk(): number;
  stop(): void;
}

/** In the order each was last drawn. */
const open = new Map<string, OpenApp>();
let made = 0;

// Each window only edits the writes it saw. A new entry in another tab has a key of its own.
function storeOf(id: string, pairing?: string) {
  const prefix = `clawtrate.app-writes.${id}:`;
  let seen = new Map<string, string>();
  // Entries from before #7870 have no pairing and still resume when the app opens.
  function belongs(entry: { pairing?: unknown }) {
    return pairing === undefined || entry.pairing === undefined || entry.pairing === pairing;
  }
  function stored(key: string) {
    const local = extraEntry(key);
    const raw = storage().getItem(key);
    return local?.saved === raw ? local.value : raw;
  }
  return {
    current(writeId: string, peek = false) {
      try {
        const key = prefix + writeId;
        const raw = stored(key);
        const old = seen.get(key);
        if (!raw || !old) return false;
        if (raw === old) return true;
        // Checking whether two edits can combine doesn't accept the other window's write.
        if (peek) return false;
        const entry = JSON.parse(raw);
        const before = JSON.parse(old);
        const retry =
          typeof entry?.attempt === "string" &&
          (entry.attempt !== before.attempt || entry.change?.discarded === true);
        if (
          entry?.id !== writeId ||
          entry.pairing !== before.pairing ||
          (!retry && typeof entry.refused !== "string")
        ) {
          seen.delete(key);
          return false;
        }
        seen.set(key, raw);
        return retry ? { replaced: raw } : { refused: entry.refused as string };
      } catch (error) {
        return !(error instanceof SyntaxError);
      }
    },
    discardRetry(slot: string) {
      const key = prefix + slot;
      const old = seen.get(key);
      try {
        if (!old || stored(key) !== old) return false;
        const value = JSON.stringify({
          ...JSON.parse(old),
          change: { discarded: true },
          refused: null,
        });
        storage().setItem(key, value);
        seen.set(key, value);
        dropEntry(key, false);
        return true;
      } catch {
        return false;
      }
    },
    entries(limit: number) {
      const found = new Map<string, string>();
      for (const [key, entry] of extraEntries())
        if (key.startsWith(prefix) && belongs(JSON.parse(entry.value))) found.set(key, entry.value);
      try {
        for (const key of found.keys()) {
          const raw = stored(key);
          if (raw && belongs(JSON.parse(raw))) found.set(key, raw);
          else found.delete(key);
        }
        const local = storage();
        for (let i = 0; i < local.length && found.size < limit; i++) {
          const key = local.key(i);
          if (!key?.startsWith(prefix) || found.has(key)) continue;
          const value = local.getItem(key);
          if (!value) continue;
          try {
            const entry = JSON.parse(value);
            if (prefix + entry?.id === key && belongs(entry)) found.set(key, value);
          } catch {
            // One damaged entry leaves the others readable.
          }
        }
      } catch {
        // Storage may be unavailable.
      }
      return found;
    },
    read(): string | null {
      seen = this.entries(MAX_APP_WRITES);
      return seen.size ? `[${[...seen.values()].join(",")}]` : null;
    },
    write(kept: string | null) {
      const next = new Map<string, string>();
      for (const entry of JSON.parse(kept ?? "[]") as { id: string }[]) {
        const old = seen.get(prefix + entry.id);
        // An entry keeps the pairing it was made with.
        const made = old ? (JSON.parse(old) as { pairing?: string }).pairing : pairing;
        next.set(prefix + entry.id, JSON.stringify({ ...entry, pairing: made }));
      }
      for (const key of seen.keys()) {
        if (next.has(key)) continue;
        const local = extraEntry(key);
        if (local && belongs(JSON.parse(local.value))) dropEntry(key);
        try {
          const raw = storage().getItem(key);
          if (raw && belongs(JSON.parse(raw))) storage().removeItem(key);
        } catch {
          // Storage may be unavailable.
        }
      }
      for (const [key, value] of next) {
        const old = seen.get(key);
        const local = extraEntry(key);
        if (old === value) continue;
        try {
          if (old && stored(key) !== old) next.set(key, old);
          else {
            storage().setItem(key, value);
            dropEntry(key, false);
          }
        } catch {
          keepEntry(key, value, local ? local.saved : (old ?? null));
        }
      }
      seen = next;
    },
  };
}

function linkOf(
  bridge: ClawtrateBridge,
  gatewayId: string,
  appId: string,
  pairing: string,
): AppLink {
  const on = () => ({
    appId,
    stamp: { gatewayId, target: bridge.getState().connection.target },
  });
  return {
    values: async () => (await bridge.invoke({ type: "readApp", ...on() })).values!,
    records: (after) =>
      bridge.invoke({ type: "readAppRecords", ...on(), ...(after !== undefined && { after }) }),
    changes: (after) => bridge.invoke({ type: "readAppChanges", ...on(), after }),
    write(writeId, change) {
      if (pairingOf(bridge) !== pairing) return Promise.resolve({ outcome: "unsent" as const });
      const entry = { ...on(), writeId, pairingId: pairing || null };
      return "ops" in change
        ? bridge.invoke({ type: "writeApp", ...entry, ...change })
        : bridge.invoke({ type: "setAppValues", ...entry, ...change });
    },
  };
}

/** Whose entries are made here: those of This Mac's own engine have no pairing. */
const pairingOf = (bridge: ClawtrateBridge) => bridge.getState().connection.pairingId ?? "";

const nameOf = (gatewayId: string, appId: string) => `${gatewayId}.${appId}`;

// Export can still read the entries when the page itself didn't load.
export function pendingAppWrites(gatewayId: string, appId: string): number {
  const id = nameOf(gatewayId, appId);
  const session = open.get(id)?.session;
  if (session && session.state.status !== "closed") return session.state.pending;
  return countStoredAppWrites(storeOf(id).read());
}

// A session loads at most MAX_APP_WRITES. Several windows together can leave more.
export function appWritesToDelete(gatewayId: string, appId: string) {
  const entries = storeOf(nameOf(gatewayId, appId)).entries(Infinity);
  for (const [key, value] of entries) if (!countStoredAppWrites(`[${value}]`)) entries.delete(key);
  return entries;
}

export function forgetConfirmedWrites(entries: ReadonlyMap<string, string>) {
  for (const [key, value] of entries) {
    const local = extraEntry(key);
    const confirmed = local?.value === value;
    if (confirmed) dropEntry(key);
    try {
      const saved = storage().getItem(key);
      if (saved !== null && (saved === value || (confirmed && saved === local.saved)))
        storage().removeItem(key);
    } catch {
      // Storage may be unavailable.
    }
  }
}

/** The app as it is open already, with version `n` read; null when either has to be read. */
export function openAlready(
  gatewayId: string,
  appId: string,
  n: number,
  pairing = "",
): OpenApp | null {
  const app = open.get(nameOf(gatewayId, appId));
  // One that keeps values starts with the newest, which another device may have set.
  if (!app || app.pairing !== pairing) return null;
  if (app.session.state.status === "closed" || !app.sources.has(n)) return null;
  return app.session.keepsValues && app.places === 0 ? null : app;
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
  const pairing = pairingOf(bridge);
  const already = openAlready(gatewayId, appId, n, pairing);
  if (already) return Promise.resolve(already);
  const asked = JSON.stringify([gatewayId, appId, n, pairing]);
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
  const pairing = pairingOf(bridge);
  const store = storeOf(id, pairing);
  const [source, detail] = await Promise.all([
    bridge.invoke({ type: "readAppSource", ...on, n }),
    bridge.invoke({ type: "readApp", ...on }),
  ]);
  const now = trial ? undefined : open.get(id);
  if (pairingOf(bridge) !== pairing || (now?.pairing && !pairing))
    throw new Error("The connection changed.");
  const { values } = detail;
  const goesOn =
    now &&
    now.pairing === pairing &&
    now.session.state.status !== "closed" &&
    (values === undefined || now.places > 0 || store.read() !== null);
  if (goesOn) {
    now.sources.set(n, source);
    return now;
  }
  now?.stop();
  const session = createAppSession({
    ...{ appId, gatewayId, link: linkOf(bridge, gatewayId, appId, pairing) },
    ...(values && { values }),
    ...(trial ? { trial: source.collections } : { store }),
  });
  function follow(state: ClawtrateState) {
    const { connection } = state;
    if (
      connection.status === "connected" &&
      connection.gatewayId === gatewayId &&
      (connection.pairingId ?? "") !== pairing
    ) {
      // Wait for a missing pairing. A different one retires even a drawn session.
      if (connection.pairingId) app.stop();
      return;
    }
    session.follow(state);
  }
  let unfollow: (() => void) | undefined;
  const app: OpenApp = {
    key: String(++made),
    pairing,
    session,
    places: 0,
    sources: new Map([[n, source]]),
    atRisk: () => (trial ? 0 : atRisk(`clawtrate.app-writes.${id}:`)),
    stop() {
      unfollow?.();
      session.close();
      if (open.get(id) === app) open.delete(id);
    },
  };
  if (!trial) open.set(id, app);
  follow(bridge.getState());
  if (session.state.status !== "closed") unfollow = bridge.subscribe(follow);
  return app;
}

/** Whether an earlier start left entries that can go by themselves. */
function leftToSend(name: string, pairing: string): boolean {
  const already = open.get(name);
  if (already && already.session.state.status !== "closed") return false;
  const kept = storeOf(name, pairing).read();
  if (!kept || !hasQueuedAppWrites(kept)) return false;
  // A saved page has no records. Leave a mixed queue for the person to open.
  const entries = JSON.parse(kept) as {
    change?: { ops?: unknown };
    refused?: unknown;
    pairing?: unknown;
  }[];
  const records = Array.isArray(entries[0]?.change?.ops);
  return entries.every(
    (entry) =>
      Array.isArray(entry.change?.ops) === records &&
      (entry.pairing === pairing ||
        (entry.pairing === undefined && typeof entry.refused === "string")),
  );
}

/** Settles once nothing of the app is on its way: all is in, was refused, or waits for the engine. */
function settled({ session }: OpenApp): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      const { status, connected, pending, unsaved } = session.state;
      if (connected && (status === "loading" || (status === "ready" && pending > unsaved))) return;
      stop();
      resolve();
    };
    const stop = session.subscribe(look);
    look();
  });
}

let sending = false;
/**
 * Sends the entries an earlier start left waiting, one app after the other, without their page
 * being opened. What the engine refuses stays kept, and the app shows it once it is opened.
 */
export async function sendKeptEntries(bridge: ClawtrateBridge): Promise<void> {
  if (sending) return;
  sending = true;
  const tried = new Set<string>();
  try {
    for (;;) {
      const { connection, apps = [], discovery } = bridge.getState();
      const { status, gatewayId } = connection;
      // Until the engine has said which apps it has, the list can be one kept from before.
      if (status !== "connected" || !gatewayId || discovery.botsRead?.gatewayId !== gatewayId)
        return;
      const names = [...extraEntries()].map(([name]) => name);
      const local = storage();
      for (let i = 0; i < local.length; i++) names.push(local.key(i) ?? "");
      const next = apps.find(({ id }) => {
        const name = nameOf(gatewayId, id);
        return (
          !tried.has(name) &&
          names.some((each) => each.startsWith(`clawtrate.app-writes.${name}:`)) &&
          leftToSend(name, pairingOf(bridge))
        );
      });
      if (!next) return;
      tried.add(nameOf(gatewayId, next.id));
      const app = await openApp(bridge, gatewayId, next.id, next.version, false).catch(() => null);
      if (!app) continue;
      await settled(app);
      drawApp(app, gatewayId, next.id)();
    }
  } catch {
    // Storage may be unavailable.
  } finally {
    sending = false;
  }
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
