// One transcript event as a message: its text, tool calls and result, and the parts left behind.
import type { OpenClawMessage, SourceId } from "./types.ts";

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

export const time = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** The kinds of chat several people write in. */
export const GROUPS: ReadonlySet<unknown> = new Set(["group", "channel"]);

/** OpenClaw's own apps, and its chat in a Terminal, as each names itself. */
const APPS: ReadonlySet<unknown> = new Set([
  "webchat",
  "webchat-ui",
  "openclaw-control-ui",
  "openclaw-browser-copilot",
  "openclaw-tui",
  "openclaw-macos",
  "openclaw-linux",
  "openclaw-ios",
  "openclaw-watchos",
  "openclaw-android",
]);

/** What a message says of who wrote it: `from` where that is sure, and the name it gives. */
export type Said = { from?: "app" | "group"; name?: string };

/**
 * What a transcript's message says of who wrote it, in the fields OpenClaw's
 * src/sessions/user-turn-transcript.metadata.ts writes.
 */
function saidOf(message: Record<string, unknown>): Said {
  const meta = record(message.__openclaw);
  const origin = record(meta.requesterOrigin);
  const transport = record(meta.transport);
  const provenance = record(message.provenance).kind;
  const name = text(meta.senderName) ?? text(meta.senderUsername);
  const through = origin.messageProvider ?? transport.channel;
  const said = name !== undefined && { name };
  // Another chat's or OpenClaw's own.
  if (provenance !== undefined && provenance !== "external_user") return {};
  if (GROUPS.has(origin.chatType)) return { ...said, from: "group" };
  // Through a service: it may be the owner or somebody else, whatever `senderIsOwner` says, which is
  // "no" for the owner too until OpenClaw is told of them there.
  if (through !== undefined && through !== "webchat") return { ...said };
  if (record(meta.senderIdentity).type === "observation") return { ...said };
  // `webchat` is what other programs' requests are kept under too: those name no sender, or
  // themselves. A profile that isn't the owner's is somebody else's, and so may the words be that
  // were suggested or written on a page.
  const clients = Array.isArray(transport.clients) ? transport.clients.map(record) : [];
  const typed =
    origin.messageProvider === "webchat" &&
    (provenance === "external_user" || text(origin.senderId) !== undefined) &&
    clients.every(({ id }) => APPS.has(id)) &&
    (origin.operatorProfileId === undefined || meta.senderIsOwner === true) &&
    meta.suggestedBy === undefined &&
    meta.widgetPrompt !== true;
  return { ...said, ...(typed && { from: "app" as const }) };
}

/** A message as it is read, before `withWriters` says who wrote it. */
export type SaidMessage = OpenClawMessage & { said?: Said };

/** A transcript event as a message, or undefined for an event that is not one (a header, a compaction). */
export function toMessage(
  event: Record<string, unknown>,
  source: SourceId,
  rowTime: number,
): SaidMessage | undefined {
  if (event.type !== "message") return undefined;
  const message = record(event.message);
  const role = message.role;
  if (role !== "user" && role !== "assistant" && role !== "toolResult") return undefined;
  const at = Date.parse(String(event.timestamp)) || time(message.timestamp) || rowTime;
  const out: SaidMessage = { source, role, at, text: "", toolCalls: [], skipped: [] };
  if (typeof event.id === "string" && event.id) out.eventId = event.id;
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
  if (role === "user") out.said = saidOf(message);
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
