// Past chats from a bot's own database: `session_nodes` for the chats, `transcript_events` for
// their messages across every window of the chat (a reset or a compaction starts a new window).
// Within a window, a chat is the path OpenClaw shows (transcript-tree.ts), read a page at a time:
// a first pass keeps only each row's navigation fields, a second reads the rows on the path.
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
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

const messages = (count: number) => `${count} ${count === 1 ? "message" : "messages"}`;

/** The chats in the bot database at `rel` inside `root`; their messages are read later, page by page. */
export function readChats(
  root: string,
  rel: string,
  owner: Owner,
  skipped: Skipped[],
): OpenClawChat[] {
  const read = withDatabase(root, rel, "agent", (db, path) =>
    listChats(db, path, root, rel, owner, skipped),
  );
  if (!("why" in read)) return read;
  if (read.why !== WHY.missing)
    skipped.push({ what: "database", where: `${root}/${rel}`, why: read.why });
  return [];
}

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
  skipped: Skipped[],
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
    "SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND event_json IS NULL AND event_zstd IS NULL",
  );
  return nodes.map((node) => {
    const key = String(node.session_key);
    const windows = windowsOf.all(key).map((row) => String(row.session_id));
    const current = String(node.current_session_id);
    if (!windows.includes(current)) windows.push(current);
    for (const window of windows) {
      const cold = Number(coldIn.get(window)?.n ?? 0);
      if (cold > 0)
        skipped.push({
          what: messages(cold),
          where: `${path} (${key})`,
          why: "kept in a cold archive",
        });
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
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
      messages: () => readMessages({ root, rel, key, windows, owner, skipped: chat.skipped }),
      skipped: [],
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
  skipped: Skipped[];
};

/** One page of rows on a fresh connection, or undefined after saying in `skipped` why it can't be read. */
function page(reading: Reading, sql: string, ...params: (string | number)[]): Row[] | undefined {
  const rows = withDatabase(reading.root, reading.rel, "agent", (db) =>
    db.prepare(sql).all(...params),
  );
  if (!("why" in rows)) return rows;
  reading.skipped.push({
    what: "messages",
    where: `${reading.root}/${reading.rel} (${reading.key})`,
    why: rows.why,
  });
  return undefined;
}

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

const READABLE = "(event_json IS NOT NULL OR event_zstd IS NOT NULL)";

function* readMessages(reading: Reading): Generator<OpenClawMessage> {
  const where = `${reading.root}/${reading.rel} (${reading.key})`;
  for (const session of reading.windows) {
    // First pass: navigation fields only.
    const seqs: number[] = [];
    const records: TreeRecord[] = [];
    const isMessage: boolean[] = [];
    let after = Number.MIN_SAFE_INTEGER;
    for (;;) {
      const rows = page(
        reading,
        `SELECT seq, event_json, event_zstd FROM transcript_events
          WHERE session_id = ? AND seq > ? AND ${READABLE} ORDER BY seq LIMIT ${PAGE}`,
        session,
        after,
      );
      if (!rows) return;
      for (const row of rows) {
        after = Number(row.seq);
        const event = decode(row);
        if (!event)
          reading.skipped.push({
            what: "message",
            where: `${where} #${after}`,
            why: WHY.unreadable,
          });
        seqs.push(after);
        records.push(event ? treeRecordOf(event) : {});
        isMessage.push(event?.type === "message");
      }
      if (rows.length < PAGE) break;
    }
    const selected = [...new Set(activeIndexes(scanTree(records)))];
    const shown = new Set(selected);
    const abandoned = isMessage.filter((message, index) => message && !shown.has(index)).length;
    if (abandoned > 0) {
      reading.skipped.push({
        what: messages(abandoned),
        where,
        why: "on a branch OpenClaw no longer shows",
      });
    }
    // Second pass: the rows on the path, a page at a time, in the order OpenClaw shows them.
    for (let start = 0; start < selected.length; start += PAGE) {
      const wanted = selected.slice(start, start + PAGE).map((index) => seqs[index] as number);
      const rows = page(
        reading,
        `SELECT seq, created_at, event_json, event_zstd FROM transcript_events
          WHERE session_id = ? AND seq IN (${wanted.map(() => "?").join(", ")})`,
        session,
        ...wanted,
      );
      if (!rows) return;
      const bySeq = new Map(rows.map((row) => [Number(row.seq), row]));
      for (const seq of wanted) {
        const row = bySeq.get(seq);
        const event = row && decode(row);
        const message =
          event && toMessage(event, { ...reading.owner, session, seq }, Number(row.created_at));
        if (message) yield message;
      }
    }
    const later = page(
      reading,
      `SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND seq > ? AND ${READABLE}`,
      session,
      after,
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
