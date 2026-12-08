// The engine session this phone joined by a code: the host it paired through, the device id and
// token the engine handed over once, and the name the phone gave. One Keychain item beside the saved gateways and their device
// tokens, never synced or restored to another device, and read at launch before anything is
// dialled, as T3 Code's phone reads its connection catalog (`apps/mobile-nitro/src/connection/storage.ts`).

import { itemName, STATE_SERVICE, type KeychainOptions } from "./keychain.ts";

export const ENGINE_SESSION_KEY = "clawtrate.engine";

/** The host it paired through, the device session, and the name this phone gave the engine. */
export type EngineSession = { host: string; id: string; token: string; name: string };

/** The part of expo-secure-store the session uses: a read at launch, and writes. */
export type SessionKeychain = {
  getItem(key: string, options: KeychainOptions): string | null;
  setItemAsync(key: string, value: string, options: KeychainOptions): Promise<void>;
  deleteItemAsync(key: string, options: KeychainOptions): Promise<void>;
};

export type EngineSessions = ReturnType<typeof createEngineSessions>;

function sessionOf(raw: string | null): EngineSession | null {
  if (raw === null) return null;
  try {
    const { host, id, token, name } = JSON.parse(raw) as Partial<EngineSession>;
    if ([host, id, token, name].every((part) => typeof part === "string" && part !== ""))
      return { host: host!, id: id!, token: token!, name: name! };
  } catch {
    // A record that doesn't read is no session: the phone joins again.
  }
  return null;
}

export function createEngineSessions(
  keychain: SessionKeychain,
  accessible: number,
  learn: (key: string, value: string | null) => void,
) {
  const options = { keychainService: STATE_SERVICE, keychainAccessible: accessible };
  const item = itemName(ENGINE_SESSION_KEY);
  return {
    read(): EngineSession | null {
      const raw = keychain.getItem(item, options);
      learn(ENGINE_SESSION_KEY, raw);
      return sessionOf(raw);
    },
    async save(session: EngineSession): Promise<void> {
      const raw = JSON.stringify(session);
      learn(ENGINE_SESSION_KEY, raw);
      await keychain.setItemAsync(item, raw, options);
    },
    forget: () => keychain.deleteItemAsync(item, options),
  };
}
