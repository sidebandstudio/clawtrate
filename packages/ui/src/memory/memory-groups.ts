// A bot's memory on the engine, in three groups, and the words for each item's source. Plain
// functions with no React, so the iPhone's memory screen reads the same groups and words.

import {
  engineRowTitle,
  type ClawtrateState,
  type ImportProduct,
  type MemoryEntry,
  type MemoryFile,
  type PersonShown,
} from "@clawtrate/core";
import { PRODUCT_NAMES } from "../engine-lines.ts";
import { daysAgo, listDay, rowTime } from "../format.ts";
import { botListStamp } from "../stamp.ts";

export const ABOUT_YOU = "About you";
export const ABOUT_YOU_LINE = "Shared with every bot that uses your profile.";
/** To anyone but the owner, over a text they typed there: it can't be saved. */
export const ABOUT_YOU_OWNERS =
  "Only the owner can save here. Your text stays until you cancel it.";
export const ABOUT_YOU_ROW_LINE = "What your bots remember across chats.";
export const factsWord = (count: number) =>
  count === 0 ? "None yet" : count === 1 ? "1 fact" : `${count} facts`;
export const ABOUT_YOU_FOOT = "A detail meant for just one bot belongs in its own memory.";
export const ABOUT_YOU_CHANGED = "This changed while you were editing. Your text is kept here.";
export const ADD_FACT = "Add fact";
export const NOTHING_SAVED = "Nothing saved yet.";
export const remembersGroup = (bot: string) => `${bot} remembers`;
export const botGroupLine = (bot: string) =>
  `Clawtrate gives these only to ${bot}, except the ones you share.`;
export const THIS_CONVERSATION = "This conversation";
export const conversationLine = (bot: string) =>
  `Only ${bot} sees these, and only in the conversation they're from.`;
export const profileOffLine = (bot: string) =>
  `${bot} doesn't use your profile, so About you isn't shown here.`;
export const NOTES = "Notes";
/** Under Notes: who wrote one that was brought over isn't known (#6692), so then it isn't said. */
export const notesLine = (bot: string, notes: readonly MemoryFile[] = []) =>
  notes.some((note) => note.broughtFrom !== undefined)
    ? `Files in ${bot}'s memory.`
    : `Files ${bot} wrote for itself.`;
export const BACK_TO_MEMORY = "Back to memory";
export const USES_PROFILE = "Uses your profile";
/** The same to anyone but the owner, whose profile it is. */
export const USES_OWNERS_PROFILE = "Uses the owner's profile";
/** What a forgotten item's Undo stands beside: "Forgot “…”", cut at 60 characters. */
export const forgotLine = (text: string) =>
  `Forgot “${text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text}”`;
/** Under an item that stands in place of its Forget, before its file's name. */
export const TOO_LARGE_TO_FORGET =
  "This note is too large to forget here. Edit the original file to remove it.";
export const usesProfileLine = (bot: string, on = true, yours = true) =>
  `${bot} ${on ? "gets" : "doesn't get"} what ${yours ? "you've" : "the owner"} shared in About you.`;

/** Over the page of a memory longer than a turn is given, beside Preview context. */
export const tooLongLine = (bot: string) =>
  `This is too long for ${bot} to read at once. The lines below show what it reads.`;
/** Between a memory the bot is given and one it isn't, and the other way round. */
export const readsToHere = (bot: string) => `${bot} reads up to here.`;
export const readsFromHere = (bot: string) => `${bot} reads from here.`;

export type MemoryGroups = {
  /** Null while the bot doesn't use the profile, or it isn't this person's. */
  personal: MemoryEntry[] | null;
  bot: MemoryEntry[];
  /** Each conversation's notes, in the order the engine lists them. */
  tasks: { taskId: string; items: MemoryEntry[] }[];
};

export function memoryGroups(items: readonly MemoryEntry[], usesProfile: boolean): MemoryGroups {
  const tasks = new Map<string, MemoryEntry[]>();
  for (const item of items) {
    if (item.scope !== "task" || item.taskId === undefined) continue;
    const group = tasks.get(item.taskId);
    if (group) group.push(item);
    else tasks.set(item.taskId, [item]);
  }
  return {
    personal: usesProfile ? items.filter((item) => item.scope === "personal") : null,
    bot: items.filter((item) => item.scope === "bot"),
    tasks: [...tasks].map(([taskId, items]) => ({ taskId, items })),
  };
}

/**
 * The items the bot's reading stops before, and those it starts at again, in each group: with too
 * much memory it mostly misses the oldest, at the top.
 */
export function readingTurns({
  personal,
  bot,
  tasks,
}: MemoryGroups): ReadonlyMap<MemoryEntry, "stops" | "starts"> {
  const turns = new Map<MemoryEntry, "stops" | "starts">();
  for (const items of [personal ?? [], bot, ...tasks.map((task) => task.items)]) {
    const none = items.every((item) => item.leftOut);
    items.forEach((item, at) => {
      const before = at === 0 ? !none && !!item.leftOut : !!items[at - 1]!.leftOut;
      if (!!item.leftOut !== before) turns.set(item, item.leftOut ? "stops" : "starts");
    });
  }
  return turns;
}

const fromApp = (product: ImportProduct) => `From ${PRODUCT_NAMES[product]}`;

type Writer = Extract<MemoryEntry["source"], { by: "person" }> & PersonShown;

/** A recorded writer takes precedence over what we know about the engine now. */
export function memoryWriter(source: Writer, alone = false): string {
  if (source.unknown) return "A person";
  if (source.you) return "You";
  return source.name?.trim() || (source.owner ? "The owner" : alone ? "You" : "A person");
}

const soleWriter = (source: Writer) => memoryWriter(source, true);

/** Only the shell on this connection can tell us the reader is the only person here. */
export function memoryWriterFor(state: ClawtrateState) {
  return state.hasTeam === false && botListStamp(state.connection, state.discovery)
    ? soleWriter
    : memoryWriter;
}

/** The writer, and a bot and conversation by id. A missing bot or conversation gives null. */
export type MemoryNames = {
  person?: (source: Writer) => string;
  bot: (botId: string) => string | null;
  task: (taskId: string) => string | null;
};

/**
 * Who saved a note and when it last changed, as in "A person · 5:36 PM", "Pip in Plan the week" or
 * "Earlier". One brought over says from where and that the time is when it came: "From OpenClaw ·
 * Brought over 5:36 PM".
 */
export function memorySourceLine(entry: MemoryEntry, names: MemoryNames, now = Date.now()): string {
  const { source, broughtFrom } = entry;
  if (broughtFrom !== undefined)
    return `${fromApp(broughtFrom)} · Brought over ${rowTime(entry.updatedAt, now)}`;
  let who: string;
  if (source.by === "person") who = names.person?.(source) ?? "You";
  else if (source.by === "earlier") who = "Earlier";
  else {
    const bot = names.bot(source.botId) ?? "A removed bot";
    const task = names.task(source.taskId);
    who = task === null ? bot : `${bot} in ${task}`;
  }
  return `${who} · ${rowTime(entry.updatedAt, now)}`;
}

/** Said after the source of a memory whose chat isn't among the bot's: nothing opens it (#6696). */
export const SOURCE_CHAT_GONE = "Its chat is settled or deleted";
export const OPENING_CHAT = "Opening…";
/** Read out once the chat shows the exchange. */
export const sourceShown = (bot: string) => `Showing where ${bot} saved this.`;
export const SOURCE_NOT_FOUND = "Opened the chat, but couldn't find where this was saved in it.";

/**
 * The same line around `chat`, the name of the chat a bot saved it in. That is null for any other
 * source and for a chat the app doesn't have, and then `before` is the whole line.
 */
export function memorySourceParts(
  entry: MemoryEntry,
  names: MemoryNames,
  now = Date.now(),
): { before: string; chat: string | null; after: string } {
  const { source } = entry;
  const line = memorySourceLine(entry, names, now);
  const chat = source.by === "bot" ? names.task(source.taskId) : null;
  if (source.by !== "bot" || chat === null) return { before: line, chat: null, after: "" };
  const before = `${names.bot(source.botId) ?? "A removed bot"} in `;
  return { before, chat, after: line.slice(before.length + chat.length) };
}

/**
 * The item a "Remembered" row saved, as the iPhone's chat still finds it: the one whose text reads as
 * the row's title, in the profile, the bot's memory or the row's own conversation; null when none or
 * more than one does. The Mac reads the call's very item instead (`readRememberedEntry`, #6687), as
 * another item can read the same once this one was edited.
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

/** The bot's own notes, newest first: not a conversation's, whose items stand in the group above. */
export const ownNotes = (files: readonly MemoryFile[]): MemoryFile[] =>
  files
    .filter((file) => !file.path.startsWith("memory/tasks/"))
    .sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));

/** A note's name: its path in the bot's memory, with no ending and nothing that turns the line round. */
export const noteName = (path: string): string =>
  path.replace(/^memory\/|\.md$/gi, "").replace(/\p{Bidi_Control}/gu, "");

/** An open note's title: the last part of its name, "schedule" for watering/schedule. */
export const noteTitle = (path: string): string => noteName(path).split("/").at(-1)!;

/** A note's day in the list, with its year when that is another one. */
export const noteTime = (at: number, now = Date.now()): string =>
  daysAgo(at, now) < 7 ? rowTime(at, now) : listDay(at, now);

/**
 * Of a note brought over, from where, and when it came or was changed since, as `time` says it; null
 * for any other note.
 */
export function noteOrigin(note: MemoryFile, time: (at: number) => string): string | null {
  const { broughtFrom, broughtAt, modifiedAt } = note;
  if (broughtFrom === undefined) return null;
  if (broughtAt !== undefined) return `${fromApp(broughtFrom)} · Brought over ${time(broughtAt)}`;
  return modifiedAt === null
    ? fromApp(broughtFrom)
    : `${fromApp(broughtFrom)} · Changed ${time(modifiedAt)}`;
}
