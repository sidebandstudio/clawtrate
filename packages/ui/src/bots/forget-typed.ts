// What was typed for a bot or a computer and not sent or saved goes with it: the message drafts of its
// tasks, its answers and notes, what was typed on the pages of its Settings, and a computer's app entries.
import { mainTaskKey, MAX_BOTS, type Bot, type BotHome } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { extraEntries, onEntryCopy } from "../apps/entry-copy.ts";
import { isChat } from "../draft-copy.ts";
import {
  appWritesOf,
  draftKeys,
  forgetAppWrites,
  forgetWords,
  hasWords,
  readDraft,
  storedNames,
  unkeptDrafts,
  wordKeys,
  writeDraft,
} from "../kept-drafts.ts";
import { keysWithFiles } from "../kept-file-lists.ts";
import { keysWithSends, onKeptSends } from "../kept-sends.ts";
import { forgetBotSheets, forgetSheets, hasSheets } from "../kept-sheets.ts";
import { tasksWithQuotes } from "../quotes.ts";
import { routinePrefix } from "../routines/kept.ts";
import { isDeleted } from "../unsent-here.ts";
import { isForm } from "./bot-forms.ts";
import {
  adoptInstructions,
  anyUnsaved,
  forgetInstructions,
  forgetInstructionsOf,
} from "./Instructions.tsx";
import { botsTypedFor, forgetPageDrafts, isPageDraft } from "./page-drafts.ts";

/** The bot was deleted, with those tasks. */
export function forgetBot(
  engineId: string | null,
  botId: string,
  taskKeys: readonly string[],
): void {
  if (engineId !== null) forgetBotSheets(engineId, botId);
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
/** The list settled Undo. Only a bot still missing takes its drafts with it. */
export function finishBotDelete(engineId: string, botId: string, listed: boolean): void {
  const key = goneAt(engineId) + botId;
  if (!listed) forgetBot(engineId, botId, tasksIn(readDraft(key)));
  writeDraft(key, "");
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
 * `whole`: a bot that isn't among them is gone (`allBotsListed`).
 */
export function endGone(
  engineId: string,
  bots: readonly Pick<Bot, "id" | "createdAt">[],
  whole = bots.length < MAX_BOTS,
  mayReturn: (botId: string) => boolean = () => false,
): void {
  if (read.has(engineId)) return;
  adoptInstructions(engineId, bots);
  // One that isn't whole can identify those it includes, but says nothing about the rest.
  if (!whole) return;
  read.add(engineId);
  const there = (botId: string) => mayReturn(botId) || bots.some((bot) => bot.id === botId);
  const start = goneAt(engineId);
  for (const key of draftKeys(start)) {
    const botId = key.slice(start.length);
    if (mayReturn(botId)) continue;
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

/** What a message can hold besides its words, by the name each is kept under. */
const HELD = /^clawtrate\.draft-(?:files|quotes|chips|tasks|sending)\.(.*)$/s;
const heldKeys = (start: string) => [
  ...keysWithFiles(start),
  ...storedNames("clawtrate.draft-").flatMap((name) => {
    const key = HELD.exec(name)?.[1];
    return key?.startsWith(start) ? [key] : [];
  }),
];

/**
 * Whether a message for a bot of that engine is here and not sent, with words or with only what else
 * one can hold: what `forgetComputer` takes along of the kind a person would look for.
 */
export function unsentAt(engineId: string | null): boolean {
  if (engineId === null) return false;
  const engine = `engine:${engineId}`;
  const chat = (key: string) => key.startsWith(`${engine}|`) && isChat(key);
  const typed = [
    ...draftKeys(`${engine}|`).filter(chat),
    ...draftKeys(`[${JSON.stringify(engine)},`),
  ];
  return typed.some(hasWords) || heldKeys(`${engine}|`).length > 0;
}

const forgotten = new Set<(engineId: string) => void>();
export function onComputerForgotten(listener: (engineId: string) => void): () => void {
  forgotten.add(listener);
  return () => forgotten.delete(listener);
}

/** The computer was removed from this app: all that was typed for its engine goes with it. */
export function forgetComputer(engineId: string | null): void {
  if (engineId === null) return;
  read.delete(engineId);
  forgetWords(engineId);
  forgetInstructionsOf(engineId);
  forgetAppWrites(engineId);
  forgetSheets(engineId);
  for (const listener of forgotten) listener(engineId);
}

/**
 * What of an engine `forgetComputer` would delete: the chats with words or files not sent, the app
 * entries that still wait to be saved (#7835), and the rest.
 */
export type TypedFor = { chats: number; entries: number; unsaved: boolean };
export function typedFor(engineId: string): TypedFor {
  const start = `engine:${engineId}|`;
  // A routine's form is no chat: `hasSheets` tells of it.
  const forms = routinePrefix(engineId);
  const drafts = draftKeys(start).filter((key) => !key.startsWith(forms) && hasWords(key));
  const words = wordKeys().filter((key) => key.startsWith(start));
  const chats = new Set([
    ...[
      ...drafts.filter((key) => !isPageDraft(key)),
      ...words.filter((key) => !isForm(key)),
      // Chips, linked chats and older lists of file names can be all a message holds.
      ...heldKeys(start),
      ...keysWithSends(start),
    ].map((key) => key.slice(start.length).split("|")[0]!),
    ...draftKeys(threadsOf(engineId))
      .filter(hasWords)
      .flatMap((key) => tasksIn(key)[2] ?? []),
    // One set aside for a waiting message is its chat's too.
    ...tasksWithQuotes(engineId).map((key) => key.split("|")[0]!),
  ]);
  const writes = appWritesOf(engineId);
  // With those the storage had no room for (#7301).
  const extra = [...extraEntries()].map(([name]) => name).filter((name) => name.startsWith(writes));
  return {
    // Nobody can read what waits in a chat that is gone.
    chats: [...chats].filter((task) => !isDeleted(start + task)).length,
    entries: new Set([...storedNames(writes), ...extra]).size,
    unsaved:
      anyUnsaved(engineId) ||
      words.some(isForm) ||
      hasSheets(engineId) ||
      drafts.some((key) => isPageDraft(key) && !key.startsWith(goneAt(engineId))),
  };
}

// As another window writes them, and as a message is sent or comes back.
const onTyped = (change: () => void) => {
  const stops = [onKeptSends(change), onEntryCopy(change)];
  globalThis.addEventListener?.("storage", change);
  return () => {
    for (const stop of stops) stop();
    globalThis.removeEventListener?.("storage", change);
  };
};
/** `typedFor`, drawn again as it changes; null for an engine that keeps what was typed for it. */
export function useTypedFor(engineId: string | null): TypedFor | null {
  const read = () => {
    if (engineId === null) return "";
    const { chats, entries, unsaved } = typedFor(engineId);
    return chats || entries || unsaved ? `${chats}|${entries}|${unsaved}` : "";
  };
  const typed = useSyncExternalStore(onTyped, read, read);
  if (typed === "") return null;
  const [chats, entries, unsaved] = typed.split("|");
  return { chats: Number(chats), entries: Number(entries), unsaved: unsaved === "true" };
}
