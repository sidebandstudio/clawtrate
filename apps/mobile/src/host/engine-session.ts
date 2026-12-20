// One device-only Keychain item. Older installs kept just the first session here.
import { itemName, STATE_SERVICE, type KeychainOptions } from "./keychain.ts";

export const ENGINE_SESSION_KEY = "clawtrate.engine";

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
) {
  const options = { keychainService: STATE_SERVICE, keychainAccessible: accessible };
  const item = itemName(ENGINE_SESSION_KEY);
  const read = (): EngineSession[] => {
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
  // A remote revocation can arrive while another machine is being paired or forgotten.
  let writing = Promise.resolve();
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
