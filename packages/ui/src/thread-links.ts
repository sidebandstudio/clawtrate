import {
  isPersonsOwn,
  UNTITLED_THREAD,
  type Bot,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { clockTime, daysAgo, exactDate, fullDate, listed } from "./format.ts";
import { nameOf as personOf } from "./others-chat-words.ts";

/** The most chats one message links: the engine refuses a message whole for one more. */
export const MAX_LINKED_CHATS = 8;

/** What a draft that links more says to do, or null. */
export const tooManyLinks = (links: number): string | null =>
  links > MAX_LINKED_CHATS
    ? `One message can link ${MAX_LINKED_CHATS} chats. Remove ${links - MAX_LINKED_CHATS} to send it.`
    : null;

/** What to do about links that can't go with a message, by the titles their chips show, or null. */
export function goneLinksNote(titles: readonly (string | undefined)[]): string | null {
  if (titles.length === 0) return null;
  if (titles.length > 1)
    return "Remove the unavailable links to send. To link other chats, type @.";
  const named = titles[0] ? ` “${titles[0]}”` : "";
  return `Remove the unavailable link${named} to send. To link another chat, type @.`;
}

/** What has become of a thread, on its chip: a few words, never a sentence and never cut. */
export const THREAD_STATE_WORDS = {
  archived: "Settled",
  gone: "No longer there",
  unlinked: "No longer linked",
} as const;

/** A link may open only tasks of the bots shown in the list. */
export function listedThreads(
  listed: readonly Pick<Bot, "id">[],
  tasksByBot: Readonly<Record<string, readonly Task[]>>,
): Task[] {
  return listed.flatMap((bot) => (Object.hasOwn(tasksByBot, bot.id) ? tasksByBot[bot.id]! : []));
}

type Named = Pick<Task, "key" | "botId" | "title" | "updatedAt">;
const nameOf = (task: Named) => task.title || UNTITLED_THREAD;

/**
 * What tells a task from the others listed under the same name (#6479): `bot` when another bot has
 * one, and `detail` when its own bot has another. Show the date or time when it tells them apart.
 * If even the seconds match, number the names consistently in the picker and in the draft.
 */
export function toldApart(
  task: Named,
  tasks: readonly Named[],
  now = Date.now(),
): { bot: boolean; detail: string | null } {
  const same = tasks.filter((each) => each.key !== task.key && nameOf(each) === nameOf(task));
  const own = same.filter((each) => each.botId === task.botId);
  const bot = own.length < same.length;
  if (!own.length) return { bot, detail: null };
  const minute = fullDate(task.updatedAt, now);
  const close = own.filter((each) => fullDate(each.updatedAt, now) === minute);
  if (close.length) {
    const at = exactDate(task.updatedAt);
    if (close.every((each) => exactDate(each.updatedAt) !== at))
      return { bot, detail: `Updated ${at}` };
    // Opening one can move it up the sidebar. Only its key stays fixed, even on a second device.
    const number = 1 + own.filter((each) => each.key < task.key).length;
    return { bot, detail: `Chat ${number} of ${own.length + 1}` };
  }
  const at =
    task.updatedAt !== null && daysAgo(task.updatedAt, now) === 0
      ? clockTime(task.updatedAt)
      : minute;
  return { bot, detail: at ? `Updated ${at}` : null };
}

export type LinkingItem = Pick<
  TranscriptItem,
  "id" | "role" | "sender" | "links" | "handedTo" | "broughtOver"
>;

/**
 * What sending these links lets `reader`, the bot the message goes to, read, or null when it is
 * nothing new. On its home computer it can read a task it started without a link. The engine
 * checks each read, including whether the request came from that task.
 *
 * `handed` for a message to another bot: the copy its chat keeps gives nobody anything, so Unlink
 * there ends nothing. Else the bot can already read what `chat`, its own, links in a person's
 * message and hasn't unlinked there.
 *
 * On an engine several people share, a chat that is another person's is named as theirs.
 */
export function linkReach(
  reader: Pick<Bot, "id" | "name" | "worksOn">,
  tasks: readonly Pick<Task, "key" | "botId" | "startedByBot" | "whose">[],
  botName: (botId: string) => string | null,
  handed: boolean,
  chat?: { items: readonly LinkingItem[]; interSession: Transcript["interSession"] },
): string | null {
  const others = tasks.filter((task) => task.botId !== reader.id);
  if (!others.length) return null;
  if (reader.worksOn !== undefined)
    return `${reader.name} can only read its own chats while working on another computer. A link to another bot's chat works once it's back.`;
  const linked = new Set<string>();
  if (!handed && chat) {
    const { items, interSession } = chat;
    for (const item of items)
      if (item.links && !item.handedTo && !item.broughtOver && isPersonsOwn(item, interSession))
        for (const { key, state } of item.links) if (state !== "unlinked") linked.add(key);
  }
  const [first, ...more] = others.filter(
    (task) => task.startedByBot !== reader.id && !linked.has(task.key),
  );
  if (!first) return null;
  if (more.length === 0) {
    const bot = botName(first.botId) ?? "another bot";
    const chat = first.whose ? `${personOf(first.whose)}'s chat with ${bot}` : `${bot}'s chat`;
    return `Sending this link may let ${reader.name} read ${chat}, including later messages.${handed ? "" : " You can unlink it."}`;
  }
  const people = new Set([first, ...more].flatMap(({ whose }) => (whose ? personOf(whose) : [])));
  const theirs = listed(
    [...people].map((name) => `${name}'s`),
    "and",
  );
  return `Sending these links may let ${reader.name} read other bots' chats${theirs && `, also ${theirs}`}, including later messages.${handed ? "" : " You can unlink them."}`;
}

/** The key of the task whose row this window is dragging, while it does. */
let dragging: string | null = null;

/** The task whose row this window is dragging now, or null: what a drop target reads before a drop. */
export const draggedThread = (): string | null => dragging;

/** A row's drag starts (its task's key) or ends (null). */
export function dragThread(key: string | null): void {
  dragging = key;
}

/** The message box on screen, for what links a chat there from elsewhere in the window. */
export type LinkBox = {
  /** The bot its message goes to, which a link lets read the chat. */
  bot: string;
  /** Whether it takes this chat; null for one dragged from another window, which has no key yet. */
  takes(key: string | null): boolean;
  /** Whether the person sees it: beside a list or under Search, not behind another page. */
  shown(): boolean;
  /** Links the chat of this Markdown link and takes the focus; nothing is sent. */
  link(markdown: string): void;
};

let box: LinkBox | null = null;

export const linkBox = (): LinkBox | null => box;

/** The composer's while it is drawn; returns what ends it. */
export function showLinkBox(next: LinkBox): () => void {
  box = next;
  return () => {
    if (box === next) box = null;
  };
}

/** The box that a menu's "Link in this chat" links `key` in, or null where it isn't offered. */
export const linksHere = (key: string): LinkBox | null =>
  box !== null && box.shown() && box.takes(key) ? box : null;

export const LINK_CHAT_WORDS = {
  /** In a chat's menu, and on Search's foot for a chat's result. */
  here: "Link in this chat",
  /** Over the chat while another is held there: "Let Otto read this chat". */
  let: "Let",
  read: "read this chat",
} as const;
