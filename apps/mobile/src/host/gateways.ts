import {
  gatewayNameFor,
  GATEWAY_NAMES_KEY,
  readGatewayNames,
  validateGatewayUrl,
  type GatewayNames,
  type ConnectionSettings,
  type ConnectionState,
  type KeyValueStore,
} from "@clawtrate/core";

export const MAX_GATEWAYS = 8;
export const GATEWAY_LIMIT = "This iPhone can keep up to 8 gateways. Remove one to add another.";
export const GATEWAYS_KEY = "clawtrate.gateways";
const CONNECTION = "connection";

type Saved = { settings: ConnectionSettings; identities: string[]; name: string | null };
type Catalog = { last: string | null; entries: Saved[] };
export type GatewayEntry = { url: string; name: string | null };

/** Reopening a saved address must dial the exact path and query it paired on. */
export function savedConnectAddress(url: string): string {
  const input = url.endsWith("/") ? `${url}/` : url;
  if (validateGatewayUrl(input) !== url) throw new Error("Enter this gateway's address again.");
  return input;
}

function settingsOf(raw: string): ConnectionSettings {
  const value = JSON.parse(raw) as ConnectionSettings;
  validateGatewayUrl(value.url);
  if (value.token !== null && typeof value.token !== "string")
    throw new Error("Invalid saved gateway.");
  return value;
}

function parseCatalog(raw: string): Catalog {
  const kept = JSON.parse(raw) as Catalog;
  if (!Array.isArray(kept.entries) || kept.entries.length > MAX_GATEWAYS)
    throw new Error("Invalid saved gateways.");
  for (const entry of kept.entries) {
    // Earlier catalogs cached the name from the last connected hello. An
    // offline rename or clear must survive a relaunch without that old copy.
    entry.name = null;
    settingsOf(JSON.stringify(entry.settings));
    if (!Array.isArray(entry.identities) || !entry.identities.every((id) => typeof id === "string"))
      throw new Error("Invalid saved gateway identities.");
  }
  const urls = new Set(kept.entries.map((entry) => entry.settings.url));
  if (
    urls.size !== kept.entries.length ||
    (kept.last === null ? urls.size !== 0 : !urls.has(kept.last))
  )
    throw new Error("Invalid saved gateway selection.");
  return kept;
}

/** One Keychain item holds the list and its last selection. Core sees only its current record. */
export function createGatewayStore(keychain: KeyValueStore) {
  let catalog: Catalog = { last: null, entries: [] };
  let names: GatewayNames = [];
  let namesRevision = 0;
  let current: ConnectionSettings | null = null;
  let loaded = false;
  let writable = true;
  let queue: Promise<unknown> = Promise.resolve();
  let entries: GatewayEntry[] = [];
  const listeners = new Set<() => void>();
  const ordered = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  const publish = () => {
    entries = catalog.entries.map(({ settings }) => ({
      url: settings.url,
      name: gatewayNameFor(names, settings.url),
    }));
    for (const listener of listeners) listener();
  };
  const selected = (list: Catalog) =>
    list.entries.find((entry) => entry.settings.url === list.last)?.settings ?? null;
  const unavailable = () => new Error("Open Clawtrate again to verify its saved gateways.");
  const syncLegacy = async (settings: ConnectionSettings | null) => {
    const value = settings ? JSON.stringify(settings) : null;
    if ((await keychain.get(CONNECTION)) === value) return;
    if (value === null) await keychain.delete(CONNECTION);
    else await keychain.set(CONNECTION, value);
    if ((await keychain.get(CONNECTION)) !== value)
      throw new Error("Could not verify the selected gateway.");
  };
  const save = async (next: Catalog) => {
    if (!writable) throw unavailable();
    const expected = JSON.stringify(next);
    parseCatalog(expected);
    await keychain.set(GATEWAYS_KEY, expected);
    const readback = await keychain.get(GATEWAYS_KEY);
    if (readback !== expected) throw new Error("Could not verify the saved gateways.");
    const verified = parseCatalog(readback);
    await syncLegacy(selected(verified));
    catalog = verified;
    publish();
  };
  const find = (url: string) => catalog.entries.find((entry) => entry.settings.url === url);
  const identitiesToKeep = (url: string) => {
    const others = catalog.entries.filter((entry) => entry.settings.url !== url);
    return others.some((entry) => entry.identities.length === 0)
      ? null
      : others.flatMap((entry) => entry.identities);
  };
  const load = () =>
    ordered(async () => {
      if (loaded) return;
      const rawLegacy = await keychain.get(CONNECTION);
      const legacy = rawLegacy === null ? null : settingsOf(rawLegacy);
      const original = legacy && {
        settings: legacy,
        identities: legacy.gatewayId ? [legacy.gatewayId] : [],
        name: null,
      };
      try {
        const raw = await keychain.get(GATEWAYS_KEY);
        let kept: Catalog = { last: null, entries: [] };
        if (raw !== null) {
          try {
            kept = parseCatalog(raw);
          } catch (error) {
            if (!original) throw error;
            // A partial migration can be retried from the original record.
          }
        }
        if (original) {
          // The old app can change this record after a downgrade. Keep the other addresses.
          const url = original.settings.url;
          const existing = kept.entries.find((entry) => entry.settings.url === url);
          kept = {
            last: url,
            entries: existing
              ? kept.entries.map((each) =>
                  each === existing ? { ...each, settings: original.settings } : each,
                )
              : [...kept.entries, original],
          };
        }
        const settings = selected(kept);
        if (JSON.stringify(kept) !== raw && (original || raw !== null)) await save(kept);
        else {
          if (settings !== null && rawLegacy === null) await syncLegacy(settings);
          catalog = kept;
        }
      } catch (error) {
        if (!original) throw error;
        // A read failure can conceal other saved entries. Use the old selection for this launch,
        // and keep catalog writes closed until a later launch verifies the list.
        catalog = { last: original.settings.url, entries: [original] };
        writable = false;
      }
      current = selected(catalog);
      loaded = true;
      publish();
    });
  const storage: KeyValueStore = {
    get: async (key) => {
      if (key === CONNECTION)
        return ordered(async () => (current ? JSON.stringify(current) : null));
      if (key !== GATEWAY_NAMES_KEY) return keychain.get(key);
      // Core may abandon a slow startup read and start again. A late answer
      // must not replace names from a newer read or a completed rename.
      const revision = ++namesRevision;
      const raw = await keychain.get(key);
      if (revision === namesRevision) {
        names = readGatewayNames(raw);
        publish();
      }
      return raw;
    },
    set: async (key, value) => {
      if (key === GATEWAY_NAMES_KEY) {
        await keychain.set(key, value);
        namesRevision++;
        names = readGatewayNames(value);
        publish();
        return;
      }
      return key === CONNECTION
        ? ordered(async () => {
            if (!writable) throw unavailable();
            const settings = settingsOf(value);
            const existing = find(settings.url);
            if (existing) {
              await save({
                last: settings.url,
                entries: catalog.entries.map((entry) =>
                  entry === existing ? { ...entry, settings } : entry,
                ),
              });
            } else if (catalog.entries.length >= MAX_GATEWAYS) {
              throw new Error(GATEWAY_LIMIT);
            }
            // The address and any typed bootstrap token stay in memory until a paired hello.
            current = settings;
          })
        : keychain.set(key, value);
    },
    delete: (key) =>
      key === CONNECTION
        ? ordered(async () => {
            current = null;
          })
        : keychain.delete(key),
  };
  return {
    load,
    storage,
    entries: () => entries,
    writable: () => writable,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    settings: (url: string) => find(url)?.settings,
    identitiesToKeep,
    /** Identities still in use at another saved address keep their local data. */
    identitiesToErase(url: string) {
      const others = identitiesToKeep(url);
      return others ? (find(url)?.identities ?? []).filter((id) => !others.includes(id)) : [];
    },
    confirm(connection: Pick<ConnectionState, "gatewayUrl" | "gatewayId">) {
      return ordered(async () => {
        if (!writable || !current || current.url !== connection.gatewayUrl) return;
        const { gatewayId } = connection;
        const existing = find(current.url);
        const identities = existing?.identities ?? [];
        const nextIdentities =
          gatewayId && !identities.includes(gatewayId) ? [...identities, gatewayId] : identities;
        if (existing && nextIdentities === identities) return;
        const entry = { settings: current, identities: nextIdentities, name: null };
        await save({
          last: current.url,
          entries: existing
            ? catalog.entries.map((each) => (each === existing ? entry : each))
            : [...catalog.entries, entry],
        });
      });
    },
    remove(url: string) {
      return ordered(async () => {
        if (!find(url)) return;
        const entries = catalog.entries.filter((entry) => entry.settings.url !== url);
        await save({
          entries,
          last: catalog.last === url ? (entries[0]?.settings.url ?? null) : catalog.last,
        });
      });
    },
  };
}

export type GatewayStore = ReturnType<typeof createGatewayStore>;
