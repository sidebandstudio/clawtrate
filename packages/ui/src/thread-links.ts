import {
  isPersonsOwn,
  UNTITLED_THREAD,
  type Bot,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { clockTime, daysAgo, exactDate, fullDate } from "./format.ts";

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
  const minute = fullDate(task.updatedAt);
  const close = own.filter((each) => fullDate(each.updatedAt) === minute);
  if (close.length) {
    const at = exactDate(task.updatedAt);
    if (close.every((each) => exactDate(each.updatedAt) !== at))
      return { bot, detail: `Updated ${at}` };
    // Opening one can move it up the sidebar. Only its key stays fixed, even on a second device.
    const number = 1 + own.filter((each) => each.key < task.key).length;
    return { bot, detail: `Task ${number} of ${own.length + 1}` };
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
 */
export function linkReach(
  reader: Pick<Bot, "id" | "name" | "worksOn">,
  tasks: readonly Pick<Task, "key" | "botId" | "startedByBot">[],
  botName: (botId: string) => string | null,
  handed: boolean,
  chat?: { items: readonly LinkingItem[]; interSession: Transcript["interSession"] },
): string | null {
  const others = tasks.filter((task) => task.botId !== reader.id);
  if (!others.length) return null;
  if (reader.worksOn !== undefined)
    return `${reader.name} can only read its own tasks while working on another computer. A link to another bot's task works once it's back.`;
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
  return more.length === 0
    ? `Sending this link may let ${reader.name} read ${botName(first.botId) ?? "another bot"}'s task, including later messages.${handed ? "" : " You can unlink it."}`
    : `Sending these links may let ${reader.name} read other bots' tasks, including later messages.${handed ? "" : " You can unlink them."}`;
}

/** The key of the task whose row this window is dragging, while it does. */
let dragging: string | null = null;

/** The task whose row this window is dragging now, or null: what a drop target reads before a drop. */
export const draggedThread = (): string | null => dragging;

/** A row's drag starts (its task's key) or ends (null). */
export function dragThread(key: string | null): void {
  dragging = key;
}
