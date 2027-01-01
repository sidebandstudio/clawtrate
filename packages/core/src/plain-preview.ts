// A list preview as plain text: Markdown, channel wrapping and Clawtrate's marker taken off.

import { stripChannelMetadata } from "./channels.ts";
import { previewWithoutMarker } from "./send-marker.ts";
import { LIST_PREVIEW_MAX_CHARS } from "./update-notice.ts";

/**
 * Gateway previews are the start of the last message, often markdown, and for
 * a channel turn wrapped in what the gateway wrote around it. Reduce them to
 * readable plain text for a two-line list preview.
 */
export function plainPreview(text: string | null): string | null {
  if (!text) return null;
  const plain = stripChannelMetadata(text)
    .split("\n")
    // A rule or table separator row, keeping words an engine preview flattened onto its line.
    // A list's or a quote's mark is one only where a line starts: the engine's preview is one line,
    // and "10 - 3" or "5 > 3" in it is the writer's. Numbers stay: "in 1990. Then" ends with a year.
    .map((line) => line.replace(/^\s*\|?\s*:?-{3,}[\s|:-]*/, "").replace(/^\s*(?:[-+*>]\s+)+/, ""))
    .join(" ")
    .replace(/\|(?:\s*:?-+:?\s*\|)+/g, "|") // a separator row among others
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images
    .replace(/!?\[([^\][]*)(?:\]\([^)\s]*)?…$/, "$1…") // one the engine cut in the middle
    // The tags a chat draws, a raised one left as it is: 10<sup>3</sup> is not 103.
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:mark|kbd|sub|strong|em|b|i|u|s|del)>/gi, "")
    // Emphasis and code marks, but not in "3 * 4", "my_file" or "~20 minutes".
    .replace(/`+|~{2,}/g, "")
    .replace(/~([^\s~](?:[^~]*[^\s~])?)~/g, "$1")
    .replace(/(?<!\d(?=\*\d)|\s(?=\*\s))\*+/g, "")
    .replace(/(^|[^\p{L}\p{M}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, "$1") // headings
    .replace(/\s*\|\s*/g, " · ") // table cells
    .replace(/(\s*·\s*)+/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // A person's message from Clawtrate is listed with the marker the gateway keeps after its words,
  // and cut, as any preview, to 240 characters with "..." (`gatewayPreviewOf`).
  const atLimit =
    text.length >= LIST_PREVIEW_MAX_CHARS - 1 && text.length <= LIST_PREVIEW_MAX_CHARS;
  return previewWithoutMarker(plain, atLimit) || null;
}
