// What an agent is handed of a person's files: a copy of each in a folder of the task's own,
// `<home>/task-files/<taskId>/<fileId>/<safe name>`, made when a turn first carries the file and
// kept while the task is, so a later turn can still read what an earlier one named. The copy's
// name is the engine's own making, so every disk takes it; the person's name goes beside the path
// in what the agent is told. What the agent writes there never reaches the store. A task's folder
// goes when the task is deleted or its bot purged, and at start when it belongs to no task. No
// error of this module says a path or the system's own words.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  type BigIntStats,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import type { TurnFile } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { keptFolder, type FileStore } from "../tools/files.ts";

/** Why a turn could not start with its files. */
export const FILES_NOT_READY =
  "The files sent with this message could not be made ready for the bot.";

/** A copy's name keeps at most this many characters of the original's stem. */
const STEM_CHARS = 40;
/** Names some systems keep for devices, with or without an ending. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
const ID = /^[\w-]+$/;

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
   * and types, in order. Rejects with `FILES_NOT_READY` when one cannot be copied.
   */
  give(taskId: string, fileIds: readonly string[]): Promise<TurnFile[]>;
  /** The task's own folder the copies go in, whether any is there yet or not. */
  folder(taskId: string): string;
  /** Stops removing folders as tasks go. */
  close(): void;
}

/**
 * Throws unless each folder or file is one no other account can open or change: for `serve` on
 * Windows, `checkWindowsPlaces`.
 */
export type AccessCheck = (
  paths: readonly (readonly [string, "folder" | "file"])[],
) => Promise<void>;

/** What is at `path`, without following a link; undefined for nothing. */
function foundAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The same, with its numbers in full; undefined for nothing. */
const lookAt = (path: string): BigIntStats | undefined =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });

/** Which folder or file `found` is: its disk's and its own numbers, in full. */
const idOf = (found: BigIntStats): string => `${found.dev}:${found.ino}`;

/** A file of one name, as the engine makes a copy; anything else is refused. */
const ownFile = (found: Stats): boolean => found.isFile() && found.nlink === 1;

export function createTaskFiles(
  home: string,
  record: EngineRecord,
  store: FileStore,
  /**
   * With links refused, for `serve` on Windows: `task-files` is the folder there as this starts
   * (`keptFolder`), for every copy and sweep after; each folder on the way to a copy is made one at
   * a time and must be a folder, never a link, and the same folders again before a file in them is
   * removed or renamed; a copy already there is handed over only when it is a file of one name; and
   * a copy cut short is removed only as such a file. The new copy goes to a file made new
   * (`FileStore.copy`), then is renamed in place, which never writes through a link.
   *
   * With `access` as well: a task's folder, a file's folder or a copy already there, which an
   * earlier engine may have made under other rules than its folder's now, is judged by it before
   * anything is written in it or it is handed over. Each is judged once for this run, known by its
   * numbers: one put in its place since has others, and is judged anew. What this run makes takes
   * the rules of a folder already judged.
   */
  { linksRefused = false, access }: { linksRefused?: boolean; access?: AccessCheck } = {},
): TaskFiles {
  const folder = join(home, "task-files");
  /** With links refused, throws unless `task-files` is the folder kept as this started. */
  let inFolder: (() => void) | undefined;
  if (linksRefused) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    inFolder = keptFolder(folder);
  }
  const taskFolder = (taskId: string): string => {
    if (!ID.test(taskId)) throw new Error(FILES_NOT_READY);
    return join(folder, taskId);
  };
  /** The folders and copies this run judged or made, by their numbers. */
  const judged = new Set<string>();
  /** With `access`: whether `path` is a folder or a file this run judged or made. */
  const isJudged = (path: string): boolean => {
    if (access === undefined) return true;
    const found = lookAt(path);
    return found !== undefined && judged.has(idOf(found));
  };
  /** With `access`: `path` was made by this run, in a folder it judged. */
  const madeHere = (path: string): void => {
    const found = access === undefined ? undefined : lookAt(path);
    if (found !== undefined) judged.add(idOf(found));
  };
  /**
   * With `access`: judges what is there of `places`, the folders and copies on the way to each
   * copy from the task's folder down, that this run has not judged or made. A link, or a file
   * where a folder goes, is refused before anything below it is looked at.
   */
  const judge = async (places: readonly (readonly [string, "folder" | "file"])[]) => {
    if (access === undefined) return;
    const unjudged = new Map<string, { place: "folder" | "file"; id: string }>();
    for (const [path, place] of places) {
      if (unjudged.has(path)) continue;
      const found = lookAt(path);
      if (found === undefined) continue;
      if (found.isSymbolicLink() || found.isDirectory() !== (place === "folder")) {
        throw new Error(FILES_NOT_READY);
      }
      if (!judged.has(idOf(found))) unjudged.set(path, { place, id: idOf(found) });
    }
    if (unjudged.size === 0) return;
    await access([...unjudged].map(([path, { place }]) => [path, place] as const));
    // Taken as they were looked at: one put in a place meanwhile is not.
    for (const [path, { id }] of unjudged) {
      const found = lookAt(path);
      if (found === undefined || idOf(found) !== id) throw new Error(FILES_NOT_READY);
      judged.add(id);
    }
  };
  /** Makes `path`, the copy of the stored file `hash`, unless it is there, with links refused. */
  const copyChecked = (own: string, path: string, hash: string): void => {
    inFolder?.();
    const levels = [dirname(own), own].map((each) => {
      let made = true;
      try {
        mkdirSync(each, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        made = false;
      }
      const level = keptFolder(each);
      if (made) madeHere(each);
      else if (!isJudged(each)) throw new Error(FILES_NOT_READY);
      return level;
    });
    /** The kept folders are all still where they were, so the next step stays inside them. */
    const inside = (): void => {
      inFolder?.();
      for (const level of levels) level();
    };
    inside();
    const kept = foundAt(path);
    if (kept !== undefined) {
      if (!ownFile(kept) || !isJudged(path)) throw new Error(FILES_NOT_READY);
      return;
    }
    // Whole or not at all: a copy cut short is never handed over later.
    const part = `${path}.part`;
    const cut = foundAt(part);
    if (cut !== undefined) {
      if (!ownFile(cut)) throw new Error(FILES_NOT_READY);
      inside();
      unlinkSync(part);
    }
    store.copy(hash, part);
    inside();
    renameSync(part, path);
    madeHere(path);
  };
  /** Removes, without following a link, each task's folder whose task is gone. */
  const sweep = (): void => {
    let names: string[];
    try {
      // Listed and then each removed only in the kept folder: one put in its place since is left
      // as it is, and so is what it holds.
      inFolder?.();
      names = readdirSync(folder);
      inFolder?.();
    } catch {
      return; // Nothing was ever copied.
    }
    for (const name of names) {
      if (record.view((state) => state.task(name)) !== undefined) continue;
      try {
        inFolder?.();
        rmSync(join(folder, name), { recursive: true, force: true });
      } catch {
        // Tried again at the next start.
      }
    }
  };
  sweep();
  const unsubscribe = record.subscribe((event) => {
    if (event.kind === "task.deleted" || event.kind === "bot.purged") sweep();
  });
  return {
    async give(taskId, fileIds) {
      /** Each file still in the task, and where its copy goes. */
      const handed: { own: string; path: string; name: string; row: Record<string, unknown> }[] =
        [];
      for (const fileId of fileIds) {
        const found = record.readers()["file.stored"]?.({ taskId, fileId });
        const row = found && "value" in found ? (found.value as Record<string, unknown>) : null;
        // A file gone since the message was sent (its task deleted) is not handed over.
        if (row === null) continue;
        if (!ID.test(fileId)) throw new Error(FILES_NOT_READY);
        const own = join(taskFolder(taskId), fileId);
        const name = String(row.name);
        handed.push({ own, path: join(own, safeName(name)), name, row });
      }
      if (linksRefused) {
        try {
          await judge(
            handed.flatMap(({ own, path }) => [
              [dirname(own), "folder"] as const,
              [own, "folder"] as const,
              [path, "file"] as const,
            ]),
          );
        } catch {
          throw new Error(FILES_NOT_READY);
        }
      }
      const files: TurnFile[] = [];
      for (const { own, path, name, row } of handed) {
        try {
          if (linksRefused) {
            copyChecked(own, path, String(row.hash));
          } else if (!existsSync(path)) {
            mkdirSync(own, { recursive: true, mode: 0o700 });
            // Whole or not at all: a copy cut short is never handed over later.
            const part = `${path}.part`;
            store.copy(String(row.hash), part);
            renameSync(part, path);
          }
          files.push({ path, name, mimeType: String(row.type) });
        } catch {
          throw new Error(FILES_NOT_READY);
        }
      }
      return files;
    },
    folder: taskFolder,
    close: unsubscribe,
  };
}
