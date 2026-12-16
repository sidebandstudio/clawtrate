// Past chats from a bot's own database: `session_nodes` for the chats, `transcript_events` for
// their messages across every window of the chat (a reset or a compaction starts a new window).
// Within a window, a chat is the path OpenClaw shows (transcript-tree.ts), read a page at a time:
// a first pass keeps only each row's navigation fields, a second reads the rows on the path.
// A window's archived events (cold-archive.ts) take their place in it by sequence, as OpenClaw
// puts them back when it restores an archive (src/config/sessions/session-cold-storage-records.ts,
// writeSessionColdRecordsInTransaction, commit 82cdef4): an archived row left in the database
// with its body NULL is the same event, and a row the database no longer has comes from the
// archive alone.
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import {
  ColdBodies,
  archiveEvents,
  archiveTables,
  archivedWindows,
  checkPart,
  coldRel,
  openPart,
  partWhere,
  readArchive,
  readBlob,
  type Archive,
  type ArchivePart,
  type ArchivedEvent,
  type Place,
} from "./cold-archive.ts";
import { WHY } from "./files.ts";
import { withDatabase, type DatabaseSeen, type GaveUp } from "./database.ts";
import { MAX_CHAT_EVENTS, MAX_ROW_BYTES } from "./limits.ts";
import { toMessage } from "./message.ts";
import { storeKey } from "./session-key.ts";
import { ReadFailed, Refused, failedRead, whyOf } from "./streams.ts";
import { activeIndexes, scanTree, treeRecordOf, type TreeRecord } from "./transcript-tree.ts";
import type { ChatStore, OpenClawChat, OpenClawMessage, RootSeen, Skipped } from "./types.ts";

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

/**
 * How many events one reading of a chat still keeps, and how many it passed over. The budget
 * keeps the newest: a chat's windows are taken newest first, and within one the oldest events
 * are let go (`Newest`).
 */
export type Budget = { left: number; over: number };

export const newBudget = (): Budget => ({ left: MAX_CHAT_EVENTS, over: 0 });

/** Counts the events a chat had past `MAX_CHAT_EVENTS`, the oldest, under `eventsOverLimit`. */
export function reportOver(budget: Budget, skipped: Skipped[], where: string): void {
  if (budget.over > 0)
    skipped.push({
      what: events(budget.over),
      where,
      why: WHY.tooMany,
      left: "eventsOverLimit",
      count: budget.over,
    });
}

/**
 * The newest items pushed, at most what `budget` has left: past that, the oldest is let go and
 * counted as over. `close` takes what it kept out of the budget.
 */
export class Newest<T> {
  #items: T[] = [];
  #start = 0;
  readonly #room: number;
  readonly #budget: Budget;

  constructor(budget: Budget) {
    this.#budget = budget;
    this.#room = Math.max(0, budget.left);
  }

  push(item: T): void {
    this.#items.push(item);
    if (this.#items.length - this.#start <= this.#room) return;
    this.#start += 1;
    this.#budget.over += 1;
    // What was let go is dropped once it is half the array, so memory stays near the room.
    if (this.#start > 1024 && this.#start * 2 > this.#items.length) {
      this.#items = this.#items.slice(this.#start);
      this.#start = 0;
    }
  }

  close(): T[] {
    const kept = this.#items.slice(this.#start);
    this.#budget.left -= kept.length;
    return kept;
  }
}

/** The chat keys and window ids a bot's database holds; keys in OpenClaw's canonical form. */
export type DatabaseIds = { keys: Set<string>; windows: Set<string> };

/**
 * The chats in the bot database at `rel` inside `root`, a folder seen as `seen`; their messages
 * are read later, page by page, each page only while `root` still leads where it was seen
 * (`withDatabase`). The chats' keys and window ids go into `ids`. Each archive's chunk list is
 * checked against it here. With `checkArchives`, each archive's bytes are checked against their
 * hash too, a file's once the database is closed, so that what can't be read is known before any
 * message is; without, each part is checked only when its chat is read.
 */
export function readChats(
  root: string,
  seen: RootSeen,
  rel: string,
  owner: Owner,
  skipped: Skipped[],
  ids: DatabaseIds,
  options: ChatOptions = {},
): OpenClawChat[] {
  const {
    checkArchives = true,
    cold = { root, seen, rel: coldRel(rel) },
    gaveUp,
    stores,
  } = options;
  // A chat whose key or window an earlier database of the bot holds is that one's: read once.
  const known: DatabaseIds = { keys: new Set(ids.keys), windows: new Set(ids.windows) };
  let checks: Check[] = [];
  let dropped: Skipped[] = [];
  let added: DatabaseIds = { keys: new Set(), windows: new Set() };
  const database: DatabaseSeen = {};
  const read = withDatabase(
    root,
    seen,
    rel,
    "agent",
    (db, path) => {
      // A busy database runs this again: only the last run's checks, reports and ids are kept,
      // and only once the read is given (`withDatabase`).
      checks = [];
      dropped = [];
      added = { keys: new Set(), windows: new Set() };
      const store = {
        root,
        seen,
        rel,
        cold,
        database,
        ...(gaveUp === undefined ? {} : { gaveUp }),
      };
      const found = { ids: added, known, dropped };
      return listChats(db, path, store, owner, found, checkArchives ? checks : undefined);
    },
    gaveUp,
    database,
  );
  if (database.id !== undefined) stores?.push({ path: join(root, rel), id: database.id });
  if ("why" in read) {
    if (read.why !== WHY.missing)
      skipped.push({
        what: "database",
        where: join(root, rel),
        why: read.why,
        left: read.why === WHY.newer ? "storesFromNewer" : "unreadableStores",
        count: 1,
      });
    return [];
  }
  skipped.push(...dropped);
  for (const key of added.keys) ids.keys.add(key);
  for (const window of added.windows) ids.windows.add(window);
  // Each file opened, hashed and closed before the next.
  for (const check of checks) {
    const why = checkPart(cold, check.part);
    if (why) check.leave(why);
  }
  return read;
}

export type ChatOptions = {
  /** Check each archive's bytes against its hash now (the default), or only when its chat is read. */
  checkArchives?: boolean;
  /** The folder the archive files are in: by default `sessions/cold` beside the database's folder. */
  cold?: Place;
  /** The databases this reading of the home gave up on (`GaveUp`). */
  gaveUp?: GaveUp;
  /** Where the database goes once it was looked at, whether or not its chats could be read. */
  stores?: ChatStore[];
};

/** An archive file to check once the database is closed, and how to report it. */
type Check = { part: ArchivePart; leave: (why: string) => void };

/** The key a failed part is remembered under, so it is reported once; a whole window's is its id. */
const partKey = (window: string, part: ArchivePart) => `${window}#${part.index}`;

const ARCHIVED = "event_json IS NULL AND event_zstd IS NULL";
const isArchived = (row: Row) => row.event_json === null && row.event_zstd === null;

/** How many chats the bot database at `rel` inside `root`, seen as `seen`, holds, or why it can't be read. */
export function countChats(
  root: string,
  seen: RootSeen,
  rel: string,
  gaveUp?: GaveUp,
): number | { why: string } {
  return withDatabase(
    root,
    seen,
    rel,
    "agent",
    (db) => Number(db.prepare("SELECT count(*) AS n FROM session_nodes").get()?.n),
    gaveUp,
  );
}

/** A bot's database, `rel` inside `root`, a folder seen as `seen`, and the folder its archive files are in. */
type Store = {
  root: string;
  seen: RootSeen;
  rel: string;
  cold: Place;
  database: DatabaseSeen;
  gaveUp?: GaveUp;
};

/** Where the chats found go: `ids` gets theirs; one `known` already holds is put in `dropped`. */
type Found = { ids: DatabaseIds; known: DatabaseIds; dropped: Skipped[] };

function listChats(
  db: DatabaseSync,
  path: string,
  store: Store,
  owner: Owner,
  { ids, known, dropped }: Found,
  checks: Check[] | undefined,
): OpenClawChat[] {
  // OpenClaw 2026.10.6 (agent schema 25) has no `session_started_at`; its chats are dated without it.
  const started = db
    .prepare(
      "SELECT 1 FROM pragma_table_info('session_nodes') WHERE lower(name) = 'session_started_at'",
    )
    .get()
    ? "session_started_at"
    : "NULL";
  const nodes = db
    .prepare(
      `SELECT session_key, current_session_id, entry_json, ${started} AS session_started_at, created_at,
              updated_at, label, display_name
         FROM session_nodes ORDER BY coalesce(created_at, ${started}, updated_at), session_key`,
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
  return nodes.flatMap((node) => {
    const key = String(node.session_key);
    const windows = windowsOf.all(key).map((row) => String(row.session_id));
    const current = String(node.current_session_id);
    if (!windows.includes(current)) windows.push(current);
    if (
      known.keys.has(storeKey(owner.agent, key)) ||
      windows.some((window) => known.windows.has(window))
    ) {
      dropped.push({ what: "chat", where: `${path} (${key})`, why: WHY.inDatabase });
      return [];
    }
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
          : partWhere(store.cold, key, part);
        const report = (why: string) => leave(partKey(window, part), n, where, why);
        if (checks === undefined) continue;
        if (!archive.embedded) {
          checks.push({ part, leave: report });
          continue;
        }
        const why = checkPart(store.cold, part, readBlob(db, window, part));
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
      sourceFile: { path, id: store.database.id! },
      from: "database",
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
      messages: () =>
        readMessages({ ...store, key, windows, owner, failed, skipped: chat.skipped }),
      skipped,
    };
    return [chat];
  });
}

type Reading = Store & {
  key: string;
  windows: string[];
  owner: Owner;
  failed: Set<string>;
  skipped: Skipped[];
  /** An archive's database read that may pass, met where a failure is kept as a part's: it cuts the chat. */
  cut?: ReadFailed;
};

/** One read on a fresh connection; one that fails throws `ReadFailed` (`readMessages` says how it ends). */
function query<T>(reading: Reading, read: (db: DatabaseSync) => T): T {
  const result = withDatabase(
    reading.root,
    reading.seen,
    reading.rel,
    "agent",
    (db) => ({ value: read(db) }),
    reading.gaveUp,
    reading.database,
  );
  if ("value" in result) return result.value;
  throw new ReadFailed(result.why);
}

/** Throws the cut a read of an archive met, if any. */
const checkCut = (reading: Reading) => {
  if (reading.cut) throw reading.cut;
};

const page = (reading: Reading, sql: string, ...params: (string | number)[]): Row[] =>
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

/** One event of a window by its navigation fields alone. */
type Step = {
  seq: number;
  record: TreeRecord;
  isMessage: boolean;
  /** Its body is in the archive. */
  archived: boolean;
};

/** A window's events kept by the budget, and what of its archive could not be read. */
type Navigation = {
  seqs: number[];
  records: TreeRecord[];
  isMessage: boolean[];
  archived: boolean[];
  after: number;
  /** Parts that failed, by index, and why. */
  failures: Map<number, string>;
  /** Archived events seen in each part, by index, the ones the budget let go included. */
  seen: Map<number, number>;
};

/** Failed when the home was read: reported then. */
const KNOWN = "known";

type Open = (part: ArchivePart) => ReturnType<typeof openPart>;

/** The window's archived events in order, part by part; a part that fails is noted in `failures`. */
async function* archived(
  reading: Reading,
  session: string,
  archive: Archive,
  open: Open,
  failures: Map<number, string>,
): AsyncGenerator<[number, ArchivedEvent]> {
  for (const part of archive.parts) {
    if (reading.failed.has(partKey(session, part))) {
      failures.set(part.index, KNOWN);
      continue;
    }
    try {
      const opened = open(part);
      if ("why" in opened) throw new Refused(opened.why);
      yield* archiveEvents(opened.source, archive, part);
    } catch (error) {
      failures.set(part.index, whyOf(error));
    }
  }
}

/**
 * First pass: every event of the window by sequence, from its rows and its archive together; the
 * budget keeps the newest of them.
 */
async function navigate(
  reading: Reading,
  session: string,
  where: string,
  archive: Archive | undefined,
  open: Open,
  budget: Budget,
): Promise<Navigation> {
  const kept = new Newest<Step>(budget);
  const failures = new Map<number, string>();
  const seen = new Map<number, number>();
  let after = Number.MIN_SAFE_INTEGER;
  const add = (seq: number, decoded: Decoded, inArchive: boolean) => {
    if ("why" in decoded)
      reading.skipped.push({ what: "message", where: `${where} #${seq}`, why: decoded.why });
    if (inArchive) {
      const part = archive?.parts.find((each) => seq >= each.firstSeq && seq <= each.lastSeq);
      if (part) seen.set(part.index, (seen.get(part.index) ?? 0) + 1);
    }
    const event = "event" in decoded ? decoded.event : undefined;
    kept.push({
      seq,
      record: event ? treeRecordOf(event) : {},
      isMessage: event?.type === "message",
      archived: inArchive,
    });
  };
  const source = archive ? archived(reading, session, archive, open, failures) : undefined;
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
        after,
      );
      for (const row of rows) {
        const seq = Number(row.seq);
        after = seq;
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
  } finally {
    await source?.return(undefined);
  }
  const steps = kept.close();
  return {
    seqs: steps.map((step) => step.seq),
    records: steps.map((step) => step.record),
    isMessage: steps.map((step) => step.isMessage),
    archived: steps.map((step) => step.archived),
    after,
    failures,
    seen,
  };
}

/** A window, its archive and its first pass, kept from the navigation to the second pass. */
type Window = { session: string; archive: Archive | undefined; open: Open; pass: Navigation };

/**
 * The chat's messages. A database read that fails part way ends it (`failedRead`): cut short when
 * the database is mid-write or busy, else counted, with what was read kept.
 */
async function* readMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  try {
    yield* readWindows(reading);
  } catch (error) {
    if (!(error instanceof ReadFailed)) throw error;
    failedRead(reading.skipped, `${join(reading.root, reading.rel)} (${reading.key})`, error.why);
  }
}

/**
 * The chat's messages, window by window in order. Each window is navigated first, newest first,
 * so that the budget keeps the newest events; its messages are then read in order.
 */
async function* readWindows(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const { root, rel, key } = reading;
  const where = `${join(root, rel)} (${key})`;
  const budget = newBudget();
  const windows: Window[] = [];
  for (const session of [...reading.windows].reverse()) {
    const found = query(reading, (db) => readArchive(db, session, archiveTables(db)) ?? null);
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
      if (!archive?.embedded) return openPart(reading.cold, part);
      let blob: Uint8Array;
      try {
        blob = query(reading, (db) => readBlob(db, session, part));
      } catch (error) {
        // Mid-write or busy: the chat is cut, not the part counted.
        if (error instanceof ReadFailed && error.why === WHY.notClosed) reading.cut ??= error;
        return { why: WHY.unreadable };
      }
      return openPart(reading.cold, part, blob);
    };
    const pass = await navigate(reading, session, where, archive, open, budget);
    checkCut(reading);
    windows.unshift({ session, archive, open, pass });
  }
  for (const window of windows) yield* readWindow(reading, where, window);
  reportOver(budget, reading.skipped, where);
}

/** Second pass over one window: the events on the path, a page at a time, in the order OpenClaw shows them. */
async function* readWindow(
  reading: Reading,
  where: string,
  { session, archive, open, pass }: Window,
): AsyncGenerator<OpenClawMessage> {
  const { root, rel, key } = reading;
  const { seqs, isMessage } = pass;
  const selected = shownPath(pass.records, isMessage, reading.skipped, where);
  const bodies = archive ? new ColdBodies(archive, open) : undefined;
  for (const [index, why] of pass.failures) bodies?.failures.set(index, why);
  // Messages on the path whose body could not be had, by part; -1 for no part.
  const lost = new Map<number, number>();
  // Messages on the path whose row was archived or removed after the first pass.
  let moved = 0;
  try {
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
      const bySeq = new Map(rows.map((row) => [Number(row.seq), row]));
      const cold =
        bodies && inArchive.length > 0
          ? await bodies.take(inArchive.map((index) => seqs[index] as number))
          : new Map<number, ArchivedEvent>();
      checkCut(reading);
      for (const index of indexes) {
        const seq = seqs[index] as number;
        const source = { ...reading.owner, session, seq };
        if (!pass.archived[index]) {
          const row = bySeq.get(seq);
          if (row === undefined || isArchived(row)) {
            if (isMessage[index]) moved += 1;
            continue;
          }
          const decoded = decode(row);
          const message =
            "event" in decoded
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
        const message = "event" in decoded ? toMessage(decoded.event, source, body.at) : undefined;
        if (message) yield message;
      }
    }
  } finally {
    await bodies?.close();
  }
  for (const part of archive?.parts ?? []) {
    const why = bodies?.failures.get(part.index);
    // A part that failed before its end: its events never seen and with no row of their own.
    const known = pass.seen.get(part.index) ?? 0;
    const unseen = pass.failures.has(part.index) ? Math.max(0, part.events - known) : 0;
    const count = (lost.get(part.index) ?? 0) + unseen;
    if (why === KNOWN || count === 0) continue;
    reading.skipped.push({
      what: messages(count),
      where: archive?.embedded
        ? `${join(root, rel)} (${key}, part ${part.index + 1})`
        : partWhere(reading.cold, key, part),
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
  if (moved > 0)
    reading.skipped.push({
      what: messages(moved),
      where,
      why: WHY.changedWhileRead,
      left: "messagesNotReadYet",
      count: moved,
    });
  // Messages written after the first pass: a row whose kind can't be told is counted as one.
  const later = page(
    reading,
    `SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND seq > ?
        AND coalesce(
          CASE WHEN json_valid(navigation_json) THEN json_extract(navigation_json, '$.navigation.type') END,
          CASE WHEN json_valid(event_json) THEN json_extract(event_json, '$.type') END,
          'message') = 'message'`,
    session,
    pass.after,
  );
  const added = Number(later[0]?.n ?? 0);
  if (added > 0)
    reading.skipped.push({
      what: messages(added),
      where,
      why: WHY.writtenWhileRead,
      left: "messagesNotReadYet",
      count: added,
    });
}
