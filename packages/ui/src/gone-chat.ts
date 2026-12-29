// The open chat, once it leaves the engine's lists by no press here (#7283): another device settled
// or deleted it, or its bot went. It stays with its bot until the person opens something themselves,
// whether the list is whole, cut short or late, so a change from elsewhere never puts another chat in
// its place. What became of it is worked out each time from what the engine says then, never kept.
import {
  mainTaskKey,
  MAX_BOTS,
  MAX_LISTED_TASKS,
  NO_SUCH_TASK,
  type ArchivedList,
  type ArchivedPlace,
  type ArchivedTask,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { useEffect, useState } from "react";
import { holdsKept, readDraft } from "./kept-drafts.ts";
import { quotesKeptAt } from "./quotes.ts";
import { botListStamp } from "./stamp.ts";

/** Where a bot went with its chats, as far as the engine tells this person. */
export type Whereabouts = {
  /** Its bot went, and the chat with it: deleted, or moved to the computer `movedTo`. */
  botToo?: true;
  movedTo?: string;
  /** Nothing says which of the two it was. */
  unsure?: true;
};
/** The chat this window shows, as it was drawn last. */
export type OpenChat = {
  gatewayId: string;
  bot: Bot;
  task: Task;
  /** The lists held it while it was open here. */
  listed: boolean;
  /** The connection they last did on (`connectedAt`). */
  on: number | null;
  /** Its messages were read here. */
  read: boolean;
};
/** An open chat the lists hold no more, and what became of it. */
export type GoneChat = OpenChat &
  Whereabouts & {
    /** "unknown" until the engine has said which it was. */
    how: "unknown" | "settled" | "deleted";
  };

export const GONE_WORDS = {
  settled: "This chat was settled on another device.",
  reopen: "Reopen",
  reopening: "Reopening…",
  /** Why Send waits meanwhile: the engine takes no message for a settled chat. */
  waits: "Reopen this chat to send your message.",
  /** The same while the engine hasn't said what became of it. */
  unknown: "This chat isn’t in the list any more. Sending waits until it’s clear why.",
  deleted: "This chat was deleted on another device.",
  botDeleted: (bot: string) => `${bot} was deleted on another device, and this chat with it.`,
  botMoved: (bot: string, to: string) => `${bot} was moved to ${to}, and this chat with it.`,
  botGone: (bot: string) => `${bot} isn’t on this computer any more, nor is this chat.`,
  unsent: "Your unsent message is still here.",
  label: "Your unsent message",
  copy: "Copy",
  copied: "Copied your message.",
  notCopied: "Couldn't copy your message.",
  discard: "Discard",
  files: "Files you attached",
  filesNote:
    "Copy takes only the words. Attach the files again where you send them. Discard removes them from here.",
  onlyFiles: "Attach them again where you send them. Discard removes them from here.",
} as const;

/** What became of a chat that is no more, in a line. */
export const goneLine = ({ bot, botToo, movedTo, unsure }: GoneChat): string =>
  movedTo !== undefined
    ? GONE_WORDS.botMoved(bot.name, movedTo)
    : !botToo
      ? GONE_WORDS.deleted
      : unsure
        ? GONE_WORDS.botGone(bot.name)
        : GONE_WORDS.botDeleted(bot.name);

/** What a press here is settling or deleting, chats and bots, by their engine. */
const leaving = new Set<string>();
const at = (gatewayId: string | null, id: string) => JSON.stringify([gatewayId, id]);
/**
 * A press here takes the chats or bots `ids` away: said before the engine is asked, as its list can
 * change before its answer comes. Call what this returns with those that stay after all.
 */
export function leavesHere(
  gatewayId: string | null,
  ids: readonly string[],
): (stays?: (id: string) => boolean) => void {
  for (const id of ids) leaving.add(at(gatewayId, id));
  return (stays = () => true) => {
    for (const id of ids) if (stays(id)) leaving.delete(at(gatewayId, id));
  };
}
/** Whether the message box of a chat holds anything. */
function holdsUnsent(gatewayId: string, taskKey: string): boolean {
  const box = `engine:${gatewayId}|${taskKey}`;
  try {
    return readDraft(box) !== "" || holdsKept(box) || quotesKeptAt(gatewayId, taskKey);
  } catch {
    return true;
  }
}
/** The bots a press here is moving to another computer. */
const moving = new Set<string>();
/**
 * Said as the move starts. Its answer says that it did, not that a bot has gone. Call what this
 * returns when it was refused; a bot that an earlier press is moving stays marked.
 */
export function movesHere(gatewayId: string | null, botIds: readonly string[]): () => void {
  const added = botIds.map((id) => at(gatewayId, id)).filter((key) => !moving.has(key));
  for (const key of added) moving.add(key);
  return () => {
    for (const key of added) moving.delete(key);
  };
}
/**
 * The open chat's bot went by a move started here. With nothing unsent in the chat that goes on as
 * any press here does; else the chat stays, for its words. Decided once, as the bot goes.
 */
function movedHere({ gatewayId, bot, task, on }: OpenChat, state: MoveOf): boolean {
  const key = at(gatewayId, bot.id);
  if (!moving.has(key) || !whereabouts(bot.id, on, state).movedTo) return false;
  moving.delete(key);
  if (holdsUnsent(gatewayId, task.key)) return false;
  leaving.add(key);
  return true;
}
type MoveOf = Pick<ClawtrateState, "connection" | "engineWork">;

/** The chat and its bot are shown here, or left: what was pressed for them before is over. */
export function openedHere(gatewayId: string | null, ids: readonly string[]): void {
  for (const id of ids) leaving.delete(at(gatewayId, id));
}
/** Whether the lists of `state` have the chat or the bot `id`. */
export const isListed =
  ({ bots, tasksByBot }: Pick<ClawtrateState, "bots" | "tasksByBot">) =>
  (id: string): boolean =>
    bots.some((bot) => bot.id === id) ||
    Object.values(tasksByBot).some((tasks) => tasks.some(({ key }) => key === id));

type Lists = Pick<
  ClawtrateState,
  "connection" | "discovery" | "bots" | "tasksByBot" | "transcripts" | "engineWork"
>;

/** Whether `open` stays though the lists hold it no more, as no press here took it away. */
export function isHeld(
  open: OpenChat | null,
  state: Pick<Lists, "connection" | "bots" | "tasksByBot" | "engineWork">,
): open is OpenChat {
  if (open === null) return false;
  const { connection, bots, tasksByBot } = state;
  const { engine, gatewayId, onlyReads } = connection;
  // One waiting to be let in is given empty lists: no other chat is there to take its place.
  if (engine !== true || onlyReads || gatewayId !== open.gatewayId) return false;
  const { id } = open.bot;
  if ([open.task.key, id].some((each) => leaving.has(at(gatewayId, each)))) return false;
  if (!bots.some((bot) => bot.id === id)) return !movedHere(open, state);
  // What stands in for a main conversation gives way to it as it arrives.
  if (open.task.key === mainTaskKey(id)) return false;
  return tasksByBot[id]?.some(({ key }) => key === open.task.key) !== true;
}

/** Whether the lists are the engine's own, read on this connection. */
export function listsRead({ connection, discovery }: Pick<Lists, "connection" | "discovery">) {
  const { status, saved, gatewayId, connectedAt, target } = connection;
  const read = discovery.tasksRead;
  return (
    status === "connected" &&
    saved === undefined &&
    read?.gatewayId === gatewayId &&
    read.connectedAt === connectedAt &&
    read.target === target
  );
}

/** Where a bot that left the list went. It was last there on the connection `on`. */
function whereabouts(botId: string, on: number | null, state: MoveOf): Whereabouts {
  const { canManage, connectedAt } = state.connection;
  const { move, computer } = (canManage && state.engineWork) || {};
  // The one moving now leaves the list before it is counted.
  if (move?.bots.slice(0, move.moved + 1).some(({ id }) => id === botId))
    return {
      botToo: true,
      movedTo: computer === undefined ? "another computer" : shownComputer(computer),
    };
  // One that went while this window was away can have moved: an engine started again doesn't say.
  return { botToo: true, ...(!(canManage && on === connectedAt) && { unsure: true as const }) };
}

/**
 * What became of a chat that stays (`isHeld`), by what the engine says now. Null: nothing it says
 * stands in the way, so the chat is used as ever. `settled` is its answer on whether it has the chat
 * among the settled ones: null where it can't tell, undefined until it has answered.
 */
export function became(
  open: OpenChat,
  state: Lists,
  settled: boolean | null | undefined,
): GoneChat | null {
  const { bots, tasksByBot, transcripts } = state;
  const { bot, task } = open;
  const away = !bots.some(({ id }) => id === bot.id);
  if (settled && !away) return { ...open, how: "settled" };
  const read = listsRead(state);
  // The live engine lists all its bots, even at or above the core state bound.
  // At that size, a task read alone can't vouch for the bot list.
  const { connection, discovery } = state;
  const whole =
    bots.length < MAX_BOTS ||
    (connection.engine === true &&
      discovery.status === "ready" &&
      !discovery.partial &&
      botListStamp(connection, discovery) !== null);
  if (away && read && whole)
    return { ...open, how: "deleted", ...whereabouts(bot.id, open.on, state) };
  const own = transcripts[task.key];
  const missing = own?.status === "error" && own.error === NO_SUCH_TASK;
  if (missing && (open.listed || open.read)) return { ...open, how: "deleted" };
  // Opened from Search or a link and never listed, it is shown as ever.
  if (!open.listed) return null;
  if (read) {
    // It can't tell, or a list cut at its bound leaves out a bot or a chat that is there.
    if (away || settled === null) return null;
    const tasks = Object.values(tasksByBot).reduce((sum, each) => sum + each.length, 0);
    if (settled === false && tasks >= MAX_LISTED_TASKS) return null;
  }
  return { ...open, how: "unknown" };
}

/**
 * The settled chat `key` as the engine lists it, or null where it has none by that key. Its list
 * comes a page at a time, the last settled first.
 */
export async function settledAs(
  key: string,
  page: (after: ArchivedPlace | undefined) => Promise<ArchivedList>,
): Promise<ArchivedTask | null> {
  for (let after: ArchivedPlace | undefined; ;) {
    const { tasks, more } = await page(after);
    const found = tasks.find((task) => task.key === key);
    const last = tasks.at(-1);
    if (found || !more || !last || last.archivedAt === null) return found ?? null;
    after = { archivedAt: last.archivedAt, key: last.key };
  }
}

/** What became of `held`, the open chat that stays though the lists hold it no more. */
export function useGoneChat(
  held: OpenChat | null,
  state: Lists,
  bridge: Pick<ClawtrateBridge, "invoke">,
): GoneChat | null {
  const { connectedAt } = state.connection;
  const [answer, setAnswer] = useState<{
    of: string;
    settled: boolean | null;
    on: number | null;
  } | null>(null);
  const of = held && at(held.gatewayId, held.task.key);
  // Listed again, or another chat: what was said of it is over.
  if (answer !== null && answer.of !== of) setAnswer(null);
  const botId = held?.bot.id ?? null;
  const key = held?.task.key ?? null;
  const bot = state.bots.find(({ id }) => id === botId);
  const asks = held?.listed === true && bot !== undefined && listsRead(state);
  const archived = bot?.archivedTasks ?? 0;
  const error = key === null ? null : (state.transcripts[key]?.error ?? null);
  // Asked again with each change that can make the answer another one.
  useEffect(() => {
    if (!asks || of === null || botId === null || key === null) return;
    let live = true;
    const say = (settled: boolean | null) => {
      if (live) setAnswer({ of, settled, on: connectedAt });
    };
    settledAs(key, (after) =>
      bridge.invoke({ type: "listArchived", botId, ...(after && { after }) }),
    ).then(
      (settled) => say(settled !== null),
      // An engine that can't tell: the chat is used as ever, never held for good.
      () => say(null),
    );
    return () => {
      live = false;
    };
  }, [asks, of, botId, key, archived, error, connectedAt, bridge]);
  if (held === null) return null;
  const settled =
    answer?.of !== of || (answer.settled !== true && answer.on !== connectedAt)
      ? undefined
      : answer.settled;
  return became(held, state, settled);
}
