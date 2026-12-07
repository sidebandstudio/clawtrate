// The offer to ask a bot to set itself up (#1743): made when a bot's first job is saved in its
// Settings, shown under the job there and as a line in its main conversation, until the person
// asks or says not now; then never again for that job. Kept on this device, per gateway (its
// identity) and bot, as a digest of the job it was made for, never the job's text: it outlives
// another tab, another bot, the pane closed, a reconnect and a restart. While it is offered, a
// change of the job here moves it to the new job. Once asked or declined, a later change here
// doesn't offer again; a bot whose job is gone and is set here again has a first job again.
// An offer is for the bot the gateway made (its creation record), so one deleted and remade under
// the same id has none, and it goes once a list read on that gateway no longer holds the bot (#1750).

import { randomId, type Bot, type GatewayStamp, type Transcript } from "@clawtrate/core";
import type { SetupAsk } from "./setup-ask.ts";
import { useSyncExternalStore } from "react";
import { readPreference, writePreference } from "../preferences.ts";
import { contentDigest } from "../work/artifact.ts";

/** The offers kept for one gateway, the newest last; the oldest goes past this. */
export const MAX_SETUP_OFFERS = 32;

export const NOT_NOW = "Not now";
/** What the line and the row say once an ask couldn't be sent: nothing went, nothing will by itself. */
export const notSentWords = (bot: string) => `Couldn't send it, so ${bot} wasn't asked.`;

/**
 * `id` is the ask's message id, made at its first press and kept for every press after, here, in
 * another window or after a restart, so the gateway takes it once. `made` is the bot's creation
 * record when the gateway keeps one.
 */
type Offer = { bot: string; job: string; id?: string; made?: number };
type OfferBot = Pick<Bot, "id" | "createdAt">;
const sameBot = (offer: Offer, bot: OfferBot) =>
  offer.bot === bot.id && offer.made === bot.createdAt;
/** Where an ask stands while the app runs: going, or refused (the offer is still kept then). */
type Asking = "sending" | "failed";
export type OfferState = "offered" | Asking;

/** The gateway an offer belongs to: the identity its job was read on. Null without one. */
export const offerScope = (stamp: Pick<GatewayStamp, "gatewayId"> | null | undefined) =>
  stamp?.gatewayId ? `gateway:${stamp.gatewayId}` : null;

const key = (scope: string) => `setup-offers:${scope}`;
export const jobDigest = (job: string) => contentDigest(new TextEncoder().encode(job));

// The same offers in this window, only where storage didn't take them (a private window, blocked
// site data): then they last until the app quits. Where it did, what is stored is all there is, so
// an offer another window took out is gone here too. One entry a gateway.
const memory = new Map<string, Offer[]>();

function read(scope: string): Offer[] {
  const raw = readPreference(key(scope));
  if (raw === null) return memory.get(scope) ?? [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (each): each is Offer =>
        typeof each?.bot === "string" &&
        typeof each?.job === "string" &&
        each.bot !== "" &&
        (each.id === undefined || typeof each.id === "string") &&
        (each.made === undefined || typeof each.made === "number"),
    );
  } catch {
    return [];
  }
}

function write(scope: string, offers: Offer[]): void {
  const value = offers.length ? JSON.stringify(offers) : null;
  writePreference(key(scope), value);
  if (value !== null && readPreference(key(scope)) !== value) memory.set(scope, offers);
  else memory.delete(scope);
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

/** Offer to ask `bot` to set itself up for `job`, replacing any offer it had. */
export function offerSetup(scope: string, bot: OfferBot, job: string): void {
  const kept = read(scope).filter((each) => each.bot !== bot.id);
  const offer: Offer = {
    bot: bot.id,
    job: jobDigest(job),
    ...(bot.createdAt === undefined ? {} : { made: bot.createdAt }),
  };
  write(scope, [...kept, offer].slice(-MAX_SETUP_OFFERS));
  asking.delete(askingKey(scope, bot.id));
  changed();
}

/** Where the offer for `bot`'s current `job` stands; null when there is none for that job. */
export function setupOffer(
  scope: string | null,
  bot: OfferBot,
  job: string | null | undefined,
): OfferState | null {
  if (scope === null || !job) return null;
  const digest = jobDigest(job);
  if (!read(scope).some((each) => sameBot(each, bot) && each.job === digest)) return null;
  return asking.get(askingKey(scope, bot.id)) ?? "offered";
}

export function useSetupOffer(
  scope: string | null,
  bot: OfferBot,
  job: string | null | undefined,
): OfferState | null {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => version,
  );
  return setupOffer(scope, bot, job);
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
 * The bots a list read on the gateway holds: an offer for any other bot goes, whether it was
 * deleted here or elsewhere, or remade under its id.
 */
export function keepSetupOffers(scope: string, bots: readonly OfferBot[]): void {
  const offers = read(scope);
  const kept = offers.filter((each) => bots.some((bot) => sameBot(each, bot)));
  if (kept.length === offers.length) return;
  write(scope, kept);
  changed();
}

/**
 * Whether a job saved in Settings is offered: a first job (the bot had none), or a new text for a
 * job whose offer still stands. A job already asked for or declined, changed, is not.
 */
export const offeredAfterSave = (before: string | null, offer: OfferState | null): boolean =>
  before === null || offer === "offered" || offer === "failed";

/**
 * An ask starts its send, and returns what to send, or null to send nothing. One from an offer
 * takes it from storage in one step first: an offer already answered, in this window or another,
 * is gone, and nothing is sent. It goes under the offer's message id, kept with the offer, which
 * stays stored until the gateway takes the message: an app closed or a call cut off before then
 * offers it again, and its next press is the same message. Its buttons wait for the answer.
 */
export function askGoing(ask: SetupAsk): SetupAsk | null {
  if (!ask.offer) return ask;
  const { scope, job } = ask.offer;
  const digest = jobDigest(job);
  const offers = read(scope);
  const offer = offers.find((each) => each.bot === ask.botId && each.job === digest);
  if (!offer) {
    changed();
    return null;
  }
  const id = offer.id ?? randomId();
  write(
    scope,
    offers.map((each) => (each === offer ? { ...each, id } : each)),
  );
  asking.set(askingKey(scope, ask.botId), "sending");
  changed();
  return { ...ask, id };
}

/**
 * What the shell keeps of an ask once its send is answered (`next`, null when the gateway took
 * it): an offer's ask leaves nothing there; its offer is gone once taken, and otherwise stays,
 * saying it wasn't sent. New bot's is kept as before.
 */
export function askAnswered(ask: SetupAsk, next: SetupAsk | null): SetupAsk | null {
  if (!ask.offer) return next;
  const { scope } = ask.offer;
  if (next === null) {
    write(
      scope,
      read(scope).filter((each) => each.bot !== ask.botId),
    );
    asking.delete(askingKey(scope, ask.botId));
  } else {
    // A withdrawn steer goes again under a new id: the offer's next press is that message.
    const moved = next.id;
    if (moved && moved !== ask.id)
      write(
        scope,
        read(scope).map((each) =>
          each.bot === ask.botId && each.id === ask.id ? { ...each, id: moved } : each,
        ),
      );
    asking.set(askingKey(scope, ask.botId), "failed");
  }
  changed();
  return null;
}

/**
 * Offers whose ask the gateway took, as a task this window holds shows it: in history, or sent,
 * unconfirmed or handled in the outbox. They go, whichever window pressed them, and one whose
 * window closed before the answer came is not offered again.
 */
export function dropTakenOffers(
  scope: string,
  transcripts: Readonly<Record<string, Pick<Transcript, "items" | "outbox">>>,
): void {
  const offers = read(scope);
  if (!offers.some((each) => each.id)) return;
  const tasks = Object.values(transcripts);
  const taken = (id: string) =>
    tasks.some(
      (task) =>
        task.items.some((item) => item.idempotencyKey === `${id}:user`) ||
        task.outbox.some(
          (message) =>
            message.id === id &&
            (message.status === "sent" ||
              message.status === "unconfirmed" ||
              message.status === "handled"),
        ),
    );
  const kept = offers.filter((each) => !each.id || !taken(each.id));
  if (kept.length === offers.length) return;
  write(scope, kept);
  for (const each of offers) if (!kept.includes(each)) asking.delete(askingKey(scope, each.bot));
  changed();
}
