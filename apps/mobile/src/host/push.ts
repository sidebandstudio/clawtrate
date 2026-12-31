// Notifications while the app is closed (docs/design/push.md): the sender this phone registers
// with, and what iOS answers about them. A build names the sender in
// `EXPO_PUBLIC_CLAWTRATE_PUSH_URL`, which Expo's bundler writes into the app. In the Simulator, a
// check names a stand-in on loopback in the app's environment instead, as `dev-engine.ts` does. A
// build with neither asks for nothing and registers nothing.

import type { KeyValueStore } from "@clawtrate/core";
import type { Widgets } from "../widgets.ts";
import type { SimulatorCheck } from "./dev-engine.ts";

export const DEV_PUSH_URL = "CLAWTRATE_PUSH_URL";

export type Permission = "undetermined" | "granted" | "denied";

/** What the sender's `/register` takes: this install's APNs token and the environment it is for. */
export type ApnsRegistration = { apnsToken: string; environment: "development" | "production" };

export type DeliveredAlert = { date: number; payload: unknown; dismiss(): Promise<void> };

export type PushSystem = {
  permission(): Promise<Permission>;
  /** The system's dialog, for alerts, sounds and the badge, and its answer. */
  ask(): Promise<Permission>;
  registration(token?: string): Promise<ApnsRegistration>;
  delivered?(): Promise<DeliveredAlert[]>;
};

/**
 * This install's key for its notifications' briefs (modules/clawtrate-briefs), in a build made with
 * `EXPO_PUBLIC_CLAWTRATE_BRIEFS` (config/with-briefs.mjs). Its private half stays in the keychain.
 */
export type Briefs = {
  /** The key the engine seals briefs to, as `device.push.set` takes it: made the first time. */
  key(): Promise<{ p256dh: string; auth: string }>;
  /**
   * What the extension titles an engine's notifications with, beside every other paired engine's:
   * `{ engineId, names: { [botId]: name } }`.
   */
  names(engineId: string, json: string): Promise<void>;
  /** A removed engine's names go. */
  forgetNames(engineId: string): Promise<void>;
  /** The key and every engine's names go, so no brief sealed before can be read. */
  forget(): Promise<void>;
};

export type PushHost = {
  sender: string;
  system: PushSystem;
  briefs: Briefs | null;
  widgets?: Pick<Widgets, "showWords" | "widgetPush" | "widgetToken" | "addListener">;
  /**
   * Where the phone keeps the address the sender answered: this device's Keychain alone, never
   * backed up or synced, so a phone restored from a backup can't take over this one's alerts.
   */
  keychain: KeyValueStore;
};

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
export type Tap = { engineId: string; botId: string; taskId: string; appId?: string; say?: string };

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

/** The category the sender gives an approval this phone may answer (packages/push-sender). */
export const APPROVAL_CATEGORY = "approval";

/**
 * The approval's two answers on its notification, neither opening the app. "Allow" asks for the
 * phone to be unlocked first; "Always allow" is chosen with the card in view, never here.
 */
export const APPROVAL_ACTIONS = [
  {
    identifier: "allow",
    buttonTitle: "Allow",
    options: { opensAppToForeground: false, isAuthenticationRequired: true },
  },
  {
    identifier: "deny",
    buttonTitle: "Don't allow",
    options: { opensAppToForeground: false, isAuthenticationRequired: false },
  },
] as const;

/** An approval answered from its notification: which one, and the card's decision. */
export type NoticeAnswer = Tap & {
  turnId: string;
  requestId: string;
  decision: "allow-once" | "deny";
};

const DECISIONS: Record<string, NoticeAnswer["decision"]> = { allow: "allow-once", deny: "deny" };

/** The answer an action on a notification gives, or null for a tap or what isn't the sender's. */
export function noticeAnswerOf(action: string, payload: unknown): NoticeAnswer | null {
  const tap = tapOf(payload);
  if (tap === null || !Object.hasOwn(DECISIONS, action)) return null;
  const { turnId, requestId } = payload as Record<string, unknown>;
  const id = (value: unknown): value is string => typeof value === "string" && value !== "";
  if (!id(turnId) || !id(requestId)) return null;
  return { ...tap, turnId, requestId, decision: DECISIONS[action]! };
}

/** Approvals answered from their notifications, and the note that says when one couldn't be. */
export type NoticeAnswers = {
  /** The answer that launched the app in the background, once: a later call has none. */
  launched(): NoticeAnswer | null;
  listen(listener: (answer: NoticeAnswer) => void): () => void;
  /** A notification in `words` that opens the approval's task when tapped. */
  couldNot(answer: NoticeAnswer, words: string): Promise<void>;
};
