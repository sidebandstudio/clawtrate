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
