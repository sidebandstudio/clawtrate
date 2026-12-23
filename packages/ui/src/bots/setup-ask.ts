// New bot's first message (#1444): made by the dialog's Create, sent once in the new bot's main
// conversation as soon as it is open, on the connection the dialog was read on.

import {
  cleanJob,
  refusedWeekLimit,
  setupMessage,
  unansweredSend,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayStamp,
  type WeekLimitRefused,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";

export type SetupAsk = {
  botId: string;
  /** The message, as it is sent and shown (`setupMessage`). */
  text: string;
  /** Where New bot was read; null when it is not to be sent by itself. */
  stamp: GatewayStamp | null;
  /** `send` waits for the conversation; `unasked` shows the line with its button. */
  state: "send" | "sending" | "unasked";
  /**
   * An ask pressed on the offer a job set in Settings makes (`setup-offers.ts`): the gateway it
   * was read on and the job it is for. Its outcome goes to the offer, which says it wasn't sent.
   */
  offer?: { scope: string; job: string };
  /** An offer's ask, once it goes: its message id, the same for every press (`askGoing`). */
  id?: string;
  /** On the engine, why its last send was refused, in the engine's words: shown under its button. */
  refused?: string;
  /** With `refused`: that was for the bot's weekly limit, so it can go once past it. */
  week?: WeekLimitRefused;
  /**
   * On the engine, for a bot a bot made: its whole job as read from it, shown before the ask is
   * pressed. The ask itself doesn't repeat it: the bot has it whole as its own instructions.
   */
  job?: string;
  /**
   * The person's own first request from New bot's Create and ask (`first-request.ts`), not an ask
   * to set up: a line that it wasn't sent says so in its own words, and shows it.
   */
  request?: true;
};

export const JOB_PROMPT = "What is it for?";
export const JOB_ROW = "What it's for";
/** On the engine, the ask a bot a bot made is sent: its job is already its own instructions. */
export const MADE_SETUP_ASK = "Set yourself up for the job you were made for.";
/** The job field's example (New bot). */
export const JOB_EXAMPLE = "For example: keeps my reading list and tells me what to read next";
/** New bot's button on its last step: it makes the bot and asks it to set itself up. */
export const CREATE_AND_SET_UP = "Create and set up";
/** The line a bot made with New bot shows when its first message wasn't sent. */
export const notAskedWords = (bot: string) => `${bot} hasn't been asked to set itself up yet.`;
/** Its button. */
export const askWords = (bot: string) => `Ask ${bot} to set up`;

/** A bot's Settings row with no job, and the line its main conversation shows then. */
export const NOT_SET_YET = "Not set yet";
export const noJobWords = (bot: string) => `${bot} has no job yet.`;
export const SET_JOB = "Set what it's for";

/**
 * Whether this window can change a bot's job (#1647): admin rights and connected. The Settings row is a field only then, and the conversation's line offers its
 * button only then: never a button that can't open the field.
 */
export const canChangeJob = (connection: Pick<ConnectionState, "canManage" | "status">): boolean =>
  connection.canManage && connection.status === "connected";

/**
 * Whether this window can send the ask to set up (#1743): connected and allowed to write. Its
 * button is drawn only then.
 */
export const canAsk = (connection: Pick<ConnectionState, "canOperate" | "status">): boolean =>
  connection.status === "connected" && connection.canOperate;

/** Whether New bot may go past the job: never without one. */
export const jobGiven = (job: string) => cleanJob(job) !== "";

/**
 * What a bot made with New bot opens with: its first message, to send on the connection the
 * dialog was read on (`stamp`), or, with no stamp, the line that it hasn't been asked yet.
 */
export function setupAskFor(
  botId: string,
  job: string,
  stamp: GatewayStamp | null,
): SetupAsk | undefined {
  if (!jobGiven(job)) return undefined;
  return { botId, text: setupMessage(job), stamp, state: stamp ? "send" : "unasked" };
}

/**
 * Send the first message once: on the dialog's connection for an ask that waits (`send`), on the
 * one a press of its button is made on (`now`) for one that wasn't sent. What it leaves: nothing
 * once sent, the line when it was refused or there was nowhere to send it. Never tried again.
 * On the engine (`engine`) a refusal is kept in its words, and the engine says why it can't send.
 * A first request that went and whose answer was lost is in the chat: it is never said to be unsent.
 * `past`: once anyway, though its bot has used its tokens for the week.
 */
export async function sendSetup(
  ask: SetupAsk,
  key: string,
  now: GatewayStamp | null,
  invoke: (command: Extract<BridgeCommand, { type: "sendSetupMessage" }>) => Promise<unknown>,
  engine = false,
  past = false,
): Promise<SetupAsk | null> {
  const { week: _before, ...asked } = ask;
  const unasked: SetupAsk = { ...asked, state: "unasked" };
  if (ask.state === "sending") return ask;
  const stamp = ask.state === "send" ? ask.stamp : now;
  if (!stamp || (stamp.gatewayId === null && !engine)) return unasked;
  try {
    const receipt = (await invoke({
      type: "sendSetupMessage",
      key,
      text: ask.text,
      stamp,
      ...(ask.id ? { id: ask.id } : {}),
      ...(past && { pastWeekLimit: true as const }),
    })) as { messageId: string; sent?: false } | undefined;
    // An offer's ask the gateway didn't take: its next press goes under the id this one ended on.
    return receipt?.sent === false ? { ...unasked, id: receipt.messageId } : null;
  } catch (error) {
    if (ask.request && unansweredSend(error)) return null;
    if (!engine) return unasked;
    const week = refusedWeekLimit(error);
    const reason = error instanceof Error ? error.message : String(error);
    return { ...unasked, refused: reason, ...(week && { week }) };
  }
}

// Asking from outside the conversation: Settings' "Ask <Bot> to set up" hands its ask to the
// shell, which opens the bot's main conversation, where it is sent once. Saving sends nothing.
let handler: ((ask: SetupAsk) => void) | null = null;

/** How the shell takes an ask made elsewhere; returns the way to forget it. */
export function setSetupAskHandler(take: (ask: SetupAsk) => void): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/** Hand an ask to the shell; false when no shell takes it (nothing is sent then). */
export function requestSetupAsk(ask: SetupAsk): boolean {
  if (!handler) return false;
  handler(ask);
  return true;
}

// The job saved last in Settings, by gateway (`offerScope`) and bot: the conversation's line goes
// as soon as it is saved, without reading the bot's instructions again. One entry, replaced by
// each save.
type Saved = { scope: string | null; botId: string; job: string; seq: number };
let saved: Saved | null = null;
let seq = 0;
const listeners = new Set<() => void>();

// The number of the last save of each bot's job here, by gateway and bot.
const savesOf = new Map<string, number>();
const saveKey = (scope: string | null, botId: string) => JSON.stringify([scope, botId]);

export function noteJobSaved(scope: string | null, botId: string, job: string): void {
  seq += 1;
  saved = { scope, botId, job, seq };
  savesOf.set(saveKey(scope, botId), seq);
  for (const listener of listeners) listener();
}

/** How many saves came before now: a read started now knows of these. */
export const jobSaves = () => seq;

/**
 * The job saved here, as the conversation takes it: only for that bot on that gateway, and only
 * when no read started after the save (`since`, `jobSaves` then) says what the job is now; the
 * job may have changed on another device since (#1750).
 */
export const savedJobFor = (botId: string, scope: string | null, since: number): string | null =>
  saved?.botId === botId && saved.scope === scope && saved.seq > since ? saved.job : null;

export function useSavedJob(botId: string, scope: string | null, since: number): string | null {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => saved,
  );
  return savedJobFor(botId, scope, since);
}

/** The number of the last save here of `botId`'s job on `scope`: 0 before any. */
export function useJobSave(botId: string, scope: string | null): number {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => saved,
    () => saved,
  );
  return savesOf.get(saveKey(scope, botId)) ?? 0;
}

/** How many more times a bot's job is read after a failed read while the view stays open. */
export const JOB_READ_RETRIES = 4;
/** Wait before the first retry; each later wait doubles (500 ms, 1 s, 2 s, 4 s). */
export const JOB_READ_RETRY_MS = 500;

/**
 * Read a bot's job for this view, asking again a few times further apart when a read fails (as one
 * did once right after the bot was made, #1996). Returns a stop function that cancels any waiting
 * retry and drops a late answer.
 */
export function readBotJob(
  bridge: Pick<ClawtrateBridge, "invoke">,
  botId: string,
  onRead: (read: { job: string | null; stamp: GatewayStamp; since: number }) => void,
): () => void {
  let live = true;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const ask = (attempt: number) => {
    const since = jobSaves();
    bridge.invoke({ type: "readBotJob", botId }).then(
      ({ job, stamp }) => live && onRead({ job, stamp, since }),
      () => {
        if (!live || attempt >= JOB_READ_RETRIES) return;
        retry = setTimeout(() => ask(attempt + 1), JOB_READ_RETRY_MS * 2 ** attempt);
      },
    );
  };
  ask(0);
  return () => {
    live = false;
    clearTimeout(retry);
  };
}

/**
 * What the main conversation's line says of a bot's job: nothing until a read or a save says it
 * has none (a read that failed says nothing), "no job" while it has none, then nothing again.
 */
export function jobLineShows(read: string | null | undefined, savedJob: string | null): boolean {
  if (savedJob !== null) return false;
  return read === null;
}
