// What a task's chat shows of the messages this device sent, until the gateway's history holds
// them (core's outbox), and how a run this device stopped ended. Your message shows at once, in
// the raised fill until the gateway accepts it and in your colour then, with a line under it
// while its delivery needs saying; once history holds it, core takes it out of the outbox as the
// history row comes in, so it shows exactly once. Messages that wait (queued, held, not sent
// after a Stop) come last, where the desktop's shelf is. The words are the desktop's
// (packages/ui/src/LiveTurn.tsx, Composer.tsx's ShelfRow, live.ts). Pure, so the unit tests
// cover it.

import { activeRun, isTerminal, type OutgoingMessage, type Transcript } from "@clawtrate/core";
import {
  couldNotStart,
  endingOf,
  outgoingBubbles,
  shelfMessages,
} from "../../../../packages/ui/src/live.ts";
import type { ChatRow } from "../transcript.ts";

/** A button under a message: its words and core's command for it. */
export type OutgoingAction = {
  label: string;
  command: "retryMessage" | "deleteMessage" | "cancelQueued";
};

export type OutgoingRow = {
  kind: "outgoing";
  id: string;
  text: string;
  /** The gateway accepted it: it takes your colour. */
  accepted: boolean;
  /** The line under it, when its delivery needs saying. */
  caption: string | null;
  /** Why, in the gateway's words, when it said. */
  reason: string | null;
  tone: "danger" | null;
  actions: OutgoingAction[];
};

/** How a run this device stopped ended, as one quiet line. */
export type EndingRow = { kind: "ending"; id: string; text: string };

export type ShownRow = ChatRow | OutgoingRow | EndingRow;

export const OUTBOX_WORDS = {
  reconnect: "Sends when reconnected",
  checking: "No answer from the gateway yet. Checking whether it was sent…",
  unknown: "Not known whether the gateway received it",
  unconfirmed: "The gateway took it, but its history doesn't show it",
  failed: "Failed to send",
  notStarted: "Couldn't start",
  notSent: "Not sent",
  queued: "Queued",
  held: "Held until you answer",
  steer: "Steer",
  steerAsked: "Steer requested",
} as const;

const RESEND: OutgoingAction[] = [
  { label: "Resend", command: "retryMessage" },
  { label: "Delete", command: "deleteMessage" },
];

/** One message of the outbox as the chat draws it. */
export function outgoingRow(message: OutgoingMessage, connected: boolean): OutgoingRow {
  const row: OutgoingRow = {
    kind: "outgoing",
    id: message.id,
    text: message.text,
    accepted: message.status === "sent" || message.status === "unconfirmed",
    caption: null,
    reason: null,
    tone: null,
    actions: [],
  };
  const W = OUTBOX_WORDS;
  if (couldNotStart(message))
    return {
      ...row,
      caption: W.notStarted,
      reason: message.error,
      tone: "danger",
      actions: [{ label: "Try again", command: "retryMessage" }, RESEND[1]!],
    };
  switch (message.status) {
    case "sent":
      // "Steer" only once the gateway's record shows it joined the run.
      return message.mode === "steer"
        ? { ...row, caption: message.steer === "joined" ? W.steer : W.steerAsked }
        : row;
    case "awaiting-access":
    case "sending":
      return connected ? row : { ...row, caption: W.reconnect };
    case "checking":
      return { ...row, caption: W.checking };
    case "unknown":
      return { ...row, caption: W.unknown, actions: RESEND };
    case "unconfirmed":
      return { ...row, caption: W.unconfirmed, actions: RESEND };
    case "failed":
      return { ...row, caption: W.failed, reason: message.error, tone: "danger", actions: RESEND };
    case "not-sent":
      return {
        ...row,
        caption: W.notSent,
        reason: message.error,
        // Its files are gone: Send could only fail.
        actions: [
          ...(message.notSentReason === "files-unavailable"
            ? []
            : [{ label: "Send", command: "retryMessage" } as const]),
          { label: "Remove", command: "deleteMessage" },
        ],
      };
    case "queued":
    case "held":
      return {
        ...row,
        caption: message.status === "held" ? W.held : W.queued,
        actions: [{ label: "Cancel", command: "cancelQueued" }],
      };
    default:
      return row;
  }
}

/**
 * The line for how the task's latest run ended, when this device's Stop decided it: stopped,
 * not confirmed, or finished first. A run stopped from elsewhere says nothing new here.
 */
export function endingRow(transcript: Transcript, bot: string): EndingRow | null {
  const run = transcript.runs.at(-1);
  if (!run || !isTerminal(run.state)) return null;
  const ending = endingOf(run);
  const row = (text: string): EndingRow => ({ kind: "ending", id: `ending:${run.id}`, text });
  if (ending?.kind === "stop-unknown")
    return row("Stop requested. The gateway has not confirmed that the turn stopped.");
  if (ending?.kind === "finished-before-stop")
    return row("Finished before Stop took effect. The turn completed normally.");
  if (ending?.kind !== "stopped" || ending.elsewhere) return null;
  const stopped = ending.after ? `Stopped after ${ending.after}.` : "Stopped.";
  if (ending.timeouts !== null)
    return row(
      `Stopped after ${ending.timeouts} tool calls in a row timed out. The machine ${bot} works on may not be responding. Completed actions are not undone.`,
    );
  if (ending.followUp)
    return row(
      `${stopped} The gateway started this turn on its own after your Stop of the one before, so Clawtrate stopped it too. Completed actions are not undone.`,
    );
  return row(`${stopped} Completed actions are not undone.`);
}

/**
 * The chat's rows with the outbox's messages in place: each message before the reply of the run
 * it started, a steer after the reply it joined, then how a stopped run ended, then what the
 * running line says, and last the messages that wait.
 */
export function withOutgoing(
  rows: readonly ChatRow[],
  transcript: Transcript,
  connected: boolean,
  bot: string,
): ShownRow[] {
  const active = activeRun(transcript);
  const bubbles = outgoingBubbles(transcript);
  const steers = bubbles.filter((m) => m.mode === "steer" && active && m.runId === active.id);
  const row = (message: OutgoingMessage) => outgoingRow(message, connected);
  const running = rows.findIndex((each) => each.kind === "running");
  const end = running < 0 ? rows.length : running;
  const live = rows.findIndex((each) => each.id.startsWith("live:"));
  const reply = live < 0 ? end : live;
  const ending = endingRow(transcript, bot);
  return [
    ...rows.slice(0, reply),
    ...bubbles.filter((message) => !steers.includes(message)).map(row),
    ...rows.slice(reply, end),
    ...steers.map(row),
    ...(ending ? [ending] : []),
    ...rows.slice(end),
    ...shelfMessages(transcript).map(row),
  ];
}
