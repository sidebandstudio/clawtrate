// Past chats from a profile's `state.db`: `sessions` for the chats, `messages` for what was said,
// read a page at a time on a fresh connection each. A chat comes back the way Hermes shows it
// (persistence/sqlite/conversation/_store/timeline.py, compaction_display.py): rows that are live
// (`active = 1`) or summarized away by a compaction (`compacted = 1`), not the ones taken back by a
// rewind or edit (both 0), and not the ones marked only for the model (`display_metadata.model_only`).
// Where every such row has a display slot (`display_order`), one row per slot, the live copy first,
// in slot order, leaving out a later copy of a tool result whose archived original is shown; else one
// row per run of identical rows, in the order they were written. Content is plain text, or after the
// marker "\u0000json:" a JSON list or object of parts (_store/messages.py).
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { messages } from "../chats.ts";
import { WHY } from "../files.ts";
import { withDatabase, type GaveUp } from "../database.ts";
import { ReadFailed, failedRead } from "../streams.ts";
import type {
  OpenClawChat,
  OpenClawMessage,
  OpenClawToolCall,
  Skipped,
  SourceId,
} from "../types.ts";
import { markSame } from "../writers.ts";
import { HERMES_WHY, fromDatabase, record, text } from "./why.ts";
import { isDirect, writerIn } from "./writers.ts";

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

const modelOnly = (row: string) =>
  `COALESCE(json_extract(CASE WHEN json_valid(${row}.display_metadata) THEN ${row}.display_metadata END, '$.model_only'), 0) = 0`;

/** The rows of `row` (a table alias) Hermes shows, in the columns this schema has. */
function shownSql(have: Set<string>, row: string): string {
  const parts = [`${row}.role IN ('user', 'assistant', 'tool')`];
  if (have.has("active") && have.has("compacted"))
    parts.push(`(${row}.active = 1 OR ${row}.compacted = 1)`);
  else if (have.has("active")) parts.push(`${row}.active = 1`);
  if (have.has("display_metadata")) parts.push(modelOnly(row));
  return parts.join(" AND ");
}

/**
 * Hermes's `not_a_later_tool_copy_sql`: a tool row whose archived original holds an earlier slot.
 * The first slot of each original is found once for the chat, not again for each tool row.
 */
const laterToolCopy = (have: Set<string>) =>
  have.has("message_uid") && have.has("compacted")
    ? {
        originals: `WITH originals AS MATERIALIZED (
          SELECT original.timestamp AS at, original.message_uid AS uid, MIN(original.display_order) AS slot
            FROM messages AS original WHERE original.session_id = $chat
             AND original.role = 'tool' AND original.active = 0 AND original.compacted = 1
             AND original.message_uid IS NOT NULL${have.has("display_metadata") ? ` AND ${modelOnly("original")}` : ""}
           GROUP BY original.timestamp, original.message_uid)`,
        join: "LEFT JOIN originals ON m.role = 'tool' AND originals.at = m.timestamp AND originals.uid = m.message_uid",
        where: " AND (originals.slot IS NULL OR originals.slot >= m.display_order)",
      }
    : { originals: "", join: "", where: "" };

/**
 * The chats in the profile's `state.db`; their messages are read later, page by page. `gaveUp`:
 * the databases this reading of the home gave up on.
 */
export function readHermesChats(
  profile: string,
  owner: Owner,
  skipped: Skipped[],
  gaveUp?: GaveUp,
): OpenClawChat[] {
  const read = withDatabase(
    profile,
    DB,
    "hermes",
    (db, path) => listChats(db, path, profile, owner, gaveUp),
    gaveUp,
  );
  if (!("why" in read)) return read;
  if (read.why !== WHY.missing)
    skipped.push({
      what: "database",
      where: join(profile, DB),
      why: fromDatabase(read.why),
      left: read.why === WHY.newer ? "storesFromNewer" : "unreadableStores",
      count: 1,
    });
  return [];
}

function listChats(
  db: DatabaseSync,
  path: string,
  profile: string,
  owner: Owner,
  gaveUp: GaveUp | undefined,
): OpenClawChat[] {
  const fields = [
    "title",
    "started_at",
    "ended_at",
    "source",
    "chat_type",
    "session_key",
    "origin_json",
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
    columns: select(messageColumns, [
      "tool_call_id",
      "tool_calls",
      "tool_name",
      "platform_message_id",
    ]),
    have: messageColumns,
    ...(gaveUp === undefined ? {} : { gaveUp }),
  };
  return sessions.map((row) => {
    const key = String(row.id);
    const title = text(row.title);
    const startedAt = seconds(row.started_at);
    const endedAt = seconds(row.ended_at);
    const source = text(row.source);
    const chatType = text(row.chat_type);
    const parentKey = text(row.parent_session_id);
    const writer = writerIn(row);
    const chat: OpenClawChat = {
      source: { ...owner, session: key },
      from: "database",
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(source === undefined ? {} : { origin: { source, ...(chatType ? { chatType } : {}) } }),
      ...(parentKey === undefined ? {} : { parentKey }),
      ...(Number(row.archived) === 1 ? { archived: true } : {}),
      messages: () =>
        readMessages({ ...reading, key, writer, direct: isDirect(row), skipped: chat.skipped }),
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
  have: Set<string>;
  key: string;
  writer: ReturnType<typeof writerIn>;
  direct: boolean;
  skipped: Skipped[];
  gaveUp?: GaveUp;
};

/** One page of rows on a fresh connection; one that can't be read throws `ReadFailed`. */
function page(reading: Reading, sql: string, params: Record<string, string> = {}): Row[] {
  const rows = withDatabase(
    reading.profile,
    DB,
    "hermes",
    (db) => db.prepare(sql).all({ $chat: reading.key, ...params }),
    reading.gaveUp,
  );
  if (!("why" in rows)) return rows;
  throw new ReadFailed(rows.why);
}

/**
 * The ids of the rows Hermes shows, one per display slot or per run of identical rows, in their
 * order, with the group's first id. A copy Hermes writes later joins its group, so the first id
 * names the message on every read; the id of the row shown can change.
 */
function shownRows(reading: Reading, indexed: boolean): string {
  const { have } = reading;
  const shown = shownSql(have, "m");
  const preferred = `${have.has("active") ? "active DESC, " : ""}id DESC`;
  const picked = (sql: string) =>
    `SELECT id, first_id FROM (${sql}) WHERE pick = 1 ORDER BY sort_key`;
  if (indexed) {
    const { originals, join: joined, where } = laterToolCopy(have);
    return `${originals} ${picked(`SELECT id, display_order AS sort_key, MIN(id) OVER slot AS first_id,
              ROW_NUMBER() OVER (slot ORDER BY ${preferred}) AS pick
         FROM messages m ${joined} WHERE m.session_id = $chat AND ${shown}${where}
       WINDOW slot AS (PARTITION BY display_order)`)}`;
  }
  const identity = ["role", "content", "timestamp", "tool_call_id", "tool_calls", "tool_name"];
  return picked(`SELECT id, MIN(id) OVER same AS sort_key, MIN(id) OVER same AS first_id,
              ROW_NUMBER() OVER (same ORDER BY ${preferred}) AS pick
       FROM messages m WHERE m.session_id = $chat AND ${shown}
       WINDOW same AS (PARTITION BY ${identity.filter((name) => have.has(name)).join(", ")})`);
}

/**
 * The chat's messages. A page that fails ends it (`failedRead`): cut short when the database is
 * mid-write or busy, else counted, with what was read kept.
 */
async function* readMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  try {
    yield* readPages(reading);
  } catch (error) {
    if (!(error instanceof ReadFailed)) throw error;
    const where = `${reading.path} (${reading.key})`;
    failedRead(reading.skipped, where, error.why, fromDatabase(error.why));
  }
}

async function* readPages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const { have } = reading;
  const marked = reading.direct ? markSame() : undefined;
  // Hermes orders by display slot only when every row it shows has one (timeline.py).
  let indexed = have.has("display_order") && have.has("display_identity");
  if (indexed) {
    const unslotted = page(
      reading,
      `SELECT 1 FROM messages m WHERE m.session_id = $chat AND ${shownSql(have, "m")}
          AND (m.display_order IS NULL OR m.display_identity IS NULL) LIMIT 1`,
    );
    indexed = unslotted.length === 0;
  }
  const total = page(reading, "SELECT count(*) AS n FROM messages WHERE session_id = $chat");
  // Put in order once, for the chat as it is now; what is written meanwhile comes the next time.
  const shown = page(reading, shownRows(reading, indexed));
  let yielded = 0;
  const gone: unknown[] = [];
  for (let at = 0; at < shown.length; at += PAGE) {
    const part = shown.slice(at, at + PAGE);
    const rows = page(
      reading,
      `SELECT m.id, m.role, CAST(m.content AS BLOB) AS content, m.timestamp, ${reading.columns}
         FROM messages m WHERE m.id IN (SELECT value FROM json_each($ids))
          AND m.session_id = $chat AND ${shownSql(have, "m")}`,
      { $ids: JSON.stringify(part.map(({ id }) => id)) },
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { id, first_id } of part) {
      const row = byId.get(id);
      // Taken back in Hermes since.
      if (row === undefined) {
        gone.push(first_id);
        continue;
      }
      yielded += 1;
      const source = { ...reading.owner, session: reading.key, seq: Number(first_id) };
      const message = toMessage(row, source);
      let writer = row.role === "user" ? reading.writer?.(row) : undefined;
      // One with no words of its own isn't brought over.
      if (writer && marked && message.text.trim() !== "") writer = marked(writer);
      yield { ...message, ...(writer && { writer }) };
    }
  }
  // One taken back that Hermes still shows, by an older copy, is left out: the next import brings it.
  let changed = 0;
  if (gone.length > 0) {
    const still = new Set(page(reading, shownRows(reading, indexed)).map((row) => row.first_id));
    changed = gone.filter((id) => still.has(id)).length;
  }
  const where = `${reading.path} (${reading.key})`;
  const count = Number(total[0]?.n ?? 0) - yielded - changed;
  if (count > 0) reading.skipped.push({ what: messages(count), where, why: HERMES_WHY.notShown });
  if (changed > 0)
    reading.skipped.push({
      what: messages(changed),
      where,
      why: HERMES_WHY.changedWhileRead,
      left: "messagesNotReadYet",
      count: changed,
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
      toolCallId: name(row.tool_call_id),
      ...(toolName === undefined ? {} : { toolName }),
      isError: false,
    };
  }
  return out;
}

/** A string the source wrote, or empty: no other value is turned into text. */
const name = (value: unknown): string => (typeof value === "string" ? value : "");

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
    return { id: name(call.id), name: name(fn.name ?? call.name), arguments: args };
  });
}
