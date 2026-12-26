// What the record would not take for now, and what will never go. A write that failed for a full
// disk or a busy record goes later, the same one; any other failure comes again each time.

/** SQLite: busy, locked, out of memory, read-only, a disk error, full, can't open, a lock's protocol. */
const PASSING = new Set([5, 6, 7, 8, 10, 13, 14, 15]);

const codesOf = (error: unknown) => {
  const { code, errcode } = (error ?? {}) as { code?: unknown; errcode?: unknown };
  // The low byte is the kind; the rest says where it came from.
  return { code, sqlite: typeof errcode === "number" ? errcode & 0xff : undefined };
};

/** Whether the same write may go through later. */
export const mayPass = (error: unknown): boolean => {
  const { code, sqlite } = codesOf(error);
  return code === "ENOSPC" || code === "EDQUOT" || (sqlite !== undefined && PASSING.has(sqlite));
};

/** Whether what it wants is room on the disk. */
export const wantsRoom = (error: unknown): boolean => {
  const { code, sqlite } = codesOf(error);
  return code === "ENOSPC" || code === "EDQUOT" || sqlite === 13;
};

/** An error's kind for the log: never its words, which can hold a person's. */
export const errorKind = (error: unknown): string => {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  if (typeof errcode === "number") return `SQLite ${errcode}`;
  return error instanceof Error ? error.name : typeof error;
};

/**
 * What a handler throws when the record did not take what must be there before it goes on, and
 * nothing that can't be done again was done. The effect is put back, its attempt not counted, and
 * runs again a little later.
 */
export class NotWrittenError extends Error {
  constructor(cause: unknown) {
    super("The record could not be written.", { cause });
    this.name = "NotWrittenError";
  }
}
