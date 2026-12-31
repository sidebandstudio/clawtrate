import { execFile } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isGoogleGroup } from "../wire/frames.ts";
import type { GoogleOptions } from "./accounts.ts";
import type { GoogleToken } from "./google.ts";
import type { ConnectionKeychain } from "./keychain.ts";

interface NativeStore {
  item(action: 0 | 1 | 2, id: string, data?: Buffer): Buffer | undefined;
}

interface Settings {
  clientId?: unknown;
  clientSecret?: unknown;
  groups?: unknown;
}

/**
 * The settings the module's text `config` gives this engine. Its own client always wins. A build
 * without one may carry an `early` client, used only while `early` says this engine's home asks.
 */
export function googleConfiguration(config: string, early = false) {
  const own = JSON.parse(config) as Settings & { early?: Settings | null };
  const read = ({ clientId, clientSecret, groups }: Settings) => ({
    clientId: typeof clientId === "string" ? clientId.trim() : "",
    clientSecret: typeof clientSecret === "string" ? clientSecret.trim() : "",
    groups: Array.isArray(groups) ? groups.filter(isGoogleGroup) : [],
  });
  const settings = read(own);
  return early && !settings.clientId && own.early ? read(own.early) : settings;
}

/** The file in an engine's home that asks for the build's early client. Looked for only at start. */
export const EARLY_GOOGLE_FILE = "early-google";

/** Whether `home` holds that file: a regular one, whatever is in it, never a link or a folder. */
export function earlyGoogle(home: string): boolean {
  try {
    return lstatSync(join(home, EARLY_GOOGLE_FILE)).isFile();
  } catch {
    return false;
  }
}

/**
 * The signed module carries the public build settings, read for the engine in `home`. Reading them
 * never opens the keychain.
 */
export function macGoogle(file: string, home: string): { google?: GoogleOptions } {
  if (process.platform !== "darwin" || !existsSync(file)) return {};
  try {
    const module = { exports: {} as NativeStore & { config: string } };
    process.dlopen(module, file);
    return {
      google: {
        ...googleConfiguration(module.exports.config, earlyGoogle(home)),
        keychain: macKeychain(() => module.exports),
      },
    };
  } catch {
    // A missing or incompatible module leaves sign-in off without blocking engine startup.
    return {};
  }
}

/** Whether `list`, what `security list-keychains` printed, has the login keychain of `home`. */
export const hasLoginKeychain = (list: string, home: string): boolean =>
  ["login.keychain-db", "login.keychain"].some((name) =>
    list.split("\n").some((line) => line.trim() === `"${join(home, "Library/Keychains", name)}"`),
  );

/** Whether this session searches it. The program lists keychains: it reads no entry and asks nobody. */
const searchesLogin = async (): Promise<boolean> =>
  hasLoginKeychain(
    (await promisify(execFile)("/usr/bin/security", ["list-keychains"], { timeout: 3000 })).stdout,
    homedir(),
  );

/** An entry is said to be gone only where `searched`: a session without the login keychain finds none. */
export function macKeychain(
  load: () => NativeStore,
  searched: () => Promise<boolean> = searchesLogin,
): ConnectionKeychain<GoogleToken> {
  return {
    async get(id) {
      const data = load().item(0, id);
      if (data === undefined) {
        if (!(await searched())) throw new Error("The login keychain isn't searched here.");
        return;
      }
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
