// The files another bot sent with a message, or a person sent to a bot on another machine, as the
// bot that got them has them: a copy of each in `received/` in its own folder. A copy never takes
// the place of a file: a name that is taken gets a number. The names an agent's program reads as a
// bot's instructions count as taken, always.
import { constants, copyFileSync, existsSync, linkSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fitName, nameParts, safeFileName } from "../safe-file-name.ts";
import {
  codeOf,
  confirmFolders,
  entryAt,
  hashText,
  isDeviceName,
  readSteadyBytes,
  seeFolder,
  walk,
  writeNewFile,
} from "./files.ts";
import { foldedName } from "./references.ts";

/** The folder of a bot's own folder its copies are in. */
export const RECEIVED_FOLDER = "received";

/** The files the agents' programs read as standing instructions, in any case. */
export const INSTRUCTION_FILES = [
  "AGENTS.md",
  "AGENTS.override.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "GEMINI.md",
  "AmazonQ.md",
  "CONTEXT.md",
  "copilot-instructions.md",
] as const;
const INSTRUCTIONS: ReadonlySet<string> = new Set(INSTRUCTION_FILES.map(foldedName));

/**
 * The `n`th name a copy of the file named `name` may take, from 1: a name safe to save under, then
 * "report (2).pdf" and on. Undefined for the first when it is one of `INSTRUCTION_FILES` or a name
 * a system keeps for a device.
 */
export function receivedName(name: string, n: number): string | undefined {
  // Windows drops the dots at a name's end.
  const safe = safeFileName(name).replace(/[\s.]+$/u, "") || "file";
  if (n === 1) return INSTRUCTIONS.has(foldedName(safe)) || isDeviceName(safe) ? undefined : safe;
  const { stem, ending } = nameParts(safe);
  return fitName(stem, ` (${n})${ending}`);
}

/** A file to be put in a bot's `received/`: its bytes are at `from`, or what `from` gives. */
export interface ReceivedFile {
  readonly id: string;
  readonly name: string;
  readonly hash: string;
  readonly size: number;
  readonly from: string | (() => Uint8Array);
  /** The name its copy was given before, when it was. */
  readonly placed?: string | undefined;
}

/** The bot's folder and its `received/`, which must be real folders; it is made when `make`. */
const receivedIn = (folder: string, make: boolean) => walk(folder, [RECEIVED_FOLDER], make);

/** Whether files can go in the bot's `received/`: nothing else has that name in its folder. */
export function canReceive(folder: string): boolean {
  try {
    if (seeFolder(folder) === undefined) return false;
    receivedIn(folder, false);
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the bot's own copy of each of `files` is, in order, each put there unless the one put
 * before is there with the same bytes. `keep` is told each new copy's name before it is there, so
 * one that is there is always known by its name. All of them or none: when one can't be put there,
 * those put there go again, and it throws. Those put before this call go too, unless `given`: the
 * bot was given the message with them, so they are its own.
 */
export function receiveFiles(
  folder: string,
  files: readonly ReceivedFile[],
  given: boolean,
  keep: (file: ReceivedFile, name: string) => void,
): string[] {
  const folders = receivedIn(folder, true)!;
  const received = folders.at(-1)!.path;
  const made: string[] = [];
  const tempOf = (file: ReceivedFile): string => join(received, `.${file.id}.tmp`);
  /** Whether the copy put there before is there still, as it was put. */
  const stands = (file: ReceivedFile): boolean => {
    if (file.placed === undefined) return false;
    try {
      const bytes = readSteadyBytes(folders, file.placed, file.size);
      return bytes !== undefined && hashText(bytes) === file.hash;
    } catch {
      // Changed since, or something else has its name now: this bot's own, and left alone.
      return false;
    }
  };
  const place = (file: ReceivedFile): string => {
    const temp = tempOf(file);
    try {
      if (typeof file.from === "string") {
        copyFileSync(file.from, temp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      } else {
        const bytes = file.from();
        confirmFolders(folders);
        writeNewFile(received, basename(temp), bytes);
      }
      for (let n = 1; ; n += 1) {
        const name = receivedName(file.name, n);
        if (name === undefined || entryAt(join(received, name)) !== undefined) continue;
        keep(file, name);
        confirmFolders(folders);
        const path = join(received, name);
        try {
          putAt(temp, path);
        } catch (error) {
          // Taken since it was looked for.
          if (codeOf(error) === "EEXIST") continue;
          throw error;
        }
        made.push(path);
        confirmFolders(folders);
        return path;
      }
    } finally {
      rmSync(temp, { force: true });
    }
  };
  try {
    // What a crash left half-way first: a copy that still has its first name too isn't read as one.
    for (const file of files) rmSync(tempOf(file), { force: true });
    const there = files.map((file) => (stands(file) ? join(received, file.placed!) : undefined));
    if (!given) made.push(...there.filter((path) => path !== undefined));
    return files.map((file, at) => there[at] ?? place(file));
  } catch (error) {
    for (const path of made) rmSync(path, { force: true });
    throw error;
  }
}

/** Gives the file at `temp` the name `path`, whole, and only while nothing has it. */
function putAt(temp: string, path: string): void {
  try {
    linkSync(temp, path);
  } catch (error) {
    if (codeOf(error) === "EEXIST" || existsSync(path)) throw error;
    // A disk without links.
    copyFileSync(temp, path, constants.COPYFILE_EXCL);
  }
}
