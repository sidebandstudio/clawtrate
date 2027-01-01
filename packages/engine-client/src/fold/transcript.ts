// A followed task's record as the transcript an open task draws.
import {
  CHAT_SERVICES,
  type AnsweredQuestion,
  type BotChangedPart,
  type BotChangesSaid,
  boundHistoryBriefs,
  boundRoutineMade,
  type BriefRow,
  type BriefSource,
  type BriefSummary,
  type ChatDocument,
  chatDocument,
  cleanFileName,
  cleanLine,
  cutText,
  emptyActivity,
  guessKind,
  type EngineLine,
  type InterSessionMessage,
  isDrawnPictureSize,
  isReducedPictureSize,
  isShownPictureType,
  isTerminal,
  type MessageReaction,
  type LimitLowered,
  type MadeInRun,
  type MissedRun,
  type RoutineMade,
  MISSED_WHYS,
  MAX_HISTORY_ITEMS,
  MAX_REACTION_NAMES,
  MAX_REACTIONS_PER_MESSAGE,
  MAX_SHOWN_NAME_CHARS,
  MAX_STEP_BODY_CHARS,
  MAX_TEAM_STOPPED,
  NO_SUCH_TASK,
  parseThreadLinkMarkdown,
  type OutgoingMessage,
  type PersonShown,
  type RoutineBrief,
  type Run,
  sendAgainPrefix,
  type SentThreadLink,
  standsAt,
  storedRunPrefix,
  type TaskCall,
  type TaskStatus,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type {
  AgentRequest,
  Call,
  Brief,
  BotChangesSaid as WireChangesSaid,
  BotRules,
  MadeInTurn,
  Message,
  Task,
  TaskFile,
  Turn,
  WorkItem,
} from "@clawtrate/engine/wire";
import { RESTARTED_LINE, ROUTINE_SCHEDULE_KINDS, saidInto } from "@clawtrate/engine/wire";
import { scheduleOf } from "../schedule.ts";
import {
  answeredByStanding,
  answerWords,
  approvalCard,
  cardId,
  chosen,
  drawnAs,
  questionCard,
  sentFilesOf,
  settingId,
} from "./cards.ts";
import { filesRefusedLine } from "./files-refused.ts";
import {
  earlierFrom,
  newestPart,
  olderPart,
  onAttempt,
  type ShownMessage,
  type TaskRecord,
} from "./record.ts";
import { type Messaged, recoveryReplies, type ReplyInfo, runOf } from "./runs.ts";

/** The words a transcript has for a task the engine does not have. */
export { NO_SUCH_TASK };

/** How long what `sendAgainPrefix` gives is, the same for every message. */
const SEND_AGAIN_PREFIX_CHARS = sendAgainPrefix("").length;

const ROLES: Record<string, TranscriptItem["role"]> = {
  person: "user",
  bot: "assistant",
  system: "system",
};

export const ownDocument = (message: Message, file: TaskFile) =>
  message.role === "person" &&
  senderOf(message) === null &&
  (!message.from || message.from.you) &&
  !message.writerUnknown &&
  !message.cantChange &&
  message.handed !== false &&
  !isShownPictureType(file.type) &&
  file.type !== "application/vnd.clawtrate.page" &&
  (file.type === "application/pdf" ||
    !["audio", "video", "picture"].includes(guessKind(file.name)));

/** The files a person sent with a message, as a screen draws them. */
const attachmentsOf = (message: Message, delivered: boolean) =>
  message.files.map((file) => ({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    ...(((delivered && ownDocument(message, file)) ||
      (isShownPictureType(file.type) && isReducedPictureSize(file.size))) && { fileId: file.id }),
  }));

/**
 * The threads a person linked in a message, each as the engine served it: one said to be archived
 * or gone opens again once its task is listed (`staticFoldOf`).
 */
const linksOf = (message: Message): SentThreadLink[] =>
  message.links.map(({ taskId, name, state }) => ({
    key: taskId,
    title: name,
    state: state === "archived" || state === "gone" || state === "unlinked" ? state : "open",
  }));

/**
 * Whether a file a bot handed over is drawn as a picture: a type a conversation draws (the engine
 * gives an SVG as text, never as one), at a size it draws, whole or from a reduced copy. Anything
 * else is a file.
 */
export const isHandedPicture = (file: TaskFile) => isDrawnPictureSize(file.type, file.size);

/** The document a handed file is one format of, kept only in the shape the client bounds. */
function documentOf(file: { document?: unknown }): { document?: ChatDocument } {
  const document = chatDocument(file.document);
  return document ? { document } : {};
}

/**
 * The file a bot's message hands over, as a gateway's bot gives one: a picture, or a file to open
 * or save. Its id is the one `readChatPicture` and `readChatFile` read it by.
 */
function handedOf(message: Message): Pick<TranscriptItem, "pictures" | "files" | "handedOrdinal"> {
  const file = message.role === "bot" ? message.file : null;
  return file === null
    ? {}
    : { ...handedFile(file, message.createdAt, message.id), handedOrdinal: message.ordinal };
}

/** One file a bot handed over: a picture, or a file to open or save. */
export function handedFile(
  file: TaskFile,
  sentAt: number,
  messageId?: string,
): Pick<TranscriptItem, "pictures" | "files"> {
  const sent = { sentAt, ...(messageId !== undefined && { messageId }) };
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
            ...documentOf(file),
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
            ...(file.page && { page: file.page }),
            ...(file.app && { app: file.app }),
            ...documentOf(file),
          },
        ],
      };
}

const CHANGED_PARTS: ReadonlySet<string> = new Set<BotChangedPart["what"]>([
  "instructions",
  "job",
  "memory",
  "skill",
  "file",
  "rules",
  "allowed",
  "asking",
]);

/** What a `bot-changed` line says, of the parts this build names; a newer engine's others are counted. */
function changesSaid(said: WireChangesSaid): BotChangesSaid {
  const { people, others = 0, unknown = false, device, since, at } = said;
  const changes = said.changes.filter(({ what }) => CHANGED_PARTS.has(what));
  const more = said.changes.reduce(
    (sum, { what, count = 1 }) => (CHANGED_PARTS.has(what) ? sum : sum + count),
    0,
  );
  return { people, others, unknown, ...(device && { device }), changes, more, since, at };
}

/** The run a bot changed something of itself in, where the engine says it. */
const madeIn = ({ turnId, setup }: MadeInTurn): MadeInRun => ({
  ...(isId(turnId) && { turnId }),
  ...(setup === true && { setup }),
});

/**
 * The line a system message carries, as this build draws it; null for a kind it does not draw,
 * which is left out, never shown as its fallback text. A kind it draws is one case more here.
 */
function drawnLine(line: NonNullable<Message["line"]>, messageId: string): EngineLine | null {
  switch (line.kind) {
    case "branched-from":
      return line;
    case "fresh-start":
      return {
        kind: line.kind,
        product: line.product,
        at: line.at,
        ...(line.goesOn === true && { goesOn: true }),
      };
    case "skill-left":
      return { kind: line.kind, reason: line.reason, name: line.name, path: line.path };
    case "skills-left":
      return { kind: line.kind, count: line.count };
    case "google-access":
      return { kind: line.kind, botId: line.botId, botSequence: line.botSequence };
    case "tools-shadowed":
      return { kind: line.kind, agent: line.agent };
    case "folder-tools-off":
    case "folder-asks-each":
      return { kind: line.kind };
    case "folder-settings-off":
      return {
        kind: line.kind,
        // A line from before `missing` says only this.
        missing: line.missing ?? (line.helpers ? ["helpers", "commands"] : []),
        ...(line.skills && { skills: line.skills }),
      };
    case "blocked":
      return { kind: line.kind, what: line.what, rule: line.rule };
    case "bot-made": {
      const { kind, botId, name, makeId, job, jobCut, copyOf, undone } = line;
      const copy = typeof copyOf === "string" ? { copyOf } : {};
      return { kind, botId, name, makeId, job, jobCut, ...copy, undone };
    }
    case "bot-renamed": {
      const { botId, renameId, from, to, undone } = line;
      return { kind: line.kind, botId, renameId, from, to, undone };
    }
    case "bot-changed": {
      const { kind, botId, runs, outside } = line;
      return {
        kind,
        botId,
        ...changesSaid(line),
        ...(runs && { runs: changesSaid(runs) }),
        ...(outside && { outside }),
      };
    }
    case "skill-learned": {
      const { botId, changeId, name, change, noUndo, undone } = line;
      const kind = line.kind;
      const said = { kind, botId, changeId, name, change, undone, ...madeIn(line) };
      return { ...said, ...(noUndo && { noUndo }) };
    }
    case "brief-proposed": {
      const { botId, proposalId, routineId, change, days, time, timeZone, phone } = line;
      const kind = line.kind;
      // What a press on its card wrote, as the engine keeps it: absent on a line from before.
      const kept = line.receipt ?? null;
      const receipt =
        kept === null
          ? null
          : { did: kept.did, days: kept.days, time: kept.time, timeZone: kept.timeZone };
      return { kind, botId, proposalId, routineId, change, days, time, timeZone, phone, receipt };
    }
    case "bot-team-proposed": {
      const { kind, botId, proposalId, teamId, revision, team, receipt } = line;
      const { name, goal, example, leadBotId } = team;
      const members = team.members.map((each) => ({
        botId: each.botId,
        name: each.name,
        role: each.role,
      }));
      return {
        ...{ kind, botId, proposalId, teamId, revision },
        team: { name, goal, example, leadBotId, members },
        receipt: receipt && { did: receipt.did, teamId: receipt.teamId, name: receipt.name },
      };
    }
    case "bot-proposed": {
      const { kind, botId, proposalId, name, job, receipt } = line;
      return {
        ...{ kind, botId, proposalId, name, job },
        receipt:
          receipt === null || receipt.failed
            ? null
            : { botId: receipt.botId, name: receipt.name, createdAt: receipt.createdAt },
      };
    }
    case "runs-on-changed": {
      const { botId, changeId, bot, from, to, undone } = line;
      return { kind: line.kind, botId, changeId, bot, from: { ...from }, to: { ...to }, undone };
    }
    case "subscription-added": {
      const { subscriptionId, addId, agent, name, undone } = line;
      return { kind: line.kind, subscriptionId, addId, agent, name, undone };
    }
    case "subscription-checked": {
      const { check, agent, subscription, models } = line;
      return { kind: line.kind, check, agent, subscription, models };
    }
    case "bot-setting-changed": {
      const { botId, changeId, setting, undone } = line;
      const said = { kind: line.kind, botId, changeId, setting, undone, ...madeIn(line) };
      if (setting === "job" && typeof line.job === "string")
        return { ...said, job: line.job, jobCut: line.jobCut === true };
      return said;
    }
    case "mac-view-only": {
      const { botId, changeId, undone } = line;
      return { kind: line.kind, botId, changeId, undone, ...madeIn(line) };
    }
    case "asking-turned-off": {
      const { botId, by, device } = line;
      return { kind: line.kind, botId, by, ...(device === undefined ? {} : { device }) };
    }
    case "bot-moved": {
      const { kind, botId, from, permissions, decides, rules, routines } = line;
      const { notYet, limited, others } = line;
      return {
        ...{ kind, botId, permissions, routines },
        ...(from !== undefined && { from }),
        ...(decides !== undefined && { decides }),
        ...(rules && { rules }),
        ...(notYet !== undefined && { notYet }),
        ...(limited && { limited }),
        ...(others && { others }),
      };
    }
    case "run-setting-changed": {
      // The words name the level as the engine says it; what Undo puts back stays the engine's.
      const { botId, changeId, setting, undone } = line;
      const said = { kind: line.kind, botId, changeId, setting, undone, ...madeIn(line) };
      if (line.setting === "fast") return said;
      return {
        ...said,
        // None applies once undone where the model offers no level now.
        ...(line.fromShown === null ? {} : { from: line.fromShown }),
        to: line.to,
        ...(line.from === null ? {} : { back: line.from }),
      };
    }
    case "routine-changed": {
      const { checkInId, changeId, name, change, until, kinds, undone } = line;
      const kept = until === undefined ? {} : { until };
      // Only kinds this build names: a newer engine's other kinds say the change as before.
      const named =
        kinds !== undefined &&
        ROUTINE_SCHEDULE_KINDS.includes(kinds.from) &&
        ROUTINE_SCHEDULE_KINDS.includes(kinds.to)
          ? { kinds: { from: kinds.from, to: kinds.to } }
          : {};
      return {
        kind: line.kind,
        checkInId,
        changeId,
        messageId,
        name,
        change,
        ...kept,
        ...named,
        undone,
      };
    }
    case "accounts-ended": {
      const { name, device, mark, works, answered } = line;
      return {
        kind: line.kind,
        ...(name !== undefined && { name }),
        ...(device !== undefined && { device }),
        ...(mark !== undefined && { mark }),
        ...(works !== undefined && { works }),
        ...(answered && { answered }),
      };
    }
    case "run-stopped": {
      const { turnId, name, owner, you } = line;
      return {
        kind: line.kind,
        turnId,
        ...(name !== undefined && { name }),
        ...(owner && { owner }),
        ...(you && { you }),
      };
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

/** Someone of a team, as the engine says them. */
export const personOf = ({ name, owner, you, unknown }: PersonShown): PersonShown => ({
  ...(typeof name === "string" && { name }),
  ...(owner === true && { owner }),
  ...(you === true && { you }),
  ...(unknown === true && { unknown }),
});

/** The service a message came through, where this app knows it. */
export const viaOf = ({ via }: Pick<Message, "via">): Pick<TranscriptItem, "via"> =>
  via !== undefined && CHAT_SERVICES.includes(via) ? { via } : {};

/**
 * Who sent a person's message, the service it came through, whether it was brought over and its
 * writer isn't known, and whether it isn't this person's to change or to have sent again at a
 * plan's reset, as the engine says.
 */
function whoseOf(
  message: Message,
): Pick<
  TranscriptItem,
  "from" | "via" | "writerUnknown" | "broughtOver" | "notAtReset" | "cantChange"
> {
  const { from, writerUnknown, broughtOver, notAtReset, cantChange } = message;
  return {
    ...(from && { from: personOf(from) }),
    ...viaOf(message),
    ...(writerUnknown === true && { writerUnknown }),
    ...(broughtOver === true && { broughtOver }),
    ...(notAtReset === true && { notAtReset }),
    ...(cantChange === true && { cantChange }),
  };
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
 * when the record reaches the task's start; a routine's run is never one. Nor is a message a client
 * sent, which has its command: with the brief removed, the person's own message is the first.
 */
export function briefOf(record: TaskRecord): string | null {
  const { task, messages, earlier } = record;
  const first = messages[0];
  if (!task?.startedBy || task.startedBy.botId !== task.botId || earlier || first === undefined)
    return null;
  return first.role === "person" &&
    first.checkInId === null &&
    first.fromBot === null &&
    first.commandId === null
    ? first.id
    : null;
}

/** A bot's own change to its daily run limit or its weekly limit, as its line is drawn. */
const loweredOf = (line: Lowered): LimitLowered => ({
  kind: line.kind,
  botId: line.botId,
  changeId: line.changeId,
  ...(line.from !== null && {
    from: typeof line.from === "number" ? line.from : line.from.tokens,
  }),
  to: line.to,
  undone: line.undone,
  ...madeIn(line),
});
type Lowered = NonNullable<Message["limitLowered"] | Message["weekLowered"]>;

/** One item a stored message: the same message object always gives the same item. */
const items = new WeakMap<Message, TranscriptItem>();

const EMPTY_WORK: readonly WorkItem[] = [];
const EMPTY_REQUESTS: readonly AgentRequest[] = [];
const NO_MCP_TOOLS: Transcript["mcpTools"] = Object.freeze({});

type TurnIndexes = {
  itemsByTurn: Map<string, WorkItem[]>;
  callsByTurn: Map<string, WorkItem[]>;
  requestsByTurn: Map<string, AgentRequest[]>;
  requestByKey: Map<string, AgentRequest>;
};

const requestKey = (turnId: string, id: string) => `${turnId}\0${id}`;

function buildTurnIndexes(
  workItems: readonly WorkItem[],
  requests: readonly AgentRequest[],
): TurnIndexes {
  const itemsByTurn = new Map<string, WorkItem[]>();
  for (let i = 0; i < workItems.length; i += 1) {
    const item = workItems[i]!;
    let list = itemsByTurn.get(item.turnId);
    if (list === undefined) {
      list = [];
      itemsByTurn.set(item.turnId, list);
    }
    list.push(item);
  }
  const callsByTurn = new Map<string, WorkItem[]>();
  for (const [turnId, list] of itemsByTurn) {
    if (list.length > 1) list.sort((a, b) => a.ordinal - b.ordinal);
    let calls: WorkItem[] | null = null;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i]!;
      if (item.kind !== "thinking") (calls ??= []).push(item);
    }
    if (calls !== null) callsByTurn.set(turnId, calls);
  }
  const requestsByTurn = new Map<string, AgentRequest[]>();
  const requestByKey = new Map<string, AgentRequest>();
  for (let i = 0; i < requests.length; i += 1) {
    const request = requests[i]!;
    if (answeredByStanding(request)) continue;
    requestByKey.set(requestKey(request.turnId, request.id), request);
    let list = requestsByTurn.get(request.turnId);
    if (list === undefined) {
      list = [];
      requestsByTurn.set(request.turnId, list);
    }
    list.push(request);
  }
  return { itemsByTurn, callsByTurn, requestsByTurn, requestByKey };
}

/**
 * The last call of its turn a bot message, a person's answer to its question, or a person's steer
 * came after, as the engine counted them then (`callsBefore`), never by its time. Undefined when no
 * call came first, or where it came was not kept.
 */
function followsOf(
  callsByTurn: ReadonlyMap<string, readonly WorkItem[]>,
  message: Message,
): string | undefined {
  const before = message.callsBefore;
  if (
    before === undefined ||
    before === 0 ||
    (message.role !== "bot" && message.answers === undefined && message.status !== "steered") ||
    message.turnId === null
  )
    return undefined;
  return callsByTurn.get(message.turnId)?.[before - 1]?.id;
}

/**
 * A person's answer to a bot's question (`Message.answers`), as its item draws it: the question,
 * and the answer in the person's words, both from the question's record. Null when the message
 * answers none, or the record doesn't hold that question: then the message is drawn as it is.
 */
function answerOf(
  requestByKey: ReadonlyMap<string, AgentRequest>,
  message: Message,
): { answers: AnsweredQuestion; words: string } | null {
  const answers = message.answers;
  if (message.role !== "person" || answers === undefined) return null;
  const request = requestByKey.get(requestKey(answers.turnId, answers.requestId));
  if (request === undefined) return null;
  const words = answerWords(request) ?? message.text;
  const reply =
    answers.replyId &&
    request.kind === "question" &&
    request.status === "answered" &&
    !request.secret &&
    typeof (request.answer as { optionId?: unknown } | null)?.optionId === "string" &&
    (!request.answeredBy || request.answeredBy.you) &&
    (!message.from || message.from.you) &&
    !message.writerUnknown
      ? { replyId: answers.replyId }
      : {};
  return { answers: { id: cardId(request), question: request.prompt, ...reply }, words };
}

// A brief is read as given, a field at a time: a newer engine can add a source's kind, an action's
// or a section, and what this app can't read never breaks the fold or drops a row.
type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const words = (value: unknown): string => (typeof value === "string" ? value : "");
const isId = (value: unknown): value is string => typeof value === "string" && value !== "";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The ids a source has, by its kind, each besides `kind`; the routine's `at` is a time. */
const SOURCE_IDS = {
  task: ["taskId", "botId"],
  message: ["messageId", "taskId", "botId"],
  request: ["turnId", "requestId", "taskId", "botId"],
  file: ["fileId", "taskId", "botId"],
} as const;

/**
 * A source of a brief's row as the app keeps it. One of a kind this app doesn't know, or that
 * lacks what its kind needs, is `unknown`: it keeps its place, so the row still counts it.
 */
function briefSourceOf(value: unknown): BriefSource {
  const source = fieldsOf(value);
  const { kind } = source;
  if (kind === "routine") {
    const { checkInId, botId, at } = source;
    return isId(checkInId) && isId(botId) && isCount(at)
      ? { kind, routineId: checkInId, botId, at }
      : { kind: "unknown" };
  }
  if (kind !== "task" && kind !== "message" && kind !== "request" && kind !== "file")
    return { kind: "unknown" };
  const ids = SOURCE_IDS[kind];
  if (!ids.every((name) => isId(source[name]))) return { kind: "unknown" };
  return Object.fromEntries([
    ["kind", kind],
    ...ids.map((name) => [name, source[name]]),
  ]) as BriefSource;
}

/** A row: its words, every source, and the questions it answers; no other action is one. */
function briefRowOf(value: unknown): BriefRow {
  const row = fieldsOf(value);
  return {
    text: words(row.text),
    sources: listOf(row.sources).map(briefSourceOf),
    answers: listOf(row.actions).flatMap((each) => {
      const { kind, turnId, requestId, taskId } = fieldsOf(each);
      return kind === "answer" && isId(turnId) && isId(requestId) && isId(taskId)
        ? [{ turnId, requestId, taskId }]
        : [];
    }),
  };
}

/** A brief's summary as the engine counted it, with each kind its routine read. */
function briefSummaryOf(value: unknown): BriefSummary {
  const read = fieldsOf(value);
  const summary: BriefSummary = {
    since: isCount(read.since) ? read.since : 0,
    bots: isCount(read.bots) ? read.bots : 0,
  };
  for (const kind of ["overnight", "questions", "approvals", "failed", "routines"] as const) {
    const { handed, total } = fieldsOf(read[kind]);
    if (isCount(handed) && isCount(total)) summary[kind] = { handed, total };
  }
  return summary;
}

/**
 * A published brief (`Message.brief`) as the app keeps it beside its reply's words: its three
 * sections, a section a newer engine adds being in its words only. Its routine is null for a brief
 * with none behind it, and for an id that is not one.
 */
export function routineBriefOf(brief: Brief): RoutineBrief {
  const sections = fieldsOf(brief.sections);
  const routine: unknown = brief.checkInId;
  return {
    routineId: isId(routine) ? routine : null,
    title: words(brief.title),
    needsYou: listOf(sections.needsYou).map(briefRowOf),
    today: listOf(sections.today).map(briefRowOf),
    overnight: listOf(sections.overnight).map(briefRowOf),
    read: briefSummaryOf(brief.read),
  };
}

/**
 * The first answer to each person's message this task sent straight to another bot, by the kept
 * message's id: that bot's message, with no turn, that came back after it from the task it opened.
 */
function handedAnswers(messages: readonly Message[]): Map<string, Message> {
  const sent = new Map<string, Message>();
  const answers = new Map<string, Message>();
  for (const message of messages) {
    if (message.handedTo !== undefined) sent.set(message.handedTo.taskId, message);
    const kept = message.fromTask === undefined ? undefined : sent.get(message.fromTask);
    if (kept === undefined || answers.has(kept.id) || message.turnId !== null) continue;
    if (message.fromBot === kept.handedTo!.botId) answers.set(kept.id, message);
  }
  return answers;
}

/** Where a person's message went, and which message answered it (`TranscriptItem.handedTo`). */
function handedOfItem(
  message: Message,
  answer: Message | undefined,
): Pick<TranscriptItem, "handedTo"> {
  if (message.handedTo === undefined) return {};
  const { botId, taskId, state, end } = message.handedTo;
  return {
    handedTo: {
      botId,
      taskKey: taskId,
      state,
      ...(end !== undefined && { end }),
      ...(answer !== undefined && {
        answer: {
          messageId: answer.id,
          at: answer.createdAt,
          ...(answer.fromMessage !== undefined && { theirId: answer.fromMessage }),
        },
      }),
    },
  };
}

/**
 * The words of a message that isn't a bot's: the engine's as it wrote them. A bot's change to one of
 * the person's settings says, once undone, what Undo put back, and whoever started a main chat that
 * is somebody else's reads that it was them.
 */
const toldWords = ({ text, change, line }: Message): string =>
  change?.undoneText ??
  (line?.kind === "main-started" && line.you ? "You started a new main chat." : text);

/** What the line of a bot's change to one of the person's settings offers: Undo, while it may work. */
const settingChangeOf = ({
  botId,
  changeId,
  setting,
  undone,
  replacedBy,
  yours,
}: NonNullable<Message["change"]>) => ({
  settingChange: {
    changeId,
    setting: settingId(setting),
    // ask_again changes only the calling bot. Discard an inconsistent or incomplete key.
    ...(isId(botId) &&
      setting.slice(0, setting.lastIndexOf(":")) === `asks-again:${botId}` &&
      setting.length > setting.lastIndexOf(":") + 1 && { rulesBotId: botId }),
    ...(setting.startsWith("agent-install:") && {
      installAgent: setting.slice("agent-install:".length),
    }),
    undone,
    replaced: replacedBy !== undefined,
    ...(yours !== undefined && { yours }),
  },
});

/** Older missed runs have just checkInId and text. Leave those words alone. */
function missedLine({ role, checkInId, missedRun }: Message): MissedRun | null {
  if (role !== "system" || !isId(checkInId) || missedRun === undefined) return null;
  const { kind, name, dueAt, timeZone, wallAt, plan, sinceWallAt, days, why } = missedRun;
  const out =
    kind === "routine-plan-out" && plan !== undefined && isId(plan.id) && isId(plan.name)
      ? { id: plan.id, name: plan.name, until: plan.until }
      : undefined;
  if (!isId(name) || (kind !== "routine-missed" && !(out && isCount(out.until)))) return null;
  const date = (at: unknown) =>
    isCount(at) && Number.isFinite(new Date(at).getTime()) ? at : null;
  return {
    kind,
    routineId: checkInId,
    name,
    dueAt: dueAt >= 0 ? date(dueAt) : null,
    timeZone: words(timeZone),
    wallAt: date(wallAt),
    ...(isCount(sinceWallAt) &&
      date(sinceWallAt) !== null &&
      isCount(days) && { sinceWallAt, days }),
    ...(why !== undefined && MISSED_WHYS.includes(why) && { why }),
    ...(out && { plan: out }),
  };
}

/**
 * A routine its bot scheduled, whole, as it was saved then. One of a kind this app can't read is its
 * text. An item keeps it within its bound (`boundRoutineMade`).
 */
export function madeRoutine({
  role,
  routineMade,
}: Pick<Message, "role" | "routineMade">): RoutineMade | null {
  if (role !== "system" || routineMade === undefined) return null;
  const { checkInId, turnId, name, schedule, text, newTask, firstRunAt } = routineMade;
  if (!isId(checkInId) || !isId(name) || typeof text !== "string") return null;
  if (!["once", "every", "cron"].includes(schedule?.kind)) return null;
  return {
    routineId: checkInId,
    ...(isId(turnId) && { runId: turnId }),
    ...{ name, schedule: scheduleOf(schedule), text },
    ...(newTask === true && { newTask }),
    firstRunAt: isCount(firstRunAt) ? firstRunAt : null,
  };
}

/**
 * When the bot was given a person's message: told to a turn, or as its own began (`startedAt`). One
 * told and not given yet goes by when this client heard so. Without that, it stands no earlier than
 * the row above it, which came while it waited.
 */
function wentTo(
  { handed, handedAt, toldAt }: ShownMessage,
  startedAt: number | undefined,
  above: TranscriptItem | undefined,
): number | undefined {
  const waits = handed === false && above ? (standsAt(above) ?? undefined) : undefined;
  return handedAt ?? toldAt ?? startedAt ?? waits;
}

/**
 * `brief`: the message is the bot's brief (`briefOf`), drawn as its words, never the person's.
 * `answer`: the question it answers and the answer's words (`answerOf`). `handedAnswer`: the answer
 * that came back to a message sent straight to another bot (`handedAnswers`). `went`: when the
 * bot was given it (`wentTo`). `threadOf`: the message whose thread this answer of the bot's
 * belongs in.
 */
function itemOf(
  message: Message,
  brief: boolean,
  followsCall: string | undefined,
  answer: ReturnType<typeof answerOf> = null,
  handedAnswer?: Message,
  went?: number,
  threadOf?: string,
  branchable = false,
): TranscriptItem {
  const wentAt = went !== undefined && went > message.createdAt ? went : undefined;
  const known = items.get(message);
  const words = known?.blocks[0];
  if (
    known !== undefined &&
    (known.branchable === true) === branchable &&
    (known.brief === true) === brief &&
    known.followsCall === followsCall &&
    known.wentAt === wentAt &&
    alike(known.answers, answer?.answers) &&
    known.handedTo?.answer?.messageId === handedAnswer?.id &&
    (words?.kind === "text" ? words.replyToId : undefined) === threadOf
  )
    return known;
  const role = ROLES[message.role] ?? "system";
  const bot = role === "assistant";
  const line = message.line === null ? null : drawnLine(message.line, message.id);
  const missedRun = missedLine(message);
  const made = madeRoutine(message);
  const routineMade = made && boundRoutineMade(made);
  const sender = brief ? "bot" : senderOf(message);
  const lowered = message.limitLowered ?? message.weekLowered;
  const item: TranscriptItem = {
    id: message.id,
    role,
    timestamp: line?.kind === "run-stopped" ? null : message.createdAt,
    ...(wentAt !== undefined && { wentAt }),
    blocks: [
      bot
        ? {
            kind: "text",
            text: message.text,
            messageId: message.id,
            ...(threadOf !== undefined && { replyToId: threadOf }),
          }
        : { kind: "text", text: answer?.words ?? toldWords(message) },
    ],
    model: null,
    messageId: message.id,
    ...(bot && message.turnId !== null ? { runId: message.turnId } : {}),
    ...(message.status === "steered" ? { steered: true } : {}),
    ...(message.status === "steered" && message.callsBefore === 0 ? { beforeFirstCall: true } : {}),
    ...(message.status === "steered" && message.handed === false ? { steerWaiting: true } : {}),
    ...(message.turnId !== null && (message.status === "steered" || message.answers !== undefined)
      ? { intoRun: message.turnId }
      : {}),
    // In the person's place, sent by a routine or a bot: said, so nothing takes it as the person's.
    ...(sender === null ? {} : { sender }),
    ...(sender === "check-in" && message.checkInId !== null && { routineId: message.checkInId }),
    ...whoseOf(message),
    ...(message.directInstruction === true && { directInstruction: true as const }),
    ...(branchable && { branchable: true }),
    ...(brief ? { brief: true as const } : {}),
    ...(message.files.length > 0 ? { attachments: attachmentsOf(message, sender === null) } : {}),
    ...(message.links.length > 0 ? { links: linksOf(message) } : {}),
    ...(message.app && { app: message.app }),
    ...(message.quotes && { quotes: message.quotes }),
    ...((message.quotes || message.replyTo) &&
      message.commandId && { idempotencyKey: message.commandId }),
    ...(message.replyTo === undefined ? {} : { replyTo: answered(message.replyTo) }),
    ...handedOf(message),
    ...handedOfItem(message, handedAnswer),
    ...(missedRun === null ? {} : { missedRun }),
    ...(routineMade === null ? {} : { routineMade }),
    ...(role === "system" && isCount(message.runsUsed) ? { runsUsed: message.runsUsed } : {}),
    ...(lowered === undefined ? {} : { limitLowered: loweredOf(lowered) }),
    ...(message.chatStopped && {
      teamStopped: message.chatStopped.runs
        .slice(0, MAX_TEAM_STOPPED)
        .map(({ botId, taskId, turnId, was }) => ({ botId, taskKey: taskId, runId: turnId, was })),
    }),
    ...(message.unfinished && message.fromTask && { unfinishedIn: message.fromTask }),
    ...(message.change === undefined ? {} : settingChangeOf(message.change)),
    // A line is drawn from its fields alone, never its fallback text.
    ...(line === null ? {} : { blocks: [], engineLine: line }),
    ...(followsCall === undefined ? {} : { followsCall }),
    ...(answer === null ? {} : { answers: answer.answers }),
    ...(message.call === undefined ? {} : { callId: message.call.id }),
    ...(message.heardUpTo === undefined ? {} : { heardUpTo: message.heardUpTo }),
    ...(message.progress && { progress: true }),
    ...(bot &&
      message.status === "whole" &&
      !message.progress &&
      !message.importedReply &&
      !message.file &&
      (message.turnId !== null || message.fromTask !== undefined) && { answerToSave: true }),
    ...(bot && typeof message.brief === "object" && message.brief !== null
      ? { routineBrief: routineBriefOf(message.brief) }
      : {}),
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
        item.timestamp !== null && each.timestamp !== null && standsAt(item)! > each.timestamp,
    );
    all.splice(at === -1 ? all.length : at, 0, each);
  }
  return all;
}

/** A bot by its id and name, as the state lists it. */
type Named = { id: string; name: string; rules?: BotRules };

/**
 * A message another bot sent this task's bot (`message_bot`), as the cards draw a message from
 * another bot: one whose item's `sender` is `bot` (`senderOf`), so a routine's never is. Who sent
 * it is the message's own `fromBot`, never the task's `startedBy` or where the message sits, and it
 * is named as `bots` names that bot. The task it came from is its own `fromTask` on a reply that
 * came back, else `startedBy`'s only when that names the same bot. The engine's word on a T3 Code
 * thread is from T3 Code, and no bot's.
 */
function incomingOf(
  message: Message,
  task: Task | null,
  botNames: ReadonlyMap<string, string>,
): InterSessionMessage | null {
  if (senderOf(message) !== "bot" || task === null) return null;
  if (message.t3Code !== undefined)
    return {
      itemId: message.id,
      text: message.text,
      sourceSessionKey: null,
      sourceTool: null,
      senderLabel: "T3 Code",
      senderAgentId: null,
      timestamp: message.createdAt,
      t3Code: true,
    };
  const from =
    message.fromTask ?? (task.startedBy?.botId === message.fromBot ? task.startedBy.taskId : null);
  return {
    itemId: message.id,
    text: message.text,
    sourceSessionKey: from,
    sourceTool: null,
    senderLabel: message.fromBot !== null ? (botNames.get(message.fromBot) ?? null) : null,
    senderAgentId: message.fromBot,
    timestamp: message.createdAt,
    ...sentFilesOf(message.files),
  };
}

/** The tasks the state lists, by their bot's id, each by its key: its id. */
type Listed = Readonly<
  Record<string, readonly { key: string; status?: TaskStatus; title?: string }[]>
>;

/** The task's run is still to end, as the list says it. */
export const isGoing = (status: TaskStatus | undefined): boolean =>
  status === "queued" || status === "running" || status === "waiting";

type ListedIndex = {
  ownerByTask: Map<string, string>;
  keysByBot: Map<string, Set<string>>;
  going: Set<string>;
};

const listedIndexCache = new WeakMap<Listed, ListedIndex>();
const botNameCache = new WeakMap<readonly Named[], Map<string, string>>();

function botNameMap(bots: readonly Named[]): Map<string, string> {
  let map = botNameCache.get(bots);
  if (map === undefined) {
    map = new Map();
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i]!;
      if (!map.has(bot.id)) map.set(bot.id, bot.name);
    }
    botNameCache.set(bots, map);
  }
  return map;
}

function listedIndexOf(tasks: Listed): ListedIndex {
  let index = listedIndexCache.get(tasks);
  if (index === undefined) {
    const ownerByTask = new Map<string, string>();
    const keysByBot = new Map<string, Set<string>>();
    const going = new Set<string>();
    for (const id of Object.keys(tasks)) {
      const list = tasks[id]!;
      const keys = new Set<string>();
      for (let i = 0; i < list.length; i += 1) {
        const { key, status } = list[i]!;
        keys.add(key);
        if (isGoing(status)) going.add(key);
        if (!ownerByTask.has(key)) ownerByTask.set(key, id);
      }
      keysByBot.set(id, keys);
    }
    index = { ownerByTask, keysByBot, going };
    listedIndexCache.set(tasks, index);
  }
  return index;
}

/**
 * The bot a `message_bot` call names, as the engine finds it (`botNamed`): the one with that id,
 * else the one with that name in any case; undefined for none or several.
 */
export function askedBotOf(bots: ReadonlyMap<string, string>, named: string): Named | undefined {
  const own = bots.get(named);
  if (own !== undefined) return { id: named, name: own };
  const same = [...bots].filter(([, name]) => name.toLowerCase() === named.toLowerCase());
  return same.length === 1 ? { id: same[0]![0], name: same[0]![1] } : undefined;
}

/** What a call asked, cut after a whole word when it is longer than a step keeps, and its files. */
function requestOf({
  asked,
  askedFiles,
}: WorkItem): Pick<Messaged, "asked" | "askedCut" | "files"> {
  if (asked === undefined) return {};
  const files = sentFilesOf(askedFiles);
  const kept = cutText(asked, MAX_STEP_BODY_CHARS);
  if (kept === asked) return { asked, ...files };
  return { asked: kept.replace(/\s+\S*$/u, "") || kept, askedCut: true, ...files };
}

/**
 * A `message_bot` call that started no task, as its card: one the engine refused, so that no bot was
 * given it, named as it named the bot when the list holds none such. Any other says nothing of
 * whether the bot was given it, so it is no card: one that runs names its task as soon as it starts
 * it, and one that found an earlier turn's request starts none, and that request has its own line.
 */
function unsentOf(
  item: WorkItem,
  task: Task,
  botNames: ReadonlyMap<string, string>,
): Messaged | null {
  if (item.askedBot === undefined || item.status !== "failed" || item.refused !== true) return null;
  const bot = askedBotOf(botNames, item.askedBot);
  if (bot?.id === task.botId) return null;
  const name = bot?.name ?? cleanLine(item.askedBot, MAX_SHOWN_NAME_CHARS);
  if (name === "") return null;
  const refusal = filesRefusedLine(item.refusedFiles, {
    from: botNames.get(task.botId) ?? "This bot",
    to: name,
  });
  return {
    ...(bot && { botId: bot.id }),
    name,
    ...requestOf(item),
    outcome: "refused",
    ...(refusal === undefined ? {} : { refusal }),
  };
}

/** What became of a message a bot was given, from its call and its run; nothing once just sent. */
function outcomeOf(item: WorkItem): Pick<Messaged, "outcome"> {
  if (item.status === "running") return { outcome: "waiting" };
  const end = item.targetEnd;
  if (end === "failed" || end === "stopped" || end === "no-reply") return { outcome: end };
  if (item.status === "completed") return {};
  return { outcome: item.status === "failed" ? "timed-out" : "cut-off" };
}

/** The handoff confirms the send. Older engines named only the started task. */
function messagedOf(
  item: WorkItem,
  task: Task | null,
  botNames: ReadonlyMap<string, string>,
  listedIndex: ListedIndex,
  repliedFrom: ReadonlySet<string>,
): Messaged | null {
  const taskId = item.startedTaskId;
  if (item.kind !== "tool_call" || task === null) return null;
  if (taskId === undefined) return unsentOf(item, task, botNames);
  if (item.status !== "completed" && item.messagedBotId === undefined) return null;
  const botId = item.messagedBotId ?? listedIndex.ownerByTask.get(taskId);
  if (botId === undefined || botId === task.botId) return null;
  const name = botNames.get(botId);
  if (name === undefined && item.messagedBotId === undefined) return null;
  const listed = name !== undefined && (listedIndex.keysByBot.get(botId)?.has(taskId) ?? false);
  const unavailable =
    item.targetState === "archived" || item.targetState === "gone"
      ? item.targetState
      : listed
        ? undefined
        : "unlisted";
  const replied = repliedFrom.has(taskId) || item.targetEnd === "replied";
  const going = !replied && item.targetEnd === undefined && listedIndex.going.has(taskId);
  return {
    botId,
    name: name ?? "another bot",
    taskId,
    ...requestOf(item),
    ...(unavailable ? { unavailable } : {}),
    ...(item.startedTurnId ? { turnId: item.startedTurnId } : {}),
    ...(replied ? { replied: true as const } : outcomeOf(item)),
    ...(going && { going: true as const }),
  };
}

/**
 * The task a call of this task's bot started of its own (`start_task`): a call that ended well and
 * names the task it started, when the state lists that task under this task's bot.
 */
function startedOf(item: WorkItem, task: Task | null, listedIndex: ListedIndex): string | null {
  const taskId = item.startedTaskId;
  if (item.kind !== "tool_call" || item.status !== "completed" || taskId === undefined) return null;
  return task !== null && (listedIndex.keysByBot.get(task.botId)?.has(taskId) ?? false)
    ? taskId
    : null;
}

/** A link written as `threadLinkMarkdown` writes it, and a run of them, as `withThreadLinks` does. */
const LINK = String.raw`\[[^[\]\\\r\n]*\]\([^()\s]+\)`;
const LINKS_AFTER = new RegExp(String.raw`(?:^|\n\n)(${LINK}(?: ${LINK})*)$`);

/**
 * A message's words without the links its chips added after them: only a last run of links, each
 * to a task the message links, so a link the person pasted into the words stays in them.
 */
export function wordsOf(message: {
  text: string;
  links: readonly Pick<Message["links"][number], "taskId">[];
}): string {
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
  running: Turn | undefined,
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
    attachments: attachmentsOf(message, false),
    ...(message.app && { app: message.app }),
    ...(message.quotes && { quotes: message.quotes }),
    ...(message.replyTo && {
      replyToId: message.replyTo.messageId,
      ...(message.commandId && { idempotencyKey: message.commandId }),
    }),
    ...(message.call && { callId: message.call.id }),
    // Where its turn was bound as it was queued, whatever its bot moved to since.
    ...(turn.worksOn !== undefined && { waitsFor: turn.worksOn }),
    ...(turn.meantFor !== undefined && { meantFor: turn.meantFor }),
    ...(turn.runsOn !== undefined &&
      running?.runsOn !== undefined &&
      turn.runsOn !== running.runsOn && { apart: true as const }),
    ...whoseOf(message),
  };
}

/** A live piece can precede the first write, or show different words from the stored reply. */
function streamingReply(
  turn: Turn,
  messageId: string,
  text: string,
  stored: ShownMessage | undefined,
): ReplyInfo {
  const reply = { messageId, text, whole: false, first: false };
  if (
    !stored?.call ||
    stored.role !== "bot" ||
    stored.status !== "streaming" ||
    stored.taskId !== turn.taskId ||
    stored.turnId !== turn.id ||
    !onAttempt(turn, messageId)
  )
    return reply;
  const storedUpTo = Math.min(
    stored.unchangedUpTo ?? stored.text.length,
    storedRunPrefix(stored.text, text),
  );
  return { ...reply, textCall: { id: stored.call.id, storedUpTo } };
}

/**
 * The turn's stored reply (without live streaming text): its stored streaming message if any, else
 * its last message, whole, when history's row is known to be the reply's (`replyRow`).
 */
function staticReplyOf(
  record: TaskRecord,
  turn: Turn,
  drawn: ReadonlySet<string>,
  turnIndexes: TurnIndexes,
  storedStreaming: ShownMessage | undefined,
  lastBot: { message: Message; index: number } | undefined,
  messageFirstIndex: ReadonlyMap<string, number>,
): ReplyInfo | null {
  if (storedStreaming !== undefined) {
    return streamingReply(turn, storedStreaming.id, storedStreaming.text, storedStreaming);
  }
  if (lastBot === undefined || !drawn.has(turn.messageId)) return null;
  const last = lastBot.message;
  const before = last.callsBefore;
  // An engine from before `callsBefore` does not send it: where this client saw it begin, if it did.
  const began = record.begun?.[last.id];
  const turnItems = turnIndexes.itemsByTurn.get(turn.id) ?? EMPTY_WORK;
  const turnCalls = turnIndexes.callsByTurn.get(turn.id) ?? EMPTY_WORK;
  const afterCalls =
    before !== undefined
      ? turnCalls.length <= before
      : began !== undefined && turnItems.every((item) => item.ordinal <= began);
  if (!afterCalls) return null;
  const from = messageFirstIndex.get(turn.messageId) ?? -1;
  const at = lastBot.index;
  let first = true;
  for (let i = from + 1; i < at; i += 1) {
    if (drawn.has(record.messages[i]!.id)) {
      first = false;
      break;
    }
  }
  // Words with a message or a card after them while the turn goes on stay where they were said: as
  // the turn's reply they would be drawn at its end, under what came after them (#4730).
  if (
    turn.endedAt === null &&
    (record.messages
      .slice(at + 1)
      .some((each) => drawn.has(each.id) && (each.turnId === turn.id || each.turnId === null)) ||
      (turnIndexes.requestsByTurn.get(turn.id) ?? EMPTY_REQUESTS).some(
        (request) => request.createdAt >= last.createdAt,
      ))
  )
    return null;
  return first ? { messageId: last.id, text: last.text, whole: true, first } : null;
}

/**
 * Whether the turn gave the person something no message of its own holds after the last message
 * sent into it (`Run.gaveBack`): a task it started, also by messaging another bot, or a question.
 * Against a steer, a call stands where the steer found its turn's items (`TaskRecord.begun`) and a
 * question by its time; a call whose place is not known counts.
 */
function gaveBack(
  record: TaskRecord,
  steer: Message | undefined,
  work: readonly WorkItem[],
  requests: readonly AgentRequest[],
): boolean {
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
        (steer === undefined || request.createdAt >= (steer.handedAt ?? steer.createdAt)),
    )
  );
}

/**
 * Whose no the turn finished on (`Run.endedOnNo`): its last answer declined an approval for a step
 * of its agent's own, and by the record's times no message, no question and no step but thinking
 * began or went on after it. The refused step doesn't count, nor one whose card the run's end closed,
 * which never ran. None on one of the engine's own cards, whose call hears the no itself.
 */
function endedOnNo(
  turn: Turn,
  work: readonly WorkItem[],
  requests: readonly AgentRequest[],
  messages: readonly Message[],
): Run["endedOnNo"] {
  if (turn.status !== "finished" || turn.stepsLeftOut === true) return undefined;
  let no: AgentRequest | undefined;
  for (const request of requests)
    if (request.status === "answered" && (request.answeredAt ?? 0) >= (no?.answeredAt ?? 0))
      no = request;
  const at = no?.answeredAt;
  if (no?.itemId === undefined || at === undefined) return undefined;
  if (drawnAs(no) !== "approval" || chosen(no) !== "deny") return undefined;
  const place = work.find((item) => item.id === no.itemId)?.ordinal ?? -1;
  const neverRan = new Set([
    no.itemId,
    ...requests.flatMap(({ status, itemId }) => (status === "closed" ? [itemId] : [])),
  ]);
  // One that never ended was still running. An older engine kept no times: then its place says it.
  const goesOn = ({ startedAt, endedAt, ordinal }: WorkItem) =>
    endedAt === undefined ? startedAt !== undefined || ordinal > place : endedAt >= at;
  const wentOn =
    messages.some(
      ({ turnId, createdAt, text, file, files }) =>
        turnId === turn.id &&
        createdAt >= at &&
        (text.trim() !== "" || file !== null || files.length > 0),
    ) ||
    work.some((item) => item.kind !== "thinking" && !neverRan.has(item.id) && goesOn(item)) ||
    requests.some((request) => drawnAs(request) === "question" && request.createdAt >= at);
  if (wentOn) return undefined;
  // Theirs only where the engine says so: a no from before a team began names nobody.
  return no.answeredBy?.you === true ? "you" : "other";
}

/**
 * With a team, everyone's reactions on a message, counted, with the first others by name. Of more
 * than the state keeps, one's own stay and then the newest.
 */
function everyones({ reactions, reactedBy = [] }: Message): MessageReaction[] {
  const all = reactedBy.map(({ emoji, by }) => {
    const others = by.filter((person) => person.you !== true).slice(0, MAX_REACTION_NAMES);
    const mine = reactions.includes(emoji);
    return { emoji, count: by.length, mine, ...(others.length > 0 && { others }) };
  });
  let over = all.length - MAX_REACTIONS_PER_MESSAGE;
  return all.filter((each) => each.mine || over-- <= 0);
}

/**
 * The emoji people put on each message, by the message's id, as a gateway counts them. With one
 * person on the engine every one is their own.
 */
function reactionsOf(record: TaskRecord): Record<string, MessageReaction[]> {
  const reactions: Record<string, MessageReaction[]> = {};
  for (const message of record.messages) {
    const all =
      message.reactedBy === undefined
        ? message.reactions.map((emoji) => ({ emoji, count: 1, mine: true }))
        : everyones(message);
    if (all.length > 0) reactions[message.id] = all;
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
  const ordinal = new Map<string, number>();
  for (let i = 0; i < record.messages.length; i += 1) {
    const message = record.messages[i]!;
    ordinal.set(message.id, message.ordinal);
  }
  const startOf = new Map<string, number | undefined>();
  const starts = new Set<string>();
  for (let i = 0; i < record.turns.length; i += 1) {
    const turn = record.turns[i]!;
    startOf.set(turn.id, ordinal.get(turn.messageId));
    starts.add(turn.messageId);
  }
  let ordered: Message[] | null = null;
  let lastStart = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < record.messages.length; i += 1) {
    const message = record.messages[i]!;
    const start = message.turnId === null ? undefined : startOf.get(message.turnId);
    if (start !== undefined && start < lastStart) {
      const list: Message[] = ordered ?? record.messages.slice(0, i);
      const at = list.findIndex((each) => starts.has(each.id) && each.ordinal > start);
      if (at < 0) {
        if (ordered !== null) ordered.push(message);
      } else {
        list.splice(at, 0, message);
        ordered = list;
      }
    } else if (ordered !== null) {
      ordered.push(message);
    }
    if (starts.has(message.id)) lastStart = Math.max(lastStart, message.ordinal);
  }
  return ordered !== null ? { ...record, messages: ordered } : record;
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

type StaticFold = {
  // Inputs validated by pointer identity before reuse on live-only streaming deltas.
  turns: TaskRecord["turns"];
  items: TaskRecord["items"];
  requests: TaskRecord["requests"];
  task: TaskRecord["task"];
  earlier: boolean;
  skipped: TaskRecord["skipped"];
  gap: TaskRecord["gap"];
  gapBefore: string | undefined;
  begun: TaskRecord["begun"];
  bots: readonly Named[];
  tasks: Listed;
  turnLimitMinutes: number | undefined;
  // Pre-folded outputs reused across live streaming deltas.
  record: TaskRecord;
  turnIndexes: TurnIndexes;
  outbox: OutgoingMessage[];
  finalItems: TranscriptItem[];
  incoming: InterSessionMessage[];
  questions: Transcript["questions"];
  approvals: Transcript["approvals"];
  reactions: Record<string, MessageReaction[]>;
  staticRuns: Run[];
  messageFirstIndex: ReadonlyMap<string, number>;
  storedStreamingByTurn: Map<string, ShownMessage>;
  gaveBackByTurn: boolean[];
  messagedByTurn: (Messaged | null)[][];
  startedByTurn: (string | null)[][];
  messaged: (item: WorkItem) => Messaged | null;
  started: (item: WorkItem) => string | null;
  /** Each turn's replies, its bot messages in order, for what a restart did to it. */
  repliesByTurn: Map<string, { id: string; ordinal: number }[]>;
};

/** What stands in place of messages too large to show, and above a run whose steps are. */
const TOO_LARGE = {
  messages: "This part of the chat is too large to show here.",
  steps: "The steps of this run are too large to show here.",
};

/** That line, by the message it stands at: an id of its own each time it stands somewhere else. */
const tooLargeHere = (what: keyof typeof TOO_LARGE, at: string): TranscriptItem => ({
  id: `too-large-${what}:${at}`,
  role: "system",
  timestamp: null,
  blocks: [{ kind: "text", text: TOO_LARGE[what] }],
  model: null,
});

const staticFoldCache = new WeakMap<readonly Message[], StaticFold>();

function foldTurn(
  turn: Turn,
  work: readonly WorkItem[],
  requests: readonly AgentRequest[],
  reply: ReplyInfo | null,
  messagedList: (Messaged | null)[],
  startedList: (string | null)[],
  limit: number | undefined,
  gave: boolean,
  messaged: (item: WorkItem) => Messaged | null,
  started: (item: WorkItem) => string | null,
  sentAgain = false,
  onNo?: Run["endedOnNo"],
  sendsAgain?: number,
): Run {
  const from = [
    ...[work, requests, reply, messagedList, startedList, limit, gave, sentAgain, onNo],
    sendsAgain,
  ];
  const prev = folded.get(turn);
  if (prev !== undefined && alike(prev.from, from)) return prev.run;
  const made = runOf(turn, work, requests, reply, messaged, started);
  const run = {
    ...made,
    ...(limit === undefined ? {} : { turnLimit: limit }),
    ...(gave ? { gaveBack: true as const } : {}),
    ...(sentAgain ? { sentAgain: true as const } : {}),
    ...(sendsAgain === undefined ? {} : { sendsAgain }),
    ...(onNo === undefined ? {} : { endedOnNo: onNo }),
  };
  folded.set(turn, { from, run });
  return run;
}

function keepRows<T>(previous: T[] | undefined, next: T[]): T[] {
  return previous?.length === next.length && next.every((row, i) => alike(previous[i], row))
    ? previous
    : next;
}

function staticFoldOf(
  held: TaskRecord,
  turnLimitMinutes: number | undefined,
  bots: readonly Named[],
  tasks: Listed,
  previous: Transcript | undefined,
): StaticFold {
  const cached = staticFoldCache.get(held.messages);
  if (
    cached !== undefined &&
    cached.turns === held.turns &&
    cached.items === held.items &&
    cached.requests === held.requests &&
    cached.task === held.task &&
    cached.earlier === held.earlier &&
    cached.skipped === held.skipped &&
    cached.gap === held.gap &&
    cached.begun === held.begun &&
    cached.bots === bots &&
    cached.tasks === tasks &&
    cached.turnLimitMinutes === turnLimitMinutes
  ) {
    return cached;
  }

  // Each part in its own order: a run may have its messages in both.
  const record =
    held.gap === undefined
      ? inTurnOrder(held)
      : {
          ...held,
          messages: [olderPart(held), newestPart(held)].flatMap(
            (messages) => inTurnOrder({ ...held, messages }).messages,
          ),
        };
  const turnIndexes = buildTurnIndexes(record.items, record.requests);
  const botNames = botNameMap(bots);
  const listedIndex = listedIndexOf(tasks);

  const waiting = new Map<string, Turn>();
  const startedAt = new Map<string, number>();
  // The runs here without their steps, by their id and by the message that started each.
  const stepless = new Map<string, string>();
  const steplessTold = new Set<string>();
  for (let i = 0; i < record.turns.length; i += 1) {
    const turn = record.turns[i]!;
    if (turn.status === "queued") waiting.set(turn.messageId, turn);
    if (turn.startedAt !== null && turn.retryOf === undefined)
      startedAt.set(turn.messageId, turn.startedAt);
    if (turn.stepsLeftOut) stepless.set(turn.id, turn.id).set(turn.messageId, turn.id);
  }
  // An engine that names none of them ends the chat there, which `earlierLimit` says.
  const passedOver = new Map(
    record.skipped?.flatMap(({ below, from, tooLarge }) =>
      tooLarge && from !== undefined ? [[below, from] as const] : [],
    ),
  );

  const outbox: OutgoingMessage[] = [];
  const shown: TranscriptItem[] = [];
  const incoming: InterSessionMessage[] = [];
  const drawn = new Set<string>();
  const repliedFrom = new Set<string>();
  const storedStreamingByTurn = new Map<string, ShownMessage>();
  const lastBotByTurn = new Map<string, { message: Message; index: number }>();
  const repliesByTurn = new Map<string, { id: string; ordinal: number }[]>();
  const lastSteerByTurn = new Map<string, Message>();
  const messageFirstIndex = new Map<string, number>();
  // The runs each message started: more than one where a run was tried again.
  const startedBy = new Map<string, string[]>();
  // Until a run ends, its words can still turn out to be progress.
  const finished = new Set<string>();
  const ended = new Set<string>();
  for (const { id, messageId, status } of record.turns) {
    const runs = startedBy.get(messageId);
    if (runs) runs.push(id);
    else startedBy.set(messageId, [id]);
    if (status === "finished") finished.add(id);
    if (status !== "running" && status !== "queued") ended.add(id);
  }
  // By run, the message whose thread the person last wrote in to it: its answers go there too.
  const threadByTurn = new Map<string, string | undefined>();
  // What the ids the messages here were sent under begin with: of one that is another sent again,
  // what that one's are known by (`sendAgainPrefix`).
  const sentUnder = new Set<string>();
  // The runs the person said more into, or answered a question of.
  const saidMore = new Set<string>();

  const brief = briefOf(record);
  const running = record.turns.find((turn) => turn.status === "running");
  const handed = handedAnswers(record.messages);
  // The first item below the gap: none while there is no gap.
  let belowGap = -1;
  for (let i = 0; i < record.messages.length; i += 1) {
    const message = record.messages[i]!;
    if (belowGap < 0 && record.gap && message.ordinal >= record.gap.before) belowGap = shown.length;
    if (!messageFirstIndex.has(message.id)) messageFirstIndex.set(message.id, i);
    if (message.commandId) sentUnder.add(message.commandId.slice(0, SEND_AGAIN_PREFIX_CHARS));
    const passed = passedOver.get(message.id);
    const run = stepless.get(message.turnId ?? "") ?? stepless.get(message.id);
    if (passed !== undefined) shown.push(tooLargeHere("messages", passed));
    // Once a run, above the first of its messages here.
    if (run !== undefined && !steplessTold.has(run)) {
      steplessTold.add(run);
      shown.push(tooLargeHere("steps", message.id));
    }
    // The engine's word that the bot's run didn't finish is no reply of the bot's.
    if (message.fromTask !== undefined && message.unfinished === undefined)
      repliedFrom.add(message.fromTask);
    if (message.turnId !== null) {
      if (message.role === "bot") {
        lastBotByTurn.set(message.turnId, { message, index: i });
        const replies = repliesByTurn.get(message.turnId) ?? [];
        replies.push({ id: message.id, ordinal: message.ordinal });
        repliesByTurn.set(message.turnId, replies);
        if (message.status === "streaming") storedStreamingByTurn.set(message.turnId, message);
      }
      if (message.status === "steered") lastSteerByTurn.set(message.turnId, message);
      if (message.role === "person") saidMore.add(message.turnId);
    }

    // An answer to a question goes on in the thread of the run that asked.
    const thread =
      message.replyTo?.messageId ?? (message.answers && threadByTurn.get(message.answers.turnId));
    if (message.status !== "steered")
      for (const run of startedBy.get(message.id) ?? []) threadByTurn.set(run, thread);
    else if (message.turnId !== null && message.handed !== false && senderOf(message) === null)
      threadByTurn.set(message.turnId, thread);

    const turn = waiting.get(message.id);
    const from = incomingOf(message, record.task, botNames);
    // The person's own queued message waits in the outbox, also while nothing runs in its task
    // (the engine's lanes are all busy), so Send now and Cancel stay within reach. A routine's or
    // another bot's never does: it is theirs, in place.
    const own = message.role === "person" && senderOf(message) === null && message.id !== brief;
    if (from !== null) incoming.push(from);
    if (turn !== undefined && own) {
      outbox.push(outgoing(message, turn, answerOf(turnIndexes.requestByKey, message), running));
    } else if (
      message.line &&
      message.line.kind !== "main-started" &&
      drawnLine(message.line, message.id) === null
    ) {
      // A system line is drawn from its fields, in place: one of a kind this build does not draw
      // is left out (`drawnLine`). Who started a main chat is said in words alone (`toldWords`).
      continue;
    } else if (message.role === "system" && message.text === RESTARTED_LINE) {
      // The run an earlier engine's restart stopped says so itself (`restarted`).
      continue;
    } else if (message.role !== "bot" || message.status !== "streaming") {
      const item = itemOf(
        message,
        message.id === brief,
        followsOf(turnIndexes.callsByTurn, message),
        answerOf(turnIndexes.requestByKey, message),
        handed.get(message.id),
        wentTo(message, startedAt.get(message.id), shown.at(-1)),
        message.role !== "bot" || message.turnId === null || message.text.trim() === ""
          ? undefined
          : // Said right after the question, it stays there, whatever the run does next.
            (message.thread?.messageId ??
              (!message.progress && ended.has(message.turnId)
                ? threadByTurn.get(message.turnId)
                : undefined)),
        message.role === "bot" &&
          message.status === "whole" &&
          !message.file &&
          !message.progress &&
          !message.importedReply &&
          !message.fromTask &&
          message.text.trim() !== "" &&
          (message.turnId === null || finished.has(message.turnId)),
      );
      const line = item.engineLine;
      if (line?.kind === "branched-from" && record.task) {
        const source = tasks[record.task.botId]?.find((each) => each.key === line.taskId);
        const state = source ? "open" : line.state === "open" ? "unlisted" : line.state;
        shown.push({ ...item, engineLine: { ...line, state, title: source?.title ?? line.title } });
      } else if (item.links?.some((link) => link.state === "archived" || link.state === "gone")) {
        const links = item.links.map((link) =>
          (link.state === "archived" || link.state === "gone") &&
          listedIndex.ownerByTask.has(link.key)
            ? { ...link, state: "open" as const }
            : link,
        );
        shown.push({ ...item, links });
      } else shown.push(item);
      drawn.add(item.id);
    }
  }

  const messaged = (item: WorkItem) =>
    messagedOf(item, record.task, botNames, listedIndex, repliedFrom);
  const started = (item: WorkItem) => startedOf(item, record.task, listedIndex);

  /** How many messages go with `messageId` when it is sent again; undefined for it alone. */
  const sendsWith = (messageId: string): number | undefined => {
    const attempts = startedBy.get(messageId) ?? [];
    const first = record.messages[messageFirstIndex.get(messageId) ?? -1];
    // What was let go below it may hold more of them, or one that has gone again since.
    if (first && record.gap && first.ordinal < record.gap.before) return 0;
    if (first === undefined || !attempts.some((id) => saidMore.has(id))) return undefined;
    const went = (id: string) => sentUnder.has(sendAgainPrefix(id));
    const { length } = saidInto(first, new Set(attempts), record.messages, went);
    return length > 1 ? length : undefined;
  };

  const staticRuns: Run[] = [];
  const gaveBackByTurn: boolean[] = [];
  const messagedByTurn: (Messaged | null)[][] = [];
  const startedByTurn: (string | null)[][] = [];

  for (let i = 0; i < record.turns.length; i += 1) {
    const turn = record.turns[i]!;
    const work = turnIndexes.itemsByTurn.get(turn.id) ?? EMPTY_WORK;
    const reqs = turnIndexes.requestsByTurn.get(turn.id) ?? EMPTY_REQUESTS;
    const reply = staticReplyOf(
      record,
      turn,
      drawn,
      turnIndexes,
      storedStreamingByTurn.get(turn.id),
      lastBotByTurn.get(turn.id),
      messageFirstIndex,
    );
    const limit = turn.stopReason === "limit" ? turnLimitMinutes : undefined;
    // Without its steps, whether it gave something back isn't known: it isn't said that it didn't.
    const gave =
      turn.stepsLeftOut === true || gaveBack(record, lastSteerByTurn.get(turn.id), work, reqs);
    const messagedList = work.map(messaged);
    const startedList = work.map(started);
    const sentAgain =
      (turn.status === "failed" || turn.status === "stopped") &&
      sentUnder.has(sendAgainPrefix(turn.messageId));
    const sendsAgain =
      (turn.status === "failed" || turn.status === "stopped") && !sentAgain
        ? sendsWith(turn.messageId)
        : undefined;
    gaveBackByTurn.push(gave);
    messagedByTurn.push(messagedList);
    startedByTurn.push(startedList);
    staticRuns.push(
      recoveryReplies(
        foldTurn(
          turn,
          work,
          reqs,
          reply,
          messagedList,
          startedList,
          limit,
          gave,
          messaged,
          started,
          sentAgain,
          endedOnNo(turn, work, reqs, record.messages),
          sendsAgain,
        ),
        turn,
        repliesByTurn.get(turn.id) ?? [],
      ),
    );
  }

  const botId = record.task?.botId ?? null;
  const questions: Transcript["questions"] = [];
  const approvals: Transcript["approvals"] = [];
  const rules = record.requests.length ? bots.find((bot) => bot.id === botId)?.rules : undefined;
  for (let i = 0; i < record.requests.length; i += 1) {
    const req = record.requests[i]!;
    if (answeredByStanding(req)) continue;
    const kind = drawnAs(req);
    if (kind === "question") questions.push(questionCard(req));
    else if (kind === "approval") {
      const card = approvalCard(req, botId, rules);
      // One the engine's restart closed says so, and only that one (`closedByRestart`).
      const reason = req.closedByRestart ? "engine-restarted" : req.unanswered ? "run-ended" : null;
      approvals.push(reason === null ? card : { ...card, reason });
    }
  }
  const unkept = unkeptAnswers(record);
  const finalItems = unkept.length === 0 ? shown : inTime(shown, unkept);
  if (unkept.length > 0 && belowGap >= 0) belowGap = finalItems.indexOf(shown[belowGap]!);
  const reactions = reactionsOf(record);

  const result: StaticFold = {
    turns: held.turns,
    items: held.items,
    requests: held.requests,
    task: held.task,
    earlier: held.earlier,
    skipped: held.skipped,
    gap: held.gap,
    gapBefore: held.gap && (finalItems[belowGap]?.id ?? ""),
    begun: held.begun,
    bots,
    tasks,
    turnLimitMinutes,
    record,
    turnIndexes,
    outbox: keepRows(previous?.outbox ?? cached?.outbox, outbox),
    finalItems: keepRows(previous?.items ?? cached?.finalItems, boundHistoryBriefs(finalItems)),
    incoming: keepRows(previous?.interSession ?? cached?.incoming, incoming),
    questions,
    approvals,
    reactions,
    staticRuns,
    messageFirstIndex,
    storedStreamingByTurn,
    gaveBackByTurn,
    messagedByTurn,
    startedByTurn,
    repliesByTurn,
    messaged,
    started,
  };
  staticFoldCache.set(held.messages, result);
  return result;
}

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
  previous?: Transcript,
): Transcript {
  const sf = staticFoldOf(held, turnLimitMinutes, bots, tasks, previous);
  const { record, turnIndexes } = sf;

  let liveByTurn: Map<string, { messageId: string; text: string }> | null = null;
  for (const id of Object.keys(held.live)) {
    const piece = held.live[id]!;
    (liveByTurn ??= new Map()).set(piece.turnId, {
      messageId: piece.messageId,
      text: piece.text,
    });
  }

  let runs: Run[];
  if (liveByTurn === null) {
    runs = sf.staticRuns;
  } else {
    runs = [...sf.staticRuns];
    for (let i = 0; i < record.turns.length; i += 1) {
      const turn = record.turns[i]!;
      const livePiece = liveByTurn.get(turn.id);
      if (livePiece === undefined) continue;
      const work = turnIndexes.itemsByTurn.get(turn.id) ?? EMPTY_WORK;
      const reqs = turnIndexes.requestsByTurn.get(turn.id) ?? EMPTY_REQUESTS;
      const index = sf.messageFirstIndex.get(livePiece.messageId);
      const reply = streamingReply(
        turn,
        livePiece.messageId,
        livePiece.text,
        index === undefined ? undefined : record.messages[index],
      );
      const limit = turn.stopReason === "limit" ? turnLimitMinutes : undefined;
      runs[i] = recoveryReplies(
        foldTurn(
          turn,
          work,
          reqs,
          reply,
          sf.messagedByTurn[i]!,
          sf.startedByTurn[i]!,
          limit,
          sf.gaveBackByTurn[i]!,
          sf.messaged,
          sf.started,
        ),
        turn,
        sf.repliesByTurn.get(turn.id) ?? [],
      );
    }
  }

  const { trying } = held;
  if (trying !== undefined) {
    const { turnId, attempt, of, reason = null } = trying;
    runs = runs.map((run) =>
      run.id === turnId && !isTerminal(run.state)
        ? { ...run, retry: { attempt, of, reason } }
        : run,
    );
  }

  // The turn writing now: one that has not ended, whether or not its text came whole.
  let active: Run | undefined;
  if (liveByTurn !== null || sf.storedStreamingByTurn.size > 0) {
    for (let i = 0; i < runs.length; i += 1) {
      const run = runs[i]!;
      if (isTerminal(run.state)) continue;
      const turnId = record.turns[i]!.id;
      const text =
        liveByTurn?.get(turnId)?.text ?? sf.storedStreamingByTurn.get(turnId)?.text ?? "";
      if (text !== "") {
        active = run;
        break;
      }
    }
  }

  return {
    ...emptyActivity,
    runs,
    outbox: sf.outbox,
    questions: sf.questions,
    approvals: sf.approvals,
    approvalAccess: "ready",
    approvalSources: { exec: "ready", plugin: "ready", "system-agent": "ready" },
    sessionKey: key,
    status: record.task === null ? "error" : "ready",
    items: sf.finalItems,
    error: record.task === null ? NO_SUCH_TASK : null,
    hasMore: record.earlier || held.gap !== undefined,
    // Older messages there are, but no room to keep them, or no way to them: the screen stops
    // asking and says so.
    ...(held.gap !== undefined ||
    (record.earlier &&
      (record.messages.length >= MAX_HISTORY_ITEMS || earlierFrom(record) === null))
      ? { earlierLimit: true as const }
      : {}),
    ...(sf.gapBefore === undefined ? {} : { gapBefore: sf.gapBefore }),
    live: active === undefined ? null : { runId: active.id, text: active.text },
    ...runningOn(record.turns),
    linkedRuns: {},
    interSession: sf.incoming,
    mcpTools: NO_MCP_TOOLS,
    reactions: sf.reactions,
    loadedAt,
    ...callsOf(held.calls),
  };
}

/** What the turn that runs now is on, as it began (`Transcript.running`); none while none runs. */
function runningOn(turns: readonly Turn[]): Pick<Transcript, "running"> {
  const turn = turns.findLast(({ status }) => status === "running");
  if (turn === undefined) return {};
  const { id, subscriptionId, worksOn, fast } = turn;
  return {
    running: {
      runId: id,
      ...(subscriptionId && { subscription: subscriptionId }),
      ...(worksOn !== undefined && { worksOn }),
      ...(fast !== undefined && { fast }),
    },
  };
}

/** Each record's calls as a transcript shows them: the same calls always give the same list. */
const shownCalls = new WeakMap<readonly Call[], TaskCall[]>();

/** The task's calls as its transcript carries them; none when the record holds none. */
function callsOf(calls: readonly Call[] | undefined): { calls?: TaskCall[] } {
  if (calls === undefined || calls.length === 0) return {};
  let shown = shownCalls.get(calls);
  if (shown === undefined) {
    shown = calls.map(({ taskId: _, botId: __, ...call }) => call);
    shownCalls.set(calls, shown);
  }
  return { calls: shown };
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
    mcpTools: NO_MCP_TOOLS,
    loadedAt: null,
  };
}
