import {
  ALLOW_ALWAYS,
  ALLOW_LASTING,
  ALLOW_ON,
  ALLOW_ONCE,
  DECLINES,
  allowedOf,
  CARD_TEXT_MAX_CHARS,
  cleanText,
  commandsSent,
  COPILOT,
  FOLDER_PARTS,
  ownCommandIn,
  ruledOut,
  sameAllowed,
} from "@clawtrate/agents";
import { APP_GONE } from "../apps/apps.ts";
import { APPS_OFF } from "../apps/on.ts";
import { runsCommand } from "../bots/agent-commands.ts";
import { doesByItself } from "../bots/ask-words.ts";
import { ownerTold } from "../bots/changes.ts";
import { putOnAllowed } from "../bots/allowed.ts";
import { macControlRefusal } from "../bots/mac-level.ts";
import { answerStopAsking, stopAskingRefusal } from "../bots/stop-asking.ts";
import { stoppedIn, waitsAgain } from "../bots/team-stop.ts";
import { CALL_OVER, finishedCut, NO_CALL } from "../calls/record.ts";
import { DECLINE, ENGINE_CARD, letInByYes } from "../chat/tables.ts";
import { hasAccountsToClose, ONLY_THEIRS } from "../chat/work.ts";
import { scheduledTeamOf, teamRunRefusal } from "../checkins/team-target.ts";
import { cantPassOnTo, keptFromBot } from "../connections/google-models.ts";
import { mailChanged } from "../connections/record.ts";
import { messageQuotes } from "./quotes.ts";
import { askedOfCall, keptInput, type Asked } from "./call-asked.ts";
import { answerStart, taskResult } from "./task-result.ts";
import { runUsed, type RunUsed } from "./usage.ts";
import { firstMessageOf } from "./first-message.ts";
import {
  asksForWords,
  carried,
  type From,
  stoppedBy,
  waitsForStart,
  wordsMayJoin,
  workIn,
} from "./speaker.ts";
import { personPastWeek } from "./week-limit.ts";
import {
  cancelled,
  cancelRetriesForMessage,
  deleteAttempts,
  folderHolds,
  retryMayCome,
  whyNeverRetried,
} from "./retry.ts";
import { isId as isModelId, type KeptModel } from "../agents/models.ts";
import {
  cutAtWord,
  NAME_FROM_MESSAGES,
  TITLE_MAX_CHARS,
  titleEvents,
  UNTITLED,
} from "../tasks/commands.ts";
import { emojiOf, giverOf, type KeptReaction, marksOf } from "../tasks/marks.ts";
import { FOLDER_HELD_LINE } from "../tasks/shown.ts";
import { stillHere, writesIn } from "../devices/writes.ts";
import type { Said } from "../earlier-answers.ts";
import { senderOf } from "./sender.ts";
import { asOne, goesWhole, saidIntoRun } from "./again.ts";
import { wasInstruction } from "./repeats-answer.ts";
import { t3ClosedItem, t3LeftCalls } from "../t3code/record.ts";
import { botNamed, MAX_REPLY_CHARS } from "../tools/message-bot.ts";
import { answersReply } from "../tools/record.ts";
import { retriedTurns } from "../tools/tool.ts";
import { typingStopped } from "../tools/computer-words.ts";
import { mailFiles, messageFiles, type NamedFile, ownFiles } from "../tools/put.ts";
import {
  AGENT_NAMES,
  AGENTS,
  type BotAgent,
  LINE_SKILL_CHARS,
  LINE_TOOL_SERVER_CHARS,
  LINE_BLOCKED_CHARS,
  blockedText,
  LINE_WARNING_CHARS,
  LINK_ARCHIVED,
  LINK_GONE,
  LINK_NOT_A_LIST,
  LINK_NOT_YOURS,
  LINK_OWN_TASK,
  LINK_TOO_MANY,
  LINK_TWICE,
  LINK_UNLINKED,
  MAX_MESSAGE_LINKS,
  MAX_MESSAGE_REACTIONS,
  type ChatService,
  type MessageCall,
  type ChatStopped,
  type MessageReply,
  type MessageQuote,
  REACTION_NOT_ONE,
  REACTION_TOO_MANY,
  REPLY_PREVIEW_CHARS,
  ALLOW_RUN,
  FREE_MODELS_CHOICE,
  isModelLimitChoice,
  RULES_CHOICE,
  type RequestAction,
  isReaction,
  type ShellTask,
  type TaskLine,
  runReport,
  folderAsksEachText,
  folderSettingsOffText,
  folderToolsOffText,
  toolsShadowedText,
} from "../wire/frames.ts";
import { line, missingFolderLine, type BotRow } from "../bots/record.ts";
import { checkedChanges, EVENT_CHANGES_MAX } from "./changes.ts";
import {
  inputWaits,
  mayGoAgain,
  movedReasons,
  orphaned,
  recoverable,
  restartReasons,
  restartSummary,
  showsRestart,
  whyNotResumed,
  waitsUntil,
} from "./recovery.ts";
import { onAnother, runsOnOf } from "./runs-on.ts";
import type {
  AgentRequest,
  Command,
  Decider,
  Handoff,
  HandoffStop,
  LinkState,
  Message,
  NewEffect,
  NewEvent,
  Payload,
  SentFor,
  StateView,
  Task,
  TaskLink,
  Turn,
} from "../types.ts";
import {
  CHOICE_NEEDED_LINE,
  CHOICE_REQUIRED,
  ENGINE_TOOL_NAME,
  MAX_ENGINE_TITLE_CHARS,
  isOffered,
  SLASH_COMMAND_LINES,
  NOT_OFFERED_LINE,
  RECOVERY_REASONS,
  serviceOfCall,
  type MeantFor,
  type RecoveryReason,
  type StopReason,
} from "../wire/frames.ts";

type SkillLine = Extract<TaskLine, { kind: "skill-left" | "skills-left" }>;
const SKILL_REASONS = new Set<unknown>(["in-the-way", "place"]);

/** The line a `turn.skill.left` report gives, cleaned and cut; undefined for one that is not. */
function skillLine(payload: Payload): SkillLine | undefined {
  const { reason, name, path, more } = payload;
  if (typeof more === "number") {
    return Number.isSafeInteger(more) && more > 0
      ? { kind: "skills-left", count: more }
      : undefined;
  }
  if (!SKILL_REASONS.has(reason) || typeof path !== "string") return undefined;
  if (name !== null && typeof name !== "string") return undefined;
  const shownPath = cleanText(path, LINE_SKILL_CHARS * 2);
  const shownName = name === null || reason === "place" ? null : cleanText(name, LINE_SKILL_CHARS);
  if (shownPath === "" || shownName === "") return undefined;
  return {
    kind: "skill-left",
    reason: reason as Extract<SkillLine, { kind: "skill-left" }>["reason"],
    name: shownName,
    path: shownPath,
  };
}

/** The one sentence of a skill line, for each of its cases. */
export function skillLineText(line: SkillLine): string {
  if (line.kind === "skills-left") {
    const more =
      line.count === 1
        ? "1 more thing was left as it was"
        : `${line.count} more things were left as they were`;
    return `${more} in the bot's skill folders.`;
  }
  switch (line.reason) {
    case "in-the-way":
      return `${line.path} was left as it is: it is not a link to one of the bot's skills.`;
    case "place":
      return `The bot's skills could not be linked in ${line.path}.`;
  }
}

type NoticeLine = Extract<
  TaskLine,
  {
    kind:
      | "agent-warning"
      | "agent-warnings"
      | "tool-server-failed"
      | "google-access"
      | "tools-shadowed"
      | "folder-tools-off"
      | "folder-asks-each"
      | "folder-settings-off"
      | "blocked";
  }
>;

/** The line a `turn.notice` report gives, cut; undefined for one that is not. */
function noticeLine(payload: Payload): NoticeLine | undefined {
  const { warning, more, toolServer, agent, toolsShadowed, blocked, rule } = payload;
  if (payload.folderToolsOff === true) return { kind: "folder-tools-off" };
  if (payload.folderAsksEach === true) return { kind: "folder-asks-each" };
  if (typeof payload.folderSettingsOff === "object" && payload.folderSettingsOff !== null) {
    const { helpers, missing, skills } = payload.folderSettingsOff as Payload;
    return {
      kind: "folder-settings-off",
      helpers: helpers === true,
      ...(Array.isArray(missing) && {
        missing: FOLDER_PARTS.filter((part) => missing.includes(part)),
      }),
      ...((skills === "some" || skills === "all") && { skills }),
    };
  }
  // Only the two programs that say their servers' state: another server has the engine's name.
  if (toolsShadowed === "claude" || toolsShadowed === "codex") {
    return { kind: "tools-shadowed", agent: toolsShadowed };
  }
  const shown = (value: unknown, max: number) =>
    typeof value === "string" ? cleanText(value, max) : "";
  const what = shown(blocked, LINE_BLOCKED_CHARS);
  const by = shown(rule, LINE_BLOCKED_CHARS);
  if (what !== "" && by !== "") return { kind: "blocked", what, rule: by };
  const name = shown(toolServer, LINE_TOOL_SERVER_CHARS);
  if (name !== "") return { kind: "tool-server-failed", name };
  // A warning's line names its program: an agent the engine knows, or no line.
  if (!(AGENTS as readonly unknown[]).includes(agent)) return undefined;
  const from = agent as BotAgent;
  if (typeof more === "number") {
    return Number.isSafeInteger(more) && more > 0
      ? { kind: "agent-warnings", agent: from, count: more }
      : undefined;
  }
  const said = shown(warning, LINE_WARNING_CHARS);
  return said === "" ? undefined : { kind: "agent-warning", agent: from, text: said };
}

/**
 * The one sentence of a notice's line, for each of its kinds, naming the program by `AGENT_NAMES`
 * and the task's bot by `bot`, its name now.
 */
export function noticeLineText(line: NoticeLine, bot: string): string {
  switch (line.kind) {
    case "agent-warning":
      return `${AGENT_NAMES[line.agent]} warned: ${line.text}`;
    case "agent-warnings":
      return line.count === 1
        ? `${AGENT_NAMES[line.agent]} gave 1 more warning.`
        : `${AGENT_NAMES[line.agent]} gave ${line.count} more warnings.`;
    case "tool-server-failed":
      return `The tool server "${line.name}" didn't start.`;
    case "google-access":
      return `${bot} needs access to Google for this.`;
    case "tools-shadowed":
      return toolsShadowedText(bot, AGENT_NAMES[line.agent]);
    case "folder-tools-off":
      return folderToolsOffText(bot);
    case "folder-asks-each":
      return folderAsksEachText(bot);
    case "folder-settings-off":
      return folderSettingsOffText(bot, line);
    case "blocked":
      return blockedText(line.what, line.rule);
  }
}

/**
 * What a bot works without while it asks first, for its settings (`ShellBot.asksWithout`), beside
 * its switch: `parts` as `ASK_PARTS` names them, with commas between.
 */
export function asksWithoutText(parts: string): string {
  const named = parts.split(",");
  const groups = named.includes("helpers") ? ["helper agents"] : [];
  const added = named
    .filter((part) => part !== "helpers")
    .map((part) => (part === "agent" ? "agents" : part));
  if (added.length) groups.push(`your own ${new Intl.ListFormat("en-GB").format(added)}`);
  return `While this is on, ${groups.join(" and ")} stay off.`;
}

/**
 * What is kept of a run that began while the bot's settings file couldn't be opened. That it went
 * without accounts is added only as it is sent (`sentLineFor`): an older engine sends this to anyone.
 */
const folderHeldText = (bot: string): string => `Clawtrate couldn't open ${bot}'s settings file.`;

/** What a chat says of a file that wasn't read because `agent` didn't say which it is. */
const fileUnsaidText = (bot: string, agent: string): string =>
  `${agent} didn't say which file ${bot} wanted to read, so it wasn't read. If ${bot} needs it, name the file or attach it.`;

// Defined there, so a module that needs it while this one still loads has it.
export { DECLINE };

/** With `optionIds`, several options chosen together: the text is their labels. */
type Answer = { optionId: string } | { text: string; optionIds?: string[] };
type Decided = { events: NewEvent[]; effects: NewEffect[] };

const NOTHING: Decided = { events: [], effects: [] };

const text = (command: Command, key: string): string | undefined => {
  const value = command.payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/** The ordinal after the task's newest message, found by its index without reading the messages. */
export const nextOrdinal = (state: StateView, taskId: string): number =>
  state.lastOrdinal(taskId) + 1;

/** The place a waiting message takes as it goes to its bot, below all that ran before it (#6307). */
const placeNow = (state: StateView, { id, taskId }: Message): { ordinal?: number } =>
  state.overtaken(id) ? { ordinal: nextOrdinal(state, taskId) } : {};

/** What starts a queued turn, in its task's lane. A turn runs inside the agent process, so it cannot outlive it. */
const startOf = (taskId: string, turnId: string, messageId: string): NewEffect => ({
  kind: "turn.start",
  taskId,
  payload: { turnId, messageId },
  diesWithAgent: true,
});

/**
 * A turn for the message, waiting in its task's lane. `handed`: whether the message was given to
 * the agent's program already, which a new turn with no item or request has from its message.
 * `botId`: the task's bot, for a task the same write makes. One that comes back from a run it was
 * sent into is bound as it was sent then (`steerSentFor`).
 */
export function queueTurn(
  state: StateView,
  taskId: string,
  messageId: string,
  newId: () => string,
  handed = false,
  botId = state.task(taskId)?.botId,
): Decided {
  const turnId = newId();
  // The machine it is bound to as its projector binds it, so a client shows what it waits for.
  const steered = state.steerSentFor(messageId);
  const worksOn = (steered ?? state.bot(botId ?? ""))?.worksOn ?? null;
  const payload = {
    ...{ turnId, messageId, handed },
    ...(worksOn !== null && { worksOn }),
    ...(steered && { runsOn: runsOnOf(taskId, steered) }),
  };
  return {
    events: [{ kind: "turn.queued", taskId, payload }],
    effects: [startOf(taskId, turnId, messageId)],
  };
}

/**
 * A person's message to the task and the turn it starts, in one event; the task's name if it has
 * none. `from` marks a message a check-in sent: its task is named from the check-in, not the text.
 * `files` are the files it carries; a message of files alone names its task from their names.
 * `task` is the task as it is, or as the same write makes it.
 */
export function sendToTask(
  state: StateView,
  taskId: string,
  body: string,
  newId: () => string,
  from: {
    checkInId?: string;
    fromBot?: string;
    /** A bot's reply that came back: the task it was written in. */
    fromTask?: string;
    files?: NamedFile[];
    /** The routine that keeps the `files` it copies; without it, they are the task's own. */
    copiedFromRoutine?: string;
    links?: TaskLink[];
    byClient?: true;
    replyTo?: MessageReply;
    quotes?: MessageQuote[];
    /** The call it was said in. */
    call?: MessageCall;
    /** The message it sends again (`turns/again-kept.ts`). */
    again?: string;
    /** Whether what it sends again was an instruction (`turns/repeats-answer.ts`). */
    instruction?: boolean;
    /** It asks the bot to set itself up, as its app said. */
    setup?: true;
    /** The task's bot, for a task the same write makes; kept in no event. */
    botId?: string;
    /** Who the words the engine carries are from (`turns/speaker.ts`). */
    speaker?: Payload;
    /** The first message the engine's own message came from (`turns/first-message.ts`). */
    firstMessageId?: string;
    /** The chat service it came through (`chat/`). */
    via?: ChatService;
    /** The engine's word that a run asked for didn't finish. */
    unfinished?: Message["unfinished"];
    /** The engine's word on a T3 Code thread (`t3code/heard.ts`). */
    t3Code?: Message["t3Code"];
    /** The number of the link's switch it may start real work under (`chat/work.ts`). */
    work?: number;
    /** It holds someone else's words. */
    others?: true;
    /** Its turn runs where its bot works now, on its subscription, or not at all (`heldTo`). */
    held?: true;
  } = {},
  task: Pick<Task, "id" | "titleSource"> | undefined = state.task(taskId),
): Decided {
  const messageId = newId();
  const ordinal = nextOrdinal(state, taskId);
  const { botId, ...carried } = from;
  const { effects, events } = queueTurn(state, taskId, messageId, newId, false, botId);
  const { turnId: startsTurn, worksOn } = events[0]!.payload;
  // A person's runs on what its bot has now, whatever the bot has by the time it starts.
  const sentFor = from.byClient === true ? state.sendsFor(taskId, botId) : undefined;
  const sent = {
    messageId,
    role: "person",
    text: body,
    ordinal,
    startsTurn,
    ...(worksOn !== undefined && { worksOn }),
    ...(sentFor && { runsOn: runsOnOf(taskId, sentFor) }),
    ...carried,
    ...ownFiles(from.files, newId),
  };
  const said = body !== "" ? body : (from.files ?? []).map((file) => file.name).join(", ");
  const naming = from.checkInId === undefined ? namedBy(state, task, messageId, said) : NOTHING;
  // A new message: a retry not run in the task is not run.
  const retries = cancelRetriesForMessage(state, taskId);
  return {
    events: [...retries, { kind: "message.sent", taskId, payload: sent }, ...naming.events],
    effects: [...effects, ...naming.effects],
  };
}

/** What the person's message, `said`, does to its task's name. */
export function namedBy(
  state: StateView,
  task: Pick<Task, "id" | "titleSource"> | undefined,
  messageId: string,
  said: string,
): Decided {
  const events = titleEvents(task, said);
  // Its bot's agent is asked for a better name, in a lane of its own so the turn never waits, and
  // asked again at the person's next messages while the name is still the first message's. A call
  // cut short by a restart is not asked again.
  const again =
    task?.titleSource === "first-message" &&
    state.ownAsked(task.id, messageId, NAME_FROM_MESSAGES) < NAME_FROM_MESSAGES;
  if (task === undefined || (events.length === 0 && !again)) return { events, effects: [] };
  const effect = { kind: "task.name", payload: { taskId: task.id }, diesWithAgent: true };
  return { events, effects: [effect] };
}

/** What the person answered, in their words: the text they typed, or the option they chose. */
const answerWords = (request: AgentRequest, answer: Answer): string =>
  "text" in answer
    ? answer.text
    : (request.options.find((option) => option.id === answer.optionId)?.label ?? answer.optionId);

/** The question an answer's message answers (`Message.answers`). */
const answering = (request: AgentRequest) => ({
  answers: { turnId: request.turnId, requestId: request.id },
});

/** The first message of the turn that asked, which an answer keeps: it is no new message. */
function firstOfAsked(state: StateView, request: AgentRequest): { firstMessageId?: string } {
  const turn = state.turn(request.turnId);
  return turn === undefined ? {} : { firstMessageId: firstMessageOf(state, turn) };
}

export const answerBody = (request: AgentRequest, answer: Answer): string =>
  `Answer to "${request.prompt}": ${answerWords(request, answer)}`;

/** The answer as the turn that asked took it (`answerInTurn`), while it has no turn of its own. */
const answerOfTurn = (state: StateView, { taskId, turnId, id }: AgentRequest) =>
  state
    .messages(taskId)
    .find((message) => message.turnId === turnId && message.answers?.requestId === id);

/** Why an answer meant for the run that asked isn't taken once that run is over. */
const RUN_OVER = "The run that asked is over. You can still send your answer as a new message.";

const stillGoes = (turn: Turn | undefined): boolean =>
  turn?.status === "running" && !turn.stopRequested;

/**
 * The answer to a question whose turn has ended, sent as a new message: questions never expire.
 * `starts` false: one its turn took goes to the task's next turn, and starts none.
 */
function answerAsMessage(
  state: StateView,
  request: AgentRequest,
  answer: Answer,
  newId: () => string,
  starts = true,
): Decided {
  const body = answerBody(request, answer);
  // A running turn may have stopped waiting after we recorded the answer in it.
  const inTurn = answerOfTurn(state, request);
  if (inTurn) {
    // A thread or reaction can already name the answer. Queue that same message.
    const queued = queueTurn(state, request.taskId, inTurn.id, newId);
    const ordinal = nextOrdinal(state, request.taskId);
    const events = queued.events.map((event) => ({
      ...event,
      payload: { ...event.payload, forwardedAnswer: body, ordinal },
    }));
    // An archived task runs nothing: the answer is set aside at once, as its archive sets aside
    // one about to run.
    if (!starts || state.task(request.taskId)?.archivedAt !== null) {
      const turn = {
        id: String(queued.events[0]?.payload.turnId),
        taskId: request.taskId,
        messageId: inTurn.id,
      };
      return { events: [...events, setAside(turn)], effects: [] };
    }
    return {
      events: [...cancelRetriesForMessage(state, request.taskId), ...events],
      effects: queued.effects,
    };
  }
  return sendToTask(state, request.taskId, body, newId, {
    byClient: true,
    ...answering(request),
    ...firstOfAsked(state, request),
  });
}

/**
 * The answer a running turn takes, kept as the person's message in that turn, where and when it
 * was given, after the turn's calls so far: a record of what they said, never sent to the agent as
 * a message, since it takes the answer itself (`request.respond`). It is marked given in the same
 * write, just before the answer goes, so `read_task` and a conversation's handoff hold it.
 */
function answerInTurn(
  state: StateView,
  request: AgentRequest,
  answer: Answer,
  newId: () => string,
): NewEvent[] {
  const messageId = newId();
  const payload = {
    messageId,
    role: "person",
    text: answerWords(request, answer),
    ordinal: nextOrdinal(state, request.taskId),
    turnId: request.turnId,
    callsBefore: state.callCount(request.turnId),
    byClient: true,
    ...answering(request),
    ...firstOfAsked(state, request),
  };
  return [
    { kind: "message.sent", taskId: request.taskId, payload },
    { kind: "message.handed", taskId: request.taskId, payload: { messageId } },
  ];
}

/**
 * A request answered once its turn is gone. A question's answer is the person's own message, so it
 * is sent to the task and starts a turn, even after a restart. An approval was for that turn's
 * action alone: it is closed with its answer kept, and nothing is sent.
 */
function afterTurnEnded(
  state: StateView,
  request: AgentRequest,
  answer: Answer,
  newId: () => string,
): Decided {
  if (request.kind === "question") return answerAsMessage(state, request, answer, newId);
  const payload = { turnId: request.turnId, requestId: request.id };
  return { events: [{ kind: "request.closed", taskId: request.taskId, payload }], effects: [] };
}

/**
 * How an open card of one of the engine's own tools closes with its run: as `unanswered`, as the
 * tool does nothing before a yes. Undefined for any other: its agent's program settles its own.
 */
export function closedUnanswered(request: AgentRequest): NewEvent | undefined {
  const { id: requestId, turnId, taskId, kind, prompt, options, action, t3Code } = request;
  const own = t3Code !== undefined || (action === undefined && requestId.startsWith(ENGINE_CARD));
  if (!own || kind !== "approval" || request.status !== "open") return undefined;
  const closed = { turnId, requestId, kind, prompt, options, status: "dismissed" };
  return { kind: "request.changed", taskId, payload: { ...closed, unanswered: true } };
}

const leftUnanswered = (state: StateView, turn: Turn): NewEvent[] =>
  state.requestsOf(turn.id).flatMap((request) => closedUnanswered(request) ?? []);

/** A line of the engine's in the task. */
export const lineIn = (
  state: StateView,
  taskId: string,
  { text, line, speaker }: { text: string; line: TaskLine; speaker?: Payload },
  messageId: string,
): NewEvent => ({
  kind: "message.sent",
  taskId,
  payload: {
    messageId,
    role: "system",
    text,
    status: "whole",
    ordinal: nextOrdinal(state, taskId),
    line,
    ...(speaker && { speaker }),
  },
});

/** Why a message meant for a turn on a machine wasn't run once its bot left that machine. */
export const LEFT_ITS_MACHINE =
  "This bot no longer works where this message was for, so it wasn't run. Send it again to run it where the bot works now.";

/** Why Try again on a run held to where it ran sends nothing: never which plan, or which computer. */
export const NOT_AS_IT_RAN =
  "This bot's setup changed since that run, so it wasn't tried again. Send your message again to run it now.";

/** Why the answer to where a waiting message goes sends nothing: its bot moved since it was asked. */
export const NOT_AS_SHOWN =
  "This bot's setup changed again, so your message wasn't sent. Check where it goes now.";

/** Why a waiting message isn't told to a run on another subscription, model, effort or speed. */
export const NOT_THIS_RUN =
  "This message was sent for another setup than this run's, so it waits for a run of its own.";

/**
 * Whether the bot of `turn` works anywhere but where its message was sent for: on another
 * subscription or computer. Only then is there somewhere else to ask the person about.
 */
export function movedSince(state: StateView, turn: Pick<Turn, "id" | "taskId">): boolean {
  const sent = state.sentFor(turn.id);
  const bot = state.bot(state.task(turn.taskId)?.botId ?? "");
  if (sent === undefined || bot === undefined) return false;
  return bot.subscription !== sent.subscription || bot.worksOn !== sent.worksOn;
}

/**
 * Whether the bot of `taskId` still works where its failed turn `turnId` ran, on the subscription
 * that one ran on: what a message sent `asRun` that turn needs. For one held itself that never
 * reached its agent, stopped or failed: where it was held to.
 */
function runsAsItRan(state: StateView, taskId: string, turnId: unknown): boolean {
  const turn = typeof turnId === "string" ? state.turn(turnId) : undefined;
  if (turn?.taskId !== taskId) return false;
  const held = state.heldTo(turn.id);
  const ended = turn.status === "failed" || (turn.status === "stopped" && held !== undefined);
  const subscription = held ?? turn.subscriptionId;
  if (!ended || subscription === undefined) return false;
  const bot = state.bot(state.task(taskId)?.botId ?? "");
  return bot?.subscription === subscription && bot.worksOn === (turn.worksOn ?? null);
}

/**
 * Whether the turn ran on a machine, and its bot no longer works there on the same subscription:
 * what was meant for it goes nowhere else, and on no other sign-in. `sent`: for a message that keeps
 * what it was sent for, that in place of where its bot works now.
 */
function leftItsMachine(state: StateView, turnId: string | null, sent?: SentFor): boolean {
  const turn = turnId === null ? undefined : state.turn(turnId);
  if (turn?.worksOn === undefined) return false;
  const bot = sent ?? state.bot(state.task(turn.taskId)?.botId ?? "");
  return bot?.worksOn !== turn.worksOn || bot.subscription !== turn.subscriptionId;
}

const requestOf = (state: StateView, command: Command): AgentRequest | undefined => {
  const turnId = text(command, "turnId");
  const requestId = text(command, "requestId");
  return turnId === undefined || requestId === undefined
    ? undefined
    : state.request(turnId, requestId);
};

/** The option that sends an email a bot asks to send (`send_gmail`); `DECLINE` is its other. */
export const MAIL_SEND = "send";

/**
 * Whether the option would have the agent keep an allowance of its own, which nobody could see or
 * take back here. An older app still sends one: the agent is told "once" instead. This Mac's
 * consent is the engine's own request, so its "Always allow" stands.
 */
const keepsItsOwn = (request: AgentRequest, optionId: unknown): boolean =>
  request.kind === "approval" &&
  request.action?.computer === undefined &&
  ALLOW_LASTING.has(optionId as string);

/**
 * Several of a question's options, chosen together and kept in its order. Their labels go as one text
 * with commas between them, the form Claude Code reads several answers in.
 */
function severalOf(request: AgentRequest, ids: unknown): Answer | undefined {
  if (request.several !== true || !Array.isArray(ids)) return undefined;
  const chosen = request.options.filter(({ id }) => id !== DECLINE && ids.includes(id));
  if (chosen.length === 0 || chosen.length !== ids.length) return undefined;
  return {
    text: chosen.map(({ label }) => label).join(", "),
    optionIds: chosen.map(({ id }) => id),
  };
}

function answerOf(payload: Payload, request: AgentRequest): Answer | undefined {
  const given = payload.answer;
  if (typeof given !== "object" || given === null) return undefined;
  const { optionId, optionIds, text: said } = given as Record<string, unknown>;
  // An email goes only as approved: Send names the exact email by its digest. Never in words.
  const mail = request.action?.mail;
  if (mail !== undefined) {
    if (payload.installClawtrate !== undefined || mail.state !== "waiting") return undefined;
    if (optionId === DECLINE) return { optionId };
    return optionId === MAIL_SEND && payload.digest === mail.digest ? { optionId } : undefined;
  }
  const offered = (id: unknown) => request.options.some((option) => option.id === id);
  // An older app can show the two Allow buttons without disclosing the installation.
  // Require the acknowledgement on this answer, never on the bot's stored permission.
  if (request.action?.installClawtrate) {
    // The card for one turn alone offers no "Always allow", and a no that installs nothing.
    const once = request.action.reinstallFor === undefined && !offered("always_allow");
    if (once && optionId === DECLINE && offered(DECLINE)) return { optionId };
    if (once && optionId === "always_allow") return undefined;
    if (
      request.action.computer !== "consent" ||
      payload.installClawtrate !== true ||
      (optionId !== "allow_once" &&
        optionId !== "always_allow" &&
        !(optionId === ALLOW_RUN && offered(ALLOW_RUN)))
    )
      return undefined;
  } else if (payload.installClawtrate !== undefined) return undefined;
  if (typeof optionId === "string" && offered(optionId)) {
    if (!keepsItsOwn(request, optionId)) return { optionId };
    const once = request.options.find((option) => ALLOW_ONCE.has(option.id));
    return once && { optionId: once.id };
  }
  // Several options chosen together, or one: never both.
  if (optionIds !== undefined)
    return optionId === undefined ? severalOf(request, optionIds) : undefined;
  return typeof said === "string" && said.trim() !== "" ? { text: said } : undefined;
}

/** Whether an answer to the request would be kept as words, not as one of its options. */
export function answersInWords(payload: Payload, request: AgentRequest): boolean {
  const answer = answerOf(payload, request);
  return answer !== undefined && "text" in answer;
}

// The effects below have no task, so they never wait behind the running turn, and do not die with
// the agent: run after a restart, they find no turn and fall back (a message gets its own turn, an
// answer is sent as a message). For a turn on a machine they do: one running when the process
// ended may have reached the program there, which may still have it, so it never goes again.
const diesOnMachine = (state: StateView, turnId: string) =>
  state.turn(turnId)?.worksOn === undefined ? {} : { diesWithAgent: true };

/**
 * Gives the answer to the turn that is waiting for it. `said`: the person's words it is kept as, with
 * what they were sent for, for a turn of their own should this one no longer take them.
 * `isPrivate`: the answer goes from memory alone, never in what is queued.
 */
const respond = (
  state: StateView,
  request: Pick<AgentRequest, "taskId" | "turnId" | "id">,
  answer: Answer,
  said: Payload = {},
  isPrivate = false,
): NewEffect => ({
  kind: "request.respond",
  payload: {
    taskId: request.taskId,
    turnId: request.turnId,
    requestId: request.id,
    answer: isPrivate ? null : answer,
    ...said,
  },
  ...(isPrivate && { privateAnswer: answer }),
  ...diesOnMachine(state, request.turnId),
});

/** What became of a private answer. `reopened`: its question is open again, as before it. */
const deliveryOf = (
  { taskId, turnId, id }: Pick<AgentRequest, "taskId" | "turnId" | "id">,
  delivery: NonNullable<AgentRequest["delivery"]>,
  reopened = false,
): NewEvent => ({
  kind: "request.delivery",
  taskId,
  payload: {
    ...{ turnId, requestId: id, delivery },
    ...(reopened && { reopened }),
  },
});

/** The answer to a bot's card asking to turn its Ask before changes off, given to its call too. */
function answeredStopAsking(
  state: StateView,
  command: Command,
  request: AgentRequest,
  answer: { optionId: string },
  newId: () => string,
): ReturnType<Decider> {
  const decided = answerStopAsking(state, command, request, answer, newId);
  return "refused" in decided
    ? decided
    : { ...decided, effects: [...decided.effects, respond(state, request, answer)] };
}

const TAKES_ITS_CHOICES = "This question takes only the answers it offers. Pick one of them.";
const NOT_FOR_GOOD = "That approval can't be allowed for good.";

/**
 * Why an answer isn't taken in a run of real work from a private chat (`chat/work.ts`): a yes, or
 * words, count only from the person whose chat it is, on a device of theirs, while the link still
 * lets it work and nobody stopped the run. A no is anyone's who could always say it.
 */
function refusedForWork(
  state: StateView,
  { from, payload }: Command,
  request: AgentRequest,
): string | undefined {
  const work = workIn(state, request.turnId);
  const turn = state.turn(request.turnId);
  if (work === undefined || turn?.status !== "running") return undefined;
  const { optionId, always } = (payload.answer ?? {}) as Record<string, unknown>;
  if (request.kind === "approval" && DECLINES.has(String(optionId))) return undefined;
  if (!work.holds || turn.stopRequested) return "That question is no longer open.";
  const person = from?.owner ? state.ownerPerson() : from?.person;
  if (person !== work.person) return ONLY_THEIRS;
  return always === undefined ? undefined : NOT_FOR_GOOD;
}

/** Whether an answer says no, or skips. Any other lets the run go on with what it asked. */
export const saysNo = (answer: unknown): boolean =>
  DECLINES.has(String((answer as { optionId?: unknown } | null)?.optionId));

/**
 * Why an answer isn't taken in a routine's run whose team chat is no longer the one it was made for
 * (`teamRunRefusal`), or as a new turn once that run has ended. A no is, and an approval whose run
 * ended only closes.
 */
function refusedForTeam(
  state: StateView,
  { payload }: Command,
  request: AgentRequest,
): string | undefined {
  if (request.kind === "approval" && saysNo(payload.answer)) return undefined;
  const running = state.turn(request.turnId)?.status === "running";
  if (!running && request.kind !== "question") return undefined;
  return teamRunRefusal(state, request.turnId);
}

/**
 * "Always allow": the request's action added to its bot's list, when the answer is the option
 * that allows it once and the action is one exact thing (`allowedOf`). The agent itself is only
 * ever told "once": the list is the engine's, which it checks before the next card. It is kept with
 * the computer the turn works on, and counts only there. Never for a tool the bot asks about before
 * each use (`ruleAsked`).
 */
function allowingForGood(
  state: StateView,
  request: AgentRequest,
  answer: Answer,
  commandId: string,
  echoed: unknown,
): { events: NewEvent[] } | { refused: string } {
  const action = request.action;
  const read = action?.kind === "tool" && action.tool === "Read";
  const scope = action?.readScope;
  const shown = echoed as { kind?: unknown; path?: unknown } | null;
  const allowed = read
    ? scope && scope !== "once" && shown?.kind === scope.kind && shown.path === scope.path
      ? scope.kind === "read_file"
        ? scope
        : action?.readFolders?.[0]
          ? { ...scope, folderId: action.readFolders[0] }
          : undefined
      : undefined
    : echoed === undefined
      ? allowedOf(action)
      : undefined;
  const bot = state.bot(state.task(request.taskId)?.botId ?? "");
  if (
    request.kind !== "approval" ||
    request.ruleAsked === true ||
    allowed === undefined ||
    bot === undefined ||
    ruledOut(bot.rules, allowed) ||
    !("optionId" in answer) ||
    !ALLOW_ONCE.has(answer.optionId)
  ) {
    return { refused: NOT_FOR_GOOD };
  }
  return putOnAllowed(state, bot, { ...allowed, ...givenOn(state, request.turnId) }, commandId);
}

/** The computer a turn works on, as an allowed action keeps it: none for the engine's own. */
function givenOn(state: StateView, turnId: string): { on?: string } {
  const on = state.turn(turnId)?.worksOn;
  return on === undefined ? {} : { on };
}

/**
 * An approval its bot's list already allows, answered by the engine with the option that allows
 * it once: no card, and the request kept as answered by that standing answer. None when the action
 * isn't exact, isn't on the list as given on the computer the turn works on, or the bot's rules hold
 * it back, nor in a turn that asks for its words (`asksForWords`).
 */
function standingAnswer(
  state: StateView,
  { id, taskId }: Pick<Turn, "id" | "taskId">,
  payload: Readonly<Record<string, unknown>>,
): Answer | undefined {
  if (payload.kind !== "approval" || payload.status !== "open") return undefined;
  if (asksForWords(state, id)) return undefined;
  // Asked about each time: no answer from before stands for this one.
  if (payload.ruleAsked === true) return undefined;
  const action = payload.action as RequestAction | undefined;
  const scope = action?.kind === "tool" && action.tool === "Read" ? action.readScope : undefined;
  // A prior grant for every file still stands. It is never made by a new answer.
  const allowed = scope ? ({ kind: "tool", tool: "Read" } as const) : allowedOf(action);
  const bot = state.bot(state.task(taskId)?.botId ?? "");
  const options = Array.isArray(payload.options) ? (payload.options as { id?: unknown }[]) : [];
  const once = options.find((option) => typeof option.id === "string" && ALLOW_ONCE.has(option.id));
  if (allowed === undefined || bot === undefined || once === undefined) return undefined;
  const here = { ...allowed, ...givenOn(state, id) };
  if (ruledOut(bot.rules, allowed)) return undefined;
  const matches = bot.allowed.some((each) => {
    if (sameAllowed(each, here)) return true;
    if (!scope || scope === "once" || each.on !== here.on) return false;
    if (scope.kind === "read_file") return each.kind === "read_file" && each.path === scope.path;
    if (
      each.kind !== "read_folder" ||
      !each.folderId ||
      (scope.path !== each.path && !scope.path.startsWith(each.path + "/"))
    )
      return false;
    // Index zero is the file's parent. The worker stops the list at the first change of disk.
    const depth = scope.path.slice(each.path.length).split("/").length - 1;
    return action?.readFolders?.[depth] === each.folderId;
  });
  if (!matches) return undefined;
  return { optionId: once.id as string };
}

/** An action as a run of real work asks for it: never one a person may allow for good. */
const notExact = ({
  exact: _,
  readScope: _read,
  readFolders: _folders,
  ...action
}: RequestAction): RequestAction => action;

/** Why Send is refused for an email other than the one the card holds now. */
export const MAIL_CHANGED = "This email changed. Review it again before sending.";

/** Why an archived task takes no message and no answer. */
export const ARCHIVED = "That task is archived. Restore it first.";
export { LINK_ARCHIVED, LINK_GONE, LINK_NOT_YOURS, LINK_UNLINKED };

/** Why a link in that state is not read, or undefined for one that is. */
export function linkRefusal(state: LinkState): string | undefined {
  if (state === "unlinked") return LINK_UNLINKED;
  if (state === "gone") return LINK_GONE;
  if (state === "archived") return LINK_ARCHIVED;
  return undefined;
}

/**
 * The tasks a person's message to the task links, from their ids, each with its name as it is
 * now; or why they are refused, with the id of the one refused when it is one. Only a person's own
 * command links one: nothing reads a message's words for them.
 */
function messageLinks(
  state: StateView,
  taskId: string,
  ids: unknown,
): { links: TaskLink[] } | { refused: string; refusedFor?: string } {
  if (ids === undefined) return { links: [] };
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    return { refused: LINK_NOT_A_LIST };
  }
  if (ids.length > MAX_MESSAGE_LINKS) {
    return { refused: LINK_TOO_MANY };
  }
  const links: TaskLink[] = [];
  const seen = new Set<string>();
  for (const id of ids as string[]) {
    const refused = (reason: string) => ({ refused: reason, refusedFor: id });
    if (seen.has(id)) return refused(LINK_TWICE);
    seen.add(id);
    if (id === taskId) return refused(LINK_OWN_TASK);
    // A person picks a thread that is there: one that is not has gone since.
    const linked = state.task(id);
    const now = linked === undefined ? "gone" : state.linkState(id);
    const refusal = linkRefusal(now);
    if (linked === undefined || refusal !== undefined) return refused(refusal ?? LINK_GONE);
    const name = cleanText(linked.title, TITLE_MAX_CHARS) || UNTITLED;
    links.push({ taskId: linked.id, name, state: now });
  }
  return { links };
}

/**
 * A message a command gives for `taskId`, checked as every message is, whoever sends it: its words
 * (none only beside a file or quote), the files put for that task and the tasks it links. With `sending`
 * (`message.send`'s: its task, and who sends it), a file may also be one the task holds
 * (`messageFiles`). What it carries, or why it is refused, with the link refused when it is one.
 */
export function checkedMessage(
  state: StateView,
  taskId: string,
  payload: Payload,
  sending?: { task: Task; from: From | undefined },
):
  | { body: string; carries: { files?: NamedFile[]; links?: TaskLink[]; quotes?: MessageQuote[] } }
  | { refused: string; refusedFor?: string } {
  const carried = messageFiles(state, taskId, payload.files, sending);
  if ("refused" in carried) return carried;
  const { files } = carried;
  const quotes = sending ? messageQuotes(state, sending.task, payload.quotes) : [];
  if (typeof quotes === "string") return { refused: quotes };
  const given = payload.text;
  const words = typeof given === "string" && given.trim() !== "" ? given : undefined;
  const body = words ?? (files.length > 0 || quotes.length > 0 ? "" : undefined);
  if (body === undefined) return { refused: "A message needs text or a file." };
  const linked = messageLinks(state, taskId, payload.links);
  if ("refused" in linked) return linked;
  const { links } = linked;
  const carries = {
    ...(files.length === 0 ? {} : { files }),
    ...(links.length === 0 ? {} : { links }),
    ...(quotes.length === 0 ? {} : { quotes }),
  };
  return { body, carries };
}

/** Why a new task's first message takes no file: a file is put for a task that is there. */
export const FIRST_MESSAGE_FILES =
  "A new thread's first message can't carry files: send them once it is made.";

/**
 * A new task's first message, made in the same write as the task (titled `title`, or named from
 * the message when that is empty), checked as `message.send` checks one and sent as a client's.
 */
export function firstMessage(
  state: StateView,
  botId: string,
  taskId: string,
  title: string,
  payload: Payload,
  newId: () => string,
): Decided | { refused: string; refusedFor?: string } {
  const checked = checkedMessage(state, taskId, payload);
  if ("refused" in checked) return checked;
  const made = { id: taskId, titleSource: title === "" ? null : "person" };
  const from = { byClient: true as const, ...checked.carries, botId };
  return sendToTask(state, taskId, checked.body, newId, from, made);
}

/**
 * Stops a turn. One that has not started is removed with its message, as a cancel does: the agent
 * never had it, so it is not part of the conversation. `turn.stop` keeps that message instead
 * (`stopWaiting`). A person's Stop of one the engine is stopping already (`reason`) takes over as
 * why it stopped, as its program is being ended anyway.
 */
export function stopTurn(turn: Turn, reason?: StopReason): Decided {
  const { id: turnId, taskId } = turn;
  // A retry's turn not begun: only that retry is cancelled, never the message it is of.
  if (turn.status === "queued" && turn.retryOf !== undefined) {
    const payload = { turnId: turn.retryOf, why: "stop", retryTurnId: turnId };
    return { events: [{ kind: "turn.retry.cancelled", taskId, payload }], effects: [] };
  }
  if (turn.status === "queued") {
    const payload = { turnId, messageId: turn.messageId };
    return { events: [{ kind: "turn.cancelled", taskId, payload }], effects: [] };
  }
  if (turn.status !== "running") return NOTHING;
  if (turn.stopRequested && (reason !== undefined || turn.stopReason === null)) return NOTHING;
  const payload = { turnId, handed: turn.handed, ...(reason === undefined ? {} : { reason }) };
  const stopping: NewEvent = { kind: "turn.stopping", taskId, payload };
  if (turn.stopRequested) return { events: [stopping], effects: [] };
  return {
    events: [stopping],
    effects: [{ kind: "turn.interrupt", payload: { taskId, turnId } }],
  };
}

/** Before deleting the handoffs, stop work that could escape a team's restrictions.
 * Ordinary requests can outlive their chat. A helper's personal work stays its own. One that had
 * begun and waits to go again ends as stopped, and its request stays in the helper's task. */
export function stopTeamWorkOnDelete(
  state: StateView,
  removing: { chatId: string } | { leadId: string },
  at: number,
  newId: () => string,
): Decided {
  function stopIfRestricted(chatId: string): Decided {
    const chat = state.botTeamChat(chatId);
    if (chat?.taskId !== chatId) return NOTHING;
    // A running helper can ask another bot, including one added since the chat began.
    const team = state.botTeams().find(({ id }) => id === chat.teamId);
    if (
      !chat.planFirst &&
      !team?.members.some(({ botId }) => state.helperPaused(chat.teamId, botId))
    )
      return NOTHING;
    return stopTeamRuns(state, chatId, "delete", at, newId);
  }
  if ("chatId" in removing) return stopIfRestricted(removing.chatId);
  // A lead may have more than one chat, including ones it no longer leads on the team.
  const chats = new Set<string>();
  for (const taskId of state.tasksAtWork()) {
    const chat = state.botTeamChat(taskId);
    if (chat?.leadBotId === removing.leadId) chats.add(chat.taskId);
  }
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const chatId of chats) {
    const stopped = stopIfRestricted(chatId);
    events.push(...stopped.events);
    effects.push(...stopped.effects);
  }
  return { events, effects };
}

/** Stop all and deleting the chat reach the same team work, including retries. */
export function stopTeamRuns(
  state: StateView,
  chatId: string,
  action: "stop" | "delete",
  at: number,
  newId: () => string,
) {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  const found: ChatStopped["runs"] = [];
  let under: Turn | undefined;
  for (const { taskId, retries, runs } of stoppedIn(state, chatId)) {
    const inChat = taskId === chatId;
    // Deletion handles the chat itself. Do not stop its own turns twice.
    if (inChat && action === "delete") continue;
    const handoff = inChat ? undefined : state.handoffOf(taskId);
    // Not a person's doing in a helper's task, which stays read or unread.
    const from = (event: NewEvent): NewEvent =>
      inChat ? event : { ...event, payload: { ...event.payload, stoppedFrom: chatId } };
    events.push(...retries.map((retry) => from(cancelled(retry, "stop"))));
    for (const { turn, kept, again } of runs) {
      const queued = turn.status === "queued" && !again;
      const stopped = kept
        ? { events: [setAside(turn)], effects: [] }
        : again
          ? stopWaiting(state, turn, at, newId)
          : stopTurn(turn);
      if (!queued && stopped.events.length > 0) under ??= turn;
      events.push(...stopped.events.map(from));
      effects.push(...stopped.effects);
      if (action === "stop" && stopped.events.length > 0 && !kept) {
        const waits = state.openRequests(taskId).some(({ turnId }) => turnId === turn.id);
        const was = queued ? "queued" : waits ? "waiting" : "working";
        found.push({ botId: state.task(taskId)!.botId, taskId, turnId: turn.id, was });
      }
      // What it did is told where the run was asked for.
      if (stopped.events.length === 0 || handoff?.turnId !== turn.id) continue;
      if (handoff.tool === "message_bot" && handoff.stop === null) {
        const stop = again ? "stopped" : queued ? "cancelled" : "pending";
        events.push(handoffStop(handoff, stop));
      } else if (handoff.tool === "person" && queued) {
        events.push(...targetEnded(state, handoff, "stopped"));
      }
    }
  }
  return { events, effects, found, under };
}

/**
 * What a person's Stop reaches of the call `handoff` made: the run it asked for, as last tried, or a
 * run its answer (`reply`) started or waits to start.
 */
interface Reached {
  handoff: Handoff;
  turn: Turn | undefined;
  reply?: true;
}

/** The runs, waiting ones too, that answers to the turn's calls started in its task. */
const repliesTo = (state: StateView, turnId: string): Reached[] =>
  state.activeTurns(state.turn(turnId)?.taskId ?? "").flatMap((turn): Reached[] => {
    if (!answersReply(state, turn)) return [];
    const handoff = state.handoffOf(state.message(turn.messageId)?.fromTask ?? "");
    return handoff?.sourceTurnId === turnId ? [{ handoff, turn, reply: true }] : [];
  });

/**
 * What the `message_bot` calls of a turn that no Stop reached before asked for, what came of their
 * answers, and what each of those runs asked on.
 */
function askedFor(state: StateView, turnId: string): Reached[] {
  const runs = state
    .handoffsOf(turnId)
    .filter(({ tool, stop }) => tool === "message_bot" && stop === null)
    .map((handoff): Reached => {
      const first = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
      // Tried again after its plan's limit.
      const again = state
        .activeTurns(handoff.taskId)
        .find(({ messageId }) => messageId === first?.messageId);
      return { handoff, turn: again ?? first };
    });
  return [...runs, ...repliesTo(state, turnId)].flatMap((each) => {
    const ran = each.turn === undefined ? [] : [...retriedTurns(state, each.turn), each.turn.id];
    return [each, ...ran.flatMap((id) => askedFor(state, id))];
  });
}

/**
 * What a person's Stop of a turn reaches: what it asked other bots for and what those asked on. Of
 * the runs before it whose reply led to it, what is still to come too, as that reply would set the
 * stopped bot going again.
 */
export function stopReaches(state: StateView, turnId: string): Reached[] {
  let turn = state.turn(turnId);
  const reached = askedFor(state, turnId);
  // An answer to an attempt this one retries waits as well.
  if (turn !== undefined) {
    reached.push(...retriedTurns(state, turn).flatMap((id) => repliesTo(state, id)));
  }
  const stillToCome = ({ turn: each }: Reached) =>
    (each?.status === "queued" || each?.status === "running") &&
    ![turnId, ...reached.map(({ turn: other }) => other?.id)].includes(each.id);
  while (turn !== undefined && answersReply(state, turn)) {
    const from = state.message(turn.messageId)?.fromTask ?? "";
    turn = state.turn(state.handoffOf(from)?.sourceTurnId ?? "");
    if (turn !== undefined) reached.push(...askedFor(state, turn.id).filter(stillToCome));
  }
  return reached;
}

/**
 * What a person's Stop of a running turn does to the runs it reaches (`stopReaches`): each
 * one's first turn, exactly as bound when its task was made, or the retry of it that goes now.
 * Queued, it is cancelled before it starts, or, had it begun, ends as stopped; running, it is asked
 * to stop; ended, it had finished. A first turn the record no longer holds is not known, and nothing
 * is sent to it. Each says so on the turn's own task, once: a handoff a Stop already reached is left
 * as it is. An answer that waits to start a run stays in its chat for the next one.
 */
function stopHandoffs(state: StateView, source: Turn, at: number, newId: () => string): Decided {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const { handoff, turn, reply } of stopReaches(state, source.id)) {
    if (reply && turn !== undefined) {
      const { events: ends, effects: sent } =
        turn.status === "queued" ? { events: [setAside(turn)], effects: [] } : stopTurn(turn);
      events.push(...ends.map((event) => fromStopOf(handoff, event)));
      effects.push(...sent);
      continue;
    }
    let stop: HandoffStop;
    if (turn === undefined || turn.taskId !== handoff.taskId) stop = "uncertain";
    else if (turn.retryOf === undefined && waitsAgain(state, turn)) {
      const ended = stopWaiting(state, turn, at, newId);
      events.push(...ended.events.map((event) => fromStopOf(handoff, event)));
      effects.push(...ended.effects);
      stop = "stopped";
    } else if (turn.status === "queued") {
      events.push(...stopTurn(turn).events.map((event) => fromStopOf(handoff, event)));
      stop = "cancelled";
    } else if (turn.status === "running") {
      const asked = stopTurn(turn);
      events.push(...asked.events.map((event) => fromStopOf(handoff, event)));
      effects.push(...asked.effects);
      stop = "pending";
    } else stop = "finished";
    events.push(handoffStop(handoff, stop));
  }
  return { events, effects };
}

/**
 * What the time limit's stop of `source` does to the runs its `message_bot` calls still wait on:
 * each first turn that only waits on a person (`blocked`, the runner's word) with an approval open
 * is asked to stop, and its approvals close in the same commit, so a late yes starts nothing. With
 * the wait over, nobody would come back to that approval. One at work, one a person spoke in, or
 * one asked with no wait goes on. So does one with only a question open, which can be answered after
 * its run. Only a routine's timeout can stop a helper.
 */
export function limitReaches(state: StateView, source: Turn, command: Command) {
  const reached: { handoff: Handoff; turn: Turn; approvals: AgentRequest[] }[] = [];
  const { blocked } = command.payload;
  if (!Array.isArray(blocked) || (state.message(source.messageId)?.checkInId ?? null) === null)
    return reached;
  const waiting = new Set(blocked);
  for (const handoff of state.handoffsOf(source.id)) {
    const { tool, taskId, turnId, stop, replyBack, replyLate } = handoff;
    if (tool !== "message_bot" || stop !== null || replyBack || replyLate) continue;
    if (handoff.sourceTaskId !== source.taskId || turnId === null || !waiting.has(turnId)) continue;
    if (state.personSpokeIn(turnId)) continue;
    const turn = state.turn(turnId);
    if (turn?.taskId !== taskId || turn.status !== "running" || turn.stopRequested) continue;
    const approvals = state
      .openRequests(taskId)
      .filter((request) => request.turnId === turnId && request.kind === "approval");
    if (approvals.length > 0) reached.push({ handoff, turn, approvals });
  }
  return reached;
}

function stopBlocked(state: StateView, source: Turn, command: Command): Decided {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const { handoff, turn, approvals } of limitReaches(state, source, command)) {
    const { taskId, turnId } = handoff;
    const asked = stopTurn(turn);
    events.push(...asked.events.map((event) => fromStopOf(handoff, event)));
    events.push(
      ...approvals.map(
        (request): NewEvent =>
          closedUnanswered(request) ?? {
            kind: "request.closed",
            taskId,
            payload: { turnId, requestId: request.id },
          },
      ),
    );
    events.push(handoffStop(handoff, "pending"));
    effects.push(...asked.effects);
  }
  return { events, effects };
}

/**
 * An event on a started task made by the Stop of the turn that started it, not by anyone in that
 * task: it says so (`stoppedFrom`), so the task is not taken as read.
 */
const fromStopOf = ({ sourceTurnId }: Handoff, event: NewEvent): NewEvent => ({
  ...event,
  payload: { ...event.payload, stoppedFrom: sourceTurnId },
});

/** On the source turn's task: that turn, the task, the bot it went to and what became of it. */
export const handoffStop = (handoff: Handoff, stop: HandoffStop): NewEvent => ({
  kind: "handoff.stop",
  taskId: handoff.sourceTaskId,
  payload: { turnId: handoff.sourceTurnId, taskId: handoff.taskId, botId: handoff.botId, stop },
});

/**
 * When a started task's first turn, or a retry of it, that a Stop asked to stop ends, what that Stop
 * did, from how it ended: stopped is confirmed, one that ran on to finish was not stopped, any other
 * end is not known.
 */
function settledHandoff(state: StateView, turn: Turn, status: string): NewEvent[] {
  const handoff = attemptOf(state, turn, "message_bot");
  if (handoff?.stop !== "pending") return [];
  // Told only to a task that is still there to tell.
  if (state.task(handoff.sourceTaskId) === undefined) return [];
  const stop: HandoffStop =
    status === "stopped" ? "stopped" : status === "finished" ? "refused" : "uncertain";
  return [handoffStop(handoff, stop)];
}

/**
 * On the task whose `message_bot` call started `turn`, its handoff's first: how that run ended, as
 * the call's item says it from then on (`StateView.targetEnd`). One that finished with no words
 * and no file is told as ended with no reply. Nothing for any other that finished: its words are told
 * once a call is given them (`handoff.replied`), or are a message of its own.
 */
function endedTarget(state: StateView, turn: Turn, status: string, retryable: boolean): NewEvent[] {
  // A person's message handed to the bot: each attempt of its run, a retry's too, but a failure
  // whose retry after a plan's limit can still come (`withHandedEnds` and `handedRetryOver` tell
  // it once it can't).
  const handed = handedAttempt(state, turn);
  const handoff = handed ?? state.handoffTo(turn.id);
  if (handed && (retryable || status === "finished")) return [];
  if (handoff?.tool === "start_task" || handoff?.taskId !== turn.taskId) return [];
  if (status !== "finished") return targetEnded(state, handoff, status);
  const said = state.messageBotReply(handoff.sourceTaskId, turn.taskId);
  const replied = replyWords(said) !== "" || said.some((message) => message.file !== null);
  return replied ? [] : targetEnded(state, handoff, "no-reply");
}

/** On the task `handoff` came from: how the run of the task it started ended, as `end`. */
export function targetEnded(state: StateView, handoff: Handoff, end: string): NewEvent[] {
  const { sourceTaskId, taskId } = handoff;
  const target = state.task(taskId);
  if (target === undefined || state.task(sourceTaskId) === undefined) return [];
  const targetState = target.archivedAt === null ? "open" : "archived";
  const payload = { taskId, targetState, targetEnd: end };
  return [{ kind: "handoff.target", taskId: sourceTaskId, payload }];
}

/**
 * The runs of a person's message handed to a bot that failed on a plan's limit and that `events`,
 * written at `at`, leave with no retry to come (`retryMayCome`): one whose retry they cancel, and
 * one with none asked for whose task they give a newer turn, not its own retry, while its limit's
 * reset is still to come. Once that reset has come, `handedRetryOver` has told it.
 */
function handedOver(state: StateView, events: readonly NewEvent[], at: number): Handoff[] {
  const over = new Map<string, Handoff>();
  for (const event of events) {
    const newTurn =
      (event.kind === "turn.queued" && event.payload.retryOf === undefined) ||
      (event.kind === "message.sent" && event.payload.startsTurn !== undefined);
    if (event.kind === "turn.retry.cancelled") {
      const turn = state.turn(String(event.payload.turnId));
      const handed = turn && handedAttempt(state, turn);
      if (handed) over.set(handed.taskId, handed);
    } else if (newTurn && event.taskId !== undefined) {
      const last = state.lastTurn(event.taskId);
      if (last === undefined || state.retryOf(last.id) !== undefined) continue;
      const handed = handedAttempt(state, last);
      if (handed && retryMayCome(state, last, at)) over.set(handed.taskId, handed);
    }
  }
  return [...over.values()];
}

/**
 * `events`, written at `at`, with the end of each run of a person's message handed to a bot that
 * they leave with no retry to come (`handedOver`): failed after all, told to the task the message
 * came from as `endedTarget` tells any other end (`commands.ts` does this to every decision). It
 * goes on the `handoff.target` the same events send for that task, if any, so the last one says
 * what the record does: an archived task stays archived, and a deleted one gone, with no end.
 */
export function withHandedEnds(
  state: StateView,
  events: readonly NewEvent[],
  at: number,
): readonly NewEvent[] {
  let out = events;
  for (const handoff of handedOver(state, events, at)) {
    const { taskId } = handoff;
    if (out.some((event) => event.kind === "task.deleted" && event.taskId === taskId)) continue;
    const told = out.findLastIndex(
      (event) => event.kind === "handoff.target" && event.payload.taskId === taskId,
    );
    if (told === -1) {
      out = [...out, ...targetEnded(state, handoff, "failed")];
      continue;
    }
    const event = out[told]!;
    out = out.with(told, { ...event, payload: { ...event.payload, targetEnd: "failed" } });
  }
  return out;
}

/**
 * At the reset of the plan's limit that failed the run of a person's message handed to a bot,
 * written at `at` (`turn.retry.over`): with no retry asked for, none can come any more, told as
 * any other end. Nothing when one was asked for, or the run could never be retried, which its end
 * or a newer turn in its task told (`withHandedEnds`).
 */
export function handedRetryOver(state: StateView, turnId: string, at: number): NewEvent[] {
  const turn = state.turn(turnId);
  const handed = turn === undefined ? undefined : handedAttempt(state, turn);
  if (turn === undefined || !handed || state.retryOf(turn.id) !== undefined) return [];
  if (whyNeverRetried(state, turn) !== undefined || retryMayCome(state, turn, at)) return [];
  return targetEnded(state, handed, "failed");
}

/** A first turn's own words, before the cut for delivery. */
export function replyWords(messages: Message[]): string {
  return messages
    .map((message) => message.text.trim())
    .filter((text) => text !== "")
    .join("\n\n");
}

/**
 * What a `message_bot` call asked, on its live event: the request as the call kept it, read by the
 * one rule a reread uses too (`askedOfCall`), so the two say the same in every state.
 */
export function askedOf(
  state: StateView,
  turn: Pick<Turn, "id" | "taskId">,
  item: {
    status: unknown;
    engineTool: unknown;
    startedTaskId: unknown;
    input: () => unknown;
  },
): Asked {
  const handoff =
    typeof item.startedTaskId === "string" ? state.handoffOf(item.startedTaskId) : undefined;
  // As this very turn's call bound it, as `ITEMS` reads it.
  const first =
    handoff?.sourceTurnId === turn.id && handoff.turnId !== null
      ? state.turn(handoff.turnId)
      : undefined;
  return askedOfCall({
    status: item.status,
    engineTool: item.engineTool,
    handoff:
      handoff === undefined
        ? undefined
        : handoff.tool === "message_bot" && handoff.sourceTaskId === turn.taskId
          ? "asked"
          : "other",
    input: item.input,
    sent: () => (first && state.message(first.messageId)?.files) ?? [],
  });
}

/**
 * What a call's live event says of the task it started. Only a task the turn's task started is
 * named: the engine's own record says so. Its first turn only as this turn's call bound it.
 */
function startedFields(state: StateView, turn: Turn, startedTaskId: unknown): Payload {
  if (typeof startedTaskId !== "string") return {};
  const handoff = state.handoffOf(startedTaskId);
  const bound = handoff?.sourceTurnId === turn.id ? handoff : undefined;
  const target = state.task(startedTaskId);
  if (!bound && target?.startedBy?.taskId !== turn.taskId) return {};
  const targetEnd = bound?.tool === "message_bot" ? state.targetEnd(startedTaskId) : undefined;
  return {
    startedTaskId,
    ...(bound?.turnId ? { startedTurnId: bound.turnId } : {}),
    // From the task's row alone, as `ITEMS` reads it: a removed bot's task comes back.
    ...(bound?.tool === "message_bot"
      ? {
          messagedBotId: bound.botId,
          targetState: !target ? "gone" : target.archivedAt === null ? "open" : "archived",
          ...(targetEnd === undefined ? {} : { targetEnd }),
        }
      : {}),
  };
}

/**
 * The requests to other bots a failing turn's calls made and no call of it names: each was sent,
 * and its call was cut off while it waited. Each is shown as sent on its own call, found by the
 * bot and the words it was given, or one whose words weren't kept, else on a row of its own.
 */
function cutOffRequests(state: StateView, turn: Turn): NewEvent[] {
  const sent = state.handoffsOf(turn.id).filter((handoff) => handoff.tool === "message_bot");
  if (sent.length === 0) return [];
  const calls = state.startingCalls(turn.id);
  const named = new Set(calls.map((call) => call.startedTaskId));
  const left = calls.filter((call) => call.startedTaskId === null);
  const events: NewEvent[] = [];
  for (const { taskId, botId, turnId } of sent) {
    if (named.has(taskId)) continue;
    const first = turnId === null ? undefined : state.turn(turnId);
    const words = first === undefined ? undefined : state.message(first.messageId)?.text;
    const call =
      left.find((each) => {
        const { bot, message } = (state.itemInput(turn.id, each.id) ?? {}) as Payload;
        return (
          typeof bot === "string" &&
          typeof message === "string" &&
          message.trim() === words &&
          botNamed(state.bots(), bot)?.id === botId
        );
      }) ?? left.find((each) => state.itemInput(turn.id, each.id) == null);
    if (call !== undefined) left.splice(left.indexOf(call), 1);
    const input = { bot: state.bot(botId)?.name ?? botId, message: words ?? "" };
    events.push({
      kind: "item.changed",
      taskId: turn.taskId,
      payload: {
        turnId: turn.id,
        itemId: call?.id ?? `handoff:${taskId}`,
        kind: "tool_call",
        status: "completed",
        title: call?.title ?? "message_bot",
        detail: call?.detail ?? null,
        ...(call === undefined ? { input } : {}),
        engineTool: "message_bot",
        ...startedFields(state, turn, taskId),
        ...askedOf(state, turn, {
          status: "completed",
          engineTool: "message_bot",
          startedTaskId: taskId,
          input: () => (call === undefined ? input : state.itemInput(turn.id, call.id)),
        }),
      },
    });
  }
  return events;
}

/** The hand-off made with `tool` whose run `turn` is: its first turn, or a retry of that. */
function attemptOf(state: StateView, turn: Turn, tool: Handoff["tool"]): Handoff | undefined {
  const handoff = state.handoffOf(turn.taskId);
  if (handoff?.tool !== tool || handoff.turnId === null) return undefined;
  return state.turn(handoff.turnId)?.messageId === turn.messageId ? handoff : undefined;
}

/**
 * The hand-off of a person's message to another bot whose run `turn` is: the first turn of that
 * message, or a retry of it. Undefined for any other turn.
 */
export const handedAttempt = (state: StateView, turn: Turn): Handoff | undefined =>
  attemptOf(state, turn, "person");

/**
 * The hand-off of a `message_bot` call in a bot team's chat, or in a task under it, whose run
 * `turn` is, a retry's too. Undefined for any other turn, and outside a team's chat.
 */
export function askedInTeam(state: StateView, turn: Turn): Handoff | undefined {
  const handoff = attemptOf(state, turn, "message_bot");
  return handoff && state.botTeamChat(handoff.sourceTaskId) ? handoff : undefined;
}

/**
 * The hand-off to a task of the same bot whose first run ended with a question open, when `turn` is
 * the run of the person's answer to it. Nothing came back from that run, as when a restart ended it,
 * so this one's answer does. Undefined once the person stopped the work, while the answer to another
 * question of that run waits for a run of its own, or for any other turn.
 */
export function answeredStart(state: StateView, turn: Turn): Handoff | undefined {
  const handoff = state.handoffOf(turn.taskId);
  if (handoff?.tool !== "start_task" || handoff.turnId === null) return undefined;
  const first = state.turn(handoff.turnId)?.messageId;
  if (turn.messageId === first) return undefined;
  const waits = ({ id, answers }: Message) =>
    answers &&
    id !== turn.messageId &&
    state.turnsOfMessage(id).some(({ status }) => status === "queued");
  // The run of an answer can end the same way with a question of its own, and a retry of the first
  // has its message.
  let run: Turn | undefined = turn;
  while (run !== undefined && run.messageId !== first) {
    const answers: Message["answers"] = state.message(run.messageId)?.answers;
    run = answers && state.turn(answers.turnId);
    if (run && (run.status === "finished" || stoppedByPerson(run))) return undefined;
  }
  return run && !state.messages(turn.taskId).some(waits) ? handoff : undefined;
}

/** The engine's word that the run `turn` ended without finishing. */
function unfinishedLine(state: StateView, turn: Turn, failureKind: unknown): string {
  const name = state.bot(state.task(turn.taskId)?.botId ?? "")?.name ?? "The bot";
  if (failureKind !== "usage-limit") return `${name}'s run ended before it answered.`;
  const line = `${name} reached its plan's limit before it answered.`;
  // Only there can that run be tried again.
  return askedInTeam(state, turn) ? `${line} If it answers later, the answer comes here.` : line;
}

/** What marks a message as that word, and none of the bot's. */
const UNFINISHED = { unfinished: { kind: "run-unfinished" } } as const;

/**
 * What the task that asked is told in place of an answer its bot can't be given
 * (`connections/google-models.ts`), sent as the engine's own word too; undefined when it can.
 */
function keptAnswer(state: StateView, source: Task, turn: Turn): string | undefined {
  const from = state.task(turn.taskId);
  if (!from || !keptFromBot(state, from.id, source.botId, { taskId: source.id })) return undefined;
  const [name, to] = [from.botId, source.botId].map((id) => state.bot(id)?.name);
  return cantPassOnTo(name ?? "That bot", to ?? "this bot", state.team());
}

/**
 * The reply of `turn`, its handoff's first, come back late to the task that started it: a message
 * there from the bot it went to, keeping the task it came from, with no turn of its own. The next
 * turn there gives it to the agent's program. Nothing for a turn with no words, or a task that is
 * gone or archived. `turn` may be a retry of the first: its words are those of the attempt that
 * answered, for a person's message handed to the bot never a file's caption (`messageBotReply`).
 * `unfinished`: the engine's word that it ended without finishing, sent in the reply's place.
 */
export function lateReply(
  state: StateView,
  handoff: Handoff,
  turn: Turn,
  newId: () => string,
  unfinished?: string,
): NewEvent[] {
  const source = state.task(handoff.sourceTaskId);
  if (source === undefined || source.archivedAt !== null) return [];
  const said = state.messageBotReply(source.id, turn.taskId);
  const reply = cutAtWord(replyWords(said), MAX_REPLY_CHARS);
  const instead = unfinished ?? (reply === "" ? undefined : keptAnswer(state, source, turn));
  const words = instead ?? reply;
  if (words === "") return [];
  // Which message there answered a person's own message, as this one is served from then on.
  const start =
    handoff.tool === "person" && instead === undefined ? answerStart(said)?.id : undefined;
  const payload = {
    messageId: newId(),
    role: "person",
    text: words,
    ordinal: nextOrdinal(state, source.id),
    fromBot: handoff.botId,
    fromTask: turn.taskId,
    ...(start !== undefined && { fromMessage: start }),
    ...(instead !== undefined && UNFINISHED),
    ...carried(state, turn.id),
  };
  return [{ kind: "message.sent", taskId: source.id, payload }];
}

/**
 * The reply of a finished first turn of a task another bot started with `message_bot` and did not
 * wait on, sent to the task that started it as a message from the bot it went to, keeping the task
 * it came from, which starts a turn there. Its words are the turn's own messages, cut as a waiting
 * call cuts them. One whose call's wait ended first comes back with no turn (`lateReply`), and so
 * does one of a run the person stopped, one that finds a retry waiting in that task, or one whose
 * bot can't run. Nothing for a turn with no words, or a task that started it that is gone or
 * archived.
 *
 * A run that ended without finishing is told the same way: once, not while a call waits, which is
 * told its end itself, and never one the person stopped. In a bot team's chat (`askedInTeam`) the
 * answer of a retry after its plan's limit comes back too.
 */
function repliedBack(
  state: StateView,
  turn: Turn,
  status: string,
  newId: () => string,
  answerIds?: unknown,
  failureKind?: unknown,
): Decided {
  const none = { events: [], effects: [] };
  if (status !== "finished") {
    const from = attemptOf(state, turn, "message_bot");
    if (from === undefined || !(from.replyBack || from.replyLate)) return none;
    return unfinishedBack(state, from, turn, newId, failureKind);
  }
  const asked = askedInTeam(state, turn);
  if (asked && asked.turnId !== turn.id) {
    return asked.replyLate
      ? { events: lateReply(state, asked, turn, newId), effects: [] }
      : replyRun(state, asked, turn, newId);
  }
  // A person's message handed to the bot: its first answer comes back with no turn, a retry's too.
  // A run that said nothing, or only sent files, is told as ended with no reply.
  const handed = handedAttempt(state, turn);
  if (handed) {
    const back = lateReply(state, handed, turn, newId);
    return { events: back.length > 0 ? back : targetEnded(state, handed, "no-reply"), effects: [] };
  }
  const handoff = state.handoffTo(turn.id) ?? answeredStart(state, turn);
  if (!handoff || handoff.taskId !== turn.taskId) return none;
  if (handoff.tool === "start_task") {
    const events = taskResult(state, handoff, turn, newId, answerIds, carried(state, turn.id));
    return { events, effects: [] };
  }
  if (handoff.replyLate || (handoff.gaveUp && isStopping(state, handoff))) {
    return { events: lateReply(state, handoff, turn, newId), effects: [] };
  }
  if (!handoff.replyBack) return none;
  return replyRun(state, handoff, turn, newId);
}

/**
 * The engine's word that `turn`, the first run `asked` started, ended without finishing, told where
 * it was asked as a reply its call no longer waits for comes back.
 * Nothing for a retry's run, or one the person stopped.
 */
export function unfinishedBack(
  state: StateView,
  asked: Handoff,
  turn: Turn,
  newId: () => string,
  failureKind: unknown,
): Decided {
  if (asked.turnId !== turn.id || stoppedByPerson(turn)) return { events: [], effects: [] };
  const line = unfinishedLine(state, turn, failureKind);
  return asked.replyLate || (asked.gaveUp && isStopping(state, asked))
    ? { events: lateReply(state, asked, turn, newId, line), effects: [] }
    : replyRun(state, asked, turn, newId, line);
}

/** Whether the person stopped the run: no time limit did, or they did too. */
const stoppedByPerson = (turn: Turn): boolean => turn.stopRequested && turn.stopReason === null;

/** Whether the run that made the handoff's call, or a retry of it, is being stopped. */
function isStopping(state: StateView, { sourceTaskId, sourceTurnId }: Handoff): boolean {
  const turn = state.runningTurn(sourceTaskId);
  return (
    turn?.stopRequested === true &&
    sourceTurnId !== null &&
    [turn.id, ...retriedTurns(state, turn)].includes(sourceTurnId)
  );
}

/**
 * The reply of `turn`, its handoff's first and finished, sent to the task that started it with a
 * turn of its own there (`repliedBack`). It is still shown there when it can't start a turn
 * (`lateReply`). `unfinished` is as `lateReply` takes it.
 */
export function replyRun(
  state: StateView,
  handoff: Handoff,
  turn: Turn,
  newId: () => string,
  unfinished?: string,
): Decided {
  const none = { events: [], effects: [] };
  const source = state.task(handoff.sourceTaskId);
  if (source === undefined || source.archivedAt !== null) return none;
  const late = () => ({
    events: lateReply(state, handoff, turn, newId, unfinished),
    effects: [],
  });
  // It finished all the same: nothing starts after a Stop.
  if (stoppedByPerson(turn)) return late();
  // A retry waits there: a turn of the reply's own would cancel it. The retry is given it instead.
  if (state.pendingRetries({ taskId: source.id }).length > 0) return late();
  // The routine that asked may not go on in that chat.
  if (teamRunRefusal(state, turn.id) !== undefined) return late();
  if (state.bot(source.botId)?.failure === "missing") return late();
  if (whyNotRunnable(state, source) !== undefined) return late();
  const answer = cutAtWord(
    replyWords(state.messageBotReply(source.id, turn.taskId)),
    MAX_REPLY_CHARS,
  );
  const instead = unfinished ?? (answer === "" ? undefined : keptAnswer(state, source, turn));
  const reply = instead ?? answer;
  if (reply === "") return none;
  if (whyCommandRefused(state, source.botId, reply) !== undefined) return late();
  return sendToTask(state, source.id, reply, newId, {
    fromBot: handoff.botId,
    fromTask: turn.taskId,
    ...(instead !== undefined && UNFINISHED),
    ...carried(state, turn.id),
    // The task's own: what the person sent into that turn is asked there, not here.
    firstMessageId: state.firstMessage(turn, []),
  });
}

/**
 * Started tasks going away (deleted, or with their bot) whose first turn a Stop asked to stop and
 * that has not ended: what became of it can no longer be known, so each is uncertain, told to the
 * task that started it while that task is there. An outcome already settled stays as it is.
 */
export function goneHandoffs(state: StateView, handoffs: readonly (Handoff | undefined)[]) {
  return handoffs.flatMap((handoff) =>
    handoff?.stop === "pending" && state.task(handoff.sourceTaskId) !== undefined
      ? [handoffStop(handoff, "uncertain")]
      : [],
  );
}

/** Why a message the agent's program has been given, or is being given, is not deleted. */
export const ALREADY_READ = "The bot has already read this message.";
const NO_MESSAGE = "That message does not exist.";
const NOT_WAITING = "That message is not waiting.";
const NOT_YOURS_TO_CHANGE = "That message is not yours to change.";
export const NOT_IN_TASK = "That message is not in this task.";

/**
 * The bot that wrote a message of `task`, by id, or null for the person's own: a bot's message is
 * its task's bot's; a routine's is no bot's, though it names its own bot in `fromBot`; another
 * bot's message names it in `fromBot`. A bot's brief for a task it started with `start_task` is
 * stored in the person's place: it is the message whose first turn the task's handoff is bound
 * to, written by the bot that started the task. A task the bot started for itself before handoffs
 * were kept has none: its brief is the message of the exact accepted `task.start` that made the
 * task, that message and its first turn. Anything less names no bot.
 */
function writerOf(state: StateView, task: Task, message: Message): string | null {
  if (message.role === "bot") return task.botId;
  if (message.checkInId !== null) return null;
  if (message.fromBot !== null) return message.fromBot;
  const turn = state.turnOfMessage(message.id);
  if (turn === undefined) return null;
  const starter = task.startedBy?.botId ?? null;
  if (state.handoffTo(turn.id)?.taskId === task.id) return starter;
  if (starter !== task.botId) return null;
  const made = state.startOf(message.id);
  return made?.[0] === task.id && made[2] === turn.id ? starter : null;
}

/**
 * Whether a person wrote the message the turn runs for, so they can send it again: not a routine,
 * another bot, a bot that started its own task or T3 Code.
 */
export function personCanSendAgain(state: StateView, turnId: string): boolean {
  const message = state.message(state.turn(turnId)?.messageId ?? "");
  if (message?.role !== "person" || message.checkInId !== null || message.t3Code !== undefined)
    return false;
  return writerOf(state, state.task(message.taskId)!, message) === null;
}

/**
 * The message of `task` a reply answers, as the reply keeps it: undefined when it answers none,
 * null when `id` names no message of that task that can take a reply.
 */
function repliedTo(state: StateView, task: Task, id: unknown): MessageReply | null | undefined {
  if (id === undefined) return undefined;
  const message = typeof id === "string" ? state.message(id) : undefined;
  if (message === undefined || message.taskId !== task.id) return null;
  // A missed run is a system notice. Quoting its fallback would put the engine's date in chat.
  if (message.missedRun !== undefined) return null;
  const files = message.file === null ? message.files : [message.file];
  const words = message.text.trim() || files.map((file) => file.name).join(", ");
  const by = writerOf(state, task, message);
  const bot = by === null ? null : (state.bot(by)?.name ?? null);
  const from = message.t3Code === undefined ? bot : "T3 Code";
  return { messageId: message.id, text: cleanText(words, REPLY_PREVIEW_CHARS), from };
}

/**
 * The call a message is said in, as `message.send` names it (`{ id }`): one of its task's, and on.
 * Undefined when it names none; the refusal when it names one it can't be said in.
 */
function saidIn(state: StateView, task: Task, given: unknown): MessageCall | undefined | string {
  if (given === undefined) return undefined;
  const named =
    typeof given === "object" && given !== null && Object.keys(given).join() === "id"
      ? (given as { id: unknown }).id
      : undefined;
  const call = typeof named === "string" ? state.call(named) : undefined;
  if (call === undefined || call.taskId !== task.id) return NO_CALL;
  if (call.ended !== null) return CALL_OVER;
  return { id: call.id };
}

/**
 * An answer's turn not begun, ended by an archive: the turn goes, and the answer stays in the chat
 * with its question answered, given to no turn yet. The task's next turn gives it (`lateReplies`).
 */
export const setAside = (turn: Pick<Turn, "id" | "taskId" | "messageId">): NewEvent => ({
  kind: "turn.cancelled",
  taskId: turn.taskId,
  payload: { turnId: turn.id, messageId: turn.messageId, answerKept: true },
});

/** A message's turn, message, files and links removed in one write, as a cancel removes them. */
const removed = (turn: Turn): NewEvent => ({
  kind: "turn.cancelled",
  taskId: turn.taskId,
  payload: { turnId: turn.id, messageId: turn.messageId },
});

/** On the task a person's message was handed from, when `turn` is its first run and is removed. */
export function neverBegan(state: StateView, turn: Turn): NewEvent[] {
  const handoff = state.handoffTo(turn.id);
  return handoff?.tool === "person" ? targetEnded(state, handoff, "stopped") : [];
}

/**
 * Whether a message the person sends, `spoken` when it is said on a call, or the `queued` one they
 * send on, may join the running turn. Once either has something said on a call, all of it must be
 * this one person's.
 */
function mayJoin(
  state: StateView,
  turn: Turn,
  { isTheirs }: Pick<Command, "isTheirs">,
  { spoken = false, queued }: { spoken?: boolean; queued?: string },
): boolean {
  if (isTheirs === undefined) return true;
  const messageIds = [turn.messageId, ...(queued === undefined ? [] : [queued])];
  const turnIds = [...retriedTurns(state, turn), turn.id];
  const said = state.saidBy(turn.taskId, messageIds, turnIds);
  if (!spoken && !said.some((each) => each.spoken)) return true;
  return said.every(({ by }) => by !== undefined && isTheirs(by));
}

/**
 * Whether what whoever sends `command` types may join the running turn, by whose words that holds;
 * `spoken` when it is said on a call.
 */
const joinsWords = (
  state: StateView,
  running: Turn,
  command: Pick<Command, "from" | "isTheirs">,
  spoken = false,
): boolean =>
  mayJoin(state, running, command, { spoken }) && wordsMayJoin(state, running.id, command.from);

/** Whether the message that waits in the turn `queued` may join the running one, by their words. */
const queuedJoins = (
  state: StateView,
  running: Turn,
  command: Pick<Command, "isTheirs">,
  queued: Turn,
): boolean =>
  mayJoin(state, running, command, { queued: queued.messageId }) &&
  wordsMayJoin(state, running.id, { turnId: queued.id });

/** A chat, and which messages of a person's its running turn doesn't take, as its row says it. */
type WordsApart = [taskId: string, apart: Pick<ShellTask, "sendsApart" | "waitingApart">];

/**
 * The chats whose running turn a message typed now by `sender` (`message.send`), or one that waits
 * there (`queued.send-now`), would not join, by whose words that holds. Only those the sender may
 * write in: of any other it would tell whose words are there. Looked at only where a turn runs and
 * two people can have spoken in it.
 */
export const waitsForWords = (
  state: StateView,
  sender: Pick<Command, "isTheirs"> & { from: From },
): WordsApart[] =>
  state.tasksAtWork().flatMap((taskId): WordsApart[] => {
    if (!state.team() && !state.hadCall(taskId)) return [];
    const running = state.runningTurn(taskId);
    if (running === undefined || !writesIn(state, sender.from, taskId)) return [];
    const sendsApart = !joinsWords(state, running, sender);
    const waitingApart = state
      .activeTurns(taskId)
      .filter((turn) => turn.status === "queued" && !queuedJoins(state, running, sender, turn))
      .map((turn) => turn.messageId);
    if (!sendsApart && waitingApart.length === 0) return [];
    return [
      [
        taskId,
        {
          ...(sendsApart && { sendsApart: true as const }),
          ...(waitingApart.length > 0 && { waitingApart }),
        },
      ],
    ];
  });

/**
 * Whether a message with `files` has to wait for a turn of its own while `running` goes: on a
 * machine, files go ahead of a turn's start, never into one (`MachineHub.carry`).
 */
const filesWait = (running: Turn, files: readonly unknown[] = []): boolean =>
  running.worksOn !== undefined && files.length > 0;

/** Whether what a message is `sent` for isn't what `running` began on, model and effort included. */
const forAnother = (state: StateView, running: Turn, sent: SentFor | undefined): boolean =>
  onAnother(running.taskId, sent, state.beganOn(running.id));

/** What a person sends while a turn runs. Each is in the scope table. */
const PERSON: Record<string, Decider> = {
  "message.send"(state, command, newId) {
    const taskId = text(command, "taskId");
    const task = taskId === undefined ? undefined : state.task(taskId);
    if (taskId === undefined || task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt !== null) return { refused: ARCHIVED };
    // The message it sends again. Once a copy of that is in this task, from whichever device, this one
    // is that copy: also when the first one was removed, as its run never started.
    const named = text(command, "again") ?? state.againById(taskId, command.id);
    const copy = named === undefined ? undefined : state.sentAgain(named);
    if (copy !== undefined && state.message(copy)?.taskId === taskId)
      return { events: [], effects: [], made: [copy] };
    const again =
      named !== undefined && state.message(named)?.taskId === taskId ? named : undefined;
    // Refused before anything is kept, so the person's words stay where they wrote them.
    const unsendable =
      whyNotRunnable(state, task) ?? whyCommandRefused(state, task.botId, command.payload.text);
    if (unsendable !== undefined) return { refused: unsendable };
    // Tried again only as that run ran: a client can press before it hears its bot moved. A retry
    // that was refused as it started is still held when it is itself sent again, whoever asks.
    const as = [command.payload.asRun, state.heldRun(taskId, command.id)].filter(
      (each) => each !== undefined,
    );
    // A retry names the plan and computer shown for its bot, and runs there or not at all.
    const target = command.payload.retryOn;
    if (target !== undefined) {
      const bot = state.bot(task.botId);
      if (
        !bot ||
        !target ||
        typeof target !== "object" ||
        !("subscription" in target) ||
        !("worksOn" in target) ||
        target.subscription !== bot.subscription ||
        target.worksOn !== bot.worksOn
      )
        return { refused: NOT_AS_SHOWN };
    }
    const held = as.length > 0 || target !== undefined;
    if (!as.every((each) => runsAsItRan(state, taskId, each))) return { refused: NOT_AS_IT_RAN };
    if (!held && state.retriesAfterMove(taskId, command.id, again))
      return {
        // A task refusal crosses the desktop bridge with just its own words.
        refusedFor: taskId,
        refused:
          "This bot has moved to another plan or computer since. Send your message and files again as a new message.",
      };
    // All the person said into that run goes along, from the record (`turns/again.ts`).
    const first = again === undefined ? undefined : state.message(again);
    const said = first === undefined ? [] : saidIntoRun(state, command, first);
    const all = goesWhole(said)
      ? asOne(state, task, command, said, command.payload.app)
      : undefined;
    if (all !== undefined && "refused" in all) return all;
    const checked =
      all ?? checkedMessage(state, taskId, command.payload, { task, from: command.from });
    if ("refused" in checked) return checked;
    const { body } = checked;
    if (checked.carries.quotes && runsCommand(state, task.botId, body))
      return {
        refused: "This command doesn't take quotes. Remove the command or the quotes to send it.",
      };
    const replyTo = all ? all.replyTo : repliedTo(state, task, command.payload.replyTo);
    if (replyTo === null) return { refused: NOT_IN_TASK };
    // With apps off the words go all the same, about none.
    const app = APPS_OFF === undefined ? command.payload.app : undefined;
    const about = app === undefined ? undefined : state.app(app);
    if (app !== undefined && (!about || state.appLevel(about, task.botId) === "none"))
      return { refused: APP_GONE };
    const call = saidIn(state, task, command.payload.call);
    if (typeof call === "string") return { refused: call };
    // Sent by a client: the one kind of message that can run one of the agent's commands.
    const carries = {
      byClient: true as const,
      ...checked.carries,
      ...(replyTo && { replyTo }),
      ...(about && { app: about.id }),
      ...(call && { call }),
      ...(again !== undefined && { again }),
      ...(named !== undefined && {
        instruction: all ? all.instruction : wasInstruction(state, taskId, named),
      }),
      ...((command.payload.setup === true || (again !== undefined && state.asksSetup(again))) && {
        setup: true as const,
      }),
    };
    const running = state.runningTurn(taskId);
    // Asked to wait (`queue`), it waits for a turn of its own even beside a turn that takes it. So
    // does a held retry: the running turn may be on another subscription. So does one sent once
    // the bot was changed: it is for what the bot runs on now, and that turn ends as it started.
    // So does a whole run sent again.
    const sentFor = state.sendsFor(taskId);
    if (
      running === undefined ||
      command.payload.queue === true ||
      all !== undefined ||
      held ||
      forAnother(state, running, sentFor) ||
      !running.canSteer ||
      running.stopRequested ||
      filesWait(running, carries.files) ||
      !joinsWords(state, running, command, call !== undefined)
    ) {
      // New work: refused at the bot's weekly limit, last, before anything is kept.
      const bot = state.bot(task.botId);
      const pastWeek = bot && personPastWeek(state, bot, command);
      if (pastWeek !== undefined) return pastWeek;
      return sendToTask(state, taskId, body, newId, { ...carries, ...(held && { held }) });
    }
    const messageId = newId();
    const ordinal = nextOrdinal(state, taskId);
    const turnId = running.id;
    const callsBefore = state.callCount(turnId);
    const sent = {
      messageId,
      role: "person",
      text: body,
      ordinal,
      status: "steered",
      turnId,
      callsBefore,
    };
    const own = ownFiles(carries.files, newId);
    return {
      events: [{ kind: "message.sent", taskId, payload: { ...sent, ...carries, ...own } }],
      effects: [
        {
          kind: "turn.steer",
          // `sentFor`: for a turn of its own, should the running one not take it.
          payload: { taskId, turnId, messageId, text: body, ...(sentFor && { sentFor }) },
          ...diesOnMachine(state, turnId),
        },
      ],
    };
  },

  "turn.stop"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn === undefined) return { refused: "That turn does not exist." };
    // Also one that waits, a retry's aside: an app may still show it at work, as when its program
    // ended before it was given the message. Only a Cancel or an Edit takes a message back.
    const ends = turn.status === "queued" && turn.retryOf === undefined;
    const stopped = ends ? stopWaiting(state, turn, command.at, newId) : stopTurn(turn);
    // A Stop of a failed turn whose retry has not run: that retry is not run.
    const retry = state.retryOf(turn.id);
    if (
      retry !== undefined &&
      state.pendingRetries({ taskId: turn.taskId }).some((each) => each.turnId === turn.id)
    ) {
      const payload = {
        turnId: turn.id,
        why: "stop",
        ...(retry.retryTurnId === null ? {} : { retryTurnId: retry.retryTurnId }),
      };
      return {
        events: [{ kind: "turn.retry.cancelled", taskId: turn.taskId, payload }],
        effects: [],
      };
    }
    if ((!ends && turn.status !== "running") || stopped.events.length === 0) return stopped;
    // Only a person's Stop of a turn nothing was stopping yet reaches what it started.
    const reached = turn.stopRequested ? NOTHING : stopHandoffs(state, turn, command.at, newId);
    const by = stoppedBy(state, turn.id, command.from);
    const said = by === undefined ? [] : [lineIn(state, turn.taskId, by, newId())];
    return {
      events: [...stopped.events, ...said, ...reached.events],
      effects: [...stopped.effects, ...reached.effects],
    };
  },

  "queued.cancel"(state, command) {
    const turn = state.turnOfMessage(text(command, "messageId") ?? "");
    if (turn?.status !== "queued") return { refused: NOT_WAITING };
    return { events: [removed(turn), ...neverBegan(state, turn)], effects: [] };
  },

  /**
   * A person's message whose turn ended before the agent's program was given it (its `handed` is
   * false), removed with its turn, files and links. The program never had it, so nothing it keeps
   * changes.
   */
  "message.delete"(state, command) {
    const message = state.message(text(command, "messageId") ?? "");
    if (message === undefined) return { refused: NO_MESSAGE };
    if (!state.personWrote(message.id)) return { refused: NOT_YOURS_TO_CHANGE };
    if (waitsForStart(state, message))
      return { refused: "That message still waits for Start. Dismiss it instead." };
    const turn = state.turnOfMessage(message.id);
    // A person's message handed to another bot has no turn here: its copy goes while this task's
    // bot has not been given it, with the event a cancel sends, which names no turn.
    if (message.handedTo !== undefined && turn === undefined) {
      if (state.given(message.id)) return { refused: ALREADY_READ };
      const payload = { messageId: message.id };
      return { events: [{ kind: "turn.cancelled", taskId: message.taskId, payload }], effects: [] };
    }
    if (turn?.status === "queued") return { refused: "That message is still waiting. Cancel it." };
    if (turn === undefined || turn.status === "running" || turn.handed) {
      return { refused: ALREADY_READ };
    }
    // Tried again: every attempt of it weighed, the whole chain, in the same commit.
    const chain = deleteAttempts(state, message.id);
    if (chain !== undefined) return "refused" in chain ? chain : { ...chain, effects: [] };
    return { events: [removed(turn)], effects: [] };
  },

  /**
   * A queued message of the person's own, removed with its turn; its files are put and not sent
   * again under the same ids. The client has the message's words and links from the task.
   */
  "queued.take-back"(state, command) {
    const turn = state.turnOfMessage(text(command, "messageId") ?? "");
    const message = turn === undefined ? undefined : state.message(turn.messageId);
    if (turn?.status !== "queued" || message === undefined) return { refused: NOT_WAITING };
    if (!state.personWrote(message.id)) return { refused: NOT_YOURS_TO_CHANGE };
    if (message.quotes?.length && command.payload.replyQuotes !== true)
      return { refused: "Edit this message on a device that supports reply quotes." };
    const returned = {
      kind: "files.returned",
      taskId: turn.taskId,
      payload: { messageId: message.id },
    };
    return { events: [returned, removed(turn), ...neverBegan(state, turn)], effects: [] };
  },

  /**
   * A task a person's message links, unlinked from it from now on: the link stays on the message,
   * marked. Its bot can no longer read the task through it, and its next turn's note says so.
   */
  "message.unlink"(state, command) {
    const message = state.message(text(command, "messageId") ?? "");
    if (message === undefined) return { refused: NO_MESSAGE };
    if (!state.personWrote(message.id)) return { refused: NOT_YOURS_TO_CHANGE };
    // Queued, or a steer not yet given to the program.
    const queued = state.turnOfMessage(message.id)?.status === "queued";
    if (queued || (message.status === "steered" && !state.given(message.id))) {
      return { refused: "That message is still waiting." };
    }
    const linked = text(command, "taskId");
    const link = message.links.find((each) => each.taskId === linked);
    if (link === undefined) return { refused: "That message doesn't link that thread." };
    // Unlinked already: nothing to write.
    if (link.state === "unlinked") return NOTHING;
    const payload = {
      messageId: message.id,
      taskId: link.taskId,
      link: { taskId: link.taskId, name: link.name, state: "unlinked", unlinkedAt: command.at },
    };
    return { events: [{ kind: "message.unlinked", taskId: message.taskId, payload }], effects: [] };
  },

  /**
   * A person's emoji put on a message, or with `remove` taken off: kept on the message and shown,
   * in the order they were added, each person's on or off by itself. The bot is never told.
   */
  "message.react"(state, command) {
    const message = state.message(text(command, "messageId") ?? "");
    if (message === undefined) return { refused: NO_MESSAGE };
    const { emoji, remove = false } = command.payload;
    if (!isReaction(emoji) || typeof remove !== "boolean") return { refused: REACTION_NOT_ONE };
    const by = marksOf(state.team(), senderOf(command));
    if (by === undefined) return NOTHING;
    const kept = state.reactionsOn([message.id]).get(message.id) ?? [];
    const same = (each: KeptReaction) => emojiOf(each) === emoji && giverOf(each) === by;
    const on = kept.some(same);
    // Already as asked: nothing to write.
    if (on !== remove) return NOTHING;
    // Nobody can take off those of someone removed, so they don't count.
    const counted = kept.filter((each) => giverOf(each) === stillHere(state, giverOf(each)));
    const different = new Set(counted.map(emojiOf));
    if (!remove && !different.has(emoji) && different.size >= MAX_MESSAGE_REACTIONS) {
      return { refused: REACTION_TOO_MANY };
    }
    const reactions = remove
      ? kept.filter((each) => !same(each))
      : [...kept, by === null ? emoji : { emoji, person: by }];
    const payload = { messageId: message.id, reactions };
    return { events: [{ kind: "message.reacted", taskId: message.taskId, payload }], effects: [] };
  },

  /**
   * A queued message of the person's own, sent ahead of its turn: to the running turn when it can
   * take it, or, with none running, as the next turn to start.
   */
  "queued.send-now"(state, command) {
    const turn = state.turnOfMessage(text(command, "messageId") ?? "");
    const message = turn === undefined ? undefined : state.message(turn.messageId);
    if (turn?.status !== "queued" || message === undefined) {
      return { refused: "That message is not waiting." };
    }
    // One from Slack or Discord has a turn of its own, which only answers: never a running one.
    if (message.role !== "person" || message.checkInId !== null || message.via !== undefined) {
      return { refused: "Only a message you wrote can be sent now." };
    }
    // It asks where to go: only its answer says (`queued.send-with`).
    if (turn.meantFor !== undefined) return { refused: "This message waits for your answer." };
    const unrunnable = whyTaskNotRunnable(state, turn);
    if (unrunnable !== undefined) return { refused: unrunnable };
    const { taskId } = turn;
    const running = state.runningTurn(taskId);
    // Never into a turn on another computer, or on another subscription there, than it was sent for.
    const elsewhere =
      running !== undefined &&
      (running.worksOn !== turn.worksOn ||
        (turn.worksOn !== undefined && running.subscriptionId !== turn.subscriptionId));
    if (elsewhere) {
      return { refused: "This message waits for the machine it was sent for." };
    }
    const sentFor = state.sentFor(turn.id);
    if (running !== undefined && forAnother(state, running, sentFor))
      return { refused: NOT_THIS_RUN };
    if (running !== undefined) {
      const joins =
        state.heldTo(turn.id) === undefined &&
        !filesWait(running, message.files) &&
        queuedJoins(state, running, command, turn);
      if (!running.canSteer || running.stopRequested || !joins) {
        return { refused: "The running turn can't take a message now. This one waits for it." };
      }
      const payload = {
        messageId: message.id,
        queuedTurnId: turn.id,
        turnId: running.id,
        callsBefore: state.callCount(running.id),
        ...placeNow(state, message),
      };
      // The steer clears the message's handover mark: it is set again when the program is given
      // this steer. Given before (in a turn of its own, or a steer the program refused), it stays
      // given if this steer is requeued without being tried.
      const given = state.given(message.id);
      return {
        events: [{ kind: "message.steered", taskId, payload }],
        effects: [
          {
            kind: "turn.steer",
            payload: {
              taskId,
              turnId: running.id,
              messageId: message.id,
              text: message.text,
              now: true,
              ...(given && { given }),
              // Told to the running turn, it keeps this, should that not take it.
              ...(sentFor && { sentFor }),
            },
            ...diesOnMachine(state, running.id),
          },
        ],
      };
    }
    // A task's turns start in the order their starts were queued: each other waiting turn keeps
    // its id and its order, and gets a new start behind this one's. One event, so a follower
    // never sees the turns half reordered.
    const queued = state.activeTurns(taskId).filter((each) => each.status === "queued");
    const first = queued[0]?.id === turn.id;
    // Kept with its start (`now`): a message can still come back from the run before (`inPlace`).
    const waiting = state.waitingTurns({ ...message, turnId: turn.id });
    if (first && waiting.find((each) => each.id === turn.id)?.now !== false) return NOTHING;
    const behind = first ? [] : queued.filter((each) => each.id !== turn.id);
    const payload = { turnId: turn.id, behind: behind.map((each) => each.id), now: true };
    return {
      events: [{ kind: "turn.moved-first", taskId, payload }],
      effects: behind.map((each) => {
        const start = startOf(taskId, each.id, each.messageId);
        const now = waiting.find(({ id }) => id === each.id)?.now === true;
        return now ? { ...start, payload: { ...start.payload, now } } : start;
      }),
    };
  },

  /**
   * A waiting message that asks where to go (`Turn.meantFor`), sent with what its bot runs on now:
   * `subscriptionId` and `worksOn` (null: this engine) are what the person was shown, and nothing
   * goes once the bot is on another. `worksOn` is left out by an app that isn't told of computers.
   */
  "queued.send-with"(state, command) {
    const turn = state.turnOfMessage(text(command, "messageId") ?? "");
    if (turn?.status !== "queued" || turn.meantFor === undefined) return { refused: NOT_WAITING };
    const unrunnable = whyTaskNotRunnable(state, turn);
    if (unrunnable !== undefined) return { refused: unrunnable };
    const { taskId, messageId } = turn;
    const { subscriptionId, worksOn } = command.payload;
    const bot = state.bot(state.task(taskId)!.botId)!;
    if (bot.subscription !== subscriptionId || (worksOn !== undefined && bot.worksOn !== worksOn))
      return { refused: NOT_AS_SHOWN };
    const payload = {
      turnId: turn.id,
      messageId,
      ...(bot.worksOn !== null && { worksOn: bot.worksOn }),
      runsOn: runsOnOf(taskId, state.sendsFor(taskId)!),
    };
    return {
      events: [{ kind: "turn.rebound", taskId, payload }],
      effects: [startOf(taskId, turn.id, messageId)],
    };
  },

  "request.answer"(state, command, newId) {
    const request = requestOf(state, command);
    if (request === undefined) return { refused: "That question does not exist." };
    if (request.status !== "open") return { refused: "That question is no longer open." };
    const mail = request.action?.mail;
    // Nothing goes for a turn that is stopping: a person asked it to stop, or its time ran out.
    const sends =
      mail !== undefined &&
      (command.payload.answer as { optionId?: unknown } | null)?.optionId === MAIL_SEND;
    // A private answer is for the program that waits for it alone: never a message to another run.
    const isPrivate = request.kind === "question" && request.secret === true;
    if (request.action?.installClawtrate || sends || isPrivate) {
      if (!stillGoes(state.turn(request.turnId)))
        return { refused: "That question is no longer open." };
    }
    // Pressed while the bot waited for it: never a message to another run by itself.
    const liveOnly = request.kind === "question" && command.payload.liveOnly === true;
    if (liveOnly && !stillGoes(state.turn(request.turnId))) return { refused: RUN_OVER };
    if (state.task(request.taskId)?.archivedAt !== null) return { refused: ARCHIVED };
    const refused =
      refusedForWork(state, command, request) ?? refusedForTeam(state, command, request);
    if (refused !== undefined) return { refused };
    if (request.stopAsking !== undefined) {
      const given = answerOf(command.payload, request);
      if (given === undefined || !("optionId" in given))
        return { refused: "That is not an answer to the question." };
      if ((command.payload.answer as { always?: unknown }).always !== undefined)
        return { refused: NOT_FOR_GOOD };
      return answeredStopAsking(state, command, request, given, newId);
    }
    if (mail !== undefined) {
      const { always } = (command.payload.answer ?? {}) as Record<string, unknown>;
      if (always !== undefined) return { refused: NOT_FOR_GOOD };
      if (sends && command.payload.digest !== mail.digest) return { refused: MAIL_CHANGED };
    }
    const answer = answerOf(command.payload, request);
    if (answer === undefined) return { refused: "That is not an answer to the question." };
    // Its program would never take them, and would wait on. Whatever app they come from.
    if (request.optionsOnly && "text" in answer) return { refused: TAKES_ITS_CHOICES };
    const given = command.payload.answer as {
      optionId?: unknown;
      always?: unknown;
      readScope?: unknown;
    };
    if (
      given.readScope !== undefined &&
      (given.always !== undefined ||
        given.optionId !== "allow_once" ||
        asksForWords(state, request.turnId))
    )
      return { refused: NOT_FOR_GOOD };
    // With a Member's words in the turn, or in real work, never one its program would go on using.
    if (
      ALLOW_ON.has(given.optionId as string) &&
      request.action?.computer === undefined &&
      asksForWords(state, request.turnId)
    )
      return { refused: NOT_FOR_GOOD };
    // An older app's "always" goes on the bot's list where it can, and counts as once where not.
    // "For this session" always counts as once: it was never a yes for good.
    const older = given.always !== true && keepsItsOwn(request, given.optionId);
    const asked =
      given.readScope !== undefined ||
      given.always === true ||
      (older &&
        given.optionId === ALLOW_ALWAYS &&
        command.from !== undefined &&
        command.from.allowed !== "operate");
    const listed = asked
      ? allowingForGood(state, request, answer, command.id, given.readScope)
      : { events: [] };
    if ("refused" in listed && !older) return listed;
    const always = asked && !("refused" in listed);
    const forGood = "refused" in listed ? { events: [] } : listed;
    const answered: NewEvent = {
      kind: "request.answered",
      taskId: request.taskId,
      payload: {
        turnId: request.turnId,
        requestId: request.id,
        // A private answer goes to the program alone: the record keeps what became of it.
        ...(isPrivate && { delivery: "sending" }),
        answer: isPrivate
          ? null
          : always
            ? { ...answer, always: true, ...givenOn(state, request.turnId) }
            : answer,
      },
    };
    if (state.turn(request.turnId)?.status === "running") {
      // A question's answer is the person's message too, but for a private one; an approval's
      // decision is the card's.
      const said: NewEvent[] =
        request.kind === "question" && !isPrivate
          ? answerInTurn(state, request, answer, newId)
          : [];
      const messageId = said[0]?.payload.messageId;
      const kept = messageId ? { messageId, sentFor: state.sendsFor(request.taskId) } : {};
      // An email approved is sending from that moment, in the record; one declined is declined.
      if (mail !== undefined && "optionId" in answer) {
        const next = answer.optionId === MAIL_SEND ? "sending" : "declined";
        said.push({
          kind: "request.changed",
          taskId: request.taskId,
          payload: {
            turnId: request.turnId,
            requestId: request.id,
            kind: request.kind,
            prompt: request.prompt,
            options: request.options,
            status: "answered",
            action: { ...request.action, mail: { ...mail, state: next } },
          },
        });
      }
      return {
        events: [answered, ...forGood.events, ...said],
        effects: [
          respond(state, request, answer, { ...kept, ...(liveOnly && { liveOnly }) }, isPrivate),
        ],
      };
    }
    // A question's answer would start a turn: refused as `message.send` refuses one, the question
    // left open. An approval only closes.
    const unrunnable = request.kind === "question" ? whyTaskNotRunnable(state, request) : undefined;
    if (unrunnable !== undefined) return { refused: unrunnable };
    const after = afterTurnEnded(state, request, answer, newId);
    return { events: [answered, ...forGood.events, ...after.events], effects: after.effects };
  },

  "request.skip"(state, command, newId) {
    const request = requestOf(state, command);
    if (request === undefined) return { refused: "That question does not exist." };
    if (request.status !== "open") return { refused: "That question is no longer open." };
    // Skipped, it stays on, as its other option says.
    if (request.stopAsking !== undefined)
      return answeredStopAsking(state, command, request, { optionId: DECLINE }, newId);
    const skipped: NewEvent = {
      kind: "request.skipped",
      taskId: request.taskId,
      payload: { turnId: request.turnId, requestId: request.id },
    };
    const running = state.turn(request.turnId)?.status === "running";
    return {
      events: [skipped],
      effects: running ? [respond(state, request, { optionId: DECLINE })] : [],
    };
  },
};

/**
 * A bot that came here from a machine bots work on with no subscription chosen here, or one still
 * arriving, whatever was chosen for it.
 */
export const needsSubscription = (
  bot: Pick<BotRow, "arriving" | "worksOn" | "subscriptionChosen">,
): boolean => bot.arriving || (bot.worksOn === null && !bot.subscriptionChosen);

/** Why no subscription is chosen for a bot whose move here hasn't ended. */
export const STILL_ARRIVING = "Finish moving it, or delete it.";
/** The same while the computer it comes from, `there`, isn't connected. */
export const arrivingAwayLine = (name: string, there = "The other computer"): string =>
  `${there} can't be reached. Finish moving ${name} when it's back. If it's gone for good, ` +
  `remove it, then choose a subscription for ${name}.`;
/** The same once two computers have connected on its join. */
export const arrivingFromTwoLine = (name: string, there = "that computer"): string =>
  `Two computers have connected as ${there}, so ${name} can't finish moving. To go on with what has ` +
  `arrived, remove ${there}, then choose a subscription for ${name}. The ` +
  `rest stays on the computer ${name} came from.`;

/** Why such a bot starts nothing: a message to it is refused, and a routine is skipped. */
export const noSubscriptionLine = (name: string): string =>
  `${name} needs a subscription chosen here before it can work.`;

/** Whether a turn on `agent` runs with no model chosen, as `whyNotRunnable` checks it. */
export const runsWithoutModel = (agent: BotAgent): boolean => !CHOICE_REQUIRED[agent];

/**
 * Why a task's bot can't run a turn now, or undefined when it can: its agent isn't one this engine
 * offers (a record a newer build wrote), it came here from a machine with no subscription chosen
 * here, or it needs a chosen model and has none for the subscription it runs on, the task's own
 * aside.
 */
export function whyNotRunnable(
  state: StateView,
  task: Pick<Task, "botId" | "model">,
  sent?: SentFor,
): string | undefined {
  const bot = state.bot(task.botId);
  if (bot === undefined) return undefined;
  if (bot.failure === "missing") return "That bot is not ready.";
  const agent = sent?.agent ?? bot.agent;
  // Of a bot a newer build put on an agent this one doesn't offer, nothing runs.
  if (!isOffered(bot.agent) || !isOffered(agent)) return NOT_OFFERED_LINE;
  if (sent === undefined && needsSubscription(bot)) return noSubscriptionLine(bot.name);
  if (runsWithoutModel(agent) || (sent ?? task).model !== null) return undefined;
  if (sent !== undefined) return CHOICE_NEEDED_LINE;
  const chosen = bot.model !== null && bot.modelSubscription === bot.subscription;
  return chosen ? undefined : CHOICE_NEEDED_LINE;
}

/** The commands of its own each agent in `SLASH_COMMAND_LINES` may run from a message: none yet. */
const COMMANDS_SENT: Readonly<Partial<Record<BotAgent, readonly string[]>>> = {
  copilot: commandsSent(COPILOT) ?? [],
};

/**
 * Why `words` are not sent to the bot, whoever sends them: its agent runs a command of its own
 * from a message's start, one could turn its asking off, and the first word is such a command that
 * the agent doesn't name as harmless (`SLASH_COMMAND_LINES`). A message that starts with a path
 * goes. Undefined when they are sent.
 */
export function whyCommandRefused(
  state: StateView,
  botId: string,
  words: unknown,
): string | undefined {
  const agent = state.bot(botId)?.agent;
  const line = agent === undefined ? undefined : SLASH_COMMAND_LINES[agent];
  if (line === undefined || typeof words !== "string") return undefined;
  const command = ownCommandIn(words);
  if (command === undefined || (COMMANDS_SENT[agent!] ?? []).includes(command)) return undefined;
  return line;
}

/** `whyNotRunnable` for the task something is in, with that task's own model, or as it was `sent`. */
export const whyTaskNotRunnable = (
  state: StateView,
  of: { taskId: string },
  sent?: SentFor,
): string | undefined => {
  const task = state.task(of.taskId);
  if (task === undefined) return undefined;
  return missingFolderLine(state.bot(task.botId)) ?? whyNotRunnable(state, task, sent);
};

/** The subscription a turn ran on, as its end repeats it: nothing when that is not known. */
const ranOn = (turn: Turn): { subscriptionId?: string } =>
  turn.subscriptionId === undefined ? {} : { subscriptionId: turn.subscriptionId };

/**
 * Whether the list of the subscription the turn ran on, on the computer it ran on, has the model
 * `id` as it stands (#6788). Never another subscription's list, nor the agent's for a named one.
 */
function isListed(state: StateView, turn: Turn, id: unknown): boolean {
  if (typeof id !== "string" || !id.includes("/") || turn.subscriptionId === undefined)
    return false;
  const on = state.subscription(turn.subscriptionId);
  if (on === undefined) return false;
  const has = (models?: readonly KeptModel[]) => models?.some((each) => each.id === id) === true;
  // Another computer runs its agent's own sign-in, never a named one of this engine's.
  if (turn.worksOn !== undefined)
    return on.id === on.agent && has(state.modelsThere(turn.worksOn, on.agent));
  const kept = state.subscriptionState(on.id)?.models;
  return kept != null && has(JSON.parse(kept) as KeptModel[]);
}

/**
 * A turn that may not go on, as a routine's run (`teamRunRefusal`), ended failed with that reason,
 * or as stopped once a Stop was asked.
 */
const failedWith = (
  state: StateView,
  command: Command,
  turn: Turn,
  failureMessage: string,
  newId: () => string,
): ReturnType<Decider> => {
  const payload = turn.stopRequested
    ? { turnId: turn.id, status: "stopped" }
    : { turnId: turn.id, status: "failed", failureKind: "other", failureMessage };
  return RUNNER["turn.end"]!(state, { ...command, payload }, newId);
};

/** For several runs ended in one write: two can be told of in one task, each line in its own place. */
function placing(): (event: NewEvent) => NewEvent {
  /** How many messages these ends write in each task. */
  const told = new Map<string | undefined, number>();
  return (event) => {
    const { ordinal } = event.payload;
    if (typeof ordinal !== "number") return event;
    const before = told.get(event.taskId) ?? 0;
    told.set(event.taskId, before + 1);
    return { ...event, payload: { ...event.payload, ordinal: ordinal + before } };
  };
}

/**
 * Every run that waits and `why` says a reason for, ended with it in this write: each whose input its
 * agent wasn't given (`inputWaits`), and each retry whose time hasn't come, so neither a restart,
 * their computer nor that time starts them later.
 */
function endWaiting(
  state: StateView,
  command: Command,
  why: (turn: Turn) => string | undefined,
  newId: () => string,
): Decided {
  const all: Decided = { events: [], effects: [] };
  const placed = placing();
  for (const taskId of state.tasksAtWork()) {
    for (const turn of state.activeTurns(taskId)) {
      const reason = inputWaits(state, turn) ? why(turn) : undefined;
      if (reason === undefined) continue;
      const ended = failedWith(state, command, turn, reason, newId);
      if ("refused" in ended) continue;
      all.events.push(...ended.events.map(placed));
      all.effects.push(...ended.effects);
      // What opens its session now is told, so the task's next run doesn't wait for that.
      if (turn.status === "running")
        all.effects.push({ kind: "turn.interrupt", payload: { taskId, turnId: turn.id } });
    }
    for (const retry of state.pendingRetries({ taskId })) {
      const failed = retry.state === "scheduled" ? state.turn(retry.turnId) : undefined;
      if (failed && why(failed) !== undefined) all.events.push(cancelled(retry, "not-runnable"));
    }
  }
  return all;
}

/**
 * What a routine held for its team still has waiting, in its chat and its helpers' tasks, ended in
 * the write that records the hold: its team can be confirmed or put back later, and none of it then
 * starts. A run given its input goes on, held to the team as it is (`teamRunRefusal`).
 */
export const endWaitingRuns = (
  state: StateView,
  command: Command,
  checkInId: string | ReadonlySet<string>,
  why: string,
  newId: () => string,
): Decided =>
  endWaiting(
    state,
    command,
    ({ id }) => {
      const source = scheduledTeamOf(state, id)?.id;
      if (source == null) return undefined;
      return (typeof checkInId === "string" ? source === checkInId : checkInId.has(source))
        ? why
        : undefined;
    },
    newId,
  );

/** A subscription on another program which finished a run on this model, only if the
 * current program never did. Removing a subscription keeps the program those runs used. */
export function subscriptionLeft(
  state: StateView,
  taskId: string,
  model: string,
  agent: BotAgent,
): string | undefined {
  let left: string | undefined;
  for (const id of state.finishedOn(taskId, model)) {
    const ran = state.subscription(id)?.agent ?? state.subscriptionRemoval(id)?.agent;
    if (ran === agent) return undefined;
    if (ran !== undefined) left ??= id;
  }
  return left;
}

/** What the turn runner reports. These kinds are never in the scope table: no client sends them. */
const RUNNER: Record<string, Decider> = {
  "turn.begin"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "queued") return NOTHING;
    const stale = teamRunRefusal(state, turn.id);
    if (stale !== undefined) return failedWith(state, command, turn, stale, newId);
    const subscriptionId = text(command, "subscriptionId");
    // A retry runs on the subscription it was asked for, never one its bot was moved to since, and
    // only in the folder it may run in.
    const retry = turn.retryOf === undefined ? undefined : state.retryOf(turn.retryOf);
    if (retry !== undefined) {
      const why =
        subscriptionId !== retry.subscriptionId
          ? "moved"
          : !folderHolds(state, retry)
            ? "folder"
            : undefined;
      if (why !== undefined) {
        const payload = { turnId: retry.turnId, why, retryTurnId: turn.id };
        return {
          events: [{ kind: "turn.retry.cancelled", taskId: turn.taskId, payload }],
          effects: [],
        };
      }
    }
    const model = text(command, "model");
    const folder = text(command, "folder");
    const on = state.startsOn(turn.id, command.payload);
    // A retry's message stays: the answer of the try before stands below it.
    const message = turn.retryOf === undefined ? state.message(turn.messageId) : undefined;
    const place: { ordinal?: number } = message ? placeNow(state, message) : {};
    const payload = {
      turnId: turn.id,
      ...(on && {
        runsOn: runsOnOf(turn.taskId, on),
        fast: on.fast && command.payload.fastUnavailable !== true,
      }),
      ...place,
      canSteer: command.payload.canSteer === true,
      fastUnavailable: command.payload.fastUnavailable === true,
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      ...(model === undefined ? {} : { model }),
      ...(folder === undefined ? {} : { folder }),
      ...(command.payload.folderHeld === true && { folderHeld: true }),
      handed: turn.handed,
      // What a turn that only answers was told is in no conversation a later turn could go on with.
      ...(state.message(turn.messageId)?.via !== undefined &&
        state.workOf(turn.messageId) === undefined && { apart: true }),
    };
    const began = { kind: "turn.began", taskId: turn.taskId, payload };
    const told = ownerTold(state, turn, command.at, newId, place.ordinal);
    return { events: [began, ...told], effects: [] };
  },

  /**
   * A turn a restart put back while it ran begins its new attempt, on what it began on. One whose
   * bot moved to another subscription, model or folder since, whose subscription's folder changed,
   * or that may no longer go again (asked to stop, its task archived, past its time limit), ends
   * instead, as a restart ends a turn.
   */
  "turn.resume"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const attempt = state.attempt(turn.id);
    if (attempt?.phase !== "queued" || attempt.recoveredAt === null) return NOTHING;
    const stale = turn.stopRequested ? undefined : teamRunRefusal(state, turn.id);
    if (stale !== undefined) return failedWith(state, command, turn, stale, newId);
    const on = {
      subscriptionId: text(command, "subscriptionId") ?? "",
      model: text(command, "model") ?? null,
      folder: text(command, "folder") ?? "",
    };
    // Checked again as it begins: stopped, archived, past its time limit, or moved since.
    if (!mayGoAgain(state, turn, command.at) || whyNotResumed(state, turn, on) !== undefined) {
      const reasons = [
        ...movedReasons(state, turn, on),
        ...restartReasons(state, turn, command.at).filter((each) => each === "time-limit"),
      ];
      return endedByRestart(state, turn, command.at, newId, reasons);
    }
    const payload = {
      turnId: turn.id,
      generation: attempt.generation,
      subscriptionId: on.subscriptionId,
      ...(on.model === null ? {} : { model: on.model }),
      folder: on.folder,
      ...(command.payload.folderHeld === true && { folderHeld: true }),
    };
    return { events: [{ kind: "turn.resumed", taskId: turn.taskId, payload }], effects: [] };
  },

  /** The turn's input is being given to the agent's program, with the unlinks its note tells. */
  "turn.hand"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const told = Array.isArray(command.payload.told) ? command.payload.told : [];
    const asked = Array.isArray(command.payload.replies) ? command.payload.replies : [];
    const waits = Array.isArray(command.payload.leftOut) ? command.payload.leftOut : [];
    // Only the replies that came back late to this turn's task and are this turn's to give.
    const given = asked.length + waits.length === 0 ? [] : state.lateReplies(turn.id);
    const late = new Set(given.map((message) => message.id));
    const replies = asked.filter((id) => late.has(String(id))).map(String);
    // Those it had no room for, which wait for a later turn.
    const leftOut = waits.filter((id) => late.has(String(id))).map(String);
    // The lines its bot now knows of: told of what came over, or given it with the conversation.
    const lines = command.payload.lines === true ? state.untoldLines(turn.taskId) : [];
    const payload = {
      turnId: turn.id,
      told,
      handed: true,
      ...(lines.length === 0 ? {} : { lines }),
      ...(replies.length === 0 ? {} : { replies }),
      ...(leftOut.length === 0 ? {} : { leftOut }),
    };
    return { events: [{ kind: "turn.handed", taskId: turn.taskId, payload }], effects: [] };
  },

  /**
   * The turn's agent said its conversation is too long to go on: the turn goes on in a new one,
   * unless it did anything, was asked to stop, or may no longer go (its task archived, its time
   * limit passed). Once a turn: the runner sends it under one id a turn, which is decided once,
   * restarts included.
   */
  "turn.afresh"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    const attempt = turn && state.attempt(turn.id);
    if (turn?.status !== "running" || attempt?.phase !== "sending") return NOTHING;
    if (!mayGoAgain(state, turn, command.at) || state.didAnything(turn.id)) return NOTHING;
    const payload = { turnId: turn.id, generation: attempt.generation + 1 };
    return { events: [{ kind: "turn.afresh", taskId: turn.taskId, payload }], effects: [] };
  },

  /** A steered message is being given to the agent's program. */
  "message.hand"(state, command) {
    const message = state.message(text(command, "messageId") ?? "");
    if (message?.status !== "steered" || state.given(message.id)) return NOTHING;
    const payload = { messageId: message.id };
    return { events: [{ kind: "message.handed", taskId: message.taskId, payload }], effects: [] };
  },

  /**
   * The turn has run for the engine's limit: stopped as a person's Stop stops it, saying why. Of
   * the runs it started, only those it waits on that wait on an approval stop too (`stopBlocked`).
   */
  "turn.limit"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const stopped = stopTurn(turn, "limit");
    if (stopped.events.length === 0) return stopped;
    const reached = stopBlocked(state, turn, command);
    return {
      events: [...stopped.events, ...reached.events],
      effects: [...stopped.effects, ...reached.effects],
    };
  },

  "turn.end"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn === undefined || (turn.status !== "queued" && turn.status !== "running")) {
      return NOTHING;
    }
    const { status, failureKind, failureMessage, failureDetail, failureChoice, resetsAt } =
      command.payload;
    if (status !== "finished" && status !== "stopped" && status !== "failed") {
      return { refused: "A turn ends finished, stopped or failed." };
    }
    const { usage, ranModel, ranEffort } = command.payload;
    const report =
      turn.handed && failureKind !== "model-refused"
        ? runReport(ranModel, ranEffort, isListed(state, turn, ranModel))
        : {};
    if (command.payload.delegated && status === "finished") {
      // Its program was ended as the task it started took over, so its last call may be cut.
      const events = finishedDelegation(state, turn, {
        ...runUsed(state, turn, usage, false, ranModel),
        ...report,
      });
      if (events) {
        const delegated = { events, effects: [] };
        restoreSteers(state, turn, newId, delegated);
        return delegated;
      }
    }
    const detail =
      (failureKind === "model-refused" ||
        failureKind === "busy" ||
        failureKind === "process-ended" ||
        failureKind === "other") &&
      typeof failureDetail === "string"
        ? { failureDetail }
        : {};
    // The choice an authentication was asked for, or the model refused, on those failures alone;
    // the bot's rules, on a failure their agent couldn't be held to; the agent's free models, on
    // their own limit.
    const choice =
      ((failureKind === "auth-required" || failureKind === "model-refused") &&
        typeof failureChoice === "string" &&
        failureChoice !== "") ||
      (failureKind === "other" && failureChoice === RULES_CHOICE) ||
      (failureKind === "usage-limit" &&
        (failureChoice === FREE_MODELS_CHOICE || isModelLimitChoice(failureChoice)))
        ? { failureChoice }
        : {};
    const failure =
      status === "failed" ? { failureKind, failureMessage, ...detail, ...choice, resetsAt } : {};
    // A stop the engine asked for says why on the turn's end.
    const why =
      status === "stopped" && turn.stopReason !== null ? { stopReason: turn.stopReason } : {};
    const { answerIds, answeredRequest, replyId } = command.payload;
    const questions =
      status === "finished" && !turn.stopRequested && typeof replyId === "string"
        ? state.requestsOf(turn.id).filter((request) => request.kind === "question")
        : [];
    const question = questions[0];
    const option = (question?.answer as { optionId?: unknown } | null)?.optionId;
    const reply =
      questions.length === 1 &&
      question?.id === answeredRequest &&
      question?.status === "answered" &&
      typeof option === "string" &&
      option !== DECLINE &&
      !question.secret
        ? { answeredRequest, replyId }
        : {};
    const back = repliedBack(state, turn, status, newId, answerIds, failureKind);
    // A handed message's run that failed on a plan's limit whose retry can still come: told as
    // ended once none can, at the latest when that limit resets (`handedRetryOver`).
    const ended: Turn = {
      ...turn,
      status: "failed",
      failureKind: failureKind as Turn["failureKind"],
      resetsAt: typeof resetsAt === "number" ? resetsAt : null,
    };
    const retryable =
      status === "failed" &&
      handedAttempt(state, turn) !== undefined &&
      retryMayCome(state, ended, command.at);
    const over: NewEffect[] = retryable
      ? [{ kind: "turn.retry.over", payload: { turnId: turn.id }, availableAt: ended.resetsAt! }]
      : [];
    const endedTurn = {
      events: [
        ...(status === "failed" ? cutOffRequests(state, turn) : []),
        ...t3LeftCalls(state, turn),
        ...leftUnanswered(state, turn),
        {
          kind: "turn.ended",
          taskId: turn.taskId,
          payload: {
            turnId: turn.id,
            status,
            ...failure,
            ...why,
            ...ranOn(turn),
            ...reply,
            handed: turn.handed,
            ...runUsed(state, turn, usage, status === "finished", ranModel),
            ...report,
          },
        },
        ...(status === "finished" ? [] : waitsLeft(state, turn)),
        ...settledHandoff(state, turn, status),
        ...endedTarget(state, turn, status, retryable),
        ...back.events,
      ],
      effects: [...back.effects, ...over],
    };
    // The record ends the turn only once this is written: its own wait isn't in `state` yet.
    const wait = status === "failed" ? waitsUntil({ ...ended, endedAt: command.at }) : undefined;
    restoreSteers(state, turn, newId, endedTurn, wait);
    return endedTurn;
  },

  "turn.message"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    const messageId = text(command, "messageId");
    if (turn?.status !== "running" || messageId === undefined) return NOTHING;
    const known = state.message(messageId);
    // Only this turn's own unfinished reply can take another piece under the same id.
    if (
      known !== undefined &&
      (known.role !== "bot" || known.turnId !== turn.id || known.status !== "streaming")
    )
      return NOTHING;
    // Where it came into its turn among the calls, fixed by its first piece.
    const callsBefore = known === undefined ? state.callCount(turn.id) : known.callsBefore;
    // A reply to a call's words is the call's too, fixed by its first piece.
    const call = known === undefined ? state.turnCall(turn.id) : known.call?.id;
    // So is the thread of the person's message it is the first to follow.
    const after = known === undefined ? state.message(text(command, "after") ?? "") : undefined;
    const thread = after?.turnId === turn.id ? after.replyTo : known?.thread;
    const payload = {
      messageId,
      turnId: turn.id,
      text: String(command.payload.text ?? ""),
      status: command.payload.whole === true ? "whole" : "streaming",
      ordinal: known?.ordinal ?? nextOrdinal(state, turn.taskId),
      ...(callsBefore === undefined ? {} : { callsBefore }),
      ...(call === undefined ? {} : { call: { id: call } }),
      ...(thread && { thread }),
    };
    // A reply spoken on a call that ended while it was still being written is cut once it is whole.
    const cut =
      call !== undefined && payload.status === "whole"
        ? finishedCut(state, messageId, call, payload.text)
        : [];
    return {
      events: [
        ...resumedBy(state, turn, command.at),
        { kind: "bot.message", taskId: turn.taskId, payload },
        ...cut,
      ],
      effects: [],
    };
  },

  /** Whole bot messages of a running turn marked as progress on the way to its answer, or not. */
  "turn.progress"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    const { messageIds, progress } = command.payload;
    if (turn?.status !== "running" || !Array.isArray(messageIds)) return NOTHING;
    const ids = messageIds.filter((id) => {
      const message = typeof id === "string" ? state.message(id) : undefined;
      return message?.turnId === turn.id && message.role === "bot" && message.status === "whole";
    });
    if (ids.length === 0) return NOTHING;
    return {
      events: [
        {
          kind: "message.progress",
          taskId: turn.taskId,
          payload: { turnId: turn.id, messageIds: ids, progress: progress === true },
        },
      ],
      effects: [],
    };
  },

  // The Mac's last reply belongs to this one existing call even after its turn has
  // stopped. Use the ordinary failed call the apps already show. No message, effect
  // or turn transition, and no text from the field or the agent program.
  "turn.typing.stopped"(state, command) {
    const { taskId, turnId, itemId, count, unsure } = command.payload;
    if (
      command.from ||
      typeof turnId !== "string" ||
      typeof itemId !== "string" ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 4096 ||
      (unsure !== undefined && unsure !== true)
    )
      return NOTHING;
    const turn = state.turn(turnId);
    if (
      !turn?.stopRequested ||
      turn.taskId !== taskId ||
      (turn.status !== "running" && turn.status !== "stopped")
    )
      return NOTHING;
    const item = state.item(turnId, itemId);
    if (
      item?.kind !== "tool_call" ||
      item.engineTool !== "computer" ||
      (item.status !== "running" && item.status !== "interrupted")
    )
      return NOTHING;
    const detail = typingStopped({ count, unsure });
    const payload = {
      turnId,
      itemId,
      kind: item.kind,
      title: item.title,
      engineTool: item.engineTool,
      status: "failed",
      detail,
    };
    return {
      events: [
        {
          kind: "item.changed",
          taskId: turn.taskId,
          payload,
          beside: { told: "Computer use stopped." },
        },
      ],
      effects: [],
    };
  },

  "turn.item"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const { itemId, kind, status, title, detail, input, inputCut, startedTaskId } = command.payload;
    // The program can close an open call as interrupted just before it ends the
    // turn. Its generic closing report cannot erase the Mac's own answer.
    if (turn.stopRequested && kind === "tool_call" && status === "interrupted") {
      const known = state.item(turn.id, String(itemId));
      if (known?.engineTool === "computer" && known.status === "failed") return NOTHING;
    }
    // A call of the engine's own tool, as the runner proved it: the tool's name, and the record's
    // title it gave, cut to the limit.
    const { engineTool, engineTitle, engineExisted, engineRefused, refusedFiles, filesRead, told } =
      command.payload;
    const onlyReads = command.payload.onlyReads === true;
    const engine =
      typeof engineTool === "string" && ENGINE_TOOL_NAME.test(engineTool)
        ? {
            engineTool,
            ...(typeof engineTitle === "string" && engineTitle !== ""
              ? { engineTitle: engineTitle.slice(0, MAX_ENGINE_TITLE_CHARS) }
              : {}),
            ...(engineExisted === true ? { engineExisted } : {}),
            ...(engineRefused === true ? { engineRefused } : {}),
            ...(engineRefused === true && refusedFiles !== undefined ? { refusedFiles } : {}),
          }
        : {};
    const started = startedFields(state, turn, startedTaskId);
    // The call's input comes with its first event alone; a later one reads it as kept. Either is
    // read as the record keeps it, through the one decoder a reread uses: cut, it is none.
    const givenInput = () =>
      inputCut === true
        ? null
        : input !== undefined
          ? keptInput(JSON.stringify(input))
          : state.itemInput(turn.id, String(itemId));
    const asked = askedOf(state, turn, {
      status,
      engineTool: "engineTool" in engine ? engine.engineTool : undefined,
      startedTaskId:
        typeof startedTaskId === "string"
          ? startedTaskId
          : state.itemStartedTask(turn.id, String(itemId)),
      input: givenInput,
    });
    const service = serviceOfCall({
      ...{ id: itemId, kind, title, input: givenInput },
      engineTool: "engineTool" in engine ? engine.engineTool : undefined,
    });
    const changes = checkedChanges(command.payload.changes);
    const total = Number(command.payload.changesTotal ?? changes?.length ?? 0);
    const carried =
      changes === undefined
        ? {}
        : {
            changes: changes.slice(0, EVENT_CHANGES_MAX),
            changesTotal: Math.max(total, changes.length),
          };
    const payload = {
      turnId: turn.id,
      itemId,
      kind,
      status,
      title,
      detail: detail ?? null,
      ...(input === undefined ? {} : { input }),
      ...(inputCut === true ? { inputCut } : {}),
      ...carried,
      ...started,
      ...asked,
      ...engine,
      ...(service === undefined ? {} : { service }),
      ...(filesRead === undefined ? {} : { filesRead }),
      ...(onlyReads && { onlyReads }),
    };
    const item: NewEvent = {
      ...{ kind: "item.changed", taskId: turn.taskId, payload },
      ...(typeof told === "string" && "engineTool" in engine && { beside: { told } }),
    };
    // The rest of a completed item's changes go to its task's list in events of the same size.
    const rest: NewEvent[] = [];
    for (
      let at = EVENT_CHANGES_MAX;
      status === "completed" && at < (changes?.length ?? 0);
      at += EVENT_CHANGES_MAX
    ) {
      const piece = changes?.slice(at, at + EVENT_CHANGES_MAX);
      rest.push({
        kind: "item.files",
        taskId: turn.taskId,
        payload: { turnId: turn.id, itemId, changes: piece },
      });
    }
    // A send to T3 Code whose call came back with no receipt is told its item here.
    const sent =
      status === "running" || "engineTool" in engine
        ? []
        : t3ClosedItem(state, turn.id, { id: String(itemId), title, input: givenInput });
    return {
      events: [...resumedBy(state, turn, command.at), item, ...rest, ...sent],
      effects: [],
    };
  },

  "turn.request"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const { requestId, kind, prompt, options, status, action, itemId } = command.payload;
    const { text: given, textCut, ownerOnly, byOwner, t3Code, stopAsking, files } = command.payload;
    const { address, toBot, routineTarget } = command.payload;
    if (stopAsking === "asked" && status === "open") {
      const why = stopAskingRefusal(state, turn);
      if (why !== undefined) return why;
    }
    if ((action as AgentRequest["action"])?.macControl === "asked" && status === "open") {
      const why = macControlRefusal(state, turn);
      if (why !== undefined) return why;
    }
    // Asked to stop, it asks nothing new: its task may have been archived and restored since. What
    // comes of one it asked before is still kept.
    if (turn.stopRequested && state.request(turn.id, String(requestId)) === undefined)
      return NOTHING;
    const work = workIn(state, turn.id) !== undefined;
    const standing = standingAnswer(state, turn, command.payload);
    const asked = action as RequestAction | undefined;
    // With a Member's words in the turn, and in real work, no yes is offered that its program would go
    // on using: its session can be kept for the next. This Mac's is the engine's own.
    const once =
      kind === "approval" &&
      Array.isArray(options) &&
      asked?.computer === undefined &&
      asksForWords(state, turn.id);
    // An email's files are the engine's own copies, in the record before its card opens.
    let kept: NewEvent[] = [];
    let shown = asked;
    const had = state.request(turn.id, String(requestId))?.action?.mail?.files;
    if (had !== undefined && asked?.mail !== undefined) {
      // Asked before: the card, as its call ends, keeps the files it opened with.
      shown = { ...asked, mail: { ...asked.mail, files: had } };
    } else if (command.payload.mailFiles !== undefined) {
      if (asked?.mail?.state !== "waiting" || status !== "open") return { refused: "Bad files." };
      const { mailFiles: given } = command.payload;
      const made = mailFiles(state, turn.taskId, String(requestId), given, newId);
      if ("refused" in made) return made;
      kept = made.events;
      shown = { ...asked, mail: { ...asked.mail, files: made.files } };
    }
    // Said on the card while there is an account of theirs to close.
    if (
      asked !== undefined &&
      kind === "approval" &&
      status === "open" &&
      letInByYes({ id: String(requestId), kind, action: asked }) !== undefined &&
      hasAccountsToClose(state, turn.id)
    )
      shown = { ...asked, closesAccounts: true };
    // A runner from before file scopes still calls the whole Read tool exact.
    const oldRead =
      shown?.kind === "tool" &&
      shown.tool === "Read" &&
      (shown.exact === true ||
        (shown.readScope &&
          shown.readScope !== "once" &&
          shown.readScope.kind === "read_folder" &&
          !shown.readFolders?.length));
    const offered =
      (once || oldRead) && Array.isArray(options)
        ? options.filter((each) => !ALLOW_ON.has(each?.id))
        : options;
    // The whole text an approval's words cut, kept as given within its bound, or not at all.
    const whole =
      kind === "approval" && typeof given === "string" && given.length <= CARD_TEXT_MAX_CHARS
        ? { text: given, ...(textCut === true && { textCut: true }) }
        : {};
    const payload = {
      turnId: turn.id,
      requestId,
      kind,
      prompt,
      options: offered,
      status: standing === undefined ? status : "answered",
      ...(shown === undefined
        ? {}
        : {
            action:
              work || oldRead || (once && shown.readScope !== undefined) ? notExact(shown) : shown,
          }),
      ...(typeof itemId === "string" ? { itemId } : {}),
      ...whole,
      ...(ownerOnly === true && { ownerOnly }),
      ...(ownerOnly === true && typeof address === "string" && { address }),
      ...(command.payload.ruleAsked === true && { ruleAsked: true }),
      ...(kind === "question" && command.payload.secret === true && { secret: true }),
      ...(kind === "question" && command.payload.optionsOnly === true && { optionsOnly: true }),
      ...(kind === "question" && command.payload.several === true && { several: true }),
      ...(status === "dismissed" && command.payload.unanswered === true && { unanswered: true }),
      ...(byOwner === true && { byOwner }),
      ...(byOwner === true && (t3Code === "send" || t3Code === "start") && { t3Code }),
      ...(stopAsking === "asked" && { stopAsking }),
      ...(Array.isArray(files) && { files }),
      ...((routineTarget === "one-task" || routineTarget === "new-task") && { routineTarget }),
      ...(typeof toBot === "object" && toBot !== null && { toBot }),
    };
    const changed: NewEvent = { kind: "request.changed", taskId: turn.taskId, payload };
    if (standing === undefined) {
      // Asking anew closes what an earlier run of the routine asked, unless that run is still under
      // way beside this one, as one by hand can be.
      const older = kind === "question" && status === "open" ? state.routineQuestions(turn.id) : [];
      const closed = older.map((each): NewEvent => ({
        kind: "request.closed",
        taskId: each.taskId,
        payload: { turnId: each.turnId, requestId: each.id },
      }));
      const events = [...resumedBy(state, turn, command.at), ...kept, ...closed, changed];
      return { events, effects: [] };
    }
    const answer = { ...standing, standing: true };
    const ids = { taskId: turn.taskId, turnId: turn.id, id: String(requestId) };
    return {
      events: [
        ...resumedBy(state, turn, command.at),
        changed,
        {
          kind: "request.answered",
          taskId: turn.taskId,
          payload: { turnId: turn.id, requestId, answer },
        },
      ],
      effects: [respond(state, ids, standing)],
    };
  },

  "turn.session"(state, command) {
    const taskId = text(command, "taskId");
    const agentSessionId = text(command, "agentSessionId");
    if (taskId === undefined || agentSessionId === undefined || !state.task(taskId)) return NOTHING;
    const subscription = text(command, "subscriptionId");
    // The folder the session was opened in (the runner's, null on a default subscription): kept
    // with the id only while it is still the one its subscription is confirmed on, in this same
    // commit; a session of a folder replaced since says nothing that is kept. Without it, the id
    // is kept with no folder, which on a named subscription proves nothing.
    const { home } = command.payload;
    const opened = home === null || typeof home === "string" ? home : undefined;
    if (opened !== undefined) {
      const now =
        subscription === undefined ? null : state.subscription(subscription)?.homeIdentity;
      if (opened !== (now ?? null)) return NOTHING;
    }
    // What the program said the session runs on, each kept only as an id is: as given or not at all.
    const ran = Object.fromEntries(
      (["model", "effort", "tier"] as const).flatMap((key) => {
        const value = command.payload[key];
        return isModelId(value) ? [[key, value]] : [];
      }),
    );
    const given = text(command, "given");
    const payload = {
      agentSessionId,
      ...(subscription === undefined ? {} : { subscription }),
      // The hashes of the bot's own text the conversation has (`givenText`).
      ...(given === undefined ? {} : { givenHash: given }),
      // Only whether its folder was checked: the folder itself never leaves the engine.
      ...(opened === undefined ? {} : { inFolder: true }),
      // The program began it just now: what it has used counts from nothing.
      ...(command.payload.begun === true && { begun: true }),
      ...ran,
    };
    return {
      events: [{ kind: "agent.session", taskId, payload }],
      effects: [],
    };
  },

  "turn.line"(state, command, newId) {
    const taskId = text(command, "taskId");
    const line = text(command, "text");
    if (taskId === undefined || line === undefined || !state.task(taskId)) return NOTHING;
    const payload = {
      messageId: newId(),
      role: "system",
      text: line,
      status: "whole",
      ordinal: nextOrdinal(state, taskId),
    };
    return { events: [{ kind: "message.sent", taskId, payload }], effects: [] };
  },

  /**
   * A new conversation is still to be handed the conversation so far. Nothing to write: the receipt
   * keeps it, past its session's close and a restart.
   */
  "turn.history.owed": () => NOTHING,

  /**
   * A new conversation was handed the conversation so far, and the line that says so waits for its
   * first answer. Nothing to write: the receipt keeps it, past its session's close and a restart.
   */
  "turn.line.owed": () => NOTHING,

  /**
   * Something in the bot's folder the engine left as it was, said in one line in the task; or,
   * with `more`, how many more were left than a turn says one by one.
   */
  "turn.skill.left"(state, command, newId) {
    const taskId = text(command, "taskId");
    if (taskId === undefined || !state.task(taskId)) return NOTHING;
    const line = skillLine(command.payload);
    if (line === undefined) return NOTHING;
    const payload = {
      messageId: newId(),
      role: "system",
      text: skillLineText(line),
      status: "whole",
      ordinal: nextOrdinal(state, taskId),
      line,
    };
    return { events: [{ kind: "message.sent", taskId, payload }], effects: [] };
  },

  /**
   * What the agent's program said of itself, in one line in the task: a `warning`, a count of
   * `more` warnings than a turn names, a `toolServer` that did not start, or what the bot's folder
   * means while it asks first: the connected tools it brings stay off (`folderToolsOff`), every
   * command asks (`folderAsksEach`), or its settings are left out (`folderSettingsOff`). The runner
   * has taken the paths out; each is cut again here. That a file wasn't read (`fileUnsaid`) is one
   * of words, so an app of any version shows it. That a run went without its bot's accounts
   * (`accountsOff`) is too, under a mark by which only those who see the accounts are sent it.
   */
  "turn.notice"(state, command, newId) {
    const taskId = text(command, "taskId");
    if (taskId === undefined || !state.task(taskId)) return NOTHING;
    const { accountsOff, fileUnsaid, agent } = command.payload;
    const words = accountsOff === true || fileUnsaid === true;
    let line = words ? undefined : noticeLine(command.payload);
    if (command.payload.googleAccess === true) {
      const turn = state.turn(text(command, "turnId") ?? "");
      const who = state.bot(state.task(taskId)!.botId);
      if (
        !who ||
        turn?.taskId !== taskId ||
        turn.status !== "running" ||
        turn.stopRequested ||
        !state.sentByClient(turn.messageId) ||
        !state.begunByPerson(taskId)
      )
        return NOTHING;
      line = { kind: "google-access", botId: who.id, botSequence: who.botSequence };
    }
    if (line === undefined && !words) return NOTHING;
    const bot = state.bot(state.task(taskId)!.botId)?.name ?? "The bot";
    const payload = {
      messageId: newId(),
      role: "system",
      text: line
        ? noticeLineText(line, bot)
        : accountsOff === true
          ? folderHeldText(bot)
          : fileUnsaidText(bot, AGENT_NAMES[agent as BotAgent]),
      status: "whole",
      ordinal: nextOrdinal(state, taskId),
      ...(line && { line }),
      ...(accountsOff === true && { line: { kind: FOLDER_HELD_LINE } }),
    };
    return { events: [{ kind: "message.sent", taskId, payload }], effects: [] };
  },

  /**
   * What a bot does by itself and when it asks, while it asks first, in one line of words, so an app
   * of any version shows it. Once a bot, in the chat a person writes in, never in one that a routine
   * or another bot began; and once more after asking first was off. What it works without for that
   * (`parts`) is kept for its settings, which say it beside the switch, never the chat.
   */
  "turn.asks-without"(state, command, newId) {
    const taskId = text(command, "taskId") ?? "";
    const task = state.task(taskId);
    const turn = state.turn(text(command, "turnId") ?? "");
    const parts = text(command, "parts");
    if (task === undefined || turn?.taskId !== taskId || parts === undefined) return NOTHING;
    if (!state.sentByClient(turn.messageId) || !state.begunByPerson(taskId)) return NOTHING;
    const { botId } = task;
    const said = state.saidWithout(botId);
    if (said === parts) return NOTHING;
    const kept = { kind: "bot.asks-without", payload: { botId, parts } };
    const bot = state.bot(botId);
    if (said !== undefined || bot === undefined) return { events: [kept], effects: [] };
    const payload = {
      messageId: newId(),
      role: "system",
      text: doesByItself(bot.name, {
        permissions: "ask",
        agent: String(command.payload.agent),
        rules: bot.rules,
        askFirst: bot.askFirst,
        kept: true,
      }),
      status: "whole",
      ordinal: nextOrdinal(state, taskId),
    };
    return { events: [{ kind: "message.sent", taskId, payload }, kept], effects: [] };
  },

  /**
   * A message that was to steer a turn that ended first gets a turn of its own, after a person's Stop
   * too: that ends the run, not what was written after it. So does one the program refused or surely
   * never took (`refused`). One it was given, and may have taken, gets a turn written failed, which
   * says so, and the person sends it again or not. `stopped`: the program ended
   * first; `silent`: it still runs, and only its time to answer is over; neither: the engine ended.
   * `now`: it was sent into the turn with Send now.
   */
  "message.requeue"(state, command, newId) {
    const message = state.message(text(command, "messageId") ?? "");
    if (message?.status !== "steered") return NOTHING;
    const { given, refused, silent, stopped, now } = command.payload;
    const mayHaveIt = state.given(message.id) && refused !== true;
    const why = silent === true ? "silent" : stopped === true ? "stopped" : undefined;
    const failed = mayHaveIt ? unsaid(state, message, why) : undefined;
    // Given before it was sent now into this turn, it stays given (`queued.send-now`).
    const own = requeued(state, message, newId, given === true, failed);
    return own.effects.length === 0 ? own : inPlace(state, message, own, now === true);
  },

  /**
   * The program said after its time was over whether it `took` a message sent into `turnId`, which
   * still runs: taken, it is in that turn as if it had said so at once; refused, its own turn stays
   * failed, with the refusal's words (`why`).
   */
  "message.answered-late"(state, command, newId) {
    const message = state.message(text(command, "messageId") ?? "");
    const running = state.turn(text(command, "turnId") ?? "");
    const own = state.turnOfMessage(message?.id ?? "");
    if (message === undefined || running?.status !== "running" || own?.status !== "failed")
      return NOTHING;
    // Still as it was written then: never begun.
    if (own.startedAt !== null) return NOTHING;
    const { taskId } = message;
    const { took, why } = command.payload;
    const payload = {
      messageId: message.id,
      queuedTurnId: own.id,
      turnId: running.id,
      callsBefore: state.callCount(running.id),
      // The program's answer: nobody did anything in the chat.
      late: true,
    };
    const back = { kind: "message.steered", taskId, payload };
    if (took === true) {
      const handed = { kind: "message.handed", taskId, payload: { messageId: message.id } };
      return { events: [back, handed], effects: [] };
    }
    const [queued] = queueTurn(state, taskId, message.id, newId).events;
    const ended = {
      turnId: queued!.payload.turnId,
      status: "failed",
      failureKind: "other",
      failureMessage: typeof why === "string" && why !== "" ? why : null,
      handed: false,
      late: true,
    };
    return { events: [back, queued!, { kind: "turn.ended", taskId, payload: ended }], effects: [] };
  },

  /** The runner's: what became of the private answers to `requestIds`, given together. */
  "request.delivered"(state, command) {
    const { turnId, requestIds, delivery } = command.payload as {
      turnId: string;
      requestIds: readonly string[];
      delivery: "given" | "unsure";
    };
    const sent = state
      .requestsOf(turnId)
      .filter(({ id, delivery: now }) => now === "sending" && requestIds.includes(id));
    return { events: sent.map((request) => deliveryOf(request, delivery)), effects: [] };
  },

  /**
   * An answer the turn was no longer there to take. `stillAsks`: a private one its program never
   * had, and which it waits for still.
   */
  "request.forward"(state, command, newId) {
    const request = requestOf(state, command);
    const answer = request?.answer as Answer | null | undefined;
    if (request?.status !== "answered") return NOTHING;
    // A private one is never a message to another run.
    if (request.delivery !== undefined) {
      // A restart may have said already what became of it.
      if (request.delivery !== "sending") return NOTHING;
      if (command.payload.stillAsks === true && stillGoes(state.turn(request.turnId)))
        return { events: [deliveryOf(request, "not-given", true)], effects: [] };
      const bot = state.bot(state.task(request.taskId)?.botId ?? "")?.name ?? "The bot";
      const payload = {
        messageId: newId(),
        role: "system",
        status: "whole",
        ordinal: nextOrdinal(state, request.taskId),
        text: `The answer didn't reach ${bot}. ${bot} has to ask the question again.`,
      };
      const line = { kind: "message.sent", taskId: request.taskId, payload };
      return { events: [deliveryOf(request, "not-given"), line], effects: [] };
    }
    if (answer == null) return NOTHING;
    // It has a turn of its own already: a restart left it to the person (`maybeGiven`).
    const { taskId, turnId } = request;
    const own = ({ answers, turnId: at }: Message) =>
      answers?.turnId === turnId && answers.requestId === request.id && at !== turnId;
    if (state.messages(taskId).some(own)) return NOTHING;
    // Its answer did all it does as it was given.
    if (request.stopAsking !== undefined) return NOTHING;
    // The answer stays as it was taken; a bot that can't run now is given no turn for it, and
    // nothing is sent again. An archived task's is set aside for its next turn (`answerAsMessage`).
    const sent = state.steerSentFor(answerOfTurn(state, request)?.id ?? "");
    if (
      request.kind === "question" &&
      (whyTaskNotRunnable(state, request, sent) !== undefined ||
        leftItsMachine(state, request.turnId, sent) ||
        teamRunRefusal(state, request.turnId) !== undefined)
    ) {
      return NOTHING;
    }
    // Its run ended before it had the answer: the chat keeps it for the next one, and says so.
    if (command.payload.liveOnly === true && !stillGoes(state.turn(turnId))) {
      const kept = answerAsMessage(state, request, answer, newId, false);
      const bot = state.bot(state.task(taskId)?.botId ?? "")?.name ?? "The bot";
      const payload = {
        messageId: newId(),
        role: "system",
        status: "whole",
        ordinal: nextOrdinal(state, taskId) + 1,
        text: `The run ended before ${bot} had your answer. ${bot} gets it with your next message.`,
      };
      return { ...kept, events: [...kept.events, { kind: "message.sent", taskId, payload }] };
    }
    const after = afterTurnEnded(state, request, answer, newId);
    // An approved email whose call had ended: nothing was there to send it.
    const mail = request.action?.mail;
    return mail?.state === "sending"
      ? { ...after, events: [mailChanged(request, mail, "not-sent", command.at), ...after.events] }
      : after;
  },

  /**
   * A turn a restart put back whose settings changed while its session opened, before anything was
   * given to the agent: ended as a restart ends a turn, never given its input on what it was not
   * begun on.
   */
  "turn.restart.end"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running") return NOTHING;
    const attempt = state.attempt(turn.id);
    if (attempt?.phase !== "claimed" || attempt.recoveredAt === null) return NOTHING;
    // What the runner found moved while the session opened, only reasons of the known kinds.
    const given = Array.isArray(command.payload.reasons) ? command.payload.reasons : [];
    const reasons = RECOVERY_REASONS.filter((each) => given.includes(each));
    return endedByRestart(state, turn, command.at, newId, reasons);
  },

  /** At the first start of an update: what waits for a bot or task that is gone ends (`orphaned`). */
  "turns.orphaned": (state, command, newId) =>
    endWaiting(state, command, (turn) => orphaned(state, turn), newId),

  /** At the start of a copied record (`copied.ts`): all that waits in it ends, and says `why`. */
  "turns.copied": (state, command, newId) =>
    endWaiting(state, command, () => text(command, "why"), newId),

  /**
   * The engine's own, once its runs are recovered and before any goes: each of `messages` is a
   * private answer that now says "Answered". What of them still waits has nothing to give a bot, so it
   * is taken back as a cancel takes it. A question none of whose messages a bot ever got
   * says that it has to be answered again.
   */
  "answers.close"(state, command, newId) {
    const decided: Decided = { events: [], effects: [] };
    const { events } = decided;
    /** Of each question, whether a bot was given an answer to it that isn't taken back now. */
    const given = new Map<AgentRequest, boolean>();
    const asked = new Map<string, AgentRequest>();
    for (const [id, question] of command.payload.messages as Said[]) {
      const message = state.message(id);
      if (message === undefined) continue;
      const key = JSON.stringify(question);
      const request =
        asked.get(key) ?? (question === null ? undefined : state.request(...question));
      if (request !== undefined) asked.set(key, request);
      // Tried again on its own, it would say no more than that there was an answer.
      const retries = state.pendingRetries({ messageId: id });
      events.push(...retries.map((retry) => cancelled(retry, "gone")));
      const turns = state.turnsOfMessage(id);
      const waits = turns.find(
        (turn) =>
          inputWaits(state, turn) && retries.every(({ retryTurnId }) => retryTurnId !== turn.id),
      );
      // Begun as the engine ended, it was put back: what it is a retry of stays, or it left a trace.
      const ends = waits?.status === "running" && (waits.retryOf !== undefined || waits.handed);
      // Set aside by an archive for the chat's next run, or open again as its program never got it.
      const never =
        message.answers !== undefined &&
        turns.length === 0 &&
        ((message.turnId === null && !state.given(id)) || request?.delivery === "not-given");
      if (ends) {
        const stopped = RUNNER["turn.end"]!(
          state,
          { ...command, payload: { turnId: waits.id, status: "stopped" } },
          newId,
        );
        if (!("refused" in stopped)) {
          events.push(...stopped.events);
          decided.effects.push(...stopped.effects);
        }
      } else if (waits !== undefined) events.push(removed(waits));
      else if (never)
        events.push({ kind: "turn.cancelled", taskId: message.taskId, payload: { messageId: id } });
      const gone = !ends && (waits !== undefined || never);
      if (request !== undefined)
        given.set(request, given.get(request) === true || (!gone && state.given(id)));
    }
    for (const [request, had] of given)
      if (!had && request.delivery === undefined)
        events.push(deliveryOf(request, "not-given", true));
    return decided;
  },
  /**
   * At start: a turn the last process left with its input never given to its agent goes again,
   * its start back where it was in its lane (`turns/recovery.ts`). A committed handoff already
   * did its work. Anything else it left running is stopped. The turn's `engine-restarted` is the whole
   * record of it: no line is written in its task. What a person said into a turn, and nothing shows
   * whether its agent got, is theirs to send again (`maybeGiven`).
   */
  "turns.recover"(state, command, newId) {
    // A turn waiting for its machine goes again: the runner runs it there once it is linked.
    const recovered = woken(
      state,
      (turn) => turn.status === "queued" && turn.worksOn !== undefined && !turn.meantFor,
    );
    const { events } = recovered;
    const placed = placing();
    const unfinished = state.unfinishedTurns();
    // Known before any of them ends: a run may come before the one that asked for it.
    const late = new Set(
      unfinished
        .filter((turn) => !finishedDelegation(state, turn) && !recoverable(state, turn, command.at))
        .flatMap((turn) => waitsLeft(state, turn))
        .map(({ payload }) => payload.taskId),
    );
    for (const turn of unfinished) {
      const { id: turnId, taskId } = turn;
      if (turn.status === "queued" && turn.worksOn !== undefined) continue;
      // It asks the person where to go: it still does.
      if (turn.status === "queued" && turn.meantFor !== undefined) continue;
      const finished = finishedDelegation(state, turn);
      if (finished) {
        events.push(...finished);
        // Its program handed the job on, but the end of what it said was never written.
        const cut = state
          .messages(taskId)
          .some(
            (message) =>
              message.turnId === turnId && message.role === "bot" && message.status === "streaming",
          );
        if (cut) events.push(placed(cutReply(state, taskId, newId())));
        restoreSteers(state, turn, newId, recovered);
        continue;
      }
      if (recoverable(state, turn, command.at)) {
        const generation = (state.attempt(turnId)?.generation ?? 0) + 1;
        events.push({ kind: "turn.recovering", taskId, payload: { turnId, generation } });
        continue;
      }
      const ended = endedByRestart(state, turn, command.at, newId, undefined, late);
      events.push(...ended.events.map(placed));
      recovered.effects.push(...ended.effects);
      restoreSteers(state, turn, newId, recovered);
    }
    events.push(...maybeGiven(state, newId).map(placed), ...privateLeft(state));
    return recovered;
  },

  /**
   * The runner's, as a waiting turn would start, for a task whose own `model` isn't on the list its
   * bot's program gave. A list alone is no proof, as a program can take a model it doesn't list. So
   * the task goes back to its bot's model only where runs of its own show that this one is another
   * program's: it finished some on that model there, and none here. That is what a bot's change of
   * program left before the change itself took such models back. The task says so once, and nothing
   * is taken from one whose bot has no model to go on with.
   */
  "turn.model.left"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    const model = text(command, "model");
    if (turn?.status !== "queued" || model === undefined) return NOTHING;
    const task = state.task(turn.taskId);
    const bot = task && state.bot(task.botId);
    if (bot === undefined || task?.model !== model) return NOTHING;
    // Its message was sent for another setup than its bot's and its task's now, and goes there.
    const sent = state.sentFor(turn.id);
    const elsewhere = movedSince(state, turn) || (turn.worksOn ?? null) !== bot.worksOn;
    if (elsewhere || (sent !== undefined && sent.model !== model)) return NOTHING;
    if (whyNotRunnable(state, { botId: bot.id, model: null }) !== undefined) return NOTHING;
    const left = subscriptionLeft(state, task.id, model, bot.agent);
    if (left === undefined) return NOTHING;
    const listed = state.subscriptionState(left)?.models;
    const models = JSON.parse(listed ?? "[]") as { id: string; name: string }[];
    const name = models.find((each) => each.id === model)?.name ?? model;
    const said =
      `${AGENT_NAMES[bot.agent]} doesn't offer ${name}, this chat's own model. ` +
      `The chat now uses ${bot.name}'s model.`;
    const taskId = task.id;
    return {
      events: [
        { kind: "task.model.set", taskId, payload: { model: null, effort: null } },
        { kind: "turn.model.left", taskId, payload: { model } },
        line(state, taskId, said, newId),
      ],
      effects: [],
    };
  },

  /**
   * The runner's, as a waiting turn would start: what its message was sent for can't run it, and its
   * bot runs on something else now. It asks the person, and what was sent after it goes ahead.
   */
  "turn.hold"(state, command) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn === undefined || turn.meantFor || !movedSince(state, turn)) return NOTHING;
    // One a restart put back as it ran, its message never given, waits as if it hadn't begun.
    const attempt = state.attempt(turn.id);
    const putBack =
      turn.status === "running" && attempt?.phase === "queued" && attempt.recoveredAt !== null;
    if (turn.status !== "queued" && (!putBack || turn.stopRequested)) return NOTHING;
    const { agent, subscription: subscriptionId, name, worksOn } = state.sentFor(turn.id)!;
    const meantFor: MeantFor = {
      ...{ agent, subscriptionId, name },
      ...(worksOn !== null && { worksOn }),
    };
    const payload = { turnId: turn.id, messageId: turn.messageId, meantFor };
    const { taskId } = turn;
    const back = { kind: "turn.requeued", taskId, payload: { turnId: turn.id } };
    const held = { kind: "turn.held", taskId, payload };
    return { events: putBack ? [back, held] : [held], effects: [] };
  },

  /** The runner's: what a turn that asks was sent for can run it again, so it goes there. */
  "turn.unhold"(state, command) {
    const turnId = text(command, "turnId");
    return woken(state, (turn) => turn.id === turnId && turn.meantFor !== undefined);
  },

  /** The runner's: a machine linked and said what its agents can do. What waits for it runs. */
  "machine.back"(state, command) {
    const machineId = text(command, "machineId");
    // One that asks where to go still does, until that machine says its agent is signed in.
    return woken(
      state,
      (turn) => turn.status === "queued" && turn.worksOn === machineId && !turn.meantFor,
    );
  },

  /**
   * A turn begun on a machine whose link went before its input was given: queued again, to wait
   * for the machine. So is one whose bot's settings changed while it waited for its program's
   * update, to begin on what they are now. It starts again ahead of what was sent after it, at once
   * unless its machine isn't linked, so none of those runs first. With `after`, not before then: its
   * program couldn't be started.
   */
  "turn.requeue"(state, command, newId) {
    const turn = state.turn(text(command, "turnId") ?? "");
    if (turn?.status !== "running" || turn.stopRequested) return NOTHING;
    if (state.attempt(turn.id)?.phase !== "claimed") return NOTHING;
    const again = woken(
      state,
      (each) =>
        each.id === turn.id ||
        (each.taskId === turn.taskId &&
          each.status === "queued" &&
          each.worksOn === turn.worksOn &&
          !each.meantFor),
    );
    const payload = { turnId: turn.id };
    again.events.unshift({ kind: "turn.requeued", taskId: turn.taskId, payload });
    restoreSteers(state, turn, newId, again);
    const { after } = command.payload;
    if (typeof after === "number")
      again.effects = again.effects.map((effect) => ({ ...effect, availableAt: after }));
    return again;
  },
};

/**
 * The turns `waits` names, each task's in the order they were sent. In a task where one of them has
 * no start waiting, each is started anew, its older start cancelled (`turns.woken`), so none runs
 * ahead of one sent before it.
 */
function woken(state: StateView, waits: (turn: Turn) => boolean): Decided {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  const waiting = state.unfinishedTurns().filter(waits);
  for (const taskId of new Set(waiting.map((turn) => turn.taskId))) {
    const queued = state.activeTurns(taskId).filter(waits);
    events.push({ kind: "turns.woken", taskId, payload: { turnIds: queued.map(({ id }) => id) } });
    for (const { id, messageId } of queued) {
      const start = startOf(taskId, id, messageId);
      // One that came back from a run it was sent into with Send now stays marked so (`inPlace`).
      const before = state.waitingTurns({ id: messageId, taskId, turnId: id });
      const now = before.some((each) => each.id === id && each.now);
      effects.push(now ? { ...start, payload: { ...start.payload, now } } : start);
    }
  }
  return { events, effects };
}

/**
 * A machine can come back before a steer worker has a slot. Restore its message in the same write.
 * `availableAt`: what waits after this end doesn't go before then (`PROGRAM_ENDED_WAIT_MS`).
 */
function restoreSteers(
  state: StateView,
  turn: Turn,
  newId: () => string,
  result: Decided,
  availableAt?: number,
): void {
  if (turn.worksOn === undefined) return;
  const waiting = state.waitingBehind(turn);
  const first = waiting.findIndex((each) => each.turnId === null);
  if (first === -1) return;
  const { taskId } = turn;
  const starts: NewEffect[] = [];
  const replaced = new Set<string>();
  // One sent with Send now stays marked so (`inPlace`).
  const mark = (start: NewEffect, now: boolean): NewEffect =>
    now ? { ...start, payload: { ...start.payload, now } } : start;
  for (const { turnId, messageId, given, now } of waiting.slice(first)) {
    if (turnId !== null) {
      replaced.add(turnId);
      starts.push(mark(startOf(taskId, turnId, messageId), now));
      continue;
    }
    const own = requeued(state, state.message(messageId)!, newId, given);
    result.events.push(...own.events);
    starts.push(...own.effects.map((each) => mark(each, now)));
  }
  if (starts.length === replaced.size) return;
  if (replaced.size > 0) {
    const [turnId, ...behind] = starts.map((each) => each.payload.turnId);
    result.events.push({
      kind: "turn.moved-first",
      taskId,
      payload: { turnId, behind, automatic: true },
    });
    // A wake in this same decision may already have replaced their starts.
    result.effects = result.effects.filter(
      (effect) => effect.kind !== "turn.start" || !replaced.has(String(effect.payload.turnId)),
    );
  }
  result.effects.push(
    ...starts.map((each) => (availableAt === undefined ? each : { ...each, availableAt })),
  );
}

/** The engine's line under a reply whose end the record doesn't have. */
const cutReply = (state: StateView, taskId: string, messageId: string): NewEvent => ({
  kind: "message.sent",
  taskId,
  payload: {
    messageId,
    role: "system",
    text: "The end of this reply may be missing.",
    status: "whole",
    ordinal: nextOrdinal(state, taskId),
  },
});

/**
 * At start: what a person said into a turn, a message or an answer, that the last process was giving
 * its agent and never wrote down how that went (`StateView.givingAtStop`). The agent may have it, so
 * it isn't given again: it gets a turn of its own, written ended, which says so and lets the person
 * send it again. Anything the record shows was not given goes as ever. So does an approval's
 * answer, which `request.forward` closes with nothing allowed.
 */
function maybeGiven(state: StateView, newId: () => string): NewEvent[] {
  return state.givingAtStop().flatMap(({ turnId, messageId, requestId }) => {
    const turn = state.turn(turnId);
    if (turn === undefined) return [];
    const request = requestId === undefined ? undefined : state.request(turnId, requestId);
    // `privateLeft` handles private answers using their delivery status.
    if (request?.delivery !== undefined) return [];
    const answer = request?.answer as Answer | null | undefined;
    // Only a question's answer is a message (`answerInTurn`): an approval's stays with its card.
    const message = request ? answerOfTurn(state, request) : state.message(messageId ?? "");
    if (message === undefined || message.turnId !== turnId) return [];
    // Not handed yet, it never went.
    if (!request && (message.status !== "steered" || !state.given(message.id))) return [];
    const { taskId } = turn;
    const [queued] = queueTurn(state, taskId, message.id, newId, true).events;
    const said = request && {
      forwardedAnswer: answerBody(request, answer!),
      ordinal: nextOrdinal(state, taskId),
    };
    const line = maybeGivenLine(state, turn, request !== undefined);
    return [
      { ...queued!, payload: { ...queued!.payload, ...said } },
      {
        kind: "turn.ended",
        taskId,
        payload: {
          turnId: queued!.payload.turnId,
          status: "failed",
          ...withLine(line),
          handed: true,
        },
      },
    ];
  });
}

/**
 * At start: the private answers the last process took and wrote no end of. It alone had them, so
 * none is given again: one the program never got opens its question, and one it may have got stays
 * closed, as one nobody can tell of.
 */
const privateLeft = (state: StateView): NewEvent[] =>
  state
    .privateAtStop()
    .map(({ requestId: id, maybe, ...at }) =>
      deliveryOf({ ...at, id }, maybe ? "unsure" : "not-given", !maybe),
    );

/** A turn's end as `failed` with `line`, which each app shows itself: it is the detail too. */
const withLine = (line: string) => ({
  failureKind: "other",
  failureMessage: line,
  failureDetail: line,
});

/** What is said of a message the bot's program was given and says nothing of, while it goes on. */
export const unsaidLine = (program: string, bot: string): string =>
  `${program} hasn't said whether ${bot} got this. Check what ${bot} does before you send it again.`;

/** The same of one it never answered before it ended. */
export const stoppedUnsaidLine = (program: string, bot: string): string =>
  `${program} stopped before Clawtrate could tell whether ${bot} got this. Check what ${bot} did before you send it again.`;

/** Said of a run with more to save than `UNSAVED_MAX_BYTES`: it is ended, or its last words are lost. */
export const NOT_SAVED_LINE =
  "The rest of this run couldn't be saved, so it's missing here. " +
  "Check what the bot did before you send it again.";

/** Why the steered `message` ends failed: its program is `silent` or `stopped`, or the engine ended. */
function unsaid(state: StateView, message: Message, why: "silent" | "stopped" | undefined) {
  const turn = state.turn(message.turnId!)!;
  if (why === undefined) return withLine(maybeGivenLine(state, turn, false));
  const bot = state.bot(state.task(message.taskId)?.botId ?? "");
  // The program the turn ran on: the bot may be on another by now.
  const agent = state.subscription(turn.subscriptionId ?? "")?.agent ?? bot?.agent;
  const says = why === "silent" ? unsaidLine : stoppedUnsaidLine;
  return withLine(says(AGENT_NAMES[agent as BotAgent], bot?.name ?? "the bot"));
}

function maybeGivenLine(state: StateView, turn: Turn, answer: boolean): string {
  const name = state.bot(state.task(turn.taskId)?.botId ?? "")?.name ?? "the bot";
  const routine = (state.message(turn.messageId)?.checkInId ?? null) !== null;
  return (
    `Clawtrate restarted before it could tell whether ${name} got ${answer ? "your answer" : "this"}. ` +
    `Check what ${routine ? "this routine" : name} did before you send it again.`
  );
}

/**
 * The waiting turn `own` of a message that comes back from the run it was sent into, put where the
 * message belongs: ahead of what was accepted after it. One sent with Send now (`now`) goes ahead of
 * all that waits, but behind one that came back so before it. Either goes behind that run, should it
 * wait to go again.
 */
function inPlace(state: StateView, message: Message, own: Decided, now: boolean): Decided {
  const { taskId } = message;
  const waiting = state.waitingTurns(message);
  const into = waiting.findIndex(({ id }) => id === message.turnId);
  const first = waiting.findIndex((each, at) => at > into && !each.now && (now || each.later));
  const behind = first === -1 ? [] : waiting.slice(first);
  const start = own.effects[0]!;
  const { turnId } = start.payload;
  const effects = [now ? { ...start, payload: { ...start.payload, now } } : start];
  if (behind.length === 0) return { ...own, effects };
  // They wait no less than it does, should it be taken away meanwhile.
  const { availableAt } = start;
  const starts = behind.map((each) => ({
    ...startOf(taskId, each.id, each.messageId),
    ...(availableAt !== undefined && { availableAt }),
  }));
  const payload = { turnId, behind: behind.map(({ id }) => id), automatic: true };
  return {
    events: [...own.events, { kind: "turn.moved-first", taskId, payload }],
    effects: [...effects, ...starts],
  };
}

/**
 * A steered message's turn of its own: written ended, with why, for one that has `failed` already or
 * a bot that can't run now. After an agent program that ended by itself it waits as the others do.
 */
function requeued(
  state: StateView,
  message: Message,
  newId: () => string,
  givenBefore: boolean,
  failed?: ReturnType<typeof withLine>,
): Decided {
  const sent = state.steerSentFor(message.id);
  // The message shows as not run rather than staying steered.
  const unrunnable =
    (state.task(message.taskId)?.archivedAt !== null ? ARCHIVED : undefined) ??
    whyTaskNotRunnable(state, message, sent) ??
    (leftItsMachine(state, message.turnId, sent) ? LEFT_ITS_MACHINE : undefined);
  const given = state.given(message.id) || givenBefore;
  const queued = queueTurn(state, message.taskId, message.id, newId, given);
  if (unrunnable === undefined && failed === undefined) {
    const availableAt = waitsUntil(state.turn(message.turnId ?? ""));
    if (availableAt === undefined) return queued;
    return { ...queued, effects: queued.effects.map((effect) => ({ ...effect, availableAt })) };
  }
  const turnId = queued.events[0]?.payload.turnId;
  const ended = {
    kind: "turn.ended",
    taskId: message.taskId,
    payload: {
      turnId,
      status: "failed",
      failureKind: unrunnable === CHOICE_NEEDED_LINE ? "choice-needed" : "other",
      failureMessage: unrunnable,
      ...failed,
      handed: given,
    },
  };
  return { events: [...queued.events, ended], effects: [] };
}

/** The binding proves the start even if the program or the engine died before the receipt. */
function finishedDelegation(
  state: StateView,
  turn: Turn,
  used: { used?: RunUsed } & Pick<Turn, "ranModel" | "ranEffort"> = {},
): NewEvent[] | undefined {
  if (turn.status !== "running" || turn.stopRequested) return undefined;
  const started = state.delegation(turn.id);
  if (!started) return undefined;
  const { taskId, id: turnId } = turn;
  const events: NewEvent[] = [...t3LeftCalls(state, turn), ...leftUnanswered(state, turn)];
  if (started.missingItemId !== null) {
    events.push({
      kind: "item.changed",
      taskId,
      payload: {
        turnId,
        itemId: started.missingItemId,
        kind: "tool_call",
        title: "start_task",
        detail: null,
        engineTool: "start_task",
        status: "completed",
        startedTaskId: started.taskId,
        startedTurnId: started.firstTurnId,
      },
    });
  }
  events.push({
    kind: "turn.ended",
    taskId,
    payload: {
      turnId,
      status: "finished",
      delegatedTaskId: started.taskId,
      ...ranOn(turn),
      handed: true,
      ...used,
    },
  });
  // A person's message handed to the bot, whose run handed its work on: no answer comes back.
  const handed = handedAttempt(state, turn);
  if (handed) events.push(...targetEnded(state, handed, "no-reply"));
  return events;
}

/**
 * The replies to come late once a turn ends without finishing. A retry's calls waited for some and
 * took them over from the turns it retries (`handoff.take`): the retry's end is the wait's, whether
 * or not its program closes the call, and so is the engine's. Of others the program gave the call
 * up (`gaveUp`): the run didn't go on, so they start none, and a retry can wait for them. Each
 * comes back to the task by itself, with no turn.
 */
const waitsLeft = (state: StateView, turn: Turn): NewEvent[] =>
  [turn.id, ...retriedTurns(state, turn)]
    .flatMap((id) => state.handoffsOf(id))
    .filter(({ tool, sourceTurnId, replyBack, replyLate, gaveUp, turnId }) => {
      const first = turnId === null ? undefined : state.turn(turnId)?.status;
      const under = first === "queued" || first === "running";
      const taken = sourceTurnId !== turn.id && !replyBack && !replyLate;
      return tool === "message_bot" && (taken || gaveUp) && under;
    })
    .map(({ taskId }) => ({ kind: "handoff.late", taskId: turn.taskId, payload: { taskId } }));

/** A turn that waits, ended by a person's Stop as one at work is: its message stays, never given. */
export function stopWaiting(
  state: StateView,
  turn: Turn,
  at: number,
  newId: () => string,
): Decided {
  const payload = { turnId: turn.id, handed: turn.handed };
  const ended = endedByRestart(state, { ...turn, stopRequested: true }, at, newId);
  const stopping: NewEvent = { kind: "turn.stopping", taskId: turn.taskId, payload };
  return { ...ended, events: [stopping, ...ended.events] };
}

/**
 * A turn ended stopped as the engine restarting stopped it, and the handoffs it settles. One a
 * person asked to stop ends as an ordinary stop.
 */
function endedByRestart(
  state: StateView,
  turn: Turn,
  at: number,
  newId: () => string,
  reasons?: readonly RecoveryReason[],
  /** The tasks whose reply comes late, as the same restart ends the run that asked. */
  late?: ReadonlySet<unknown>,
): Decided {
  const { id: turnId, taskId } = turn;
  // A person's Stop, or an archived task's turn: an ordinary stop, with nothing of the restart.
  const said = showsRestart(state, turn);
  const recovery = said ? restartSummary(state, turn, at, reasons) : undefined;
  const asked = late?.has(taskId) ? attemptOf(state, turn, "message_bot") : undefined;
  const back = asked
    ? unfinishedBack(state, { ...asked, replyLate: true }, turn, newId, undefined)
    : repliedBack(state, turn, "stopped", newId);
  const events: NewEvent[] = [
    ...t3LeftCalls(state, turn),
    ...(said ? [] : leftUnanswered(state, turn)),
    {
      kind: "turn.ended",
      taskId,
      payload: {
        turnId,
        status: "stopped",
        ...(said && { failureKind: "engine-restarted" }),
        ...(recovery !== undefined && { recovery }),
        ...ranOn(turn),
        handed: turn.handed,
      },
    },
    ...waitsLeft(state, turn),
    ...settledHandoff(state, turn, "stopped"),
    ...endedTarget(state, turn, "stopped", false),
    ...back.events,
  ];
  return { events, effects: back.effects };
}

/**
 * The first answer of a turn's attempt a restart put back: told once, as the turn's recovery, that
 * its agent took it (`resumed`). Nothing for any other attempt, or once its agent answered on it.
 */
function resumedBy(state: StateView, turn: Turn, at: number): NewEvent[] {
  const attempt = state.attempt(turn.id);
  if (attempt === undefined || attempt.recoveredAt === null) return [];
  if (attempt.phase === "accepted" || attempt.phase === "ended") return [];
  const recovery = { generation: attempt.generation, outcome: "resumed", at };
  return [{ kind: "turn.recovery", taskId: turn.taskId, payload: { turnId: turn.id, recovery } }];
}

export const TURN_DECIDERS: Record<string, Decider> = { ...PERSON, ...RUNNER };
