// What was typed for a bot or a computer and not sent or saved goes with it: the message drafts of its
// tasks, its answers and notes, and what was typed on the pages of its Settings.
import { mainTaskKey, type Bot, type BotHome } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import {
  draftKeys,
  forgetWords,
  hasWords,
  readDraft,
  unkeptDrafts,
  wordKeys,
  writeDraft,
} from "../kept-drafts.ts";
import { keysWithFiles } from "../kept-file-lists.ts";
import { keysWithSends, onKeptSends } from "../kept-sends.ts";
import { tasksWithQuotes } from "../quotes.ts";
import { isDeleted } from "../unsent-here.ts";
import { isForm } from "./bot-forms.ts";
import { anyUnsaved, forgetInstructions, forgetInstructionsOf } from "./Instructions.tsx";
import { botsTypedFor, forgetPageDrafts, isPageDraft } from "./page-drafts.ts";

/** The bot was deleted, with those tasks. */
export function forgetBot(
  engineId: string | null,
  botId: string,
  taskKeys: readonly string[],
): void {
  forgetInstructions(engineId, botId);
  forgetPageDrafts(engineId, botId);
  // With what was typed before its main conversation had arrived.
  for (const key of [mainTaskKey(botId), ...taskKeys]) forgetWords(engineId, key);
}

const goneAt = (engineId: string) => `engine:${engineId}|gone:`;
/** The same while Undo can bring it back: at the next start, unless it did (`endGone`). */
export function forgetBotLater(
  engineId: string | null,
  botId: string,
  taskKeys: readonly string[],
): void {
  if (engineId === null) return;
  const key = goneAt(engineId) + botId;
  writeDraft(key, JSON.stringify(taskKeys));
  // The note is nobody's words: one the storage didn't take holds nothing back.
  if (unkeptDrafts().has(key)) writeDraft(key, "");
}
/** The tasks such a note names, none for one that isn't a note of `forgetBotLater`. */
function tasksIn(note: string): string[] {
  try {
    const tasks: unknown = JSON.parse(note);
    return Array.isArray(tasks) ? tasks.filter((each) => typeof each === "string") : [];
  } catch {
    return [];
  }
}
/** How the keys of the replies in an engine's threads start (`forgetWords`). */
const threadsOf = (engineId: string) => `[${JSON.stringify(`engine:${engineId}`)},`;
/** The tasks of an engine's bots with a reply typed in a thread, by the bot. */
function repliedIn(engineId: string): Map<string, string[]> {
  const bots = new Map<string, string[]>();
  for (const key of draftKeys(threadsOf(engineId))) {
    const [, botId, task] = tasksIn(key);
    if (botId && task) bots.set(botId, [...(bots.get(botId) ?? []), task]);
  }
  return bots;
}

/** The engines whose bots this start has read. */
const read = new Set<string>();
/**
 * An engine's bots, first read in this start: what was typed for one that isn't there any more
 * goes, also for one deleted on another device. Only then: later, Undo may still bring one back.
 */
export function endGone(engineId: string, bots: readonly Pick<Bot, "id">[]): void {
  if (read.has(engineId)) return;
  read.add(engineId);
  const there = (botId: string) => bots.some((bot) => bot.id === botId);
  const start = goneAt(engineId);
  for (const key of draftKeys(start)) {
    const botId = key.slice(start.length);
    const tasks = tasksIn(readDraft(key));
    writeDraft(key, "");
    if (!there(botId)) forgetBot(engineId, botId, tasks);
  }
  const replied = repliedIn(engineId);
  for (const botId of new Set([...botsTypedFor(engineId), ...replied.keys()]))
    if (!there(botId)) forgetBot(engineId, botId, replied.get(botId) ?? []);
  forgetInstructionsOf(engineId, there);
}

/** The engine of a computer in the list, for `forgetComputer` once it is removed. */
export const engineToForget = (
  homeId: string | undefined,
  homes: readonly Pick<BotHome, "id" | "gatewayId" | "engineId">[] | undefined,
  /** The engine in use, when that is the computer's and no list names it. */
  current: string | null,
): string | null => {
  // One that ended this session, or is offline, says none itself: the one it was let in to last.
  const engineOf = (each: Pick<BotHome, "gatewayId" | "engineId">) =>
    each.gatewayId ?? each.engineId;
  const home = homes?.find((each) => each.id === homeId);
  const engineId = home ? engineOf(home) : current;
  // The same engine added twice stays, and so does what was typed for it.
  const again = homes?.some((each) => each.id !== homeId && engineOf(each) === engineId);
  return engineId && !again ? engineId : null;
};

/** The computer was removed from this app: all that was typed for its engine goes with it. */
export function forgetComputer(engineId: string | null): void {
  if (engineId === null) return;
  forgetWords(engineId);
  forgetInstructionsOf(engineId);
}

/** What of an engine `forgetComputer` would delete: the chats with words or files not sent, and the rest. */
export type TypedFor = { chats: number; unsaved: boolean };
export function typedFor(engineId: string): TypedFor {
  const start = `engine:${engineId}|`;
  const drafts = draftKeys(start).filter(hasWords);
  const words = wordKeys().filter((key) => key.startsWith(start));
  const chats = new Set([
    ...[
      ...drafts.filter((key) => !isPageDraft(key)),
      ...words.filter((key) => !isForm(key)),
      ...keysWithFiles(start),
      ...keysWithSends(start),
    ].map((key) => key.slice(start.length).split("|")[0]!),
    ...draftKeys(threadsOf(engineId))
      .filter(hasWords)
      .flatMap((key) => tasksIn(key)[2] ?? []),
    ...tasksWithQuotes(engineId),
  ]);
  return {
    // Nobody can read what waits in a chat that is gone.
    chats: [...chats].filter((task) => !isDeleted(start + task)).length,
    unsaved:
      anyUnsaved(engineId) ||
      words.some(isForm) ||
      drafts.some((key) => isPageDraft(key) && !key.startsWith(goneAt(engineId))),
  };
}

// As another window writes them, and as a message is sent or comes back.
const onTyped = (change: () => void) => {
  const stop = onKeptSends(change);
  globalThis.addEventListener?.("storage", change);
  return () => {
    stop();
    globalThis.removeEventListener?.("storage", change);
  };
};
/** `typedFor`, drawn again as it changes; null for an engine that keeps what was typed for it. */
export function useTypedFor(engineId: string | null): TypedFor | null {
  const read = () => {
    const { chats, unsaved } =
      engineId === null ? { chats: 0, unsaved: false } : typedFor(engineId);
    return `${chats}|${unsaved}`;
  };
  const [chats, unsaved] = useSyncExternalStore(onTyped, read, read).split("|");
  return chats === "0" && unsaved === "false"
    ? null
    : { chats: Number(chats), unsaved: unsaved === "true" };
}
