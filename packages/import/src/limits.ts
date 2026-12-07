// The bounds on what one chat may make the reader hold or decompress. Past a bound, that part of
// the chat is left behind with a `skipped` entry naming it, and the rest still comes back.

/** Decompressed bytes of one archive file: OpenClaw's MAX_COLD_ARCHIVE_BYTES. */
export const MAX_ARCHIVE_PART_BYTES = 64 * 1024 * 1024;

/** Characters in one line of an archive or a transcript file; OpenClaw caps an event at 4 MiB. */
export const MAX_LINE_CHARS = 8 * 1024 * 1024;

/** Decompressed bytes of one compressed row: OpenClaw's bound on `event_utf8_bytes`. */
export const MAX_ROW_BYTES = 4 * 1024 * 1024;

/** Events of one chat the reader keeps the navigation of. */
export const MAX_CHAT_EVENTS = 100_000;
