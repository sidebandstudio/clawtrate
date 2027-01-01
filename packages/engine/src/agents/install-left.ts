// The folders that installs on Windows were given, noted in the engine's home from when each is made
// until it is gone. So the next start can clear what a crash, or a file that Windows held, left behind.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** An install's folder, and the folders that led to it as it was made (`foldersTo`). */
export interface Made {
  readonly folder: string;
  readonly folders: string;
  /** The job of its installer, when the engine closed before Windows said that all in it had ended. */
  readonly job?: string;
}

/** The notes kept in `folder`, a small file for each. */
export const madeNotes = (folder: string) => {
  const file = (made: Made): string => join(folder, `${basename(made.folder)}.json`);
  return {
    /** Each that can be read, with the agent whose install it was. */
    all(): (Made & { readonly agent: string })[] {
      let names: string[] = [];
      try {
        names = readdirSync(folder).filter((name) => name.endsWith(".json"));
      } catch {
        // None was ever made.
      }
      return names.flatMap((name) => {
        try {
          const { agent, ...made } = JSON.parse(readFileSync(join(folder, name), "utf8"));
          const isNote = [agent, made.folder, made.folders].every((at) => typeof at === "string");
          const { folder: at, folders, job } = made;
          return isNote
            ? [{ agent, folder: at, folders, ...(typeof job === "string" && { job }) }]
            : [];
        } catch {
          return [];
        }
      });
    },
    keep(agent: string, made: Made): void {
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const note = JSON.stringify({ agent, ...made });
        writeFileSync(file(made), note, { mode: 0o600, flush: true });
      } catch {
        // The install goes on. Without its note, a folder that a crash or a close leaves is cleared by
        // nobody; without its job there, the next start doesn't ask for that job, and offers an install
        // at once.
      }
    },
    drop(made: Made): void {
      try {
        rmSync(file(made), { force: true });
      } catch {
        // The next start finds no such folder, and drops it then.
      }
    },
  };
};
export type MadeNotes = ReturnType<typeof madeNotes>;
