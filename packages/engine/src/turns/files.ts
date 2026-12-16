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
} from "node:fs";
import { dirname, join } from "node:path";
import type { TurnFile } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { copyWindowsTaskFile } from "../tools/windows-files.ts";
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

const lookAt = (path: string): BigIntStats | undefined =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });

export function createTaskFiles(
  home: string,
  record: EngineRecord,
  store: FileStore,
  /** Windows serve checks the folders and each file again for every handoff. */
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
  const inStore =
    linksRefused && process.platform === "win32" ? keptFolder(join(home, "files")) : undefined;
  // An unchanged file number says nothing about current permissions. Keep the identities for
  // one check only, and compare them again after PowerShell returns.
  const judge = async (
    places: readonly (readonly [string, "folder" | "file"])[],
    required: boolean,
  ) => {
    inFolder?.();
    const seen = new Map<string, BigIntStats>();
    for (const [path, kind] of places) {
      if (seen.has(path)) continue;
      const found = lookAt(path);
      if (!found && !required) continue;
      if (
        !found ||
        (kind === "folder" ? !found.isDirectory() : !found.isFile() || found.nlink !== 1n)
      ) {
        throw new Error(FILES_NOT_READY);
      }
      seen.set(path, found);
    }
    if (access && seen.size) {
      await access(
        [...seen].map(([path, found]) => [path, found.isDirectory() ? "folder" : "file"]),
      );
      inFolder?.();
      for (const [path, before] of seen) {
        const now = lookAt(path);
        if (
          !now ||
          before.dev !== now.dev ||
          before.ino !== now.ino ||
          (before.isFile() && now.nlink !== 1n)
        ) {
          throw new Error(FILES_NOT_READY);
        }
      }
    }
    return seen;
  };

  /** A checked copy stays in place. A missing copy is published whole or not at all. */
  const copyChecked = async (
    own: string,
    path: string,
    hash: string,
    seen: Map<string, BigIntStats>,
  ) => {
    inFolder?.();
    const parents = [folder, dirname(own), own].map((each) => {
      const before = seen.get(each);
      if (!before) mkdirSync(each, { mode: 0o700 });
      const now = lookAt(each);
      if (!now?.isDirectory() || (before && (before.dev !== now.dev || before.ino !== now.ino)))
        throw new Error(FILES_NOT_READY);
      seen.set(each, now);
      return now;
    });
    if (seen.has(path)) return;
    const part = path + ".part";
    const cut = lookAt(part);
    if (cut && (!cut.isFile() || cut.nlink !== 1n)) throw new Error(FILES_NOT_READY);
    if (inStore) {
      await copyWindowsTaskFile(store.path(hash), path, parents, inStore(), cut);
    } else {
      if (cut) unlinkSync(part);
      store.copy(hash, part);
      inFolder?.();
      renameSync(part, path);
    }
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
      try {
        if (linksRefused && handed.length > 0) {
          const places = [
            [folder, "folder"] as const,
            [taskFolder(taskId), "folder"] as const,
            ...handed.flatMap(({ own, path }) => [
              [own, "folder"] as const,
              [path, "file"] as const,
            ]),
          ];
          const seen = await judge(places, false);
          for (const { own, path, row } of handed)
            await copyChecked(own, path, String(row.hash), seen);
          await judge(places, true);
        } else {
          for (const { own, path, row } of handed) {
            if (existsSync(path)) continue;
            mkdirSync(own, { recursive: true, mode: 0o700 });
            const part = path + ".part";
            store.copy(String(row.hash), part);
            renameSync(part, path);
          }
        }
        return handed.map(({ path, name, row }) => ({ path, name, mimeType: String(row.type) }));
      } catch {
        throw new Error(FILES_NOT_READY);
      }
    },
    folder: taskFolder,
    close: unsubscribe,
  };
}
