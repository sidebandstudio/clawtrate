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

/** Jump to latest's distance above the foot of the transcript. */
export const JUMP_BOTTOM = 10;
/** The least space between the clear reading area's top and Jump to latest. */
export const JUMP_GAP = 8;

/**
 * How much taller the transcript must be for Jump to latest to sit whole below the header and
 * above the composer, or, below zero, how much room it has to spare. The composer's field gives
 * this back (`yieldingFieldHeight`), so a long draft at the largest text sizes never pushes the
 * button under the header or the status bar.
 */
export function jumpShortfall(view: number, readingTop: number, jump: number): number {
  return Math.ceil(readingTop + JUMP_GAP + jump + JUMP_BOTTOM - view);
}
