// The files a bot sends another bot with a message, or with an email: files of its own folder, and
// files the person gave it in this chat, which it names by the path it was told (`turns/files.ts`).
// Each is read whole and known by the hash of its bytes, so what a card showed and what goes are
// the same file.
import { basename, isAbsolute, relative, sep } from "node:path";
import { BotError, hashText, readBytes, walk } from "../bots/files.ts";
import { shownName } from "../bots/index.ts";
import {
  MAX_FILE_NAME_BYTES,
  MAX_MESSAGE_FILE_BYTES,
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
  type FilesRefused,
} from "../wire/frames.ts";
import { MAX_CARRY_BYTES } from "../carry.ts";
import { safeName } from "../turns/files.ts";
import { MAX_MAIL_FILE_BYTES, nameRefusal } from "./put.ts";
import { typeOf } from "./send-file.ts";
import { botFile, FILES_ELSEWHERE, refuse, type ToolContext } from "./tool.ts";

const MB = 1024 * 1024;

/** A file as it was read to go with a message. */
export interface OutgoingFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly hash: string;
}

/** What the files go with, as "a message", and the most they may be together. */
export interface Carrier {
  readonly a: string;
  readonly noun: string;
  readonly most: number;
}

const MESSAGE: Carrier = { a: "a", noun: "message", most: MAX_MESSAGE_FILE_BYTES };
export const MESSAGE_THERE: Carrier = { ...MESSAGE, most: MAX_CARRY_BYTES };
/** The files of an email: at most 25 MB together. */
export const EMAIL: Carrier = { a: "an", noun: "email", most: MAX_MAIL_FILE_BYTES };

/**
 * Why a message or an email with files doesn't go: with one file refused, none goes. A message's
 * refusal names the file for its card (`FilesRefused`); an email has none.
 */
const notSent = (
  words: string,
  why: FilesRefused["why"],
  name?: string,
  carrier: Carrier = MESSAGE,
): never =>
  carrier !== EMAIL
    ? refuse(`${words} Nothing was sent.`, {
        why,
        ...(name !== undefined && { name: name.slice(0, MAX_FILE_NAME_BYTES) }),
      })
    : refuse(`${words} Nothing was sent.`);

/** The file of this chat the person gave that `path` names, as the bot was told it; else none. */
function givenAt(context: ToolContext, path: string) {
  if (!isAbsolute(path)) return undefined;
  const parts = relative(context.taskFiles, path).split(sep);
  const [id = "", copy = ""] = parts;
  return context.record.view((state) => {
    const file = state.storedFile(id);
    if (file?.taskId !== context.taskId || file.messageId === null) return undefined;
    const message = state.message(file.messageId);
    // What a routine keeps is the person's too, also where the bot itself wrote the routine.
    const given = message?.fromBot === null || message?.checkInId != null;
    if (message?.role !== "person" || !given) return undefined;
    if (parts.length !== 2 || copy !== safeName(file.name)) return undefined;
    return { id, copy, name: file.name, hash: state.fileHash(id), messageId: message.id };
  });
}

/** The name the file at `path` goes by: a given file's own, else the last part of its path. */
export const outgoingName = (context: ToolContext, path: string): string =>
  givenAt(context, path)?.name ?? basename(path);

/** The names on the way to the file at `path`, its own last: a given file's own alone. */
export const outgoingParts = (context: ToolContext, path: string): readonly string[] =>
  isAbsolute(path) ? [outgoingName(context, path)] : path.split(/[\\/]/);

/** The bytes of a file the person gave: never the ones given once the bot's copy of them changed. */
function givenBytes(
  context: ToolContext,
  file: NonNullable<ReturnType<typeof givenAt>>,
  carrier: Carrier,
): Uint8Array {
  let bytes: Uint8Array | undefined;
  try {
    const folders = walk(context.taskFiles, [file.id], false);
    bytes = folders && readBytes(folders, file.copy, MAX_SENT_FILE_BYTES)?.bytes;
  } catch {
    // Not the plain file it was given as.
  }
  return bytes !== undefined && hashText(bytes) === file.hash
    ? bytes
    : notSent(
        `${shownName(file.name)} changed since it was given to you. Save your version in your ` +
          "folder and send that.",
        "given-changed",
        file.name,
        carrier,
      );
}

/** The bytes of a file of the bot's own folder. */
function ownBytes(context: ToolContext, path: string, carrier: Carrier): Uint8Array {
  const file = basename(path);
  const name = shownName(file);
  try {
    return botFile(context, path, MAX_SENT_FILE_BYTES);
  } catch (error) {
    if (!(error instanceof BotError)) throw error;
    if (error.code === "not-found") {
      return notSent(`${name} isn't in your folder.`, "not-there", file, carrier);
    }
    if (error.code === "too-large") {
      return notSent(
        `${name} is larger than ${MAX_SENT_FILE_BYTES / MB} MB, the most a file can be.`,
        "too-big",
        file,
        carrier,
      );
    }
    return notSent(
      `${name} can't go with ${carrier.a} ${carrier.noun}. Only a plain file in your folder, by its path there ` +
        "such as out/report.pdf, or a file the person gave you in this chat, by the path you were " +
        "told.",
      "not-its-own",
      file,
      carrier,
    );
  }
}

/**
 * Reads the files at `paths`, in order, and gives each one's bytes to `take`. Refused, with the
 * file's name and why, when one can't go.
 */
export async function readOutgoing(
  context: ToolContext,
  paths: readonly string[],
  take?: (bytes: Uint8Array) => void,
  carrier: Carrier = MESSAGE,
): Promise<OutgoingFile[]> {
  const { a, noun, most } = carrier;
  if (context.elsewhere) return notSent(FILES_ELSEWHERE, "from-elsewhere", undefined, carrier);
  // An email's card is the engine's own, whatever the bot's program asks itself.
  if (context.ownAsk && carrier !== EMAIL) return notSent(OWN_ASK, "own-asks");
  if (paths.length > MAX_MESSAGE_FILES) {
    const words = `${a === "a" ? "A" : "An"} ${noun} carries at most ${MAX_MESSAGE_FILES} files.`;
    return notSent(words, "too-many", undefined, carrier);
  }
  const files: OutgoingFile[] = [];
  let total = 0;
  // An email's files go by their names alone: two of one name would look the same to whoever gets it.
  const names = new Set<string>();
  for (const [at, path] of paths.entries()) {
    const given = givenAt(context, path);
    const name = given?.name ?? basename(path);
    const shown = shownName(name);
    if (paths.indexOf(path) !== at)
      return notSent(`${shown} is named twice.`, "named-twice", name, carrier);
    if (carrier === EMAIL && names.has(name.normalize("NFC")))
      return notSent(`Two of the files are named ${shown}.`, "named-twice", name, carrier);
    names.add(name.normalize("NFC"));
    // An email's card shows each name whole: none with a character that doesn't show.
    const hidden = carrier === EMAIL && /[\p{Default_Ignorable_Code_Point}\u2800]/u.test(name);
    const badName = hidden ? HIDDEN_IN_NAME : nameRefusal(name);
    if (badName !== undefined) {
      return notSent(`${shown} can't go with ${a} ${noun}. ${badName}`, "bad-name", name, carrier);
    }
    if (
      given &&
      carrier !== EMAIL &&
      context.record.view((state) => state.leadOnlyInChat(context.taskId, given.messageId))
    ) {
      return refuse(`${shown} was given to the lead while the team was removed. Nothing was sent.`);
    }
    const bytes = given ? givenBytes(context, given, carrier) : ownBytes(context, path, carrier);
    total += bytes.byteLength;
    if (total > most) {
      return notSent(
        `With ${shown}, these files are over ${most / MB} MB, the most one ${noun} ` + "can carry.",
        "too-big-together",
        undefined,
        carrier,
      );
    }
    const file = { name, type: typeOf(bytes, name), size: bytes.byteLength, hash: hashText(bytes) };
    take?.(bytes);
    files.push(file);
    // The files of one message can be large: the engine's other work goes on between them.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return files;
}

/** Why a name with a character that is never drawn can't go: the same words as `nameRefusal`. */
const HIDDEN_IN_NAME = "That file's name has a character a name can't have.";

/** Why a bot whose program asks for itself sends no files: its card can't show them. */
const OWN_ASK = "Files can't go with a message from this bot yet.";

/**
 * Reads the files at `paths` once more and keeps their bytes in the engine's store until
 * `release`. Refused when one isn't the file a yes was given for (`ToolContext.approved`).
 */
export async function takeOutgoing(
  context: ToolContext,
  paths: readonly string[],
  carrier: Carrier = MESSAGE,
): Promise<{ files: OutgoingFile[]; release: () => void }> {
  const held: string[] = [];
  const release = (): void => {
    for (const hash of held) context.files.release(hash);
    // What no task took is not kept.
    if (held.length > 0) context.sweepFiles();
  };
  try {
    const files = await readOutgoing(
      context,
      paths,
      (bytes) => {
        held.push(context.files.hold(bytes));
      },
      carrier,
    );
    const changed = files.find((file, at) => {
      const seen = context.approved?.[at];
      return seen !== undefined && (seen.hash !== file.hash || seen.name !== file.name);
    });
    if (changed !== undefined) {
      return notSent(
        `${shownName(changed.name)} changed after the person was asked, so their yes doesn't ` +
          "cover it. Ask again if it should still go.",
        "changed",
        changed.name,
      );
    }
    return { files, release };
  } catch (error) {
    release();
    throw error;
  }
}
