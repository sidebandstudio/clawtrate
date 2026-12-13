// A chat's archived part. OpenClaw moves the events of a window into a zstd file of JSON lines,
// `agents/<id>/sessions/cold/<sha256>.jsonl.zst`, or into several such chunk files.
// `session_transcript_cold_archives` (agent schema 20) names a window's archive; when it was
// split, `session_transcript_cold_archive_chunks` (schema 37) names each chunk and the rows it
// holds. From schema 39 the archived rows may stay in `transcript_events` with their navigation
// and both event columns NULL; before that, and until Doctor's backfill reaches an archive, the
// window has no rows left there at all. A restored backup keeps the same bytes in the tables'
// `archive_blob` instead of a file. The layout, the checks of a chunk list against its archive
// and of each file's records, and the record shape follow OpenClaw's
// src/config/sessions/session-cold-storage-codec.ts (decodeSessionColdRecords),
// session-cold-storage-chunks.ts (readSessionColdChunks, hashSessionColdChunks) and paths.ts
// (resolveSessionArtifactDirectory), MIT, commit 82cdef4. Unlike OpenClaw, which decompresses a
// whole chunk at once, each file is checked a block at a time and decompressed as a stream.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable, pipeline } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import { WHY } from "./files.ts";
import { MAX_ARCHIVE_PART_BYTES } from "./limits.ts";
import { Forward, Refused, lines, openInside, whyOf } from "./streams.ts";
import type { RootSeen } from "./types.ts";

const NAME = /^[a-f0-9]{64}\.jsonl\.zst$/;
const BLOCK = 1024 * 1024;

/** One file of an archive and the rows it holds. */
export type ArchivePart = {
  /** Its place in the archive, from 0; the key it is reported and remembered under. */
  index: number;
  name: string;
  sha256: string;
  bytes: number;
  /** The first row's seq; an archive of one file starts wherever its window does. */
  firstSeq: number;
  lastSeq: number;
  events: number;
  rawBytes: number;
  /** Read from the chunks table: its first event must be `firstSeq`. */
  chunked: boolean;
};

export type Archive = {
  session: string;
  generation: string;
  /** Its bytes are in the database, not in files. */
  embedded: boolean;
  parts: ArchivePart[];
};

export type ArchiveTables = { archives: boolean; chunks: boolean };

/**
 * Which of the archive tables the database has: none before agent schema 20, no chunks before 37.
 * Names match as SQLite resolves them, ignoring letter case; `openDatabase` has already refused
 * anything under them that is not one ordinary table.
 */
export function archiveTables(db: DatabaseSync): ArchiveTables {
  const names = new Set(
    db
      .prepare(
        `SELECT lower(name) AS name FROM sqlite_master WHERE type = 'table'
           AND lower(name) IN ('session_transcript_cold_archives', 'session_transcript_cold_archive_chunks')`,
      )
      .all()
      .map((row) => String(row.name)),
  );
  return {
    archives: names.has("session_transcript_cold_archives"),
    chunks: names.has("session_transcript_cold_archive_chunks"),
  };
}

/** The windows with an archive. */
export function archivedWindows(db: DatabaseSync, tables: ArchiveTables): Set<string> {
  if (!tables.archives) return new Set();
  return new Set(
    db
      .prepare("SELECT session_id FROM session_transcript_cold_archives")
      .all()
      .map((row) => String(row.session_id)),
  );
}

/** OpenClaw's hash of a chunk list, in its fixed field order. */
function hashChunks(parts: ArchivePart[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        parts.map((part) => [
          part.index,
          part.name,
          part.sha256,
          part.firstSeq,
          part.lastSeq,
          part.events,
          part.rawBytes,
          part.bytes,
        ]),
      ),
    )
    .digest("hex");
}

/**
 * The archive of window `session` as the database describes it, undefined when it has none, or
 * why its chunk list does not match the archive it belongs to, with the events the archive holds.
 */
export function readArchive(
  db: DatabaseSync,
  session: string,
  tables: ArchiveTables,
): Archive | { why: string; events: number } | undefined {
  if (!tables.archives) return undefined;
  const row = db
    .prepare(
      `SELECT generation, archive_name, archive_sha256, archive_bytes, event_count, raw_bytes,
              last_seq, storage
         FROM session_transcript_cold_archives WHERE session_id = ?`,
    )
    .get(session);
  if (!row) return undefined;
  const chunks = tables.chunks
    ? db
        .prepare(
          `SELECT chunk_index, archive_name, archive_sha256, archive_bytes, first_seq, last_seq,
                  event_count, raw_bytes
             FROM session_transcript_cold_archive_chunks WHERE session_id = ? ORDER BY chunk_index`,
        )
        .all(session)
    : [];
  const part = (each: Record<string, unknown>, index: number, chunked: boolean): ArchivePart => ({
    index,
    name: String(each.archive_name),
    sha256: String(each.archive_sha256),
    bytes: Number(each.archive_bytes),
    firstSeq: chunked ? Number(each.first_seq) : Number.MIN_SAFE_INTEGER,
    lastSeq: Number(each.last_seq),
    events: Number(each.event_count),
    rawBytes: Number(each.raw_bytes),
    chunked,
  });
  const whole = part(row, 0, false);
  const archive = {
    session,
    generation: String(row.generation),
    embedded: row.storage === "sqlite",
    // An archive of one chunk is its own file.
    parts:
      chunks.length > 0
        ? chunks.map((each) => ({ ...part(each, Number(each.chunk_index), true) }))
        : [whole],
  };
  if (chunks.length === 0) return archive;
  const { parts } = archive;
  const hash = hashChunks(parts);
  const sum = (field: "events" | "rawBytes" | "bytes") =>
    parts.reduce((total, each) => total + each[field], 0);
  const matches =
    parts.every(
      (each, index) =>
        each.index === index &&
        each.firstSeq <= each.lastSeq &&
        (index === 0 || each.firstSeq > (parts[index - 1]?.lastSeq ?? Infinity)),
    ) &&
    sum("events") === whole.events &&
    sum("rawBytes") + parts.length - 1 === whole.rawBytes &&
    sum("bytes") === whole.bytes &&
    parts.at(-1)?.lastSeq === whole.lastSeq &&
    hash === whole.sha256 &&
    `${hash}.jsonl.zst` === whole.name;
  return matches ? archive : { why: WHY.failedCheck, events: whole.events };
}

/** The bytes of an embedded part. */
export function readBlob(db: DatabaseSync, session: string, part: ArchivePart): Uint8Array {
  const row = part.chunked
    ? db
        .prepare(
          "SELECT archive_blob FROM session_transcript_cold_archive_chunks WHERE session_id = ? AND chunk_index = ?",
        )
        .get(session, part.index)
    : db
        .prepare("SELECT archive_blob FROM session_transcript_cold_archives WHERE session_id = ?")
        .get(session);
  return (row?.archive_blob as Uint8Array | null | undefined) ?? new Uint8Array();
}

/**
 * A folder inside a root, read without following a link out of the root, and only while the root,
 * seen as `seen`, still leads where it did (`openInside`).
 */
export type Place = { root: string; seen: RootSeen; rel: string };

/** The `sessions/cold` folder beside the bot's `agent` folder, inside the home. */
export function coldRel(databaseRel: string): string {
  const storeDir = dirname(databaseRel);
  const sessions = basename(storeDir) === "agent" ? join(dirname(storeDir), "sessions") : storeDir;
  return join(sessions, "cold");
}

/** Where a part in the archive folder `cold` is reported: the folder and its place, never a name taken from a row. */
export const partWhere = (cold: Place, key: string, part: ArchivePart) =>
  `${join(cold.root, cold.rel)} (${key}, part ${part.index + 1})`;

const named = (part: ArchivePart) =>
  NAME.test(part.name) && part.name === `${part.sha256}.jsonl.zst`;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Why an open part's bytes are not what its row says, read a block at a time; undefined when they are. */
function mismatch(fd: number, size: number, part: ArchivePart): string | undefined {
  if (size !== part.bytes) return WHY.failedCheck;
  const hash = createHash("sha256");
  const block = Buffer.alloc(BLOCK);
  for (let position = 0; ;) {
    const read = readSync(fd, block, 0, BLOCK, position);
    if (read === 0) break;
    hash.update(block.subarray(0, read));
    position += read;
  }
  return hash.digest("hex") === part.sha256 ? undefined : WHY.failedCheck;
}

/**
 * Why a part can't be trusted, or undefined when its name is its hash and its bytes are that
 * hash and size: the file's in `cold`, closed again before this returns, or for an embedded part
 * `blob`'s.
 */
export function checkPart(cold: Place, part: ArchivePart, blob?: Uint8Array): string | undefined {
  if (!named(part)) return WHY.failedCheck;
  if (blob)
    return blob.length === part.bytes && sha256(blob) === part.sha256 ? undefined : WHY.failedCheck;
  const opened = openInside(cold.root, cold.seen, join(cold.rel, part.name));
  if ("why" in opened) return opened.why;
  try {
    return mismatch(opened.fd, opened.size, part);
  } catch {
    return WHY.unreadable;
  } finally {
    closeSync(opened.fd);
  }
}

/** A part opened for reading, once it passes the same check; the descriptor is then the stream's. */
export function openPart(
  cold: Place,
  part: ArchivePart,
  blob?: Uint8Array,
): { source: Readable } | { why: string } {
  if (!named(part)) return { why: WHY.failedCheck };
  if (blob) {
    const why = checkPart(cold, part, blob);
    return why ? { why } : { source: Readable.from([Buffer.from(blob)]) };
  }
  const opened = openInside(cold.root, cold.seen, join(cold.rel, part.name));
  if ("why" in opened) return opened;
  let why: string | undefined;
  try {
    why = mismatch(opened.fd, opened.size, part);
  } catch {
    why = WHY.unreadable;
  }
  if (why) {
    closeSync(opened.fd);
    return { why };
  }
  // The same descriptor, read again from its start: the bytes checked are the bytes decoded.
  return { source: createReadStream("", { fd: opened.fd, start: 0 }) };
}

/** The decompressed bytes of `source`, ended with a refusal past `MAX_ARCHIVE_PART_BYTES`. */
async function* bounded(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > MAX_ARCHIVE_PART_BYTES) throw new Refused(WHY.tooLarge);
    yield chunk;
  }
}

/** An archived event: its JSON as OpenClaw wrote it, and its row's time. */
export type ArchivedEvent = { json: string; at: number };

const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * The part's events, `[seq, event]`, decompressed as they arrive. Its records must be what
 * OpenClaw writes: a header of version 1 naming this window first and only once, events in
 * rising order starting at the part's first row, and, at the end, the count, last row and size
 * its row records. Anything else ends it with a refusal.
 */
export async function* archiveEvents(
  source: Readable,
  archive: Pick<Archive, "session" | "generation">,
  part: Pick<ArchivePart, "firstSeq" | "lastSeq" | "events" | "rawBytes" | "chunked">,
): AsyncGenerator<[number, ArchivedEvent]> {
  const unzip = createZstdDecompress();
  pipeline(source, unzip, () => {});
  const refuse = () => new Refused(WHY.failedCheck);
  let header = false;
  let events = 0;
  let rawBytes = -1;
  let last: number | undefined;
  try {
    for await (const [, line] of lines(bounded(unzip))) {
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        throw refuse();
      }
      if (!record || typeof record !== "object") throw refuse();
      if (record.kind === "header") {
        if (
          header ||
          record.version !== 1 ||
          record.sessionId !== archive.session ||
          record.generation !== archive.generation
        )
          throw refuse();
        header = true;
        continue;
      }
      if (!header || !["event", "identity", "active", "index", "fts"].includes(String(record.kind)))
        throw refuse();
      if (record.kind !== "event") continue;
      const row = record.row as Record<string, unknown> | undefined;
      const seq = row?.seq;
      if (
        !isInteger(seq) ||
        typeof row?.event_json !== "string" ||
        !isInteger(row.created_at) ||
        (events === 0 && part.chunked && seq !== part.firstSeq) ||
        (last !== undefined && seq <= last)
      )
        throw refuse();
      events += 1;
      rawBytes += Buffer.byteLength(row.event_json) + 1;
      last = seq;
      yield [seq, { json: row.event_json, at: row.created_at }];
    }
    if (!header || events !== part.events || last !== part.lastSeq || rawBytes !== part.rawBytes)
      throw refuse();
  } finally {
    unzip.destroy();
    source.destroy();
  }
}

/**
 * The archived bodies of one window, taken a page at a time. A part is read forward from its
 * start and only started again for a row behind where it is; a part that fails is remembered
 * with its reason in `failures`, by its index, and never read again by this reader.
 */
export class ColdBodies {
  readonly #archive: Archive;
  readonly #open: (part: ArchivePart) => { source: Readable } | { why: string };
  readonly #readers = new Map<ArchivePart, Forward<ArchivedEvent>>();
  readonly failures = new Map<number, string>();

  constructor(
    archive: Archive,
    open: (part: ArchivePart) => { source: Readable } | { why: string },
  ) {
    this.#archive = archive;
    this.#open = open;
  }

  /** The part holding row `seq`, if the archive has one. */
  partOf(seq: number): ArchivePart | undefined {
    return this.#archive.parts.find((part) => seq >= part.firstSeq && seq <= part.lastSeq);
  }

  /** The archived event of each of `seqs` the archive holds. */
  async take(seqs: number[]): Promise<Map<number, ArchivedEvent>> {
    const found = new Map<number, ArchivedEvent>();
    for (const part of this.#archive.parts) {
      const mine = seqs.filter((seq) => this.partOf(seq) === part);
      if (mine.length === 0 || this.failures.has(part.index)) continue;
      // One part open at a time.
      for (const [other, reader] of this.#readers) {
        if (other === part) continue;
        await reader.close();
        this.#readers.delete(other);
      }
      let reader = this.#readers.get(part);
      if (!reader) {
        reader = new Forward(() => this.#events(part));
        this.#readers.set(part, reader);
      }
      try {
        for (const [seq, event] of await reader.take(mine)) found.set(seq, event);
      } catch (error) {
        this.failures.set(part.index, whyOf(error));
      }
    }
    return found;
  }

  async *#events(part: ArchivePart): AsyncGenerator<[number, ArchivedEvent]> {
    const opened = this.#open(part);
    if ("why" in opened) throw new Refused(opened.why);
    yield* archiveEvents(opened.source, this.#archive, part);
  }

  async close(): Promise<void> {
    for (const reader of this.#readers.values()) await reader.close();
    this.#readers.clear();
  }
}
