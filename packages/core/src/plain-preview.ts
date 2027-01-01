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
    .map((line) => line.replace(/^\s*\|?\s*:?-{3,}[\s|:-]*/, ""))
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images
    .replace(/!?\[([^\][]*)(?:\]\([^)\s]*)?…$/, "$1…") // one the engine cut in the middle
    // The tags a chat draws, a raised one left as it is: 10<sup>3</sup> is not 103.
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:mark|kbd|sub|strong|em|b|i|u|s|del)>/gi, "")
    .replace(/[*_~`]+/g, "") // emphasis and code marks
    .replace(/(^|\s)(#{1,6}|>|[-+]|\d+\.)\s+/g, "$1") // headings, quotes, list markers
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
