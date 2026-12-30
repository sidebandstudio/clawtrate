// What was typed for a bot or a computer and not sent or saved goes with it: the message drafts of its
// tasks, its answers and notes, what was typed on the pages of its Settings, and a computer's app entries.
import { mainTaskKey, MAX_BOTS, type Bot, type BotHome } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { isChat } from "../draft-copy.ts";
import {
  draftKeys,
  forgetAppWrites,
  forgetWords,
  readDraft,
  storage,
  unkeptDrafts,
  writeDraft,
} from "../kept-drafts.ts";
import { forgetBotSheets, forgetSheets } from "../kept-sheets.ts";
import { adoptInstructions, forgetInstructions, forgetInstructionsOf } from "./Instructions.tsx";
import { botsTypedFor, forgetPageDrafts } from "./page-drafts.ts";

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
/** The tasks of an engine's bots with a reply typed in a thread, by the bot. */
function repliedIn(engineId: string): Map<string, string[]> {
  const bots = new Map<string, string[]>();
  for (const key of draftKeys(`[${JSON.stringify(`engine:${engineId}`)},`)) {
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
): void {
  if (read.has(engineId)) return;
  adoptInstructions(engineId, bots);
  // One that isn't whole can identify those it includes, but says nothing about the rest.
  if (!whole) return;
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

/** What a message can hold besides its words, by the name each is kept under. */
const HELD =
  /^clawtrate\.draft-(?:files|engine-files|held-files|quotes|chips|tasks|sending)\.(.*)$/s;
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
  if (typed.some((key) => readDraft(key).trim() !== "")) return true;
  try {
    const kept = storage();
    return Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "").some((name) => {
      return HELD.exec(name)?.[1]?.startsWith(`${engine}|`) === true;
    });
  } catch {
    return false;
  }
}

/** The same for a page, read again as it is drawn and as another window changes what is kept. */
export function useUnsentAt(engineId: string | null): boolean {
  const read = () => unsentAt(engineId);
  return useSyncExternalStore(watchStorage, read, read);
}
const watchStorage = (tell: () => void) => {
  globalThis.addEventListener?.("storage", tell);
  return () => globalThis.removeEventListener?.("storage", tell);
};

/** The computer was removed from this app: all that was typed for its engine goes with it. */
export function forgetComputer(engineId: string | null): void {
  if (engineId === null) return;
  forgetWords(engineId);
  forgetInstructionsOf(engineId);
  forgetAppWrites(engineId);
  forgetSheets(engineId);
}
