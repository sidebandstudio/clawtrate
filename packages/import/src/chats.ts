// Past chats from a bot's own database: `session_nodes` for the chats, `transcript_events` for
// their messages across every window of the chat (a reset or a compaction starts a new window).
import type { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { WHY } from "./files.ts";
import { openImmutable } from "./database.ts";
import type { OpenClawChat, OpenClawMessage, Skipped, SourceId } from "./types.ts";

const PAGE = 200;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const time = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** The chats in an open agent database; their messages are read later, from `path`. */
export function readChats(
  db: DatabaseSync,
  path: string,
  owner: { home: string; agent: string },
  skipped: Skipped[],
): OpenClawChat[] {
  const chats: OpenClawChat[] = [];
  let nodes: Record<string, unknown>[];
  try {
    nodes = db
      .prepare(
        `SELECT session_key, current_session_id, entry_json, session_started_at, created_at, updated_at,
                label, display_name
           FROM session_nodes ORDER BY coalesce(created_at, session_started_at, updated_at), session_key`,
      )
      .all();
  } catch {
    skipped.push({ what: "chats", where: path, why: WHY.unreadable });
    return chats;
  }
  const windowsOf = db.prepare(
    "SELECT session_id FROM session_windows WHERE session_key = ? ORDER BY created_at, session_id",
  );
  const coldIn = db.prepare(
    "SELECT count(*) AS n FROM transcript_events WHERE session_id = ? AND event_json IS NULL AND event_zstd IS NULL",
  );
  for (const node of nodes) {
    const key = String(node.session_key);
    const windows = windowsOf.all(key).map((row) => String(row.session_id));
    const current = String(node.current_session_id);
    if (!windows.includes(current)) windows.push(current);
    for (const window of windows) {
      const cold = Number(coldIn.get(window)?.n ?? 0);
      if (cold > 0) {
        skipped.push({
          what: `${cold} messages`,
          where: `${path} (${key})`,
          why: "kept in a cold archive",
        });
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
      key,
      ...(title === undefined ? {} : { title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
      messages: () => readMessages(path, windows, owner, chat.skipped),
      skipped: [],
    };
    chats.push(chat);
  }
  return chats;
}

function* readMessages(
  path: string,
  windows: string[],
  owner: { home: string; agent: string },
  skipped: Skipped[],
): Generator<OpenClawMessage> {
  const db = openImmutable(path);
  try {
    const page = db.prepare(
      `SELECT seq, created_at, event_json, event_zstd FROM transcript_events
        WHERE session_id = ? AND seq > ? AND (event_json IS NOT NULL OR event_zstd IS NOT NULL)
        ORDER BY seq LIMIT ${PAGE}`,
    );
    for (const session of windows) {
      let after = Number.MIN_SAFE_INTEGER;
      for (;;) {
        const rows = page.all(session, after);
        for (const row of rows) {
          const seq = Number(row.seq);
          after = seq;
          const source = { ...owner, session, seq };
          let event: Record<string, unknown>;
          try {
            // A compressed row has no `event_json`: its event is in `event_zstd`.
            const json =
              row.event_json === null
                ? zstdDecompressSync(row.event_zstd as Uint8Array).toString("utf8")
                : String(row.event_json);
            event = record(JSON.parse(json));
          } catch {
            skipped.push({
              what: "message",
              where: `${path} (${session} #${seq})`,
              why: WHY.unreadable,
            });
            continue;
          }
          const message = toMessage(event, source, Number(row.created_at));
          if (message) yield message;
        }
        if (rows.length < PAGE) break;
      }
    }
  } finally {
    db.close();
  }
}

/** A transcript event as a message, or undefined for an event that is not one (a header, a compaction). */
export function toMessage(
  event: Record<string, unknown>,
  source: SourceId,
  rowTime: number,
): OpenClawMessage | undefined {
  if (event.type !== "message") return undefined;
  const message = record(event.message);
  const role = message.role;
  if (role !== "user" && role !== "assistant" && role !== "toolResult") return undefined;
  const at = Date.parse(String(event.timestamp)) || time(message.timestamp) || rowTime;
  const out: OpenClawMessage = { source, role, at, text: "", toolCalls: [], skipped: [] };
  const texts: string[] = [];
  const leave = (what: string) => {
    const counted = out.skipped.find((each) => each.what === what);
    if (counted) counted.count += 1;
    else out.skipped.push({ what, count: 1 });
  };
  const blocks =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  for (const block of Array.isArray(blocks) ? blocks.map(record) : []) {
    if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
    else if (block.type === "toolCall") {
      out.toolCalls.push({
        id: String(block.id),
        name: String(block.name),
        arguments: block.arguments ?? {},
      });
    } else if (block.type === "toolResult" && typeof block.content === "string")
      texts.push(block.content);
    else if (block.type === "image" || block.type === "input_image") leave("picture");
    else if (block.type === "thinking") leave("thinking");
    else leave(typeof block.type === "string" ? block.type : "part");
  }
  out.text = texts.join("\n\n");
  if (role === "toolResult") {
    const toolName = text(message.toolName);
    out.toolResult = {
      toolCallId: String(message.toolCallId),
      ...(toolName === undefined ? {} : { toolName }),
      isError: message.isError === true,
    };
  }
  return out;
}
