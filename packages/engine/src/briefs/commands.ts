// The engine's own commands for a brief, never in the scope table. `brief.hand` keeps what a brief
// routine's run is handed as its turn starts, or what `start_brief` hands any other turn with no
// routine; `brief.publish`, which `publish_brief` commits for the bot its token stands for, stores
// the brief. Every source is checked there, in the commit that stores it: one the run was handed,
// still held, and still one the brief may read.
import { isClosedTo } from "../bots/bot.ts";
import { clockTime, lineZone } from "../checkins/commands.ts";
import { BRIEF_READS, type CheckIn } from "../checkins/state.ts";
import { googleReadOnly } from "../connections/google-models.ts";
import { usableTimeZone } from "../situation.ts";
import {
  chatsOf,
  holdsService,
  notAllOwners,
  othersRead,
  routinesOf,
  usedAccount,
} from "../turns/speaker.ts";
import type { Decider, Message, Payload, StateView } from "../types.ts";
import {
  BRIEF_SECTIONS,
  endOfDay,
  MAX_BRIEF_LISTED,
  NOT_A_BRIEF_RUN,
  oneLine,
  shortIdOf,
  sourceKey,
  taskStillRead,
  type BriefHandoff,
  type Brief,
  type BriefAction,
  type BriefCount,
  type BriefItem,
  type BriefSection,
  type BriefSource,
  type BriefSummary,
  type HandedSource,
} from "./state.ts";

/** What a row gives for a source, as the tool passes it on. */
export type GivenSource = HandedSource;

/** A row as the tool passes it on. */
export interface GivenItem {
  text: string;
  sources: GivenSource[];
  answers?: { turnId: string; id: string }[];
}

export const ALREADY_PUBLISHED = "This run has already published its brief.";
export const NO_SOURCE = "Every row of a brief needs at least one source.";
const ANSWER_ONLY_NEEDS_YOU = "Only a row of needs you answers a question.";
const ANSWER_NAMES_SOURCE = "A row answers only a question it names as a source.";
const ONLY_QUESTIONS = "Only a waiting question can be answered from a brief.";
const WORDS: Record<GivenSource["kind"], string> = {
  task: "task",
  message: "message",
  request: "question",
  file: "file",
  routine: "routine",
};
const STALE_RUN = "That run is over: a brief is published only from the run it was handed to.";
/** `start_brief` in a turn that is no longer running. */
export const TURN_OVER = "That turn is over: a brief is started only in the turn running now.";

/** Map the short id a tool received back to the id in the record. */
function realOf(sources: HandedSource[]): (given: GivenSource) => GivenSource {
  const shortKey = (kind: string, id: string, turnId: string | undefined) =>
    JSON.stringify([kind, id, kind === "request" ? (turnId ?? null) : null]);
  const long = new Map(
    sources
      .filter((source) => shortIdOf(source) !== source.id)
      .map((source) => [shortKey(source.kind, shortIdOf(source), source.turnId), source]),
  );
  return (given) => {
    const was = long.get(shortKey(given.kind, given.id, given.turnId));
    return was === undefined ? given : { ...given, id: was.id };
  };
}

/** A task handed only on lists the routine reads no longer. */
const LIST_NOT_READ = (id: string) => `The task ${id} came from a list this brief no longer reads.`;
/** A source of a kind the brief reads that its run was not handed. */
const NOT_HANDED = (given: GivenSource) =>
  `The ${WORDS[given.kind]} ${given.id} was not handed to this run.`;
const NOT_READ: Record<GivenSource["kind"], string> = {
  task: "This brief reads no tasks.",
  message: "This brief reads no messages: only overnight work has them.",
  request: "This brief reads no questions.",
  file: "This brief reads no files: only overnight work has them.",
  routine: "This brief reads no routines.",
};
/** One refusal for a source that is missing and one of a bot closed to the brief's bot alike. */
const NOT_HELD: Record<GivenSource["kind"], (id: string) => string> = {
  task: (id) => `No task ${id} is one this brief may read.`,
  message: (id) => `No message ${id} is one this brief may read.`,
  request: (id) => `No question ${id} is one this brief may read.`,
  file: (id) => `No file ${id} is one this brief may read.`,
  routine: (id) => `No routine ${id} is one this brief may read.`,
};
const NOT_WAITING = (id: string) => `The question ${id} no longer waits on the person.`;
const PAUSED = (id: string) => `The routine ${id} is paused.`;
const NOT_DUE = (id: string) => `The routine ${id} is no longer due today.`;

/** Which kinds a routine must read for a source of each kind. */
const READ_BY: Record<GivenSource["kind"], readonly string[]> = {
  task: ["overnight", "tasks"],
  message: ["overnight"],
  request: ["questions"],
  file: ["overnight"],
  routine: ["routines"],
};

/**
 * How a brief is checked: its bot, what its routine reads now (every kind with no routine), and
 * what its run was handed.
 */
interface Checking {
  briefBot: string;
  reads: ReadonlySet<string>;
  handed: ReadonlyMap<string, HandedSource>;
  /** A source as given, its short id (for an id too long for a tool) mapped back to its own. */
  real(given: GivenSource): GivenSource;
  /** The run's day: a routine is due when its next run is after `from` and before `to`. */
  today: { from: number; to: number };
}

/**
 * The source `given` names, or why not: of a kind the routine still reads, one its run was handed
 * (by kind and id, and turn for a request), and still held and open to the brief's bot.
 */
function sourceOf(
  state: StateView,
  { briefBot, reads, handed, real, today }: Checking,
  shown: GivenSource,
): BriefSource | string {
  if (!Object.hasOwn(READ_BY, shown.kind)) return "Unknown brief source.";
  if (!READ_BY[shown.kind].some((kind) => reads.has(kind))) return NOT_READ[shown.kind];
  const given = real(shown);
  const was = handed.get(sourceKey(given));
  if (was === undefined) return NOT_HANDED(given);
  if (given.kind === "task" && !taskStillRead(was, reads)) return LIST_NOT_READ(given.id);
  const openBot = (botId: string): boolean => {
    const bot = state.bot(botId);
    if (bot === undefined || bot.status === "removed") return false;
    return bot.id === briefBot || !isClosedTo(bot.closedTo, briefBot);
  };
  const open = (taskId: string | undefined): { taskId: string; botId: string } | undefined => {
    const task = taskId === undefined ? undefined : state.task(taskId);
    if (task === undefined || task.archivedAt !== null || !openBot(task.botId)) return undefined;
    return { taskId: task.id, botId: task.botId };
  };
  const refused = NOT_HELD[given.kind](given.id);
  switch (given.kind) {
    case "task": {
      const at = open(given.id);
      return at === undefined ? refused : { kind: "task", ...at };
    }
    case "message": {
      const at = open(state.message(given.id)?.taskId);
      return at === undefined ? refused : { kind: "message", messageId: given.id, ...at };
    }
    case "request": {
      const request =
        given.turnId === undefined ? undefined : state.request(given.turnId, given.id);
      const at = open(request?.taskId);
      if (request === undefined || at === undefined) return refused;
      if (request.status !== "open") return NOT_WAITING(given.id);
      return { kind: "request", turnId: request.turnId, requestId: request.id, ...at };
    }
    case "file": {
      const file = state.storedFile(given.id);
      const at = file?.messageId == null ? undefined : open(file.taskId);
      return at === undefined ? refused : { kind: "file", fileId: given.id, ...at };
    }
    case "routine": {
      // Deleted (`checkIn` holds none waiting for Undo) or of a bot removed or closed since.
      const routine = state.checkIn(given.id);
      if (routine === undefined || !openBot(routine.botId)) return refused;
      if (!routine.enabled && routine.pausedReason !== null) return PAUSED(given.id);
      // Still due today: its next run, as the record holds it now, inside the run's day.
      const next = routine.enabled ? routine.nextRunAt : null;
      if (next !== null && next > today.from && next < today.to) {
        return { kind: "routine", checkInId: routine.id, botId: routine.botId, at: next };
      }
      // Or it has run at the time it was handed as due (its run kept at that slot, which only
      // comes once that time has passed), even if that left it off, as a one-time routine is:
      // cited at that time. One moved before then never ran then.
      if (was.at !== undefined && state.ranAt(routine.id, was.at)) {
        return { kind: "routine", checkInId: routine.id, botId: routine.botId, at: was.at };
      }
      return NOT_DUE(given.id);
    }
  }
}

/** A row checked: its words, its sources and what it answers, or why it is refused. */
function itemOf(
  state: StateView,
  checking: Checking,
  section: BriefSection,
  given: GivenItem,
): BriefItem | string {
  const text = oneLine(given.text);
  if (text === "") return "A row of a brief needs words.";
  if (given.sources.length === 0) return `${NO_SOURCE} “${text}” has none.`;
  const sources: BriefSource[] = [];
  for (const each of given.sources) {
    const source = sourceOf(state, checking, each);
    if (typeof source === "string") return source;
    sources.push(source);
  }
  const answers = given.answers ?? [];
  if (answers.length > 0 && section !== "needsYou") return ANSWER_ONLY_NEEDS_YOU;
  const actions: BriefAction[] = [];
  for (const shown of answers) {
    const answer = checking.real({ kind: "request", id: shown.id, turnId: shown.turnId });
    // An approval has no answer in a brief: only a question still waiting does.
    const asked = state.request(answer.turnId ?? "", answer.id);
    if (asked?.kind !== "question" || asked.status !== "open") return ONLY_QUESTIONS;
    const named = sources.find(
      (source) =>
        source.kind === "request" &&
        source.turnId === answer.turnId &&
        source.requestId === answer.id,
    );
    if (named?.kind !== "request") return ANSWER_NAMES_SOURCE;
    actions.push({
      kind: "answer",
      turnId: named.turnId,
      requestId: named.requestId,
      taskId: named.taskId,
    });
  }
  return { text, sources, ...(actions.length === 0 ? {} : { actions }) };
}

const HEADINGS: Record<BriefSection, string> = {
  needsYou: "Needs you",
  today: "Today",
  overnight: "Overnight",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 tasks", or "20 of 35 tasks" when the run was handed only some of them. */
const counted = ({ handed, total }: BriefCount, one: string, many: string) =>
  handed === total ? plural(total, one, many) : `${handed} of ${plural(total, one, many)}`;

/** "a", "a and b", "a, b and c". */
const joined = (parts: string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/**
 * What a brief read, in words, from its summary alone and never more than its run was handed:
 * "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting, 1 approval waiting,
 * 1 failed task and 2 routines due today." A part that is zero is left out; the routines, which
 * look ahead, come last, and alone they are "Read 2 routines due today."; with every part zero,
 * "Read nothing." Then the chats it was not handed (`leftOut`, `leftOutService`), if any.
 */
export function readLine(read: BriefSummary): string {
  const { leftOut = 0, leftOutService = 0 } = read;
  const left = [
    ...(leftOut === 0 ? [] : [`${plural(leftOut, "chat", "chats")} a Member wrote in`]),
    ...(leftOutService === 0
      ? []
      : [`${plural(leftOutService, "chat", "chats")} with messages from Slack or Discord`]),
  ];
  return left.length === 0
    ? wasRead(read)
    : `${wasRead(read)} Left out ${joined(left)}, as this bot changes things without asking.`;
}

function wasRead(read: BriefSummary): string {
  const part = (count: BriefCount | undefined, one: string, many: string) =>
    count === undefined || count.total === 0 ? undefined : counted(count, one, many);
  const routines = part(read.routines, "routine due today", "routines due today");
  const parts = [
    part(read.overnight, "task", "tasks"),
    part(read.questions, "question waiting", "questions waiting"),
    part(read.approvals, "approval waiting", "approvals waiting"),
    part(read.failed, "failed task", "failed tasks"),
  ].filter((each) => each !== undefined);
  if (parts.length === 0) return routines === undefined ? "Read nothing." : `Read ${routines}.`;
  const whose = read.bots === 1 ? "1 bot's" : `${read.bots} bots'`;
  const all = routines === undefined ? parts : [...parts, routines];
  return `Read ${whose} work since the last brief: ${joined(all)}.`;
}

/**
 * How a source is named in a brief's text, by what the record holds now; a routine's time in
 * `timeZone`, the brief's.
 */
function sourceLine(state: StateView, source: BriefSource, timeZone: string): string {
  const quoted = (value: string) => `“${oneLine(value)}”`;
  const bot = oneLine(state.bot(source.botId)?.name ?? "A bot");
  if (source.kind === "routine") {
    const name = quoted(state.checkIn(source.checkInId)?.name ?? "");
    return `${bot}'s routine ${name}, due ${clockTime(source.at, timeZone)}`;
  }
  const task = quoted(state.task(source.taskId)?.title ?? "");
  switch (source.kind) {
    case "task":
      return `${bot}'s task ${task}`;
    case "message":
      return `A message in ${bot}'s task ${task}`;
    case "request": {
      const request = state.request(source.turnId, source.requestId);
      return `${bot}'s question in ${task}: ${quoted(request?.prompt ?? "")}`;
    }
    case "file":
      return `The file ${quoted(state.storedFile(source.fileId)?.name ?? "")} in ${bot}'s task ${task}`;
  }
}

/**
 * A brief as a complete, readable markdown reply: its title, each section's rows with the numbers
 * of their sources, what it read, and the sources as numbered notes at the end, times in
 * `timeZone`, the brief's. An app that reads no `brief` shows this.
 */
export function briefText(state: StateView, brief: Brief, timeZone: string): string {
  // Numbered by what each source is, its kind and id (and turn, for a question), never by how it
  // reads: two tasks of one name are two notes, and one cited twice keeps its number.
  const notes: string[] = [];
  const numbers = new Map<string, number>();
  const numberOf = (source: BriefSource): number => {
    const key = JSON.stringify(
      source.kind === "request"
        ? [source.kind, source.turnId, source.requestId]
        : [
            source.kind,
            source.kind === "task"
              ? source.taskId
              : source.kind === "message"
                ? source.messageId
                : source.kind === "file"
                  ? source.fileId
                  : source.checkInId,
          ],
    );
    const known = numbers.get(key);
    if (known !== undefined) return known;
    notes.push(sourceLine(state, source, timeZone));
    numbers.set(key, notes.length);
    return notes.length;
  };
  const parts = [`# ${oneLine(brief.title)}`];
  for (const section of BRIEF_SECTIONS) {
    const items = brief.sections[section];
    if (items.length === 0 && section !== "needsYou") continue;
    const rows = items.map(
      (item) => `- ${item.text} [${[...new Set(item.sources.map(numberOf))].join(", ")}]`,
    );
    parts.push(
      `## ${HEADINGS[section]}`,
      rows.length === 0 ? "Nothing needs you." : rows.join("\n"),
    );
  }
  parts.push(readLine(brief.read));
  if (notes.length > 0) {
    parts.push("**Sources**", notes.map((line, index) => `${index + 1}. ${line}`).join("\n"));
  }
  return parts.join("\n\n");
}

/**
 * A message's words as a turn of `botId` on another machine is given them (#2531): a brief its bot
 * published keeps its own rows, but not the Sources `briefText` put last when one names another
 * bot's work.
 */
export function wordsElsewhere(message: Pick<Message, "text" | "brief">, botId: string): string {
  const { brief, text } = message;
  const at = text.lastIndexOf("\n\n**Sources**\n\n");
  const others = BRIEF_SECTIONS.some((section) =>
    brief?.sections[section].some((item) => item.sources.some((each) => each.botId !== botId)),
  );
  return others && at !== -1 ? text.slice(0, at) : text;
}

const NOTHING = { events: [], effects: [] };
const KINDS: readonly string[] = ["task", "message", "request", "file", "routine"];
const LISTS: readonly string[] = ["overnight", "tasks"];
/**
 * A run is handed at most this many sources: each overnight task with its reply and files, each
 * question, each task that needs the person and each routine.
 */
const MAX_HANDED = MAX_BRIEF_LISTED * (2 + 3) + 3 * MAX_BRIEF_LISTED;

/** `value` as a hand-off's sources, or undefined when it is not one. */
function handedOf(value: unknown): HandedSource[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_HANDED) return undefined;
  const ok = value.every((each) => {
    if (typeof each !== "object" || each === null) return false;
    const { kind, id, turnId, from, at } = each as HandedSource;
    const lists =
      from === undefined || (Array.isArray(from) && from.every((list) => LISTS.includes(list)));
    // A routine's due time, when it has one, is a finite number; no other kind has one.
    const due = at === undefined || (kind === "routine" && Number.isFinite(at));
    return (
      KINDS.includes(kind) &&
      typeof id === "string" &&
      (kind !== "request" || typeof turnId === "string") &&
      lists &&
      due
    );
  });
  return ok ? (value as HandedSource[]) : undefined;
}

/** The brief routine whose run the turn is now, of the task's bot, or undefined. */
function runOf(state: StateView, turnId: string, botId?: string) {
  const turn = state.turn(turnId);
  if (turn?.status !== "running") return undefined;
  const message = state.message(turn.messageId);
  const checkIn = message?.checkInId == null ? undefined : state.checkIn(message.checkInId);
  const task = state.task(turn.taskId);
  if (checkIn?.purpose !== "brief" || task === undefined || checkIn.botId !== task.botId) {
    return undefined;
  }
  if (botId !== undefined && botId !== task.botId) return undefined;
  return { turn, checkIn };
}

export const BRIEF_DECIDERS: Record<string, Decider> = {
  /**
   * `{ turnId, checkInId, sources, read }`, the ids the run is handed and the counts, kept for that
   * turn: the runner's, as a brief routine's run starts; or `start_brief`'s, `checkInId` null with
   * `botId` and `timeZone`, for a running turn of that bot's own task with no routine behind its
   * brief. The first one a turn is handed stays. One that used the owner's connected accounts is
   * handed no list made from a chat with words from Slack or Discord, or with a team someone else's
   * (`tools/turn-reads.ts`): a routine's run made a brief's since it began, which a restart starts
   * again.
   */
  "brief.hand"(state, command) {
    const { turnId, checkInId, read, botId, timeZone } = command.payload;
    if (typeof turnId !== "string" || state.briefHandoff(turnId) !== undefined) return NOTHING;
    const sources = handedOf(command.payload.sources);
    let taskId: string;
    if (checkInId === null) {
      const turn = state.turn(turnId);
      const task = turn === undefined ? undefined : state.task(turn.taskId);
      if (turn?.status !== "running" || task === undefined || task.botId !== botId) {
        return { refused: TURN_OVER };
      }
      if (typeof timeZone !== "string" || usableTimeZone(timeZone) !== timeZone) {
        return { refused: "Bad hand-off." };
      }
      taskId = task.id;
    } else {
      const run = runOf(state, turnId);
      if (run === undefined || run.checkIn.id !== checkInId) return { refused: NOT_A_BRIEF_RUN };
      taskId = run.turn.taskId;
    }
    if (sources === undefined || typeof read !== "object" || read === null) {
      return { refused: "Bad hand-off." };
    }
    const chats = chatsOf(state, sources).filter((id) => id !== taskId);
    const given = { chats, routines: routinesOf(sources) };
    const service = chats.some((id) => holdsService(state, id));
    const others = othersRead(state, chats);
    if ((service || others !== undefined) && usedAccount(state, turnId)) return NOTHING;
    const googleFrom = googleReadOnly(state, [...chats, ...given.routines]);
    const payload = {
      turnId,
      checkInId,
      ...(checkInId === null ? { timeZone } : {}),
      ...(googleFrom.length > 0 && { googleFrom }),
      sources,
      read,
      ...(service && { readService: true }),
      ...((others !== undefined || notAllOwners(state, given)) && { readUnproven: others ?? true }),
    };
    return { events: [{ kind: "brief.handed", taskId, payload }], effects: [] };
  },

  /**
   * `{ botId, taskId, title, sections }`: the brief of the task's running turn, a brief routine's
   * run or a turn handed a brief with no routine (`start_brief`), stored as the bot's whole reply
   * in that turn with its text and its `brief`, its read summary the turn's hand-off's. Refused
   * for a turn handed no brief, a second brief in one run, and a row or source that does not check
   * out.
   */
  "brief.publish"(state, command, newId) {
    const { botId, taskId, turnId, title, sections } = command.payload as Payload & {
      botId: string;
      taskId: string;
      turnId: string;
      title: string;
      sections: Record<BriefSection, GivenItem[]>;
    };
    const turn = state.runningTurn(taskId);
    if (turn === undefined) return { refused: "This task has no turn running." };
    // Held to the run the call was made in: one that has ended publishes nothing, even while a
    // later run of the same routine goes on in the task.
    if (turnId !== turn.id) return { refused: STALE_RUN };
    // Only a turn handed a brief publishes: a routine's, still its routine's run, never one an
    // edit since made a brief's; one with no routine, of the bot's own task.
    const handoff: BriefHandoff | undefined = state.briefHandoff(turn.id);
    if (handoff === undefined) return { refused: NOT_A_BRIEF_RUN };
    let checkIn: CheckIn | undefined;
    if (handoff.checkInId === null) {
      if (state.task(taskId)?.botId !== botId) return { refused: NOT_A_BRIEF_RUN };
    } else {
      const run = runOf(state, turn.id, botId);
      if (run === undefined || run.checkIn.id !== handoff.checkInId) {
        return { refused: NOT_A_BRIEF_RUN };
      }
      checkIn = run.checkIn;
    }
    const messages = state.messages(taskId);
    if (messages.some((each) => each.turnId === turn.id && each.brief !== undefined)) {
      return { refused: ALREADY_PUBLISHED };
    }
    // What the routine reads now narrows what the run was handed; it never widens it. With no
    // routine, every kind, its day in the zone its hand-off keeps.
    const timeZone =
      checkIn === undefined ? (handoff.timeZone ?? "UTC") : lineZone(checkIn.schedule);
    const from = turn.startedAt ?? command.at;
    const checking: Checking = {
      briefBot: botId,
      reads: new Set(
        checkIn === undefined ? BRIEF_READS : (checkIn.reads ?? []).map((each) => each.kind),
      ),
      handed: new Map(handoff.sources.map((source) => [sourceKey(source), source])),
      real: realOf(handoff.sources),
      today: { from, to: endOfDay(from, timeZone) },
    };
    const checked = {} as Record<BriefSection, BriefItem[]>;
    for (const section of BRIEF_SECTIONS) {
      checked[section] = [];
      for (const given of sections[section] ?? []) {
        const item = itemOf(state, checking, section, given);
        if (typeof item === "string") return { refused: item };
        checked[section].push(item);
      }
    }
    const brief: Brief = {
      checkInId: checkIn?.id ?? null,
      title: oneLine(title),
      sections: checked,
      read: handoff.read,
    };
    if (brief.title === "") return { refused: "A brief needs a title." };
    const payload = {
      messageId: newId(),
      turnId: turn.id,
      text: briefText(state, brief, timeZone),
      status: "whole",
      ordinal: (messages.at(-1)?.ordinal ?? 0) + 1,
      callsBefore: state.callCount(turn.id),
      brief,
    };
    return { events: [{ kind: "bot.message", taskId, payload }], effects: [] };
  },
};
