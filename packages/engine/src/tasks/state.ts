import type { DatabaseSync } from "node:sqlite";
import { commandTitle, jsonTextLength, MAX_BOT_TOOL_CHARS, pastFolder } from "@clawtrate/core";
import { cutMiddle, shortAddress, webAddress } from "@clawtrate/core/web-address";
import { leaveTaskApps, unsavedOf } from "../apps/apps.ts";
import { forgetGoogleReadIn } from "../connections/google-models.ts";
import type { BotAgent } from "../bots/bot.ts";
import { cancelTaskEffects } from "../effects.ts";
import { fold, holdsWords, wordsIn } from "../fold.ts";
import { FOLLOW_MAX_EVENTS, headSequence, orderOf, page, pageBelow } from "../log.ts";
import { broughtMarks, keptWriter } from "../moved-writer.ts";
import { stmt } from "../statements.ts";
import type {
  Payload,
  Projector,
  Reader,
  ShellTask,
  StoredEvent,
  Task,
  WorkItem,
} from "../types.ts";
import {
  ANSWER_TOO_LARGE,
  ASKING_CALL_MAX_CHARS,
  ASKING_MAX_PATHS,
  ASKING_PROMPT_MAX_CHARS,
  OPEN_REQUESTS_MAX,
  type RequestAction,
  SETTING_CARD,
  type ShellAsking,
  type ShellBot,
  type ShellOpenRequest,
  type ShellRoutine,
  type ShellRoutineRun,
} from "../wire/frames.ts";
import { keepDeletedRuns } from "../turns/run-limit.ts";
import { readMadeOn } from "../turns/made-on.ts";
import { TASK_ONLY } from "../turns/task-result.ts";
import { titlePerson } from "../turns/speaker.ts";
import { onAnother } from "../turns/runs-on.ts";
import { HIDDEN_QUESTION, STILL_ASKS } from "../turns/still-asks.ts";
import { beganOn, dropHeldIn, GIVEN_UP, ITEMS, sendsFor, toItem, toldOf } from "../turns/state.ts";
import { questionStart } from "../question-words.ts";
import { cutAtWord, graphemes, waitingToSettle } from "./commands.ts";
import { dismissSuggestions, firstSuggestions } from "./first-suggestions.ts";
import { markAs, markRead } from "./marks.ts";
import { isPageTooLarge, SIZED } from "./page-size.ts";
import { LAST_ROWS, LAST_SAID, LAST_SHOWN, LAST_SHOWN_AT, TIMES_ITS_TASK } from "./shown.ts";
import { drawnWords, LONG_RUN } from "./words.ts";

/** Length of a message excerpt. A missed run has a complete plain preview. */
export const PREVIEW_MAX_CHARS = 120;
/** A search hit's excerpt: this many characters of the message, the match among them. */
export const EXCERPT_CHARS = 120;
/**
 * One read of a search parses the Markdown of at most this many characters of the messages it
 * found, newest first, for their excerpts' plain words, and of no message longer than
 * `EXCERPT_MESSAGE_CHARS`: the parse holds the engine, and one long message can take it seconds.
 * Any other excerpt is cut from the message as written.
 */
export const EXCERPT_READ_CHARS = 256 * 1024;
export const EXCERPT_MESSAGE_CHARS = 32 * 1024;
/** A page of a read is at most this long, and this long when the reader names none. */
export const MAX_PAGE = 200;
export const DEFAULT_PAGE = 50;
/** One search reads at most this many messages, newest first; its answer says when it stopped. */
export const SEARCH_SCAN_ROWS = 2000;
/**
 * `task.item` answers an item's detail of at most this many bytes, as JSON writes it; a longer
 * one is cut to it, between whole characters, and the answer says so.
 */
export const ITEM_DETAIL_MAX_BYTES = 1024 * 1024;

type Row = Record<string, unknown>;

export const toTask = (row: Row): Task => ({
  id: String(row.id),
  botId: String(row.bot_id),
  title: String(row.title),
  status: String(row.status),
  waitingFor: row.waiting_for === null ? null : String(row.waiting_for),
  agentSessionId: row.agent_session_id === null ? null : String(row.agent_session_id),
  agentSubscription:
    row.agent_subscription == null ? null : readMadeOn(String(row.agent_subscription)).subscription,
  titleSource: row.title_source === null ? null : String(row.title_source),
  pinned: row.pinned === 1,
  unread: row.unread === 1,
  ...(row.unread === 1 && row.marked_unread_at != null
    ? { markedUnreadAt: Number(row.marked_unread_at) }
    : {}),
  archivedAt: row.archived_at === null ? null : Number(row.archived_at),
  startedBy:
    row.started_by_bot == null
      ? null
      : {
          botId: String(row.started_by_bot),
          taskId: String(row.started_by_task),
          depth: Number(row.chain_depth),
        },
  isMain: row.main === 1,
  model: row.model == null ? null : String(row.model),
  effort: row.effort == null ? null : String(row.effort),
  fast: row.fast == null ? null : row.fast === 1,
  fastUnavailable: row.fast_unavailable === 1,
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
  lastSequence: Number(row.last_sequence),
});

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The names of the files a message carries or hands over, as SQL on the messages row `row`. */
const fileNames = (row: string): string =>
  `COALESCE((SELECT group_concat(json_extract(value, '$.name'), ', ')
     FROM json_each(COALESCE(${row}.files_json, '[]'))), '') || ' ' ||
     COALESCE(json_extract(${row}.file_json, '$.name'), '')`;

/**
 * A message's words, then the names of the files it carries or hands over, as SQL on the messages
 * row `row`: what a task's preview shows and a search reads, so a message of files alone has both.
 */
const shown = (row: string): string => `trim(CASE
  WHEN ${row}.files_json IS NULL AND ${row}.file_json IS NULL THEN ${row}.text
  ELSE ${row}.text || ' ' || ${fileNames(row)} END)`;

/**
 * The brief of a task its own bot started, as SQL on the joined messages and tasks rows: the task's
 * first message, in the person's place but sent by no person, routine or other bot. A person's own
 * message there stays theirs, also once the brief is removed and theirs is the first.
 */
const BRIEF = `(tasks.started_by_bot = tasks.bot_id AND messages.role = 'person'
  AND messages.check_in_id IS NULL AND messages.from_bot IS NULL AND messages.by_client = 0
  AND messages.ordinal = (SELECT MIN(first.ordinal) FROM messages AS first
    WHERE first.task_id = messages.task_id))`;

/** Only a message this small gets a second comparison. File names always match as written. */
const PHRASE_BYTES = 64 * 1024;
const SEARCHED = `messages.id, messages.task_id, messages.role, messages.created_at,
    messages.check_in_id, messages.from_bot, messages.via, messages.source, messages.line_json,
    tasks.bot_id, tasks.title, tasks.archived_at,
    ${BRIEF} AS brief,
    CASE WHEN ?3 = 1 THEN CASE
        WHEN holds_words(${shown("messages")}, ?1) THEN ${shown("messages")}
        WHEN octet_length(messages.text) <= ${PHRASE_BYTES}
          AND holds_plain(messages.text, ?1) THEN '' END
      WHEN instr(fold(${shown("messages")}), ?1) > 0 THEN ${shown("messages")}
      WHEN octet_length(messages.text) <= ${PHRASE_BYTES}
        AND matches_phrase(messages.text, ?2, ?1) THEN '' END AS hit`;
const SEARCHED_PAGE = `WHERE messages.role <> 'system' AND (? IS NULL OR tasks.bot_id = ?)
    AND (messages.created_at, messages.id) < (?, ?)
  ORDER BY messages.created_at DESC, messages.id DESC LIMIT ?`;

/**
 * One page of a search, the newest messages first, read by `messages_by_time` and no other way. It
 * starts at its cursor there: a cursor that may be null would walk past every page before.
 */
const SEARCH_PAGE = `SELECT ${SEARCHED}
  FROM messages INDEXED BY messages_by_time JOIN tasks ON tasks.id = messages.task_id
  ${SEARCHED_PAGE}`;

/**
 * The same page of one bot's search, read from its own tasks: their messages are put in order, then
 * the text of that page alone is read. By time, a bot with few messages costs a walk past everyone's.
 */
const BOT_SEARCH_PAGE = `SELECT ${SEARCHED}
  FROM (SELECT messages.rowid AS place
    FROM tasks CROSS JOIN messages ON messages.task_id = tasks.id ${SEARCHED_PAGE}) AS page
  CROSS JOIN messages ON messages.rowid = page.place JOIN tasks ON tasks.id = messages.task_id
  ORDER BY messages.created_at DESC, messages.id DESC`;

/** The most messages of a bot whose search starts from its own; with more, by time is sooner. */
const BOT_SEARCH_MESSAGES = 20_000;

/** How a page of the search of `botId`, or of every bot, is read. */
export function searchPage(db: DatabaseSync, botId: string | null): string {
  if (botId === null) return SEARCH_PAGE;
  const { count } = db
    .prepare(
      `SELECT COUNT(*) AS count FROM (SELECT 1 FROM tasks
         CROSS JOIN messages ON messages.task_id = tasks.id WHERE tasks.bot_id = ? LIMIT ?)`,
    )
    .get(botId, BOT_SEARCH_MESSAGES + 1)!;
  return Number(count) > BOT_SEARCH_MESSAGES ? SEARCH_PAGE : BOT_SEARCH_PAGE;
}

/** Claude Code's tool that opens a web page: its request says the tool, then the address. */
const WEB_PAGE_TOOL = "WebFetch";

/**
 * One line of an agent's words, cut at a word: what an `asking` or a chat's preview carries of them.
 * The shell asks it of every open chat, so a long text is made one line only as far as that takes.
 */
export function cutLine(text: unknown, max: number): string {
  const whole = String(text);
  for (let read = Math.max(max, 1) * 4; read < whole.length; read *= 4) {
    const line = oneLine(whole.slice(0, read));
    // One more character than is looked at: the last here may be half of one.
    if (graphemes(line, max + 2).length > max + 1) return cutAtWord(line, max);
  }
  return cutAtWord(oneLine(whole), max);
}

/** The engine's own question: what is asked on one line, and on the next what a yes does. */
function ownersQuestion(prompt: string): string {
  const [question, ...rest] = prompt.split("\n");
  const allows = cutLine(rest.join(" "), ASKING_PROMPT_MAX_CHARS / 2);
  if (allows === "") return cutLine(question, ASKING_PROMPT_MAX_CHARS);
  return `${cutLine(question, ASKING_PROMPT_MAX_CHARS - allows.length - 1)}\n${allows}`;
}

/** Whether a card is the engine's own, with what a yes does under what is asked. */
const asksInLines = (
  id: string,
  kept: { ownerOnly?: true; byOwner?: true } | undefined,
  prompt: string,
): boolean =>
  kept?.byOwner === true ||
  ((kept?.ownerOnly === true || id.startsWith(SETTING_CARD)) && prompt.includes("\n"));

/**
 * A request's words, cut. The address in a request to open a web page keeps its site and its end:
 * its middle is cut, unless its site alone leaves no room for that. A command starts at what it
 * does, not at the folder it goes to first.
 */
function askedPrompt(prompt: string, action: RequestAction | undefined): string {
  const name = `${WEB_PAGE_TOOL}: `;
  const address =
    action?.tool === WEB_PAGE_TOOL && action.server === undefined && prompt.startsWith(name)
      ? webAddress(prompt.slice(name.length))
      : null;
  if (address !== null) {
    const line = oneLine(name + shortAddress(address, ASKING_PROMPT_MAX_CHARS - name.length));
    if (line.length <= ASKING_PROMPT_MAX_CHARS) return line;
  }
  const command = action?.command;
  const asks =
    command && prompt.endsWith(command)
      ? prompt.slice(0, -command.length) + pastFolder(command)
      : prompt;
  return cutLine(asks, ASKING_PROMPT_MAX_CHARS);
}

/** What an approval asks to do, as the list carries it: each part cut, and many files as none. */
function askedAction(action: RequestAction | undefined): RequestAction | undefined {
  // Kept there with no action: the whole text an engine tool's card cuts, `ownerOnly`,
  // `byOwner` and `stopAsking`. A draft's words are for its card alone.
  if (action?.kind === undefined || action.draft !== undefined) return undefined;
  // A partial name can point to a different tool. Leave both names to the card if either won't fit.
  const { tool, server } = action;
  const named =
    tool !== undefined &&
    jsonTextLength(tool) <= MAX_BOT_TOOL_CHARS &&
    (server === undefined || jsonTextLength(server) <= MAX_BOT_TOOL_CHARS);
  const paths = action.paths ?? [];
  return {
    kind: action.kind,
    ...(action.computer === undefined ? {} : { computer: action.computer }),
    ...(action.macLevel === undefined ? {} : { macLevel: action.macLevel }),
    ...(action.macControl === undefined ? {} : { macControl: action.macControl }),
    ...(action.macBlocked === undefined ? {} : { macBlocked: action.macBlocked }),
    ...(action.command === undefined
      ? {}
      : { command: cutLine(action.command, ASKING_CALL_MAX_CHARS) }),
    ...(paths.length === 0 || paths.length > ASKING_MAX_PATHS
      ? {}
      : { paths: paths.map((path) => cutLine(path, ASKING_CALL_MAX_CHARS)) }),
    ...(named && { tool }),
    ...(named && server !== undefined && { server }),
    ...(action.place === undefined
      ? {}
      : {
          place: {
            ...(action.place.search && { search: true as const }),
            name: cutMiddle(action.place.name, ASKING_CALL_MAX_CHARS),
            folder: cutMiddle(action.place.folder, ASKING_CALL_MAX_CHARS),
          },
        }),
    ...(action.exact === undefined ? {} : { exact: action.exact }),
  };
}

/** The task states in which a task may have open requests, as `refreshTask` sets them. */
const AT_WORK = ["waiting", "running", "queued"];

const ONLY_CHANGED = "AND tasks.id IN (SELECT value FROM json_each(?))";

/**
 * Each waiting task's open request, the one it waits on: as `refreshTask` picks it, the first of
 * its running turn, else its first. And each task at work with every request of it still open. One
 * that takes no answer any more is in neither (`STILL_ASKS`), unless its task still waits on it
 * alone: an engine from before that rule marked it so, until the chat's next change.
 */
function openRequests(
  db: DatabaseSync,
  ids: string[],
): {
  asks: Map<string, ShellAsking>;
  open: Map<string, ShellOpenRequest[]>;
  hidden: Set<string>;
  approvals: Set<string>;
} {
  const picked = new Map<string, { row: Row; running: boolean; asks: boolean }>();
  const open = new Map<string, ShellOpenRequest[]>();
  const hidden = new Set<string>();
  const approvals = new Set<string>();
  // Each change refreshes the shell. Start with the tasks at work so looking for open requests
  // never scans the full history of answered requests in row order.
  const rows = stmt(
    db,
    `SELECT requests.id, requests.turn_id, requests.task_id, requests.kind, requests.prompt,
         requests.action_json, requests.created_at, turns.status AS turn_status,
         tasks.status AS task_status, ${STILL_ASKS} AS asks, ${HIDDEN_QUESTION} AS hidden
       FROM tasks
         CROSS JOIN requests ON requests.task_id = tasks.id AND requests.status = 'open'
         JOIN turns ON turns.id = requests.turn_id
       WHERE tasks.status IN (${AT_WORK.map(() => "?").join(", ")}) AND tasks.archived_at IS NULL
         ${ids.length ? ONLY_CHANGED : ""}
       ORDER BY requests.rowid`,
  ).all(...AT_WORK, ...ids);
  for (const row of rows) {
    const taskId = String(row.task_id);
    const asks = row.asks === 1;
    const list = open.get(taskId) ?? [];
    if (asks) list.push({ requestId: String(row.id), turnId: String(row.turn_id) });
    open.set(taskId, list);
    if (row.task_status !== "waiting") continue;
    const running = row.turn_status === "running";
    // The first question can be ordinary even when a later one ends with the run.
    if (running && row.hidden === 1) hidden.add(taskId);
    if (running && row.kind === "approval") approvals.add(taskId);
    const held = picked.get(taskId);
    if (held === undefined || (running && !held.running) || (asks && !held.asks))
      picked.set(taskId, { row, running, asks });
  }
  const asks = new Map<string, ShellAsking>();
  for (const [taskId, { row, running }] of picked) asks.set(taskId, askingOf(row, running));
  return { asks, open, hidden, approvals };
}

/**
 * Whether a turn only handed its work on to a task it started, as SQL on the handoffs row: the
 * start that ended it (`delegation`).
 */
const HANDED_ON = `handoffs.tool = 'start_task' AND handoffs.reply_back IN (1, ${TASK_ONLY})
  AND handoffs.turn_id IS NOT NULL`;

/**
 * How the last run of a task with these open requests ended (`ShellTask.lastRun`). One the time limit
 * stopped is `failed` there, as nobody asked for that; one a person stopped leaves none.
 */
function lastRunOf(
  db: DatabaseSync,
  taskId: string,
  open: readonly ShellOpenRequest[],
): Pick<ShellTask, "lastRun" | "cutOff" | "endedAs"> | undefined {
  if (open.length === 0) return undefined;
  const last = stmt(
    db,
    `SELECT turns.id, turns.status, turns.stop_reason, turns.failure_kind,
       EXISTS (SELECT 1 FROM handoffs
         WHERE handoffs.source_turn_id = turns.id AND ${HANDED_ON}) AS handed_on FROM turns
       JOIN messages ON messages.id = turns.message_id AND messages.source IS NULL
     WHERE turns.task_id = ? AND turns.status IN ('finished', 'failed', 'stopped')
     ORDER BY turns.rowid DESC LIMIT 1`,
  ).get(taskId);
  const limited = last?.status === "stopped" && last.stop_reason === "limit";
  if (last === undefined || (last.status === "stopped" && !limited)) return undefined;
  const turnId = String(last.id);
  const status = last.status === "failed" || limited ? "failed" : "finished";
  const asks = open.some((each) => each.turnId === turnId);
  return {
    lastRun: { turnId, status, ...(asks && { asks }) },
    ...(last.failure_kind === "machine-away" && { cutOff: true }),
    ...(limited && { endedAs: "time-limit" }),
    ...(status === "finished" && last.handed_on === 1 && { endedAs: "handed-on" }),
  };
}

/** An open request as the list carries it, from its row; `running` while its turn still is. */
function askingOf(row: Row, running: boolean): ShellAsking {
  const kept =
    row.action_json == null
      ? undefined
      : (JSON.parse(String(row.action_json)) as RequestAction & {
          ownerOnly?: true;
          byOwner?: true;
          stopAsking?: string;
        });
  const action = askedAction(kept);
  const approval = row.kind === "approval";
  const prompt = String(row.prompt);
  const title =
    approval && action?.kind === "command" && kept?.command
      ? commandTitle(kept.command, kept)?.asks
      : undefined;
  return {
    requestId: String(row.id),
    turnId: String(row.turn_id),
    kind: approval ? "approval" : "question",
    // A question's words, taken before the cut: cut inside a link, its Markdown shows the address.
    prompt: asksInLines(String(row.id), kept, prompt)
      ? ownersQuestion(prompt)
      : approval
        ? askedPrompt(prompt, action && kept)
        : cutLine(questionStart(prompt), ASKING_PROMPT_MAX_CHARS),
    ...(!approval && { inWords: true }),
    createdAt: Number(row.created_at),
    ...(action === undefined ? {} : { action }),
    ...(kept?.ownerOnly === true && { ownerOnly: true }),
    ...(kept?.byOwner === true && { byOwner: true }),
    ...(running && { live: true }),
    ...(running && row.hidden === 1 && { endsWithRun: true }),
    ...(kept?.stopAsking !== undefined && { stopAsking: true }),
    ...(title !== undefined && { title }),
  };
}

/** The first open request of the task that `takes` says yes to, its running turn's before others'. */
export function askingFrom(
  db: DatabaseSync,
  taskId: string,
  takes: (turnId: string, requestId: string) => boolean,
): ShellAsking | undefined {
  const rows = db
    .prepare(
      `SELECT requests.*, turns.status = 'running' AS running, ${HIDDEN_QUESTION} AS hidden
       FROM requests JOIN turns ON turns.id = requests.turn_id
       WHERE requests.task_id = ? AND requests.status = 'open' AND ${STILL_ASKS}
       ORDER BY running DESC, requests.rowid`,
    )
    .all(taskId);
  const row = rows.find((each) => takes(String(each.turn_id), String(each.id)));
  return row && askingOf(row, row.running === 1);
}

/**
 * How far back a task's messages are read for one that is no routine's run's. A task a routine has
 * run in for a year holds thousands, and each change reads them again.
 */
export const ACTIVITY_SCAN_ROWS = 400;

/** The first message of the task `tasks`, as SQL joined to it: a run's own names its routine. */
const FIRST = `CROSS JOIN messages AS first ON first.task_id = tasks.id
  AND first.ordinal = (SELECT MIN(ordinal) FROM messages WHERE task_id = tasks.id)`;

/**
 * Each task a routine's run made, with that routine, told by the message the task began with: it
 * stays when the routine and its runs are deleted. A task the routine keeps its runs in is left
 * out: the one it names, and any with a second run in it.
 */
function routineTasks(db: DatabaseSync, ids: string[]): Map<string, ShellRoutine> {
  const rows = stmt(
    db,
    `SELECT tasks.id, first.check_in_id, first.created_at, check_ins.name, tasks.title,
         check_ins.id IS NULL OR check_ins.removed_at IS NOT NULL AS deleted
       FROM tasks ${FIRST}
         LEFT JOIN check_ins ON check_ins.id = first.check_in_id
       WHERE tasks.archived_at IS NULL AND first.check_in_id IS NOT NULL
         ${ids.length ? ONLY_CHANGED : ""}
         AND NOT (check_ins.target IS 'one-task' AND check_ins.task_id IS tasks.id)
         AND NOT EXISTS (SELECT 1 FROM messages AS later WHERE later.task_id = tasks.id
           AND later.ordinal > first.ordinal AND later.role = 'person'
           AND later.check_in_id IS NOT NULL)`,
  ).all(...ids);
  return new Map(
    rows.map((row) => [
      String(row.id),
      {
        id: String(row.check_in_id),
        name: String(row.name ?? row.title),
        at: Number(row.created_at),
        ...(row.deleted === 1 && { deleted: true as const }),
      },
    ]),
  );
}

/**
 * When the task's newest message came that is no routine's run's, as SQL on the tasks row. Past
 * `ACTIVITY_SCAN_ROWS`, when the task was made; null for one a routine made that holds no other.
 */
const ACTIVITY_AT = `COALESCE(
  (SELECT MAX(created_at) FROM (SELECT recent.created_at FROM (
      SELECT created_at, check_in_id, turn_id, ordinal FROM messages
      WHERE task_id = tasks.id AND ${TIMES_ITS_TASK}
      ORDER BY ordinal DESC LIMIT ${ACTIVITY_SCAN_ROWS}) AS recent
    WHERE recent.check_in_id IS NULL AND NOT EXISTS (SELECT 1 FROM turns
      JOIN messages AS asked ON asked.id = turns.message_id
      WHERE turns.id = recent.turn_id AND asked.check_in_id IS NOT NULL)
    ORDER BY recent.ordinal DESC LIMIT ${LAST_ROWS})),
  CASE WHEN (SELECT check_in_id FROM messages WHERE task_id = tasks.id
    ORDER BY ordinal LIMIT 1) IS NULL THEN tasks.created_at END)`;

/**
 * Whether a turn finished, was handed a routine's brief and stored none, as SQL on the turns row.
 */
export const noBriefSql = `(turns.status = 'finished' AND EXISTS (
    SELECT 1 FROM brief_handoffs WHERE turn_id = turns.id AND check_in_id IS NOT NULL
  ) AND NOT EXISTS (
    SELECT 1 FROM messages
    WHERE task_id = turns.task_id AND turn_id = turns.id AND brief_json IS NOT NULL
  ))`;

/**
 * How each routine's last run went, by the chat it ended in, for the chats someone hasn't read: a
 * notification counts no other. Read from the routines, so the many chats their runs made cost
 * nothing. Runs that were skipped or missed have no turn. After the run's own turn, only one that
 * tries it again or one the person began counts: with theirs, they were there.
 */
function routineRuns(db: DatabaseSync): Map<string, ShellRoutineRun> {
  const rows = stmt(
    db,
    `SELECT runs.task_id, runs.check_in_id, routines.purpose, ended.ended_at, ended.status
     FROM check_ins AS routines
       JOIN check_in_runs AS runs ON runs.rowid = (SELECT each.rowid FROM check_in_runs AS each
           JOIN turns ON turns.id = each.turn_id AND turns.ended_at IS NOT NULL
         WHERE each.check_in_id = routines.id ORDER BY each.rowid DESC LIMIT 1)
       JOIN tasks ON tasks.id = runs.task_id AND tasks.archived_at IS NULL
         AND (tasks.unread = 1 OR tasks.id IN (SELECT task_id FROM unread_chats))
       JOIN turns AS ran ON ran.id = runs.turn_id
       JOIN turns AS ended ON ended.rowid = (SELECT turns.rowid FROM turns
           JOIN messages AS asked ON asked.id = turns.message_id
         WHERE turns.task_id = tasks.id AND turns.rowid >= ran.rowid AND turns.ended_at IS NOT NULL
           AND (turns.message_id = ran.message_id OR (asked.role = 'person'
             AND asked.check_in_id IS NULL AND asked.from_bot IS NULL))
         ORDER BY turns.rowid DESC LIMIT 1)
     WHERE ended.message_id = ran.message_id
       AND (ended.status IN ('finished', 'failed') OR ended.stop_reason = 'limit')
       AND ended.failure_kind IS NOT 'machine-away'
     ORDER BY ended.ended_at`,
  ).all();
  return new Map(
    rows.map((row) => [
      String(row.task_id),
      {
        id: String(row.check_in_id),
        endedAt: Number(row.ended_at),
        ...(row.status !== "finished" && { failed: true as const }),
        ...(row.purpose === "brief" && { brief: true as const }),
      },
    ]),
  );
}

// Only these projectors change just their own task. A new event, a gap in the log or a
// write from another connection costs a full read. Team chats and each viewer's rights
// and marks are applied afterwards, never kept here.
const LOCAL_CHANGES = new Set([
  "task.created",
  "task.titled",
  "task.pinned",
  "task.marked",
  "task.archived",
  "task.restored",
  "task.model.set",
  "task.demoted",
  "message.sent",
  "message.steered",
  "message.handed",
  "message.progress",
  "bot.message",
  "turn.began",
  "turn.handed",
  "turn.stopping",
  "turn.ended",
  "item.changed",
  "item.files",
  "agent.session",
  "request.changed",
  "request.answered",
  "request.closed",
  "request.skipped",
  "file.put",
  "file.sent",
  "file.dropped",
  "files.kept",
]);

interface ListedTask {
  task: ShellTask;
  place: number;
}

export interface ShellTaskList {
  previous?: {
    sequence: number;
    version: number;
    computer: boolean;
    rows: ListedTask[];
  };
}

function changedTasks(
  db: DatabaseSync,
  before: ShellTaskList["previous"],
  sequence: number,
  version: number,
  computer: boolean,
) {
  if (!before || before.version !== version || before.computer !== computer) return undefined;
  const count = sequence - before.sequence;
  if (count <= 0 || count > FOLLOW_MAX_EVENTS) return undefined;
  const events = stmt(db, "SELECT kind, task_id FROM events WHERE sequence > ?").all(
    before.sequence,
  );
  if (
    events.length !== count ||
    events.some((row) => row.task_id === null || !LOCAL_CHANGES.has(String(row.kind)))
  )
    return undefined;
  return { rows: before.rows, ids: new Set(events.map((row) => String(row.task_id))) };
}

/**
 * The tasks not archived, pinned first, then by their last message (or creation), newest first.
 * `computer` says that the engine has a Mac to use, which a yes given in a task is for.
 */
export function shellTasks(db: DatabaseSync, computer = false, list?: ShellTaskList): ShellTask[] {
  const sequence = list ? headSequence(db) : 0;
  const version = list ? Number(stmt(db, "PRAGMA data_version").get()!.data_version) : 0;
  const changed = changedTasks(db, list?.previous, sequence, version, computer);
  const suggestions = firstSuggestions(db);
  const runs = routineRuns(db);
  // A message can dismiss suggestions in another chat. A routine finishing in a new
  // chat takes the last run off the previous one.
  if (changed) {
    for (const { task } of changed.rows) {
      const offer = suggestions?.taskId === task.id ? suggestions.messageId : undefined;
      const run = runs.get(task.id);
      if (
        offer !== task.suggestionsAfter ||
        (run !== task.routineRun && JSON.stringify(run) !== JSON.stringify(task.routineRun))
      )
        changed.ids.add(task.id);
    }
  }
  const ids = changed ? [JSON.stringify([...changed.ids])] : [];
  const { asks, open, hidden, approvals } = openRequests(db, ids);
  const routines = routineTasks(db, ids);
  const next: ListedTask[] = stmt(
    db,
    `SELECT tasks.*, tasks.rowid AS place, ${LAST_SHOWN_AT} AS last_message_at, last.status AS last_status,
         ${shown("said")} AS last_said,
         CASE WHEN said.role = 'system' THEN said.check_in_id END AS missed_id,
         CASE WHEN json_extract(said.missed_run_json, '$.kind') = 'routine-missed'
           THEN said.missed_run_json END AS missed_run_json,
         CASE WHEN tasks.status = 'failed' THEN (
           SELECT turns.failure_kind FROM turns
             JOIN messages ON messages.id = turns.message_id AND messages.source IS NULL
           WHERE turns.task_id = tasks.id AND turns.status IN ('finished', 'failed', 'stopped')
           ORDER BY turns.rowid DESC LIMIT 1) END AS last_failure,
         CASE tasks.status
           WHEN 'stopped' THEN (SELECT IIF(turns.stop_reason = 'limit', 'time-limit', NULL)
             FROM turns WHERE turns.task_id = tasks.id AND turns.status = 'stopped'
             ORDER BY turns.rowid DESC LIMIT 1)
           WHEN 'done' THEN (SELECT 'handed-on' FROM handoffs WHERE ${HANDED_ON}
             AND handoffs.source_turn_id = (SELECT turns.id FROM turns
               WHERE turns.task_id = tasks.id AND turns.status = 'finished'
               ORDER BY turns.rowid DESC LIMIT 1) LIMIT 1)
         END AS ended_as,
         (tasks.status = 'failed' AND EXISTS (SELECT 1 FROM retries
           WHERE retries.task_id = tasks.id AND retries.state = 'scheduled'
             AND retries.turn_id = (SELECT turns.id FROM turns WHERE turns.task_id = tasks.id
               ORDER BY turns.rowid DESC LIMIT 1))) AS waits_for_reset,
         CASE WHEN tasks.status = 'failed' THEN (
           SELECT json_object('turnId', retries.turn_id, 'at', retries.at, 'why', retries.why) FROM retries
           WHERE retries.task_id = tasks.id AND ${GIVEN_UP}
             AND retries.turn_id = (SELECT turns.id FROM turns WHERE turns.task_id = tasks.id
               ORDER BY turns.rowid DESC LIMIT 1)) END AS not_tried_json,
         (SELECT turns.works_on FROM turns WHERE turns.task_id = tasks.id
           AND turns.status = 'queued' AND turns.works_on IS NOT NULL
           ORDER BY turns.rowid LIMIT 1) AS waits_for,
         (SELECT turns.subscription_id FROM turns WHERE turns.task_id = tasks.id
           AND turns.status = 'running' AND turns.works_on IS NULL LIMIT 1) AS runs_on,
         (SELECT json_object('turnId', turns.id, 'startedAt', turns.started_at) FROM turns
           WHERE turns.task_id = tasks.id AND turns.status = 'running' LIMIT 1) AS running,
         (SELECT turns.id FROM turns WHERE turns.task_id = tasks.id
           AND turns.status = 'running' LIMIT 1) AS running_turn,
         (SELECT COALESCE(turns.works_on, '') FROM turns WHERE turns.task_id = tasks.id
           AND turns.status = 'running' ORDER BY turns.rowid DESC LIMIT 1) AS running_on,
         ${ACTIVITY_AT} AS activity_at,
         (tasks.can_use_mac > 0 AND EXISTS (SELECT 1 FROM bots
           WHERE bots.id = tasks.bot_id AND bots.works_on IS NULL)) AS may_use_mac
       FROM tasks LEFT JOIN messages AS last ON last.task_id = tasks.id
         AND last.ordinal = ${LAST_SHOWN}
         LEFT JOIN messages AS said ON said.task_id = tasks.id AND said.ordinal = ${LAST_SAID}
       WHERE tasks.archived_at IS NULL ${ids.length ? ONLY_CHANGED : ""}
       ORDER BY tasks.pinned DESC, COALESCE(last_message_at, tasks.created_at) DESC,
         tasks.rowid DESC`,
  )
    .all(...ids)
    .map((row) => ({
      place: Number(row.place),
      task: {
        ...toTask(row),
        lastMessageAt: row.last_message_at === null ? null : Number(row.last_message_at),
        ...(suggestions &&
          suggestions.taskId === row.id && { suggestionsAfter: suggestions.messageId }),
        ...(row.last_status === "streaming" && { replyInProgress: true as const }),
        ...(row.missed_id != null &&
          row.missed_run_json != null && {
            missedRun: {
              ...JSON.parse(String(row.missed_run_json)),
              routineId: String(row.missed_id),
            },
          }),
        ...(row.missed_id != null
          ? { preview: String(row.last_said), previewPlain: true as const }
          : {
              preview: cutLine(
                // On one line the app can't tell a list's mark from a dash in the words.
                String(row.last_said ?? "").replace(/^[ \t]*(?:[-+*>][ \t]+)+/gm, ""),
                PREVIEW_MAX_CHARS,
              ),
            }),
        changedFiles: Number(row.changed_files),
        filesRev: Number(row.files_rev),
        ...(asks.has(String(row.id)) && { asking: asks.get(String(row.id))! }),
        ...(hidden.has(String(row.id)) && { liveHiddenQuestion: true as const }),
        ...(approvals.has(String(row.id)) && { liveApproval: true as const }),
        ...(row.last_failure === "machine-away" && { cutOff: true as const }),
        ...(row.ended_as != null && { endedAs: row.ended_as as NonNullable<ShellTask["endedAs"]> }),
        ...(row.waits_for_reset === 1 && { waitsForReset: true as const }),
        ...(row.not_tried_json != null && { notTriedAgain: notTriedOf(row.not_tried_json) }),
        ...(row.waits_for != null && { waitsFor: String(row.waits_for) }),
        ...(row.runs_on != null && { runsOn: runsOn(db, String(row.runs_on)) }),
        ...(row.running != null && { running: JSON.parse(String(row.running)) }),
        ...(row.running_turn != null &&
          onAnother(
            String(row.id),
            sendsFor(db, String(row.id)),
            beganOn(db, String(row.running_turn)),
          ) && { sendsApart: true as const }),
        ...(row.running_on != null && { runningOn: String(row.running_on) || null }),
        ...(computer && row.may_use_mac === 1 && { mayUseMac: true as const }),
        ...openRequestsOf(row, open.get(String(row.id)) ?? []),
        ...lastRunOf(db, String(row.id), open.get(String(row.id)) ?? []),
        activityAt: row.activity_at === null ? null : Number(row.activity_at),
        ...(routines.has(String(row.id)) && { routine: routines.get(String(row.id))! }),
        ...(runs.has(String(row.id)) && { routineRun: runs.get(String(row.id))! }),
      },
    }));
  if (changed) {
    for (const row of changed.rows) if (!changed.ids.has(row.task.id)) next.push(row);
    next.sort(
      (a, b) =>
        Number(b.task.pinned) - Number(a.task.pinned) ||
        (b.task.lastMessageAt ?? b.task.createdAt) - (a.task.lastMessageAt ?? a.task.createdAt) ||
        b.place - a.place,
    );
  }
  if (list) list.previous = { sequence, version, computer, rows: next };
  return next.map((row) => row.task);
}

/** The try the engine gave up in a chat, from its row of `retries`. */
function notTriedOf(json: unknown): NonNullable<ShellTask["notTriedAgain"]> {
  const { turnId, at, why } = JSON.parse(String(json)) as {
    turnId: string;
    at: number;
    why: string | null;
  };
  return { turnId, at, ...(why === "moved" && { moved: true as const }) };
}

/** The subscription a running turn began on, with what it was once it is removed. */
function runsOn(db: DatabaseSync, id: string): NonNullable<ShellTask["runsOn"]> {
  const gone = stmt(
    db,
    "SELECT agent, name FROM subscription_removals WHERE subscription_id = ?",
  ).get(id);
  if (gone === undefined) return { id };
  return { id, removed: { agent: gone.agent as BotAgent, name: String(gone.name) } };
}

/** A task's open requests while it is at work, left out when there are too many to list. */
function openRequestsOf(
  row: Row,
  list: ShellOpenRequest[],
): Pick<ShellTask, "openRequests"> | undefined {
  if (!AT_WORK.includes(String(row.status)) || list.length > OPEN_REQUESTS_MAX) return undefined;
  return { openRequests: list };
}

/** Each bot with how many of its tasks have a model or an effort of their own; omitted when none. */
export function withOwnModels<T extends { id: string }>(
  db: DatabaseSync,
  bots: T[],
): (T & Pick<ShellBot, "ownModels">)[] {
  const rows = db
    .prepare(
      `SELECT bot_id, COUNT(*) AS chats, MAX(model IS NULL) AS effort_alone FROM tasks
       WHERE model IS NOT NULL OR effort IS NOT NULL GROUP BY bot_id`,
    )
    .all();
  const own = new Map(
    rows.map((row) => [
      String(row.bot_id),
      { chats: Number(row.chats), ...(row.effort_alone === 1 && { effort: true as const }) },
    ]),
  );
  return bots.map((bot) => {
    const ownModels = own.get(bot.id);
    return ownModels === undefined ? bot : { ...bot, ownModels };
  });
}

/**
 * Each bot with how many archived tasks it has, and those whose own yes to this engine's Mac still
 * stands where it has one (`computer`), the last archived first and one page of them at most. Each is
 * omitted when none.
 */
export function withArchivedTasks<T extends { id: string }>(
  db: DatabaseSync,
  bots: T[],
  computer = false,
): (T & Pick<ShellBot, "archivedTasks" | "settledMac">)[] {
  const counts = new Map(
    db
      .prepare(
        "SELECT bot_id, COUNT(*) AS archived FROM tasks WHERE archived_at IS NOT NULL GROUP BY bot_id",
      )
      .all()
      .map((row) => [String(row.bot_id), Number(row.archived)]),
  );
  const allowed = Map.groupBy(
    computer
      ? db
          .prepare(
            `SELECT tasks.id, tasks.bot_id, tasks.title, tasks.created_at FROM tasks
               JOIN bots ON bots.id = tasks.bot_id AND bots.works_on IS NULL
             WHERE tasks.archived_at IS NOT NULL AND tasks.can_use_mac > 0
             ORDER BY tasks.archived_at DESC, tasks.rowid DESC`,
          )
          .all()
      : [],
    (row) => String(row.bot_id),
  );
  return bots.map((bot) => {
    const archived = counts.get(bot.id) ?? 0;
    if (archived === 0) return bot;
    const settledMac = allowed
      .get(bot.id)
      ?.slice(0, DEFAULT_PAGE)
      .map((row) => ({
        id: String(row.id),
        title: String(row.title),
        createdAt: Number(row.created_at),
      }));
    return { ...bot, archivedTasks: archived, ...(settledMac && { settledMac }) };
  });
}

/** Sets the task's columns and notes the event on it. */
function setTask(db: DatabaseSync, event: StoredEvent, columns: Record<string, unknown>): void {
  const names = [...Object.keys(columns), "updated_at", "last_sequence"];
  const changed = db
    .prepare(`UPDATE tasks SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`)
    .run(
      ...(Object.values(columns) as (string | number | null)[]),
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

export const TASK_PROJECTORS: Record<string, Projector> = {
  "task.titled"(db, event) {
    const { title, source, titledBy } = event.payload as {
      title: string;
      source: string;
      titledBy?: unknown;
    };
    const title_person = titlePerson(db, titledBy);
    setTask(db, event, { title, title_source: source, title_person });
    // A person's name is the person's doing: the task is read for them.
    if (source === "person") markRead(db, String(event.taskId), titledBy, event.occurredAt);
  },
  "task.suggestions.dismissed"(db) {
    dismissSuggestions(db);
  },
  "task.pinned"(db, event) {
    setTask(db, event, { pinned: event.payload.pinned === true ? 1 : 0 });
    markRead(db, String(event.taskId), event.payload.speaker, event.occurredAt);
  },
  "task.marked"(db, event) {
    setTask(db, event, {});
    markAs(db, String(event.taskId), event.payload, event.occurredAt);
  },
  "task.archived"(db, event) {
    setTask(db, event, { archived_at: event.occurredAt });
    markRead(db, String(event.taskId), event.payload.speaker, event.occurredAt);
  },
  "task.restored"(db, event) {
    setTask(db, event, { archived_at: null });
    markRead(db, String(event.taskId), event.payload.speaker, event.occurredAt);
  },
  /** What its turns run on, from its next one: each field given, null being the bot's. */
  "task.model.set"(db, event) {
    const { payload } = event;
    const columns: Record<string, unknown> = {};
    if ("model" in payload) columns.model = payload.model;
    if ("effort" in payload) columns.effort = payload.effort;
    if ("fast" in payload) columns.fast = payload.fast === null ? null : payload.fast ? 1 : 0;
    setTask(db, event, columns);
  },
  /** No longer the bot's main task: an ordinary one, with all it had. */
  "task.demoted"(db, event) {
    setTask(db, event, { main: 0 });
  },
  /**
   * The task and all of it: its rows, its events before this one, and its work not done, with or
   * without a task column, cancelled with what it carried cleared.
   */
  "task.deleted"(db, event) {
    const taskId = String(event.taskId);
    keepDeletedRuns(db, taskId, event.occurredAt);
    dropHeldIn(db, taskId);
    for (const table of ["turn_homes", "turn_usage"]) {
      db.prepare(
        `DELETE FROM ${table} WHERE turn_id IN (SELECT id FROM turns WHERE task_id = ?)`,
      ).run(taskId);
    }
    for (const table of [
      "files",
      "task_changes",
      "bot_team_chats",
      "items",
      "requests",
      "turns",
      "messages",
      "calls",
      "brief_handoffs",
      "skill_changes",
      "setting_changes",
      "conversation_usage",
      "t3_calls",
      "unread_chats",
    ]) {
      db.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(taskId);
    }
    cancelTaskEffects(db, "?", taskId, event.occurredAt, "The task was deleted.");
    // What its turns' tools started goes with it; a task it was started by keeps its own row.
    db.prepare("DELETE FROM handoffs WHERE source_task_id = ?").run(taskId);
    // Its retries go with it: nothing is left to run.
    db.prepare("DELETE FROM retries WHERE task_id = ?").run(taskId);
    db.prepare("DELETE FROM events WHERE task_id = ? AND sequence < ?").run(taskId, event.sequence);
    const deleted = db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
    if (deleted.changes !== 1) throw new Error(`${event.kind} names no task`);
    leaveTaskApps(db, taskId);
    forgetGoogleReadIn(db, taskId);
  },
};

/** Where a page ends: its last row's sort time and id. The next page starts after it. */
export interface Cursor {
  at: number;
  id: string;
}

/** The page a read asks for: `limit` up to `MAX_PAGE`, after the cursor `after` if given. */
export function paging(payload: Payload): { limit: number; after: Cursor | null } | undefined {
  const { limit = DEFAULT_PAGE, after = null } = payload;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1) return undefined;
  if (after !== null) {
    const { at, id } = (typeof after === "object" ? after : {}) as Partial<Cursor>;
    const keys = typeof after === "object" ? Object.keys(after) : [];
    if (!Number.isSafeInteger(at) || typeof id !== "string" || keys.length !== 2) return undefined;
  }
  return { limit: Math.min(limit as number, MAX_PAGE), after: after as Cursor | null };
}

/** The cursor's values for `(? IS NULL OR at < ? OR (at = ? AND id < ?))`. */
export const afterValues = (after: Cursor | null) =>
  after === null ? [null, null, null, null] : [after.at, after.at, after.at, after.id];

/** Puts a name that has a query as typed before every other, whenever each was archived. */
const AS_TYPED = 2 ** 52;

/** Where the first page of a search starts: after every message. */
const NEWEST: Cursor = { at: Number.MAX_SAFE_INTEGER, id: "" };

const optionalText = (payload: Payload, key: string): string | null | undefined => {
  const value = payload[key];
  if (value === undefined) return null;
  return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * A second chance for a phrase split by inline marks. Keep the scan cheap even with unfinished
 * markup: each pattern stops at its own delimiter. Only excerpts get a full Markdown parse.
 */
function unmark(text: string): string {
  if (text.includes("](")) text = text.replace(/\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1");
  if (text.includes("*")) {
    // Bold can start partway through a word. Require a matching pair and leave 2*3*4 and globs alone.
    text = text.replace(
      /(?<![*\\])(?<!\/(?=\*+[^*\p{L}\p{N}]))(\*{2,3}|(?<!\w)\*)(?![\s*])([^*]+)(?<!\s)\1(?!\*)/gu,
      "$2",
    );
  }
  if (text.includes("_")) {
    text = text.replace(/(?<![\w/\\])_{1,2}(?!\s)([^_]+)(?<!\s)_{1,2}(?!\w)/g, "$1");
  }
  if (text.includes("~~")) text = text.replace(/~~([^~]+)~~/g, "$1");
  return text.replace(/\s{2,}|[^\S ]/g, " ");
}

// Never turn an escape or a character reference into part of a device token.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
const ESCAPE = /\\([*~[\]#|<>])/g;

function paragraphWords(text: string, decode: boolean): string {
  // Keep both ends of emphasis around code in the same pass. Number even unmatched backticks
  // so none can be mistaken for a placeholder. A link address can take a placeholder with it.
  const spans: string[] = [];
  const keep = (value: string) => `\`${spans.push(value) - 1}\``;
  if (text.includes("`")) {
    const ticks = decode ? /\\`|(?<!`)`+([^`]+)`+|`+/g : /(?<!`)`+([^`]+)`+|`+/g;
    text = text.replace(ticks, (mark, code?: string) =>
      keep(code ?? (mark === "\\`" ? "`" : mark)),
    );
  }
  if (text.includes("_")) text = text.replace(LONG_RUN, keep);
  if (decode && text.includes("\\")) {
    text = /[*~\]]/.test(text)
      ? text.replace(ESCAPE, (_, mark: string) => keep(mark))
      : text.replace(ESCAPE, "$1");
  }
  if (decode && text.includes("&"))
    text = text.replace(
      /&(amp|lt|gt|quot|#39|apos|nbsp);/g,
      (_, name: keyof typeof ENTITIES) => ENTITIES[name],
    );
  if (!spans.length) return unmark(text).trim();
  return unmark(text)
    .replace(/`(\d+)`/g, (_, index: string) => spans[Number(index)]!)
    .trim();
}

/** A newline between parts cannot match a space. Fenced code uses the original search alone. */
function plainPhrase(text: string, decode = false): string {
  if (!text.includes("\n") && !text.includes("\r")) return paragraphWords(text, decode);
  text = text.replace(/\r\n?/g, "\n");
  if (text.includes("```") || text.includes("~~~")) {
    let fence = "";
    text = text.replace(/^ {0,3}(`{3,}|~{3,})(.*)$|^.+$/gm, (line, marks: string, rest: string) => {
      if (!marks) return fence ? "" : line;
      if (!fence) fence = marks;
      else if (marks.startsWith(fence) && !rest.trim()) fence = "";
      return "";
    });
  }
  return text
    .split(/\n[^\S\n]*\n/)
    .map((part) => paragraphWords(part, decode))
    .join("\n");
}

// A formatted query can quote literal code. Keep its marks as written before trying the
// visible punctuation, which may itself look like Markdown in the query.
function matchingWords(text: string, phrase: string, literal: string): string | null {
  const words = plainPhrase(text);
  if (fold(words).includes(phrase)) return words;
  if (!text.includes("\\") && !text.includes("&")) return null;
  const visible = plainPhrase(text, true);
  const folded = fold(visible);
  if (folded.includes(phrase)) return visible;
  return !literal.includes("\n") && folded.includes(literal) ? visible : null;
}

/** The same for the words of a query that stand apart, which inline marks can split as well. */
function plainHolding(text: string, query: string): string | null {
  const words = plainPhrase(text);
  if (holdsWords(words, query)) return words;
  if (!text.includes("\\") && !text.includes("&")) return null;
  const visible = plainPhrase(text, true);
  return holdsWords(visible, query) ? visible : null;
}

/**
 * `EXCERPT_CHARS` characters of `text` around the first match of `folded` (already folded), cut
 * between whole characters; a match longer than that from its start.
 */
function excerpt(text: string, folded: string, phrase = ""): string {
  const chars = graphemes(text);
  // Where each character's fold starts in the fold of the whole text.
  const starts: number[] = [];
  let whole = "";
  for (const char of chars) {
    starts.push(whole.length);
    whole += fold(char);
  }
  if (phrase && phrase !== folded && !whole.includes(folded)) folded = phrase;
  // Words that stand apart: around the longest, which tells the most of why it was found.
  if (!whole.includes(folded))
    folded =
      wordsIn(folded)
        .filter((word) => whole.includes(word))
        .sort((a, b) => b.length - a.length)[0] ?? folded;
  const at = Math.max(0, whole.indexOf(folded));
  const within = (offset: number) => starts.findLastIndex((start) => start <= offset);
  const first = within(at);
  const length = within(at + Math.max(folded.length, 1) - 1) - first + 1;
  let start = Math.max(0, first - Math.floor(Math.max(0, EXCERPT_CHARS - length) / 2));
  const end = Math.min(chars.length, start + EXCERPT_CHARS);
  if (length < EXCERPT_CHARS) start = Math.max(0, end - EXCERPT_CHARS);
  const piece = oneLine(chars.slice(start, end).join(""));
  return `${start > 0 ? "…" : ""}${piece}${end < chars.length ? "…" : ""}`;
}

const folding = new WeakSet<DatabaseSync>();

/** SQLite's own lower() folds ASCII only; this folds as the excerpt does. */
function withFold(db: DatabaseSync): DatabaseSync {
  if (!folding.has(db)) {
    db.function("fold", { deterministic: true }, (text) => fold(String(text)));
    db.function("matches_phrase", { deterministic: true }, (text, phrase, literal) =>
      phrase && matchingWords(String(text), String(phrase), String(literal)) ? 1 : 0,
    );
    db.function("holds_words", { deterministic: true }, (text, query) =>
      holdsWords(String(text), String(query)) ? 1 : 0,
    );
    db.function("holds_plain", { deterministic: true }, (text, query) =>
      plainHolding(String(text), String(query)) === null ? 0 : 1,
    );
    folding.add(db);
  }
  return db;
}

/** The most of `text` whose JSON, without its quotes, takes at most `max` bytes: whole characters. */
export function cutForWire(text: string, max: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes > max) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** The item as a snapshot carries it, its detail cut to `ITEM_DETAIL_MAX_BYTES` when longer. */
function itemForWire(item: WorkItem): { item: WorkItem; cut: boolean } {
  const { detail } = item;
  if (Buffer.byteLength(JSON.stringify(detail)) <= ITEM_DETAIL_MAX_BYTES) {
    return { item, cut: false };
  }
  // A detail is text; anything else that long is not answered at all.
  const cut = typeof detail === "string" ? cutForWire(detail, ITEM_DETAIL_MAX_BYTES) : null;
  return { item: { ...item, detail: cut }, cut: true };
}

/** Each read kind, by name. Each is in the scope table. */
export const TASK_READERS: Record<string, Reader> = {
  // An unlisted task can still be settled, on a removed bot, or simply beyond the list's end.
  "tasks.missing"(db, { taskIds }) {
    if (
      !Array.isArray(taskIds) ||
      !taskIds.length ||
      taskIds.length > 100 ||
      taskIds.some((id) => typeof id !== "string" || !id || id.length > 128)
    ) {
      return { refused: "Bad read." };
    }
    const task = stmt(db, "SELECT 1 FROM tasks WHERE id = ?");
    return { value: { missing: taskIds.filter((id) => !task.get(id)) } };
  },
  /**
   * One bot's archived tasks, the last archived first, or with `text` those named so of any bot:
   * first those whose name has it as typed, then those that hold its words apart.
   */
  "tasks.archived"(db, payload) {
    const botId = optionalText(payload, "botId");
    const text = optionalText(payload, "text");
    const pages = paging(payload);
    if (botId === undefined || text === undefined || (botId ?? text) === null || !pages) {
      return { refused: "Bad read." };
    }
    // An accent by itself folds to nothing, which every name holds: it is looked for as typed.
    const named = text === null ? null : fold(text) || text;
    // In the cursor too, so each page goes on in the same order.
    const place =
      named === null
        ? "archived_at"
        : `archived_at + iif(instr(fold(title), ?2) > 0, ${AS_TYPED}, 0)`;
    const rows = withFold(db)
      .prepare(
        `SELECT *, ${place} AS place FROM tasks WHERE archived_at IS NOT NULL
           AND (?1 IS NULL OR bot_id = ?1)
           AND (?2 IS NULL OR instr(fold(title), ?2) > 0 OR holds_words(title, ?2))
           AND (? IS NULL OR ${place} < ? OR (${place} = ? AND id < ?))
         ORDER BY place DESC, id DESC LIMIT ?`,
      )
      .all(botId, named, ...afterValues(pages.after), pages.limit + 1);
    const tasks = rows.slice(0, pages.limit).map(toTask);
    const last = rows[tasks.length - 1];
    const more = rows.length > pages.limit && last !== undefined;
    return {
      value: { tasks, next: more ? { at: Number(last.place), id: String(last.id) } : null },
    };
  },

  "messages.search"(db, payload) {
    const text = optionalText(payload, "text");
    const botId = optionalText(payload, "botId");
    const pages = paging(payload);
    const { words = false } = payload;
    if (
      typeof text !== "string" ||
      botId === undefined ||
      pages === undefined ||
      typeof words !== "boolean"
    ) {
      return { refused: "Bad read." };
    }
    // A lone accent folds to nothing, which every message holds: then it is looked for as typed.
    const folded = fold(text) || text;
    const query = plainPhrase(folded);
    const phrase = query.includes("\n") ? "" : query;
    const line = oneLine(folded);
    const { at, id } = pages.after ?? NEWEST;
    // The newest messages after the cursor, at most `SEARCH_SCAN_ROWS`; the text only of a match.
    // The engine's own lines are not searched. An empty plain phrase would match every row.
    const scanned = withFold(db)
      .prepare(searchPage(db, botId))
      .all(folded, phrase || null, words ? 1 : 0, botId, botId, at, id, SEARCH_SCAN_ROWS);
    const rows = scanned.filter((row) => row.hit !== null);
    const cursor = (row: Record<string, unknown>) => ({
      at: Number(row.created_at),
      id: String(row.id),
    });
    const parts = db.prepare(
      `SELECT text, ${fileNames("messages")} AS file_names FROM messages WHERE id = ?`,
    );
    let unread = EXCERPT_READ_CHARS;
    /** The hit's excerpt, cut from the message's words as the chat draws them where it can be. */
    const excerptOf = (row: Row) => {
      const found = parts.get(String(row.id))!;
      const markdown = String(found.text);
      const most = Math.min(unread, EXCERPT_MESSAGE_CHARS);
      // A person's own, or a routine's, is drawn as a person's message is.
      const typed =
        row.role === "person" &&
        row.brief !== 1 &&
        (row.from_bot == null || row.check_in_id != null);
      const drawn = markdown.length <= most ? drawnWords(markdown, typed) : null;
      if (drawn === null) {
        // An empty hit came only from the second comparison. Cut from the same words so a
        // phrase beyond the Markdown budget still appears in the excerpt.
        if (row.hit === "")
          return {
            excerpt: excerpt(
              (words ? plainHolding(markdown, folded) : matchingWords(markdown, phrase, folded))!,
              folded,
              phrase,
            ),
            excerptPlain: true as const,
          };
        return { excerpt: excerpt(String(row.hit), folded) };
      }
      unread -= markdown.length;
      const plain = oneLine(`${drawn} ${String(found.file_names)}`);
      return { excerpt: excerpt(plain, line, phrase), excerptPlain: true as const };
    };
    const hits = rows.slice(0, pages.limit).map((row) => ({
      taskId: String(row.task_id),
      botId: String(row.bot_id),
      title: String(row.title),
      ...(row.archived_at === null ? {} : { archived: true as const }),
      messageId: String(row.id),
      // Its bot's own words: a brief, or a message the bot sent from another task of its own. An app
      // from before names that bot as it names its reply.
      role:
        row.brief === 1 || (row.from_bot === row.bot_id && row.check_in_id == null)
          ? "bot"
          : String(row.role),
      // A routine's message is the person's role, sent by the routine.
      ...(row.check_in_id == null ? {} : { checkInId: String(row.check_in_id) }),
      // Another bot's message in the person's place, named by the bot that sent it.
      ...(row.check_in_id == null && row.from_bot != null && row.from_bot !== row.bot_id
        ? { fromBot: String(row.from_bot) }
        : {}),
      // The service a person's message came through.
      ...(row.via == null ? {} : { via: String(row.via) }),
      // One brought over whose writer isn't known.
      ...(row.role === "person" &&
        row.source != null &&
        broughtMarks(keptWriter(row)).writerUnknown && { writerUnknown: true as const }),
      createdAt: Number(row.created_at),
      ...excerptOf(row),
    }));
    // A full page ends at its last hit; a scan that reached its bound first, at the last row read.
    const full = rows.length > pages.limit;
    const stoppedEarly = !full && scanned.length === SEARCH_SCAN_ROWS;
    const end = full ? rows[pages.limit - 1] : stoppedEarly ? scanned.at(-1) : undefined;
    // `quick`: a page takes as long with a large record (`messages_by_time`), so an app may read on
    // through the whole of it by itself.
    const next = end === undefined ? null : cursor(end);
    // `apart`: the text has several words, so an app that finds none this way may ask for the messages
    // that hold each of them somewhere (`words`).
    const apart = !words && wordsIn(folded).length > 0;
    return {
      value: { hits, next, stoppedEarly, quick: true, ...(apart && { apart: true as const }) },
    };
  },

  // The count for the question, and at most one message to put ahead of the draft. The question before
  // a delete asks too: `unsavedApps`, absent for none, go with the task, by their ids too for who may
  // delete it (`mayDelete`, the engine's word for who asks, never the app's).
  "task.waiting"(_db, { taskId, messageId, mayDelete }, state) {
    if (typeof taskId !== "string") return { refused: "Bad read." };
    const waiting = waitingToSettle(state, taskId);
    const last = waiting[0] ?? null;
    const unsaved = unsavedOf(state.unsavedApps(taskId), mayDelete === true);
    const summary = { count: waiting.length, last, ...unsaved };
    if (last === null || last !== messageId) return { value: summary };
    const { id, text, files, links, quotes, app, createdAt, commandId } = state.message(last)!;
    const said = { id, text, files, links, quotes, createdAt, commandId };
    return { value: { ...summary, message: { ...said, ...(app && { app }) } } };
  },

  /** `accountsClosed` is the engine's word for who asks, never the app's. */
  "task.history"(db, payload, state) {
    const taskId = optionalText(payload, "taskId");
    const before = optionalText(payload, "before");
    const pages = paging(payload);
    const { below, steps = true } = payload;
    const accountsClosed = payload.accountsClosed === true;
    if (below !== undefined) {
      // By its place, not its id: the message read from can be gone by now.
      if (
        typeof taskId !== "string" ||
        before !== null ||
        !Number.isSafeInteger(below) ||
        typeof steps !== "boolean" ||
        pages === undefined
      )
        return { refused: "Bad read." };
      const place = { limit: pages.limit, below: below as number };
      const rows = db
        .prepare(
          `SELECT ${SIZED} FROM messages WHERE task_id = ? AND ordinal > ?
           ORDER BY ordinal LIMIT ?`,
        )
        .all(taskId, place.below, place.limit);
      if (isPageTooLarge(db, state, taskId, rows, { steps, accountsClosed }))
        return {
          refused: ANSWER_TOO_LARGE,
          oldest: String(rows[0]!.id),
          through: Number(rows.at(-1)!.ordinal),
        };
      return { value: pageBelow(db, taskId, { ...place, steps }) };
    }
    if (
      typeof taskId !== "string" ||
      typeof before !== "string" ||
      typeof steps !== "boolean" ||
      pages === undefined
    ) {
      return { refused: "Bad read." };
    }
    const from = db
      .prepare("SELECT ordinal FROM messages WHERE id = ? AND task_id = ?")
      .get(before, taskId);
    if (from === undefined) return { refused: "That message is not in the task." };
    const place = { limit: pages.limit, before: Number(from.ordinal) };
    const rows = db
      .prepare(
        `SELECT ${SIZED} FROM messages WHERE task_id = ? AND ordinal < ?
         ORDER BY ordinal DESC LIMIT ?`,
      )
      .all(taskId, place.before, place.limit);
    // Older apps can't retry a refused page. Keep the exact window whenever it fits,
    // otherwise halve it as the newer apps do, before materializing any large steps.
    while (isPageTooLarge(db, state, taskId, rows, { steps, accountsClosed })) {
      if (rows.length === 1) return { refused: ANSWER_TOO_LARGE, oldest: String(rows[0]!.id) };
      place.limit = Math.floor(rows.length / 2);
      rows.length = place.limit;
    }
    const value = page(db, taskId, { ...place, steps });
    const order = orderOf(db, taskId, value.turns, { id: before, ordinal: place.before });
    return { value: { ...value, order } };
  },

  /**
   * One work item of a task's turn, as a snapshot carries it, whatever page its turn is on: its
   * detail as it was kept, or what the bot was told where its row says something else to the person
   * (`toldOf`), cut when past `ITEM_DETAIL_MAX_BYTES`; and its call's input when one was kept, or
   * `inputCut` when the program gave one too long to keep.
   */
  "task.item"(db, payload) {
    const taskId = optionalText(payload, "taskId");
    const turnId = optionalText(payload, "turnId");
    const itemId = optionalText(payload, "itemId");
    if (typeof taskId !== "string" || typeof turnId !== "string" || typeof itemId !== "string") {
      return { refused: "Bad read." };
    }
    if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) === undefined) {
      return { refused: "That task does not exist." };
    }
    const turn = db.prepare("SELECT 1 FROM turns WHERE id = ? AND task_id = ?").get(turnId, taskId);
    if (turn === undefined) return { refused: "That turn is not in the task." };
    const row = db
      .prepare(`${ITEMS} WHERE turn_id = ? AND id = ? AND task_id = ?`)
      .get(turnId, itemId, taskId);
    if (row === undefined) return { refused: "That step is not in the turn." };
    const told = toldOf(row);
    const answer = itemForWire({ ...toItem(row), ...(told !== undefined && { detail: told }) });
    if (row.input_json == null) return { value: answer };
    const input = JSON.parse(String(row.input_json)) as unknown;
    if (input === null) return { value: { ...answer, inputCut: true } };
    return { value: { ...answer, item: { ...answer.item, input } } };
  },
};
