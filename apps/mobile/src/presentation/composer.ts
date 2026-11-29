// The composer's words and sizes on iPhone (visual-language.md, sections 8 and 12;
// conversation.md, section 15): the desktop's composer as `composerFor` reads a run, with the
// iPhone's placeholder, "Ask <Bot>", and a field that grows to a limit at every text size. Where
// the desktop says "Answer above", the phone says so too when it draws a question it can answer
// there (`answersHere`); otherwise, an approval or a question it can't answer, it says to answer
// on the computer. Pure, so the unit tests cover it.

import { MAX_ERROR_JSON_CHARS, type Transcript } from "@clawtrate/core";
import { composerFor, type ComposerView } from "../../../../packages/ui/src/live.ts";
import { TOUCH } from "../theme/tokens.ts";

export const COMPOSER_WORDS = {
  stopping: "Stopping…",
  stopSaid: "Stopping",
  /** Under words sent before iOS ended the app, not known to have gone. */
  returned: "This may already have been sent. Look before you send it again.",
  notSent: "Couldn't send this message.",
  notStarted: "Couldn't start this task.",
  stopNow: "Couldn't ask for Stop.",
  stopNowWhy: "The current turn isn't available to stop here.",
  newTask: "New task",
  /** The title a new task has until the gateway's list names it. */
  newTaskTitle: "New task",
} as const;

/** What a new task's empty chat says, as the design's "A new task with no messages". */
export function newTaskBody(bot: string): string {
  return `Say what you need, and ${bot} will take it from there.`;
}

/** The composer during a run, with the iPhone's placeholder. */
export function composerView(
  transcript: Transcript | undefined,
  bot: string,
  connected: boolean,
  answersHere = false,
): ComposerView {
  const view = composerFor(transcript, { bot, connected, chosen: null });
  if (view.placeholder === `Message ${bot}`) return { ...view, placeholder: `Ask ${bot}` };
  if (view.placeholder === `Answer above, or message ${bot}`)
    return {
      ...view,
      placeholder: answersHere
        ? `Answer above, or ask ${bot}`
        : `Answer on your computer, or ask ${bot}`,
    };
  return view;
}

/**
 * Why core refused, cut as core cuts an outbox message's reason (`MAX_ERROR_JSON_CHARS` of JSON
 * text, never inside a character), so a refusal says as much as a failed message does.
 */
export function refusalWords(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  let length = 2;
  let end = 0;
  for (const character of text) {
    length += JSON.stringify(character).length - 2;
    if (length > MAX_ERROR_JSON_CHARS) return text.slice(0, end);
    end += character.length;
  }
  return text;
}

/** Lines the field grows to before it scrolls. */
export const FIELD_LINES = 6;
/** The most of the window's height the field takes, so the conversation keeps room. */
export const FIELD_SHARE = 0.3;

/** The field's tallest: six lines, at most 30% of the window, never less than one line. */
export function fieldMaxHeight(fontScale: number, windowHeight: number): number {
  const line = Math.round(TOUCH.bodyText * 1.4) * fontScale;
  return Math.max(line, Math.min(line * FIELD_LINES, windowHeight * FIELD_SHARE));
}
