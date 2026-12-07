// A chat's archived part. OpenClaw moves the older rows of a window into a zstd file of JSON
// lines, `agents/<id>/sessions/cold/<sha256>.jsonl.zst`, or into several such chunk files, and
// keeps each row in `transcript_events` with its navigation and both event columns NULL.
// `session_transcript_cold_archives` names a window's archive; when it was split,
// `session_transcript_cold_archive_chunks` names each chunk and the rows it holds. A restored
// backup keeps the same bytes in the tables' `archive_blob` instead of a file.
// The layout, the name and size checks and the record shape follow OpenClaw's
// src/config/sessions/session-cold-storage-codec.ts, session-cold-storage-chunks.ts and
// paths.ts (resolveSessionArtifactDirectory), MIT, commit 82cdef4. Unlike OpenClaw, which
// decompresses a whole chunk at once, each file is checked a block at a time and decompressed
// as a stream.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, readSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable, pipeline } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import { WHY } from "./files.ts";
import { Forward, lines, openInside } from "./streams.ts";

const NAME = /^[a-f0-9]{64}\.jsonl\.zst$/;
const BLOCK = 1024 * 1024;

/** One file of an archive and the rows it holds. */
export type ArchivePart = {
  name: string;
  sha256: string;
  bytes: number;
  firstSeq: number;
  lastSeq: number;
  chunk?: number;
};

export type Archive = {
  session: string;
  generation: string;
  /** Its bytes are in the database, not in files. */
  embedded: boolean;
  parts: ArchivePart[];
};

/** Thrown by a part that can't be read, with the reason. */
export class Refused extends Error {
  readonly why: string;
  constructor(why: string) {
    super(why);
    this.why = why;
  }
}

/** The archive of window `session` as the database describes it, or undefined when it has none. */
export function readArchive(db: DatabaseSync, session: string): Archive | undefined {
  const row = db
    .prepare(
      `SELECT generation, archive_name, archive_sha256, archive_bytes, last_seq, storage
         FROM session_transcript_cold_archives WHERE session_id = ?`,
    )
    .get(session);
  if (!row) return undefined;
  const chunks = db
    .prepare(
      `SELECT chunk_index, archive_name, archive_sha256, archive_bytes, first_seq, last_seq
         FROM session_transcript_cold_archive_chunks WHERE session_id = ? ORDER BY chunk_index`,
    )
    .all(session);
  const part = (each: Record<string, unknown>, firstSeq: number): ArchivePart => ({
    name: String(each.archive_name),
    sha256: String(each.archive_sha256),
    bytes: Number(each.archive_bytes),
    firstSeq,
    lastSeq: Number(each.last_seq),
    ...(each.chunk_index === undefined ? {} : { chunk: Number(each.chunk_index) }),
  });
  return {
    session,
    generation: String(row.generation),
    embedded: row.storage === "sqlite",
    // An archive of one chunk is its own file.
    parts:
      chunks.length > 0
        ? chunks.map((each) => part(each, Number(each.first_seq)))
        : [part(row, Number.MIN_SAFE_INTEGER)],
  };
}

/** The bytes of an embedded part. */
export function readBlob(db: DatabaseSync, session: string, part: ArchivePart): Uint8Array {
  const row =
    part.chunk === undefined
      ? db
          .prepare("SELECT archive_blob FROM session_transcript_cold_archives WHERE session_id = ?")
          .get(session)
      : db
          .prepare(
            "SELECT archive_blob FROM session_transcript_cold_archive_chunks WHERE session_id = ? AND chunk_index = ?",
          )
          .get(session, part.chunk);
  return (row?.archive_blob as Uint8Array | null | undefined) ?? new Uint8Array();
}

/** Where a part's file is, inside the home: the `sessions/cold` folder beside the bot's `agent` folder. */
export function partRel(databaseRel: string, part: ArchivePart): string {
  const storeDir = dirname(databaseRel);
  const sessions = basename(storeDir) === "agent" ? join(dirname(storeDir), "sessions") : storeDir;
  return join(sessions, "cold", part.name);
}

const named = (part: ArchivePart) =>
  NAME.test(part.name) && part.name === `${part.sha256}.jsonl.zst`;

/**
 * A part opened for reading once its name is its hash and its bytes are that hash and size: the
 * file's or, for an embedded part, `blob`'s. Otherwise why it can't be trusted.
 */
export function openPart(
  root: string,
  databaseRel: string,
  part: ArchivePart,
  blob?: Uint8Array,
): { source: Readable } | { why: string } {
  if (!named(part)) return { why: WHY.failedCheck };
  if (blob) {
    const hash = createHash("sha256").update(blob).digest("hex");
    return blob.length === part.bytes && hash === part.sha256
      ? { source: Readable.from([Buffer.from(blob)]) }
      : { why: WHY.failedCheck };
  }
  const opened = openInside(root, partRel(databaseRel, part));
  if ("why" in opened) return opened;
  const { fd } = opened;
  try {
    if (opened.size !== part.bytes || hashOf(fd) !== part.sha256) {
      closeSync(fd);
      return { why: WHY.failedCheck };
    }
  } catch {
    closeSync(fd);
    return { why: WHY.unreadable };
  }
  // The same descriptor, read again from its start: the bytes checked are the bytes decoded.
  return { source: createReadStream("", { fd, start: 0 }) };
}

function hashOf(fd: number): string {
  const hash = createHash("sha256");
  const block = Buffer.alloc(BLOCK);
  for (let position = 0; ;) {
    const read = readSync(fd, block, 0, BLOCK, position);
    if (read === 0) return hash.digest("hex");
    hash.update(block.subarray(0, read));
    position += read;
  }
}

/** The part's events, `[seq, event JSON]`, decompressed as they arrive, once its header names this window. */
export async function* archiveEvents(
  source: Readable,
  archive: Pick<Archive, "session" | "generation">,
): AsyncGenerator<[number, string]> {
  const unzip = createZstdDecompress();
  pipeline(source, unzip, () => {});
  let header = false;
  try {
    for await (const line of lines(unzip)) {
      if (!line.trim()) continue;
      const record = JSON.parse(line) as Record<string, unknown>;
      if (!header) {
        if (
          record.kind !== "header" ||
          record.sessionId !== archive.session ||
          record.generation !== archive.generation
        )
          throw new Refused(WHY.failedCheck);
        header = true;
        continue;
      }
      const row = record.row as Record<string, unknown> | undefined;
      if (
        record.kind === "event" &&
        typeof row?.seq === "number" &&
        typeof row.event_json === "string"
      )
        yield [row.seq, row.event_json];
    }
  } finally {
    unzip.destroy();
    source.destroy();
  }
}

/**
 * The archived bodies of one window, taken a page at a time. A part is read forward from its
 * start and only started again for a row behind where it is; a part that fails is reported
 * through `fail` and never read again by this reader.
 */
export class ColdBodies {
  readonly #archive: Archive;
  readonly #open: (part: ArchivePart) => { source: Readable } | { why: string };
  readonly #fail: (part: ArchivePart, why: string) => void;
  readonly #readers = new Map<ArchivePart, Forward<string>>();
  readonly #failed = new Set<ArchivePart>();

  constructor(
    archive: Archive,
    open: (part: ArchivePart) => { source: Readable } | { why: string },
    fail: (part: ArchivePart, why: string) => void,
  ) {
    this.#archive = archive;
    this.#open = open;
    this.#fail = fail;
  }

  /** The part holding row `seq`, if the archive has one. */
  partOf(seq: number): ArchivePart | undefined {
    return this.#archive.parts.find((part) => seq >= part.firstSeq && seq <= part.lastSeq);
  }

  failed(part: ArchivePart): boolean {
    return this.#failed.has(part);
  }

  /** The event JSON of each of `seqs` the archive holds. */
  async take(seqs: number[]): Promise<Map<number, string>> {
    const found = new Map<number, string>();
    for (const part of this.#archive.parts) {
      const mine = seqs.filter((seq) => this.partOf(seq) === part);
      if (mine.length === 0 || this.#failed.has(part)) continue;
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
        for (const [seq, json] of await reader.take(mine)) found.set(seq, json);
      } catch (error) {
        this.#failed.add(part);
        this.#fail(part, error instanceof Refused ? error.why : WHY.unreadable);
      }
    }
    return found;
  }

  async *#events(part: ArchivePart): AsyncGenerator<[number, string]> {
    const opened = this.#open(part);
    if ("why" in opened) throw new Refused(opened.why);
    yield* archiveEvents(opened.source, this.#archive);
  }

  async close(): Promise<void> {
    for (const reader of this.#readers.values()) await reader.close();
    this.#readers.clear();
  }
}
