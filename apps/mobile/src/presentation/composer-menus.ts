// The composer's "/" and "@" menus on iPhone (F-071, F-070): core reads the rows (`slashRows`,
// `mentionRows` through `readComposerMenu`) and the desktop's rules say what opens a menu, which
// rows match and what a choice leaves (`packages/ui/src/menu-rows.ts`). Here is only what the
// phone adds: a row the desktop offers to attach to the task first is left out, since attaching
// and its Undo are the desktop composer's own; the list's height; what VoiceOver hears; and how a
// refused message's chip comes back. Pure, so the unit tests cover it.

import type { MenuRow } from "@clawtrate/core";
import { matches, MAX_SHOWN, sentText, shown, TAG } from "../../../../packages/ui/src/menu-rows.ts";
import { TOUCH } from "../theme/tokens.ts";

export const MENU_PHONE_WORDS = {
  /** The desktop's words where a search finds nothing (`Find.tsx`). */
  noMatches: "No matches",
  tryAgain: "Try again",
} as const;

/** How many rows match, as VoiceOver says it. */
export const countWords = (count: number) =>
  count === 0 ? MENU_PHONE_WORDS.noMatches : `${count} ${count === 1 ? "match" : "matches"}`;

/** The rows a menu shows for what was typed after its trigger. */
export function shownRows(rows: readonly MenuRow[], query: string): MenuRow[] {
  return rows.filter((row) => !row.attach && matches(row, query)).slice(0, MAX_SHOWN);
}

/** What VoiceOver reads for a row: what it shows, its tag, and what it does. */
export const rowLabel = (row: MenuRow) =>
  [shown(row), TAG[row.kind], row.description].filter(Boolean).join(", ");

/** What VoiceOver reads for the chip: its tag and what it shows. */
export const chipLabel = (chip: MenuRow) => `${TAG[chip.kind]}, ${shown(chip)}`;

/** The most of the window's height the list takes, so the field and the chat keep room. */
export const MENU_SHARE = 0.25;

/** The list's tallest: a quarter of the window, never less than a row and a half. */
export function menuMaxHeight(windowHeight: number): number {
  return Math.max(TOUCH.taskRow * 1.5, windowHeight * MENU_SHARE);
}

/**
 * The draft once a refused message comes back to it: its words ahead of anything typed since, as
 * the composer brings words back, and its chip. A chip chosen meanwhile stays with what was typed
 * after it, as its text: one message has one chip, and nothing is lost.
 */
export function returnedDraft(
  now: { text: string; chip: MenuRow | null },
  back: { words: string; chip: MenuRow | null },
): { text: string; chip: MenuRow | null } {
  const later = back.chip && now.chip ? sentText([now.chip], now.text) : now.text;
  return {
    text: later.trim() ? `${back.words}\n${later}` : back.words,
    chip: back.chip ?? now.chip,
  };
}
