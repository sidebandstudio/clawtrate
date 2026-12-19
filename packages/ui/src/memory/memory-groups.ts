// A bot's memory on the engine, in three groups, and the words for each item's source. Plain
// functions with no React, so the iPhone's memory screen reads the same groups and words.

import { engineRowTitle, type MemoryEntry } from "@clawtrate/core";
import { rowTime } from "../format.ts";

export const ABOUT_YOU = "About you";
export const ABOUT_YOU_LINE = "Shared with every bot that uses your profile.";
export const remembersGroup = (bot: string) => `${bot} remembers`;
export const botGroupLine = (bot: string) => `Only ${bot} sees these.`;
export const THIS_CONVERSATION = "This conversation";
export const conversationLine = (bot: string) =>
  `Only ${bot} sees these, and only in the conversation they're from.`;
export const profileOffLine = (bot: string) =>
  `${bot} doesn't use your profile, so About you isn't shown here.`;
export const USES_PROFILE = "Uses your profile";
/** What a forgotten item's Undo stands beside: "Forgot “…”", cut at 60 characters. */
export const forgotLine = (text: string) =>
  `Forgot “${text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text}”`;
export const usesProfileLine = (bot: string) => `${bot} gets what you've shared in About you.`;

export type MemoryGroups = {
  /** Null while the bot doesn't use the person's profile. */
  personal: MemoryEntry[] | null;
  bot: MemoryEntry[];
  /** Each conversation's notes, in the order the engine lists them. */
  tasks: { taskId: string; items: MemoryEntry[] }[];
};

export function memoryGroups(items: readonly MemoryEntry[], usesProfile: boolean): MemoryGroups {
  const tasks = new Map<string, MemoryEntry[]>();
  for (const item of items) {
    if (item.scope !== "task" || item.taskId === undefined) continue;
    tasks.set(item.taskId, [...(tasks.get(item.taskId) ?? []), item]);
  }
  return {
    personal: usesProfile ? items.filter((item) => item.scope === "personal") : null,
    bot: items.filter((item) => item.scope === "bot"),
    tasks: [...tasks].map(([taskId, items]) => ({ taskId, items })),
  };
}

/** A bot's name and a conversation's name, by id; null for one the app no longer has. */
export type MemoryNames = {
  bot: (botId: string) => string | null;
  task: (taskId: string) => string | null;
};

/** "You", "Pip in Plan the week" or "Earlier", then when it last changed: "You · 5:36 PM". */
export function memorySourceLine(entry: MemoryEntry, names: MemoryNames, now = Date.now()): string {
  const { source } = entry;
  let who: string;
  if (source.by === "person") who = "You";
  else if (source.by === "earlier") who = "Earlier";
  else {
    const bot = names.bot(source.botId) ?? "A removed bot";
    const task = names.task(source.taskId);
    who = task === null ? bot : `${bot} in ${task}`;
  }
  return `${who} · ${rowTime(entry.updatedAt, now)}`;
}

/**
 * The item a "Remembered" row saved: the one whose text reads as the row's title, in the profile,
 * the bot's memory or the row's own conversation. The engine keeps no call input, so the call's
 * scope is not known: null when no item matches, or more than one, so Forget never takes another.
 */
export function rememberedItem(
  items: readonly MemoryEntry[],
  title: string,
  taskId: string,
): MemoryEntry | null {
  const found = items.filter(
    (item) =>
      (item.scope !== "task" || item.taskId === taskId) && engineRowTitle(item.text) === title,
  );
  return found.length === 1 ? found[0]! : null;
}
