// Past chats from a bot's own database: `session_nodes` for the chats, `transcript_events` for
// their messages across every window of the chat (a reset or a compaction starts a new window).
// Within a window, a chat is the path OpenClaw shows (transcript-tree.ts), read a page at a time:
// a first pass keeps only each row's navigation fields, a second reads the rows on the path.
// A window's archived events (cold-archive.ts) take their place in it by sequence, as OpenClaw
// puts them back when it restores an archive (src/config/sessions/session-cold-storage-records.ts,
// writeSessionColdRecordsInTransaction, commit 82cdef4): an archived row left in the database
// with its body NULL is the same event, and a row the database no longer has comes from the
// archive alone.
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import {
  ColdBodies,
  archiveEvents,
  archiveTables,
  archivedWindows,
  checkPart,
  openPart,
  partWhere,
  readArchive,
  readBlob,
  type Archive,
  type ArchivePart,
  type ArchivedEvent,
} from "./cold-archive.ts";
import { WHY } from "./files.ts";
import { withDatabase } from "./database.ts";
import { MAX_CHAT_EVENTS, MAX_ROW_BYTES } from "./limits.ts";
import { toMessage } from "./message.ts";
import { storeKey } from "./session-key.ts";
import { Refused, whyOf } from "./streams.ts";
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

const events = (count: number) => `${count} ${count === 1 ? "event" : "events"}`;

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

/** How many events one reading of a chat still keeps, and how many it passed over. */
export type Budget = { left: number; over: number };

export const newBudget = (): Budget => ({ left: MAX_CHAT_EVENTS, over: 0 });

/** Reports the events a chat had past `MAX_CHAT_EVENTS`. */
export function reportOver(budget: Budget, skipped: Skipped[], where: string): void {
  if (budget.over > 0) skipped.push({ what: events(budget.over), where, why: WHY.tooMany });
}

/** The chat keys and window ids a bot's database holds; keys in OpenClaw's canonical form. */
export type DatabaseIds = { keys: Set<string>; windows: Set<string> };

/**
 * The chats in the bot database at `rel` inside `root`; their messages are read later, page by
 * page. The chats' keys and window ids go into `ids`. Each archive's chunk list is checked
 * against it here, and each archive file against its hash once the database is closed, so that
 * what can't be read is known before any message is.
 */
export function readChats(
  root: string,
  rel: string,
  owner: Owner,
  skipped: Skipped[],
  ids: DatabaseIds,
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
  // Each file opened, hashed and closed before the next.
  for (const check of checks) {
    const why = checkPart(root, rel, check.part);
    if (why) check.leave(why);
  }
  return read;
}

/** An archive file to check once the database is closed, and how to report it. */
type Check = { part: ArchivePart; leave: (why: string) => void };

/** The key a failed part is remembered under, so it is reported once; a whole window's is its id. */
const partKey = (window: string, part: ArchivePart) => `${window}#${part.index}`;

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
  ids: DatabaseIds,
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
  const tables = archiveTables(db);
  const withArchive = archivedWindows(db, tables);
  const kept = db.prepare(
    `SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND ${ARCHIVED}`,
  );
  const keptMessages = db.prepare(
    `SELECT count(*) AS n FROM transcript_events
      WHERE session_id = ? AND ${ARCHIVED} AND seq BETWEEN ? AND ?
        AND CASE WHEN json_valid(navigation_json) THEN json_extract(navigation_json, '$.navigation.type') END = 'message'`,
  );
  return nodes.map((node) => {
    const key = String(node.session_key);
    const windows = windowsOf.all(key).map((row) => String(row.session_id));
    const current = String(node.current_session_id);
    if (!windows.includes(current)) windows.push(current);
    ids.keys.add(storeKey(owner.agent, key));
    for (const window of windows) ids.windows.add(window);
    const skipped: Skipped[] = [];
    // Archive parts, and windows with no archive, already reported: never read or reported again.
    const failed = new Set<string>();
    const leave = (name: string, count: number, where: string, why: string) => {
      failed.add(name);
      skipped.push({ what: messages(count), where, why, left: "archivedMessages", count });
    };
    for (const window of windows) {
      // With archived rows still in the database, their navigation says which are messages;
      // without, every archived event is counted.
      const navigation = Number(kept.get(window)?.n ?? 0) > 0;
      const count = (from: number, to: number, all: number) =>
        navigation ? Number(keptMessages.get(window, from, to)?.n ?? 0) : all;
      const archive = withArchive.has(window) ? readArchive(db, window, tables) : undefined;
      const everything = [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] as const;
      if (!archive) {
        if (navigation) leave(window, count(...everything, 0), `${path} (${key})`, WHY.missing);
        continue;
      }
      if ("why" in archive) {
        leave(window, count(...everything, archive.events), `${path} (${key})`, archive.why);
        continue;
      }
      for (const part of archive.parts) {
        const n = count(part.firstSeq, part.lastSeq, part.events);
        const where = archive.embedded
          ? `${path} (${key}, part ${part.index + 1})`
          : partWhere(root, rel, key, part);
        const report = (why: string) => leave(partKey(window, part), n, where, why);
        if (!archive.embedded) {
          checks.push({ part, leave: report });
          continue;
        }
        const why = checkPart(root, rel, part, readBlob(db, window, part));
        if (why) report(why);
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
  const result = withDatabase(reading.root, reading.rel, "agent", (db) => ({ value: read(db) }));
  if ("value" in result) return result.value;
  reading.skipped.push({
    what: "messages",
    where: `${reading.root}/${reading.rel} (${reading.key})`,
    why: result.why,
  });
  return undefined;
}

const page = (reading: Reading, sql: string, ...params: (string | number)[]): Row[] | undefined =>
  query(reading, (db) => db.prepare(sql).all(...params));

type Decoded = { event: Record<string, unknown> } | { why: string };

/** An event's JSON, which must be an object. */
export function parseEvent(json: string): Decoded {
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === "object" && !Array.isArray(value))
      return { event: value as Record<string, unknown> };
  } catch {
    // Reported below.
  }
  return { why: WHY.unreadable };
}

function decode(row: Row): Decoded {
  if (row.event_json !== null) return parseEvent(String(row.event_json));
  try {
    // A compressed row has no `event_json`: its event is in `event_zstd`.
    const bytes = zstdDecompressSync(row.event_zstd as Uint8Array, {
      maxOutputLength: MAX_ROW_BYTES,
    });
    return parseEvent(bytes.toString("utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { why: code === "ERR_BUFFER_TOO_LARGE" ? WHY.tooLarge : WHY.unreadable };
  }
}

/** An archived row's navigation fields, kept by OpenClaw in `navigation_json.navigation`. */
function navigationOf(row: Row): Decoded {
  const outer = parseEvent(String(row.navigation_json));
  const navigation = "event" in outer ? outer.event.navigation : undefined;
  return navigation && typeof navigation === "object" && !Array.isArray(navigation)
    ? { event: navigation as Record<string, unknown> }
    : { why: WHY.unreadable };
}

/** A window's events by their navigation fields alone, and what of its archive could not be read. */
type Navigation = {
  seqs: number[];
  records: TreeRecord[];
  isMessage: boolean[];
  /** Its body is in the archive. */
  archived: boolean[];
  after: number;
  /** Parts that failed, by index, and why. */
  failures: Map<number, string>;
};

/** Failed when the home was read: reported then. */
const KNOWN = "known";

type Open = (part: ArchivePart) => ReturnType<typeof openPart>;

/** The window's archived events in order, part by part; a part that fails is noted in `pass`. */
async function* archived(
  reading: Reading,
  session: string,
  archive: Archive,
  open: Open,
  pass: Navigation,
): AsyncGenerator<[number, ArchivedEvent]> {
  for (const part of archive.parts) {
    if (reading.failed.has(partKey(session, part))) {
      pass.failures.set(part.index, KNOWN);
      continue;
    }
    try {
      const opened = open(part);
      if ("why" in opened) throw new Refused(opened.why);
      yield* archiveEvents(opened.source, archive, part);
    } catch (error) {
      pass.failures.set(part.index, whyOf(error));
    }
  }
}

/** First pass: every event of the window by sequence, from its rows and its archive together. */
async function navigate(
  reading: Reading,
  session: string,
  where: string,
  archive: Archive | undefined,
  open: Open,
  budget: Budget,
): Promise<Navigation | undefined> {
  const pass: Navigation = {
    seqs: [],
    records: [],
    isMessage: [],
    archived: [],
    after: Number.MIN_SAFE_INTEGER,
    failures: new Map(),
  };
  const add = (seq: number, decoded: Decoded, inArchive: boolean) => {
    if (budget.left <= 0) {
      budget.over += 1;
      return;
    }
    budget.left -= 1;
    if ("why" in decoded)
      reading.skipped.push({ what: "message", where: `${where} #${seq}`, why: decoded.why });
    const event = "event" in decoded ? decoded.event : undefined;
    pass.seqs.push(seq);
    pass.records.push(event ? treeRecordOf(event) : {});
    pass.isMessage.push(event?.type === "message");
    pass.archived.push(inArchive);
  };
  const source = archive ? archived(reading, session, archive, open, pass) : undefined;
  let next = await source?.next();
  const archivedBefore = async (seq: number) => {
    while (source && next && !next.done && next.value[0] < seq) {
      add(next.value[0], parseEvent(next.value[1].json), true);
      next = await source.next();
    }
  };
  try {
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
        const seq = Number(row.seq);
        pass.after = seq;
        await archivedBefore(seq);
        let body: ArchivedEvent | undefined;
        if (source && next && !next.done && next.value[0] === seq) {
          body = next.value[1];
          next = await source.next();
        }
        if (isArchived(row)) add(seq, body ? parseEvent(body.json) : navigationOf(row), true);
        else add(seq, decode(row), false);
      }
      if (rows.length < PAGE) break;
    }
    await archivedBefore(Infinity);
    return pass;
  } finally {
    await source?.return(undefined);
  }
}

async function* readMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const { root, rel, key } = reading;
  const where = `${root}/${rel} (${key})`;
  const budget = newBudget();
  for (const session of reading.windows) {
    const found = query(reading, (db) => readArchive(db, session, archiveTables(db)) ?? null);
    if (found === undefined) return;
    const archive = found && !("why" in found) ? found : undefined;
    if (found && "why" in found && !reading.failed.has(session)) {
      reading.failed.add(session);
      reading.skipped.push({
        what: messages(found.events),
        where,
        why: found.why,
        left: "archivedMessages",
        count: found.events,
      });
    }
    const open: Open = (part) => {
      if (!archive?.embedded) return openPart(root, rel, part);
      const blob = query(reading, (db) => readBlob(db, session, part));
      return blob ? openPart(root, rel, part, blob) : { why: WHY.unreadable };
    };
    const pass = await navigate(reading, session, where, archive, open, budget);
    if (!pass) return;
    const { seqs, isMessage } = pass;
    const selected = shownPath(pass.records, isMessage, reading.skipped, where);
    const bodies = archive ? new ColdBodies(archive, open) : undefined;
    for (const [index, why] of pass.failures) bodies?.failures.set(index, why);
    // Messages on the path whose body could not be had, by part; -1 for no part.
    const lost = new Map<number, number>();
    try {
      // Second pass: the events on the path, a page at a time, in the order OpenClaw shows them.
      for (let start = 0; start < selected.length; start += PAGE) {
        const indexes = selected.slice(start, start + PAGE);
        const inRows = indexes.filter((index) => !pass.archived[index]);
        const inArchive = indexes.filter((index) => pass.archived[index]);
        const rowSeqs = inRows.map((index) => seqs[index] as number);
        const rows =
          rowSeqs.length === 0
            ? []
            : page(
                reading,
                `SELECT seq, created_at, event_json, event_zstd FROM transcript_events
                  WHERE session_id = ? AND seq IN (${rowSeqs.map(() => "?").join(", ")})`,
                session,
                ...rowSeqs,
              );
        if (!rows) return;
        const bySeq = new Map(rows.map((row) => [Number(row.seq), row]));
        const cold =
          bodies && inArchive.length > 0
            ? await bodies.take(inArchive.map((index) => seqs[index] as number))
            : new Map<number, ArchivedEvent>();
        for (const index of indexes) {
          const seq = seqs[index] as number;
          const source = { ...reading.owner, session, seq };
          if (!pass.archived[index]) {
            const row = bySeq.get(seq);
            const decoded = row && decode(row);
            const message =
              decoded && "event" in decoded
                ? toMessage(decoded.event, source, Number(row.created_at))
                : undefined;
            if (message) yield message;
            continue;
          }
          const body = cold.get(seq);
          if (!body) {
            if (isMessage[index]) {
              const part = bodies?.partOf(seq)?.index ?? -1;
              lost.set(part, (lost.get(part) ?? 0) + 1);
            }
            continue;
          }
          const decoded = parseEvent(body.json);
          const message =
            "event" in decoded ? toMessage(decoded.event, source, body.at) : undefined;
          if (message) yield message;
        }
      }
    } finally {
      await bodies?.close();
    }
    for (const part of archive?.parts ?? []) {
      const why = bodies?.failures.get(part.index);
      // A part that failed before its end: its events never seen and with no row of their own.
      const known = seqs.filter(
        (seq, index) => pass.archived[index] && seq >= part.firstSeq && seq <= part.lastSeq,
      ).length;
      const unseen = pass.failures.has(part.index) ? Math.max(0, part.events - known) : 0;
      const count = (lost.get(part.index) ?? 0) + unseen;
      if (why === KNOWN || count === 0) continue;
      reading.skipped.push({
        what: messages(count),
        where: archive?.embedded
          ? `${root}/${rel} (${key}, part ${part.index + 1})`
          : partWhere(root, rel, key, part),
        why: why ?? WHY.missing,
        left: "archivedMessages",
        count,
      });
    }
    const orphans = lost.get(-1) ?? 0;
    if (orphans > 0 && !reading.failed.has(session))
      reading.skipped.push({
        what: messages(orphans),
        where,
        why: WHY.missing,
        left: "archivedMessages",
        count: orphans,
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
  reportOver(budget, reading.skipped, where);
}
