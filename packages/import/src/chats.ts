// Past chats from a bot's own database: `session_nodes` for the chats, `transcript_events` for
// their messages across every window of the chat (a reset or a compaction starts a new window).
// Within a window, a chat is the path OpenClaw shows (transcript-tree.ts), read a page at a time:
// a first pass keeps only each row's navigation fields, a second reads the rows on the path.
// A row whose body OpenClaw moved to the window's cold archive keeps its navigation in
// `navigation_json`; its body is read from the archive (cold-archive.ts).
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import {
  ColdBodies,
  openPart,
  partRel,
  readArchive,
  readBlob,
  type ArchivePart,
} from "./cold-archive.ts";
import { WHY } from "./files.ts";
import { withDatabase } from "./database.ts";
import { toMessage } from "./message.ts";
import { activeIndexes, scanTree, treeRecordOf, type TreeRecord } from "./transcript-tree.ts";
import type { OpenClawChat, OpenClawMessage, Skipped } from "./types.ts";

const PAGE = 200;

type Owner = { home: string; agent: string };
type Row = Record<string, unknown>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const time = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const messages = (count: number) => `${count} ${count === 1 ? "message" : "messages"}`;

/** The indexes of the records OpenClaw shows, in order; the messages off that path are counted in `skipped`. */
export function shownPath(
  records: TreeRecord[],
  isMessage: boolean[],
  skipped: Skipped[],
  where: string,
): number[] {
  const selected = [...new Set(activeIndexes(scanTree(records)))];
  const shown = new Set(selected);
  const abandoned = isMessage.filter((message, index) => message && !shown.has(index)).length;
  if (abandoned > 0)
    skipped.push({ what: messages(abandoned), where, why: "on a branch OpenClaw no longer shows" });
  return selected;
}

/**
 * The chats in the bot database at `rel` inside `root`; their messages are read later, page by
 * page. Each chat key and window id goes into `ids`. Archive files are checked here, after the
 * database is closed, so that what can't be read is known before any message is.
 */
export function readChats(
  root: string,
  rel: string,
  owner: Owner,
  skipped: Skipped[],
  ids: Set<string>,
): OpenClawChat[] {
  const checks: Check[] = [];
  const read = withDatabase(root, rel, "agent", (db, path) =>
    listChats(db, path, root, rel, owner, ids, checks),
  );
  if ("why" in read) {
    if (read.why !== WHY.missing)
      skipped.push({
        what: "database",
        where: `${root}/${rel}`,
        why: read.why,
        left: "unreadableStores",
        count: 1,
      });
    return [];
  }
  for (const check of checks) {
    const opened = openPart(root, rel, check.part);
    if ("why" in opened) check.leave(join(root, partRel(rel, check.part)), opened.why);
    else opened.source.destroy();
  }
  return read;
}

/** An archive file to check once the database is closed, and how to report it. */
type Check = { part: ArchivePart; leave: (where: string, why: string) => void };

const ARCHIVED = "event_json IS NULL AND event_zstd IS NULL";
const isArchived = (row: Row) => row.event_json === null && row.event_zstd === null;

/** How many chats the bot database at `rel` holds, or why it can't be read. */
export function countChats(root: string, rel: string): number | { why: string } {
  return withDatabase(root, rel, "agent", (db) =>
    Number(db.prepare("SELECT count(*) AS n FROM session_nodes").get()?.n),
  );
}

function listChats(
  db: DatabaseSync,
  path: string,
  root: string,
  rel: string,
  owner: Owner,
  ids: Set<string>,
  checks: Check[],
): OpenClawChat[] {
  const nodes = db
    .prepare(
      `SELECT session_key, current_session_id, entry_json, session_started_at, created_at, updated_at,
              label, display_name
         FROM session_nodes ORDER BY coalesce(created_at, session_started_at, updated_at), session_key`,
    )
    .all();
  const windowsOf = db.prepare(
    "SELECT session_id FROM session_windows WHERE session_key = ? ORDER BY created_at, session_id",
  );
  const coldIn = db.prepare(
    `SELECT 1 FROM transcript_events WHERE session_id = ? AND ${ARCHIVED} LIMIT 1`,
  );
  const coldMessages = db.prepare(
    `SELECT count(*) AS n FROM transcript_events
      WHERE session_id = ? AND ${ARCHIVED} AND seq BETWEEN ? AND ?
        AND CASE WHEN json_valid(navigation_json) THEN json_extract(navigation_json, '$.navigation.type') END = 'message'`,
  );
  return nodes.map((node) => {
    const key = String(node.session_key);
    const windows = windowsOf.all(key).map((row) => String(row.session_id));
    const current = String(node.current_session_id);
    if (!windows.includes(current)) windows.push(current);
    ids.add(key);
    for (const window of windows) ids.add(window);
    const skipped: Skipped[] = [];
    // Archive parts, and windows with no archive, already reported: never read or reported again.
    const failed = new Set<string>();
    const leave = (name: string, count: number, where: string, why: string) => {
      failed.add(name);
      skipped.push({ what: messages(count), where, why, left: "archivedMessages", count });
    };
    for (const window of windows) {
      if (!coldIn.get(window)) continue;
      const count = (part?: ArchivePart) =>
        Number(
          coldMessages.get(
            window,
            part?.firstSeq ?? Number.MIN_SAFE_INTEGER,
            part?.lastSeq ?? Number.MAX_SAFE_INTEGER,
          )?.n ?? 0,
        );
      const archive = readArchive(db, window);
      if (!archive) {
        leave(window, count(), `${path} (${key})`, WHY.missing);
        continue;
      }
      for (const part of archive.parts) {
        const n = count(part);
        if (!archive.embedded) {
          checks.push({ part, leave: (where, why) => leave(part.name, n, where, why) });
          continue;
        }
        const opened = openPart(root, rel, part, readBlob(db, window, part));
        if ("why" in opened) leave(part.name, n, `${path} (${key})`, opened.why);
        else opened.source.destroy();
      }
    }
    let entry: Record<string, unknown> = {};
    try {
      entry = record(JSON.parse(String(node.entry_json)));
    } catch {
      // The promoted columns still name and date the chat.
    }
    const title =
      text(entry.label) ??
      text(node.label) ??
      text(entry.displayName) ??
      text(node.display_name) ??
      text(entry.subject);
    const startedAt =
      time(node.session_started_at) ?? time(node.created_at) ?? time(entry.createdAt);
    const updatedAt = time(node.updated_at) ?? time(entry.updatedAt);
    const chat: OpenClawChat = {
      source: { ...owner, session: key },
      from: "database",
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
      messages: () =>
        readMessages({ root, rel, key, windows, owner, failed, skipped: chat.skipped }),
      skipped,
    };
    return chat;
  });
}

type Reading = {
  root: string;
  rel: string;
  key: string;
  windows: string[];
  owner: Owner;
  failed: Set<string>;
  skipped: Skipped[];
};

/** One read on a fresh connection, or undefined after saying in `skipped` why it can't be read. */
function query<T>(reading: Reading, read: (db: DatabaseSync) => T): T | undefined {
  const result = withDatabase(reading.root, reading.rel, "agent", read);
  if (typeof result !== "object" || result === null || !("why" in result)) return result as T;
  reading.skipped.push({
    what: "messages",
    where: `${reading.root}/${reading.rel} (${reading.key})`,
    why: result.why,
  });
  return undefined;
}

const page = (reading: Reading, sql: string, ...params: (string | number)[]): Row[] | undefined =>
  query(reading, (db) => db.prepare(sql).all(...params));

function decode(row: Row): Record<string, unknown> | undefined {
  try {
    // A compressed row has no `event_json`: its event is in `event_zstd`.
    const json =
      row.event_json === null
        ? zstdDecompressSync(row.event_zstd as Uint8Array).toString("utf8")
        : String(row.event_json);
    return record(JSON.parse(json));
  } catch {
    return undefined;
  }
}

function parse(json: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(json));
  } catch {
    return undefined;
  }
}

/** An archived row's navigation fields, kept by OpenClaw in `navigation_json.navigation`. */
const navigationOf = (row: Row) => {
  const navigation = parse(String(row.navigation_json))?.navigation;
  return navigation === undefined ? undefined : record(navigation);
};

/** A window's rows by their navigation fields alone. */
type Navigation = {
  seqs: number[];
  records: TreeRecord[];
  isMessage: boolean[];
  archived: boolean[];
  after: number;
};

function navigate(reading: Reading, session: string, where: string): Navigation | undefined {
  const pass: Navigation = {
    seqs: [],
    records: [],
    isMessage: [],
    archived: [],
    after: Number.MIN_SAFE_INTEGER,
  };
  for (;;) {
    const rows = page(
      reading,
      `SELECT seq, event_json, event_zstd, navigation_json FROM transcript_events
        WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ${PAGE}`,
      session,
      pass.after,
    );
    if (!rows) return undefined;
    for (const row of rows) {
      pass.after = Number(row.seq);
      const archived = isArchived(row);
      const event = archived ? navigationOf(row) : decode(row);
      if (!event)
        reading.skipped.push({
          what: "message",
          where: `${where} #${pass.after}`,
          why: WHY.unreadable,
        });
      pass.seqs.push(pass.after);
      pass.records.push(event ? treeRecordOf(event) : {});
      pass.isMessage.push(event?.type === "message");
      pass.archived.push(archived);
    }
    if (rows.length < PAGE) return pass;
  }
}

/** The window's archive, ready to read; null when it has none, undefined when the database failed. */
function coldBodies(
  reading: Reading,
  session: string,
  pass: Navigation,
): ColdBodies | null | undefined {
  const archive = query(reading, (db) => readArchive(db, session) ?? null);
  if (!archive) return archive;
  const { root, rel, failed } = reading;
  const open = (part: ArchivePart) => {
    if (failed.has(part.name)) return { why: WHY.failedCheck };
    if (!archive.embedded) return openPart(root, rel, part);
    const blob = query(reading, (db) => readBlob(db, session, part));
    return blob ? openPart(root, rel, part, blob) : { why: WHY.unreadable };
  };
  const fail = (part: ArchivePart, why: string) => {
    if (failed.has(part.name)) return;
    failed.add(part.name);
    const count = pass.seqs.filter(
      (seq, index) =>
        pass.archived[index] &&
        pass.isMessage[index] &&
        seq >= part.firstSeq &&
        seq <= part.lastSeq,
    ).length;
    reading.skipped.push({
      what: messages(count),
      where: archive.embedded ? `${root}/${rel} (${reading.key})` : join(root, partRel(rel, part)),
      why,
      left: "archivedMessages",
      count,
    });
  };
  return new ColdBodies(archive, open, fail);
}

async function* readMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const where = `${reading.root}/${reading.rel} (${reading.key})`;
  for (const session of reading.windows) {
    const pass = navigate(reading, session, where);
    if (!pass) return;
    const { seqs, isMessage, archived } = pass;
    const selected = shownPath(pass.records, isMessage, reading.skipped, where);
    const bodies = archived.includes(true) ? coldBodies(reading, session, pass) : null;
    if (bodies === undefined) return;
    // Archived messages on the path that no archive part holds.
    let lost = 0;
    try {
      // Second pass: the rows on the path, a page at a time, in the order OpenClaw shows them.
      for (let start = 0; start < selected.length; start += PAGE) {
        const indexes = selected.slice(start, start + PAGE);
        const wanted = indexes.map((index) => seqs[index] as number);
        const rows = page(
          reading,
          `SELECT seq, created_at, event_json, event_zstd FROM transcript_events
            WHERE session_id = ? AND seq IN (${wanted.map(() => "?").join(", ")})`,
          session,
          ...wanted,
        );
        if (!rows) return;
        const bySeq = new Map(rows.map((row) => [Number(row.seq), row]));
        const cold = bodies
          ? await bodies.take(wanted.filter((seq) => isArchived(bySeq.get(seq) ?? {})))
          : new Map<number, string>();
        for (const [offset, seq] of wanted.entries()) {
          const row = bySeq.get(seq);
          if (!row) continue;
          let event: Record<string, unknown> | undefined;
          if (isArchived(row)) {
            const json = cold.get(seq);
            if (json === undefined) {
              const part = bodies?.partOf(seq);
              const reported = bodies
                ? part !== undefined && bodies.failed(part)
                : reading.failed.has(session);
              if (isMessage[indexes[offset] as number] && !reported) lost += 1;
              continue;
            }
            event = parse(json);
          } else event = decode(row);
          const message =
            event && toMessage(event, { ...reading.owner, session, seq }, Number(row.created_at));
          if (message) yield message;
        }
      }
    } finally {
      await bodies?.close();
    }
    if (lost > 0)
      reading.skipped.push({
        what: messages(lost),
        where,
        why: WHY.missing,
        left: "archivedMessages",
        count: lost,
      });
    const later = page(
      reading,
      "SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND seq > ?",
      session,
      pass.after,
    );
    if (!later) return;
    const added = Number(later[0]?.n ?? 0);
    if (added > 0)
      reading.skipped.push({
        what: messages(added),
        where,
        why: "written while the chat was read",
      });
  }
}
