import { unlinkSync } from "node:fs";
import { open, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rm } from "../update-tree-fs.ts";
import { parseVersion } from "./version.ts";

/** How far a press on Update was, for the start after it. Versions and a step, nothing else. */
export interface ThisMacNote {
  from: string;
  app: string;
  at: "file" | "waiting" | "restart";
}

export interface ThisMacNotes {
  read(): Promise<ThisMacNote | null>;
  write(note: ThisMacNote): Promise<void>;
  clear(): Promise<void>;
  /** As the app ends, when nothing is waited for. */
  clearNow(): void;
}

const LIMIT = 1024;
const STEPS: readonly unknown[] = ["file", "waiting", "restart"];

function noteOf(value: unknown): ThisMacNote | null {
  const { from, app, at } = (value ?? {}) as Partial<Record<keyof ThisMacNote, unknown>>;
  if (parseVersion(from) === null || parseVersion(app) === null || !STEPS.includes(at)) return null;
  return { from, app, at } as ThisMacNote;
}

/** A note that can't be read or written never stops an update: the restart has its own record. */
export function thisMacNotes(directory: string): ThisMacNotes {
  const file = join(directory, "this-mac-update.json");
  // One at a time, in the order they were asked for.
  let tail: Promise<unknown> = Promise.resolve();
  let ended = false;
  const queue = <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
    const done = tail.then(work).catch(() => otherwise);
    tail = done;
    return done;
  };
  return {
    read: () =>
      queue(async () => {
        const handle = await open(file, "r");
        try {
          const bytes = Buffer.alloc(LIMIT + 1);
          const { bytesRead } = await handle.read(bytes);
          return bytesRead > LIMIT
            ? null
            : noteOf(JSON.parse(bytes.toString("utf8", 0, bytesRead)));
        } finally {
          await handle.close();
        }
      }, null),
    write: (note) =>
      queue(async () => {
        const next = file + ".next";
        await rm(next, { force: true });
        await writeFile(next, JSON.stringify(note), { mode: 0o600, flag: "wx", flush: true });
        if (!ended) await rename(next, file);
      }, undefined),
    clear: () => queue(() => rm(file, { force: true }), undefined),
    clearNow() {
      ended = true;
      try {
        unlinkSync(file);
      } catch {
        // None was there, or it stays: the next start then says that it was interrupted.
      }
    },
  };
}
