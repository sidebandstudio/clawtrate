// One device-only Keychain item. Older installs kept just the first session here.
import { keptMachine } from "../kept-machine.ts";
import type { ReadsStore } from "../reads.ts";
import { itemName, STATE_SERVICE, type KeychainOptions } from "./keychain.ts";

export const ENGINE_SESSION_KEY = "clawtrate.engine";
/** Set in the app's settings once this install has let go of any session from before it. */
export const INSTALLED_KEY = "clawtrate.installed";

export type EngineSession = {
  host: string;
  id: string;
  token: string;
  name: string;
  engineId?: string;
};

/** The part of expo-secure-store the session uses: a read at launch, and writes. */
export type SessionKeychain = {
  getItem(key: string, options: KeychainOptions): string | null;
  setItemAsync(key: string, value: string, options: KeychainOptions): Promise<void>;
  deleteItemAsync(key: string, options: KeychainOptions): Promise<void>;
};

export type EngineSessions = ReturnType<typeof createEngineSessions>;

/**
 * What a session's drafts and kept name are filed under. Existing pairings used just the device
 * id; newer ones add the engine's, as two engines may issue the same device id.
 */
export const sessionScope = ({ engineId, id }: Pick<EngineSession, "engineId" | "id">): string =>
  engineId ? JSON.stringify([engineId, id]) : id;

function session(value: unknown): value is EngineSession {
  if (!value || typeof value !== "object") return false;
  const { host, id, token, name, engineId } = value as Partial<EngineSession>;
  const valid = (part: unknown) => typeof part === "string" && part !== "";
  return [host, id, token, name].every(valid) && (engineId === undefined || valid(engineId));
}

export function createEngineSessions(
  keychain: SessionKeychain,
  accessible: number,
  learn: (key: string, value: string | null) => void,
  settings: Pick<ReadsStore, "get" | "set">,
) {
  const options = { keychainService: STATE_SERVICE, keychainAccessible: accessible };
  const item = itemName(ENGINE_SESSION_KEY);
  const installed = () => {
    stale = false;
    settings.set(INSTALLED_KEY, "1");
  };
  const parse = (): EngineSession[] => {
    const raw = keychain.getItem(item, options);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      const saved = Array.isArray(parsed)
        ? parsed.filter(session)
        : session(parsed)
          ? [parsed]
          : [];
      for (const each of saved) learn(ENGINE_SESSION_KEY, JSON.stringify(each));
      return saved;
    } catch {
      return [];
    }
  };
  // iOS deletes an app's settings with it, but keeps its Keychain items: a reinstall starts at
  // the welcome, and until the old item is gone nothing of it is read. An update from a version
  // without the marker still has the name a joined machine gave, kept in those settings.
  let stale = false;
  if (settings.get(INSTALLED_KEY) === null) {
    stale = !parse().some((each) => keptMachine(settings, sessionScope(each)) !== null);
    if (!stale) installed();
  }
  const read = (): EngineSession[] => (stale ? [] : parse());
  // A remote revocation can arrive while another machine is being paired or forgotten.
  let writing = stale
    ? keychain.deleteItemAsync(item, options).then(installed, () => {})
    : Promise.resolve();
  const change = (old?: EngineSession, next?: EngineSession) => {
    const write = writing.then(async () => {
      const saved = read();
      const index = old
        ? saved.findIndex((each) => each.host === old.host && each.token === old.token)
        : -1;
      if (index >= 0) saved.splice(index, 1, ...(next ? [next] : []));
      else if (next) saved.push(next);
      if (!saved.length) await keychain.deleteItemAsync(item, options);
      else await keychain.setItemAsync(item, JSON.stringify(saved), options);
      // The write replaced the whole item, a stale one with it.
      if (stale) installed();
    });
    writing = write.catch(() => {});
    return write;
  };
  return {
    read,
    save(next: EngineSession, old?: EngineSession) {
      learn(ENGINE_SESSION_KEY, JSON.stringify(next));
      return change(old, next);
    },
    forget: (old: EngineSession) => change(old),
  };
}
