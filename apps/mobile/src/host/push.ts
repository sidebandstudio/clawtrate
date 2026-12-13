// Notifications while the app is closed (docs/design/push.md): the sender this phone registers
// with, and what iOS answers about them. A build names the sender in
// `EXPO_PUBLIC_CLAWTRATE_PUSH_URL`, which Expo's bundler writes into the app. In the Simulator, a
// check names a stand-in on loopback in the app's environment instead, as `dev-engine.ts` does. A
// build with neither asks for nothing and registers nothing.
//
// What the notification service extension reads is shared with it through the keychain: this
// install's key for the briefs the engine seals to it (design 3.3, option B), the "Show what bots
// say" switch, and the bots' names it titles a notification with. The extension runs while the
// phone is locked, so those items are readable after the first unlock, and never leave the device.

import { p256 } from "@noble/curves/nist.js";
import { fromBase64, noticeName, toBase64 } from "@clawtrate/core";
import type { SimulatorCheck } from "./dev-engine.ts";
import type { SecureStoreLike } from "./keychain.ts";

export const DEV_PUSH_URL = "CLAWTRATE_PUSH_URL";

export type Permission = "undetermined" | "granted" | "denied";

/** What the sender's `/register` takes: this install's APNs token and the environment it is for. */
export type ApnsRegistration = { apnsToken: string; environment: "development" | "production" };

export type PushSystem = {
  permission(): Promise<Permission>;
  /** The system's dialog, for alerts, sounds and the badge, and its answer. */
  ask(): Promise<Permission>;
  /** Null where the app can't tell which APNs environment its token is for. */
  registration(): Promise<ApnsRegistration | null>;
};

export type PushHost = { sender: string; system: PushSystem; share: PushShare };

/**
 * The App Group the app and its notification service extension share, used as their keychain
 * access group. `config/with-notification-service.mjs` and `NotificationService.swift` name it too.
 */
export const PUSH_GROUP = "group.dev.clawtrate.mobile";
export const PUSH_SERVICE = "dev.clawtrate.mobile.push";
/** This install's private key and auth secret, as JSON of base64: `{ d, auth }`. */
export const BRIEF_KEY_ITEM = "brief-key";
/** "on" while "Show what bots say" is on; absent while it is off, as it starts. */
export const SHOW_WORDS_ITEM = "show-words";
/** The bots' names by engine and bot id, as JSON: `{ [engineId]: { [botId]: name } }`. */
export const BOT_NAMES_ITEM = "bot-names";

/** The key the engine seals briefs to, as Web Push names it: base64url. */
export type PushKey = { p256dh: string; auth: string };

export type PushShare = {
  /** This install's key, made the first time it is asked for. */
  key(): Promise<PushKey>;
  showWords(): Promise<boolean>;
  setShowWords(on: boolean): Promise<void>;
  /** Replaces the names kept for `engineId`'s bots. */
  setNames(engineId: string, names: Readonly<Record<string, string>>): Promise<void>;
};

const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function createPushShare(
  keychain: SecureStoreLike,
  /** After the first unlock, this device only. */
  accessible: number,
  /** The system's cryptographic random source. */
  randomBytes: (count: number) => Uint8Array,
): PushShare {
  const options = {
    keychainService: PUSH_SERVICE,
    keychainAccessible: accessible,
    accessGroup: PUSH_GROUP,
  };
  let loaded: Promise<PushKey> | null = null;
  const load = async (): Promise<PushKey> => {
    const saved = await keychain.getItemAsync(BRIEF_KEY_ITEM, options);
    let d: Uint8Array | null;
    let auth: Uint8Array | null;
    if (saved === null) {
      // Only an absent key is made anew: a read that fails rejects, and the engine keeps the old.
      do d = randomBytes(32);
      while (!p256.utils.isValidSecretKey(d));
      auth = randomBytes(16);
      const made = { d: toBase64(d), auth: toBase64(auth) };
      await keychain.setItemAsync(BRIEF_KEY_ITEM, JSON.stringify(made), options);
    } else {
      const kept = JSON.parse(saved) as { d: string; auth: string };
      [d, auth] = [fromBase64(kept.d), fromBase64(kept.auth)];
      if (d?.length !== 32 || auth?.length !== 16) throw new Error("The brief key is unreadable.");
    }
    return { p256dh: base64url(p256.getPublicKey(d, false)), auth: base64url(auth) };
  };
  return {
    key: () =>
      (loaded ??= load().catch((error: unknown) => {
        loaded = null;
        throw error;
      })),
    showWords: async () => (await keychain.getItemAsync(SHOW_WORDS_ITEM, options)) === "on",
    setShowWords: (on) =>
      on
        ? keychain.setItemAsync(SHOW_WORDS_ITEM, "on", options)
        : keychain.deleteItemAsync(SHOW_WORDS_ITEM, options),
    async setNames(engineId, names) {
      const saved = await keychain.getItemAsync(BOT_NAMES_ITEM, options);
      const all = saved === null ? {} : (JSON.parse(saved) as Record<string, unknown>);
      // Cleaned as a desktop notice's name is: one line, nothing that reorders it.
      const clean = Object.fromEntries(
        Object.entries(names).flatMap(([id, name]) => {
          const shown = noticeName(name);
          return shown === null ? [] : [[id, shown]];
        }),
      );
      await keychain.setItemAsync(
        BOT_NAMES_ITEM,
        JSON.stringify({ ...all, [engineId]: clean }),
        options,
      );
    },
  };
}

/**
 * The APNs environment this install's token is for: the one its provisioning profile names. The
 * Simulator has no profile, and its tokens are the sandbox's.
 */
export function apnsEnvironment(
  profile: string | null,
  simulator: boolean,
): ApnsRegistration["environment"] | null {
  if (profile === "development" || profile === "production") return profile;
  return simulator ? "development" : null;
}

const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/** The sender the build names, an https address, else the Simulator's stand-in; else none. */
export function pushSender(built: string | undefined, device: SimulatorCheck): string | null {
  if (built?.startsWith("https://")) return built;
  if (!device.isSimulator()) return null;
  const standIn = device.simulatorEnvironment(DEV_PUSH_URL);
  return typeof standIn === "string" && LOOPBACK_URL.test(standIn) ? standIn : null;
}
