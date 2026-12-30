// The composer's words and sizes on iPhone (visual-language.md, sections 8 and 12;
// conversation.md, section 15): the desktop's composer as `composerFor` reads a run, with the
// iPhone's placeholder, "Ask <Bot>", and a field that grows to a limit at every text size. Where
// the desktop says "Answer above", the phone says so too when it draws a question it can answer
// there (`answersHere`); otherwise, an approval or a question it can't answer, it says to answer
// on the computer. Send, Resend and Send again go only to the gateway the screen was opened on,
// once its list comes from it (`sendWait`). Pure, so the unit tests cover it.

import {
  gatewayStamp,
  MAX_ERROR_JSON_CHARS,
  sameStamp,
  takenBackSend,
  unsureSend,
  type ClawtrateState,
  type ConnectionState,
  type GatewayStamp,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { engineMachine } from "../../../../packages/ui/src/format.ts";
import { othersChatWords } from "../../../../packages/ui/src/others-chat-words.ts";
import {
  composerFor,
  type ComposerView,
  type EngineConnection,
} from "../../../../packages/ui/src/live.ts";
import { onlyLink } from "../../../../packages/ui/src/pasted-links.ts";
import { TOUCH } from "../theme/tokens.ts";

export const COMPOSER_WORDS = {
  newAppStart: "Make me an app: ",
  stopping: "Stopping…",
  /** Under words sent before iOS ended the app, not known to have gone. */
  returned: "This may already have been sent. Look before you send it again.",
  notSent: "Couldn't send this message.",
  notStarted: "Couldn't start this task.",
  /** Over a send that came back, though its task may hold it (`unsureSend`). */
  unsure: "Couldn't confirm this message.",
  /** Over a send the person took back while it waited for the connection (`takenBackSend`). */
  takenBack: "Message taken back.",
  /** Under a message that came back and was set aside for an answer (`Drafts.setAside`, #5923). */
  afterAnswer: "It comes back to the box after your answer.",
  /** In front of `afterAnswer`, under one that came back unconfirmed (`unsureSend`). */
  mayHaveArrived: "It may have arrived.",
  stopNow: "Couldn't ask for Stop.",
  stopNowWhy: "The current turn isn't available to stop here.",
  /** A Send pressed while it waits (`sendWait`): the words stay. */
  waiting: "Waiting for the gateway. Your words stay here.",
  naming: "Waiting for the gateway to say who it is. Your words stay here.",
  elsewhere: "This chat is from another gateway. Go back and open the task again to send there.",
  /** What Send does changed between the press and the send: nothing went. */
  changed: "What Send does changed after you pressed it. Your words stay here. Press Send again.",
  retry: "Retry",
  newTask: "New task",
  /** The one line a long draft is tucked into, and its two controls for VoiceOver. */
  draft: "Draft",
  tuck: "Tuck draft away",
  untuck: "Opens it where you left off",
  /** The title a new task has until the gateway's list names it. */
  newTaskTitle: "New task",
  /**
   * In New task's composer's place, with a team, for a bot that takes no message of a Member's
   * (`Bot.cantChat`): the engine's refusal of their send (`CANT_ASK_REFUSED` in
   * packages/engine/src/devices/roles.ts).
   */
  cantChat:
    "This bot can't ask before it makes changes, so only Managers and the owner can use it.",
} as const;

/**
 * What a chat lets this person write on an engine several people share: nothing in someone else's
 * (`Task.cantWrite`), so no message box, Reply, Add to Chat, nor Try again, Edit, Cancel or Tell it
 * now, and in its place whose it is with New chat. A device nobody marked yet (`onlyReads`) writes
 * nowhere and reacts to nothing, and says how to mark it: by `marks`, its own row in Settings,
 * which can show its code. On an engine one person uses, every chat writes and nothing stands there.
 */
export function chatHere(
  task: Pick<Task, "cantWrite" | "whose">,
  connection: Pick<ConnectionState, "onlyReads" | "computer">,
  marks: boolean,
): {
  writes: boolean;
  reacts: boolean;
  bar: { words: string; newChat: boolean; mark: boolean } | null;
} {
  const reacts = connection.onlyReads !== true;
  if (task.cantWrite !== true && reacts) return { writes: true, reacts, bar: null };
  const nobodys = task.whose === undefined;
  const mark = nobodys && marks;
  return {
    writes: false,
    reacts,
    bar: { words: othersChatWords(task.whose, connection, mark), newChat: !nobodys, mark },
  };
}

/** What a new task's empty chat says, as the design's "A new task with no messages". */
export function newTaskBody(bot: string): string {
  return `Your first message starts a new task with ${bot}.`;
}

/**
 * The composer during a run, with the iPhone's placeholder; `chosen`, the mode the menu set.
 * `holding`: Send waits for the connection, and nothing typed meanwhile goes on its own.
 */
export function composerView(
  transcript: Transcript | undefined,
  bot: string,
  connected: boolean,
  answersHere = false,
  chosen: "steer" | "queue" | null = null,
  holding = false,
): ComposerView {
  const view = composerFor(transcript, { bot, connected, chosen, holding });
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
 * Why Send waits, or null when it goes: only to the gateway the screen was opened on (`opened`),
 * once the list it shows came from that gateway. "elsewhere": another gateway is named now;
 * "naming": connected, and the gateway hasn't said who it is (Retry asks again); "waiting":
 * anything else, such as the list still on its way.
 */
export type SendWait = "waiting" | "naming" | "elsewhere";

export function sendWait(
  opened: GatewayStamp,
  state: Pick<ClawtrateState, "connection" | "discovery">,
): SendWait | null {
  const now = gatewayStamp(state.connection);
  if (sameStamp(opened, now) && sameStamp(state.discovery.tasksRead, now)) return null;
  if (elsewhere(opened, now)) return "elsewhere";
  return state.connection.status === "connected" && now.gatewayId === null ? "naming" : "waiting";
}

/** What a waiting Send says (`sendWait`): on the engine, its machine's name. */
export function waitWords(wait: SendWait, connection: EngineConnection): string {
  const on = engineMachine(connection);
  if (on === undefined) return COMPOSER_WORDS[wait];
  return wait === "elsewhere"
    ? "This chat is from another computer. Go back and open the task again to send there."
    : `Waiting for ${on}. Your words stay here.`;
}

/** Whether another gateway is named now than `opened`; one still saying who it is isn't another. */
export function elsewhere(opened: GatewayStamp, now: GatewayStamp): boolean {
  return (
    opened.target !== now.target ||
    (opened.gatewayId !== null && now.gatewayId !== null && opened.gatewayId !== now.gatewayId)
  );
}

/** The title over a send that came back to the field: `otherwise` when the engine refused it. */
export const backTitle = (error: unknown, otherwise: string) =>
  unsureSend(error)
    ? COMPOSER_WORDS.unsure
    : takenBackSend(error)
      ? COMPOSER_WORDS.takenBack
      : otherwise;

/**
 * Why core refused, with every credential this host holds scrubbed out first (`redact`), then cut
 * as core cuts an outbox message's reason (`MAX_ERROR_JSON_CHARS` of JSON text, never inside a
 * character), so a refusal says as much as a failed message does and no cut leaves part of one.
 */
export function refusalWords(error: unknown, redact: (text: string) => string): string {
  const text = redact(error instanceof Error ? error.message : String(error));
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

/** The field scrolls after its visible lines, or after taking 30% of the window. */
export function fieldMaxHeight(
  fontScale: number,
  windowHeight: number,
  lines = FIELD_LINES,
): number {
  const line = Math.round(TOUCH.bodyText * 1.4) * fontScale;
  return Math.max(line, Math.min(line * lines, windowHeight * FIELD_SHARE));
}

/**
 * The field's most height while the chat needs room back from it (`jumpShortfall`): what it is now
 * less the shortfall, or more by the room to spare, within its own most and one line.
 */
export function yieldingFieldHeight(
  most: number,
  oneLine: number,
  field: number,
  shortfall: number | undefined,
): number {
  if (shortfall === undefined || field === 0) return most;
  return Math.min(most, Math.max(Math.min(oneLine, most), field - shortfall));
}

/** Lines a draft has before it can be tucked away: a shorter one hides little of the chat. */
const TUCK_LINES = 3;

/** Whether words this tall, without the field's padding, cover enough of the chat to tuck away. */
export function tuckable(textHeight: number, fontScale: number): boolean {
  // Between two lines and three of the face's own line height, 1.2.
  return textHeight > (TUCK_LINES - 0.5) * TOUCH.bodyText * 1.2 * fontScale;
}

type Range = { start: number; end: number };

// The field reports text pastes as edits. Prefer the selection to a diff when the pasted
// link shares letters with what it replaces. A missing selection can still prove an insertion.
export function pastedChat(before: string, next: string, selection: Range | null) {
  const growth = next.length - before.length;
  let { start, end } = selection ?? { start: 0, end: 0 };
  if (growth + end - start < 2) return null;
  if (
    end > before.length ||
    !next.startsWith(before.slice(0, start)) ||
    !next.endsWith(before.slice(end))
  ) {
    if (growth < 2) return null;
    start = 0;
    while (start < before.length && before[start] === next[start]) start++;
    end = start;
    if (!next.endsWith(before.slice(end))) return null;
  }
  const link = onlyLink(next.slice(start, end + growth));
  return link && { link, start, text: before.slice(0, start) + before.slice(end) };
}

/**
 * Where a tucked draft opens again: on the words that were selected, else on the blank ("___")
 * nearest the caret, which the chat was read to fill in, else at the caret.
 */
export function draftPlace(text: string, selection: Range | null): Range {
  const start = Math.min(selection?.start ?? text.length, text.length);
  const end = Math.min(selection?.end ?? text.length, text.length);
  if (start !== end) return { start, end };
  const away = (blank: Range) => Math.max(blank.start - start, start - blank.end, 0);
  return [...text.matchAll(/_{3,}/g)]
    .map(({ index, 0: blank }) => ({ start: index, end: index + blank.length }))
    .reduce<Range>(
      (near, blank) => (near.start === near.end || away(blank) < away(near) ? blank : near),
      { start, end },
    );
}

/** The tucked draft's line: its words from a little before `at`, whose end the row cuts. */
export function draftExcerpt(text: string, at: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const before = text.slice(0, at).replace(/\s+/g, " ").trimStart().length;
  // Near the draft's end, more of what comes before fills the row.
  const from = Math.min(before - 20, line.length - 40);
  if (from <= 0) return line;
  const space = line.indexOf(" ", from);
  // Words with no space near are cut there, never inside a character.
  const start = space >= 0 && space < before ? space + 1 : from;
  return `…${line.slice(start).replace(/^[\uDC00-\uDFFF]/, "")}`;
}
