// What an agent is handed of a person's files: a copy of each in a folder of the turn's own, under
// the file's own name, `<home>/turn-files/<turnId>/<fileId>/<name>`. The agent reads the files by
// their names (a picture or a document is known by its ending), and what it writes there never
// reaches the store. The folder goes when the turn ends, and at the next start if a run died.
import { constants, copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TurnFile } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import type { FileStore } from "../tools/files.ts";

export interface TurnFiles {
  /** Copies of the task's files into the turn's folder: their paths and types, in order. */
  give(turnId: string, taskId: string, fileIds: readonly string[]): TurnFile[];
  /** Removes the turn's folder. */
  remove(turnId: string): void;
}

export function createTurnFiles(home: string, record: EngineRecord, store: FileStore): TurnFiles {
  const folder = join(home, "turn-files");
  rmSync(folder, { recursive: true, force: true });
  const turnFolder = (turnId: string): string => {
    if (!/^[\w-]+$/.test(turnId)) throw new Error("Not a turn's id.");
    return join(folder, turnId);
  };
  return {
    give(turnId, taskId, fileIds) {
      const files: TurnFile[] = [];
      for (const fileId of fileIds) {
        const found = record.readers()["file.stored"]?.({ taskId, fileId });
        const row = found && "value" in found ? (found.value as Record<string, unknown>) : null;
        // A file gone since the message was sent (its task deleted) is not handed over.
        if (row === null || !/^[\w-]+$/.test(fileId)) continue;
        const own = join(turnFolder(turnId), fileId);
        mkdirSync(own, { recursive: true, mode: 0o700 });
        // The name was checked when the file was put: it is a name, never a path.
        const path = join(own, String(row.name));
        copyFileSync(store.path(String(row.hash)), path, constants.COPYFILE_FICLONE);
        files.push({ path, mimeType: String(row.type) });
      }
      return files;
    },
    remove(turnId) {
      rmSync(turnFolder(turnId), { recursive: true, force: true });
    },
  };
}
