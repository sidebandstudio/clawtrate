import {
  validateGatewayUrl,
  type ConnectionSettings,
  type ConnectionState,
  type KeyValueStore,
} from "@clawtrate/core";

export const MAX_GATEWAYS = 8;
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

/** One Keychain item holds the list and its last selection. Core sees only its current record. */
export function createGatewayStore(keychain: KeyValueStore) {
  let catalog: Catalog = { last: null, entries: [] };
  let current: ConnectionSettings | null = null;
  let loaded = false;
  let queue: Promise<unknown> = Promise.resolve();
  let entries: GatewayEntry[] = [];
  const listeners = new Set<() => void>();
  const ordered = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  const publish = () => {
    entries = catalog.entries.map(({ settings, name }) => ({ url: settings.url, name }));
    for (const listener of listeners) listener();
  };
  const save = async (next: Catalog) => {
    await keychain.set(GATEWAYS_KEY, JSON.stringify(next));
    catalog = next;
    publish();
  };
  const find = (url: string) => catalog.entries.find((entry) => entry.settings.url === url);
  const load = () =>
    ordered(async () => {
      if (loaded) return;
      const raw = await keychain.get(GATEWAYS_KEY);
      const legacy = await keychain.get(CONNECTION);
      if (raw !== null) {
        const kept = JSON.parse(raw) as Catalog;
        if (!Array.isArray(kept.entries) || kept.entries.length > MAX_GATEWAYS)
          throw new Error("Invalid saved gateways.");
        for (const entry of kept.entries) {
          settingsOf(JSON.stringify(entry.settings));
          if (
            !Array.isArray(entry.identities) ||
            !entry.identities.every((id) => typeof id === "string")
          )
            throw new Error("Invalid saved gateway identities.");
        }
        const urls = new Set(kept.entries.map((entry) => entry.settings.url));
        if (
          urls.size !== kept.entries.length ||
          (kept.last === null ? urls.size !== 0 : !urls.has(kept.last))
        )
          throw new Error("Invalid saved gateway selection.");
        catalog = kept;
      } else if (legacy !== null) {
        const settings = settingsOf(legacy);
        await save({
          last: settings.url,
          entries: [
            { settings, identities: settings.gatewayId ? [settings.gatewayId] : [], name: null },
          ],
        });
      }
      if (legacy !== null) await keychain.delete(CONNECTION);
      current =
        catalog.entries.find((entry) => entry.settings.url === catalog.last)?.settings ?? null;
      loaded = true;
      publish();
    });
  const storage: KeyValueStore = {
    get: (key) =>
      key === CONNECTION
        ? ordered(async () => (current ? JSON.stringify(current) : null))
        : keychain.get(key),
    set: (key, value) =>
      key === CONNECTION
        ? ordered(async () => {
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
              throw new Error("This iPhone can keep up to 8 gateways. Remove one to add another.");
            }
            // The address and any typed bootstrap token stay in memory until a paired hello.
            current = settings;
          })
        : keychain.set(key, value),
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
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    settings: (url: string) => find(url)?.settings,
    /** Identities still in use at another saved address keep their local data. */
    identitiesToErase(url: string) {
      const others = new Set(
        catalog.entries
          .filter((entry) => entry.settings.url !== url)
          .flatMap((entry) => entry.identities),
      );
      return (find(url)?.identities ?? []).filter((id) => !others.has(id));
    },
    confirm(connection: Pick<ConnectionState, "gatewayUrl" | "gatewayId" | "gatewayName">) {
      return ordered(async () => {
        if (!current || current.url !== connection.gatewayUrl) return;
        const { gatewayId, gatewayName } = connection;
        const existing = find(current.url);
        const identities = existing?.identities ?? [];
        const nextIdentities =
          gatewayId && !identities.includes(gatewayId) ? [...identities, gatewayId] : identities;
        if (existing && existing.name === gatewayName && nextIdentities === identities) return;
        const entry = { settings: current, identities: nextIdentities, name: gatewayName };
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
