// Whether a Mac has the room a downloaded update needs. A version that keeps the record in a newer
// schema copies it at its first start, before it changes it. Without room for that copy the new
// version can't open the chats, and the one that could is gone, so the app looks before it hands the
// update over. Anything it can't know lets the update go on: nobody stays on an old version because
// a look failed.

import type { UpdateRoom } from "@clawtrate/core";
import { freeBytes, roomFor, type FreeBytes } from "@clawtrate/engine/record-room";
import { join } from "node:path";
import { NOTICES_FILE } from "./notices.ts";

/** How far past this version's schema an update's can be: one further off is a mistake in the feed. */
export const SCHEMA_REACH = 1_000;
/** How long macOS has to say its own figure. */
export const IMPORTANT_WAIT_MS = 1_000;

/**
 * macOS's own figure for the volume that holds `folder`: what is free, with what macOS removes by
 * itself once an app needs the room. Not a number, or below 0, where macOS doesn't say.
 */
export type ImportantFree = (folder: string) => Promise<unknown>;

/**
 * The room the update needs and doesn't have: only when its schema `record` is newer than
 * `running`, this version's, and both the volume's own figure and macOS's are too small. It gives
 * the larger of the two. Null: the update goes on.
 */
export async function updateRoom({
  record,
  running,
  home,
  important,
  free = freeBytes,
}: {
  record: number;
  running: number | undefined;
  home: string;
  important: ImportantFree | null;
  free?: FreeBytes;
}): Promise<UpdateRoom | null> {
  if (running === undefined || record <= running || record > running + SCHEMA_REACH) return null;
  const room = roomFor(home, free);
  if (room.free >= room.needed || !important) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), IMPORTANT_WAIT_MS);
  });
  const figure = await Promise.race([important(home), late]).finally(() => clearTimeout(timer));
  if (typeof figure !== "number" || !(figure >= 0) || figure >= room.needed) return null;
  // macOS says 0 of a volume it has no figure for, which has room all the same.
  if (figure === 0 && room.free > 0) return null;
  return { needed: room.needed, free: Math.max(room.free, figure) };
}

/**
 * macOS's figure through the module in the app's Helpers (packaging/mac/notices.m), beside
 * `resources`; null where the module isn't there, doesn't load or is from before this read.
 */
export function loadImportantFree(
  resources: string,
  open: (module: { exports: unknown }, file: string) => void = process.dlopen,
): ImportantFree | null {
  try {
    const loaded = { exports: {} as { freeForImportantUse?: unknown } };
    open(loaded, join(resources, "..", "Helpers", NOTICES_FILE));
    const { freeForImportantUse: read } = loaded.exports;
    return typeof read === "function" ? async (folder) => read(folder) : null;
  } catch {
    return null;
  }
}
