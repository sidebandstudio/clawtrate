// A file added beside a secret, once its message is sent (#6804). Its name may be part of the secret,
// so nothing kept on this device says it. The engine is given it with the message, as the person
// meant, and gives it back with Edit. Which of the message's files it was is kept here meanwhile, by
// the id the message was sent under and by place alone: no name, and nothing of what is in it.
import { sendAgainPrefix, type AttachmentInfo, type BridgeResultByType } from "@clawtrate/core";
import { onDropped, storage } from "./kept-drafts.ts";

/** What such a file is called wherever it is kept, and so once the window that had its name is gone. */
export const PRIVATE_FILE = "Private file";
/** What is kept of a file, and whether it was added beside a secret. */
export type SavedFile = AttachmentInfo & { besideSecret?: true };
/** `info` as it is kept on this device. */
export const unnamed = (info: AttachmentInfo): AttachmentInfo => ({
  ...info,
  fileName: PRIVATE_FILE,
});

/**
 * `files`: their places in the message, or with `all` every one. `ids`: the engine's for it, and for
 * it sent again.
 */
type Mark = { at: number; files: number[]; ids: string[]; all?: true };
type Named = { name: string; sendId: string; mark: Mark };
// Named as a draft's parts are, so it goes with its chat, its bot or its computer (`dropDrafts`).
const START = "clawtrate.draft-private-files.";
/** A message that nothing here saw the end of may be edited or tried again for this long. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** Those the storage has no room for: they hold in this window. */
const here = new Map<string, Mark>();
onDropped((which) => {
  for (const name of [...here.keys()])
    if (which(name.slice(START.length, name.lastIndexOf("|")))) here.delete(name);
});

function read(name: string): Mark | null {
  try {
    const mark = here.get(name) ?? (JSON.parse(storage().getItem(name) ?? "null") as Mark | null);
    if (!mark || !Array.isArray(mark.files) || !Array.isArray(mark.ids)) return null;
    return Date.now() - mark.at <= KEEP_MS ? mark : null;
  } catch {
    return null;
  }
}
function put(name: string, mark: Mark): void {
  try {
    storage().setItem(name, JSON.stringify(mark));
    here.delete(name);
  } catch {
    here.set(name, mark);
  }
}
function remove(name: string): void {
  here.delete(name);
  try {
    storage().removeItem(name);
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
}
function namesOf(start: string): string[] {
  const names = new Set(here.keys());
  try {
    const store = storage();
    for (let at = 0; at < store.length; at += 1) names.add(store.key(at) ?? "");
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  return [...names].filter((name) => name.startsWith(start));
}
/** Those of the chat whose draft is `key`. */
const marksOf = (key: string): Named[] =>
  namesOf(`${START}${key}|`).flatMap((name) => {
    const mark = read(name);
    return mark ? [{ name, sendId: name.slice(START.length + key.length + 1), mark }] : [];
  });

/** The message `sendId` leaves the draft `key`, with a file from beside a secret at each of `files`. */
export function markPrivate(key: string, sendId: string, files: number[]): void {
  for (const name of namesOf(START)) if (read(name) === null) remove(name);
  if (files.length > 0) put(`${START}${key}|${sendId}`, { at: Date.now(), files, ids: [] });
}

/**
 * The marks of the message `messageId`, which went under `sendId` where its engine says so. Tried
 * again it goes under an id made from the message it is again. Each then knows it by `messageId` too.
 */
function known(marks: readonly Named[], messageId: string, sendId?: string | null): Named[] {
  const its = marks.filter(
    (each) =>
      each.sendId === sendId ||
      each.mark.ids.includes(messageId) ||
      (sendId && each.mark.ids.some((id) => sendId.startsWith(sendAgainPrefix(id)))),
  );
  return its.map((each) => {
    if (each.mark.ids.includes(messageId)) return each;
    const mark = { ...each.mark, ids: [...each.mark.ids, messageId] };
    put(each.name, mark);
    return { ...each, mark };
  });
}

/** The engine has the message `sendId` of the draft `key`, as `messageId`. */
export function privateSent(key: string, sendId: string, messageId: unknown): void {
  const mark = marksOf(key).filter((each) => each.sendId === sendId);
  if (typeof messageId === "string") known(mark, messageId, sendId);
}

/** The files Edit gives back of the message `messageId`, each with whether it is a private one. */
export function filesBack(
  key: string,
  messageId: string,
  { attachments, sendId }: Pick<BridgeResultByType["takeBackMessage"], "attachments" | "sendId">,
): SavedFile[] {
  const marks = marksOf(key);
  const its = known(marks, messageId, sendId);
  // An engine from before it said, and a message whose answer never came: it may be this one.
  const unsaid =
    its.length === 0 && sendId === undefined && marks.some(({ mark }) => mark.ids.length === 0);
  return attachments.map((info, at) =>
    unsaid || its.some(({ mark }) => mark.all || mark.files.includes(at))
      ? { ...info, besideSecret: true as const }
      : info,
  );
}

/**
 * The message is out of the chat, by the engine's id for it, or never got there, by its own. One it
 * was tried again from is in the chat still, and can be tried again: the mark goes with the last.
 */
export function endPrivate(key: string, id: string): void {
  for (const { name, sendId, mark } of marksOf(key)) {
    const ids = mark.ids.filter((each) => each !== id);
    if (sendId === id || (ids.length === 0 && mark.ids.length > 0)) remove(name);
    else if (ids.length < mark.ids.length) put(name, { ...mark, ids });
  }
}

export const privateCopies = (from: string, to: string) =>
  marksOf(from).map(
    ({ sendId, mark }) => [`${START}${to}|${sendId}`, JSON.stringify(mark)] as const,
  );

/** The draft of `from` is that of `to` from now on, and so are the messages sent from it. */
export function movePrivate(from: string, to: string): void {
  for (const { name, sendId, mark } of marksOf(from)) {
    remove(name);
    put(`${START}${to}|${sendId}`, mark);
  }
}

/** The runs of the messages `messageIds` finished: none of those is edited or tried again. */
export function endFinished(key: string, messageIds: readonly string[]): void {
  for (const { name, mark } of marksOf(key))
    if (mark.ids.some((id) => messageIds.includes(id))) remove(name);
}

/** Whether the chat has such a file, and nothing says yet if it is in the message `messageId`. */
export function mayBePrivate(key: string, messageId: string): boolean {
  const marks = marksOf(key);
  return marks.length > 0 && !marks.some(({ mark }) => mark.ids.includes(messageId));
}

/**
 * The message `messageId` goes again together with others of its run, whose files' places in the new
 * one aren't known here: in a chat that has such a file, each file of that one counts as one.
 */
export function allPrivate(key: string, messageId: string): void {
  if (marksOf(key).length === 0) return;
  const name = `${START}${key}|${sendAgainPrefix(messageId)}`;
  put(name, { at: Date.now(), files: [], ids: [messageId], all: true });
}

/** The message `messageId` went under `sendId`: where it has such a file, it is known by both. */
export function learnPrivate(key: string, messageId: string, sendId?: string | null): void {
  known(marksOf(key), messageId, sendId);
}
