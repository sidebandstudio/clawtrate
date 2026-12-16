// Notifications while the app is closed (docs/design/push.md): the sender this phone registers
// with, and what iOS answers about them. A build names the sender in
// `EXPO_PUBLIC_CLAWTRATE_PUSH_URL`, which Expo's bundler writes into the app. In the Simulator, a
// check names a stand-in on loopback in the app's environment instead, as `dev-engine.ts` does. A
// build with neither asks for nothing and registers nothing.

import type { SimulatorCheck } from "./dev-engine.ts";

export const DEV_PUSH_URL = "CLAWTRATE_PUSH_URL";

export type Permission = "undetermined" | "granted" | "denied";

/** What the sender's `/register` takes: this install's APNs token and the environment it is for. */
export type ApnsRegistration = { apnsToken: string; environment: "development" | "production" };

export type PushSystem = {
  permission(): Promise<Permission>;
  /** The system's dialog, for alerts, sounds and the badge, and its answer. */
  ask(): Promise<Permission>;
  registration(): Promise<ApnsRegistration>;
};

/**
 * This install's key for its notifications' briefs (modules/clawtrate-briefs), in a build made with
 * `EXPO_PUBLIC_CLAWTRATE_BRIEFS` (config/with-briefs.mjs). Its private half stays in the keychain.
 */
export type Briefs = {
  /** The key the engine seals briefs to, as `device.push.set` takes it: made the first time. */
  key(): Promise<{ p256dh: string; auth: string }>;
  /** What the extension titles a notification with: `{ engineId, names: { [botId]: name } }`. */
  names(json: string): Promise<void>;
  /** The key and the names go, so no brief sealed before can be read. */
  forget(): Promise<void>;
};

export type PushHost = { sender: string; system: PushSystem; briefs: Briefs | null };

const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/** The sender the build names, an https address, else the Simulator's stand-in; else none. */
export function pushSender(built: string | undefined, device: SimulatorCheck): string | null {
  if (built?.startsWith("https://")) return built;
  if (!device.isSimulator()) return null;
  const standIn = device.simulatorEnvironment(DEV_PUSH_URL);
  return typeof standIn === "string" && LOOPBACK_URL.test(standIn) ? standIn : null;
}

/**
 * The APNs environment of this install's token: the `aps-environment` its embedded profile names.
 * Apple removes the profile from a build it distributes, TestFlight's included, and signs that
 * build for production; a Simulator build has no profile either, and its tokens are the sandbox's.
 */
export function apnsEnvironment(
  entitlement: ApnsRegistration["environment"] | null,
  device: Pick<SimulatorCheck, "isSimulator">,
): ApnsRegistration["environment"] {
  return entitlement ?? (device.isSimulator() ? "development" : "production");
}

/** What a tapped notification names: the sender's custom keys (docs/design/push.md, 4.3). */
export type Tap = { engineId: string; botId: string; taskId: string };

/** The taps that open the app: the one that launched it, then each while it runs. */
export type Taps = {
  /** The tap that launched the app, once: a later call has none. */
  launched(): Tap | null;
  listen(listener: (tap: Tap) => void): () => void;
};

/** The ids a notification's payload carries, or null when it isn't the sender's. */
export function tapOf(payload: unknown): Tap | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { engineId, botId, taskId } = payload as Record<string, unknown>;
  const id = (value: unknown): value is string => typeof value === "string" && value !== "";
  return id(engineId) && id(botId) && id(taskId) ? { engineId, botId, taskId } : null;
}
