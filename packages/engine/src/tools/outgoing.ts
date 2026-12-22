// The files a bot sends another bot with a message: files of its own folder, and files the person
// gave it in this chat, which it names by the path it was told (`turns/files.ts`). Each is read
// whole and known by the hash of its bytes, so what a card showed and what goes are the same file.
import { basename, isAbsolute, relative, sep } from "node:path";
import { BotError, hashText, readBytes, walk } from "../bots/files.ts";
import { shownName } from "../bots/index.ts";
import {
  MAX_FILE_NAME_BYTES,
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
  MAX_TASK_FILE_BYTES,
  type FilesRefused,
} from "../wire/frames.ts";
import { safeName } from "../turns/files.ts";
import { nameRefusal } from "./put.ts";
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

/** Why a message with files doesn't go: with one file refused, none goes, and no message. */
const notSent = (words: string, why: FilesRefused["why"], name?: string): never =>
  refuse(`${words} Nothing was sent.`, {
    why,
    ...(name !== undefined && { name: name.slice(0, MAX_FILE_NAME_BYTES) }),
  });

/** The file of this chat the person gave that `path` names, as the bot was told it; else none. */
function givenAt(context: ToolContext, path: string) {
  if (!isAbsolute(path)) return undefined;
  const parts = relative(context.taskFiles, path).split(sep);
  const [id = "", copy = ""] = parts;
  return context.record.view((state) => {
    const file = state.storedFile(id);
    if (file?.taskId !== context.taskId || file.messageId === null) return undefined;
    const message = state.message(file.messageId);
    if (message?.role !== "person" || message.fromBot !== null) return undefined;
    if (parts.length !== 2 || copy !== safeName(file.name)) return undefined;
    return { id, copy, name: file.name, hash: state.fileHash(id) };
  });
}

/** The bytes of a file the person gave: never the ones given once the bot's copy of them changed. */
function givenBytes(
  context: ToolContext,
  file: NonNullable<ReturnType<typeof givenAt>>,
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
      );
}

/** The bytes of a file of the bot's own folder. */
function ownBytes(context: ToolContext, path: string): Uint8Array {
  const file = basename(path);
  const name = shownName(file);
  try {
    return botFile(context, path, MAX_SENT_FILE_BYTES);
  } catch (error) {
    if (!(error instanceof BotError)) throw error;
    if (error.code === "not-found") {
      return notSent(`${name} isn't in your folder.`, "not-there", file);
    }
    if (error.code === "too-large") {
      return notSent(
        `${name} is larger than ${MAX_SENT_FILE_BYTES / MB} MB, the most a file can be.`,
        "too-big",
        file,
      );
    }
    return notSent(
      `${name} can't go with a message. Only a plain file in your folder, by its path there such ` +
        "as out/report.pdf, or a file the person gave you in this chat, by the path you were told.",
      "not-its-own",
      file,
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
): Promise<OutgoingFile[]> {
  if (context.elsewhere) return notSent(FILES_ELSEWHERE, "from-elsewhere");
  if (context.ownAsk) return notSent(OWN_ASK, "own-asks");
  if (paths.length > MAX_MESSAGE_FILES) {
    return notSent(`A message carries at most ${MAX_MESSAGE_FILES} files.`, "too-many");
  }
  const files: OutgoingFile[] = [];
  let total = 0;
  for (const [at, path] of paths.entries()) {
    const given = givenAt(context, path);
    const name = given?.name ?? basename(path);
    const shown = shownName(name);
    if (paths.indexOf(path) !== at) return notSent(`${shown} is named twice.`, "named-twice", name);
    const badName = nameRefusal(name);
    if (badName !== undefined) {
      return notSent(`${shown} can't go with a message. ${badName}`, "bad-name", name);
    }
    const bytes = given ? givenBytes(context, given) : ownBytes(context, path);
    total += bytes.byteLength;
    if (total > MAX_TASK_FILE_BYTES) {
      return notSent(
        `With ${shown}, these files are over ${MAX_TASK_FILE_BYTES / MB} MB, the most one message ` +
          "can carry.",
        "too-big-together",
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

/** Why a bot whose program asks for itself sends no files: its card can't show them. */
const OWN_ASK = "Files can't go with a message from this bot yet.";

/**
 * Reads the files at `paths` once more and keeps their bytes in the engine's store until
 * `release`. Refused when one isn't the file a yes was given for (`ToolContext.approved`).
 */
export async function takeOutgoing(
  context: ToolContext,
  paths: readonly string[],
): Promise<{ files: OutgoingFile[]; release: () => void }> {
  const held: string[] = [];
  const release = (): void => {
    for (const hash of held) context.files.release(hash);
    // What no task took is not kept.
    if (held.length > 0) context.sweepFiles();
  };
  try {
    const files = await readOutgoing(context, paths, (bytes) => {
      held.push(context.files.hold(bytes));
    });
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
