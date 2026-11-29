// The composer's words and sizes on iPhone (visual-language.md, sections 8 and 12;
// conversation.md, section 15): the desktop's composer as `composerFor` reads a run, with the
// iPhone's placeholder, "Ask <Bot>", and a field that grows to a limit at every text size. Pure,
// so the unit tests cover it.

import type { Transcript } from "@clawtrate/core";
import { composerFor, type ComposerView } from "../../../../packages/ui/src/live.ts";
import { TOUCH } from "../theme/tokens.ts";

export const COMPOSER_WORDS = {
  stopping: "Stopping…",
  /** What VoiceOver says once a message has gone, or what became of it. */
  sent: "Sent",
  queued: "Queued",
  held: "Held until you answer",
  stopSaid: "Stopping",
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
): ComposerView {
  const view = composerFor(transcript, { bot, connected, chosen: null });
  return view.placeholder === `Message ${bot}` ? { ...view, placeholder: `Ask ${bot}` } : view;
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
