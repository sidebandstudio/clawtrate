// What an agent is handed of a person's files: a copy of each in a folder of the turn's own,
// `<home>/turn-files/<turnId>/<fileId>/<safe name>`. The copy's name is the engine's own making, so
// every disk takes it; the person's name goes beside the path in what the agent is told. What the
// agent writes there never reaches the store. The folder goes when the turn ends, and at the next
// start if a run died. No error of this module says a path or the system's own words.
import { constants, copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TurnFile } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import type { FileStore } from "../tools/files.ts";

/** Why a turn could not start with its files. */
export const FILES_NOT_READY =
  "The files sent with this message could not be made ready for the bot.";

/** A copy's name keeps at most this many characters of the original's stem. */
const STEM_CHARS = 40;
/** Names some systems keep for devices, with or without an ending. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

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

export interface TurnFiles {
  /**
   * Copies of the task's files into the turn's folder: their paths, names and types, in order.
   * Throws `FILES_NOT_READY` when one cannot be copied.
   */
  give(turnId: string, taskId: string, fileIds: readonly string[]): TurnFile[];
  /** Removes the turn's folder. */
  remove(turnId: string): void;
}

export function createTurnFiles(home: string, record: EngineRecord, store: FileStore): TurnFiles {
  const folder = join(home, "turn-files");
  rmSync(folder, { recursive: true, force: true });
  const turnFolder = (turnId: string): string => {
    if (!/^[\w-]+$/.test(turnId)) throw new Error(FILES_NOT_READY);
    return join(folder, turnId);
  };
  return {
    give(turnId, taskId, fileIds) {
      const files: TurnFile[] = [];
      for (const fileId of fileIds) {
        const found = record.readers()["file.stored"]?.({ taskId, fileId });
        const row = found && "value" in found ? (found.value as Record<string, unknown>) : null;
        // A file gone since the message was sent (its task deleted) is not handed over.
        if (row === null) continue;
        const name = String(row.name);
        try {
          if (!/^[\w-]+$/.test(fileId)) throw new Error("Not a file's id.");
          const own = join(turnFolder(turnId), fileId);
          mkdirSync(own, { recursive: true, mode: 0o700 });
          const path = join(own, safeName(name));
          copyFileSync(store.path(String(row.hash)), path, constants.COPYFILE_FICLONE);
          files.push({ path, name, mimeType: String(row.type) });
        } catch {
          throw new Error(FILES_NOT_READY);
        }
      }
      return files;
    },
    remove(turnId) {
      try {
        rmSync(turnFolder(turnId), { recursive: true, force: true });
      } catch {
        // What is left goes at the next start.
      }
    },
  };
}
