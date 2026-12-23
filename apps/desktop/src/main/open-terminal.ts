// Opens this Mac's Terminal with one line to run: a small file only this user can read and run, in
// a new folder of its own, handed to the system to open, and removed once Terminal has it. One an
// earlier launch left behind goes at the next start (`clear`). The line is always one the app built.

import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { join } from "node:path";

/** How long Terminal has to open the file before it goes: the shell reads it from then on. */
export const REMOVE_AFTER_MS = 60_000;

export interface TerminalFiles {
  /** Whether Terminal was opened with `line`. */
  open(line: string): Promise<boolean>;
  /** Removes every file still there, at a start and at a quit. */
  clear(): void;
}

export function terminalFiles({
  root,
  openPath,
  later = (run, ms) => void setTimeout(run, ms).unref(),
}: {
  /** The folder its folders are made in, the app's own and for nothing else. */
  root: string;
  /** Electron's `shell.openPath`: "" once opened, else why not. */
  openPath: (path: string) => Promise<string>;
  later?: (run: () => void, ms: number) => void;
}): TerminalFiles {
  return {
    async open(line) {
      // One line, whatever built it.
      if (/[\r\n\0]/.test(line)) return false;
      let folder: string | null = null;
      const remove = async () => {
        if (folder !== null) await rm(folder, { recursive: true, force: true }).catch(() => {});
      };
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        folder = await mkdtemp(join(root, "open-"));
        const file = join(folder, "Clawtrate.command");
        await writeFile(file, `#!/bin/sh\n${line}\n`, { mode: 0o700, flag: "wx" });
        await chmod(file, 0o700);
        if ((await openPath(file)) === "") {
          later(() => void remove(), REMOVE_AFTER_MS);
          return true;
        }
      } catch {
        // Nothing of the error: it names the file.
      }
      await remove();
      return false;
    },
    clear() {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // Tried again at the next start.
      }
    },
  };
}
