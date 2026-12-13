export const CHAT_HEADER_FADE = 24;

// Leave room for an answer field and its Send button below a floating header.
const MIN_READING_HEIGHT = 128;
const UNMEASURED_HEADER_HEIGHT = 152;

export function compactChatHeader(height: number, expandedHeight: number): boolean {
  const header = expandedHeight || UNMEASURED_HEADER_HEIGHT;
  return height > 0 && height < header + CHAT_HEADER_FADE + MIN_READING_HEIGHT;
}

/** The first point where the transcript is entirely clear of the backdrop. */
export function chatReadingTop(compact: boolean, expandedHeight: number): number {
  return compact || expandedHeight === 0 ? 0 : expandedHeight + CHAT_HEADER_FADE;
}
