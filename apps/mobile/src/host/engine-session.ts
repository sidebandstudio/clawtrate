// One device-only Keychain item. Older installs kept just the first session here.
import { PIN_PATTERN, isLoopback, savedEngineUrl } from "@clawtrate/engine-client";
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
  pin?: string;
  /**
   * A Wi-Fi session's computer by its own name on the local network (`studio.local`), as its
   * welcome said it: dialled with the host's port when the host doesn't answer (#5351).
   */
  lanName?: string;
  /**
   * A Wi-Fi session's computer by the address that last answered, kept while `host` is its name:
   * the way back once that name changes (#5351).
   */
  address?: string;
  name: string;
  engineId?: string;
  /** A fresh code changes the device id. Drafts, files and app entries stay under the first one. */
  kept?: { id: string; legacy: boolean };
};

/** A computer's own name on the local network, as the engine says it (`lan/name.ts`). */
export const LAN_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/;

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
export function sessionScope({
  engineId,
  id,
  kept,
}: Pick<EngineSession, "engineId" | "id" | "kept">): string {
  const first = kept?.id ?? id;
  return engineId && !kept?.legacy ? JSON.stringify([engineId, first]) : first;
}

// A Wi-Fi token never occupies the old token field. An older app, or a record that lost the
// pin, must go back to setup rather than opening this session on an ordinary socket.
function stored({ pin, token, ...rest }: EngineSession) {
  return pin === undefined ? { ...rest, token } : { ...rest, wifi: { pin, token } };
}

function sessionsIn(value: unknown): EngineSession[] {
  if (!value || typeof value !== "object" || "pin" in value) return [];
  const { host, id, name, engineId, kept } = value as Partial<EngineSession>;
  const valid = (part: unknown): part is string => typeof part === "string" && part !== "";
  if (!valid(host) || !valid(id) || !valid(name) || (engineId !== undefined && !valid(engineId)))
    return [];
  if (kept !== undefined && (!valid(kept?.id) || typeof kept.legacy !== "boolean")) return [];
  const base = {
    host,
    id,
    name,
    ...(engineId !== undefined && { engineId }),
    ...(kept && { kept }),
  };
  if ("wifi" in value) {
    const wifi = value.wifi;
    if (
      "token" in value ||
      isLoopback(host) ||
      !wifi ||
      typeof wifi !== "object" ||
      !("pin" in wifi) ||
      !valid(wifi.pin) ||
      !PIN_PATTERN.test(wifi.pin) ||
      !("token" in wifi) ||
      !valid(wifi.token)
    )
      return [];
    // One kept before the name or the address, or a damaged one, leaves the session without it.
    const { lanName, address } = value as Partial<EngineSession>;
    const named = typeof lanName === "string" && LAN_NAME.test(lanName) && { lanName };
    const beside = typeof address === "string" &&
      savedEngineUrl(address, false) !== null && { address };
    return [{ ...base, pin: wifi.pin, token: wifi.token, ...named, ...beside }];
  }
  return "token" in value && valid(value.token) ? [{ ...base, token: value.token }] : [];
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
      const saved = Array.isArray(parsed) ? parsed.flatMap(sessionsIn) : sessionsIn(parsed);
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
      // By its token alone: a Wi-Fi session's host moves to the address that last answered.
      const index = old ? saved.findIndex((each) => each.token === old.token) : -1;
      if (index >= 0) saved.splice(index, 1, ...(next ? [next] : []));
      else if (next) saved.push(next);
      if (!saved.length) await keychain.deleteItemAsync(item, options);
      else await keychain.setItemAsync(item, JSON.stringify(saved.map(stored)), options);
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
