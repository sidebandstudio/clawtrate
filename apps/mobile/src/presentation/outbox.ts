// What a task's chat shows of the messages this device sent, until the gateway's history holds
// them (core's outbox), and how each run the engine holds ended (`endings.ts`). Your message
// shows at once, in the raised fill until the gateway accepts it and in your colour then, with a
// line under it while its delivery needs saying; once history holds it, core takes it out of the
// outbox as the history row comes in, so it shows exactly once. Messages that wait (queued, held,
// not sent after a Stop) come last, where the desktop's shelf is, with its actions. One the engine
// client holds for the connection says Sends when reconnected, with Take back; one on its way
// says Sending again… after a reconnect, Still sending… with Take back once `STILL_SENDING_MS`
// pass unanswered, and Taking it back…, with nothing to press, while Take back asks. Sends when
// it's done, Edit on the engine, Tell it now (not while the run stops or a question is pending, nor on the engine while
// the running turn takes no message) and Cancel; Held, Edit and Cancel; Not
// sent, Send or Send again and Remove; one whose subscription or computer the bot left asks whether
// to go with what the bot runs on now (Send); Couldn't start, Try again and Delete. With a team, a waiting
// message the engine says isn't this person's to change (`cantChange`) offers none of these, and
// someone else's is named over the first of theirs in a row (`withTeam`). A new task's first
// message shows the same way while core creates the task (`creationRow`). VoiceOver hears each
// message's own state
// as it changes (`spokenState`). Where the connection doesn't write, only the buttons that take
// a message away stay. The words are the desktop's (packages/ui/src/LiveTurn.tsx, Composer.tsx's
// ShelfRow, live.ts). Pure, so the unit tests cover it.

import {
  activeRun,
  STOPPED_BEFORE_IT_REACHED,
  type Bot,
  type ChatServiceName,
  type ClawtrateState,
  type MeantFor,
  type OutgoingMessage,
  type PersonShown,
  type Run,
  type SentAttachment,
  type TaskCreation,
  type Transcript,
  type WorkMachine,
} from "@clawtrate/core";
import {
  couldNotStart,
  heldByEngine,
  ON_ITS_WAY_WORDS,
  outgoingBubbles,
  pausedOnTeam,
  questionPending,
  queuedWords,
  sendName,
  shelfMessages,
  steersOutside,
} from "../../../../packages/ui/src/live.ts";
import { atStart } from "../../../../packages/ui/src/format.ts";
import {
  askedWhere,
  botOfChat,
  waitingComputer,
} from "../../../../packages/ui/src/bots/works-on-words.ts";
import { takesChats, writtenBy } from "../../../../packages/ui/src/whose.ts";
import type { ChatRow } from "../transcript.ts";
import { endPlaces, endingRows, withoutSendAgain } from "./endings.ts";
import { createKept } from "./kept.ts";
import type { ChatShownRow } from "./questions.ts";

/** Core's commands for a message in the outbox. */
export type MessageCommand =
  | "retryMessage"
  | "deleteMessage"
  | "cancelQueued"
  | "sendQueuedNow"
  | "sendQueuedWith"
  | "takeBackMessage";

/** The commands that only take a message away: they send nothing, so they need no write. */
const TAKES_AWAY: ReadonlySet<MessageCommand> = new Set(["deleteMessage", "cancelQueued"]);
export const takesAway = (command: MessageCommand) => TAKES_AWAY.has(command);
/** What a new task's first message offers while core creates the task, and once it has. */
export type CreationCommand = "retryCreation" | "dismissCreation" | "openTask" | "showTasks";

/** A button under a message: its words and what it does. */
export type OutgoingAction<C extends string = MessageCommand> = {
  label: string;
  command: C;
  /** What `sendQueuedWith` sends it with, as its line names it. */
  to?: SendTo;
};
export type SendTo = NonNullable<ReturnType<typeof askedWhere>["send"]>;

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
  /** With a team, who sent it (`OutgoingMessage.from`). */
  from?: PersonShown;
  /** The service it came through (`OutgoingMessage.via`). */
  via?: ChatServiceName;
  /** Someone else's name over the first of their messages in a row, or its account (`withTeam`). */
  named?: string;
};

export type ShownRow = ChatRow | OutgoingRow;

export const OUTBOX_WORDS = {
  ...ON_ITS_WAY_WORDS,
  sending: "Sending",
  sent: "Sent",
  reconnect: "Sends when reconnected",
  checking: "No answer from the gateway yet. Checking whether it was sent…",
  unknown: "Not known whether the gateway received it",
  unconfirmed: "The gateway took it, but its history doesn't show it",
  failed: "Failed to send",
  notStarted: "Couldn't start",
  notSent: "Not sent",
  queued: queuedWords(false),
  held: "Held until you answer",
  /** Where a question this phone doesn't answer, or an approval, is answered. */
  answerElsewhere: "Answer it in Clawtrate on your computer.",
  /** A question this phone can answer is drawn above (`answersHere`). */
  answerAbove: "Answer the question above.",
  steerAsked: "Telling it now…",
  checkingTask: "No answer from the gateway yet. Checking whether the task was created…",
  unknownTask: "Not known whether the task was created",
  started: "Started as a new task",
} as const;

/** The outbox's words on the engine (`on`, its machine), where they named the gateway. */
export const outboxWords = (on?: string) =>
  on === undefined
    ? OUTBOX_WORDS
    : {
        ...OUTBOX_WORDS,
        checking: `No answer from ${on} yet. Checking whether it was sent…`,
        unknown: `Not known whether ${on} received it`,
        unconfirmed: `${atStart(on)} took it, but the chat doesn't show it`,
        checkingTask: `No answer from ${on} yet. Checking whether the task was made…`,
      };

/** What holds a chat's waiting messages on the engine, as the Mac's shelf reads it. */
export type Holds = {
  /** What one that can't run on what it was sent for asks. */
  asks: (meant: MeantFor) => ReturnType<typeof askedWhere>;
  /** The line of a bot that is paused on the chat's team. */
  paused: string | null;
  runsHeld: boolean;
  /** Those the chat's run can't be told (`Task.waitingApart`). */
  apart: readonly string[];
};

export function holdsOf(
  state: Pick<
    ClawtrateState,
    "bots" | "accounts" | "workMachines" | "connection" | "tasksByBot" | "runsHeld"
  >,
  taskKey: string,
): Holds {
  const bot = botOfChat(state, taskKey);
  const task = bot && state.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
  return {
    asks: (meant) => askedWhere(meant, bot, state.accounts, state.workMachines, state.connection),
    paused: bot && task?.teamHeld ? pausedOnTeam(bot.name) : null,
    runsHeld: state.runsHeld === true,
    apart: task?.waitingApart ?? [],
  };
}

/** Back to the composer it came from, by the engine client, whatever became of the connection. */
const TAKE_BACK: OutgoingAction = { label: "Take back", command: "cancelQueued" };

const RESEND: OutgoingAction[] = [
  { label: "Resend", command: "retryMessage" },
  { label: "Delete", command: "deleteMessage" },
];

/**
 * One message of the outbox as the chat draws it; `writes` false keeps only what takes it away.
 * A held one says where to answer: above, when `answersHere`, else on the computer. A queued one
 * offers Tell it now only when `sendNow`: not while the run stops or a question is pending; on the
 * engine (`on`), Edit too, when it has no files and replies to no message.
 */
export function outgoingRow(
  message: OutgoingMessage,
  connected: boolean,
  writes = true,
  answersHere = false,
  sendNow = false,
  /** On the engine, its machine's name. */
  on?: string,
  machines?: readonly WorkMachine[],
  /** It has gone `STILL_SENDING_MS` with nothing said of it (`goesUnsaid`). */
  still = false,
  holds?: Holds,
): OutgoingRow {
  const row = drawnRow(message, connected, answersHere, sendNow, on, machines, still, holds);
  const W = OUTBOX_WORDS;
  return {
    ...row,
    status: row.accepted
      ? W.sent
      : message.status === "held"
        ? `${W.held}. ${answersHere ? W.answerAbove : W.answerElsewhere}`
        : (row.caption ?? W.sending),
    // On its way, the engine has never seen its id: Edit and Cancel would fail. One still waiting
    // here behind the last one (`queued`), and Take back, are the engine client's to act on.
    actions:
      message.onItsWay && message.status !== "queued"
        ? row.actions.filter((action) => action === TAKE_BACK)
        : writes
          ? row.actions
          : row.actions.filter((a) => takesAway(a.command)),
  };
}

function drawnRow(
  message: OutgoingMessage,
  connected: boolean,
  answersHere: boolean,
  sendNow: boolean,
  on: string | undefined,
  machines: readonly WorkMachine[] | undefined,
  still: boolean,
  holds: Holds | undefined,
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
    ...(message.from ? { from: message.from } : {}),
    ...(message.via ? { via: message.via } : {}),
  };
  const W = outboxWords(on);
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
      // Until the gateway's record shows it joined the run; once it did, it is the person's message
      // like any other, with no caption.
      return message.mode === "steer" && message.steer !== "joined"
        ? { ...row, caption: W.steerAsked }
        : row;
    case "awaiting-access":
    case "sending":
      // Only one that waits for the connection: one the engine never answered is not sent again.
      if (message.unanswered) return row;
      if (message.takingBack) return { ...row, caption: W.takingBack };
      if (!connected || message.carried === "waiting")
        return {
          ...row,
          caption: W.reconnect,
          actions: message.onItsWay && message.status === "sending" ? [TAKE_BACK] : [],
        };
      if (message.carried === "again") return { ...row, caption: W.again };
      return still
        ? { ...row, caption: W.still, actions: [TAKE_BACK] }
        : { ...row, caption: W.sending };
    case "checking":
      return { ...row, caption: W.checking };
    case "unknown":
      return { ...row, caption: W.unknown, actions: RESEND };
    case "unconfirmed":
      return { ...row, caption: W.unconfirmed, actions: RESEND };
    case "failed":
      return { ...row, caption: W.failed, reason: message.error, tone: "danger", actions: RESEND };
    case "not-sent": {
      const stopped = message.notSentReason === "stopped-before-it-ran";
      return {
        ...row,
        caption: W.notSent,
        reason: stopped ? STOPPED_BEFORE_IT_REACHED : message.error,
        // Its files are gone: Send could only fail.
        actions: [
          ...(message.notSentReason === "files-unavailable"
            ? []
            : [{ label: stopped ? "Send again" : "Send", command: "retryMessage" } as const]),
          { label: "Remove", command: "deleteMessage" },
        ],
      };
    }
    case "queued": {
      // A file can't join this phone's draft, and a reply needs the message it answers.
      const canEdit = on !== undefined && message.attachments.length === 0 && !message.replyToId;
      const wait = waitingComputer(machines, message.waitsFor, canEdit);
      const asks =
        message.meantFor && !message.onItsWay ? holds?.asks(message.meantFor) : undefined;
      const paused = holds?.paused ?? null;
      const tells =
        sendNow &&
        !wait &&
        !asks &&
        paused === null &&
        message.via === undefined &&
        !message.apart &&
        !holds?.apart.includes(message.id);
      return {
        ...row,
        caption: asks?.line ?? paused ?? wait?.label ?? queuedWords(holds?.runsHeld === true),
        // With a team, someone else's waiting message isn't this person's to change.
        actions: message.cantChange
          ? []
          : [
              ...(asks?.send
                ? [{ label: "Send", command: "sendQueuedWith", to: asks.send } as const]
                : []),
              ...(canEdit ? [{ label: "Edit", command: "takeBackMessage" } as const] : []),
              ...(tells ? [{ label: sendName("steer"), command: "sendQueuedNow" } as const] : []),
              { label: "Cancel", command: "cancelQueued" },
            ],
      };
    }
    case "held":
      return {
        ...row,
        caption: W.held,
        reason: answersHere ? W.answerAbove : W.answerElsewhere,
        actions: message.cantChange
          ? []
          : [
              { label: "Edit", command: "takeBackMessage" },
              { label: "Cancel", command: "cancelQueued" },
            ],
      };
    default:
      return row;
  }
}

/**
 * The rows of a chat this person can't write in (`chatHere`): what waits there is read, with no
 * Edit, Cancel or Tell it now, also where its message would let them; one of this device's own
 * that didn't go can still be removed.
 */
export const othersRows = (rows: readonly ChatShownRow[]): ChatShownRow[] =>
  rows.map((row) =>
    row.kind === "outgoing"
      ? { ...row, actions: row.actions.filter((action) => action.command === "deleteMessage") }
      : row,
  );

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
  on?: string,
  machines?: readonly WorkMachine[],
  holds?: Holds,
): string | null {
  // Cancelled: it was never sent, and nothing more is said of it.
  if (message?.status === "cancelled") return null;
  if (message)
    return outgoingRow(message, connected, true, answersHere, false, on, machines, false, holds)
      .status;
  const W = outboxWords(on);
  const onItsWay =
    said === W.sending || said === W.reconnect || said === W.again || said === W.checking;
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
  on?: string,
): OutgoingRow<CreationCommand> {
  const W = outboxWords(on);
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
 * The chat's rows with the outbox's messages in place: each message before the reply of the run
 * it started, a steer right after the reply it joined (the running run's after the rest), then
 * how each run the engine still holds ended (`endPlaces`), then what the running line says, and
 * last the messages that wait. A reply is drawn live while its run goes on and after it ends
 * until history holds it (`chatRows`): its messages keep their places. `bots` name the other
 * bots' runs a stop stopped.
 */
export function withOutgoing(
  rows: readonly ChatRow[],
  transcript: Transcript,
  connected: boolean,
  bot: string,
  writes = true,
  answersHere = false,
  bots?: readonly Pick<Bot, "id" | "name">[],
  /** On the engine, its machine's name (`endingRows`). */
  on?: string,
  /** The engine takes a queued message's Tell it now: no turn runs, or the running one takes it. */
  sendsNow = true,
  /** On the engine, the machines bots work on: a message waits for one that isn't connected. */
  machines?: readonly WorkMachine[],
  /** The messages on their way that have gone `STILL_SENDING_MS` with nothing said of them. */
  still: ReadonlySet<string> = new Set(),
  holds?: Holds,
): ShownRow[] {
  const active = activeRun(transcript);
  const { foot, resent } = endPlaces(transcript);
  const drawn = (message: OutgoingMessage) => !resent.messages.has(message.id);
  const bubbles = outgoingBubbles(transcript).filter(drawn);
  const joined = new Map<string, string>();
  // Steers whose finished run is already in history go before the live rows.
  const afterHistory: OutgoingMessage[] = [];
  for (const run of foot) {
    const steers = steersOutside(run, transcript).filter(drawn);
    for (const steer of steers) joined.set(steer.id, run.id);
    if (run !== active && run.anchorItemId !== null && !heldByEngine(run, transcript))
      afterHistory.push(...steers);
  }
  // Where each run's reply is drawn live, by the run.
  const live = new Map<string | null, number>();
  rows.forEach((each, at) => {
    if (each.id.startsWith("live:")) live.set(each.id.slice("live:".length), at);
  });
  const row = (message: OutgoingMessage) =>
    outgoingRow(
      message,
      connected,
      writes,
      answersHere,
      false,
      on,
      undefined,
      still.has(message.id),
    );
  const running = rows.findIndex((each) => each.kind === "running");
  const end = running < 0 ? rows.length : running;
  const footStart = live.values().next().value ?? end;
  const afterHistoryRows = afterHistory.map(row);
  const reply = (active ? live.get(active.id) : undefined) ?? end;
  const promptPlaces = new Map<string, number>();
  let nextReply = end;
  for (const run of [...foot].reverse()) {
    const at = live.get(run.id);
    if (at !== undefined) nextReply = at;
    else if (run !== active && run.messageId !== null) promptPlaces.set(run.messageId, nextReply);
  }
  const put = (map: Map<number, OutgoingRow[]>, at: number, message: OutgoingMessage) =>
    map.set(at, [...(map.get(at) ?? []), row(message)]);
  // Each message before the reply of the run it started, else before the running run's reply.
  const before = new Map<number, OutgoingRow[]>();
  // An ended run's steer right after its own reply, before a later run's messages; the running
  // run's after everything, beside the line that says what it does.
  const after = new Map<number, OutgoingRow[]>();
  const steersWithoutReply = new Map<string, OutgoingRow[]>();
  const last: OutgoingRow[] = [];
  for (const message of bubbles) {
    if (afterHistory.includes(message)) continue;
    const confirmed = joined.get(message.id);
    const owner = confirmed ?? message.runId;
    if (confirmed !== undefined && confirmed !== active?.id && !live.has(confirmed)) {
      steersWithoutReply.set(confirmed, [
        ...(steersWithoutReply.get(confirmed) ?? []),
        row(message),
      ]);
      continue;
    }
    // One on its way to wait behind the run: after it, beside its line, as the desktop's foot.
    if (message.mode === "queue" && message.status === "sending" && active) last.push(row(message));
    else if (message.mode === "steer" && (owner === active?.id || live.has(owner))) {
      const at = owner === active?.id ? undefined : live.get(owner);
      if (at === undefined || at >= end) last.push(row(message));
      else put(after, at, message);
    } else put(before, promptPlaces.get(message.id) ?? live.get(owner) ?? reply, message);
  }
  // Tell it now steers into the run, so not while it stops or a question holds every message.
  const sendNow = sendsNow && active?.state !== "stopping" && !questionPending(transcript, active);
  const shown: ShownRow[] = [
    ...rows
      .slice(0, end)
      .flatMap((each, at) => [
        ...(at === footStart ? afterHistoryRows : []),
        ...(before.get(at) ?? []),
        each,
        ...(after.get(at) ?? []),
      ]),
    ...(footStart === end ? afterHistoryRows : []),
    ...(before.get(end) ?? []),
    ...last,
  ];
  return [
    ...withFootEndings(
      shown,
      transcript,
      foot,
      joined,
      steersWithoutReply,
      bot,
      writes,
      bots,
      on,
      machines,
    ),
    ...rows.slice(end),
    ...shelfMessages(transcript).map((message) =>
      outgoingRow(message, connected, writes, answersHere, sendNow, on, machines, false, holds),
    ),
  ];
}

const teamRows = createKept<ShownRow, ShownRow>();

/**
 * With a team, as the desktop's chat: someone else's name over the first of their messages in a
 * row, in history and the outbox alike (`writtenBy`), where a message of a person nobody knows is
 * someone else's, never one's own; the account over each from Slack or Discord, with a team or
 * without; and no Try again or Send again to a bot that takes no message of this person's
 * (`takesChats`). A stamp between keeps a row of messages; anything else ends it.
 */
export function withTeam(rows: readonly ShownRow[], bot: Pick<Bot, "cantChat">): ShownRow[] {
  const takes = takesChats(bot);
  let before: string | null = null;
  return rows.map((row) => {
    if (row.kind !== "user" && row.kind !== "outgoing") {
      if (row.kind !== "stamp") before = null;
      if (takes) return row;
      if (row.kind === "turn-error" && row.tryAgain !== null)
        return teamRows(row, null, [], () => ({ ...row, tryAgain: null }));
      return row.kind === "ending" && row.sendAgain
        ? teamRows(row, null, [], () => withoutSendAgain(row))
        : row;
    }
    const by = writtenBy(row);
    const named = by === before && row.via === undefined ? null : by;
    before = by;
    // Kept, so a history row stays the one object a long chat keeps and draws once.
    return named === null ? row : teamRows(row, null, [named], () => ({ ...row, named }));
  });
}

/**
 * How each run the chat's foot draws ended (`endPlaces`), after everything of it there: its
 * reply, its message and a steer it took. One with none of these at the foot ends before the
 * next such run's first row, or last.
 */
function withFootEndings(
  shown: readonly ShownRow[],
  transcript: Transcript,
  foot: readonly Run[],
  joined: ReadonlyMap<string, string>,
  steersWithoutReply: ReadonlyMap<string, OutgoingRow[]>,
  bot: string,
  writes: boolean,
  bots: readonly Pick<Bot, "id" | "name">[] | undefined,
  on: string | undefined,
  machines: readonly WorkMachine[] | undefined,
): ShownRow[] {
  const runOf = new Map(transcript.outbox.map((message) => [message.id, message.runId]));
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  shown.forEach((each, at) => {
    const id =
      each.kind === "outgoing"
        ? (foot.find((run) => run.messageId === each.id)?.id ??
          joined.get(each.id) ??
          runOf.get(each.id) ??
          null)
        : /^(?:shortened:|incomplete:)?live:(.+)$/.exec(each.id)?.[1];
    if (!id) return;
    if (!first.has(id)) first.set(id, at);
    last.set(id, at);
  });
  const after = new Map<number, ShownRow[]>();
  foot.forEach((run, i) => {
    const ended = endingRows(run, transcript, bot, writes, bots, on, machines);
    const steers = steersWithoutReply.get(run.id) ?? [];
    if (steers.length === 0 && ended.length === 0) return;
    // Without live text, the joined steers follow the prompt, or end before the next run.
    const later = foot.slice(i + 1).flatMap((each) => first.get(each.id) ?? []);
    const at = last.get(run.id) ?? (later.length > 0 ? Math.min(...later) - 1 : shown.length - 1);
    after.set(at, [...(after.get(at) ?? []), ...steers, ...ended]);
  });
  if (after.size === 0) return [...shown];
  return [
    ...(after.get(-1) ?? []),
    ...shown.flatMap((each, at) => [each, ...(after.get(at) ?? [])]),
  ];
}
