// What an agent is handed of a person's files: a copy of each in a folder of the task's own,
// `<home>/task-files/<taskId>/<fileId>/<safe name>`, made when a turn first carries the file and
// kept while the task is, so a later turn can still read what an earlier one named. The copy's
// name is the engine's own making, so every disk takes it; the person's name goes beside the path
// in what the agent is told. What the agent writes there never reaches the store. A task's folder
// goes when the task is deleted or its bot purged, and at start when it belongs to no task. When a
// message's files can't all be made ready its agent is given none, and the copies just made for it
// go again. Files another bot sent are the bot's own instead: its copies are in `received/` in its
// folder, put there as the turn starts, and only each copy's name is kept here, so a turn started
// again finds it. No error of this module says a path or the system's own words.
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { TurnFile } from "@clawtrate/agents";
import { receiveBotFiles } from "../bots/index.ts";
import { notOwnFolder } from "../bots/own-folder.ts";
import type { EngineRecord } from "../record.ts";
import type { FileToCarry } from "../carry.ts";
import type { FileStore } from "../tools/files.ts";

/** Why a turn could not start with its files. */
export const FILES_NOT_READY =
  "The files sent with this message could not be made ready for the bot.";

/** A copy's name keeps at most this many characters of the original's stem. */
const STEM_CHARS = 40;
/** Names some systems keep for devices, with or without an ending. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
const ID = /^[\w-]+$/;
/** The folder of the engine's home the copies are in, each task's in a folder of its own. */
export const TASK_FILES_FOLDER = "task-files";

/**
 * A name every disk takes for a copy of the file the person named `name`: the plain letters,
 * digits, spaces, hyphens and underscores of its stem, at most `STEM_CHARS` of them, and its last
 * ending when that is a short plain one; "file" for a stem with none of them or a device's name.
 */
export function safeName(name: string): string {
  const dot = name.lastIndexOf(".");
  const ending = dot > 0 ? name.slice(dot + 1) : "";
  const kept = /^[A-Za-z0-9]{1,8}$/.test(ending) ? `.${ending.toLowerCase()}` : "";
  const stem = (dot > 0 ? name.slice(0, dot) : name)
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .slice(0, STEM_CHARS)
    .trim();
  return `${stem === "" || RESERVED.test(stem) ? "file" : stem}${kept}`;
}

export interface TaskFiles {
  /**
   * The task's files as its agent is handed them, each copied the first time: their paths, names
   * and types, in order. Throws `FILES_NOT_READY` when one cannot be copied, and takes back the
   * copies it made; those that were there before stay.
   */
  give(taskId: string, fileIds: readonly string[]): TurnFile[];
  /**
   * Files another bot sent the task's bot, as its agent is handed them: its own copies in its
   * folder, every one of them or none. Throws `FILES_NOT_READY` when one cannot be put there.
   * `given`: the agent was given the message before, so the copies already there are the bot's.
   */
  receive(taskId: string, botId: string, fileIds: readonly string[], given: boolean): TurnFile[];
  /**
   * The task's files as they go to the machine its bot works on, read from the store: nothing is
   * copied here. Its reads throw `FILES_NOT_READY`.
   */
  stored(taskId: string, fileIds: readonly string[]): FileToCarry[];
  /** The task's own folder the copies go in, whether any is there yet or not. */
  folder(taskId: string): string;
  /** Stops removing folders as tasks go, and copies no agent was given. */
  close(): void;
}

/** In a file's folder here, for one another bot sent: the name its copy has in `received/`. */
const PLACED = "placed";

/** A copy `give` was making, for a message whose agent has been given none of its files. */
interface Ungiven {
  /** The task's folder and the file's own in it, each with the folder that was there then. */
  readonly folders: readonly { path: string; was: string | undefined }[];
  /** Whether `give` made the file's own folder. */
  readonly madeFolder: boolean;
  /** Its name while it is made, and its name once whole. */
  readonly part: string;
  readonly path: string;
  /** The file as the copy left it; undefined when no copy was made. */
  copy?: string | undefined;
}

/** Removes the folder at `path` when nothing is in it. */
function removeEmpty(path: string): void {
  try {
    rmdirSync(path);
  } catch {
    // Something is in it, or it can't go: an empty folder goes with its task's.
  }
}

/** Which folder is at `path`, never through a link; undefined when none is. */
function folderAt(path: string): string | undefined {
  const found = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return found?.isDirectory() ? `${found.dev}:${found.ino}` : undefined;
}

/**
 * Which file is at `path`, as it was last written and last changed, never through a link;
 * undefined when none is.
 */
function fileAt(path: string): string | undefined {
  const found = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return found?.isFile()
    ? `${found.dev}:${found.ino}:${found.size}:${found.mtimeNs}:${found.ctimeNs}`
    : undefined;
}

/** Whether `fileAt` saw one file, as written, in both, whenever it was last changed. */
function sameWritten(one: string | undefined, other: string | undefined): boolean {
  const written = (seen: string) => seen.slice(0, seen.lastIndexOf(":"));
  return one !== undefined && other !== undefined && written(one) === written(other);
}

export function createTaskFiles(
  home: string,
  record: EngineRecord,
  store: FileStore,
  botsRoot: string,
): TaskFiles {
  const folder = join(home, TASK_FILES_FOLDER);
  const taskFolder = (taskId: string): string => {
    if (!ID.test(taskId)) throw new Error(FILES_NOT_READY);
    return join(folder, taskId);
  };
  /** Removes, without following a link, each task's folder whose task is gone. */
  const sweep = (): void => {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return; // Nothing was ever copied.
    }
    for (const name of names) {
      if (record.view((state) => state.task(name)) !== undefined) continue;
      try {
        rmSync(join(folder, name), { recursive: true, force: true });
      } catch {
        // Tried again at the next start.
      }
    }
  };
  sweep();
  /** By the name each is made under. Only this process knows them: none is looked for on the disk. */
  const ungiven = new Map<string, Ungiven>();
  /**
   * Takes back each copy no agent was given, while it is the very file `give` made, unchanged and
   * where it was made: anything else there is the agent's. One the system won't remove yet is kept
   * for the next time.
   */
  const takeBack = (): void => {
    for (const [key, { folders, madeFolder, part, path, copy }] of ungiven) {
      try {
        if (folders.every((folder) => folderAt(folder.path) === folder.was)) {
          for (const name of [part, path]) {
            if (copy !== undefined && fileAt(name) === copy) rmSync(name, { force: true });
          }
          if (madeFolder) removeEmpty(folders.at(-1)!.path);
        }
        ungiven.delete(key);
      } catch {
        // Held open by another program: tried again at the record's next event, or at the close.
      }
    }
  };
  const unsubscribe = record.subscribe((event) => {
    if (event.kind === "task.deleted" || event.kind === "bot.purged") sweep();
    takeBack();
  });
  const storedRow = (taskId: string, fileId: string): Record<string, unknown> | null => {
    const found = record.readers()["file.stored"]?.({ taskId, fileId });
    return found && "value" in found ? (found.value as Record<string, unknown> | null) : null;
  };
  /** The name kept for the file's copy, when one was put in the bot's folder. */
  const placedAs = (own: string): string | undefined => {
    try {
      return readFileSync(join(own, PLACED), "utf8");
    } catch {
      return undefined;
    }
  };
  return {
    receive(taskId, botId, fileIds, given) {
      try {
        const own = (fileId: string): string => {
          if (!ID.test(fileId)) throw new Error("Not a file's id.");
          return join(taskFolder(taskId), fileId);
        };
        const files = fileIds.flatMap((id) => {
          const row = storedRow(taskId, id);
          if (row === null) return [];
          const hash = String(row.hash);
          return [
            {
              id,
              name: String(row.name),
              type: String(row.type),
              hash,
              size: Number(row.size),
              from: store.path(hash),
              placed: placedAs(own(id)),
            },
          ];
        });
        if (notOwnFolder(record, botsRoot, botId) !== undefined) throw new Error(FILES_NOT_READY);
        const paths = receiveBotFiles(botsRoot, botId, files, given, (file, name) => {
          mkdirSync(own(file.id), { recursive: true, mode: 0o700 });
          writeFileSync(join(own(file.id), PLACED), name);
        });
        return files.map(({ name, type }, at) => ({
          path: paths[at]!,
          name,
          mimeType: type,
          fromBot: true as const,
        }));
      } catch {
        throw new Error(FILES_NOT_READY);
      }
    },
    give(taskId, fileIds) {
      const files: TurnFile[] = [];
      const parts: string[] = [];
      for (const fileId of fileIds) {
        const row = storedRow(taskId, fileId);
        // A file gone since the message was sent (its task deleted) is not handed over.
        if (row === null) continue;
        const name = String(row.name);
        try {
          if (!ID.test(fileId)) throw new Error("Not a file's id.");
          const task = taskFolder(taskId);
          const own = join(task, fileId);
          const path = join(own, safeName(name));
          // Whole or not at all: a copy cut short is never handed over later.
          const part = `${path}.part`;
          parts.push(part);
          if (!existsSync(path)) {
            const before = ungiven.get(part);
            const made = mkdirSync(own, { recursive: true, mode: 0o700 }) !== undefined;
            const making: Ungiven = {
              folders: [task, own].map((folder) => ({ path: folder, was: folderAt(folder) })),
              madeFolder: made || before?.madeFolder === true,
              part,
              path,
              copy: before?.copy,
            };
            ungiven.set(part, making);
            copyFileSync(store.path(String(row.hash)), part, constants.COPYFILE_FICLONE);
            making.copy = fileAt(part);
            renameSync(part, path);
            // A rename may count as a change: the copy is known by its change time after it, while
            // it is still the file as it was written.
            const named = fileAt(path);
            making.copy = sameWritten(named, making.copy) ? named : undefined;
          }
          files.push({ path, name, mimeType: String(row.type) });
        } catch {
          takeBack();
          throw new Error(FILES_NOT_READY);
        }
      }
      // The agent is given them all now: they are its task's, a copy an earlier failure left too.
      for (const part of parts) ungiven.delete(part);
      return files;
    },
    stored: (taskId, fileIds) =>
      fileIds.flatMap((id) => {
        const row = storedRow(taskId, id);
        if (row === null) return [];
        const hash = String(row.hash);
        const read = (offset: number, length: number): Uint8Array => {
          try {
            return store.read(hash, offset, length);
          } catch {
            throw new Error(FILES_NOT_READY);
          }
        };
        const { name, type, size } = row;
        return [{ id, name: String(name), type: String(type), size: Number(size), hash, read }];
      }),
    folder: taskFolder,
    close() {
      unsubscribe();
      takeBack();
    },
  };
}
