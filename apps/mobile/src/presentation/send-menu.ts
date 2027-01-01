// The send menu on iPhone (conversation.md, section 15, "The menu" and "Phone"): the desktop's
// items, in the system's sheet, from the mode word during a run and from a touch and hold on
// Send, and as VoiceOver's actions on both. During a run: "Tell it now", or "Wait for my answer"
// while a question is pending, then "Send when it's done" and "Start as new task", the
// current mode marked; with no run, "Send" and "Start as new task". A new task takes no files
// (core's `createTask` carries none), so with files the sheet leaves it out and says why, in the
// desktop's words. Where it leaves out Tell it now or Send when it's done, it says why too
// (`sendMenuNote`). A Send goes as it was pressed (`sendsAs`): in the run it was pressed in, as the
// composer said it would then, and a Queue chosen for that run, which core is asked for even while
// a question holds the message. Pure, so the unit tests cover it.

import type { Transcript } from "@clawtrate/core";
import {
  composerFor,
  currentRun,
  sendName,
  type ComposerView,
  type SendMode,
} from "../../../../packages/ui/src/live.ts";

/** What an item does: send as that mode, or start a new task with the message. */
export type SendChoice = SendMode | "new-task";
export type SendItem = { choice: SendChoice; label: string; checked: boolean };

export const SEND_MENU_WORDS = {
  title: "How to send",
  /** The mode word's name, as the desktop's: "How to send: Now". */
  modeWord: (word: string) => `How to send: ${word}`,
  newTask: "Start as new task",
  noFiles: "A new task can't take files yet. Send them in this task, or remove them first.",
  noQuotes: "Its quotes belong to this task. Send them here, or remove them first.",
  notStarted: "Couldn't start a new task.",
  /** Its answer didn't come, and core is still checking whether it was made. */
  notSure: "Not sure the new task started.",
  checking: "Clawtrate is still checking. If it wasn't made, your words come back here.",
  started: "Started as a new task",
  cancel: "Cancel",
  /** Why Tell it now isn't offered: the running turn takes no message, or it is stopping. */
  noSteer: (bot: string) =>
    `${bot} can't take a message mid-reply. This one waits until it's done.`,
  stopping: (bot: string) => `${bot} is stopping. This one waits.`,
  /** An engine from before `queue` steers into a turn that takes a message. */
  noQueue: "Update the engine to send a message when it's done.",
  /** This chat's last message is still on its way: the next one goes after it, to wait. */
  behind: "Your last message is still sending. This one goes after it.",
  /** As `behind`, on an engine from before `queue`, which could steer it into that one's turn. */
  stillSending: "Your last message is still sending. Send this one once it has.",
} as const;

/** The widest the mode word's pill is: its word shrinks to fit, so the composer stays one row. */
export const MODE_WORD_MAX = 80;

/**
 * The menu's items, the desktop's (`Composer.tsx`, `menuEntries`); `files`: the draft has some, or
 * quotes, which a new task can't take either.
 * Where only one of steering and waiting can happen (`decided`), only that one is offered.
 */
export function sendMenu(
  view: Pick<ComposerView, "menu" | "mode">,
  files: boolean,
  decided: "steer" | "queue" | null = null,
): SendItem[] {
  const modes: SendItem[] =
    view.menu === "idle"
      ? [{ choice: "send", label: sendName("send"), checked: false }]
      : [
          view.menu === "hold"
            ? { choice: "hold", label: sendName("hold"), checked: true }
            : { choice: "steer", label: sendName("steer"), checked: view.mode === "steer" },
          { choice: "queue", label: sendName("queue"), checked: view.mode === "queue" },
        ];
  const items =
    decided === null
      ? modes
      : modes.filter((item) => item.choice !== (decided === "steer" ? "queue" : "steer"));
  if (files) return items;
  return [...items, { choice: "new-task", label: SEND_MENU_WORDS.newTask, checked: false }];
}

/**
 * Why the sheet leaves out Tell it now or Send when it's done, or null: `decided` as `sendMenu`
 * takes it; `behind`, this chat's last message is still on its way, so this one waits after it.
 */
export function sendMenuNote(
  view: Pick<ComposerView, "menu" | "stopping">,
  decided: "steer" | "queue" | null,
  behind: boolean,
  bot: string,
): string | null {
  if (behind) return SEND_MENU_WORDS.behind;
  if (view.menu === "idle" || decided === null) return null;
  if (decided === "steer") return SEND_MENU_WORDS.noQueue;
  // A question holds the message: Tell it now isn't one of its items.
  if (view.menu === "hold") return null;
  return view.stopping ? SEND_MENU_WORDS.stopping(bot) : SEND_MENU_WORDS.noSteer(bot);
}

/** An item as the sheet shows it: the current mode marked. */
export const sheetLabel = (item: SendItem) => (item.checked ? `✓ ${item.label}` : item.label);

/** A mode chosen from the menu, for the run it was chosen in. */
export type Chosen = { run: string; mode: "steer" | "queue" };
/**
 * A Send as it was pressed: what the composer said it would do, the mode chosen then, and the run
 * it was pressed in, or null.
 */
export type SendAs = { mode: SendMode; chosen: Chosen | null; run: string | null };

/**
 * How a Send pressed `as` goes now, in core's modes: queued when it was pressed to queue, a Queue
 * chosen while a question holds it included; or null when it would now do something else than
 * it was pressed for (a run started or ended, a question came or went), so it is pressed again.
 */
export function sendsAs(
  as: SendAs,
  transcript: Transcript | undefined,
): { mode: "auto" | "queue" } | null {
  const run = currentRun(transcript);
  // Another run is another press, though both would steer. A run gone is the mode's to judge.
  if (run && as.run !== null && run.id !== as.run) return null;
  const chosen = as.chosen && as.chosen.run === run?.id ? as.chosen.mode : null;
  const now = composerFor(transcript, { bot: "", connected: true, chosen }).mode;
  if (now !== as.mode) return null;
  return { mode: now === "queue" || chosen === "queue" ? "queue" : "auto" };
}
