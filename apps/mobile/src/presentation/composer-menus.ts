// The composer's "/" and "@" menus on iPhone (F-071, F-070): core reads the rows (`slashRows`,
// `mentionRows` through `readComposerMenu`) and the desktop's rules say what opens a menu, which
// rows match and what a choice leaves (`packages/ui/src/menu-rows.ts`). Here is only what the
// phone adds: a bot's name too long to insert whole is left out, and credentials held on this
// device are scrubbed before matching or counting rows. It also sets the list height and what VoiceOver
// hears. Pure, so the unit tests cover it.

import { MAX_INSERT_CHARS, type MenuRow } from "@clawtrate/core";
import {
  chipTag,
  matches,
  MAX_SHOWN,
  OWN_MARK,
  shown,
  TAG,
} from "../../../../packages/ui/src/menu-rows.ts";
import { TOUCH } from "../theme/tokens.ts";
import { scrubText } from "./action-details.ts";

export const MENU_PHONE_WORDS = {
  /** The desktop's words where a search finds nothing (`Find.tsx`). */
  noMatches: "No matches",
  tryAgain: "Try again",
} as const;

/** How many rows match, as VoiceOver says it. */
export const countWords = (count: number) =>
  count === 0 ? MENU_PHONE_WORDS.noMatches : `${count} ${count === 1 ? "match" : "matches"}`;

/**
 * A row or chip as the phone shows it: what it shows and what it inserts scrubbed of any
 * credential this device holds (`scrubText`), for the screen, VoiceOver and what is kept.
 */
export function scrubbedRow(row: MenuRow, redact: (text: string) => string): MenuRow {
  const scrub = (text: string) => scrubText(text, redact);
  return {
    ...row,
    name: scrub(row.name),
    description: row.description === null ? null : scrub(row.description),
    insert: scrub(row.insert),
  };
}

/**
 * The rows a menu shows for what was typed after its trigger, scrubbed before they are matched
 * and counted; a row whose inserted text carries a credential is left out, and so is a bot whose
 * name is too long to insert whole, as core leaves out such a routine.
 */
export function shownRows(
  rows: readonly MenuRow[],
  query: string,
  redact: (text: string) => string,
): MenuRow[] {
  return rows
    .flatMap((row) => {
      const clean = scrubbedRow(row, redact);
      // A task row supplies a key. Its Markdown is never inserted into the field.
      const whole = row.kind === "thread" || row.insert.length <= MAX_INSERT_CHARS;
      const safeAttach =
        !row.attach ||
        [row.attach.skillId, row.attach.revision].every(
          (value) => scrubText(value, redact) === value,
        );
      return clean.insert === row.insert && safeAttach && whole ? [clean] : [];
    })
    .filter((row) => matches(row, query))
    .slice(0, MAX_SHOWN);
}

/**
 * The grey detail at a row's end, as the desktop's `MenuRowTag` draws it: a gateway's row its tag;
 * on the engine, a skill of the bot's own "<Bot>'s own" (`bot` its name, which is cut before the
 * mark is), and an agent's skill or command none.
 */
export function rowTag(row: MenuRow, bot: string): { bot: string | null; words: string } | null {
  if (row.source === undefined) return { bot: null, words: TAG[row.kind] };
  if (row.source === "agent") return null;
  return { bot, words: OWN_MARK };
}

/** What VoiceOver reads for a row: what it shows, its tag, and what it does. */
export function rowLabel(row: MenuRow, bot: string) {
  const tag = rowTag(row, bot);
  return [shown(row), tag && (tag.bot ?? "") + tag.words, row.description]
    .filter(Boolean)
    .join(", ");
}

/** What VoiceOver reads for the chip: its tag, "Skill" for any skill on the engine, and what it shows. */
export const chipLabel = (chip: MenuRow, engine: boolean) =>
  `${chipTag(chip.kind, engine)}, ${shown(chip)}`;

/** The most of the window's height the list takes, so the field and the chat keep room. */
export const MENU_SHARE = 0.25;

/**
 * The list's tallest: a quarter of the window, and no more than half the room the keyboard, the
 * reply bar and the attached files leave (`taken`), never less than a row and a half.
 */
export function menuMaxHeight(windowHeight: number, taken = 0): number {
  const room = Math.max(0, windowHeight - taken) / 2;
  return Math.max(TOUCH.taskRow * 1.5, Math.min(windowHeight * MENU_SHARE, room));
}
