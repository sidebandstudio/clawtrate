// Files added to a message's draft, and those picked once the box that opened the picker is gone
// (#6789). The system's picker answers its own box alone, which the page no longer has once another
// chat, Settings or Routines is shown. What is picked then goes to the chat it was opened from, or a
// notice says that it wasn't added: never to the chat shown now.
import {
  mainTaskKey,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { FOLDER, isFolder } from "./file-refusals.ts";
import { changeKept, keepsFilesAway, keptFilesOf, limitPreviews } from "./kept-files.ts";
import type { Attached } from "./kept-files.ts";
import { drawable } from "./picture-preview.ts";
import { reachable } from "./unsent-here.ts";

/** The files of `list` as a draft holds them; `beside`: added beside a secret answer. */
export const attachedOf = (list: Iterable<File>, beside: boolean): Attached[] =>
  [...list].map((file) => ({
    key: `${file.name}:${file.size}:${Math.random().toString(36).slice(2)}`,
    name: file.name,
    bytes: file.size,
    changed: file.lastModified,
    mimeType: file.type || "application/octet-stream",
    file,
    info: null,
    error: null,
    preview: null,
    drawing: drawable(file) ? file : null,
    picture: null,
    ...(beside && { besideSecret: true as const }),
    ...(isFolder(file) && { file: null, error: FOLDER }),
  }));

/** Whether `file` is the one of this key that could not be read, and still waits for another choice. */
const isUnread = (file: Attached, key: string) => file.key === key && file.unreadable === true;

/**
 * `files` with `added`, or null where that is more than one message carries. A file added again
 * replaces one missing file of the same name, only if the whole batch fits. One chosen again for the
 * file `insteadOf` that could not be read takes that one's place, and no other's (#6648).
 */
export function withAdded(
  files: readonly Attached[],
  added: readonly Attached[],
  limit: number,
  insteadOf?: string,
): Attached[] | null {
  // A replacement takes the missing file's place in the question, even with its page removed.
  const replace = (file: Attached, chosen: Attached): Attached =>
    file.reading ? { ...chosen, reading: file.reading } : chosen;
  if (insteadOf !== undefined) {
    const [chosen] = added;
    return files.map((file) =>
      chosen && isUnread(file, insteadOf)
        ? replace(file, { ...chosen, ...(file.besideSecret && { besideSecret: true as const }) })
        : file,
    );
  }
  const extra = [...added];
  const restored = files.map((file) => {
    if (!file.missing) return file;
    const at = extra.findIndex((pick) => pick.name === file.name);
    return at === -1 ? file : replace(file, extra.splice(at, 1)[0]!);
  });
  // Messages that came back can hold more than one carries: what is added in place of a file
  // of theirs that is missing doesn't make it more.
  const most = Math.max(limit, extra.length < added.length ? files.length : 0);
  return restored.length + extra.length > most ? null : [...restored, ...extra];
}

/**
 * The chat `task` of `bot` on the engine `gatewayId`, as it is now: null once it isn't listed any more,
 * or its bot is another that was given the same id. `title` is null for the bot's main chat, which
 * may stand at the bot's own key before the engine lists it, and for a chat of another engine, which
 * this list says nothing of.
 */
export function lateChat(
  { bots, tasksByBot, connection }: Pick<ClawtrateState, "bots" | "tasksByBot" | "connection">,
  gatewayId: string | null,
  bot: Pick<Bot, "id" | "createdAt">,
  task: string,
): { title: string | null } | null {
  if (connection.gatewayId !== gatewayId) return { title: null };
  const now = bots.find((each) => each.id === bot.id);
  const known = now?.createdAt !== undefined && bot.createdAt !== undefined;
  if (known && now.createdAt !== bot.createdAt) return null;
  if (task === mainTaskKey(bot.id)) return { title: null };
  const listed = now && tasksByBot[bot.id]?.find((each) => each.key === task);
  return listed ? { title: listed.isMain === true ? null : listed.title } : null;
}

/**
 * Whether the chat of `task` may ask for a secret now: a question of it that `seen` has says so, or it
 * waits on one that none of `seen` has, which could be.
 */
export function maySecretAsk(
  task: Pick<Task, "asking"> | undefined,
  seen: readonly (Transcript | undefined)[],
): boolean {
  const cards = seen.flatMap((chat) => chat?.questions ?? []);
  const open = cards.filter(({ status }) => status === "pending");
  if (open.some(({ questions }) => questions.some(({ secret }) => secret))) return true;
  const asking = task?.asking;
  return asking?.kind === "question" && !cards.some(({ id }) => id === asking.requestId);
}

export type LateFiles = { text: string; tone: "info" | "danger" };

/**
 * Adds `list` to the draft kept at `key`, of the chat with `bot` that `chat` found now (`lateChat`),
 * and says what became of it. `secret`: the chat asks for a secret, or did since the picker was opened.
 * The files may be part of that, and a draft that isn't on screen can't show that they won't be kept:
 * none is, and what is said names neither. `insteadOf`: the file they were chosen again for (#6648).
 */
export function addLateFiles(
  key: string,
  list: ArrayLike<File> & Iterable<File>,
  to: {
    bot: string;
    limit: number;
    secret: boolean;
    chat: ReturnType<typeof lateChat>;
    insteadOf?: string | undefined;
  },
): LateFiles {
  const { bot, limit, insteadOf } = to;
  const at = key.indexOf("|");
  const [scope, task] = [key.slice(0, at), key.slice(at + 1)];
  const one = list.length === 1;
  const them = one ? "it" : "them";
  const chat = keepsFilesAway(scope) && reachable(key) ? to.chat : null;
  const gone = `The chat you chose ${them} for isn't listed any more.`;
  const what = one ? "The file wasn't" : "The files weren't";
  const unread =
    insteadOf === undefined
      ? null
      : keptFilesOf(scope, task).find((file) => isUnread(file, insteadOf));
  if (to.secret || unread?.besideSecret) {
    const why = chat === null ? gone : `Choose ${them} again in the chat with ${bot}.`;
    return { text: `${what} added. ${why}`, tone: "danger" };
  }
  const which = one ? list[0]!.name : `${list.length} files`;
  const notAdded = (why: string): LateFiles => ({
    text: `${which} ${one ? "wasn't" : "weren't"} added. ${why}`,
    tone: "danger",
  });
  if (chat === null) return notAdded(gone);
  // Taken off, it no longer says whether it was beside a secret: neither is named.
  if (unread === undefined) {
    const why = `The one to replace isn't in your message to ${bot} any more.`;
    return { text: `${what} added. ${why}`, tone: "danger" };
  }
  // Never a copy of an oversized list.
  const added = list.length > limit ? null : attachedOf(list, false);
  if (added === null || withAdded(keptFilesOf(scope, task), added, limit, insteadOf) === null)
    return notAdded(`One message to ${bot} takes up to ${limit} files.`);
  changeKept(key, (now) =>
    limitPreviews(scope, task, withAdded(now, added, limit, insteadOf) ?? now),
  );
  const place = chat.title === null ? bot : `${bot} in “${chat.title}”`;
  return { text: `${which} ${one ? "is" : "are"} in your message to ${place}.`, tone: "info" };
}
