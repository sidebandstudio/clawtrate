import { existsSync } from "node:fs";
import { isGoogleGroup } from "../wire/frames.ts";
import type { GoogleOptions } from "./accounts.ts";
import type { GoogleToken } from "./google.ts";
import type { ConnectionKeychain } from "./keychain.ts";

interface NativeStore {
  item(action: 0 | 1 | 2, id: string, data?: Buffer): Buffer | undefined;
}

export function googleConfiguration(config: string) {
  const { clientId, groups } = JSON.parse(config) as { clientId?: unknown; groups?: unknown };
  return {
    clientId: typeof clientId === "string" ? clientId.trim() : "",
    groups: Array.isArray(groups) ? groups.filter(isGoogleGroup) : [],
  };
}

/** The signed module carries the public build settings. Reading them never opens the keychain. */
export function macGoogle(file: string): { google?: GoogleOptions } {
  if (process.platform !== "darwin" || !existsSync(file)) return {};
  try {
    const module = { exports: {} as NativeStore & { config: string } };
    process.dlopen(module, file);
    return {
      google: {
        ...googleConfiguration(module.exports.config),
        keychain: macKeychain(() => module.exports),
      },
    };
  } catch {
    // A missing or incompatible module leaves sign-in off without blocking engine startup.
    return {};
  }
}

export function macKeychain(load: () => NativeStore): ConnectionKeychain<GoogleToken> {
  return {
    async get(id) {
      const data = load().item(0, id);
      if (data === undefined) return;
      try {
        return JSON.parse(data.toString()) as GoogleToken;
      } finally {
        data.fill(0);
      }
    },
    async set(id, value) {
      const data = Buffer.from(JSON.stringify(value));
      try {
        load().item(1, id, data);
      } finally {
        data.fill(0);
      }
    },
    async delete(id) {
      load().item(2, id);
    },
  };
}
