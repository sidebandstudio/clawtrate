// `brief.publish`: the engine's own command, never in the scope table, that `publish_brief`
// commits for the bot its token stands for. Every source is checked here, in the commit that
// stores the brief, so nothing is stored that the record does not hold at that moment.
import { isClosedTo } from "../bots/bot.ts";
import type { Decider, Payload, StateView } from "../types.ts";
import {
  BRIEF_SECTIONS,
  NOT_A_BRIEF_RUN,
  oneLine,
  type Brief,
  type BriefAction,
  type BriefItem,
  type BriefSection,
  type BriefSource,
  type BriefSummary,
} from "./state.ts";

/** What a row gives for a source, as the tool passes it on. */
export interface GivenSource {
  kind: "task" | "message" | "request" | "file";
  id: string;
  turnId?: string;
}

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
const NOT_READ: Record<GivenSource["kind"], string> = {
  task: "This brief reads no tasks.",
  message: "This brief reads no messages: only overnight work has them.",
  request: "This brief reads no questions.",
  file: "This brief reads no files: only overnight work has them.",
};
/** One refusal for a source that is missing and one of a bot closed to the brief's bot alike. */
const NOT_HELD: Record<GivenSource["kind"], (id: string) => string> = {
  task: (id) => `No task ${id} is one this brief may read.`,
  message: (id) => `No message ${id} is one this brief may read.`,
  request: (id) => `No question ${id} is one this brief may read.`,
  file: (id) => `No file ${id} is one this brief may read.`,
};
const NOT_WAITING = (id: string) => `The question ${id} no longer waits on the person.`;

/** Which kinds a routine must read for a source of each kind. */
const READ_BY: Record<GivenSource["kind"], readonly string[]> = {
  task: ["overnight", "tasks"],
  message: ["overnight"],
  request: ["questions"],
  file: ["overnight"],
};

/** The source `given` names, checked against the record for the brief of `briefBot`, or why not. */
function sourceOf(
  state: StateView,
  briefBot: string,
  reads: ReadonlySet<string>,
  given: GivenSource,
): BriefSource | string {
  if (!READ_BY[given.kind].some((kind) => reads.has(kind))) return NOT_READ[given.kind];
  const open = (taskId: string | undefined): { taskId: string; botId: string } | undefined => {
    const task = taskId === undefined ? undefined : state.task(taskId);
    const bot = task === undefined ? undefined : state.bot(task.botId);
    if (task === undefined || bot === undefined || bot.status === "removed") return undefined;
    if (bot.id !== briefBot && isClosedTo(bot.closedTo, briefBot)) return undefined;
    return { taskId: task.id, botId: bot.id };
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
  }
}

/** A row checked: its words, its sources and what it answers, or why it is refused. */
function itemOf(
  state: StateView,
  briefBot: string,
  reads: ReadonlySet<string>,
  section: BriefSection,
  given: GivenItem,
): BriefItem | string {
  const text = oneLine(given.text);
  if (text === "") return "A row of a brief needs words.";
  if (given.sources.length === 0) return `${NO_SOURCE} “${text}” has none.`;
  const sources: BriefSource[] = [];
  for (const each of given.sources) {
    const source = sourceOf(state, briefBot, reads, each);
    if (typeof source === "string") return source;
    sources.push(source);
  }
  const answers = given.answers ?? [];
  if (answers.length > 0 && section !== "needsYou") return ANSWER_ONLY_NEEDS_YOU;
  const actions: BriefAction[] = [];
  for (const answer of answers) {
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

/** What a brief read, in words, from its summary alone. */
export function readLine(read: BriefSummary): string {
  const parts = [
    read.overnight === undefined
      ? undefined
      : `${plural(read.overnight, "task", "tasks")} with work since the last brief`,
    read.questions === undefined
      ? undefined
      : `${plural(read.questions, "question", "questions")} waiting on you`,
    read.tasks === undefined
      ? undefined
      : `${plural(read.tasks, "task", "tasks")} whose last run failed`,
  ].filter((part) => part !== undefined);
  return `Read the work of ${plural(read.bots, "bot", "bots")}: ${parts.join(", ")}.`;
}

/** How a source is named in a brief's text, by what the record holds now. */
function sourceLine(state: StateView, source: BriefSource): string {
  const quoted = (value: string) => `“${oneLine(value)}”`;
  const bot = oneLine(state.bot(source.botId)?.name ?? "A bot");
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
 * of their sources, what it read, and the sources as numbered notes at the end. An app that reads
 * no `brief` shows this.
 */
export function briefText(state: StateView, brief: Brief): string {
  const notes: string[] = [];
  const numberOf = (source: BriefSource): number => {
    const line = sourceLine(state, source);
    const at = notes.indexOf(line);
    if (at >= 0) return at + 1;
    notes.push(line);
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
  parts.push(`*${readLine(brief.read)}*`);
  if (notes.length > 0) {
    parts.push("**Sources**", notes.map((line, index) => `${index + 1}. ${line}`).join("\n"));
  }
  return parts.join("\n\n");
}

const NOTHING = { events: [], effects: [] };

export const BRIEF_DECIDERS: Record<string, Decider> = {
  /**
   * `{ botId, taskId, title, sections, read }`: the brief of the brief routine's running turn of
   * the task, stored as the bot's whole reply in that turn with its text and its `brief`. Refused
   * for any other turn, a second brief in one run, and a row or source that does not check out.
   */
  "brief.publish"(state, command, newId) {
    const { botId, taskId, title, sections, read } = command.payload as Payload & {
      botId: string;
      taskId: string;
      title: string;
      sections: Record<BriefSection, GivenItem[]>;
      read: BriefSummary;
    };
    const turn = state.runningTurn(taskId);
    if (turn === undefined) return { refused: "This task has no turn running." };
    const message = state.message(turn.messageId);
    const checkIn = message?.checkInId == null ? undefined : state.checkIn(message.checkInId);
    if (
      checkIn?.purpose !== "brief" ||
      checkIn.botId !== botId ||
      state.task(taskId)?.botId !== botId
    ) {
      return { refused: NOT_A_BRIEF_RUN };
    }
    const messages = state.messages(taskId);
    if (messages.some((each) => each.turnId === turn.id && each.brief !== undefined)) {
      return { refused: ALREADY_PUBLISHED };
    }
    const reads = new Set((checkIn.reads ?? []).map((each) => each.kind));
    const checked = {} as Record<BriefSection, BriefItem[]>;
    for (const section of BRIEF_SECTIONS) {
      checked[section] = [];
      for (const given of sections[section] ?? []) {
        const item = itemOf(state, botId, reads, section, given);
        if (typeof item === "string") return { refused: item };
        checked[section].push(item);
      }
    }
    const brief: Brief = { checkInId: checkIn.id, title: oneLine(title), sections: checked, read };
    if (brief.title === "") return { refused: "A brief needs a title." };
    const payload = {
      messageId: newId(),
      turnId: turn.id,
      text: briefText(state, brief),
      status: "whole",
      ordinal: (messages.at(-1)?.ordinal ?? 0) + 1,
      callsBefore: state.callCount(turn.id),
      brief,
    };
    return { events: [{ kind: "bot.message", taskId, payload }], effects: NOTHING.effects };
  },
};
