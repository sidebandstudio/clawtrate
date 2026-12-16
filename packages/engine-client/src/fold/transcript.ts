// A followed task's record as the transcript an open task draws.
import {
  type AnsweredQuestion,
  cleanFileName,
  emptyActivity,
  type EngineLine,
  type InterSessionMessage,
  isShownPictureType,
  isTerminal,
  type MessageReaction,
  MAX_HISTORY_ITEMS,
  MAX_PICTURE_BYTES,
  parseThreadLinkMarkdown,
  type OutgoingMessage,
  type Run,
  type SentThreadLink,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type { AgentRequest, Message, Task, TaskFile, Turn, WorkItem } from "@clawtrate/engine/wire";
import { RESTARTED_LINE } from "@clawtrate/engine/wire";
import { answerWords, approvalCard, cardId, drawnAs, questionCard } from "./cards.ts";
import type { TaskRecord } from "./record.ts";
import { type Messaged, runOf } from "./runs.ts";

/** The words a transcript has for a task the engine does not have. */
export const NO_SUCH_TASK = "This task no longer exists.";

const ROLES: Record<string, TranscriptItem["role"]> = {
  person: "user",
  bot: "assistant",
  system: "system",
};

/** The files a person sent with a message, as a screen draws them. */
const attachmentsOf = (message: Message) =>
  message.files.map((file) => ({ fileName: file.name, mimeType: file.type, sizeBytes: file.size }));

/**
 * The threads a person linked in a message, each as the engine served it: a message folded from
 * a live event keeps the state it was sent with until the task is opened again.
 */
const linksOf = (message: Message): SentThreadLink[] =>
  message.links.map(({ taskId, name, state }) => ({
    key: taskId,
    title: name,
    state: state === "archived" || state === "gone" || state === "unlinked" ? state : "open",
  }));

/**
 * Whether a file a bot handed over is drawn as a picture: a type a conversation draws (the engine
 * gives an SVG as text, never as one), at a size it shows. Anything else is a file.
 */
export const isHandedPicture = (file: TaskFile) =>
  isShownPictureType(file.type) && file.size <= MAX_PICTURE_BYTES;

/**
 * The file a bot's message hands over, as a gateway's bot gives one: a picture, or a file to open
 * or save. Its id is the one `readChatPicture` and `readChatFile` read it by.
 */
function handedOf(message: Message): Pick<TranscriptItem, "pictures" | "files"> {
  const file = message.role === "bot" ? message.file : null;
  if (file === null) return {};
  const sent = { sentAt: message.createdAt, messageId: message.id };
  const name = cleanFileName(file.name);
  return isHandedPicture(file)
    ? {
        pictures: [
          {
            artifactId: file.id,
            alt: name,
            prompt: null,
            mimeType: file.type,
            width: null,
            height: null,
            sizeBytes: file.size,
            ...sent,
          },
        ],
      }
    : {
        files: [
          {
            artifactId: file.id,
            name,
            mimeType: file.type,
            sizeBytes: file.size,
            ...sent,
            ...(file.updates && { updates: file.updates }),
          },
        ],
      };
}

/**
 * The line a system message carries, as this build draws it; null for a kind it does not draw,
 * which is left out, never shown as its fallback text. A kind it draws is one case more here.
 */
function drawnLine(line: NonNullable<Message["line"]>): EngineLine | null {
  switch (line.kind) {
    case "fresh-start":
      return { kind: line.kind, product: line.product, at: line.at };
    case "skill-left":
      return { kind: line.kind, reason: line.reason, name: line.name, path: line.path };
    case "skills-left":
      return { kind: line.kind, count: line.count };
    case "bot-made": {
      const { botId, name, makeId, job, jobCut, undone } = line;
      return { kind: line.kind, botId, name, makeId, job, jobCut, undone };
    }
    case "bot-renamed": {
      const { botId, renameId, from, to, undone } = line;
      return { kind: line.kind, botId, renameId, from, to, undone };
    }
    default:
      return null;
  }
}

/**
 * Who wrote a message in the person's place when it was not the person: a routine (`checkInId`,
 * checked first, since a bot's own routine names that bot in `fromBot` too) or another bot
 * (`fromBot`). Null for the person's own. The one mark of such a message, wherever it is read.
 */
function senderOf(message: Message): NonNullable<TranscriptItem["sender"]> | null {
  if (message.role !== "person") return null;
  if (message.checkInId !== null) return "check-in";
  return message.fromBot !== null ? "bot" : null;
}

/** What a reply answers, as the engine kept it when the reply was sent. */
const answered = ({ messageId, text, from }: NonNullable<Message["replyTo"]>) => ({
  id: messageId,
  text: text === "" ? null : text,
  sender: from,
});

/**
 * In a task its own bot started (`start_task`), the message that started it: the bot's brief,
 * which the engine stores in the person's place without `fromBot`. Only the task's first message,
 * when the record reaches the task's start; a routine's run is never one.
 */
function briefOf(record: TaskRecord): string | null {
  const { task, messages, earlier } = record;
  const first = messages[0];
  if (!task?.startedBy || task.startedBy.botId !== task.botId || earlier || first === undefined)
    return null;
  return first.role === "person" && first.checkInId === null && first.fromBot === null
    ? first.id
    : null;
}

/** One item a stored message: the same message object always gives the same item. */
const items = new WeakMap<Message, TranscriptItem>();

/** A turn's calls, every item but its thinking, in the engine's order. */
const callsOf = (record: TaskRecord, turnId: string | null) =>
  record.items
    .filter((item) => item.turnId === turnId && item.kind !== "thinking")
    .sort((a, b) => a.ordinal - b.ordinal);

/**
 * The last call of its turn a bot message began after, as the engine counted them then
 * (`callsBefore`), never by its time. Undefined when no call came first, or where it began was not
 * kept.
 */
function followsOf(record: TaskRecord, message: Message): string | undefined {
  const before = message.callsBefore;
  if (before === undefined || before === 0 || message.role !== "bot") return undefined;
  return callsOf(record, message.turnId)[before - 1]?.id;
}

/**
 * A person's answer to a bot's question (`Message.answers`), as its item draws it: the question,
 * and the answer in the person's words, both from the question's record. Null when the message
 * answers none, or the record doesn't hold that question: then the message is drawn as it is.
 */
function answerOf(
  record: TaskRecord,
  message: Message,
): { answers: AnsweredQuestion; words: string } | null {
  const answers = message.answers;
  if (message.role !== "person" || answers === undefined) return null;
  const request = record.requests.find(
    (each) => each.turnId === answers.turnId && each.id === answers.requestId,
  );
  if (request === undefined) return null;
  const words = answerWords(request) ?? message.text;
  return { answers: { id: cardId(request), question: request.prompt }, words };
}

/**
 * `brief`: the message is the bot's brief (`briefOf`), drawn as its words, never the person's.
 * `answer`: the question it answers and the answer's words (`answerOf`).
 */
function itemOf(
  message: Message,
  brief: boolean,
  followsCall: string | undefined,
  answer: ReturnType<typeof answerOf> = null,
): TranscriptItem {
  const known = items.get(message);
  if (
    known !== undefined &&
    (known.brief === true) === brief &&
    known.followsCall === followsCall &&
    alike(known.answers, answer?.answers)
  )
    return known;
  const role = ROLES[message.role] ?? "system";
  const bot = role === "assistant";
  const line = message.line === null ? null : drawnLine(message.line);
  const sender = brief ? "bot" : senderOf(message);
  const item: TranscriptItem = {
    id: message.id,
    role,
    timestamp: message.createdAt,
    blocks: [
      bot
        ? { kind: "text", text: message.text, messageId: message.id }
        : { kind: "text", text: answer?.words ?? message.text },
    ],
    model: null,
    messageId: message.id,
    ...(bot && message.turnId !== null ? { runId: message.turnId } : {}),
    ...(message.status === "steered" ? { steered: true } : {}),
    // In the person's place, sent by a routine or a bot: said, so nothing takes it as the person's.
    ...(sender === null ? {} : { sender }),
    ...(brief ? { brief: true as const } : {}),
    ...(message.files.length > 0 ? { attachments: attachmentsOf(message) } : {}),
    ...(message.links.length > 0 ? { links: linksOf(message) } : {}),
    ...(message.quotes && { quotes: message.quotes }),
    ...(message.quotes && message.commandId && { idempotencyKey: message.commandId }),
    ...(message.replyTo === undefined ? {} : { replyTo: answered(message.replyTo) }),
    ...handedOf(message),
    // A line is drawn from its fields alone, never its fallback text.
    ...(line === null ? {} : { blocks: [], engineLine: line }),
    ...(followsCall === undefined ? {} : { followsCall }),
    ...(answer === null ? {} : { answers: answer.answers }),
  };
  items.set(message, item);
  return item;
}

/**
 * The answers to the bot's questions that no message of the record holds, as an engine from before
 * it kept them (schema 48) leaves them: each the person's own item, at the time it was given, or
 * the question's where that engine kept no time for the answer (before schema 47).
 */
function unkeptAnswers(record: TaskRecord): TranscriptItem[] {
  const kept = new Set(
    record.messages.flatMap(({ answers }) =>
      answers ? [cardId({ turnId: answers.turnId, id: answers.requestId })] : [],
    ),
  );
  return record.requests.flatMap((request) => {
    const words = request.status === "answered" ? answerWords(request) : null;
    if (request.kind !== "question" || words === null || kept.has(cardId(request))) return [];
    const id = cardId(request);
    return [
      {
        id: `answer:${id}`,
        role: "user",
        timestamp: request.answeredAt ?? request.createdAt,
        blocks: [{ kind: "text", text: words }],
        model: null,
        answers: { id, question: request.prompt },
      } satisfies TranscriptItem,
    ];
  });
}

/** `shown` with each of `more` in time order: before the first item stamped after it. */
function inTime(shown: TranscriptItem[], more: readonly TranscriptItem[]): TranscriptItem[] {
  const all = [...shown];
  for (const each of more) {
    const at = all.findIndex(
      (item) =>
        item.timestamp !== null && each.timestamp !== null && item.timestamp > each.timestamp,
    );
    all.splice(at === -1 ? all.length : at, 0, each);
  }
  return all;
}

/** A bot by its id and name, as the state lists it. */
type Named = { id: string; name: string };

/**
 * A message another bot sent this task's bot (`message_bot`), as the cards draw a message from
 * another bot: one whose item's `sender` is `bot` (`senderOf`), so a routine's never is. Who sent
 * it is the message's own `fromBot`, never the task's `startedBy` or where the message sits, and it
 * is named as `bots` names that bot. The task it came from is its own `fromTask` on a reply that
 * came back, else `startedBy`'s only when that names the same bot.
 */
function incomingOf(
  message: Message,
  task: Task | null,
  bots: readonly Named[],
): InterSessionMessage | null {
  if (senderOf(message) !== "bot" || task === null) return null;
  const from =
    message.fromTask ?? (task.startedBy?.botId === message.fromBot ? task.startedBy.taskId : null);
  return {
    itemId: message.id,
    text: message.text,
    sourceSessionKey: from,
    sourceTool: null,
    senderLabel: bots.find((bot) => bot.id === message.fromBot)?.name ?? null,
    senderAgentId: message.fromBot,
    timestamp: message.createdAt,
  };
}

/** The tasks the state lists, by their bot's id, each by its key: its id. */
type Listed = Readonly<Record<string, readonly { key: string }[]>>;

/** The handoff confirms the send. Older engines named only the started task. */
function messagedOf(
  item: WorkItem,
  task: Task | null,
  bots: readonly Named[],
  tasks: Listed,
  repliedFrom: ReadonlySet<string> = new Set(),
): Messaged | null {
  const taskId = item.startedTaskId;
  if (item.kind !== "tool_call" || item.status !== "completed" || taskId === undefined) return null;
  const botId =
    item.messagedBotId ??
    Object.keys(tasks).find((id) => tasks[id]!.some((each) => each.key === taskId));
  if (botId === undefined || task === null || botId === task.botId) return null;
  const name = bots.find((bot) => bot.id === botId)?.name;
  if (name === undefined && item.messagedBotId === undefined) return null;
  const listed = name !== undefined && tasks[botId]?.some((each) => each.key === taskId);
  const unavailable =
    item.targetState === "archived" || item.targetState === "gone"
      ? item.targetState
      : listed
        ? undefined
        : "unlisted";
  return {
    botId,
    name: name ?? "another bot",
    taskId,
    ...(unavailable ? { unavailable } : {}),
    ...(item.startedTurnId ? { turnId: item.startedTurnId } : {}),
    ...(repliedFrom.has(taskId) ? { replied: true as const } : {}),
  };
}

/**
 * The task a call of this task's bot started of its own (`start_task`): a call that ended well and
 * names the task it started, when the state lists that task under this task's bot.
 */
function startedOf(item: WorkItem, task: Task | null, tasks: Listed): string | null {
  const taskId = item.startedTaskId;
  if (item.kind !== "tool_call" || item.status !== "completed" || taskId === undefined) return null;
  const own = task === null ? undefined : tasks[task.botId];
  return own?.some((each) => each.key === taskId) ? taskId : null;
}

/** A link written as `threadLinkMarkdown` writes it, and a run of them, as `withThreadLinks` does. */
const LINK = String.raw`\[[^[\]\\\r\n]*\]\([^()\s]+\)`;
const LINKS_AFTER = new RegExp(String.raw`(?:^|\n\n)(${LINK}(?: ${LINK})*)$`);

/**
 * A message's words without the links its chips added after them: only a last run of links, each
 * to a task the message links, so a link the person pasted into the words stays in them.
 */
export function wordsOf(message: Message): string {
  const tail = LINKS_AFTER.exec(message.text);
  if (tail === null) return message.text;
  const keys = new Set(message.links.map((link) => link.taskId));
  const links = tail[1]!.match(new RegExp(LINK, "g")) ?? [];
  const chips = links.every((each) => keys.has(parseThreadLinkMarkdown(each)?.link.key ?? ""));
  return chips ? message.text.slice(0, tail.index) : message.text;
}

/**
 * A person's message waiting for the turn before it to end: it can still be taken back. An answer
 * to a question is its words alone (`answerOf`).
 */
function outgoing(
  message: Message,
  turn: Turn,
  answer: ReturnType<typeof answerOf>,
): OutgoingMessage {
  return {
    id: message.id,
    text: answer?.words ?? wordsOf(message),
    mode: "queue",
    status: "queued",
    runId: turn.id,
    messageSeq: null,
    leftAt: message.createdAt,
    createdAt: message.createdAt,
    error: null,
    attachments: attachmentsOf(message),
    ...(message.quotes && { quotes: message.quotes }),
    ...(message.replyTo && { replyToId: message.replyTo.messageId }),
  };
}

/** What the turn is writing now: its latest streamed text, else its stored part of a reply. */
function writing(record: TaskRecord, turn: Turn): { messageId: string; text: string } | null {
  const live = Object.values(record.live).filter((piece) => piece.turnId === turn.id);
  const piece = live.at(-1);
  if (piece !== undefined) return { messageId: piece.messageId, text: piece.text };
  const stored = record.messages.findLast(
    (message) =>
      message.turnId === turn.id && message.role === "bot" && message.status === "streaming",
  );
  return stored === undefined ? null : { messageId: stored.id, text: stored.text };
}

/**
 * The turn's reply as the run draws it: what it is writing now, which no row holds yet; else its
 * last message, whole, only where history's row of it is known to be the reply's (`replyRow`):
 * the engine kept that it began after every call of its turn (`Message.callsBefore`), and no
 * message the conversation draws (`drawn`) stands between the turn's own message and it. Any other
 * message is drawn from history alone, once.
 */
function replyOf(
  record: TaskRecord,
  turn: Turn,
  drawn: ReadonlySet<string>,
): { messageId: string; text: string; whole: boolean; first: boolean } | null {
  const now = writing(record, turn);
  if (now !== null) return { ...now, whole: false, first: false };
  const last = record.messages.findLast(
    (message) => message.turnId === turn.id && message.role === "bot",
  );
  if (last === undefined || !drawn.has(turn.messageId)) return null;
  const before = last.callsBefore;
  // An engine from before `callsBefore` does not send it: where this client saw it begin, if it did.
  const began = record.begun?.[last.id];
  const afterCalls =
    before !== undefined
      ? callsOf(record, turn.id).length <= before
      : began !== undefined &&
        record.items.every((item) => item.turnId !== turn.id || item.ordinal <= began);
  const from = record.messages.findIndex((message) => message.id === turn.messageId);
  const at = record.messages.indexOf(last);
  const first = record.messages.slice(from + 1, at).every((message) => !drawn.has(message.id));
  return afterCalls && first ? { messageId: last.id, text: last.text, whole: true, first } : null;
}

/**
 * Whether the turn gave the person something no message of its own holds after the last message
 * sent into it (`Run.gaveBack`): a task it started, also by messaging another bot, or a question.
 * Against a steer, a call stands where the steer found its turn's items (`TaskRecord.begun`) and a
 * question by its time; a call whose place is not known counts.
 */
function gaveBack(
  record: TaskRecord,
  turn: Turn,
  work: readonly WorkItem[],
  requests: readonly AgentRequest[],
): boolean {
  const steer = record.messages.findLast(
    (message) => message.turnId === turn.id && message.status === "steered",
  );
  const found = steer === undefined ? undefined : record.begun?.[steer.id];
  return (
    work.some(
      (item) =>
        item.status === "completed" &&
        item.startedTaskId !== undefined &&
        (found === undefined || item.ordinal > found),
    ) ||
    requests.some(
      (request) =>
        drawnAs(request) === "question" &&
        (steer === undefined || request.createdAt >= steer.createdAt),
    )
  );
}

/**
 * The emoji a person put on each message, by the message's id, as a gateway counts them: every one
 * on the engine is the person's own.
 */
function reactionsOf(record: TaskRecord): Record<string, MessageReaction[]> {
  const reactions: Record<string, MessageReaction[]> = {};
  for (const message of record.messages) {
    if (message.reactions.length === 0) continue;
    reactions[message.id] = message.reactions.map((emoji) => ({ emoji, count: 1, mine: true }));
  }
  return reactions;
}

/**
 * The record with its messages in the order the conversation draws them (#2485): the record's,
 * except that a turn's own message (its reply, or a steer into it) that the record holds after the
 * message starting a later turn, such as a routine's queued behind it, moves up to just before that
 * message, so each turn's rows stay with it, in their order. A message no turn owns, or whose turn's
 * own message the record doesn't hold, stays where the record puts it.
 */
function inTurnOrder(record: TaskRecord): TaskRecord {
  const ordinal = new Map(record.messages.map((message) => [message.id, message.ordinal]));
  const startOf = new Map(record.turns.map((turn) => [turn.id, ordinal.get(turn.messageId)]));
  const starts = new Set(record.turns.map((turn) => turn.messageId));
  const ordered: Message[] = [];
  let lastStart = Number.NEGATIVE_INFINITY;
  let moved = false;
  for (const message of record.messages) {
    const start = message.turnId === null ? undefined : startOf.get(message.turnId);
    const at =
      start === undefined || start >= lastStart
        ? -1
        : ordered.findIndex((each) => starts.has(each.id) && each.ordinal > start);
    if (at < 0) ordered.push(message);
    else {
      ordered.splice(at, 0, message);
      moved = true;
    }
    if (starts.has(message.id)) lastStart = Math.max(lastStart, message.ordinal);
  }
  return moved ? { ...record, messages: ordered } : record;
}

/** Whether two values hold the same: one value, or objects whose own values are alike. */
function alike(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => alike(Reflect.get(a, key), Reflect.get(b, key)))
  );
}

/**
 * Each turn's run as last folded, with what else it was folded from: a turn folded again from the
 * same keeps its run, so a run nothing changed in, such as an ended one while a reply streams, is
 * not drawn again.
 */
const folded = new WeakMap<Turn, { from: unknown; run: Run }>();

/**
 * `turnLimitMinutes` is the engine's turn limit now: a turn the engine stopped at its limit
 * (`stopReason` `limit`, nothing else) is drawn as one the limit stopped. `bots` name the bots
 * that sent a message here; with `tasks`, they name the bot each of this bot's messages went to.
 */
export function transcriptOf(
  key: string,
  held: TaskRecord,
  loadedAt: number | null,
  turnLimitMinutes?: number,
  bots: readonly Named[] = [],
  tasks: Listed = {},
): Transcript {
  const record = inTurnOrder(held);
  const waiting = new Map<string, Turn>();
  for (const turn of record.turns) {
    if (turn.status === "queued") waiting.set(turn.messageId, turn);
  }
  const outbox: OutgoingMessage[] = [];
  const shown: TranscriptItem[] = [];
  const incoming: InterSessionMessage[] = [];
  const brief = briefOf(record);
  for (const message of record.messages) {
    const turn = waiting.get(message.id);
    const from = incomingOf(message, record.task, bots);
    // The person's own queued message waits in the outbox, also while nothing runs in its task
    // (the engine's lanes are all busy), so Send now and Cancel stay within reach. A routine's or
    // another bot's never does: it is theirs, in place.
    const own = message.role === "person" && senderOf(message) === null && message.id !== brief;
    if (from !== null) incoming.push(from);
    if (turn !== undefined && own) outbox.push(outgoing(message, turn, answerOf(record, message)));
    // A system line is drawn from its fields, in place: one of a kind this build does not draw
    // is left out (`drawnLine`).
    else if (message.line && drawnLine(message.line) === null) continue;
    // The run an earlier engine's restart stopped says so itself (`restarted`).
    else if (message.role === "system" && message.text === RESTARTED_LINE) continue;
    else if (message.role !== "bot" || message.status !== "streaming")
      shown.push(
        itemOf(
          message,
          message.id === brief,
          followsOf(record, message),
          answerOf(record, message),
        ),
      );
  }
  const drawn = new Set(shown.map((item) => item.id));
  // The tasks whose reply came back here, by each reply's own record of where it was written.
  const repliedFrom = new Set(record.messages.flatMap((message) => message.fromTask ?? []));
  const messaged = (item: WorkItem) => messagedOf(item, record.task, bots, tasks, repliedFrom);
  const started = (item: WorkItem) => startedOf(item, record.task, tasks);
  const runs = record.turns.map((turn) => {
    const work = record.items
      .filter((item) => item.turnId === turn.id)
      .sort((a, b) => a.ordinal - b.ordinal);
    const requests = record.requests.filter((request) => request.turnId === turn.id);
    const reply = replyOf(record, turn, drawn);
    const limit = turn.stopReason === "limit" ? turnLimitMinutes : undefined;
    const gave = gaveBack(record, turn, work, requests);
    const from = [work, requests, reply, work.map(messaged), work.map(started), limit, gave];
    const held = folded.get(turn);
    if (held !== undefined && alike(held.from, from)) return held.run;
    const made = runOf(turn, work, requests, reply, messaged, started);
    const run = {
      ...made,
      ...(limit === undefined ? {} : { turnLimit: limit }),
      ...(gave ? { gaveBack: true as const } : {}),
    };
    folded.set(turn, { from, run });
    return run;
  });
  // The turn writing now: one that has not ended, whether or not its text came whole.
  const active = runs.find(
    (run, n) => !isTerminal(run.state) && (writing(record, record.turns[n]!)?.text ?? "") !== "",
  );
  const botId = record.task?.botId ?? null;
  const requests = (kind: string) => record.requests.filter((request) => drawnAs(request) === kind);
  const unkept = unkeptAnswers(record);
  return {
    ...emptyActivity,
    runs,
    outbox,
    questions: requests("question").map(questionCard),
    approvals: requests("approval").map((request) => approvalCard(request, botId)),
    approvalAccess: "ready",
    approvalSources: { exec: "ready", plugin: "ready", "system-agent": "ready" },
    sessionKey: key,
    status: record.task === null ? "error" : "ready",
    items: unkept.length === 0 ? shown : inTime(shown, unkept),
    error: record.task === null ? NO_SUCH_TASK : null,
    hasMore: record.earlier,
    // Older messages there are, but no room to keep them: the screen stops asking and says so.
    ...(record.earlier && record.messages.length >= MAX_HISTORY_ITEMS
      ? { earlierLimit: true as const }
      : {}),
    live: active === undefined ? null : { runId: active.id, text: active.text },
    linkedRuns: {},
    interSession: incoming,
    mcpTools: {},
    reactions: reactionsOf(record),
    loadedAt,
  };
}

/** What an open task shows before its record arrives. */
export function loadingTranscript(key: string): Transcript {
  return {
    ...emptyActivity,
    sessionKey: key,
    status: "loading",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: null,
  };
}
