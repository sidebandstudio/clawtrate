// The offer to ask a bot to set itself up (#1743): made when a bot's first job is saved in its
// Settings, shown under the job there and as a line in its main conversation, until the person
// asks or says not now; then never again for that job. Kept on this device, per gateway (its
// identity) and bot, as a digest of the job it was made for, never the job's text: it outlives
// another tab, another bot, the pane closed, a reconnect and a restart. While it is offered, a
// change of the job here moves it to the new job. Once asked or declined, a later change here
// doesn't offer again; a bot whose job is gone and is set here again has a first job again.

import type { GatewayStamp } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { readPreference, writePreference } from "../preferences.ts";
import { contentDigest } from "../work/artifact.ts";

/** The offers kept for one gateway, the newest last; the oldest goes past this. */
export const MAX_SETUP_OFFERS = 32;

export const NOT_NOW = "Not now";
/** What the line and the row say once an ask couldn't be sent: nothing went, nothing will by itself. */
export const notSentWords = (bot: string) => `Couldn't send it, so ${bot} wasn't asked.`;

type Offer = { bot: string; job: string };
/** Where an ask stands while the app runs: going, or refused (the offer is kept again then). */
type Asking = "sending" | "failed";
export type OfferState = "offered" | Asking;

/** The gateway an offer belongs to: the identity its job was read on. Null without one. */
export const offerScope = (stamp: Pick<GatewayStamp, "gatewayId"> | null | undefined) =>
  stamp?.gatewayId ? `gateway:${stamp.gatewayId}` : null;

const key = (scope: string) => `setup-offers:${scope}`;
export const jobDigest = (job: string) => contentDigest(new TextEncoder().encode(job));

function read(scope: string): Offer[] {
  try {
    const parsed: unknown = JSON.parse(readPreference(key(scope)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (each): each is Offer =>
        typeof each?.bot === "string" && typeof each?.job === "string" && each.bot !== "",
    );
  } catch {
    return [];
  }
}

function write(scope: string, offers: Offer[]): void {
  writePreference(key(scope), offers.length ? JSON.stringify(offers) : null);
}

// What this window knows of asks under way, by gateway and bot: one entry for each bot with an
// offer, removed when the ask is sent or the offer declined.
const asking = new Map<string, Asking>();
const askingKey = (scope: string, botId: string) => `${scope}\n${botId}`;
let version = 0;
const listeners = new Set<() => void>();
function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Offer to ask `botId` to set itself up for `job`, replacing any offer it had. */
export function offerSetup(scope: string, botId: string, job: string): void {
  const kept = read(scope).filter((each) => each.bot !== botId);
  write(scope, [...kept, { bot: botId, job: jobDigest(job) }].slice(-MAX_SETUP_OFFERS));
  asking.delete(askingKey(scope, botId));
  changed();
}

/** Where the offer for `botId`'s current `job` stands; null when there is none for that job. */
export function setupOffer(
  scope: string | null,
  botId: string,
  job: string | null | undefined,
): OfferState | null {
  if (scope === null) return null;
  const now = asking.get(askingKey(scope, botId));
  if (now === "sending") return now;
  if (!job) return null;
  const digest = jobDigest(job);
  if (!read(scope).some((each) => each.bot === botId && each.job === digest)) return null;
  return now ?? "offered";
}

export function useSetupOffer(
  scope: string | null,
  botId: string,
  job: string | null | undefined,
): OfferState | null {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return setupOffer(scope, botId, job);
}

/** "Not now": not offered again for this job. */
export function declineSetup(scope: string, botId: string): void {
  write(
    scope,
    read(scope).filter((each) => each.bot !== botId),
  );
  asking.delete(askingKey(scope, botId));
  changed();
}

/**
 * The ask is being sent: the offer is no longer kept, so a restart now never offers it again and
 * nothing is sent twice. Its buttons wait for the answer.
 */
export function askingSetup(scope: string, botId: string): void {
  write(
    scope,
    read(scope).filter((each) => each.bot !== botId),
  );
  asking.set(askingKey(scope, botId), "sending");
  changed();
}

/** The answer: sent, and the offer is gone; or not, and it is offered again, saying so. */
export function setupAsked(scope: string, botId: string, job: string, sent: boolean): void {
  if (sent) {
    asking.delete(askingKey(scope, botId));
    changed();
    return;
  }
  const kept = read(scope).filter((each) => each.bot !== botId);
  write(scope, [...kept, { bot: botId, job: jobDigest(job) }].slice(-MAX_SETUP_OFFERS));
  asking.set(askingKey(scope, botId), "failed");
  changed();
}
