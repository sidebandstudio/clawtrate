// Whether a Mac has the room a downloaded update needs. A version that keeps the record in a newer
// schema copies it at its first start, before it changes it. Without room for that copy the new
// version can't open the chats, and the one that could is gone, so the app looks before it hands the
// update over. Before that, macOS needs room to unpack the update. Anything it can't know lets the
// update go on: nobody stays on an old version because a look failed.

import type { UpdateRoom } from "@clawtrate/core";
import { freeBytes, roomFor, type FreeBytes } from "@clawtrate/engine/record-room";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { NOTICES_FILE } from "./notices.ts";
import type { VerifiedArtifact } from "./update/install.ts";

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
  return shortOf(roomFor(home, free), home, important);
}

/** `room` with the larger of its figure and macOS's, where both are too small for `folder`'s volume. */
async function shortOf(
  room: UpdateRoom,
  folder: string,
  important: ImportantFree | null,
): Promise<UpdateRoom | null> {
  if (room.free >= room.needed || !important) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), IMPORTANT_WAIT_MS);
  });
  const figure = await Promise.race([important(folder), late]).finally(() => clearTimeout(timer));
  if (typeof figure !== "number" || !(figure >= 0) || figure >= room.needed) return null;
  // macOS says 0 of a volume it has no figure for, which has room all the same.
  if (figure === 0 && room.free > 0) return null;
  return { needed: room.needed, free: Math.max(room.free, figure) };
}

/**
 * Whether macOS has the room to unpack the update (#9507). Its updater (Squirrel.Mac's SQRLUpdater.m)
 * writes the file once more into this person's `caches` and unpacks the app beside it, so that
 * folder's volume counts. An app on another one leaves it its own room: the old version goes first.
 * The app's size is the one the archive lists, as the installed app is another version.
 */
export async function roomToUnpack({
  file,
  caches,
  important,
  free = freeBytes,
}: {
  file: Pick<VerifiedArtifact, "path" | "size">;
  caches: string;
  important: ImportantFree | null;
  free?: FreeBytes;
}): Promise<boolean> {
  const app = await unpackedSize(file);
  if (app === null) return true;
  const room = { needed: file.size + app, free: free(caches) };
  return (await shortOf(room, caches, important)) === null;
}

/** A ZIP's last record, and the part of each entry in its list before the names. */
const END = 22;
const ENTRY = 46;

/**
 * What the files in an update's ZIP come to unpacked, by its own list. Null for a list of another
 * shape than the check of the update takes (packaging/mac/app-archive.h).
 */
async function unpackedSize({
  path,
  size,
}: Pick<VerifiedArtifact, "path" | "size">): Promise<number | null> {
  const file = await open(path);
  try {
    const read = async (position: number, length: number) =>
      (await file.read(Buffer.alloc(length), 0, length, position)).buffer;
    if (size < END) return null;
    const end = await read(size - END, END);
    const length = end.readUInt32LE(12);
    const start = end.readUInt32LE(16);
    if (end.readUInt32LE(0) !== 0x06054b50 || start + length + END !== size) return null;
    const list = await read(start, length);
    let total = 0;
    let at = 0;
    while (at < length) {
      if (at + ENTRY > length || list.readUInt32LE(at) !== 0x02014b50) return null;
      total += list.readUInt32LE(at + 24);
      at += ENTRY + [28, 30, 32].reduce((sum, field) => sum + list.readUInt16LE(at + field), 0);
    }
    return at === length ? total : null;
  } finally {
    await file.close();
  }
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
