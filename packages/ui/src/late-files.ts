// Files added to a message's draft, and those picked once the box that opened the picker is gone
// (#6789). The system's picker answers its own box alone, which the page no longer has once another
// chat, Settings or Routines is shown. What is picked then goes to the chat it was opened from, or a
// notice says that it wasn't added: never to the chat shown now.
import { mainTaskKey, type Bot, type ClawtrateState } from "@clawtrate/core";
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
  }));

/**
 * `files` with `added`, or null where that is more than one message carries. A file added again
 * replaces one missing file of the same name, only if the whole batch fits.
 */
export function withAdded(
  files: readonly Attached[],
  added: readonly Attached[],
  limit: number,
): Attached[] | null {
  const names = added.map((file) => file.name);
  const left = files.filter((file) => {
    const at = file.missing ? names.indexOf(file.name) : -1;
    if (at !== -1) names.splice(at, 1);
    return at === -1;
  });
  // Messages that came back can hold more than one carries: what is added in place of a file
  // of theirs that is missing doesn't make it more.
  const most = Math.max(limit, names.length < added.length ? files.length : 0);
  return left.length + added.length > most ? null : [...left, ...added];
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

export type LateFiles = { text: string; tone: "info" | "danger" };

/**
 * Adds `list` to the draft kept at `key`, of the chat with `bot` that `chat` found now (`lateChat`),
 * and says what became of it.
 */
export function addLateFiles(
  key: string,
  list: ArrayLike<File> & Iterable<File>,
  to: { bot: string; limit: number; beside: boolean; chat: ReturnType<typeof lateChat> },
): LateFiles {
  const { bot, limit, chat } = to;
  const at = key.indexOf("|");
  const [scope, task] = [key.slice(0, at), key.slice(at + 1)];
  const one = list.length === 1;
  const which = one ? list[0]!.name : `${list.length} files`;
  const notAdded = (why: string): LateFiles => ({
    text: `${which} ${one ? "wasn't" : "weren't"} added. ${why}`,
    tone: "danger",
  });
  if (chat === null || !keepsFilesAway(scope) || !reachable(key))
    return notAdded(`The chat you chose ${one ? "it" : "them"} for isn't listed any more.`);
  // Never a copy of an oversized list.
  const added = list.length > limit ? null : attachedOf(list, to.beside);
  if (added === null || withAdded(keptFilesOf(scope, task), added, limit) === null)
    return notAdded(`One message to ${bot} takes up to ${limit} files.`);
  changeKept(key, (files) => limitPreviews(scope, task, withAdded(files, added, limit) ?? files));
  const place = chat.title === null ? bot : `${bot} in “${chat.title}”`;
  return { text: `${which} ${one ? "is" : "are"} in your message to ${place}.`, tone: "info" };
}
