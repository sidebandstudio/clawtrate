import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type BotErrorCode = "invalid" | "not-found" | "exists" | "changed";

export class BotError extends Error {
  readonly code: BotErrorCode;

  constructor(code: BotErrorCode, message: string) {
    super(message);
    this.name = "BotError";
    this.code = code;
  }
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown }).code;

/** The entry at `path` itself, never what a link points at; undefined when there is none. */
export function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether `path` is a folder and not a link to one. */
export const isRealFolder = (path: string): boolean => entryAt(path)?.isDirectory() === true;

/** Makes the folder `path` when it is missing; refuses one that is a link or a file. */
export function ensureFolder(path: string): void {
  const entry = entryAt(path);
  if (entry === undefined) mkdirSync(path);
  else if (!entry.isDirectory())
    throw new BotError("invalid", "a folder in the way is not a folder");
}

/** The text of the plain file at `path`, or undefined when there is none. A link is refused. */
export function readPlainFile(path: string): string | undefined {
  const entry = entryAt(path);
  if (entry === undefined) return undefined;
  if (!entry.isFile()) throw new BotError("invalid", "not a plain file");
  let fd: number;
  try {
    // The open refuses a link swapped in after the check above.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    if (codeOf(error) === "ELOOP") throw new BotError("invalid", "not a plain file");
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new BotError("invalid", "not a plain file");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Replaces `folder/name` with `data` in one rename, through a new file beside it, so a reader
 * sees the old contents or the new ones. Something there that is not a plain file is refused.
 */
export function writeFileAtomic(folder: string, name: string, data: string | Uint8Array): void {
  const target = join(folder, name);
  const entry = entryAt(target);
  if (entry !== undefined && !entry.isFile()) throw new BotError("invalid", "not a plain file");
  const temp = join(folder, `.${name}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, data, { flag: "wx" });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export const hashText = (text: string): string => createHash("sha256").update(text).digest("hex");
