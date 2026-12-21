// A bot makes a bot with the person (#1444). Asked for a new bot in its own main conversation, a
// bot asks its name and what it is for (the gateway's question cards), then writes a short block
// of its own, `NEW-BOT.md`, with its file tools: a name line and a job line, nothing else.
// Clawtrate takes the request only from that write as a step of the run it is judging, never
// from the file read at any other time, and makes the bot through New bot's create path, with the
// job, only when the person asked for it there (`judgeAsk`, the test a rename is held to) and
// every other rule holds. One bot a run. Undo removes exactly that bot, through the delete, while
// nobody has written to it.
//
// The block is a bot's text: bounded before it is read, parsed strictly, and only ever drawn as
// text. Nothing else is written to the gateway for it, and the file is left as the bot wrote it.

import type { ClawtrateState } from "./types.ts";
/** The lines the Made line keeps here: the latest few, one per run. */
export const MAX_NEW_BOT_LINES = 4;
/** The runs whose request was judged, kept so none is acted on twice: the latest, by gateway. */
export const MAX_JUDGED_RUNS = 64;

/** Why a request made nothing. */
export type NewBotRefusal =
  /**
   * The run wasn't started by the person's own message sent from this app, in the writer's own
   * main conversation: a task, a routine, a helper or another bot's conversation.
   */
  | "not-asked"
  /** Something from outside was read before the request was written. */
  | "outside"
  /** This app's connection hasn't full control of the gateway. */
  | "no-control"
  /** The gateway has no default model to give the new bot. */
  | "no-model"
  /** The gateway's accounts couldn't be read, so its default model isn't known. */
  | "unread"
  /** The gateway refused to make it. */
  | "refused";

/** One line in the Main Bot's conversation: a bot made, or why none was. */
export type NewBotLine = {
  /** The bot that asked, whose main conversation shows the line. */
  botId: string;
  /** The run whose write it was. */
  run: string;
  stamp: { gatewayId: string | null; target: number };
  status: "making" | "made" | "refused" | "undoing" | "undone";
  /** The name asked for, as cleaned. */
  name: string;
  /** The job asked for, as cleaned (`cleanJob`): Open offers to ask the new bot with it. */
  job: string;
  /** The bot made: its id and the gateway's creation record, which Undo is held to. */
  made: string | null;
  createdAt: number | null;
  reason: NewBotRefusal | null;
  /** Words to say after the line: the gateway's refusal, or why Undo didn't go. */
  error: string | null;
  /** Undo is no longer offered: the bot was written to, or it isn't the bot made here. */
  stays: boolean;
  /** After Undo: the bot's files were left where they were (Undo never asks for them to go). */
  filesKept: boolean;
};

/** The line's words, as the conversation shows them. */
export function newBotLineWords(line: NewBotLine): string {
  switch (line.status) {
    case "making":
      return `Making ${line.name}…`;
    case "made":
      return `Made ${line.name}`;
    case "undoing":
      return `Removing ${line.name}…`;
    case "undone":
      return line.filesKept
        ? `${line.name} was removed. Its files were left where they were.`
        : `${line.name} was removed.`;
    default:
      switch (line.reason) {
        case "outside":
          return `No bot was made: it was asked after reading something from outside this conversation.`;
        case "no-control":
          return "No bot was made: this device doesn't have full control of the gateway.";
        case "no-model":
          return "No bot was made: the gateway has no default model to give it.";
        case "unread":
          return "No bot was made: Clawtrate couldn't read the gateway's models. Ask again in a moment.";
        case "refused":
          return `Couldn't make ${line.name}.`;
        default:
          return "No bot was made: only a message you send here can ask for one.";
      }
  }
}

/**
 * Whether anybody has written to a bot, as this device's state shows it: a task besides its main
 * conversation, or a message in its main conversation as last read here.
 */
export function writtenTo(
  state: Pick<ClawtrateState, "tasksByBot" | "transcripts">,
  botId: string,
): boolean {
  const main = `agent:${botId}:main`;
  if ((state.tasksByBot[botId] ?? []).some((task) => task.key !== main)) return true;
  // Any conversation of the bot this device holds, with a message in it or one still being sent.
  return Object.entries(state.transcripts).some(
    ([key, transcript]) =>
      key.startsWith(`agent:${botId}:`) &&
      (transcript.items.length > 0 || transcript.outbox.length > 0),
  );
}

/** Whether a line offers Undo: a bot made, held to its creation record, nobody's written to it. */
export const undoOffered = (
  line: NewBotLine,
  state: Pick<ClawtrateState, "tasksByBot" | "transcripts">,
): boolean =>
  line.status === "made" &&
  line.made !== null &&
  line.createdAt !== null &&
  !line.stays &&
  !writtenTo(state, line.made);
