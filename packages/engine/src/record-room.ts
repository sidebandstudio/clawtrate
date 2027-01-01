// The room a home's record needs to be copied before a migration, and the room there is. Apart from
// `record-copy.ts`, which makes the copy, so the Mac app can look before it installs an update
// without taking the record's own code with it.
import { statfsSync, statSync } from "node:fs";
import { join } from "node:path";

/** The record in a home. */
export const RECORD = "record.sqlite";

/** Room kept past the record for its migration: a tenth of it, 64 MB at least. */
const MARGIN_SHARE = 0.1;
const MARGIN_MIN = 64 * 1024 * 1024;

/** The room a copy of a record of `bytes` (its write-ahead file included) and its migration need. */
export const roomNeeded = (bytes: number): number =>
  bytes + Math.max(Math.ceil(bytes * MARGIN_SHARE), MARGIN_MIN);

/** The bytes this user may write on the volume that holds `folder`. */
export type FreeBytes = (folder: string) => number;
export const freeBytes: FreeBytes = (folder) => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};

/** A file's bytes; 0 where there is none. */
export const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/**
 * The room a copy of the record in `home` needs and the room there is, looked at without opening
 * the record, which its engine may hold.
 */
export function roomFor(
  home: string,
  free: FreeBytes = freeBytes,
): { needed: number; free: number } {
  const path = join(home, RECORD);
  return { needed: roomNeeded(sizeOf(path) + sizeOf(`${path}-wal`)), free: free(home) };
}
