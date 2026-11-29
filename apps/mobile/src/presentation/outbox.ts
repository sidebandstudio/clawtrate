// What a task's chat shows of the messages this device sent, until the gateway's history holds
// them (core's outbox), and how a run this device stopped ended. Your message shows at once, in
// the raised fill until the gateway accepts it and in your colour then, with a line under it
// while its delivery needs saying; once history holds it, core takes it out of the outbox as the
// history row comes in, so it shows exactly once. Messages that wait (queued, held, not sent
// after a Stop) come last, where the desktop's shelf is, with its actions: Queued, Send now (not
// while the run stops or a question is pending) and Cancel; Held, Edit and Cancel; Not sent,
// Send and Remove; Couldn't start, Try again and Delete. A new task's first message shows the
// same way while core creates the task (`creationRow`). VoiceOver hears each message's own state
// as it changes (`spokenState`). Where the connection doesn't write, only the buttons that take
// a message away stay. The words are the desktop's (packages/ui/src/LiveTurn.tsx, Composer.tsx's
// ShelfRow, live.ts). Pure, so the unit tests cover it.

import {
  activeRun,
  isTerminal,
  type OutgoingMessage,
  type SentAttachment,
  type TaskCreation,
  type Transcript,
} from "@clawtrate/core";
import {
  couldNotStart,
  endingOf,
  outgoingBubbles,
  questionPending,
  shelfMessages,
} from "../../../../packages/ui/src/live.ts";
import type { ChatRow } from "../transcript.ts";

/** Core's commands for a message in the outbox. */
export type MessageCommand =
  "retryMessage" | "deleteMessage" | "cancelQueued" | "sendQueuedNow" | "takeBackMessage";

/** The commands that only take a message away: they send nothing, so they need no write. */
const TAKES_AWAY: ReadonlySet<MessageCommand> = new Set(["deleteMessage", "cancelQueued"]);
export const takesAway = (command: MessageCommand) => TAKES_AWAY.has(command);
/** What a new task's first message offers while core creates the task, and once it has. */
export type CreationCommand = "retryCreation" | "dismissCreation" | "openTask" | "showTasks";

/** A button under a message: its words and what it does. */
export type OutgoingAction<C extends string = MessageCommand> = { label: string; command: C };

export type OutgoingRow<C extends string = MessageCommand> = {
  kind: "outgoing";
  id: string;
  text: string;
  /** The gateway accepted it: it takes your colour. */
  accepted: boolean;
  /** Its state in words, as VoiceOver says it: "Sending", "Sent" and the like. */
  status: string;
  /** The line under it, when its delivery needs saying. */
  caption: string | null;
  /** Why, in the gateway's words, when it said; or where a question it waits on is answered. */
  reason: string | null;
  tone: "danger" | null;
  actions: Array<OutgoingAction<C>>;
  /** The files sent with it, in their order: shown under it from this app's copy (F-286). */
  files: readonly SentAttachment[];
};

/** How a run this device stopped ended, as one quiet line. */
export type EndingRow = { kind: "ending"; id: string; text: string };

export type ShownRow = ChatRow | OutgoingRow | EndingRow;

export const OUTBOX_WORDS = {
  sending: "Sending",
  sent: "Sent",
  reconnect: "Sends when reconnected",
  checking: "No answer from the gateway yet. Checking whether it was sent…",
  unknown: "Not known whether the gateway received it",
  unconfirmed: "The gateway took it, but its history doesn't show it",
  failed: "Failed to send",
  notStarted: "Couldn't start",
  notSent: "Not sent",
  queued: "Queued",
  held: "Held until you answer",
  /** Where a question this phone doesn't answer, or an approval, is answered. */
  answerElsewhere: "Answer it in Clawtrate on your computer.",
  /** A question this phone can answer is drawn above (`answersHere`). */
  answerAbove: "Answer the question above.",
  steer: "Steer",
  steerAsked: "Steer requested",
  checkingTask: "No answer from the gateway yet. Checking whether the task was created…",
  unknownTask: "Not known whether the task was created",
  started: "Started as a new task",
} as const;

const RESEND: OutgoingAction[] = [
  { label: "Resend", command: "retryMessage" },
  { label: "Delete", command: "deleteMessage" },
];

/**
 * One message of the outbox as the chat draws it; `writes` false keeps only what takes it away.
 * A held one says where to answer: above, when `answersHere`, else on the computer. A queued one
 * offers Send now only when `sendNow`: not while the run stops or a question is pending.
 */
export function outgoingRow(
  message: OutgoingMessage,
  connected: boolean,
  writes = true,
  answersHere = false,
  sendNow = false,
): OutgoingRow {
  const row = drawnRow(message, connected, answersHere, sendNow);
  const W = OUTBOX_WORDS;
  return {
    ...row,
    status: row.accepted
      ? W.sent
      : message.status === "held"
        ? `${W.held}. ${answersHere ? W.answerAbove : W.answerElsewhere}`
        : (row.caption ?? W.sending),
    actions: writes ? row.actions : row.actions.filter((a) => takesAway(a.command)),
  };
}

function drawnRow(
  message: OutgoingMessage,
  connected: boolean,
  answersHere: boolean,
  sendNow: boolean,
): OutgoingRow {
  const row: OutgoingRow = {
    kind: "outgoing",
    id: message.id,
    text: message.text,
    accepted: message.status === "sent" || message.status === "unconfirmed",
    status: "",
    caption: null,
    reason: null,
    tone: null,
    actions: [],
    files: message.attachments,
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
      return { ...row, caption: connected ? W.sending : W.reconnect };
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
      return {
        ...row,
        caption: W.queued,
        actions: [
          ...(sendNow ? [{ label: "Send now", command: "sendQueuedNow" } as const] : []),
          { label: "Cancel", command: "cancelQueued" },
        ],
      };
    case "held":
      return {
        ...row,
        caption: W.held,
        reason: answersHere ? W.answerAbove : W.answerElsewhere,
        actions: [
          { label: "Edit", command: "takeBackMessage" },
          { label: "Cancel", command: "cancelQueued" },
        ],
      };
    default:
      return row;
  }
}

/**
 * What VoiceOver reads of a message in the outbox: its words and its state, and its caption too
 * when the caption says more than the state does, as "The gateway took it, but its history
 * doesn't show it" under "Sent".
 */
export function outgoingLabel(row: Pick<OutgoingRow<string>, "text" | "status" | "caption">) {
  const more = row.caption !== null && !row.status.includes(row.caption);
  return `${row.text}, ${row.status}${more ? `. ${row.caption}` : ""}`;
}

/**
 * What VoiceOver says next of a message you sent: its state each time it changes, "Sent" once
 * the gateway accepted it or history holds it; null once you took it away or cancelled it. A message gone from
 * the outbox proves nothing until the task's history is loaded from the gateway it was written
 * for (`historyRead`): until then, nothing new is said.
 */
export function spokenState(
  message: OutgoingMessage | undefined,
  connected: boolean,
  said: string | null,
  historyRead: boolean,
  answersHere = false,
): string | null {
  // Cancelled: it was never sent, and nothing more is said of it.
  if (message?.status === "cancelled") return null;
  if (message) return outgoingRow(message, connected, true, answersHere).status;
  const W = OUTBOX_WORDS;
  const onItsWay = said === W.sending || said === W.reconnect || said === W.checking;
  if (onItsWay && !historyRead) return said;
  // Gone on its way: history holds it. Gone otherwise: removed or cancelled.
  return onItsWay ? W.sent : null;
}

/**
 * A new task's first message while core creates the task (`TaskCreation`): on its way, being
 * checked, refused (Send again under the same key, where the connection writes, or Dismiss), not
 * known (core's warning about a second task, the task list, or Dismiss), or created later than
 * its answer (Open).
 */
export function creationRow(
  creation: TaskCreation,
  connected: boolean,
  writes: boolean,
): OutgoingRow<CreationCommand> {
  const W = OUTBOX_WORDS;
  const said = (status: string, more: Partial<OutgoingRow<CreationCommand>> = {}) => ({
    kind: "outgoing" as const,
    id: creation.id,
    text: creation.text,
    accepted: false,
    status,
    caption: status,
    reason: null,
    tone: null,
    actions: [],
    // A new task's first message takes no files.
    files: [],
    ...more,
  });
  const dismiss = { label: "Dismiss", command: "dismissCreation" } as const;
  switch (creation.status) {
    case "creating":
      return said(connected ? W.sending : W.reconnect);
    case "checking":
      return said(W.checkingTask);
    case "failed":
      return said(W.notStarted, {
        reason: creation.error,
        tone: "danger",
        actions: [
          ...(writes ? [{ label: "Send again", command: "retryCreation" } as const] : []),
          dismiss,
        ],
      });
    case "unknown":
      return said(W.unknownTask, {
        reason: creation.error,
        actions: [{ label: "Show tasks", command: "showTasks" }, dismiss],
      });
    case "created":
      return said(W.started, {
        accepted: true,
        actions: [{ label: "Open", command: "openTask" }, dismiss],
      });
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
 * it started, a steer right after the reply it joined (the running run's after the rest), then
 * how a stopped run ended, then what the running line says, and last the messages that wait. A
 * reply is drawn live while its run goes on and after it ends until history holds it
 * (`chatRows`): its messages keep their places.
 */
export function withOutgoing(
  rows: readonly ChatRow[],
  transcript: Transcript,
  connected: boolean,
  bot: string,
  writes = true,
  answersHere = false,
): ShownRow[] {
  const active = activeRun(transcript);
  const bubbles = outgoingBubbles(transcript);
  // Where each run's reply is drawn live, by the run.
  const live = new Map<string | null, number>();
  rows.forEach((each, at) => {
    if (each.id.startsWith("live:")) live.set(each.id.slice("live:".length), at);
  });
  const steers = bubbles.filter(
    (m) => m.mode === "steer" && ((active && m.runId === active.id) || live.has(m.runId)),
  );
  const row = (message: OutgoingMessage) => outgoingRow(message, connected, writes, answersHere);
  const running = rows.findIndex((each) => each.kind === "running");
  const end = running < 0 ? rows.length : running;
  const reply = (active ? live.get(active.id) : undefined) ?? end;
  const put = (map: Map<number, OutgoingRow[]>, at: number, message: OutgoingMessage) =>
    map.set(at, [...(map.get(at) ?? []), row(message)]);
  // Each message before the reply of the run it started, else before the running run's reply.
  const before = new Map<number, OutgoingRow[]>();
  // An ended run's steer right after its own reply, before a later run's messages; the running
  // run's after everything, beside the line that says what it does.
  const after = new Map<number, OutgoingRow[]>();
  const last: OutgoingRow[] = [];
  for (const message of bubbles) {
    if (!steers.includes(message)) put(before, live.get(message.runId) ?? reply, message);
    else {
      const at = message.runId === active?.id ? undefined : live.get(message.runId);
      if (at === undefined || at >= end) last.push(row(message));
      else put(after, at, message);
    }
  }
  const ending = endingRow(transcript, bot);
  // Send now steers into the run, so not while it stops or a question holds every message.
  const sendNow = active?.state !== "stopping" && !questionPending(transcript, active);
  return [
    ...rows
      .slice(0, end)
      .flatMap((each, at) => [...(before.get(at) ?? []), each, ...(after.get(at) ?? [])]),
    ...(before.get(end) ?? []),
    ...last,
    ...(ending ? [ending] : []),
    ...rows.slice(end),
    ...shelfMessages(transcript).map((message) =>
      outgoingRow(message, connected, writes, answersHere, sendNow),
    ),
  ];
}
