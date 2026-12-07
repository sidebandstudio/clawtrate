// Past chats from a profile's `state.db`: `sessions` for the chats, `messages` for what was said,
// read a page at a time on a fresh connection each. A chat comes back the way Hermes shows it
// (persistence/sqlite/conversation/_store/timeline.py): rows that are live (`active = 1`) or
// summarized away by a compaction (`compacted = 1`), not the ones taken back by a rewind or edit
// (both 0), and not the ones marked only for the model (`display_metadata.model_only`). Content is
// plain text, or after the marker "\u0000json:" a JSON list or object of parts (_store/messages.py).
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { WHY } from "../files.ts";
import { withDatabase } from "../database.ts";
import type {
  OpenClawChat,
  OpenClawMessage,
  OpenClawToolCall,
  Skipped,
  SourceId,
} from "../types.ts";
import { HERMES_WHY, fromDatabase, record, text } from "./why.ts";

const PAGE = 200;
const DB = "state.db";
const JSON_MARK = "\u0000json:";

type Owner = { home: string; agent: string };
type Row = Record<string, unknown>;

const seconds = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value * 1000) : undefined;

const columnsOf = (db: DatabaseSync, table: string): Set<string> =>
  new Set(
    db
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .map((row) => String(row.name)),
  );

/** Each of `wanted` that the table has, or NULL under its name, so an older schema still reads. */
const select = (have: Set<string>, wanted: string[]) =>
  wanted.map((name) => (have.has(name) ? name : `NULL AS ${name}`)).join(", ");

/** The rows Hermes shows, in the columns this schema has. */
function shownSql(have: Set<string>): string {
  const parts = ["role IN ('user', 'assistant', 'tool')"];
  if (have.has("active") && have.has("compacted")) parts.push("(active = 1 OR compacted = 1)");
  else if (have.has("active")) parts.push("active = 1");
  if (have.has("display_metadata"))
    parts.push(
      "COALESCE(json_extract(CASE WHEN json_valid(display_metadata) THEN display_metadata END, '$.model_only'), 0) = 0",
    );
  return parts.join(" AND ");
}

/** The chats in the profile's `state.db`; their messages are read later, page by page. */
export function readHermesChats(profile: string, owner: Owner, skipped: Skipped[]): OpenClawChat[] {
  const read = withDatabase(profile, DB, "hermes", (db, path) =>
    listChats(db, path, profile, owner),
  );
  if (!("why" in read)) return read;
  if (read.why !== WHY.missing)
    skipped.push({ what: "database", where: join(profile, DB), why: fromDatabase(read.why) });
  return [];
}

function listChats(db: DatabaseSync, path: string, profile: string, owner: Owner): OpenClawChat[] {
  const fields = [
    "title",
    "started_at",
    "ended_at",
    "source",
    "chat_type",
    "parent_session_id",
    "archived",
  ];
  const sessions = db
    .prepare(
      `SELECT id, ${select(columnsOf(db, "sessions"), fields)} FROM sessions ORDER BY started_at, id`,
    )
    .all();
  const messageColumns = columnsOf(db, "messages");
  const reading = {
    profile,
    path,
    owner,
    columns: select(messageColumns, ["tool_call_id", "tool_calls", "tool_name"]),
    shown: shownSql(messageColumns),
  };
  return sessions.map((row) => {
    const key = String(row.id);
    const title = text(row.title);
    const startedAt = seconds(row.started_at);
    const endedAt = seconds(row.ended_at);
    const source = text(row.source);
    const chatType = text(row.chat_type);
    const parentKey = text(row.parent_session_id);
    const chat: OpenClawChat = {
      source: { ...owner, session: key },
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(source === undefined ? {} : { origin: { source, ...(chatType ? { chatType } : {}) } }),
      ...(parentKey === undefined ? {} : { parentKey }),
      ...(Number(row.archived) === 1 ? { archived: true } : {}),
      messages: () => readMessages({ ...reading, key, skipped: chat.skipped }),
      skipped: [],
    };
    return chat;
  });
}

type Reading = {
  profile: string;
  path: string;
  owner: Owner;
  columns: string;
  shown: string;
  key: string;
  skipped: Skipped[];
};

/** One page of rows on a fresh connection, or undefined after saying in `skipped` why it can't be read. */
function page(reading: Reading, sql: string, ...params: (string | number)[]): Row[] | undefined {
  const rows = withDatabase(reading.profile, DB, "hermes", (db) => db.prepare(sql).all(...params));
  if (!("why" in rows)) return rows;
  reading.skipped.push({
    what: "messages",
    where: `${reading.path} (${reading.key})`,
    why: fromDatabase(rows.why),
  });
  return undefined;
}

function* readMessages(reading: Reading): Generator<OpenClawMessage> {
  let after = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows = page(
      reading,
      `SELECT id, role, CAST(content AS BLOB) AS content, timestamp, ${reading.columns} FROM messages
        WHERE session_id = ? AND id > ? AND ${reading.shown} ORDER BY id LIMIT ${PAGE}`,
      reading.key,
      after,
    );
    if (!rows) return;
    for (const row of rows) {
      after = Number(row.id);
      yield toMessage(row, { ...reading.owner, session: reading.key, seq: after });
    }
    if (rows.length < PAGE) break;
  }
  const hidden = page(
    reading,
    `SELECT count(*) AS n FROM messages WHERE session_id = ? AND NOT (${reading.shown})`,
    reading.key,
  );
  const count = Number(hidden?.[0]?.n ?? 0);
  if (count > 0)
    reading.skipped.push({
      what: `${count} ${count === 1 ? "message" : "messages"}`,
      where: `${reading.path} (${reading.key})`,
      why: HERMES_WHY.notShown,
    });
}

/**
 * Hermes's `_decode_content`: a marked string is JSON; a marked string that isn't stays as it is.
 * `content` is read as bytes, because node:sqlite ends a text value at its first NUL, the marker's.
 */
function decode(bytes: unknown): unknown {
  const content = bytes instanceof Uint8Array ? Buffer.from(bytes).toString("utf8") : bytes;
  if (typeof content !== "string" || !content.startsWith(JSON_MARK)) return content;
  try {
    return JSON.parse(content.slice(JSON_MARK.length));
  } catch {
    return content;
  }
}

const PICTURES = new Set(["image", "image_url", "input_image"]);
const FILES = new Set(["file", "input_file", "document"]);
const SOUNDS = new Set(["audio", "input_audio"]);

function toMessage(row: Row, source: SourceId): OpenClawMessage {
  const role = row.role === "tool" ? "toolResult" : (row.role as "user" | "assistant");
  const at = seconds(row.timestamp) ?? 0;
  const out: OpenClawMessage = { source, role, at, text: "", toolCalls: [], skipped: [] };
  const leave = (what: string) => {
    const counted = out.skipped.find((each) => each.what === what);
    if (counted) counted.count += 1;
    else out.skipped.push({ what, count: 1 });
  };
  const content = decode(row.content);
  const parts = Array.isArray(content)
    ? content
    : content === null || content === undefined
      ? []
      : [content];
  const texts: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      texts.push(part);
      continue;
    }
    const fields = record(part);
    const type = typeof fields.type === "string" ? fields.type : "part";
    if (typeof fields.text === "string" && (type === "text" || type.endsWith("_text")))
      texts.push(fields.text);
    else if (PICTURES.has(type)) leave("picture");
    else if (FILES.has(type)) leave("file");
    else if (SOUNDS.has(type)) leave("audio");
    else leave(type);
  }
  out.text = texts.join("\n\n");
  out.toolCalls = toolCalls(row.tool_calls);
  if (role === "toolResult") {
    const toolName = text(row.tool_name);
    out.toolResult = {
      toolCallId: String(row.tool_call_id ?? ""),
      ...(toolName === undefined ? {} : { toolName }),
      isError: false,
    };
  }
  return out;
}

/** `tool_calls`: a JSON list of calls, each `{id, function: {name, arguments}}` or flat. */
function toolCalls(raw: unknown): OpenClawToolCall[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  return (Array.isArray(list) ? list : []).map((each) => {
    const call = record(each);
    const fn = record(call.function);
    let args = fn.arguments ?? call.arguments ?? {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        // Arguments that aren't JSON stay as the text the model wrote.
      }
    }
    return { id: String(call.id ?? ""), name: String(fn.name ?? call.name ?? ""), arguments: args };
  });
}
