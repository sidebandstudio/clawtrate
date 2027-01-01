// Each event the engine stores for a task, folded into the client's record of it as the engine's
// own projector writes its rows.
import {
  MAX_MESSAGE_COMMAND_ID_CHARS,
  ENGINE_TOOL_NAME,
  MAX_ASKED_BOT_CHARS,
  MAX_ASKED_CHARS,
  MAX_ENGINE_TITLE_CHARS,
  MAX_SERVICE_ADDRESS_CHARS,
  MAX_SERVICE_NAME_CHARS,
  MAX_STARTED_TASK_ID_CHARS,
  recoveryOf,
  runReport,
  serviceOfCall,
  type AgentRequest,
  type AskedFile,
  type FilesRefused,
  type Call,
  type Brief,
  type HandedTo,
  type ReferenceRead,
  type HandoffStop,
  type Message,
  type Payload,
  type PersonShown,
  type RequestAction,
  type RetryWhy,
  type StoredEvent,
  type T3Call,
  type T3CallOutcome,
  type T3Watch,
  type TaskChange,
  type TaskLink,
  type MeantFor,
  type Turn,
  type TurnRetry,
  type WorkItem,
} from "@clawtrate/engine/wire";
import { MAX_TASK_CALLS } from "@clawtrate/core";
import type { TaskRecord } from "./record.ts";

type Projector = (record: TaskRecord, event: StoredEvent) => TaskRecord;

const text = (payload: Payload, key: string): string => String(payload[key] ?? "");
const orNull = <T>(value: unknown): T | null => (value === undefined ? null : (value as T));
/**
 * Whether the turn's message has reached the agent's program, as the event says it was at that
 * moment; an event that doesn't say keeps what the turn had.
 */
const handedBy = (payload: Payload, turn: Turn): boolean =>
  typeof payload.handed === "boolean" ? payload.handed : turn.handed;

/**
 * What a restart did to the turn, as the event says it (only its known shape); an event that says
 * none keeps what the turn had.
 */
function recoveryBy(payload: Payload, turn: Turn): Pick<Turn, "recovery"> {
  const recovery = recoveryOf(payload.recovery);
  if (recovery !== undefined) return { recovery };
  return turn.recovery === undefined ? {} : { recovery: turn.recovery };
}

/** `list` with each row `match` takes changed; the same list when none changed. */
function change<T>(list: readonly T[], match: (row: T) => boolean, edit: (row: T) => T) {
  let changed = false;
  const next = list.map((row) => {
    if (!match(row)) return row;
    const edited = edit(row);
    changed ||= edited !== row;
    return edited;
  });
  return changed ? next : list;
}

const byOrdinal = (a: Message, b: Message) => a.ordinal - b.ordinal;

const startedId = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= MAX_STARTED_TASK_ID_CHARS;

const isTargetState = (value: unknown): value is NonNullable<WorkItem["targetState"]> =>
  value === "open" || value === "archived" || value === "gone";

const isTargetEnd = (value: unknown): value is NonNullable<WorkItem["targetEnd"]> =>
  value === "replied" || value === "failed" || value === "stopped" || value === "no-reply";

const isHandedEnd = (value: unknown): value is NonNullable<HandedTo["end"]> =>
  value === "failed" || value === "stopped" || value === "no-reply";

/** Where a person's message went straight to, as `message.sent` names it; nothing otherwise. */
function handedToOf(value: unknown): Pick<Message, "handedTo"> {
  const handed = (typeof value === "object" && value !== null ? value : {}) as Partial<HandedTo>;
  const { botId, taskId, state } = handed;
  if (!startedId(taskId) || !startedId(botId) || !isTargetState(state)) return {};
  return { handedTo: { botId, taskId, state } };
}

/** An item's started task and that task's first turn as an event names them; nothing for others. */
const startedTask = (
  payload: Payload,
): Pick<
  WorkItem,
  "startedTaskId" | "startedTurnId" | "messagedBotId" | "targetState" | "targetEnd"
> =>
  startedId(payload.startedTaskId)
    ? {
        startedTaskId: payload.startedTaskId,
        ...(startedId(payload.messagedBotId) ? { messagedBotId: payload.messagedBotId } : {}),
        ...(isTargetState(payload.targetState) ? { targetState: payload.targetState } : {}),
        ...(isTargetEnd(payload.targetEnd) ? { targetEnd: payload.targetEnd } : {}),
        ...(startedId(payload.startedTurnId) ? { startedTurnId: payload.startedTurnId } : {}),
      }
    : {};

/**
 * `item` with what a `message_bot` call asked as this event says it. Each event says it anew: the
 * bot it named goes once a task is started, and an event that says nothing leaves nothing.
 */
const asking = (item: WorkItem, { asked, askedBot, askedFiles }: Payload): WorkItem => {
  const next = { ...item };
  delete next.asked;
  delete next.askedBot;
  delete next.askedFiles;
  if (typeof asked !== "string" || asked === "" || asked.length > MAX_ASKED_CHARS) return next;
  const named =
    typeof askedBot === "string" && askedBot !== "" && askedBot.length <= MAX_ASKED_BOT_CHARS;
  return {
    ...next,
    asked,
    ...(named ? { askedBot } : {}),
    ...(Array.isArray(askedFiles) ? { askedFiles: askedFiles as AskedFile[] } : {}),
  };
};

/**
 * An item's call of the engine's own tool, its title, whether it found its item already there and
 * whether it was refused, as an event names them; nothing for any other, and the rest only with its
 * tool.
 */
const engineCallOf = (
  payload: Payload,
): Pick<
  WorkItem,
  "engineTool" | "engineTitle" | "existed" | "mayBeSaved" | "refused" | "refusedFiles"
> => {
  const tool = payload.engineTool;
  if (typeof tool !== "string" || !ENGINE_TOOL_NAME.test(tool)) return {};
  const title = payload.engineTitle;
  const titled =
    typeof title === "string" && title !== "" && title.length <= MAX_ENGINE_TITLE_CHARS;
  return {
    engineTool: tool,
    ...(titled ? { engineTitle: title } : {}),
    ...(payload.engineExisted === true ? { existed: true } : {}),
    ...(payload.mayBeSaved === true ? { mayBeSaved: true } : {}),
    ...(payload.engineRefused === true ? { refused: true } : {}),
    ...(payload.engineRefused === true && payload.refusedFiles !== undefined
      ? { refusedFiles: payload.refusedFiles as FilesRefused }
      : {}),
  };
};

/** What an item's call used of a connected service, as an event names it; nothing for any other. */
function serviceCallOf({ service }: Payload): Pick<WorkItem, "service"> {
  if (typeof service !== "object" || service === null) return {};
  const { name, tool, address } = service as Record<string, unknown>;
  const said = (value: unknown, max: number): value is string =>
    typeof value === "string" && value !== "" && value.length <= max;
  return {
    service: {
      ...(said(name, MAX_SERVICE_NAME_CHARS) ? { name } : {}),
      ...(said(tool, MAX_SERVICE_NAME_CHARS) ? { tool } : {}),
      ...(said(address, MAX_SERVICE_ADDRESS_CHARS) ? { address } : {}),
    },
  };
}

/** What the engine says a command does: only what this app reads, as text. */
function doesIn({ does }: Payload): Pick<WorkItem, "does"> {
  if (typeof does !== "object" || does === null) return {};
  const { changes, unclear, reads, said } = does as Record<string, unknown>;
  const words = (value: unknown): value is string => typeof value === "string" && value !== "";
  return {
    does: {
      ...(words(changes) && { changes }),
      ...(unclear === true && { unclear }),
      ...(words(reads) && { reads }),
      ...(words(said) && { said }),
    },
  };
}

const MAIL_STATES = ["sending", "sent", "not-sent", "unconfirmed"] as const;

const T3_OUTCOMES: ReadonlySet<unknown> = new Set<T3CallOutcome>([
  "unknown",
  "sent",
  "queued",
  "answered",
  "refused",
  "failed",
]);

const T3_WATCHES: ReadonlySet<unknown> = new Set<T3Watch>([
  "working",
  "waiting",
  "finished",
  "failed",
  "stopped",
  "expired",
]);

/** What a `t3.call.changed` event says of a call: its whole row, as the engine's projector keeps it. */
function t3CallOf(payload: Payload): T3Call {
  const own = (key: string) =>
    typeof payload[key] === "string" ? { [key]: payload[key] as string } : {};
  return {
    tool: payload.tool === "start" ? "start" : "send",
    project: text(payload, "project"),
    sent: text(payload, "sent"),
    // One this build doesn't know says nothing of how the call ended.
    outcome: T3_OUTCOMES.has(payload.outcome) ? (payload.outcome as T3CallOutcome) : "unknown",
    ...own("threadId"),
    ...own("title"),
    ...own("computer"),
    ...own("runId"),
    ...own("reason"),
    ...(T3_WATCHES.has(payload.watch) ? { watch: payload.watch as T3Watch } : {}),
  };
}
/** A work item's key: an item's id is its turn's own. */
const itemKey = (turnId: string, id: string) => `${turnId}\n${id}`;

/** A message's command id as the engine gave it; null for a value that is not one. */
export const commandIdOf = (value: unknown): string | null =>
  typeof value === "string" && value !== "" && value.length <= MAX_MESSAGE_COMMAND_ID_CHARS
    ? value
    : null;

/**
 * The subscription a turn ran on, as its begin or end names it, else as already held: an event
 * from an engine that keeps none leaves it unknown.
 */
const ranOn = (payload: Payload, turn: Turn): Pick<Turn, "subscriptionId"> => {
  const named = payload.subscriptionId;
  if (typeof named === "string" && named !== "") return { subscriptionId: named };
  return turn.subscriptionId === undefined ? {} : { subscriptionId: turn.subscriptionId };
};

function queuedTurn(event: StoredEvent, id: string, messageId: string): Turn {
  // A steered message queued again may already have been given to the program.
  return {
    id,
    taskId: event.taskId ?? "",
    messageId,
    status: "queued",
    canSteer: false,
    stopRequested: false,
    createdAt: event.occurredAt,
    startedAt: null,
    endedAt: null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: event.payload.handed === true,
    // Bound as it was queued: what it waits for, whatever its bot moves to since.
    ...(typeof event.payload.worksOn === "string" && { worksOn: event.payload.worksOn }),
    ...runsOnOf(event.payload),
  };
}

/** The word for what a turn runs on (`Turn.runsOn`) and its speed, when the engine gives them. */
const runsOnOf = ({ runsOn, fast }: Payload) => ({
  ...(typeof runsOn === "string" && { runsOn }),
  ...(typeof fast === "boolean" && { fast }),
});

/** A waiting turn that no longer asks where to go. */
function asksNoMore({ meantFor: _, ...turn }: Turn): Turn {
  return turn;
}

/** Where a message came into its turn among the calls (`Message.callsBefore`), when the engine says. */
const callsBeforeOf = (value: unknown) => (typeof value === "number" ? { callsBefore: value } : {});

/** The question a person's answer answers, by its turn and its id, as the engine sent it. */
function answersOf(value: unknown): Pick<Message, "answers"> {
  if (typeof value !== "object" || value === null) return {};
  const { turnId, requestId } = value as Record<string, unknown>;
  return typeof turnId === "string" && typeof requestId === "string"
    ? { answers: { turnId, requestId } }
    : {};
}

/** The newest `MAX_TASK_CALLS` of `calls`, oldest first, by when each started. */
export function keptCalls(calls: readonly Call[]): readonly Call[] {
  const sorted = calls.every((call, i) => i === 0 || calls[i - 1]!.startedAt <= call.startedAt)
    ? calls
    : [...calls].sort((a, b) => a.startedAt - b.startedAt);
  return sorted.length > MAX_TASK_CALLS ? sorted.slice(-MAX_TASK_CALLS) : sorted;
}

/** The call a message was said in, as the engine sent it (`Message.call`); nothing for none. */
function callOf(value: unknown): Pick<Message, "call"> {
  if (typeof value !== "object" || value === null) return {};
  const { id } = value as Record<string, unknown>;
  return typeof id === "string" && id !== "" ? { call: { id } } : {};
}

/** On the bot's words, the thread they belong in, as the engine sent it. */
const threadOf = (value: unknown): Pick<Message, "thread"> =>
  typeof value === "object" && value !== null
    ? { thread: value as NonNullable<Message["thread"]> }
    : {};

/** The record with the call an event names changed by `edit`; the same record for one it lacks. */
function editCall(record: TaskRecord, event: StoredEvent, edit: (call: Call) => Call): TaskRecord {
  const calls = record.calls;
  if (calls === undefined) return record;
  const next = change(calls, (call) => call.id === text(event.payload, "callId"), edit);
  return next === calls ? record : { ...record, calls: next };
}

/** A brief routine's brief on a bot's reply, as the engine sent it (`Message.brief`). */
const briefOf = (value: unknown): Pick<Message, "brief"> =>
  typeof value === "object" && value !== null ? { brief: value as Brief } : {};

/** A steer or answer the running turn couldn't take gets a turn of its own. */
function queue(record: TaskRecord, event: StoredEvent, turnId: string, messageId: string) {
  const { forwardedAnswer, ordinal } = event.payload;
  const forwarded = typeof forwardedAnswer === "string";
  const messages = change(
    record.messages,
    (message) => message.id === messageId && (forwarded || message.status === "steered"),
    ({ callsBefore: _, handed: _handed, handedAt: _at, toldAt: _told, ...message }) => ({
      ...message,
      status: "sent",
      turnId: null,
      ...(forwarded && { text: forwardedAnswer, ordinal: Number(ordinal) }),
    }),
  );
  return {
    ...record,
    messages: forwarded ? [...messages].sort(byOrdinal) : messages,
    turns: [...record.turns, queuedTurn(event, turnId, messageId)],
  };
}

const editTurn = (record: TaskRecord, id: string, edit: (turn: Turn) => Turn): TaskRecord => ({
  ...record,
  turns: change(record.turns, (turn) => turn.id === id, edit),
});

/** A new attempt replaces the previous request, even when it asks for the default. */
function attempt(
  { model: _model, ranModel: _ran, ranEffort: _effort, ...turn }: Turn,
  payload: Payload,
): Turn {
  return {
    ...turn,
    ...(typeof payload.model === "string" && { model: payload.model }),
  };
}

/** A failed turn's retry as it stands from here on. */
const retryNow = (record: TaskRecord, { payload }: StoredEvent, now: Partial<TurnRetry>) =>
  editTurn(record, text(payload, "turnId"), (turn) =>
    turn.retry === undefined ? turn : { ...turn, retry: { ...turn.retry, ...now } },
  );

// A slow connection can drop before the refreshed card follows the answer.
function settled(request: AgentRequest): AgentRequest {
  if (request.status === "open" || request.settledPrompt === undefined) return request;
  const { settledPrompt, byOwner: _, ...rest } = request;
  return { ...rest, prompt: settledPrompt };
}

const deliveryIn = ({ payload }: StoredEvent) =>
  payload.delivery as NonNullable<AgentRequest["delivery"]>;

/**
 * The record without the message. What was passed over above it now stands above the one after it,
 * or at the gap when it was the last above that.
 */
function withoutMessage(record: TaskRecord, messageId: string): TaskRecord {
  const at = record.messages.findIndex(({ id }) => id === messageId);
  if (at === -1) return record;
  const messages = record.messages.filter(({ id }) => id !== messageId);
  const above = record.skipped?.find(({ below }) => below === messageId);
  const next = messages[at]?.id;
  const { gap } = record;
  if (
    above !== undefined &&
    gap !== undefined &&
    record.messages[at]!.ordinal <= gap.after &&
    (messages[at]?.ordinal ?? Infinity) > gap.after
  ) {
    const passed = above.tooLarge && above.from;
    return {
      ...record,
      messages,
      skipped: record.skipped!.filter((each) => each !== above),
      ...(passed && { gap: { ...gap, passed } }),
    };
  }
  if (above === undefined || next === undefined) return { ...record, messages };
  // With something passed over above that one too, the two are one place, from the older on.
  const tooLarge = record.skipped!.some(
    (each) => each.tooLarge && (each === above || each.below === next),
  );
  const skipped = record.skipped!.flatMap((each) => {
    if (each !== above) return each.below === next ? [] : [each];
    const { tooLarge: _, ...from } = above;
    return [{ ...from, below: next, ...(tooLarge && { tooLarge: true as const }) }];
  });
  return { ...record, messages, skipped };
}

/**
 * The record with the message at the place it took as it went to its bot, if it took one (#6307).
 * What was passed over above it stays where it was.
 */
function placed(record: TaskRecord, id: string | undefined, ordinal: unknown): TaskRecord {
  const message = record.messages.find((each) => each.id === id);
  if (typeof ordinal !== "number" || message === undefined) return record;
  const left = withoutMessage(record, message.id);
  return { ...left, messages: [...left.messages, { ...message, ordinal }].sort(byOrdinal) };
}

const editRequest = (
  record: TaskRecord,
  payload: Payload,
  edit: (request: AgentRequest) => AgentRequest,
): TaskRecord => ({
  ...record,
  requests: change(
    record.requests,
    (request) =>
      request.turnId === text(payload, "turnId") && request.id === text(payload, "requestId"),
    (request) => settled(edit(request)),
  ),
});

/** The line the event says is undone, marked so, as the engine's projector marks its row. */
function lineUndone(
  record: TaskRecord,
  match: (line: NonNullable<Message["line"]>) => boolean,
  more: object = {},
) {
  return {
    ...record,
    messages: change(
      record.messages,
      (message) => message.line !== null && match(message.line),
      (message) => ({
        ...message,
        line: { ...message.line!, ...more, undone: true } as Message["line"],
      }),
    ),
  };
}

/** The proposal of the kind on the event's message, with the receipt the engine gives it now. */
function answered(
  record: TaskRecord,
  { payload }: StoredEvent,
  kind: "bot-team-proposed" | "bot-proposed",
): TaskRecord {
  const messageId = text(payload, "messageId");
  return {
    ...record,
    messages: change(
      record.messages,
      ({ id, line }) => id === messageId && line?.kind === kind,
      (message) => ({
        ...message,
        line: { ...message.line!, receipt: payload.receipt } as Message["line"],
      }),
    ),
  };
}

/**
 * A bot message begins now, or a steer is sent into its turn now, after every item its turn holds
 * (`TaskRecord.begun`), unless the record already knows the message: then where it began is known
 * already, or not at all.
 */
export function begin(record: TaskRecord, messageId: string, turnId: string): TaskRecord {
  if (
    record.begun?.[messageId] !== undefined ||
    record.live[messageId] !== undefined ||
    record.messages.some((message) => message.id === messageId)
  )
    return record;
  const items = record.items.filter((item) => item.turnId === turnId).map((item) => item.ordinal);
  return { ...record, begun: { ...record.begun, [messageId]: Math.max(0, ...items) } };
}

/** One an event kind; the kinds a transcript doesn't draw are left out. */
export const PROJECT: Record<string, Projector> = {
  "message.sent"(record, event) {
    const { payload } = event;
    const message: Message = {
      id: text(payload, "messageId"),
      taskId: event.taskId ?? "",
      role: text(payload, "role"),
      text: text(payload, "text"),
      status: typeof payload.status === "string" ? payload.status : "sent",
      turnId: typeof payload.turnId === "string" ? payload.turnId : null,
      // A steer is sent before the agent's program is given it (`message.handed`).
      ...(payload.status === "steered" ? { handed: false } : {}),
      fromBot: typeof payload.fromBot === "string" ? payload.fromBot : null,
      ...(typeof payload.fromTask === "string" ? { fromTask: payload.fromTask } : {}),
      ...(startedId(payload.fromMessage) ? { fromMessage: payload.fromMessage } : {}),
      file: null,
      files: Array.isArray(payload.files) ? (payload.files as Message["files"]) : [],
      links: Array.isArray(payload.links) ? (payload.links as Message["links"]) : [],
      checkInId: typeof payload.checkInId === "string" ? payload.checkInId : null,
      ...(payload.missedRun != null && {
        missedRun: payload.missedRun as NonNullable<Message["missedRun"]>,
      }),
      ...(payload.routineMade != null && {
        routineMade: payload.routineMade as NonNullable<Message["routineMade"]>,
      }),
      ...(typeof payload.runsUsed === "number" && { runsUsed: payload.runsUsed }),
      ...(payload.limitLowered != null && {
        limitLowered: payload.limitLowered as NonNullable<Message["limitLowered"]>,
      }),
      ...(payload.weekLowered != null && {
        weekLowered: payload.weekLowered as NonNullable<Message["weekLowered"]>,
      }),
      ...(payload.unfinished != null && {
        unfinished: payload.unfinished as NonNullable<Message["unfinished"]>,
      }),
      ...(payload.t3Code != null && {
        t3Code: payload.t3Code as NonNullable<Message["t3Code"]>,
      }),
      ...(payload.chatStopped != null && {
        chatStopped: payload.chatStopped as NonNullable<Message["chatStopped"]>,
      }),
      ...(payload.change != null && { change: payload.change as NonNullable<Message["change"]> }),
      line:
        typeof payload.line === "object" && payload.line !== null
          ? (payload.line as Message["line"])
          : null,
      reactions: [],
      ...(typeof payload.app === "string" && { app: payload.app }),
      ...(Array.isArray(payload.quotes) && {
        quotes: payload.quotes as NonNullable<Message["quotes"]>,
      }),
      ...(typeof payload.replyTo === "object" && payload.replyTo !== null
        ? { replyTo: payload.replyTo as NonNullable<Message["replyTo"]> }
        : {}),
      // As the engine keeps it: only a message a client sent has the command that sent it.
      commandId: payload.byClient === true ? commandIdOf(event.commandId) : null,
      createdAt: event.occurredAt,
      ordinal: Number(payload.ordinal),
      ...callsBeforeOf(payload.callsBefore),
      ...answersOf(payload.answers),
      ...callOf(payload.call),
      ...handedToOf(payload.handedTo),
      ...(payload.from != null && { from: payload.from as NonNullable<Message["from"]> }),
      ...(payload.via != null && { via: payload.via as NonNullable<Message["via"]> }),
      ...(payload.notAtReset === true && { notAtReset: true as const }),
      ...(payload.cantChange === true && { cantChange: true as const }),
      ...(payload.directInstruction === true && { directInstruction: true as const }),
    };
    const at =
      message.status === "steered" && message.turnId !== null
        ? begin(record, message.id, message.turnId)
        : record;
    const next = { ...at, messages: [...at.messages, message].sort(byOrdinal) };
    const { startsTurn } = payload;
    return typeof startsTurn === "string" ? queue(next, event, startsTurn, message.id) : next;
  },
  /** The emoji a person put on a message, and with a team everyone's, all of them as they are now. */
  "message.reacted"(record, event) {
    const { payload } = event;
    const reactions = Array.isArray(payload.reactions) ? (payload.reactions as string[]) : [];
    const reactedBy = payload.reactedBy as Message["reactedBy"];
    return {
      ...record,
      messages: change(
        record.messages,
        (message) => message.id === text(payload, "messageId"),
        ({ reactedBy: _, ...message }) => ({
          ...message,
          reactions,
          ...(reactedBy && { reactedBy }),
        }),
      ),
    };
  },
  /** A file a bot's agent handed over: a whole bot message that carries it. */
  "file.sent"(record, event) {
    const { payload } = event;
    const message: Message = {
      id: text(payload, "messageId"),
      taskId: event.taskId ?? "",
      role: "bot",
      text: text(payload, "text"),
      status: "whole",
      turnId: typeof payload.turnId === "string" ? payload.turnId : null,
      fromBot: null,
      file: payload.file as Message["file"],
      ...(typeof payload.fromTask === "string" ? { fromTask: payload.fromTask } : {}),
      files: [],
      links: [],
      checkInId: null,
      line: null,
      reactions: [],
      commandId: null,
      createdAt: event.occurredAt,
      ordinal: Number(payload.ordinal),
    };
    return { ...record, messages: [...record.messages, message].sort(byOrdinal) };
  },
  "file.app"(record, { payload: { fileId, app } }) {
    return {
      ...record,
      messages: change(
        record.messages,
        (message) => message.file !== null && message.file.id === fileId,
        (message) => {
          const { app: _, ...file } = message.file!;
          return { ...message, file: typeof app === "string" ? { ...file, app } : file };
        },
      ),
    };
  },
  /** A page of an imported chat: finished turns, their messages and work items, as stored. */
  "import.messages"(record, event) {
    const { turns, messages, items, results } = event.payload as Record<string, Payload[]>;
    const taskId = event.taskId ?? "";
    const ends = new Map<string, number>();
    const ended = (turnId: string, at: number) =>
      ends.set(turnId, Math.max(ends.get(turnId) ?? at, at));
    const made: Turn[] = (turns ?? []).map((each) => {
      const at = Number(each.at);
      ended(String(each.id), at);
      return {
        ...queuedTurn(event, String(each.id), String(each.messageId)),
        status: "finished",
        createdAt: at,
        startedAt: at,
        endedAt: at,
        // As the engine reads it: a turn with a work item reached the agent.
        handed: (items ?? []).some((item) => String(item.turnId) === String(each.id)),
      };
    });
    const written: Message[] = (messages ?? []).map((each) => {
      const turnId = each.turnId === null ? null : String(each.turnId);
      if (turnId !== null) ended(turnId, Number(each.at));
      return {
        id: String(each.id),
        taskId,
        role: String(each.role),
        text: String(each.text),
        status: String(each.status),
        turnId,
        fromBot: null,
        file: null,
        files: [],
        links: [],
        checkInId: null,
        line: null,
        reactions: [],
        commandId: null,
        ...(each.from != null && { from: each.from as NonNullable<Message["from"]> }),
        ...(each.writerUnknown === true && { writerUnknown: true as const }),
        ...(each.broughtOver === true && { broughtOver: true as const }),
        ...(each.role === "bot" && { importedReply: true as const }),
        createdAt: Number(each.at),
        ordinal: Number(each.ordinal),
      };
    });
    const added: WorkItem[] = [...record.items];
    for (const each of items ?? []) {
      const turnId = String(each.turnId);
      const last = Math.max(0, ...added.filter((i) => i.turnId === turnId).map((i) => i.ordinal));
      const call = { id: String(each.id), kind: "tool_call", title: String(each.title) };
      const service = serviceOfCall(call);
      added.push({
        ...call,
        ...(service === undefined ? {} : { service }),
        turnId,
        taskId,
        status: "completed",
        detail: null,
        ordinal: last + 1,
      });
      ended(turnId, Number(each.at));
    }
    let all: readonly WorkItem[] = added;
    for (const each of results ?? []) {
      const turnId = String(each.turnId);
      const id = String(each.id);
      all = change(
        all,
        (item) => item.turnId === turnId && item.id === id,
        (item) => ({ ...item, status: String(each.status), detail: each.text }),
      );
      ended(turnId, Number(each.at));
    }
    const finish = (turn: Turn): Turn => {
      const at = ends.get(turn.id);
      return at === undefined ? turn : { ...turn, endedAt: Math.max(turn.endedAt ?? at, at) };
    };
    return {
      ...record,
      messages: [...record.messages, ...written].sort(byOrdinal),
      turns: [...record.turns, ...made].map(finish),
      items: all,
    };
  },
  "bot.make.undone": (record, event) =>
    lineUndone(
      record,
      (line) => line.kind === "bot-made" && line.makeId === text(event.payload, "makeId"),
    ),
  "bot.rename.undone": (record, event) =>
    lineUndone(
      record,
      (line) => line.kind === "bot-renamed" && line.renameId === text(event.payload, "renameId"),
    ),
  "bot.runs-on.undone": (record, event) =>
    lineUndone(
      record,
      (line) =>
        line.kind === "runs-on-changed" && line.changeId === text(event.payload, "changeId"),
    ),
  "subscription.add.undone": (record, event) =>
    lineUndone(
      record,
      (line) => line.kind === "subscription-added" && line.addId === text(event.payload, "addId"),
    ),
  "checkin.line.undone": (record, event) =>
    lineUndone(
      record,
      (line) =>
        line.kind === "routine-changed" && line.changeId === text(event.payload, "changeId"),
    ),
  "skill.undone": (record, event) =>
    lineUndone(
      record,
      (line) => line.kind === "skill-learned" && line.changeId === text(event.payload, "changeId"),
    ),
  // A press on a proposal's card was taken: its receipt on the card's line, as the engine's
  // projector writes it, once.
  "brief.proposal.receipt": (record, event) => {
    const messageId = text(event.payload, "messageId");
    const receipt = event.payload.receipt as Extract<
      NonNullable<Message["line"]>,
      { kind: "brief-proposed" }
    >["receipt"];
    return {
      ...record,
      messages: change(
        record.messages,
        (message) =>
          message.id === messageId &&
          message.line?.kind === "brief-proposed" &&
          (message.line.receipt ?? null) === null,
        (message) => ({ ...message, line: { ...message.line!, receipt } as Message["line"] }),
      ),
    };
  },
  // The same for a proposed bot team's card, once the team was saved from it, and for a suggested
  // bot's, once it was made from it.
  "botTeam.proposal.receipt": (record, event) => answered(record, event, "bot-team-proposed"),
  "bot.proposal.receipt": (record, event) => answered(record, event, "bot-proposed"),
  // A newer write of the setting a bot's line changed: the line's Undo is gone.
  "setting.replaced": (record, event) => {
    const messageId = text(event.payload, "messageId");
    const replacedBy = text(event.payload, "by");
    return {
      ...record,
      messages: change(
        record.messages,
        (message) => message.id === messageId && message.change !== undefined,
        (message) => ({ ...message, change: { ...message.change!, replacedBy } }),
      ),
    };
  },
  // A bot's change to one of the person's settings, undone: its line says so, and the lines only
  // that change or its Undo had replaced can be undone again, as the engine's projector keeps them.
  "setting.undone": (record, event) => {
    const changeId = text(event.payload, "changeId");
    const by = new Set([changeId, event.commandId]);
    return {
      ...record,
      messages: change(
        record.messages,
        (message) =>
          message.change !== undefined &&
          (message.change.changeId === changeId ||
            (message.change.replacedBy !== undefined && by.has(message.change.replacedBy))),
        (message) => {
          const { replacedBy: _, ...kept } = message.change!;
          return {
            ...message,
            change:
              kept.changeId === changeId
                ? { ...kept, undone: true, undoneText: text(event.payload, "undoneText") }
                : kept,
          };
        },
      ),
    };
  },
  "bot.setting.undone": (record, event) =>
    lineUndone(
      record,
      (line) =>
        line.kind === "bot-setting-changed" && line.changeId === text(event.payload, "changeId"),
    ),
  "computer.level.undone": (record, event) =>
    lineUndone(
      record,
      (line) => line.kind === "mac-view-only" && line.changeId === text(event.payload, "changeId"),
    ),
  // With the level that applies from the Undo, as the projector keeps it; an engine from before it
  // says none, and the line keeps the one it named.
  "bot.run-setting.undone": (record, event) => {
    const { fromShown } = event.payload;
    const changeId = text(event.payload, "changeId");
    const undone = lineUndone(
      record,
      (line) => line.kind === "run-setting-changed" && line.changeId === changeId,
      typeof fromShown === "string" || fromShown === null ? { fromShown } : {},
    );
    return {
      ...undone,
      messages: change(
        undone.messages,
        ({ limitLowered, weekLowered }) => (limitLowered ?? weekLowered)?.changeId === changeId,
        ({ limitLowered, weekLowered, ...message }) => ({
          ...message,
          ...(limitLowered && { limitLowered: { ...limitLowered, undone: true } }),
          ...(weekLowered && { weekLowered: { ...weekLowered, undone: true } }),
        }),
      ),
    };
  },
  "turn.queued": (record, event) =>
    queue(record, event, text(event.payload, "turnId"), text(event.payload, "messageId")),
  // It can't run on what it was sent for, so it asks (`Turn.meantFor`).
  "turn.held": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({
      ...turn,
      meantFor: event.payload.meantFor as MeantFor,
    })),
  // Sent with what its bot runs on now: that computer is the one it waits for.
  "turn.rebound": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => {
      const { worksOn: _, ...rest } = asksNoMore(turn);
      const { worksOn } = event.payload;
      const now = { ...rest, ...runsOnOf(event.payload) };
      return typeof worksOn === "string" ? { ...now, worksOn } : now;
    }),
  "turns.woken": (record, event) =>
    (event.payload.turnIds as string[]).reduce((now, id) => editTurn(now, id, asksNoMore), record),
  "turn.began"(record, event) {
    const turnId = text(event.payload, "turnId");
    const began = editTurn(record, turnId, ({ subscriptionId: _subscription, ...turn }) => ({
      ...attempt(asksNoMore(turn), event.payload),
      ...runsOnOf(event.payload),
      status: "running",
      startedAt: event.occurredAt,
      canSteer: event.payload.canSteer === true,
      ...ranOn(event.payload, turn),
      handed: handedBy(event.payload, turn),
    }));
    const own = record.turns.find((turn) => turn.id === turnId)?.messageId;
    return placed(began, own, event.payload.ordinal);
  },
  // Begun on a machine whose link went before its message was given: it waits for that machine
  // again, as a message sent while it was away does, and nothing of it ran.
  "turn.requeued": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({
      ...turn,
      status: "queued",
      startedAt: null,
      canSteer: false,
    })),
  // A put-back turn's new attempt began: nothing an earlier attempt streamed stays, as its replies
  // are under ids of the attempt's own (`<turn>~<attempt>/…`, the first attempt's `<turn>/…`).
  "turn.resumed"(record, event) {
    const turnId = text(event.payload, "turnId");
    const generation = Number(event.payload.generation);
    if (!Number.isSafeInteger(generation) || generation < 2) return record;
    const own = `${turnId}~${generation}/`;
    const earlier = Object.values(record.live).filter(
      (piece) => piece.turnId === turnId && !piece.messageId.startsWith(own),
    );
    const resumed = editTurn(record, turnId, (turn) => attempt(turn, event.payload));
    if (earlier.length === 0) return resumed;
    const live = { ...record.live };
    for (const piece of earlier) delete live[piece.messageId];
    return { ...resumed, live };
  },
  // What a restart did to the turn, told on its own: a put-back turn its agent took again.
  "turn.recovery": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({
      ...turn,
      ...recoveryBy(event.payload, turn),
    })),
  // The turn's message was given to the agent's program: from here it can't be removed.
  "turn.handed": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({ ...turn, handed: true })),
  "handoff.target"(record, { payload }) {
    const { targetState } = payload;
    if (!isTargetState(targetState) || !startedId(payload.taskId)) return record;
    const items = change(
      record.items,
      (item) => item.startedTaskId === payload.taskId,
      (item): WorkItem => {
        const next = { ...item, targetState };
        // Deleted, its run goes with it, as a reread says.
        if (targetState === "gone") delete next.targetEnd;
        else if (isTargetEnd(payload.targetEnd)) next.targetEnd = payload.targetEnd;
        return next;
      },
    );
    // A person's message sent straight to that task's bot: what has become of it, the same way.
    const messages = change(
      record.messages,
      (message) => message.handedTo?.taskId === payload.taskId,
      (message): Message => {
        const { end: was, ...handedTo } = message.handedTo!;
        const end = isHandedEnd(payload.targetEnd) ? payload.targetEnd : was;
        const kept = targetState !== "gone" && end !== undefined;
        return { ...message, handedTo: { ...handedTo, state: targetState, ...(kept && { end }) } };
      },
    );
    if (items === record.items && messages === record.messages) return record;
    return { ...record, items, messages };
  },
  /**
   * What a person's Stop of the turn did to a run its `message_bot` call started: kept in the
   * order first told, each later word replacing its own.
   */
  "handoff.stop"(record, event) {
    const told = {
      taskId: text(event.payload, "taskId"),
      botId: text(event.payload, "botId"),
      stop: event.payload.stop as HandoffStop,
    };
    const next = editTurn(record, text(event.payload, "turnId"), (turn) => {
      const known = turn.handoffs ?? [];
      const handoffs = known.some((each) => each.taskId === told.taskId)
        ? known.map((each) => (each.taskId === told.taskId ? told : each))
        : [...known, told];
      return { ...turn, handoffs };
    });
    if (told.stop !== "cancelled") return next;
    // Cancelled before it began, that run has no end of its own to be told.
    const items = change(
      next.items,
      (item) => item.startedTaskId === told.taskId,
      (item): WorkItem => ({ ...item, targetEnd: "stopped" }),
    );
    return items === next.items ? next : { ...next, items };
  },
  /** With `reason` `limit` when the engine stopped it at its turn limit, not a person. */
  "turn.stopping": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({
      ...turn,
      stopRequested: true,
      handed: handedBy(event.payload, turn),
      stopReason: event.payload.reason === "limit" ? "limit" : null,
    })),
  "turn.ended"(record, event) {
    const { payload } = event;
    const turnId = text(payload, "turnId");
    const over = ({
      ranModel: _model,
      ranEffort: _effort,
      runsOn: _on,
      fast: _fast,
      ...turn
    }: Turn) => turn;
    const ended = editTurn(record, turnId, (turn) => ({
      ...over(asksNoMore(turn)),
      status: payload.status as Turn["status"],
      ...(payload.status === "finished" && payload.noBrief === true && { noBrief: true as const }),
      endedAt: event.occurredAt,
      failureKind: orNull(payload.failureKind),
      failureMessage: orNull(payload.failureMessage),
      resetsAt: orNull(payload.resetsAt),
      ...(typeof payload.failureChoice === "string" && payload.failureChoice !== ""
        ? { failureChoice: payload.failureChoice }
        : {}),
      ...(typeof payload.failureDetail === "string" && payload.failureDetail !== ""
        ? { failureDetail: payload.failureDetail }
        : {}),
      ...ranOn(payload, turn),
      ...runReport(
        payload.ranModel,
        payload.ranEffort,
        ranOn(payload, turn).subscriptionId !== undefined,
      ),
      handed: handedBy(payload, turn),
      stopReason: payload.stopReason === "limit" ? "limit" : null,
      ...recoveryBy(payload, turn),
    }));
    // Whatever the turn left open ends with it, but a question: it never expires.
    return {
      ...ended,
      items: change(
        ended.items,
        (item) => item.turnId === turnId && item.status === "running",
        // What it asked goes with it unless it had started the bot's task, as a reread says.
        (item) => {
          const next = { ...item, status: "interrupted", endedAt: event.occurredAt };
          return item.startedTaskId === undefined ? asking(next, {}) : next;
        },
      ),
      requests: change(
        ended.requests,
        (request) =>
          request.turnId === turnId && request.status === "open" && request.kind === "approval",
        // As the engine marks it: an approval its restart closed says so.
        (request) =>
          settled({
            ...request,
            status: "closed",
            ...(payload.failureKind === "engine-restarted"
              ? { closedByRestart: true as const }
              : {}),
          }),
      ),
      messages: change(
        ended.messages,
        (message) =>
          message.turnId === turnId &&
          ((message.role === "bot" && message.status === "streaming") ||
            (message.answers?.turnId === turnId &&
              message.answers.requestId === payload.answeredRequest &&
              typeof payload.replyId === "string")),
        (message) =>
          message.answers && typeof payload.replyId === "string"
            ? { ...message, answers: { ...message.answers, replyId: payload.replyId } }
            : { ...message, status: "whole" },
      ),
    };
  },
  /** Its message waits for its plan's reset, went again then, or didn't (`atResetOf`). */
  "turn.retry.scheduled": (record, { payload }) =>
    editTurn(record, text(payload, "turnId"), (turn) => ({
      ...turn,
      retry: {
        at: Number(payload.at),
        subscriptionId: text(payload, "subscriptionId"),
        state: "scheduled",
      },
    })),
  "turn.retry.queued": (record, event) =>
    retryNow(record, event, {
      state: "queued",
      ...(typeof event.payload.triedAt === "number" && { triedAt: event.payload.triedAt }),
    }),
  "turn.retry.cancelled": (record, event) =>
    retryNow(record, event, {
      state: "cancelled",
      why: text(event.payload, "why") as RetryWhy,
      ...(event.payload.week !== undefined && {
        week: event.payload.week as NonNullable<TurnRetry["week"]>,
      }),
    }),
  "turn.cancelled"(record, event) {
    const turnId = text(event.payload, "turnId");
    const turns = record.turns.filter((turn) => turn.id !== turnId);
    // An answer an archive set aside stays, its question answered, as the engine keeps it.
    if (event.payload.answerKept === true) return { ...record, turns };
    const messageId = text(event.payload, "messageId");
    const answers = record.messages.find((message) => message.id === messageId)?.answers;
    // An answer the agent never had: its question is open again, as the engine's projector keeps it.
    const reopened =
      answers === undefined
        ? record
        : editRequest(record, { ...answers }, (request) => {
            if (request.status !== "answered") return request;
            const { answeredAt: _, answeredBy: __, ...open } = request;
            return { ...open, status: "open", answer: null };
          });
    return { ...withoutMessage(reopened, messageId), turns };
  },
  "message.steered"(record, event) {
    const { payload } = event;
    const messageId = text(payload, "messageId");
    const told = placed(record, messageId, payload.ordinal);
    return {
      ...told,
      turns: record.turns.filter((turn) => turn.id !== text(payload, "queuedTurnId")),
      messages: change(
        told.messages,
        (message) => message.id === messageId,
        ({ handedAt: _, ...message }) => ({
          ...message,
          status: "steered",
          turnId: text(payload, "turnId"),
          handed: false,
          toldAt: event.occurredAt,
          ...callsBeforeOf(payload.callsBefore),
        }),
      ),
    };
  },
  // A steer given to the agent's program in its turn: from here it is part of that turn.
  "message.handed"(record, event) {
    const messageId = text(event.payload, "messageId");
    const messages = change(
      record.messages,
      (message) => message.id === messageId && message.status === "steered" && !message.handed,
      ({ toldAt: _, ...message }) => ({ ...message, handed: true, handedAt: event.occurredAt }),
    );
    return messages === record.messages ? record : { ...record, messages };
  },
  // The link as the engine wrote it: unlinked, with when, whatever the task has become.
  "message.unlinked"(record, event) {
    const { payload } = event;
    const link = payload.link as TaskLink;
    return {
      ...record,
      messages: change(
        record.messages,
        (message) => message.id === text(payload, "messageId"),
        (message) => ({
          ...message,
          links: message.links.map((each) => (each.taskId === link.taskId ? link : each)),
        }),
      ),
    };
  },
  "turn.moved-first"(record, event) {
    const behind = (event.payload.behind ?? []) as string[];
    const moved = behind.flatMap((id) => record.turns.filter((turn) => turn.id === id));
    const kept = record.turns.filter((turn) => !behind.includes(turn.id));
    return { ...record, turns: [...kept, ...moved] };
  },
  "bot.message"(record, event) {
    const { payload } = event;
    const id = text(payload, "messageId");
    const known = record.messages.find((message) => message.id === id);
    if (
      known !== undefined &&
      (known.status !== "streaming" || known.role !== "bot" || known.turnId !== payload.turnId)
    )
      return record;
    const begun = begin(record, id, text(payload, "turnId"));
    const message: Message = {
      id,
      taskId: event.taskId ?? "",
      role: "bot",
      text: text(payload, "text"),
      status: text(payload, "status"),
      turnId: text(payload, "turnId"),
      fromBot: null,
      file: null,
      files: [],
      links: [],
      checkInId: known?.checkInId ?? null,
      line: known?.line ?? null,
      reactions: known?.reactions ?? [],
      ...(known?.reactedBy && { reactedBy: known.reactedBy }),
      commandId: null,
      createdAt: known?.createdAt ?? event.occurredAt,
      ordinal: known?.ordinal ?? Number(payload.ordinal),
      ...callsBeforeOf(payload.callsBefore ?? known?.callsBefore),
      // A reply's call is fixed by its first piece, and what was heard of it stays as told.
      ...callOf(known === undefined ? payload.call : known.call),
      ...threadOf(known === undefined ? payload.thread : known.thread),
      ...(known?.heardUpTo === undefined ? {} : { heardUpTo: known.heardUpTo }),
      ...(known?.progress && { progress: true }),
      // As the engine's projector keeps it: a brief comes with the reply's first row, and stays.
      ...briefOf(known === undefined ? payload.brief : known.brief),
    };
    const others = record.messages.filter((each) => each.id !== id);
    return { ...begun, messages: [...others, message].sort(byOrdinal) };
  },
  "message.progress"(record, event) {
    const ids = new Set(event.payload.messageIds as string[]);
    const messages = change(
      record.messages,
      (message) => ids.has(message.id),
      ({ progress: _, ...message }) =>
        event.payload.progress === true ? { ...message, progress: true as const } : message,
    );
    return messages === record.messages ? record : { ...record, messages };
  },
  "item.changed"(record, event) {
    const { payload } = event;
    const turnId = text(payload, "turnId");
    const id = text(payload, "itemId");
    const fields = {
      kind: text(payload, "kind"),
      status: text(payload, "status"),
      title: text(payload, "title"),
      detail: payload.detail ?? null,
      ...startedTask(payload),
      // As the projector keeps them: an event that carries none leaves the earlier ones.
      ...(Array.isArray(payload.changes) ? { changes: payload.changes as TaskChange[] } : {}),
      ...(Array.isArray(payload.filesRead)
        ? { filesRead: payload.filesRead as ReferenceRead[] }
        : {}),
      ...serviceCallOf(payload),
      ...doesIn(payload),
    };
    // The first the engine said holds, as its projector keeps it; an event without one leaves it.
    const engine = engineCallOf(payload);
    // The times the engine's projector keeps: a start only when first seen running, and the
    // first time it was seen not running.
    const running = fields.status === "running";
    const ended = running ? {} : { endedAt: event.occurredAt };
    const known = record.items.find((item) => item.turnId === turnId && item.id === id);
    if (known !== undefined) {
      const items = change(
        record.items,
        (item) => item === known,
        (item) => ({
          ...asking(item, payload),
          ...fields,
          ...(item.engineTool === undefined ? engine : {}),
          ...(item.engineTool !== undefined &&
          item.engineTitle === undefined &&
          engine.engineTool === item.engineTool &&
          engine.engineTitle !== undefined
            ? { engineTitle: engine.engineTitle }
            : {}),
          ...(item.engineTool !== undefined &&
          engine.engineTool === item.engineTool &&
          engine.existed === true
            ? { existed: true as const }
            : {}),
          ...(item.engineTool !== undefined &&
          engine.engineTool === item.engineTool &&
          engine.mayBeSaved === true
            ? { mayBeSaved: true as const }
            : {}),
          ...(item.engineTool !== undefined &&
          engine.engineTool === item.engineTool &&
          engine.refused === true
            ? {
                refused: true as const,
                ...(engine.refusedFiles === undefined ? {} : { refusedFiles: engine.refusedFiles }),
              }
            : {}),
          ...(item.endedAt === undefined ? ended : {}),
        }),
      );
      return { ...record, items };
    }
    const last = Math.max(
      0,
      ...record.items.filter((i) => i.turnId === turnId).map((i) => i.ordinal),
    );
    const t3Call = record.t3Calls?.[itemKey(turnId, id)];
    const item = asking(
      {
        id,
        turnId,
        taskId: event.taskId ?? "",
        ...fields,
        ...engine,
        ...(t3Call === undefined ? {} : { t3Call }),
        ordinal: last + 1,
        ...(running ? { startedAt: event.occurredAt } : ended),
      },
      payload,
    );
    return { ...record, items: [...record.items, item] };
  },
  /** What became of a send or a start in T3 Code, on its call's item, which it may come before. */
  "t3.call.changed"(record, event) {
    const { payload } = event;
    const { turnId, itemId } = payload;
    // Not tied to its call yet: the engine sends it again, whole, once it is.
    if (typeof turnId !== "string" || typeof itemId !== "string") return record;
    const t3Call = t3CallOf(payload);
    const items = change(
      record.items,
      (item) => item.turnId === turnId && item.id === itemId,
      (item) => ({ ...item, t3Call }),
    );
    if (items !== record.items) return { ...record, items };
    return { ...record, t3Calls: { ...record.t3Calls, [itemKey(turnId, itemId)]: t3Call } };
  },
  "request.changed"(record, event) {
    const { payload } = event;
    const action = payload.action as RequestAction | undefined;
    if (
      payload.status === "answered" &&
      (action?.macAccess === "granted" || action?.macControl === "given")
    )
      return editRequest(record, payload, (request) =>
        request.status === "answered" ? { ...request, action } : request,
      );
    const turnId = text(payload, "turnId");
    const id = text(payload, "requestId");
    let next = record;
    if (!record.requests.some((request) => request.turnId === turnId && request.id === id)) {
      const request: AgentRequest = {
        id,
        turnId,
        taskId: event.taskId ?? "",
        kind: payload.kind === "approval" ? "approval" : "question",
        prompt: text(payload, "prompt"),
        options: (payload.options ?? []) as AgentRequest["options"],
        status: "open",
        answer: null,
        createdAt: event.occurredAt,
        ...(payload.action === undefined ? {} : { action: payload.action as RequestAction }),
        ...(typeof payload.itemId === "string" ? { itemId: payload.itemId } : {}),
        ...(typeof payload.text === "string" ? { text: payload.text } : {}),
        ...(payload.textCut === true ? { textCut: true as const } : {}),
        ...(payload.secret === true ? { secret: true as const } : {}),
        ...(payload.optionsOnly === true ? { optionsOnly: true as const } : {}),
        ...(payload.several === true ? { several: true as const } : {}),
        ...(payload.stopAsking === "asked" ? { stopAsking: "asked" as const } : {}),
        ...(payload.byOwner === true ? { byOwner: true as const } : {}),
        ...(typeof payload.settledPrompt === "string" && { settledPrompt: payload.settledPrompt }),
        ...(payload.t3Code === "send" || payload.t3Code === "start"
          ? { t3Code: payload.t3Code }
          : {}),
        ...(Array.isArray(payload.files) ? { files: payload.files as AskedFile[] } : {}),
        ...(payload.routineTarget === "one-task" || payload.routineTarget === "new-task"
          ? { routineTarget: payload.routineTarget }
          : {}),
        ...(payload.toBot == null
          ? {}
          : { toBot: payload.toBot as NonNullable<AgentRequest["toBot"]> }),
        ...(payload.you === undefined
          ? {}
          : { you: payload.you as NonNullable<AgentRequest["you"]> }),
        ...(Array.isArray(payload.canAnswer)
          ? { canAnswer: payload.canAnswer as PersonShown[] }
          : {}),
        ...(payload.ownerOnly === true ? { ownerOnly: true as const } : {}),
        ...(payload.ruleAsked === true ? { ruleAsked: true as const } : {}),
      };
      next = { ...record, requests: [...record.requests, request] };
    } else if (action?.mail !== undefined) {
      // What became of an email a bot asked to send, as the engine recorded it.
      next = editRequest(record, payload, (request) => ({ ...request, action }));
    } else if (action?.accessEnded === true) {
      // The bot's access ended under the card of a draft, which closed it.
      next = editRequest(record, payload, (request) =>
        request.status === "open" ? { ...request, action } : request,
      );
    } else if (payload.stopAsking === "changed") {
      // The setting it asks about was changed elsewhere, which closed it.
      next = editRequest(record, payload, (request) => ({ ...request, stopAsking: "changed" }));
    }
    // And of one from an account that isn't this person's: its state alone.
    const mailState = MAIL_STATES.find((state) => state === payload.mailState);
    if (mailState !== undefined)
      next = editRequest(next, payload, (request) => ({ ...request, mailState }));
    // The agent stopped waiting: an approval is closed, a question stays open (it never expires).
    const status = text(payload, "status");
    if (status !== "answered" && status !== "dismissed") return next;
    return editRequest(next, payload, (request) =>
      request.status === "open" && (status === "answered" || request.kind === "approval")
        ? {
            ...request,
            status: status === "answered" ? "answered" : "closed",
            ...(payload.unanswered === true ? { unanswered: true as const } : {}),
          }
        : request,
    );
  },
  "request.answered": (record, event) =>
    editRequest(record, event.payload, (request) => ({
      ...request,
      status: "answered",
      answer: event.payload.answer,
      answeredAt: event.occurredAt,
      ...(event.payload.delivery !== undefined && { delivery: deliveryIn(event) }),
      ...(event.payload.answeredBy != null && {
        answeredBy: event.payload.answeredBy as NonNullable<AgentRequest["answeredBy"]>,
      }),
    })),
  /** What became of a private answer. `reopened`: its program never got it, so it is asked again. */
  "request.delivery": (record, event) =>
    editRequest(record, event.payload, (request) => {
      const delivery = deliveryIn(event);
      if (event.payload.reopened !== true || request.status !== "answered")
        return { ...request, delivery };
      const { answeredAt: _, answeredBy: __, ...open } = request;
      return { ...open, status: "open", answer: null, delivery };
    }),
  "request.closed": (record, event) =>
    editRequest(record, event.payload, (request) =>
      request.status === "open" || request.status === "answered"
        ? { ...request, status: "closed" }
        : request,
    ),
  /** The person's accounts were closed for the chat of an open card: no yes to it does that now. */
  "request.accounts-closed": (record, event) =>
    editRequest(record, event.payload, ({ action, ...request }) => {
      const { closesAccounts: _, ...rest } = action ?? {};
      return {
        ...request,
        ...(action !== undefined && { action: rest as RequestAction }),
        accountsClosed: true,
      };
    }),
  /** The task and all it held are gone from the engine. */
  "task.deleted": (record) => ({
    ...record,
    task: null,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
    ...(record.calls === undefined ? {} : { calls: [] }),
  }),
  "request.skipped": (record, event) =>
    editRequest(record, event.payload, (request) => ({ ...request, status: "skipped" })),

  /** A call with the task's bot, from its start: on, no subject yet and no feedback. */
  "call.started"(record, event) {
    const { payload } = event;
    const id = text(payload, "callId");
    if (record.calls?.some((call) => call.id === id)) return record;
    const call: Call = {
      id,
      taskId: event.taskId ?? "",
      botId: text(payload, "botId"),
      startedAt: event.occurredAt,
      endedAt: null,
      ended: null,
      incomplete: false,
      subject: null,
      speech: "local",
      voice: typeof payload.voice === "string" ? payload.voice : null,
      pace: typeof payload.pace === "number" ? payload.pace : 1,
      feedback: null,
      ...(typeof payload.yours === "boolean" && { yours: payload.yours }),
    };
    const commandId = commandIdOf(event.commandId);
    return {
      ...record,
      calls: keptCalls([...(record.calls ?? []), call]),
      ...(commandId && { lastCallStart: { commandId, callId: id } }),
    };
  },
  "call.ended": (record, event) =>
    editCall(record, event, (call) => ({
      ...call,
      endedAt: event.occurredAt,
      ended: event.payload.ended === "disconnected" ? "disconnected" : "hung-up",
      incomplete: event.payload.incomplete === true,
    })),
  /** What the person heard of a reply, kept on it whole; with `incomplete`, the call is cut. */
  "call.heard"(record, event) {
    const { payload } = event;
    const upTo = payload.upTo;
    const heard =
      typeof upTo !== "number"
        ? record
        : {
            ...record,
            messages: change(
              record.messages,
              (message) => message.id === text(payload, "messageId"),
              (message) => (message.heardUpTo === upTo ? message : { ...message, heardUpTo: upTo }),
            ),
          };
    return payload.incomplete === true
      ? editCall(heard, event, (call) => (call.incomplete ? call : { ...call, incomplete: true }))
      : heard;
  },
  "call.incomplete": (record, event) =>
    editCall(record, event, (call) => (call.incomplete ? call : { ...call, incomplete: true })),
  "call.named": (record, event) =>
    editCall(record, event, (call) => ({ ...call, subject: text(event.payload, "subject") })),
  "call.rated": (record, event) =>
    editCall(record, event, (call) => {
      const { feedback } = event.payload;
      return { ...call, feedback: feedback === "good" || feedback === "bad" ? feedback : null };
    }),
};
