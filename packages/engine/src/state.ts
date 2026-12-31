import type { DatabaseSync } from "node:sqlite";
import { ENGINE_ID, readMeta, writeMeta } from "./schema.ts";
import { stmt } from "./statements.ts";
import { BOT_COMMANDS_PROJECTORS } from "./bots/agent-commands.ts";
import { GOES_ON } from "./computer-adds.ts";
import { REMOVE_GOES_ON } from "./computer-removals.ts";
import { forOthers } from "./bots/ask-words.ts";
import { LEARNED_PROJECTORS } from "./bots/learned.ts";
import { CHANGE_PROJECTORS, changesView } from "./bots/changes.ts";
import { MAC_ACCESS_PROJECTORS } from "./bots/mac-access.ts";
import { DELETED_PROJECTORS, deletedView } from "./bots/deleted.ts";
import { folderHeld } from "./bots/folder-held.ts";
import { MAC_LEVEL_PROJECTORS } from "./bots/mac-level.ts";
import { OWN_SETTING_PROJECTORS } from "./bots/own-settings.ts";
import { RUN_SETTING_PROJECTORS } from "./bots/run-settings.ts";
import { SETTING_CHANGE_PROJECTORS, settingChangeView } from "./setting-changes.ts";
import { askedUpdateView } from "./asked-update.ts";
import { MAKE_PROJECTORS, makeView } from "./bots/make.ts";
import { BOT_PROJECTORS, botView, saidWithoutOf } from "./bots/record.ts";
import { forgetLeadOnly } from "./bots/lead-only.ts";
import { BOT_TEAM_CHAT_PROJECTORS, botTeamChatView } from "./bots/team-chat.ts";
import { WIDGET_PROJECTORS, widgetView } from "./widgets.ts";
import { APP_PROJECTORS, appView } from "./apps/apps.ts";
import { BOT_TEAM_PROJECTORS, botTeamView } from "./bots/teams.ts";
import { anewFrom } from "./import/anew.ts";
import { broughtFrom, IMPORT_PROJECTORS, importView, lineOf } from "./import/record.ts";
import { MOVE_PROJECTORS } from "./move.ts";
import { BROUGHT_OVER, broughtMarks, keptWriter, labelShown, ownersOwn } from "./moved-writer.ts";
import { CALL_PROJECTORS, callOf, callView } from "./calls/record.ts";
import { PROPOSE_PROJECTORS } from "./briefs/propose.ts";
import { BRIEF_PROJECTORS, briefView } from "./briefs/state.ts";
import { CHECKIN_PROJECTORS, checkInView } from "./checkins/state.ts";
import { scheduledTeamOf } from "./checkins/team-target.ts";
import { passGoogleRead, passNamedReads } from "./connections/google-models.ts";
import { CONNECTION_PROJECTORS, connectionView, LOCAL_PERSON } from "./connections/record.ts";
import { broughtIn, HEARD_SERVICE, othersFiles, type Outside } from "./chat/tables.ts";
import { ownerName, PEOPLE_PROJECTORS } from "./devices/people.ts";
import type { Role } from "./devices/roles.ts";
import { SETTINGS_PROJECTORS, settingsView } from "./settings.ts";
import { T3_PROJECTORS, t3View } from "./t3code/record.ts";
import { SUBSCRIPTION_PROJECTORS, subscriptionView } from "./subscriptions/record.ts";
import { countSend, firstSuggestions } from "./tasks/first-suggestions.ts";
import { atRest } from "./tasks/at-rest.ts";
import { saidAfter } from "./tasks/said-after.ts";
import { chainOf } from "./tasks/chain.ts";
import {
  giverOf,
  type KeptReaction,
  keptReactions,
  markNews,
  markRead,
  unreadOf,
} from "./tasks/marks.ts";
import { askingFrom, noBriefSql, TASK_PROJECTORS, toTask } from "./tasks/state.ts";
import { copyFiles, linkFiles, PUT_PROJECTORS, putView, toStored } from "./tools/put.ts";
import { TOOL_PROJECTORS, toolView } from "./tools/record.ts";
import {
  againById,
  forgetAgain,
  keepAgain,
  keepInstruction,
  sentAgain,
} from "./turns/again-kept.ts";
import { repeatsAnswer } from "./turns/repeats-answer.ts";
import { writtenFrom } from "./tools/written.ts";
import {
  givenLate,
  heldRun,
  beganHeld,
  heldTo,
  beganOn,
  sendsFor,
  sentFor,
  startsOn,
  steerSentFor,
  isChatNote,
  HANDED_REPLY,
  latestAttempt,
  queueTurn,
  refreshTask,
  STOPPED_UNGIVEN,
  toRequest,
  TURN_PROJECTORS,
  turnView,
} from "./turns/state.ts";
import { RETRY_PROJECTORS, retryMayCome, retryView } from "./turns/retry.ts";
import { ROUTINE_SKIPPED_LINE, runLimitView } from "./turns/run-limit.ts";
import { keepWeekTold, weekLimitView } from "./turns/week-limit.ts";
import {
  READ_MEMBERS,
  READ_OTHERS,
  SEVERAL,
  allowedNow,
  speakerColumns,
  speakerFrom,
  titlePerson,
  type SaidThere,
} from "./turns/speaker.ts";
import { answerOf, answerStart, PRESSED, REPLY_GIVEN, unknownSince } from "./turns/task-result.ts";
import type {
  ChatNote,
  LinkState,
  Message,
  ModelsThere,
  Projector,
  StateView,
  StoredEvent,
  TaskFile,
  TaskLine,
  TaskLink,
} from "./types.ts";
import type {
  AnsweredRequest,
  Brief,
  ChatGiven,
  ChatService,
  HandedTo,
  MessageReply,
  Payload,
} from "./wire/frames.ts";

/** The question a `message.sent` event's message answers, as kept: its turn and its id, or null. */
function answersOf(given: unknown): string | null {
  if (typeof given !== "object" || given === null) return null;
  const { turnId, requestId } = given as Record<string, unknown>;
  return typeof turnId === "string" && typeof requestId === "string"
    ? JSON.stringify({ turnId, requestId } satisfies AnsweredRequest)
    : null;
}

type Row = Record<string, unknown>;

/**
 * A link as a message's row keeps it: without its state, which is read each time. `toldAt` is when
 * a turn's note told the bot it was unlinked; never served.
 */
type KeptLink = Omit<TaskLink, "state"> & { toldAt?: number };

const keptLinks = (row: Row): KeptLink[] =>
  row.links_json == null ? [] : (JSON.parse(String(row.links_json)) as KeptLink[]);

const LINK_STATES_SQL = `SELECT tasks.id, tasks.archived_at FROM tasks
         JOIN bots ON bots.id = tasks.bot_id AND bots.status <> 'removed'
       WHERE tasks.id IN (SELECT value FROM json_each(?))`;

/**
 * What has become of each task in `ids`, in one read: gone once it is deleted or its bot is
 * removed or deleted for good, archived while it is archived, else open. The one rule that both
 * a message's links as served and `read_task`'s answer for a linked task go by.
 */
export function linkStates(db: DatabaseSync, ids: readonly string[]): Map<string, LinkState> {
  const states = new Map<string, LinkState>(ids.map((id) => [id, "gone"]));
  if (states.size === 0) return states;
  const rows = stmt(db, LINK_STATES_SQL).all(JSON.stringify([...states.keys()]));
  for (const row of rows) states.set(String(row.id), row.archived_at == null ? "open" : "archived");
  return states;
}

/**
 * What a message's link is now: unlinked once the person unlinked it, whatever became of its task;
 * else what became of the task (`states`, from `linkStates`). The one rule that both the link as
 * served and `read_task`'s answer through it go by.
 */
const linkStateOf = (link: KeptLink, states: ReadonlyMap<string, LinkState>): LinkState =>
  link.unlinkedAt !== undefined ? "unlinked" : (states.get(link.taskId) ?? "gone");

/**
 * A message row a person wrote: not a bot's, not a check-in's, not an imported one. The one
 * condition for whose links reach a task and whose message a person may change.
 */
const PERSON_WROTE = `messages.role = 'person' AND messages.from_bot IS NULL
  AND messages.check_in_id IS NULL AND messages.source IS NULL`;

/** A message row a person sent, from an app or a chat service, as SQL on the row `row`. */
export const ownWords = (row: string): string => `${row}.role = 'person'
  AND ${row}.from_bot IS NULL AND ${row}.check_in_id IS NULL AND ${row}.source IS NULL
  AND (${row}.by_client = 1 OR ${row}.via IS NOT NULL)`;

const EMPTY_LINKS: KeptLink[] = [];
const EMPTY_STATES: ReadonlyMap<string, LinkState> = new Map();

/** Where a person's message went, as its row keeps it: without what has become of it. */
type KeptHandedTo = Pick<HandedTo, "botId" | "taskId">;

/**
 * How the run of each person's message handed to another bot ended, by the task it started, from
 * its latest attempt: `stopped`, also when its turn is gone from a task that is still there,
 * cancelled before it began; `failed`, a failure on a plan's limit only once no retry can come
 * (`limit`, weighed by `retryMayCome`); `no-reply` once it finished and no answer came back, as for
 * a run that said nothing or only sent files. None while it waits or runs, or once its answer came
 * back.
 */
const HANDED_ENDS_SQL = `SELECT h.task_id, latest.id AS latest_id, CASE
    WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.id = h.task_id) THEN NULL
    WHEN first.id IS NULL THEN 'stopped'
    WHEN latest.status = 'stopped' THEN 'stopped'
    WHEN latest.status = 'failed' AND latest.failure_kind = 'usage-limit' THEN 'limit'
    WHEN latest.status = 'failed' THEN 'failed'
    WHEN latest.status = 'finished' AND NOT ${HANDED_REPLY} THEN 'no-reply' END AS ended
  FROM handoffs h LEFT JOIN turns first ON first.id = h.turn_id
  LEFT JOIN turns latest ON latest.id = (SELECT attempt.id FROM turns attempt
    WHERE attempt.task_id = first.task_id AND attempt.message_id = first.message_id
    ORDER BY attempt.rowid DESC LIMIT 1)
  WHERE h.tool = 'person' AND h.task_id IN (SELECT value FROM json_each(?))`;

/** `HANDED_ENDS_SQL` for the tasks `ids`, a failure on a plan's limit weighed as of now. */
function handedEnds(db: DatabaseSync, ids: readonly string[]): Map<string, HandedTo["end"]> {
  const ends = new Map<string, HandedTo["end"]>();
  if (ids.length === 0) return ends;
  let view: StateView | undefined;
  for (const row of stmt(db, HANDED_ENDS_SQL).all(JSON.stringify(ids))) {
    if (row.ended === "limit") {
      view ??= stateView(db);
      const latest = view.turn(String(row.latest_id));
      if (latest === undefined || !retryMayCome(view, latest, Date.now()))
        ends.set(String(row.task_id), "failed");
    } else if (row.ended === "failed" || row.ended === "stopped" || row.ended === "no-reply")
      ends.set(String(row.task_id), row.ended);
  }
  return ends;
}

/** Each kept `handedTo` of `rows`, with what has become of its task, read once for them all. */
function handedTos(db: DatabaseSync, rows: readonly Row[]): (HandedTo | undefined)[] | null {
  const kept = rows.map((row) =>
    row.handed_to_json == null
      ? undefined
      : (JSON.parse(String(row.handed_to_json)) as KeptHandedTo),
  );
  const ids = kept.flatMap((each) => (each === undefined ? [] : [each.taskId]));
  if (ids.length === 0) return null;
  const states = linkStates(db, ids);
  const ends = handedEnds(db, ids);
  return kept.map((each) => {
    if (each === undefined) return undefined;
    const state = states.get(each.taskId) ?? "gone";
    const end = state === "gone" ? undefined : ends.get(each.taskId);
    return {
      botId: each.botId,
      taskId: each.taskId,
      state: state === "unlinked" ? "gone" : state,
      ...(end === undefined ? {} : { end }),
    };
  });
}

/**
 * What the run that answered each of the messages `ids` said, a bot's answers to a person's message
 * handed to it: the words `SQL_MESSAGE_BOT_REPLY` reads for that hand-off, in their order.
 */
const HANDED_ANSWERS_SQL = `SELECT back.id AS answer_id, said.id, said.text, said.progress
  FROM messages back
  JOIN handoffs h ON h.task_id = back.from_task AND h.source_task_id = back.task_id
    AND h.bot_id = back.from_bot AND h.tool = 'person'
  JOIN messages said ON said.task_id = h.task_id AND said.turn_id = ${latestAttempt("h")}
  WHERE back.id IN (SELECT value FROM json_each(?)) AND said.role = 'bot' AND said.file_json IS NULL
  ORDER BY said.ordinal`;

/** The message each answer of `rows` begins at in the task it was written in (`fromMessage`). */
function answerStarts(db: DatabaseSync, rows: readonly Row[]): Map<string, string> {
  const starts = new Map<string, string>();
  // An answer has no turn of its own; a line in its place is the engine's word, not the bot's.
  const ids = rows.flatMap((row) =>
    row.from_task != null && row.from_bot != null && row.turn_id === null && row.line_json == null
      ? [String(row.id)]
      : [],
  );
  if (ids.length === 0) return starts;
  const said = new Map<string, { id: string; text: string; progress?: true }[]>();
  for (const row of stmt(db, HANDED_ANSWERS_SQL).all(JSON.stringify(ids))) {
    const words = {
      id: String(row.id),
      text: String(row.text),
      ...(row.progress === 1 && { progress: true as const }),
    };
    const answerId = String(row.answer_id);
    const before = said.get(answerId);
    if (before === undefined) said.set(answerId, [words]);
    else before.push(words);
  }
  for (const [answerId, words] of said) {
    const start = answerStart(words);
    if (start !== undefined) starts.set(answerId, start.id);
  }
  return starts;
}

/** The rows as messages, each link with what has become of its task, read once for them all. */
export function toMessages(db: DatabaseSync, rows: readonly Row[]): Message[] {
  if (rows.length === 0) return [];
  let parsedLinks: KeptLink[][] | null = null;
  let linkIds: string[] | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i]!.links_json;
    if (raw == null) continue;
    const links = JSON.parse(String(raw)) as KeptLink[];
    if (links.length === 0) continue;
    if (parsedLinks === null) parsedLinks = new Array<KeptLink[]>(rows.length);
    parsedLinks[i] = links;
    if (linkIds === null) linkIds = [];
    for (let j = 0; j < links.length; j += 1) linkIds.push(links[j]!.taskId);
  }
  const states = linkIds !== null ? linkStates(db, linkIds) : EMPTY_STATES;
  const handed = handedTos(db, rows);
  const starts = answerStarts(db, rows);
  return rows.map((row, i) => {
    const message = toMessage(row, states, parsedLinks?.[i] ?? EMPTY_LINKS);
    if (message.line?.kind === "branched-from") {
      const source = stmt(db, SQL_TASK_BY_ID).get(message.line.taskId);
      message.line.state = !source ? "gone" : source.archived_at == null ? "open" : "archived";
      if (source) message.line.title = String(source.title);
    }
    const handedTo = handed?.[i];
    if (handedTo !== undefined) return { ...message, handedTo };
    const fromMessage = starts.get(message.id);
    return fromMessage === undefined ? message : { ...message, fromMessage };
  });
}

/** The path history is only for the engine's next hand-off. */
function handedFile(json: unknown): TaskFile | null {
  if (json == null) return null;
  const { paths: _, ...file } = JSON.parse(String(json)) as TaskFile & { paths?: unknown };
  return file;
}

/** Whether a row is a message brought over in the person's place. */
const isBrought = (row: Row): boolean => row.role === "person" && row.source != null;

/** A message's line as its row keeps it; some kinds are a field of the message of their own. */
function keptLine(
  row: Row,
): Pick<
  Message,
  | "line"
  | "limitLowered"
  | "weekLowered"
  | "unfinished"
  | "t3Code"
  | "weekLine"
  | "chatGiven"
  | "chatStopped"
  | "from"
  | "writerUnknown"
  | "broughtOver"
> {
  if (row.line_json == null)
    return { line: lineOf(row), ...(isBrought(row) && broughtMarks(undefined)) };
  // As the owner is told it; with a team, each person as `whoseMessages` says.
  const moved = keptWriter(row);
  if (moved !== undefined) {
    const name = labelShown(moved, "Your");
    return { line: null, ...(name !== undefined && { from: { name } }), ...broughtMarks(moved) };
  }
  const line = JSON.parse(String(row.line_json)) as
    | TaskLine
    | NonNullable<
        | Message["limitLowered"]
        | Message["weekLowered"]
        | Message["unfinished"]
        | Message["t3Code"]
        | Message["weekLine"]
        | Message["chatStopped"]
      >
    | (ChatGiven & ChatNote)
    | { kind: typeof ROUTINE_SKIPPED_LINE };
  // The engine's own, to tell a one-time routine's line from the day's: an app has `runsUsed`.
  if (line.kind === ROUTINE_SKIPPED_LINE) return { line: null };
  if (line.kind === "team-chat-given") {
    const { kind, messages, left, more } = line;
    return { line: null, chatGiven: { kind, messages, left, ...(more && { more }) } };
  }
  if (line.kind === "team-chat-stopped") return { line: null, chatStopped: line };
  if (line.kind === "run-unfinished") return { line: null, unfinished: line };
  if (line.kind === "t3-thread") return { line: null, t3Code: line };
  if (
    line.kind === "week-limit-reached" ||
    line.kind === "week-uncounted" ||
    line.kind === "week-routine-skipped"
  )
    return { line: null, weekLine: line };
  if (line.kind === "week-limit-lowered") return { line: null, weekLowered: line };
  return line.kind === "run-limit-lowered" ? { line: null, limitLowered: line } : { line };
}

/** What a routine left on its line, as `missed_run_json` keeps it: told apart by `kind`. */
type RoutineFacts =
  | NonNullable<Message["missedRun"]>
  | (NonNullable<Message["routineMade"]> & { kind: typeof ROUTINE_MADE });
const ROUTINE_MADE = "routine-made";

function routineFacts(kept: RoutineFacts): Pick<Message, "missedRun" | "routineMade"> {
  if (kept.kind !== ROUTINE_MADE) return { missedRun: kept };
  const { kind: _, ...routineMade } = kept;
  return { routineMade };
}

const toMessage = (
  row: Row,
  states: ReadonlyMap<string, LinkState>,
  links: readonly KeptLink[],
): Message => ({
  id: String(row.id),
  taskId: String(row.task_id),
  role: String(row.role),
  text: String(row.text),
  status: String(row.status),
  turnId: row.turn_id === null ? null : String(row.turn_id),
  ...(row.status === "steered" ? { handed: row.handed_at != null } : {}),
  ...(row.status === "steered" && row.handed_at != null && { handedAt: Number(row.handed_at) }),
  fromBot: row.from_bot == null ? null : String(row.from_bot),
  ...(row.from_task == null ? {} : { fromTask: String(row.from_task) }),
  file: handedFile(row.file_json),
  files: row.files_json == null ? [] : (JSON.parse(String(row.files_json)) as TaskFile[]),
  links:
    links.length === 0
      ? []
      : links.map((link) => ({
          taskId: link.taskId,
          name: link.name,
          state: linkStateOf(link, states),
          ...(link.unlinkedAt === undefined ? {} : { unlinkedAt: link.unlinkedAt }),
        })),
  checkInId: row.check_in_id == null ? null : String(row.check_in_id),
  ...keptLine(row),
  ...(row.missed_run_json == null
    ? {}
    : routineFacts(JSON.parse(String(row.missed_run_json)) as RoutineFacts)),
  ...(row.runs_used == null ? {} : { runsUsed: Number(row.runs_used) }),
  ...(row.change_json == null
    ? {}
    : { change: JSON.parse(String(row.change_json)) as NonNullable<Message["change"]> }),
  // The original owner's alone: whose the others are is told to an app apart (`own-marks.ts`).
  reactions: keptReactions(row.reactions_json).filter(
    (each): each is string => giverOf(each) === null,
  ),
  commandId: row.command_id == null ? null : String(row.command_id),
  ...(row.quotes_json == null
    ? {}
    : { quotes: JSON.parse(String(row.quotes_json)) as NonNullable<Message["quotes"]> }),
  ...(row.reply_json == null
    ? {}
    : row.role === "bot"
      ? { thread: JSON.parse(String(row.reply_json)) as MessageReply }
      : { replyTo: JSON.parse(String(row.reply_json)) as MessageReply }),
  ...(row.app_id == null ? {} : { app: String(row.app_id) }),
  ...(row.answers_json == null
    ? {}
    : { answers: JSON.parse(String(row.answers_json)) as AnsweredRequest }),
  createdAt: Number(row.created_at),
  ordinal: Number(row.ordinal),
  ...(row.calls_before == null ? {} : { callsBefore: Number(row.calls_before) }),
  ...(row.call_id == null ? {} : { call: { id: String(row.call_id) } }),
  ...(row.heard_up_to == null ? {} : { heardUpTo: Number(row.heard_up_to) }),
  ...(row.progress === 1 ? { progress: true as const } : {}),
  ...(row.role === "bot" && row.source != null && { importedReply: true as const }),
  ...(row.brief_json == null ? {} : { brief: JSON.parse(String(row.brief_json)) as Brief }),
  ...(row.via == null ? {} : { via: row.via as ChatService }),
});

const SQL_TASK_BY_ID = "SELECT * FROM tasks WHERE id = ?";
const SQL_TASK_CHAIN = "SELECT chain_json FROM tasks WHERE id = ?";
const SQL_MAIN_TASK = "SELECT * FROM tasks WHERE bot_id = ? AND main = 1";
const SQL_ON_THEIR_OWN =
  "SELECT id FROM tasks WHERE bot_id = ? AND (model IS NOT NULL OR effort IS NOT NULL) ORDER BY rowid";
const SQL_MESSAGES_BY_TASK = "SELECT * FROM messages WHERE task_id = ? ORDER BY ordinal";
const SQL_SAID_IN = `SELECT * FROM messages
  WHERE task_id = ? AND turn_id = ? ORDER BY ordinal`;
const SQL_LAST_FINISHED = `SELECT id, message_id FROM turns
  WHERE task_id = ? AND status = 'finished' AND id <> ? ORDER BY rowid DESC LIMIT ?`;
const SQL_LAST_SAID = `SELECT * FROM messages WHERE task_id = ?
  AND (id IN (SELECT value FROM json_each(?)) OR turn_id IN (SELECT value FROM json_each(?)))
  ORDER BY ordinal`;
// Found by the lines' own sources (`import/record.ts`), so no message above them is read.
const OWN = `task_id = :taskId AND ordinal > COALESCE((SELECT MAX(ordinal) FROM messages
  WHERE task_id = :taskId AND source >= 'import-line:' AND source < 'import-line;'), -1)`;
const SQL_OWN_MESSAGES = `SELECT * FROM messages WHERE ${OWN} ORDER BY ordinal`;
const SQL_OWN_ASKED = `SELECT COUNT(*) AS count FROM (SELECT 1 FROM messages
  WHERE ${OWN} AND role = 'person' AND id <> :except ORDER BY ordinal LIMIT :most)`;
const SQL_HEARD_IN = "SELECT 1 FROM messages WHERE task_id = ? AND via IS NOT NULL LIMIT 1";
// A `message_bot` call's reply is its first turn's words. A person's handed message's answer may be
// a retry's: the words of its latest attempt, the one that answered, never a file's caption.
const SQL_MESSAGE_BOT_REPLY = `SELECT messages.* FROM handoffs
  JOIN messages ON messages.task_id = handoffs.task_id AND messages.turn_id =
    ${latestAttempt("handoffs")}
  WHERE handoffs.tool IN ('message_bot', 'person') AND handoffs.source_task_id = ?
    AND handoffs.task_id = ?
    AND messages.role = 'bot' AND (handoffs.tool <> 'person' OR messages.file_json IS NULL)
  ORDER BY messages.ordinal`;
const SQL_MESSAGE_BY_ID = "SELECT * FROM messages WHERE id = ?";
const SQL_RECEIPT =
  "SELECT kind, status, made_json, accepted_at, result_sequence FROM receipts WHERE command_id = ?";
const SQL_START_OF = `SELECT made_json FROM receipts WHERE kind = 'task.start' AND status = 'accepted'
             AND json_extract(made_json, '$[1]') = ?`;
const SQL_PERSON_WROTE = `SELECT 1 FROM messages WHERE id = ? AND ${PERSON_WROTE}`;
const SQL_QUEUED_FOR_SETTLE = `SELECT messages.id FROM turns
  JOIN messages ON messages.id = turns.message_id
  WHERE turns.task_id = ? AND turns.status = 'queued' AND ${PERSON_WROTE}
    AND messages.answers_json IS NULL
    AND NOT EXISTS (SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id)
  ORDER BY messages.ordinal DESC`;
const SQL_GIVEN = "SELECT handed_at FROM messages WHERE id = ?";
// A turn's message and the replies given with it are marked at the same time (`turn.handed`), so a
// retry finds those the attempt before it was given by its own message's mark. An answer goes too
// once it is in no turn at all: one an archive set aside (`setAside`), never one given in its turn.
// So does a person's message handed from the task straight to another bot, which no turn had.
// So is what was said in a bot team's open chat (`chat-note.ts`), whose line follows the message it
// goes with: given with that message each time it is, a new conversation of the same turn included.
// `givenLate` is the one condition for this and for whose words count in the turn (`SQL_WORDS_OF`).
const SQL_LATE_REPLIES = `SELECT late.* FROM turns
             JOIN messages AS asked ON asked.id = turns.message_id
             JOIN messages AS late ON late.task_id = turns.task_id
           WHERE turns.id = ?
             AND ${givenLate("late")}
             AND CASE WHEN ${isChatNote("late")}
               THEN late.handed_at IS NULL OR late.handed_at = asked.handed_at
               WHEN EXISTS (SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id)
               THEN late.handed_at IS NULL OR late.handed_at = asked.handed_at
               ELSE late.handed_at IS NULL AND late.ordinal < asked.ordinal END
           ORDER BY late.ordinal`;
const SQL_HELD_FILE = `SELECT files.* FROM files
             JOIN messages ON messages.id = files.message_id AND messages.task_id = files.task_id
           WHERE files.id = ? AND files.task_id = ? AND messages.by_client = 1 AND ${PERSON_WROTE}`;
const SQL_SENT_BY_CLIENT = "SELECT by_client FROM messages WHERE id = ?";
// A routine can fail before a reply. Other turns in the same chat aren't its runs.
const SQL_FAILED_ROUTINE_RUN = `SELECT 1 FROM turns JOIN messages ON messages.id = turns.message_id
  WHERE turns.status = 'failed' AND turns.failure_kind IS NOT 'machine-away'
    AND messages.check_in_id IS NOT NULL`;
// The task's first message says what the task is, so it moves only when the next is a person's too.
const SQL_OVERTAKEN = `SELECT 1 FROM messages AS own
  WHERE own.id = ? AND ${ownWords("own")}
    AND EXISTS (SELECT 1 FROM messages AS later
      WHERE later.task_id = own.task_id AND later.ordinal > own.ordinal
        AND later.source IS NULL
        AND (later.turn_id IS NOT NULL OR EXISTS (SELECT 1 FROM turns
          WHERE turns.task_id = own.task_id AND turns.message_id = later.id
            AND turns.started_at IS NOT NULL)))
    AND (EXISTS (SELECT 1 FROM messages AS earlier WHERE earlier.task_id = own.task_id
        AND earlier.ordinal < own.ordinal AND earlier.role = 'person')
      OR (SELECT ${ownWords("next")} FROM messages AS next WHERE next.task_id = own.task_id
        AND next.ordinal > own.ordinal ORDER BY next.ordinal LIMIT 1))`;
const SQL_BEGAN_WITH = `SELECT check_in_id FROM messages
           WHERE task_id = ? AND role = 'person' ORDER BY ordinal LIMIT 1`;
// Each part stops at the first message it needs. Only the last goes through what was brought over.
const ABOVE = "FROM messages WHERE task_id = own.task_id AND ordinal < own.ordinal";
const SQL_NO_LINE = `SELECT
    (SELECT json_extract(line_json, '$.kind') = 'branched-from' ${ABOVE}
      ORDER BY ordinal DESC LIMIT 1)
    OR (SELECT via IS NOT NULL AND work IS NULL ${ABOVE} AND role = 'person'
      ORDER BY ordinal DESC LIMIT 1)
    OR (EXISTS (SELECT 1 ${ABOVE} AND source >= 'import-line:' AND source < 'import-line;')
      AND NOT EXISTS (SELECT 1 ${ABOVE} AND role = 'person' AND NOT ${BROUGHT_OVER})) AS yes
  FROM messages AS own WHERE id = ?`;
const SQL_BOT_SAID_SINCE = `SELECT 1 FROM messages
  WHERE task_id = ? AND role = 'bot' AND ordinal > ? LIMIT 1`;
/** `unknownSince` of a message, but for one brought over, which reads as the owner's. */
const UNKNOWN_WORDS = `(messages.source IS NULL
             AND ${unknownSince("messages.person_id", "messages.created_at")})`;
/** `unknownSince` of a reply a waiting call was given. */
const UNKNOWN_REPLY = unknownSince("handoffs.person_id", "handoffs.given_at");
// Whose words a message counts as holding: one from Slack or Discord, whose sender is known only
// by that service's word, counts as `SEVERAL` whoever sent it.
// `work`: when one that may start real work (`chat/work.ts`) counts as its sender's after all.
const whose = (work = "0") =>
  `CASE WHEN messages.via IS NULL OR (messages.work IS NOT NULL AND ${work})
     THEN messages.person_id ELSE '${SEVERAL}' END`;
const WHOSE = whose();
// Its key is kept from the first such message on, as its words may stay in other chats once its own
// is deleted.
const SQL_HEARD_SERVICE = `SELECT 1 FROM meta WHERE key = '${HEARD_SERVICE}'`;
const SQL_VIA = "SELECT via FROM messages WHERE task_id = ? AND via IS NOT NULL LIMIT 1";
// Whose real work a message started, and whether it still may be: its link still has it on under the
// number the message came under, and is still a private place of a person who may have one. None may
// while the bot's settings file can't be opened (`bots/folder-held.ts`).
const SQL_WORK_OF = `SELECT messages.via, messages.person_id,
             (SELECT bot_id FROM tasks WHERE tasks.id = messages.task_id) AS bot_id, EXISTS (
             SELECT 1 FROM chat_events AS e JOIN chat_links AS l ON l.id = e.link_id
               JOIN tasks ON tasks.id = messages.task_id
             WHERE e.message_id = messages.id AND l.work = messages.work AND l.work % 2 = 1
               AND l.audience = 'private' AND ifnull(e.audience, 'private') = 'private'
               AND l.person_id = messages.person_id
               AND l.bot_id = tasks.bot_id
               AND (l.person_id = (SELECT value FROM meta WHERE key = '${LOCAL_PERSON}')
                 OR EXISTS (SELECT 1 FROM people WHERE people.id = l.person_id
                   AND role = 'owner' AND removed_at IS NULL))) AS holds
           FROM messages WHERE id = ? AND work IS NOT NULL`;
const SQL_SPEAKER = `SELECT person_id, ${allowedNow("messages")} AS allowed FROM messages WHERE id = ?`;
const HANDED = "(SELECT handed_at FROM messages WHERE id = ?2)";
// A late one there was no room for beside older ones the turn was given (`fitLateReplies`): it waits
// for a later turn, or did. It counts in this turn too, as that one can go on in the same session.
const LEFT_OUT = `(created_at <= ${HANDED}
                 AND (ordinal < (SELECT ordinal FROM messages WHERE id = ?2)
                   OR json_array_length(?3) > 1)
                 AND EXISTS (SELECT 1 FROM messages AS older WHERE older.task_id = ?1
                   AND older.id <> ?2 AND older.ordinal < messages.ordinal
                   AND older.handed_at = ${HANDED} AND ${givenLate("older")}))`;
// The turn's own message, every person's message in the turns given, and all its bot was given late:
// with its message, by the mark they share (`SQL_LATE_REPLIES`), and what was left out there; an
// answer that came back to a call of these turns and was given to a retry's call (`handoff.take`);
// and one a call waited for. Oldest first, each reply a call waited for at the end, under the id of
// the task that gave it.
const SQL_WORDS_OF = `SELECT id, ${whose("id = ?2")} AS person_id,
             ${allowedNow("messages")} AS allowed, by_client,
             id <> ?2 AND turn_id IS NULL AS late, ${PRESSED} AS pressed, ordinal,
             ${UNKNOWN_WORDS} AS unknown,
             CASE WHEN ${isChatNote("messages")} THEN json_extract(line_json, '$.said') END AS said
             FROM messages
           WHERE task_id = ?1 AND (id = ?2
             OR (role = 'person' AND turn_id IN (SELECT value FROM json_each(?3)))
             OR (${givenLate("messages")} AND (handed_at = ${HANDED} OR ${LEFT_OUT}
               OR (handed_at IS NOT NULL
                 AND from_task IN (SELECT task_id FROM handoffs WHERE tool = 'message_bot'
                   AND source_turn_id IN (SELECT value FROM json_each(?3)))))))
           UNION ALL SELECT task_id, person_id, ${allowedNow("handoffs")}, 0, 1, 0, NULL,
             ${UNKNOWN_REPLY}, NULL FROM handoffs
           WHERE reply_back = ${REPLY_GIVEN} AND source_turn_id IN (SELECT value FROM json_each(?3))
           ORDER BY ordinal NULLS LAST`;
// A message sent into a turn stays `steered` in it once given; an answer given in one never is.
const SQL_FIRST_MESSAGE = `SELECT COALESCE(first_message_id, id) AS first FROM messages
           WHERE task_id = ?1 AND (id = ?2
             OR (by_client = 1 AND status = 'steered' AND handed_at IS NOT NULL
               AND turn_id IN (SELECT value FROM json_each(?3))))
           ORDER BY id = ?2, ordinal DESC LIMIT 1`;
const SQL_TASKS_STARTED = "SELECT tasks FROM message_starts WHERE first_message_id = ?";
const SQL_TEAM = "SELECT 1 FROM people LIMIT 1";
const SQL_TEAM_SINCE = "SELECT added_at AS at FROM people ORDER BY rowid LIMIT 1";
const SQL_SEVERAL = "SELECT 1 FROM people WHERE removed_at IS NULL LIMIT 1";
const SQL_PERSON = "SELECT name, role, removed_at FROM people WHERE id = ?";
const SQL_PEOPLE =
  "SELECT id, name, role FROM people WHERE removed_at IS NULL ORDER BY added_at, rowid";
// A branch line keeps whose words counted even when the original messages fell outside the copy.
const HAS_WORDS = `(role = 'person' OR from_task IS NOT NULL
  OR (role = 'system' AND json_extract(line_json, '$.kind') = 'branched-from'))`;
// For real work a message from a service counts as its sender's also where it only got an answer, as
// one they sent from elsewhere does: someone else's words in it are told of by `outside`.
const SQL_PEOPLE_IN = `SELECT CASE WHEN messages.via IS NULL OR ?2 = 1 THEN messages.person_id
             ELSE '${SEVERAL}' END AS person_id FROM messages
           WHERE task_id = ?1 AND ${HAS_WORDS} AND NOT ${PRESSED}
             AND (person_id IS NOT NULL OR ${UNKNOWN_WORDS})
           UNION SELECT person_id FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND (person_id IS NOT NULL OR ${UNKNOWN_REPLY})
           UNION SELECT '${SEVERAL}' FROM tasks WHERE id = ?1 AND outside IS NOT NULL`;
// The device of a person's message is in its event alone; one handed to another bot came with the
// message it was, by the same command. A chat's words told to another bot are several devices'.
const SQL_UNKNOWN_FROM = `SELECT CASE WHEN messages.line_json IS NULL THEN (
             SELECT json_extract(events.payload_json, '$.speaker.device') FROM events
             WHERE events.command_id = messages.command_id AND events.kind = 'message.sent'
               AND json_extract(events.payload_json, '$.byClient') = 1 LIMIT 1) END AS device
           FROM messages
           WHERE task_id = ?1 AND (role = 'person' OR from_task IS NOT NULL) AND NOT ${PRESSED}
             AND ${WHOSE} IS NULL AND ${UNKNOWN_WORDS}
           UNION SELECT NULL FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND person_id IS NULL AND ${UNKNOWN_REPLY}`;
const SQL_MESSAGES_BY_ROLE = `SELECT id FROM messages WHERE task_id = ?1 AND (
             (json_extract(line_json, '$.kind') = 'bot-moved'
              AND COALESCE(json_extract(line_json, '$.from'), json_extract(line_json, '$.notYet')) IS NOT NULL)
             OR (source IS NOT NULL AND json_extract(line_json, '$.on') IS NOT NULL)
             OR links_json IS NOT NULL
             OR id IN (SELECT message_id FROM turns WHERE task_id = ?1 AND status = 'queued'))`;
const SQL_TURNS_ASKING = "SELECT turn_id AS id FROM requests WHERE task_id = ? AND status = 'open'";
const SQL_FAILURES = `SELECT id, failure_message AS why FROM turns WHERE task_id = ?
             AND status = 'failed' AND failure_message IS NOT NULL`;
const SQL_ROLE_SINCE = `SELECT 1 FROM events WHERE task_id IS NULL AND sequence > ?
             AND kind = 'person.role.changed'
             AND json_extract(payload_json, '$.personId') = ? LIMIT 1`;
const SQL_ENDED_BY_DEVICE = `SELECT person_id FROM messages WHERE task_id = ?
             AND json_extract(line_json, '$.kind') = 'accounts-ended'
             AND json_extract(line_json, '$.device') IS NOT NULL`;
// Any words not known to be the person's: another's, nobody's, from a service, or carried for them
// with such words behind (`unproven`; not kept for what is from before it was). One read of another
// chat by any run of the task counts too, and a name someone else gave the task, which its bot is
// told. An answer that only chose an option is among them here.
const SQL_NOT_FROM = `SELECT 1 FROM messages
           WHERE task_id = ?1 AND ${HAS_WORDS}
             AND (${WHOSE} IS NOT ?2 OR (by_client IS NOT 1 AND unproven IS NOT 0))
           UNION ALL SELECT 1 FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND (person_id IS NOT ?2 OR unproven IS NOT 0)
           UNION ALL SELECT 1 FROM turns
           WHERE task_id = ?1 AND (read_unproven > 0 OR read_service = 1)
           UNION ALL SELECT 1 FROM tasks
           WHERE id = ?1 AND title_person IS NOT NULL AND title_person IS NOT ?2
           LIMIT 1`;
// Whose words it finds must count in `SQL_PEOPLE_IN` too, which closes the accounts there. The first
// turn is the one with the lowest row: a queued one that is taken back is gone, and one that another is
// sent ahead of comes after it. A turn whose agent was given its message is never removed.
const SQL_BEGUN_BY_OTHER = `SELECT 1 FROM messages
             JOIN people ON people.id = messages.person_id
             JOIN tasks ON tasks.id = messages.task_id
           WHERE messages.id = (SELECT message_id FROM turns WHERE task_id = ?1
               ORDER BY turns.rowid LIMIT 1)
             AND messages.task_id = ?1 AND messages.role = 'person' AND messages.via IS NULL
             AND NOT ${PRESSED} AND (messages.by_client = 1 OR messages.unproven = 0)
             AND tasks.source IS NULL AND NOT EXISTS (SELECT 1 FROM messages AS brought
               WHERE brought.task_id = ?1 AND brought.source IS NOT NULL)`;
const SQL_TITLE = "SELECT title_person, title_source FROM tasks WHERE id = ?";
const SQL_REACTIONS = `SELECT id, reactions_json FROM messages
           WHERE id IN (SELECT value FROM json_each(?)) AND reactions_json IS NOT NULL`;
const SQL_CHATS_FROM = "SELECT id, person_id FROM tasks WHERE person_id IS NOT NULL";
// `sent_by`: the person a message is of, also one from Slack or Discord, as its link has it.
// Old answers and both sides of a handoff also have by_client. Only the receipt proves the send.
const SQL_WRITERS = `SELECT id, ${WHOSE} AS person_id, person_id AS sent_by, ${PERSON_WROTE} AS wrote,
             ${UNKNOWN_WORDS} AS unknown, source, line_json,
             CASE WHEN by_client = 1 AND person_id IS NOT NULL THEN EXISTS (
               SELECT 1 FROM receipts WHERE command_id = messages.command_id AND status = 'accepted'
                 AND ((kind = 'message.send' AND json_extract(made_json, '$[0]') = messages.id)
                   OR (kind = 'task.create' AND json_extract(made_json, '$[0]') = messages.task_id
                     AND json_extract(made_json, '$[1]') = messages.id))
             ) END AS direct
           FROM messages WHERE id IN (SELECT value FROM json_each(?))`;
const SQL_MEMBERS_IN = `SELECT ${WHOSE} AS person_id FROM messages WHERE task_id = ?1
             AND ${allowedNow("messages")} = 'operate' AND NOT ${PRESSED}
             AND (?2 = 0 OR NOT ${STOPPED_UNGIVEN})
           UNION SELECT person_id FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND ${allowedNow("handoffs")} = 'operate'`;
// The engine's own answer from an "Always allow" before is nobody's.
const SQL_DECIDED_BY = `SELECT DISTINCT answered_by FROM requests
           WHERE turn_id IN (SELECT value FROM json_each(?)) AND kind = 'approval'
             AND status = 'answered' AND answer_json IS NOT NULL
             AND json_extract(answer_json, '$.standing') IS NULL
             AND (answered_by IS NOT NULL OR ${unknownSince("answered_by", "answered_at")})`;
const SQL_USES_OWNERS = `SELECT 1 FROM connection_grants AS g
             JOIN connections AS c ON c.id = g.connection_id JOIN bots AS b ON b.id = g.bot_id
           WHERE b.id = ? AND c.state = 'connected'
             AND c.connected_by = (SELECT value FROM meta WHERE key = '${LOCAL_PERSON}')
             AND g.since >= MAX(b.bot_sequence, b.grant_since) LIMIT 1`;
// The copy a task keeps of a person's message handed to another bot shows its links, and reaches
// nothing: they were that bot's to read. Nor does a message stopped before its bot was given it.
const SQL_LINES_GOING_ON = "SELECT id, task_id, text FROM messages WHERE id >= ? AND id < ?";
const SQL_LINK_REACH = `SELECT link.value AS link FROM tasks
             JOIN messages ON messages.task_id = tasks.id AND ${PERSON_WROTE}
               AND messages.handed_to_json IS NULL AND NOT ${STOPPED_UNGIVEN}
             JOIN json_each(messages.links_json) AS link
           WHERE tasks.id = ? AND tasks.bot_id = ? AND tasks.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM bots WHERE bots.id = tasks.bot_id
               AND bots.status = 'removed')
             AND json_extract(link.value, '$.taskId') = ?`;
// A link on the copy of a message handed to another bot never reached this task's bot: nothing to tell.
const SQL_UNTOLD_UNLINKS = `SELECT messages.id, link.value AS link FROM messages
             JOIN json_each(messages.links_json) AS link
           WHERE messages.task_id = ? AND messages.handed_to_json IS NULL
             AND json_extract(link.value, '$.unlinkedAt') IS NOT NULL
             AND json_extract(link.value, '$.toldAt') IS NULL
           ORDER BY messages.ordinal, link.key`;
// A turn's note tells of one once, and marks it as given then.
const SQL_UNTOLD_LINES = `SELECT id FROM messages AS line
           WHERE task_id = ? AND source LIKE 'import-line:%' AND handed_at IS NULL
             AND EXISTS (SELECT 1 FROM messages AS here WHERE here.task_id = line.task_id
               AND here.source IS NULL AND here.role <> 'system' AND here.ordinal < line.ordinal)
           ORDER BY ordinal`;

/**
 * Reads the state rows; it has no way to write them. `pendingMail`: the live calls waiting on an
 * email's card, by its request's id, which name the account the card itself doesn't. `modelsThere`:
 * what the programs on other computers list, as those said last. `pendingDrafts`: as `pendingMail`,
 * of a draft's card.
 */
export function stateView(
  db: DatabaseSync,
  botsRoot?: string,
  pendingMail: ReadonlyMap<string, { turnId: string; connectionId: string }> = new Map(),
  modelsThere: ModelsThere = () => undefined,
  pendingDrafts: ReadonlyMap<
    string,
    { turnId: string; botId: string; connectionId: string }
  > = new Map(),
  movingBots: ReadonlySet<string> = new Set(),
): StateView {
  const turns = turnView(db);
  const beganWith = (taskId: string): string | null => {
    const id = stmt(db, SQL_BEGAN_WITH).get(taskId)?.check_in_id;
    return id == null ? null : String(id);
  };
  return {
    modelsThere,
    movingBots,
    get engineId() {
      return readMeta(db, ENGINE_ID) ?? "";
    },
    firstSuggestions: () => firstSuggestions(db),
    task(id) {
      const row = stmt(db, SQL_TASK_BY_ID).get(id);
      return row === undefined ? undefined : toTask(row);
    },
    noBriefTurns(ids) {
      const rows = stmt(
        db,
        `SELECT id FROM turns WHERE id IN (SELECT value FROM json_each(?))
           AND ${noBriefSql}`,
      ).all(JSON.stringify(ids));
      return new Set(rows.map((row) => String(row.id)));
    },
    chain(taskId) {
      return chainOf(stmt(db, SQL_TASK_CHAIN).get(taskId)?.chain_json);
    },
    mainTask(botId) {
      const row = stmt(db, SQL_MAIN_TASK).get(botId);
      return row === undefined ? undefined : toTask(row);
    },
    tasksOnTheirOwn: (botId) =>
      stmt(db, SQL_ON_THEIR_OWN)
        .all(botId)
        .map((row) => String(row.id)),
    messages(taskId) {
      const rows = stmt(db, SQL_MESSAGES_BY_TASK).all(taskId);
      return toMessages(db, rows);
    },
    saidIn: ({ id, taskId }) => toMessages(db, stmt(db, SQL_SAID_IN).all(taskId, id)),
    lastSaid(taskId, except, most) {
      const finished = stmt(db, SQL_LAST_FINISHED).all(taskId, except, most + 1);
      const last = finished.slice(0, most);
      const rows = stmt(db, SQL_LAST_SAID).all(
        taskId,
        JSON.stringify(last.map((turn) => turn.message_id)),
        JSON.stringify(last.map((turn) => turn.id)),
      );
      return { messages: toMessages(db, rows), earlier: finished.length > last.length };
    },
    branchMessages(taskId, through, reset, limit) {
      const rows = db
        .prepare(`SELECT *, ${allowedNow("messages")} AS effective FROM messages
        WHERE task_id = ? AND ordinal <= ? AND source IS NULL AND from_task IS NULL
          AND ((role = 'person' AND handed_at IS NOT NULL AND from_bot IS NULL
                AND handed_to_json IS NULL AND check_in_id IS NULL
                AND id NOT IN (SELECT value FROM json_each(?)))
            OR (role = 'bot' AND ordinal > ? AND status = 'whole' AND COALESCE(progress, 0) = 0
                AND (turn_id IS NULL OR EXISTS (SELECT 1 FROM turns
                     WHERE turns.id = messages.turn_id AND turns.status = 'finished'))))
        ORDER BY ordinal DESC LIMIT ?`)
        .all(taskId, through, JSON.stringify([...turns.waitingMessages(taskId)]), reset, limit);
      return rows.reverse().map((row) => ({
        message: toMessage(row, EMPTY_STATES, EMPTY_LINKS),
        speaker: speakerFrom({
          person_id: row.person_id,
          allowed: row.effective,
          unproven: row.unproven,
        }),
      }));
    },
    overtaken: (messageId) => stmt(db, SQL_OVERTAKEN).get(messageId) !== undefined,
    ownMessages: (taskId) => toMessages(db, stmt(db, SQL_OWN_MESSAGES).all({ taskId })),
    ownAsked: (taskId, except, most) =>
      Number(stmt(db, SQL_OWN_ASKED).get({ taskId, except, most })?.count),
    heardIn: (taskId) => stmt(db, SQL_HEARD_IN).get(taskId) !== undefined,
    messageBotReply(sourceTaskId, taskId) {
      return answerOf(toMessages(db, stmt(db, SQL_MESSAGE_BOT_REPLY).all(sourceTaskId, taskId)));
    },
    message(id) {
      const row = stmt(db, SQL_MESSAGE_BY_ID).get(id);
      return row === undefined ? undefined : toMessages(db, [row])[0];
    },
    computersGoingOn() {
      return [GOES_ON, REMOVE_GOES_ON]
        .flatMap((prefix) => stmt(db, SQL_LINES_GOING_ON).all(prefix, `${prefix}\uffff`))
        .map((row) => ({
          id: String(row.id),
          taskId: String(row.task_id),
          text: String(row.text),
        }));
    },
    receipt(commandId) {
      const row = stmt(db, SQL_RECEIPT).get(commandId);
      return row === undefined
        ? undefined
        : {
            kind: String(row.kind),
            status: row.status === "refused" ? "refused" : "accepted",
            made: JSON.parse(String(row.made_json)) as string[],
            acceptedAt: Number(row.accepted_at),
            resultSequence: Number(row.result_sequence),
          };
    },
    startOf(messageId) {
      // Read through the partial index migration 40 made, never a scan of the receipts.
      const row = stmt(db, SQL_START_OF).get(messageId);
      return row === undefined ? undefined : (JSON.parse(String(row.made_json)) as string[]);
    },
    personWrote(id) {
      return stmt(db, SQL_PERSON_WROTE).get(id) !== undefined;
    },
    queuedForSettle(taskId) {
      return stmt(db, SQL_QUEUED_FOR_SETTLE)
        .all(taskId)
        .map((row) => String(row.id));
    },
    given(id) {
      const row = stmt(db, SQL_GIVEN).get(id);
      return row?.handed_at != null;
    },
    lateReplies: (turnId) => toMessages(db, stmt(db, SQL_LATE_REPLIES).all(turnId)),
    heldFile(taskId, id) {
      const row = stmt(db, SQL_HELD_FILE).get(id, taskId);
      return row === undefined ? undefined : toStored(row);
    },
    sentByClient(id) {
      return stmt(db, SQL_SENT_BY_CLIENT).get(id)?.by_client === 1;
    },
    begunByPerson(taskId) {
      const row = stmt(db, SQL_TASK_BY_ID).get(taskId);
      if (row === undefined) return false;
      const { isMain, startedBy } = toTask(row);
      return isMain || (startedBy === null && beganWith(taskId) === null);
    },
    beganWith,
    saidWithout: (botId) => readMeta(db, saidWithoutOf(botId)),
    speakerOf(id) {
      return speakerFrom(stmt(db, SQL_SPEAKER).get(id));
    },
    wordsOf({ taskId, messageId }, turnIds) {
      return stmt(db, SQL_WORDS_OF)
        .all(taskId, messageId, JSON.stringify(turnIds))
        .map((row) => ({
          ...speakerFrom(row),
          id: String(row.id),
          byClient: row.by_client === 1,
          late: row.late === 1,
          pressed: row.pressed === 1,
          unknown: row.unknown === 1,
          ...(row.said != null && { said: JSON.parse(String(row.said)) as SaidThere }),
        }));
    },
    firstMessage({ taskId, messageId }, turnIds) {
      const row = stmt(db, SQL_FIRST_MESSAGE).get(taskId, messageId, JSON.stringify(turnIds));
      return row === undefined ? messageId : String(row.first);
    },
    tasksStarted(id) {
      return Number(stmt(db, SQL_TASKS_STARTED).get(id)?.tasks ?? 0);
    },
    ownerPerson() {
      return readMeta(db, LOCAL_PERSON) ?? null;
    },
    team: () => stmt(db, SQL_TEAM).get() !== undefined,
    teamSince: () => {
      const at = stmt(db, SQL_TEAM_SINCE).get()?.at;
      return at == null ? undefined : Number(at);
    },
    severalPeople: () => stmt(db, SQL_SEVERAL).get() !== undefined,
    person(id) {
      const row = stmt(db, SQL_PERSON).get(id);
      if (row === undefined) return undefined;
      return { name: String(row.name), role: row.role as Role, removed: row.removed_at !== null };
    },
    people: () =>
      stmt(db, SQL_PEOPLE)
        .all()
        .map((row) => ({
          id: String(row.id),
          name: String(row.name),
          role: row.role as Role,
        })),
    unknownFrom: (taskId) =>
      stmt(db, SQL_UNKNOWN_FROM)
        .all(taskId)
        .map(({ device }) => (device === null ? null : String(device))),
    endedByDevice(taskId) {
      const id = stmt(db, SQL_ENDED_BY_DEVICE).get(taskId)?.person_id;
      return id == null ? undefined : String(id);
    },
    saidByRole: (taskId) => [
      ...stmt(db, SQL_MESSAGES_BY_ROLE)
        .all(taskId)
        .map(({ id }) => String(id)),
      ...stmt(db, SQL_TURNS_ASKING)
        .all(taskId)
        .map(({ id }) => String(id)),
      ...stmt(db, SQL_FAILURES)
        .all(taskId)
        .filter(({ why }) => forOthers(String(why)) !== why)
        .map(({ id }) => String(id)),
    ],
    roleChangedSince: (person, sequence) =>
      stmt(db, SQL_ROLE_SINCE).get(sequence, person) !== undefined,
    deviceName(id) {
      const row = stmt(db, "SELECT name FROM devices WHERE id = ?").get(id);
      return row === undefined ? undefined : String(row.name);
    },
    ownerName: () => ownerName(db),
    peopleIn: (taskId, forWork = false) =>
      stmt(db, SQL_PEOPLE_IN)
        .all(taskId, forWork ? 1 : 0)
        .map((row) => speakerFrom(row).person),
    begunByOther: (taskId) => stmt(db, SQL_BEGUN_BY_OTHER).get(taskId) !== undefined,
    allFrom: (taskId, person) => stmt(db, SQL_NOT_FROM).get(taskId, person) === undefined,
    namedFrom(taskId, person) {
      const row = stmt(db, SQL_TITLE).get(taskId);
      if (row?.title_person != null) return row.title_person === person;
      const words = stmt(db, SQL_NOT_FROM).get(taskId, person) === undefined;
      // A person typed these, for the chat or for its team, and nobody known did.
      const typed = row?.title_source === "person" || row?.title_source === "team";
      return row !== undefined && !typed && words;
    },
    heardService: () => stmt(db, SQL_HEARD_SERVICE).get() !== undefined,
    othersFiles: () => othersFiles(db),
    chatService(taskId) {
      const via = stmt(db, SQL_VIA).get(taskId)?.via;
      return via == null ? undefined : (via as ChatService);
    },
    readService: (turnId) =>
      stmt(db, "SELECT 1 FROM turns WHERE id = ? AND read_service = 1").get(turnId) !== undefined,
    readOthers: (turnId) => {
      const read = stmt(db, "SELECT read_unproven FROM turns WHERE id = ?").get(turnId);
      const kept = Number(read?.read_unproven ?? 0);
      return kept >= READ_MEMBERS ? "operate" : kept >= READ_OTHERS ? "manage" : undefined;
    },
    usedAccount: (turnId) =>
      stmt(db, "SELECT 1 FROM turns WHERE id = ? AND used_account = 1").get(turnId) !== undefined,
    workOf(messageId) {
      const row = stmt(db, SQL_WORK_OF).get(messageId);
      if (row === undefined) return undefined;
      const { via, person_id: person, bot_id: botId } = row;
      const holds = row.holds === 1 && folderHeld(db, String(botId)) === undefined;
      return { service: via as ChatService, person: String(person), holds };
    },
    outside(taskId) {
      const row = stmt(db, "SELECT outside FROM tasks WHERE id = ?").get(taskId);
      return (row?.outside ?? undefined) as Outside | undefined;
    },
    chatFrom(taskId) {
      const person = stmt(db, "SELECT person_id FROM tasks WHERE id = ?").get(taskId)?.person_id;
      return person == null ? null : String(person);
    },
    askingFrom: (taskId, takes) => askingFrom(db, taskId, takes),
    unreadOf: (person) => unreadOf(db, person),
    failedRoutineRun: (turnId) =>
      stmt(db, `${SQL_FAILED_ROUTINE_RUN} AND turns.id = ?`).get(turnId) !== undefined,
    newsAfter: (taskId, sequence) =>
      stmt(
        db,
        `SELECT 1 FROM events WHERE task_id = ? AND sequence > ?
           AND (kind IN ('bot.message', 'message.sent', 'file.sent', 'request.changed')
             OR (kind = 'turn.ended' AND EXISTS (
               ${SQL_FAILED_ROUTINE_RUN} AND turns.id = json_extract(events.payload_json, '$.turnId')
             ))) LIMIT 1`,
      ).get(taskId, sequence) !== undefined,
    atRest: (taskIds, now) => atRest(db, taskIds, now),
    saidAfter: (sequence, where) => saidAfter(db, sequence, where),
    reactionsOn: (messageIds) =>
      new Map(
        stmt(db, SQL_REACTIONS)
          .all(JSON.stringify(messageIds))
          .map((row) => [String(row.id), keptReactions(row.reactions_json)]),
      ),
    chatsFrom: () =>
      new Map(
        stmt(db, SQL_CHATS_FROM)
          .all()
          .map((row) => [String(row.id), String(row.person_id)]),
      ),
    writersOf(messageIds) {
      const owner = readMeta(db, LOCAL_PERSON) ?? null;
      return new Map(
        stmt(db, SQL_WRITERS)
          .all(JSON.stringify(messageIds))
          .map((row) => {
            const { person } = speakerFrom(row);
            const by = row.sent_by == null ? null : String(row.sent_by);
            const sender = by ?? (row.unknown === 1 ? null : owner);
            const moved = keptWriter(row);
            const wrote = row.wrote === 1 || (moved !== undefined && ownersOwn(moved));
            const owners = person === null ? row.unknown !== 1 : person === owner;
            return [
              String(row.id),
              {
                person,
                sender: wrote ? sender : undefined,
                owners,
                directInstruction: row.direct === 1,
                ...(moved && { moved }),
              },
            ];
          }),
      );
    },
    sentAgain: (messageId) => sentAgain(db, messageId),
    againById: (taskId, commandId) => againById(db, taskId, commandId),
    repeatsAnswer: (messageIds) => repeatsAnswer(db, messageIds),
    broughtFrom: (taskId) => broughtFrom(db, taskId),
    anewFrom: (taskId) => anewFrom(db, taskId),
    lineFor(taskId, messageId) {
      const from = anewFrom(db, taskId);
      return {
        noLine: stmt(db, SQL_NO_LINE).get(messageId)?.yes === 1,
        anew: from !== undefined && stmt(db, SQL_BOT_SAID_SINCE).get(taskId, from) === undefined,
      };
    },
    membersIn: (taskId, butStopped = false) =>
      stmt(db, SQL_MEMBERS_IN)
        .all(taskId, butStopped ? 1 : 0)
        .map((row) => speakerFrom(row).person),
    decidedBy: (turnIds) =>
      stmt(db, SQL_DECIDED_BY)
        .all(JSON.stringify(turnIds))
        .map((row) => (row.answered_by == null ? null : String(row.answered_by))),
    folderHeld: (botId) => folderHeld(db, botId),
    usesOwnersAccounts: (botId) => stmt(db, SQL_USES_OWNERS).get(botId) !== undefined,
    linkReach(botId, taskId, linkedId) {
      const links = stmt(db, SQL_LINK_REACH)
        .all(taskId, botId, linkedId)
        .map((row) => JSON.parse(String(row.link)) as KeptLink);
      if (links.length === 0) return undefined;
      const states = linkStates(db, [linkedId]);
      // Another message that still links it keeps the reach.
      const each = links.map((link) => linkStateOf(link, states));
      return each.find((state) => state !== "unlinked") ?? "unlinked";
    },
    linkState: (taskId) => linkStates(db, [taskId]).get(taskId) ?? "gone",
    untoldUnlinks(taskId) {
      return stmt(db, SQL_UNTOLD_UNLINKS)
        .all(taskId)
        .map((row) => {
          const { taskId: linked, name } = JSON.parse(String(row.link)) as KeptLink;
          return { messageId: String(row.id), taskId: linked, name };
        });
    },
    untoldLines: (taskId) =>
      stmt(db, SQL_UNTOLD_LINES)
        .all(taskId)
        .map((row) => String(row.id)),
    ...turns,
    detachedWrite(messageId) {
      const kept = readMeta(db, DETACHED_WRITE + messageId);
      if (kept === undefined) return undefined;
      return JSON.parse(kept) as { id: string | null; taskId: string };
    },
    detachedTeam(taskId, messageId) {
      const kept = readMeta(db, DETACHED_TEAM + taskId);
      if (kept === undefined) return undefined;
      const { message, id, chat } = JSON.parse(kept) as {
        message: string;
        id: string | null;
        chat: string;
      };
      return message === messageId ? { id, taskId: chat } : undefined;
    },
    waitingMail: (connectionId) =>
      [...pendingMail].flatMap(([id, mail]) => {
        if (mail.connectionId !== connectionId) return [];
        const request = turns.request(mail.turnId, id);
        return request?.status === "open" && request.action?.mail?.state === "waiting"
          ? [request]
          : [];
      }),
    draftsWithoutAccess: () =>
      [...pendingDrafts].flatMap(([id, { turnId, botId, connectionId }]) => {
        const request = turns.request(turnId, id);
        if (request?.status !== "open") return [];
        const use = connectionView(db).grantUse(connectionId, botId, "draft", true);
        // One whose bot's settings file can't be opened keeps its access: a yes meanwhile saves nothing.
        return use === "allow" || use === "held" ? [] : [request];
      }),
    unansweredMail: () =>
      db
        .prepare(
          `SELECT * FROM requests WHERE status = 'open'
             AND json_extract(action_json, '$.mail.state') = 'waiting' ORDER BY rowid`,
        )
        .all()
        .map(toRequest),
    ownersCards: () =>
      db
        .prepare(
          `SELECT DISTINCT task_id FROM requests WHERE status = 'open'
             AND json_extract(action_json, '$.byOwner') = 1`,
        )
        .all()
        .map((row) => String(row.task_id)),
    ...retryView(db),
    heldTo: (turnId) => heldTo(db, turnId),
    beganHeld: (turnId) => beganHeld(db, turnId),
    sentFor: (turnId) => sentFor(db, turnId),
    sendsFor: (taskId, botId) => sendsFor(db, taskId, botId),
    steerSentFor: (messageId) => steerSentFor(db, messageId),
    beganOn: (turnId) => beganOn(db, turnId),
    startsOn: (turnId, begins) => startsOn(db, turnId, begins),
    heldRun: (taskId, commandId) => heldRun(db, taskId, commandId),
    ...runLimitView(db),
    ...weekLimitView(db),
    ...botView(db, botsRoot),
    ...makeView(db),
    ...botTeamView(db),
    ...botTeamChatView(db),
    ...appView(db),
    ...widgetView(db),
    ...importView(db),
    ...toolView(db),
    ...putView(db),
    ...checkInView(db),
    ...briefView(db),
    ...callView(db),
    ...connectionView(db),
    ...subscriptionView(db),
    ...settingsView(db),
    ...t3View(db),
    ...settingChangeView(db),
    ...askedUpdateView(db),
    ...changesView(db),
    ...deletedView(db),
  };
}

const text = (event: StoredEvent, key: string): string => {
  const value = event.payload[key];
  if (typeof value !== "string") throw new Error(`${event.kind} has no ${key}`);
  return value;
};

function touchTask(db: DatabaseSync, event: StoredEvent): void {
  // The line under an imported chat is no activity there: the chat keeps its own time.
  const { line } = event.payload as { line?: { kind?: unknown } | null };
  const changed = db
    .prepare(
      `UPDATE tasks SET last_sequence = ?1,
         updated_at = CASE WHEN ?2 AND imported = 1 THEN updated_at ELSE ?3 END WHERE id = ?4`,
    )
    .run(event.sequence, line?.kind === "fresh-start" ? 1 : 0, event.occurredAt, event.taskId);
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

/**
 * Turn events only a person's command makes: the task they touch is read for them. Not one a Stop of
 * another task's turn made (`stoppedFrom`), nor a program's late answer (`message.answered-late`),
 * nor what makes room for a message that comes back from its run (`automatic`): that task is left
 * read or unread as it was.
 */
const PERSON_TURN_EVENTS = [
  "turn.stopping",
  "turn.cancelled",
  "message.steered",
  "turn.moved-first",
  "request.answered",
  "request.skipped",
];

/** A `message.sent` event's `handedTo`, as its row keeps it; undefined for none. */
function keptHandedTo(given: unknown): KeptHandedTo | undefined {
  if (typeof given !== "object" || given === null) return undefined;
  const { botId, taskId } = given as Record<string, unknown>;
  return typeof botId === "string" && typeof taskId === "string" ? { botId, taskId } : undefined;
}

/**
 * The hand-off of a person's message to another bot: bound to that message, with no turn behind
 * it, and to the first turn of the task it started, which the same write made just before. Its
 * first answer comes back with no turn of its own (`reply_back` 2, as a reply whose wait ended).
 */
function handOff(db: DatabaseSync, event: StoredEvent, to: KeptHandedTo): void {
  const first = db
    .prepare("SELECT id FROM turns WHERE task_id = ? ORDER BY rowid LIMIT 1")
    .get(to.taskId);
  if (first === undefined) throw new Error(`${event.kind} hands its message to no turn`);
  db.prepare(
    `INSERT INTO handoffs (task_id, source_task_id, source_turn_id, source_message_id, tool,
       bot_id, turn_id, reply_back)
     VALUES (?, ?, NULL, ?, 'person', ?, ?, 2)`,
  ).run(to.taskId, event.taskId, text(event, "messageId"), to.botId, String(first.id));
}

const DETACHED_WRITE = "detached-write:";
const DETACHED_TEAM = "detached-team:";

/**
 * A helper keeps its first message and any retry of it when the task that asked goes
 * away. Before losing the handoff and its source turn, keep just the ids that bind
 * that message to a team routine. Later messages in the same task are independent.
 */
function keepTeamOrigins(db: DatabaseSync, tasks: string, id: string): void {
  const helpers = db.prepare(
    `SELECT h.task_id, h.turn_id, t.message_id FROM handoffs h
     JOIN turns t ON t.id = h.turn_id AND t.task_id = h.task_id
     WHERE h.source_task_id IN (${tasks}) AND h.source_turn_id IS NOT NULL`,
  );
  let state: StateView | undefined;
  for (const row of helpers.all(id)) {
    state ??= stateView(db);
    const source = scheduledTeamOf(state, String(row.turn_id));
    if (!source) continue;
    const kept = { message: row.message_id, id: source.id, chat: source.taskId };
    writeMeta(db, DETACHED_TEAM + row.task_id, JSON.stringify(kept));
  }
  // A task can receive several follow-ups, even from different turns of the same
  // sender. Only a message_task receipt identifies which turn sent each one.
  const writes = db.prepare(
    `SELECT id FROM messages WHERE from_task IN (${tasks}) AND task_id NOT IN (${tasks})
       AND role = 'person' AND from_bot IS NOT NULL AND check_in_id IS NULL`,
  );
  for (const row of writes.all(id, id)) {
    state ??= stateView(db);
    const message = state.message(String(row.id));
    const sender = message && writtenFrom(state, message);
    if (!sender) continue;
    const source = scheduledTeamOf(state, sender.id);
    if (source) writeMeta(db, DETACHED_WRITE + row.id, JSON.stringify(source));
  }
  db.prepare(
    `DELETE FROM meta WHERE key IN (
       SELECT ? || id FROM messages WHERE task_id IN (${tasks}) AND from_task IS NOT NULL)`,
  ).run(DETACHED_WRITE, id);
  for (const row of db.prepare(`SELECT id FROM tasks WHERE id IN (${tasks})`).all(id))
    forgetLeadOnly(db, String(row.id));
  db.prepare(
    `DELETE FROM meta WHERE key IN (SELECT ? || id FROM tasks WHERE id IN (${tasks}))`,
  ).run(DETACHED_TEAM, id);
}

/** Built-in projectors, one an event kind. */
export const PROJECTORS: Record<string, Projector> = {
  "task.created"(db, event) {
    db.prepare(
      `INSERT INTO tasks (id, bot_id, title, title_source, status, created_at, updated_at,
         last_sequence, main, person_id, title_person)
       VALUES (?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.taskId,
      text(event, "botId"),
      text(event, "title"),
      text(event, "title") === ""
        ? null
        : event.payload.titleSource === "routine"
          ? "routine"
          : "person",
      event.occurredAt,
      event.occurredAt,
      event.sequence,
      event.payload.main === true ? 1 : 0,
      speakerColumns(db, event.payload.speaker)[0],
      titlePerson(db, event.payload.titledBy),
    );
  },
  "message.sent"(db, event) {
    countSend(db, event);
    const { missedRun, routineMade, runsUsed, change } = event.payload;
    const routine =
      routineMade == null ? missedRun : { kind: ROUTINE_MADE, ...(routineMade as Payload) };
    const weekLine = event.payload.weekLine as Message["weekLine"];
    const { chatGiven, chatNote } = event.payload;
    const line =
      event.payload.line ??
      event.payload.limitLowered ??
      event.payload.weekLowered ??
      event.payload.unfinished ??
      event.payload.t3Code ??
      event.payload.chatStopped ??
      event.payload.routineSkipped ??
      weekLine ??
      (chatGiven == null ? undefined : { ...(chatGiven as Payload), ...(chatNote as Payload) });
    const handed = keptHandedTo(event.payload.handedTo);
    const files = Array.isArray(event.payload.files) ? (event.payload.files as TaskFile[]) : [];
    // A link's state is the record's each time it is read: it is not kept.
    const links = Array.isArray(event.payload.links)
      ? (event.payload.links as TaskLink[]).map(({ taskId, name }): KeptLink => ({ taskId, name }))
      : [];
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, from_bot, created_at,
         ordinal, check_in_id, source, files_json, links_json, by_client, line_json, command_id,
         reply_json, calls_before, from_task, answers_json, quotes_json, call_id, missed_run_json,
         person_id, allowed, unproven, runs_used, first_message_id, handed_to_json, via, work, change_json, app_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      text(event, "messageId"),
      event.taskId,
      text(event, "role"),
      text(event, "text"),
      typeof event.payload.status === "string" ? event.payload.status : "sent",
      typeof event.payload.turnId === "string" ? event.payload.turnId : null,
      typeof event.payload.fromBot === "string" ? event.payload.fromBot : null,
      event.occurredAt,
      Number(event.payload.ordinal),
      typeof event.payload.checkInId === "string" ? event.payload.checkInId : null,
      typeof event.payload.source === "string" ? event.payload.source : null,
      files.length === 0 ? null : JSON.stringify(files),
      links.length === 0 ? null : JSON.stringify(links),
      event.payload.byClient === true ? 1 : 0,
      line == null ? null : JSON.stringify(line),
      // Only a message a client sent keeps the command that sent it.
      event.payload.byClient === true ? event.commandId : null,
      event.payload.replyTo == null ? null : JSON.stringify(event.payload.replyTo),
      typeof event.payload.callsBefore === "number" ? event.payload.callsBefore : null,
      typeof event.payload.fromTask === "string" ? event.payload.fromTask : null,
      answersOf(event.payload.answers),
      event.payload.quotes == null ? null : JSON.stringify(event.payload.quotes),
      callOf(event.payload.call),
      routine == null ? null : JSON.stringify(routine),
      ...speakerColumns(db, event.payload.speaker),
      typeof runsUsed === "number" ? runsUsed : null,
      typeof event.payload.firstMessageId === "string" ? event.payload.firstMessageId : null,
      handed === undefined ? null : JSON.stringify(handed),
      typeof event.payload.via === "string" ? event.payload.via : null,
      typeof event.payload.work === "number" ? event.payload.work : null,
      change == null ? null : JSON.stringify(change),
      typeof event.payload.app === "string" ? event.payload.app : null,
    );
    // Another task's words are someone else's there, its own bot's too: what it read isn't known here.
    // The engine's own word that a run there ended is nobody's.
    const elsewhere =
      typeof event.payload.fromTask === "string" && event.payload.unfinished === undefined;
    if (event.payload.others === true || elsewhere) broughtIn(db, String(event.taskId), "words");
    // What was read of a Google account there counts as read here. A line that gives a bot team's
    // open chat names the chats itself; a routine has a mark of its own.
    if (elsewhere && chatNote == null) passGoogleRead(db, event.payload.fromTask, event.taskId);
    passNamedReads(db, event);
    passGoogleRead(db, event.payload.checkInId, event.taskId);
    if (handed !== undefined) handOff(db, event, handed);
    if (typeof event.payload.via === "string") writeMeta(db, HEARD_SERVICE, 1);
    if (typeof event.payload.again === "string")
      keepAgain(db, text(event, "messageId"), event.payload.again);
    if (typeof event.payload.instruction === "boolean")
      keepInstruction(db, text(event, "messageId"), event.payload.instruction);
    copyFiles(db, event);
    linkFiles(db, text(event, "messageId"), files);
    touchTask(db, event);
    const { startsTurn } = event.payload;
    // A late message from another bot, or of a T3 Code thread, is news in its task, and so is its
    // bot's limit reached.
    // Returned answers of this bot follow the same read rule as its other answers, based on who
    // follows the task.
    const late =
      (typeof event.payload.fromTask === "string" || event.payload.t3Code != null) &&
      typeof startsTurn !== "string";
    if (weekLine !== undefined) keepWeekTold(db, weekLine, event.occurredAt);
    if (
      (late && event.payload.role === "person") ||
      typeof runsUsed === "number" ||
      weekLine !== undefined
    )
      markNews(db, String(event.taskId));
    // A check-in's message is sent by itself, and one from Slack or Discord is written there: not
    // by a person reading the task.
    const byPerson =
      event.payload.role === "person" &&
      event.payload.checkInId === undefined &&
      event.payload.via === undefined &&
      !late;
    // One a bot sent carries whose words it is from, who didn't read the task.
    const byClient = event.payload.byClient === true;
    if (byPerson)
      markRead(
        db,
        String(event.taskId),
        byClient && event.payload.speaker,
        byClient ? event.occurredAt : null,
      );
    if (typeof startsTurn !== "string") return;
    queueTurn(db, event, startsTurn, text(event, "messageId"));
    refreshTask(db, event);
  },
  /** A link of the message marked unlinked, with the time; nothing else of the message changes. */
  "message.unlinked"(db, event) {
    const messageId = text(event, "messageId");
    const linked = text(event, "taskId");
    const row = db.prepare("SELECT links_json FROM messages WHERE id = ?").get(messageId);
    if (row === undefined) throw new Error(`${event.kind} names no message`);
    const links = keptLinks(row).map((link) =>
      link.taskId === linked ? { ...link, unlinkedAt: event.occurredAt } : link,
    );
    db.prepare("UPDATE messages SET links_json = ? WHERE id = ?").run(
      JSON.stringify(links),
      messageId,
    );
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
    markRead(db, String(event.taskId), event.payload.speaker, event.occurredAt);
  },
  /** The people's reactions on the message, as they are now; none clears the column. */
  "message.reacted"(db, event) {
    const reactions = event.payload.reactions as KeptReaction[];
    const changed = db
      .prepare("UPDATE messages SET reactions_json = ? WHERE id = ? AND task_id = ?")
      .run(
        reactions.length === 0 ? null : JSON.stringify(reactions),
        text(event, "messageId"),
        event.taskId,
      );
    if (changed.changes !== 1) throw new Error(`${event.kind} names no message`);
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
  },
  ...TURN_PROJECTORS,
  /** The turn's input given to the agent's program, and the unlinks its note told. */
  "turn.handed"(db, event, beside) {
    TURN_PROJECTORS["turn.handed"]?.(db, event, beside);
    for (const { messageId, taskId } of event.payload.told as {
      messageId: string;
      taskId: string;
    }[]) {
      const row = db.prepare("SELECT links_json FROM messages WHERE id = ?").get(messageId);
      if (row === undefined) continue;
      const links = keptLinks(row).map((link) =>
        link.taskId === taskId ? { ...link, toldAt: event.occurredAt } : link,
      );
      db.prepare("UPDATE messages SET links_json = ? WHERE id = ?").run(
        JSON.stringify(links),
        messageId,
      );
    }
  },
  ...Object.fromEntries(
    PERSON_TURN_EVENTS.map((kind) => [
      kind,
      (db: DatabaseSync, event: StoredEvent, beside: Payload) => {
        TURN_PROJECTORS[kind]?.(db, event, beside);
        if (kind === "turn.cancelled" && event.payload.answerKept !== true) {
          const key = DETACHED_WRITE + text(event, "messageId");
          db.prepare("DELETE FROM meta WHERE key = ?").run(key);
        }
        // An answer given by what the person allowed for good: nobody was there.
        const nobody = (event.payload.answer as Payload | undefined)?.standing === true;
        if (
          typeof event.payload.stoppedFrom !== "string" &&
          event.payload.late !== true &&
          event.payload.automatic !== true
        )
          markRead(
            db,
            String(event.taskId),
            event.payload.speaker,
            nobody ? null : event.occurredAt,
          );
      },
    ]),
  ),
  ...TASK_PROJECTORS,
  ...PEOPLE_PROJECTORS,
  ...CHANGE_PROJECTORS,
  ...DELETED_PROJECTORS,
  ...BOT_PROJECTORS,
  "task.deleted"(db, event, beside) {
    keepTeamOrigins(db, "?", String(event.taskId));
    forgetAgain(db, "SELECT id FROM messages WHERE task_id = ?", String(event.taskId));
    TASK_PROJECTORS["task.deleted"]!(db, event, beside);
  },
  "bot.purged"(db, event, beside) {
    const its = "SELECT id FROM tasks WHERE bot_id = ?";
    keepTeamOrigins(db, its, String(event.payload.botId));
    forgetAgain(
      db,
      `SELECT id FROM messages WHERE task_id IN (${its})`,
      String(event.payload.botId),
    );
    BOT_PROJECTORS["bot.purged"]!(db, event, beside);
  },
  ...MAKE_PROJECTORS,
  ...LEARNED_PROJECTORS,
  ...PROPOSE_PROJECTORS,
  ...OWN_SETTING_PROJECTORS,
  ...MAC_ACCESS_PROJECTORS,
  ...MAC_LEVEL_PROJECTORS,
  ...RUN_SETTING_PROJECTORS,
  ...SETTING_CHANGE_PROJECTORS,
  ...BOT_COMMANDS_PROJECTORS,
  ...BOT_TEAM_PROJECTORS,
  ...BOT_TEAM_CHAT_PROJECTORS,
  ...APP_PROJECTORS,
  ...WIDGET_PROJECTORS,
  ...IMPORT_PROJECTORS,
  ...MOVE_PROJECTORS,
  ...TOOL_PROJECTORS,
  // A retry's change can remove its own queued turn: the task's status follows.
  ...Object.fromEntries(
    Object.entries(RETRY_PROJECTORS).map(([kind, project]) => [
      kind,
      (db: DatabaseSync, event: StoredEvent, beside: Payload) => {
        project(db, event, beside);
        refreshTask(db, event);
      },
    ]),
  ),
  ...PUT_PROJECTORS,
  ...CHECKIN_PROJECTORS,
  ...BRIEF_PROJECTORS,
  ...CALL_PROJECTORS,
  ...SUBSCRIPTION_PROJECTORS,
  ...CONNECTION_PROJECTORS,
  ...SETTINGS_PROJECTORS,
  ...T3_PROJECTORS,
};
