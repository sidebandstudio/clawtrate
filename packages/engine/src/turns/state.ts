import type { DatabaseSync } from "node:sqlite";
import { sendAgainPrefix } from "@clawtrate/core";
import { readMeta, writeMeta } from "../schema.ts";
import { PENDING_EFFECT, RUNNING_EFFECT } from "../effects.ts";
import { firstAnswer } from "../tasks/first-suggestions.ts";
import { stmt } from "../statements.ts";
import { GIVE_CONTROL } from "../bots/mac-level.ts";
import { STOP_ASKING } from "../bots/stop-asking.ts";
import { broughtByCalls, broughtByYes } from "../chat/tables.ts";
import { passGoogleRead } from "../connections/google-models.ts";
import { localPerson } from "../connections/record.ts";
import { callOf } from "../calls/record.ts";
import { ITEM_CHANGES_MAX, recordChanges } from "./changes.ts";
import { GAVE_UP, REPLY_GIVEN, TASK_ONLY } from "./task-result.ts";
import { speakerColumns } from "./speaker.ts";
import type {
  AgentRequest,
  AskedFile,
  ChatNote,
  FailureKind,
  Handoff,
  HandoffOutcome,
  HandoffStop,
  Payload,
  Projector,
  RetryWhy,
  SentFor,
  TurnRetry,
  StateView,
  StoredEvent,
  Turn,
  TurnAttempt,
  TurnStatus,
  TaskFile,
  WorkItem,
} from "../types.ts";
import { askedOfCall, keptInput, type Asked } from "./call-asked.ts";
import { keptMadeOn, readMadeOn } from "./made-on.ts";
import { conversationUsage, keepBegun, keepUsed } from "./usage.ts";
import { keepRunUse } from "./use.ts";
import { PROGRAM_ENDED_WAIT_MS } from "./recovery.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { STILL_ASKS } from "./still-asks.ts";
import { forgetAgain, passAgain } from "./again-kept.ts";
import { keepLeftOut } from "./left-out.ts";
import { runsOnOf } from "./runs-on.ts";
import { T3_CALL_OF_ITEM, toT3Call } from "../t3code/record.ts";
import {
  isMessageSendId,
  recoveryOf,
  runReport,
  serviceOfCall,
  type ReferenceRead,
  type MeantFor,
  type RequestAction,
  type TargetEnd,
  type TaskChange,
  type TurnRecovery,
  type FilesRefused,
} from "../wire/frames.ts";

type Row = Record<string, unknown>;

const orNull = <T>(value: unknown, as: (value: unknown) => T): T | null =>
  value === null || value === undefined ? null : as(value);

/**
 * Whether a turn's message was given to the agent's program (it has the handover mark), or the
 * turn has an item or a request: the one rule a turn's `handed` and `message.delete` go by.
 */
const HANDED = `(EXISTS (SELECT 1 FROM messages
    WHERE messages.id = turns.message_id AND messages.handed_at IS NOT NULL)
  OR EXISTS (SELECT 1 FROM items WHERE items.turn_id = turns.id)
  OR EXISTS (SELECT 1 FROM requests WHERE requests.turn_id = turns.id))`;

/**
 * Whether the message `messages` of the task `task` had a run, and each one it had was stopped before
 * a program was given it. It stays in the chat, and no bot has it. Sent again it has a run that
 * wasn't. For many messages `task` is a value and not `messages.task_id`: the task's runs are then
 * gone through once in all, and not for each message.
 */
export const stoppedUngivenIn = (task: string): string => `(messages.id IN (
    SELECT turns.message_id FROM turns WHERE turns.task_id = ${task} AND turns.status = 'stopped')
  AND messages.id NOT IN (SELECT turns.message_id FROM turns
    WHERE turns.task_id = ${task} AND (turns.status <> 'stopped' OR ${HANDED})))`;

/** What a Stop of the turn did to each run its `message_bot` calls started, in the order made. */
const HANDOFFS = `(SELECT json_group_array(json_object('taskId', task_id, 'botId', bot_id,
    'stop', stop)) FROM (SELECT task_id, bot_id, stop FROM handoffs
    WHERE handoffs.source_turn_id = turns.id AND stop IS NOT NULL ORDER BY rowid))`;

/**
 * The latest attempt at what the handoff `h` asked for: its first turn, or the last retry of it
 * after a plan's limit (`askedInTeam`).
 */
export const latestAttempt = (h: string) => `(SELECT latest.id FROM turns AS first
    JOIN turns AS latest ON latest.task_id = first.task_id AND latest.message_id = first.message_id
    WHERE first.id = ${h}.turn_id ORDER BY latest.rowid DESC LIMIT 1)`;

/** A reply to a person's handoff `h` must have come back to the chat that asked. */
export const HANDED_REPLY = `EXISTS (SELECT 1 FROM messages
  WHERE messages.task_id = h.source_task_id AND messages.from_task = h.task_id)`;

// SQLite trims only spaces by default. Match String.trim() in message_bot and replyWords.
const REPLY_WHITESPACE =
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007" +
  "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

/** In SQL, whether the bot said any words in the run `turn` of the task `task`. */
export const saidWords = (task: string, turn: string) => `EXISTS (SELECT 1 FROM messages m
  WHERE m.task_id = ${task} AND m.turn_id = ${turn}
    AND m.role = 'bot' AND trim(m.text, '${REPLY_WHITESPACE}') <> '')`;

/** The failed turn's retry, as one JSON object; null with none. */
const RETRY = `(SELECT json_object('at', at, 'subscriptionId', subscription_id, 'state', state,
    'why', why, 'retryTurnId', retry_turn_id, 'week', json(week_json), 'triedAt', (SELECT CAST(value AS INTEGER)
      FROM meta WHERE key = 'tried-turn:' || turns.id)) FROM retries WHERE retries.turn_id = turns.id)`;
/** On a retry's own turn, the failed turn it tries again; null on any other. */
const RETRY_OF = `(SELECT retries.turn_id FROM retries WHERE retries.retry_turn_id = turns.id)`;
/** The model the turn's latest attempt asked for; null with none. */
const MODEL = `(SELECT model FROM turn_attempts WHERE turn_attempts.turn_id = turns.id
    ORDER BY generation DESC LIMIT 1)`;

/**
 * The turns' rows as `toTurn` reads them, each with its `handed`, its handoffs a Stop reached, its
 * retry, and on a retry's turn the turn it tries again.
 */
export const TURNS = `SELECT turns.*, ${HANDED} AS handed, ${HANDOFFS} AS handoffs_json,
  ${RETRY} AS retry_json, ${RETRY_OF} AS retry_of, ${MODEL} AS model,
  (SELECT value FROM meta WHERE key = 'asks-turn:' || turns.id) AS meant_for_json,
  (SELECT value FROM meta WHERE key = CASE turns.status WHEN 'running' THEN 'began-turn:'
    ELSE 'sent-turn:' END || turns.id) AS runs_on_json,
  (SELECT fast_unavailable FROM tasks WHERE tasks.id = turns.task_id) AS fast_unavailable FROM turns`;

/**
 * How the run a `message_bot` call's message started ended (`WorkItem.targetEnd`), from the handoff
 * `h` and its task `t`: its first turn's end; `replied` only once a call was given its words, and
 * `no-reply` once it finished with no words and no file. One a Stop cancelled before it began left no
 * turn.
 */
const TARGET_END = `CASE WHEN h.tool <> 'message_bot' OR t.id IS NULL THEN NULL
    WHEN h.stop = 'cancelled' THEN 'stopped'
    ELSE (SELECT CASE WHEN r.status IN ('failed', 'stopped') THEN r.status
      WHEN r.status = 'finished' AND h.reply_back = ${REPLY_GIVEN} THEN 'replied'
      WHEN r.status = 'finished' AND NOT ${saidWords("h.task_id", "r.id")}
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.task_id = h.task_id AND m.turn_id = r.id
          AND m.role = 'bot' AND m.file_json IS NOT NULL) THEN 'no-reply' END
      FROM turns r WHERE r.id = h.turn_id) END`;

/**
 * The items' rows as `toItem` reads them, each a call that started a task with that task's first
 * turn, as the handoff made by this very turn's call bound it.
 */
export const ITEMS = `SELECT items.*, CASE WHEN items.started_task_id IS NULL THEN NULL ELSE (SELECT json_object(
    'turnId', h.turn_id, 'botId', CASE WHEN h.tool = 'message_bot' THEN h.bot_id END,
    'state', CASE WHEN t.id IS NULL THEN 'gone' WHEN t.archived_at IS NOT NULL THEN 'archived' ELSE 'open' END,
    'end', ${TARGET_END},
    'files', json((SELECT m.files_json FROM turns r JOIN messages m ON m.id = r.message_id
      WHERE r.id = h.turn_id AND h.tool = 'message_bot')))
    FROM handoffs h LEFT JOIN tasks t ON t.id = h.task_id
    WHERE h.task_id = items.started_task_id AND h.source_turn_id = items.turn_id) END
  AS handoff,
  CASE WHEN items.started_task_id IS NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM handoffs h WHERE h.task_id = items.started_task_id
      AND h.tool = 'message_bot' AND h.source_task_id = items.task_id) THEN 'asked'
    WHEN EXISTS (SELECT 1 FROM handoffs h WHERE h.task_id = items.started_task_id) THEN 'other'
  END AS asked_handoff, ${T3_CALL_OF_ITEM} FROM items`;

/** A row of `TURNS`. */
export const toTurn = (row: Row): Turn => ({
  id: String(row.id),
  taskId: String(row.task_id),
  messageId: String(row.message_id),
  status: String(row.status) as TurnStatus,
  canSteer: row.can_steer === 1,
  stopRequested: row.stop_requested === 1,
  createdAt: Number(row.created_at),
  startedAt: orNull(row.started_at, Number),
  endedAt: orNull(row.ended_at, Number),
  failureKind: orNull(row.failure_kind, String) as FailureKind | null,
  failureMessage: orNull(row.failure_message, String),
  ...(row.failure_detail == null ? {} : { failureDetail: String(row.failure_detail) }),
  ...(row.failure_choice == null ? {} : { failureChoice: String(row.failure_choice) }),
  resetsAt: orNull(row.resets_at, Number),
  ...(row.subscription_id == null ? {} : { subscriptionId: String(row.subscription_id) }),
  ...(row.model == null ? {} : { model: String(row.model) }),
  ...runReport(row.ran_model, row.ran_effort, row.subscription_id != null),
  stopReason: row.stop_reason === "limit" ? "limit" : null,
  handed: row.handed === 1,
  ...handoffsOfRow(row),
  ...retryOfRow(row),
  ...(row.retry_of == null ? {} : { retryOf: String(row.retry_of) }),
  ...(row.works_on == null ? {} : { worksOn: String(row.works_on) }),
  ...(row.meant_for_json == null
    ? {}
    : { meantFor: JSON.parse(String(row.meant_for_json)) as MeantFor }),
  ...(row.runs_on_json == null
    ? {}
    : wordsFor(row, JSON.parse(String(row.runs_on_json)) as SentFor)),
  ...recoveryOfRow(row),
});

/** A row's `runsOn`, and on the task's running turn, the last it began, its `fast`. */
const wordsFor = (row: Row, on: SentFor): Pick<Turn, "runsOn" | "fast"> => ({
  runsOn: runsOnOf(String(row.task_id), on),
  ...(row.status === "running" && { fast: on.fast && row.fast_unavailable !== 1 }),
});

/** A row's recovery summary, kept as JSON; nothing when it has none, or one that can't be read. */
function recoveryOfRow(row: Row): { recovery?: TurnRecovery } {
  if (row.recovery_json == null) return {};
  let said: unknown;
  try {
    said = JSON.parse(String(row.recovery_json));
  } catch {
    return {};
  }
  const recovery = recoveryOf(said);
  return recovery === undefined ? {} : { recovery };
}

/** Why a retry in `state` was cancelled, from its row's `why`: null on one that wasn't. */
export const whyOf = (state: unknown, why: unknown): RetryWhy | null =>
  why == null ? (state === "cancelled" ? "missed" : null) : (String(why) as RetryWhy);

/** A row of `retries` the engine gave up, not a person: none kept is `missed` (`whyOf`). */
export const GIVEN_UP = `(retries.state = 'cancelled'
  AND (retries.why IS NULL OR retries.why IN ('moved', 'not-runnable', 'folder')))`;

/** A row's retry, without the parts it does not have. */
function retryOfRow(row: Row): { retry?: TurnRetry } {
  if (row.retry_json == null) return {};
  const kept = JSON.parse(String(row.retry_json)) as {
    at: number;
    subscriptionId: string;
    state: TurnRetry["state"];
    why: string | null;
    retryTurnId: string | null;
    week: TurnRetry["week"] | null;
    triedAt: number | null;
  };
  const why = whyOf(kept.state, kept.why);
  return {
    retry: {
      at: kept.at,
      subscriptionId: kept.subscriptionId,
      state: kept.state,
      ...(why === null ? {} : { why }),
      ...(kept.week && { week: kept.week }),
      ...(kept.triedAt !== null && { triedAt: kept.triedAt }),
      ...(kept.retryTurnId === null ? {} : { retryTurnId: kept.retryTurnId }),
    },
  };
}

/** A row's handoffs a Stop reached; nothing when none. */
function handoffsOfRow(row: Row): { handoffs?: HandoffOutcome[] } {
  const handoffs = JSON.parse(String(row.handoffs_json ?? "[]")) as HandoffOutcome[];
  return handoffs.length === 0 ? {} : { handoffs };
}

/** A row of the `handoffs` table. */
const toHandoff = (row: Row): Handoff => ({
  taskId: String(row.task_id),
  sourceTaskId: String(row.source_task_id),
  sourceTurnId: orNull(row.source_turn_id, String),
  tool: row.tool === "start_task" || row.tool === "person" ? row.tool : "message_bot",
  botId: String(row.bot_id),
  turnId: orNull(row.turn_id, String),
  stop: orNull(row.stop, String) as HandoffStop | null,
  replyBack: row.reply_back === 1 || row.reply_back === GAVE_UP,
  gaveUp: row.reply_back === GAVE_UP,
  replyLate: row.reply_back === 2,
  taskOnly: row.reply_back === TASK_ONLY,
});

function destination(row: Row): Partial<WorkItem> {
  if (row.handoff == null) return {};
  const { turnId, botId, state, end } = JSON.parse(String(row.handoff));
  return {
    ...(turnId === null ? {} : { startedTurnId: turnId }),
    ...(botId === null ? {} : { messagedBotId: botId, targetState: state }),
    ...(end === null ? {} : { targetEnd: end }),
  };
}

/** A row's `asked` and `askedBot`, as `askedOf` gives them; nothing for none. */
/** What a row's call asked: the one rule the live event uses, on the input the row keeps. */
const askedOfRow = (row: Row): Asked =>
  askedOfCall({
    status: row.status,
    engineTool: row.engine_tool,
    handoff:
      row.asked_handoff === "asked" || row.asked_handoff === "other"
        ? row.asked_handoff
        : undefined,
    input: () => keptInput(row.input_json),
    sent: () =>
      row.handoff == null
        ? []
        : ((JSON.parse(String(row.handoff)) as { files: TaskFile[] | null }).files ?? []),
  });

/** What a row's call used of a connected service: the one rule the live event uses. */
function serviceOfRow(row: Row): Pick<WorkItem, "service"> {
  const service = serviceOfCall({
    id: row.id,
    kind: row.kind,
    title: row.title,
    engineTool: row.engine_tool,
    input: () => keptInput(row.input_json),
  });
  return service === undefined ? {} : { service };
}

/**
 * items.engine_existed: 1 when the call found its item already there, this when it was refused. A
 * refused call has no title: its engine_title is its `refusedFiles` as JSON, when it has one.
 */
const REFUSED = 2;

/**
 * items.detail_json: the call's detail. On a call of the engine's own whose row says other words than
 * its bot was told (`ToolRefusal.forPerson`), both, `{ shown, told }`.
 */
function detailOf(row: Row): { shown: unknown; told?: string } {
  const kept = JSON.parse(String(row.detail_json)) as unknown;
  return row.engine_tool != null && typeof kept === "object" && kept !== null && "told" in kept
    ? (kept as { shown: unknown; told: string })
    : { shown: kept };
}

/** What the bot was told, where the item's row says something else to the person. */
export const toldOf = (row: Row): string | undefined => detailOf(row).told;

/** A row of `ITEMS`. */
export const toItem = (row: Row): WorkItem => ({
  id: String(row.id),
  turnId: String(row.turn_id),
  taskId: String(row.task_id),
  kind: String(row.kind),
  status: String(row.status),
  title: String(row.title),
  detail: detailOf(row).shown,
  ordinal: Number(row.ordinal),
  ...(row.started_task_id == null ? {} : { startedTaskId: String(row.started_task_id) }),
  ...destination(row),
  ...askedOfRow(row),
  ...(row.started_at == null ? {} : { startedAt: Number(row.started_at) }),
  ...(row.ended_at == null ? {} : { endedAt: Number(row.ended_at) }),
  // A command's are what its program says of it, for `checkins/unread.ts` alone.
  ...(row.changes_json == null || row.kind === "command"
    ? {}
    : { changes: JSON.parse(String(row.changes_json)) as TaskChange[] }),
  ...(row.engine_tool == null ? {} : { engineTool: String(row.engine_tool) }),
  ...serviceOfRow(row),
  ...(row.engine_tool == null || row.engine_title == null
    ? {}
    : row.engine_existed === REFUSED
      ? { refusedFiles: JSON.parse(String(row.engine_title)) as FilesRefused }
      : { engineTitle: String(row.engine_title) }),
  ...(row.engine_tool != null && row.engine_existed === 1 ? { existed: true as const } : {}),
  ...(row.engine_tool != null && row.engine_existed === REFUSED ? { refused: true as const } : {}),
  ...(row.files_read_json == null
    ? {}
    : { filesRead: JSON.parse(String(row.files_read_json)) as ReferenceRead[] }),
  ...(row.t3_call == null ? {} : { t3Call: toT3Call(JSON.parse(String(row.t3_call)) as Row) }),
});

export const toRequest = (row: Row): AgentRequest => ({
  id: String(row.id),
  turnId: String(row.turn_id),
  taskId: String(row.task_id),
  kind: row.kind === "approval" ? "approval" : "question",
  prompt: String(row.prompt),
  options: JSON.parse(String(row.options_json)) as AgentRequest["options"],
  status: String(row.status),
  answer: orNull(row.answer_json, (json) => JSON.parse(String(json)) as unknown),
  createdAt: Number(row.created_at),
  ...keptDetails(row.action_json),
  ...(row.answered_at == null ? {} : { answeredAt: Number(row.answered_at) }),
  ...(row.closed_by_restart === 1 ? { closedByRestart: true as const } : {}),
  ...(row.item_id == null ? {} : { itemId: String(row.item_id) }),
});

/**
 * What a request keeps beside its words, in `action_json`: its action, and the whole text its
 * words cut (`text`, `textCut`), which only an approval with no action has, `ownerOnly`,
 * `delivery`, `accountsClosed`, `stopAsking`, and the files and the part of the chat a yes would send.
 */
function keptDetails(
  json: unknown,
): Pick<
  AgentRequest,
  | "action"
  | "text"
  | "textCut"
  | "ownerOnly"
  | "accountsClosed"
  | "address"
  | "ruleAsked"
  | "secret"
  | "optionsOnly"
  | "several"
  | "delivery"
  | "unanswered"
  | "byOwner"
  | "t3Code"
  | "stopAsking"
  | "files"
  | "routineTarget"
  | "toBot"
> {
  if (json == null) return {};
  const kept = JSON.parse(String(json)) as Record<string, unknown>;
  const { text, textCut, ownerOnly, accountsClosed, address, ruleAsked, secret, ...more } = kept;
  const { delivery, unanswered, byOwner, t3Code, stopAsking, files, toBot, ...kinds } = more;
  const { routineTarget, optionsOnly, several, ...action } = kinds;
  return {
    ...("kind" in action ? { action: action as unknown as RequestAction } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(textCut === true ? { textCut: true as const } : {}),
    ...(ownerOnly === true ? { ownerOnly: true as const } : {}),
    ...(accountsClosed === true ? { accountsClosed: true as const } : {}),
    ...(typeof address === "string" ? { address } : {}),
    ...(ruleAsked === true ? { ruleAsked: true as const } : {}),
    ...(secret === true ? { secret: true as const } : {}),
    ...(optionsOnly === true ? { optionsOnly: true as const } : {}),
    ...(several === true ? { several: true as const } : {}),
    ...(delivery == null ? {} : { delivery: delivery as NonNullable<AgentRequest["delivery"]> }),
    ...(unanswered === true ? { unanswered: true as const } : {}),
    ...(byOwner === true ? { byOwner: true as const } : {}),
    ...(t3Code === "send" || t3Code === "start" ? { t3Code } : {}),
    ...(stopAsking === "asked" || stopAsking === "changed" ? { stopAsking } : {}),
    ...(Array.isArray(files) ? { files: files as AskedFile[] } : {}),
    ...((routineTarget === "one-task" || routineTarget === "new-task") && { routineTarget }),
    ...(toBot != null ? { toBot: toBot as NonNullable<AgentRequest["toBot"]> } : {}),
  };
}

/** `action_json` as `keptDetails` reads it, from a request's event. */
function detailsJson(payload: Record<string, unknown>): string | null {
  const { action, text, textCut, ownerOnly, ruleAsked, byOwner, t3Code, stopAsking, files } =
    payload;
  const { address, toBot } = payload;
  const kept = {
    ...(typeof action === "object" && action !== null ? action : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(textCut === true ? { textCut } : {}),
    ...(ownerOnly === true ? { ownerOnly } : {}),
    ...(byOwner === true ? { byOwner } : {}),
    // The engine's own: never from an action, which an agent's program words.
    address,
    ruleAsked: ruleAsked === true ? true : undefined,
    secret: payload.secret === true ? true : undefined,
    optionsOnly: payload.optionsOnly === true ? true : undefined,
    several: payload.several === true ? true : undefined,
    delivery: undefined,
    unanswered: undefined,
    accountsClosed: undefined,
    t3Code,
    stopAsking,
    ...(Array.isArray(files) ? { files } : {}),
    toBot,
    routineTarget: payload.routineTarget,
  };
  const json = JSON.stringify(kept);
  return json === "{}" ? null : json;
}

export const turnsOf = (db: DatabaseSync, taskId: string): Turn[] =>
  db.prepare(`${TURNS} WHERE task_id = ? ORDER BY rowid`).all(taskId).map(toTurn);

export const itemsOf = (db: DatabaseSync, taskId: string): WorkItem[] =>
  db.prepare(`${ITEMS} WHERE task_id = ? ORDER BY rowid`).all(taskId).map(toItem);

export const requestsOf = (db: DatabaseSync, taskId: string): AgentRequest[] =>
  db.prepare("SELECT * FROM requests WHERE task_id = ? ORDER BY rowid").all(taskId).map(toRequest);

type TurnView = Pick<
  StateView,
  | "agentHome"
  | "agentGiven"
  | "conversationUsage"
  | "turn"
  | "runningTurn"
  | "runningTurnsOf"
  | "activeTurns"
  | "tasksAtWork"
  | "turnsAt"
  | "turnOfMessage"
  | "retriesAfterMove"
  | "sentElsewhere"
  | "lastTurn"
  | "turnBefore"
  | "turnsOfMessage"
  | "callCount"
  | "handoffsOf"
  | "delegation"
  | "handoffTo"
  | "pendingHandoffsTo"
  | "handoffOf"
  | "targetEnd"
  | "item"
  | "itemInput"
  | "commandInputs"
  | "failedCalls"
  | "startingCalls"
  | "itemStartedTask"
  | "request"
  | "answeredBy"
  | "personSpokeIn"
  | "newestFailed"
  | "openRequests"
  | "routineQuestions"
  | "everyOpenRequest"
  | "requestsOf"
  | "stopAskingCard"
  | "stopAskingRefused"
  | "macControlCard"
  | "macControlRefused"
  | "mailAsked"
  | "sendingMail"
  | "unfinishedTurns"
  | "givingAtStop"
  | "privateAtStop"
  | "attempt"
  | "finishedOn"
  | "firstAttempt"
  | "awakeAt"
  | "recoveriesSince"
  | "turnStart"
  | "turnOutput"
  | "didAnything"
  | "waitingMessages"
  | "stoppedUngiven"
  | "waitingBehind"
  | "waitingTurns"
>;

export function turnView(db: DatabaseSync): TurnView {
  const turn = (sql: string, ...values: string[]): Turn | undefined => {
    const row = stmt(db, sql).get(...values);
    return row === undefined ? undefined : toTurn(row);
  };
  return {
    agentHome(taskId) {
      const row = db.prepare("SELECT agent_home FROM tasks WHERE id = ?").get(taskId);
      return row?.agent_home == null ? null : String(row.agent_home);
    },
    agentGiven(taskId) {
      const row = db.prepare("SELECT agent_subscription FROM tasks WHERE id = ?").get(taskId);
      return row?.agent_subscription == null
        ? null
        : readMadeOn(String(row.agent_subscription)).given;
    },
    conversationUsage: (taskId, conversation) => conversationUsage(db, taskId, conversation),
    turn: (id) => turn(`${TURNS} WHERE id = ?`, id),
    runningTurn: (taskId) =>
      turn(`${TURNS} WHERE task_id = ? AND status = 'running' LIMIT 1`, taskId),
    runningTurnsOf: (botId) =>
      db
        .prepare(
          `${TURNS} WHERE status = 'running' AND task_id IN (SELECT id FROM tasks WHERE bot_id = ?)`,
        )
        .all(botId)
        .map(toTurn),
    activeTurns: (taskId) =>
      db
        .prepare(`${TURNS} WHERE task_id = ? AND status IN ('queued', 'running') ORDER BY rowid`)
        .all(taskId)
        .map(toTurn),
    tasksAtWork: () =>
      db
        .prepare(
          `SELECT task_id FROM turns WHERE status IN ('queued', 'running')
           UNION SELECT task_id FROM retries WHERE state = 'scheduled' ORDER BY task_id`,
        )
        .all()
        .map((row) => String(row.task_id)),
    turnsAt: (taskId, at) =>
      db
        .prepare(
          `${TURNS} WHERE task_id = ? AND created_at <= ? AND (ended_at IS NULL OR ended_at >= ?)
           ORDER BY rowid DESC`,
        )
        .all(taskId, at, at)
        .map(toTurn),
    // The message's own turn, the first it had: a retry's turn is never one of its message's.
    turnOfMessage: (messageId) =>
      turn(
        `${TURNS} WHERE message_id = ? AND NOT EXISTS (
           SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id) ORDER BY rowid LIMIT 1`,
        messageId,
      ),
    retriesAfterMove: (taskId, commandId, again) => {
      // Older apps identify the original only by the command id. Check that prefix only
      // for failures elsewhere. A missing subscription on an old turn proves no move.
      // The usage-limit card names the new plan before Try again, even in older apps.
      // It never confirms a move to another computer.
      if (again === undefined && !isMessageSendId(commandId)) return false;
      return stmt(
        db,
        `SELECT turns.message_id FROM turns
         JOIN tasks ON tasks.id = turns.task_id JOIN bots ON bots.id = tasks.bot_id
         WHERE turns.task_id = ?1 AND turns.status = 'failed'
           AND (?2 IS NULL OR turns.message_id = ?2)
           AND (turns.works_on IS NOT bots.works_on
             OR (turns.failure_kind IS NOT 'usage-limit'
               AND turns.subscription_id <> COALESCE(bots.subscription, bots.agent)))`,
      )
        .all(taskId, again ?? null)
        .some(
          (row) =>
            again !== undefined || commandId.startsWith(sendAgainPrefix(String(row.message_id))),
        );
    },
    // Asked once for the task, never once a message: a long chat has thousands.
    sentElsewhere: (taskId) =>
      stmt(
        db,
        `SELECT 1 FROM turns WHERE task_id = ? AND works_on IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id) LIMIT 1`,
      ).get(taskId) !== undefined,
    // Found first: ordered, every turn of a long chat is built to keep one.
    lastTurn: (taskId) =>
      turn(`${TURNS} WHERE rowid = (SELECT MAX(rowid) FROM turns WHERE task_id = ?)`, taskId),
    turnBefore: (turnId) =>
      turn(
        `${TURNS} WHERE task_id = (SELECT task_id FROM turns WHERE id = ?)
           AND rowid < (SELECT rowid FROM turns WHERE id = ?) ORDER BY rowid DESC LIMIT 1`,
        turnId,
        turnId,
      ),
    turnsOfMessage: (messageId) =>
      db.prepare(`${TURNS} WHERE message_id = ? ORDER BY rowid`).all(messageId).map(toTurn),
    callCount: (turnId) =>
      Number(
        db
          .prepare("SELECT count(*) AS n FROM items WHERE turn_id = ? AND kind <> 'thinking'")
          .get(turnId)?.n,
      ),
    handoffsOf: (turnId) =>
      db
        .prepare("SELECT * FROM handoffs WHERE source_turn_id = ? ORDER BY rowid")
        .all(turnId)
        .map(toHandoff),
    delegation(turnId) {
      const row = db
        .prepare(
          `SELECT task_id, turn_id FROM handoffs WHERE source_turn_id = ?
           AND tool = 'start_task' AND reply_back IN (1, ?) AND turn_id IS NOT NULL`,
        )
        .get(turnId, TASK_ONLY);
      if (!row) return undefined;
      const taskId = String(row.task_id);
      // A recorded receipt wins. Otherwise only reuse a running call the engine proved
      // was its own. Neither the program's title nor its arguments identify that call.
      const calls = db
        .prepare(
          `SELECT id, started_task_id, status FROM items WHERE turn_id = ? AND
         (started_task_id = ? OR (started_task_id IS NULL AND status = 'running' AND engine_tool = 'start_task'))`,
        )
        .all(turnId, taskId);
      const missingItemId = calls.some(
        (call) => call.started_task_id === taskId && call.status === "completed",
      )
        ? null
        : calls.length === 1
          ? String(calls[0]!.id)
          : `handoff:${taskId}`;
      return { taskId, firstTurnId: String(row.turn_id), missingItemId };
    },
    handoffTo(turnId) {
      const row = db.prepare("SELECT * FROM handoffs WHERE turn_id = ?").get(turnId);
      return row === undefined ? undefined : toHandoff(row);
    },
    pendingHandoffsTo: (botId) =>
      db
        .prepare("SELECT * FROM handoffs WHERE bot_id = ? AND stop = 'pending' ORDER BY rowid")
        .all(botId)
        .map(toHandoff),
    handoffOf(taskId) {
      const row = db.prepare("SELECT * FROM handoffs WHERE task_id = ?").get(taskId);
      return row === undefined ? undefined : toHandoff(row);
    },
    targetEnd(taskId) {
      const row = db
        .prepare(
          `SELECT ${TARGET_END} AS ended FROM handoffs h LEFT JOIN tasks t ON t.id = h.task_id
           WHERE h.task_id = ?`,
        )
        .get(taskId);
      return row?.ended == null ? undefined : (String(row.ended) as TargetEnd);
    },
    item(turnId, itemId) {
      const row = db.prepare(`${ITEMS} WHERE turn_id = ? AND id = ?`).get(turnId, itemId);
      return row === undefined ? undefined : toItem(row);
    },
    itemInput(turnId, itemId) {
      const row = db
        .prepare("SELECT input_json FROM items WHERE turn_id = ? AND id = ?")
        .get(turnId, itemId);
      return keptInput(row?.input_json);
    },
    commandInputs: (turnIds) =>
      new Map(
        stmt(
          db,
          `SELECT turn_id, id, input_json FROM items
             WHERE kind = 'command' AND turn_id IN (SELECT value FROM json_each(?))`,
        )
          .all(JSON.stringify(turnIds))
          .map((row) => [`${row.turn_id}\0${row.id}`, keptInput(row.input_json)] as const),
      ),
    failedCalls: (turnId) =>
      db
        .prepare(
          `SELECT title, input_json, detail_json FROM items WHERE turn_id = ? AND status = 'failed'
             AND engine_tool IS NULL AND (kind = 'command' OR title = 'Read')`,
        )
        .all(turnId)
        .map((row) => `${row.title}\n${row.input_json}\n${row.detail_json}`),
    startingCalls: (turnId) =>
      db
        .prepare(
          `SELECT id, title, detail_json, started_task_id FROM items WHERE turn_id = ?
             AND (started_task_id IS NOT NULL
               OR (engine_tool = 'message_bot' AND status <> 'completed'))
           ORDER BY status = 'failed', ordinal`,
        )
        .all(turnId)
        .map((row) => ({
          id: String(row.id),
          title: String(row.title),
          detail: JSON.parse(String(row.detail_json)) as unknown,
          startedTaskId: orNull(row.started_task_id, String),
        })),
    itemStartedTask(turnId, itemId) {
      const row = db
        .prepare("SELECT started_task_id FROM items WHERE turn_id = ? AND id = ?")
        .get(turnId, itemId);
      return row?.started_task_id == null ? undefined : String(row.started_task_id);
    },
    request(turnId, id) {
      const row = db.prepare("SELECT * FROM requests WHERE turn_id = ? AND id = ?").get(turnId, id);
      return row === undefined ? undefined : toRequest(row);
    },
    personSpokeIn: (turnId, after = -1) =>
      db
        .prepare(
          `SELECT 1 FROM turns WHERE id = ? AND (
             EXISTS (SELECT 1 FROM messages WHERE messages.task_id = turns.task_id
               AND messages.turn_id = turns.id AND messages.status = 'steered'
               AND messages.by_client = 1 AND messages.handed_at > ?)
             OR EXISTS (SELECT 1 FROM requests WHERE requests.turn_id = turns.id
               AND requests.kind = 'question' AND requests.status = 'answered'
               AND COALESCE(requests.answered_at, 0) > ?))`,
        )
        .get(turnId, after, after) !== undefined,
    newestFailed(botId) {
      const failed = db
        .prepare(
          `SELECT turns.id, turns.ended_at, turns.subscription_id FROM tasks
             JOIN turns ON turns.task_id = tasks.id AND (turns.status = 'failed'
               OR (turns.status = 'stopped' AND turns.stop_reason = 'limit'))
           WHERE tasks.bot_id = ? ORDER BY turns.ended_at DESC, turns.rowid DESC LIMIT 1`,
        )
        .get(botId);
      if (failed === undefined) return undefined;
      // Asked for that one alone, never for each run of the bot's that failed.
      const later = db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM tasks JOIN turns ON turns.task_id = tasks.id
               AND turns.status = 'finished'
             WHERE tasks.bot_id = ?1 AND turns.started_at > ?2) AS since,
             EXISTS (SELECT 1 FROM tasks JOIN turns ON turns.task_id = tasks.id
               AND turns.status IN ('finished', 'running') AND turns.id <> ?3
             WHERE tasks.bot_id = ?1 AND turns.started_at >= ?2
               AND turns.subscription_id IS ?4 AND ${MODEL} IS (SELECT ${MODEL} FROM turns WHERE turns.id = ?3)) AS same`,
        )
        .get(botId, Number(failed.ended_at), failed.id!, failed.subscription_id!)!;
      return { id: String(failed.id), since: later.since === 1, same: later.same === 1 };
    },
    stopAskingCard(botId) {
      const row = db
        .prepare(
          `SELECT requests.* FROM tasks JOIN requests ON requests.task_id = tasks.id
           WHERE tasks.bot_id = ? AND requests.status = 'open'
             AND json_extract(requests.action_json, '$.stopAsking') = 'asked' LIMIT 1`,
        )
        .get(botId);
      return row === undefined ? undefined : toRequest(row);
    },
    // An answer to a question is a press, not something the person wrote.
    stopAskingRefused: (taskId) =>
      db
        .prepare(
          `SELECT 1 FROM requests WHERE task_id = ? AND status = 'answered'
             AND json_extract(action_json, '$.stopAsking') = 'asked'
             AND json_extract(answer_json, '$.optionId') <> ?
             AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.task_id = requests.task_id
               AND messages.role = 'person' AND messages.by_client = 1
               AND messages.answers_json IS NULL
               AND messages.created_at >= requests.answered_at)`,
        )
        .get(taskId, STOP_ASKING) !== undefined,
    macControlCard(botId) {
      const row = db
        .prepare(
          `SELECT requests.* FROM tasks JOIN requests ON requests.task_id = tasks.id
           WHERE tasks.bot_id = ? AND requests.status = 'open'
             AND json_extract(requests.action_json, '$.macControl') = 'asked' LIMIT 1`,
        )
        .get(botId);
      return row === undefined ? undefined : toRequest(row);
    },
    // A skip keeps no time of its own: its card's stands for it.
    macControlRefused: (taskId) =>
      db
        .prepare(
          `SELECT 1 FROM requests WHERE task_id = ? AND status IN ('answered', 'skipped')
             AND json_extract(action_json, '$.macControl') = 'asked'
             AND COALESCE(json_extract(answer_json, '$.optionId'), '') <> ?
             AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.task_id = requests.task_id
               AND messages.role = 'person' AND messages.by_client = 1
               AND messages.answers_json IS NULL
               AND messages.created_at >= COALESCE(requests.answered_at, requests.created_at))`,
        )
        .get(taskId, GIVE_CONTROL) !== undefined,
    requestsOf: (turnId) =>
      db
        .prepare("SELECT * FROM requests WHERE turn_id = ? ORDER BY rowid")
        .all(turnId)
        .map(toRequest),
    answeredBy(turnId, id) {
      const row = db
        .prepare("SELECT answered_by FROM requests WHERE turn_id = ? AND id = ?")
        .get(turnId, id);
      return row?.answered_by == null ? null : String(row.answered_by);
    },
    openRequests: (taskId) =>
      db
        .prepare("SELECT * FROM requests WHERE task_id = ? AND status = 'open' ORDER BY rowid")
        .all(taskId)
        .map(toRequest),
    // A run still under way keeps its question (#6701), unless it gave way: the planned run it gave
    // way to names it as `ends`, in the event of the id the scheduler fired that one under.
    routineQuestions: (turnId) =>
      db
        .prepare(
          `SELECT requests.* FROM turns JOIN messages ON messages.id = turns.message_id
             JOIN check_in_runs AS runs ON runs.check_in_id = messages.check_in_id
             JOIN requests ON requests.turn_id = runs.turn_id
             JOIN turns AS asked ON asked.id = runs.turn_id
           WHERE turns.id = ?1 AND requests.turn_id <> ?1 AND requests.status = 'open'
             AND requests.kind = 'question' AND (asked.status <> 'running' OR EXISTS (
               SELECT 1 FROM check_in_runs AS next JOIN events ON events.command_id =
                 '${REPORT_ID_PREFIX}checkin:' || next.check_in_id || ':' || next.slot
               WHERE next.check_in_id = runs.check_in_id AND events.kind = 'checkin.ran'
                 AND json_extract(events.payload_json, '$.ends') = runs.turn_id))
           ORDER BY requests.rowid`,
        )
        .all(turnId)
        .map(toRequest),
    everyOpenRequest: () =>
      db
        .prepare(
          `SELECT requests.* FROM requests JOIN turns ON turns.id = requests.turn_id
           WHERE requests.status = 'open' AND ${STILL_ASKS}
           ORDER BY turns.status = 'running' DESC, requests.rowid`,
        )
        .all()
        .map(toRequest),
    mailAsked: (turnId) =>
      db
        .prepare(
          `SELECT * FROM requests WHERE turn_id = ?
             AND json_extract(action_json, '$.mail') IS NOT NULL ORDER BY rowid`,
        )
        .all(turnId)
        .map(toRequest),
    sendingMail: () =>
      db
        .prepare(
          `SELECT * FROM requests WHERE json_extract(action_json, '$.mail.state') = 'sending'
           ORDER BY rowid`,
        )
        .all()
        .map(toRequest),
    unfinishedTurns: () =>
      db
        .prepare(
          `${TURNS} WHERE status = 'running' OR (status = 'queued' AND NOT EXISTS (
             SELECT 1 FROM effects WHERE effects.kind = 'turn.start' AND ${PENDING_EFFECT}
               AND json_extract(effects.payload_json, '$.turnId') = turns.id))
           ORDER BY rowid`,
        )
        .all()
        .map(toTurn),
    attempt(turnId) {
      const row = db
        .prepare("SELECT * FROM turn_attempts WHERE turn_id = ? ORDER BY generation DESC LIMIT 1")
        .get(turnId);
      return row === undefined ? undefined : toAttempt(row);
    },
    finishedOn: (taskId, model) =>
      db
        .prepare(
          `SELECT DISTINCT ran.subscription_id FROM turns
             JOIN turn_attempts AS ran ON ran.turn_id = turns.id
           WHERE turns.task_id = ? AND turns.status = 'finished' AND ran.model = ?
             AND ran.generation = (SELECT MAX(generation) FROM turn_attempts WHERE turn_id = turns.id)
             AND ran.subscription_id IS NOT NULL`,
        )
        .all(taskId, model)
        .map((row) => String(row.subscription_id)),
    firstAttempt(turnId) {
      const row = db
        .prepare(
          `SELECT * FROM turn_attempts WHERE turn_id = ? AND started_at IS NOT NULL
           ORDER BY generation LIMIT 1`,
        )
        .get(turnId);
      return row === undefined ? undefined : toAttempt(row);
    },
    awakeAt(turnId) {
      const at = readMeta(db, AWAKE_TURN + turnId);
      return at === undefined ? undefined : Number(at);
    },
    recoveriesSince: (turnId, since) =>
      Number(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM turn_attempts WHERE turn_id = ? AND recovered_at >= ?
               AND generation > COALESCE((SELECT MAX(generation) FROM turn_attempts
                 WHERE turn_id = ? AND phase IN ('accepted', 'ended')), 0)`,
          )
          .get(turnId, since, turnId)?.n,
      ),
    turnOutput(turnId) {
      const item = db
        .prepare(
          "SELECT ordinal FROM items WHERE turn_id = ? AND kind <> 'thinking' ORDER BY ordinal DESC LIMIT 1",
        )
        .get(turnId);
      const unfinished = db
        .prepare(
          "SELECT ordinal FROM items WHERE turn_id = ? AND status = 'running' AND kind <> 'thinking' ORDER BY ordinal DESC LIMIT 1",
        )
        .get(turnId);
      const message = db
        .prepare(
          `SELECT ordinal FROM messages WHERE task_id = (SELECT task_id FROM turns WHERE id = ?1)
             AND turn_id = ?1 AND role = 'bot' ORDER BY ordinal DESC LIMIT 1`,
        )
        .get(turnId);
      return {
        lastItem: item === undefined ? undefined : Number(item.ordinal),
        unfinishedItem: unfinished === undefined ? undefined : Number(unfinished.ordinal),
        lastMessage: message === undefined ? undefined : Number(message.ordinal),
      };
    },
    didAnything: (turnId) =>
      db
        .prepare(
          `SELECT 1 FROM turns WHERE id = ? AND (
             EXISTS (SELECT 1 FROM items WHERE items.turn_id = turns.id)
             OR EXISTS (SELECT 1 FROM messages WHERE messages.task_id = turns.task_id
               AND messages.turn_id = turns.id
               AND (messages.status <> 'steered' OR messages.handed_at IS NOT NULL))
             OR EXISTS (SELECT 1 FROM requests WHERE requests.turn_id = turns.id)
             OR EXISTS (SELECT 1 FROM handoffs WHERE handoffs.source_turn_id = turns.id))`,
        )
        .get(turnId) !== undefined,
    waitingMessages: (taskId) =>
      new Set(
        db
          .prepare(
            `SELECT message_id AS id FROM turns WHERE task_id = ? AND status = 'queued'
             UNION SELECT json_extract(payload_json, '$.messageId') FROM effects
               WHERE kind = 'turn.steer' AND status IN ('pending', 'running')
                 AND json_extract(payload_json, '$.taskId') = ?`,
          )
          .all(taskId, taskId)
          .map((row) => String(row.id)),
      ),
    stoppedUngiven: (taskId) =>
      new Set(
        db
          .prepare(`SELECT id FROM messages WHERE from_task IS NULL AND ${stoppedUngivenIn("?1")}`)
          .all(taskId)
          .map((row) => String(row.id)),
      ),
    waitingBehind({ id, taskId, worksOn }) {
      // Cancelling a message frees its ordinal for reuse. The pending effects retain acceptance
      // order, including a Send now that superseded the message's original start. A turn that came
      // back with Send now (`now`, `inPlace`) stays ahead of a steer sent now since.
      return db
        .prepare(
          `WITH steers AS (
             SELECT id AS message, NULL AS turn, rowid AS sent FROM messages
             WHERE task_id = ? AND turn_id = ? AND status = 'steered' AND handed_at IS NULL
           ), waiting AS (
             SELECT * FROM steers
             UNION ALL
             SELECT message_id, id, rowid FROM turns
             WHERE task_id = ? AND works_on = ? AND status = 'queued' AND EXISTS (SELECT 1 FROM steers)
           )
           SELECT w.message, w.turn, json_extract(e.payload_json, '$.given') AS given,
             json_extract(e.payload_json, '$.now') = 1
               OR (e.kind = 'turn.steer' AND r.kind = 'queued.send-now') AS now
           FROM waiting w LEFT JOIN effects e ON e.status IN ('pending', 'running') AND
             ((w.turn IS NULL AND e.kind = 'turn.steer' AND json_extract(e.payload_json, '$.messageId') = w.message)
              OR (e.kind = 'turn.start' AND json_extract(e.payload_json, '$.turnId') = w.turn))
           LEFT JOIN receipts r ON r.command_id = e.command_id
           ORDER BY CASE WHEN w.turn IS NOT NULL AND now THEN 0 WHEN now THEN 1 ELSE 2 END,
             e.rowid, w.sent`,
        )
        .all(taskId, id, taskId, worksOn ?? null)
        .map((row) => ({
          messageId: String(row.message),
          turnId: orNull(row.turn, String),
          given: row.given === 1,
          now: row.now === 1,
        }));
    },
    givingAtStop: () =>
      db
        .prepare(
          `SELECT payload_json FROM effects WHERE ${RUNNING_EFFECT} AND dies_with_agent = 0
             AND kind IN ('turn.steer', 'request.respond') ORDER BY rowid`,
        )
        .all()
        .map(
          (row) => JSON.parse(String(row.payload_json)) as ReturnType<StateView["givingAtStop"]>[0],
        ),
    privateAtStop() {
      const left = db
        .prepare(
          `SELECT task_id, turn_id, id FROM requests WHERE status = 'answered'
             AND json_extract(action_json, '$.delivery') = 'sending' ORDER BY rowid`,
        )
        .all();
      if (left.length === 0) return [];
      const effects = db
        .prepare(
          `SELECT json_extract(payload_json, '$.turnId') AS turn_id,
             json_extract(payload_json, '$.requestId') AS id,
             status = 'running' OR attempt_count > 0 AS begun
           FROM effects WHERE kind = 'request.respond' AND status IN ('pending', 'running')`,
        )
        .all();
      return left.map((row) => {
        const inTurn = effects.filter(({ turn_id }) => turn_id === row.turn_id);
        // Its own handoff says, else that of one asked with it, which carries it along.
        const own = inTurn.filter(({ id }) => id === row.id);
        return {
          taskId: String(row.task_id),
          turnId: String(row.turn_id),
          requestId: String(row.id),
          maybe: (own.length > 0 ? own : inTurn).some(({ begun }) => begun === 1),
        };
      });
    },
    waitingTurns: ({ id, taskId, turnId }) =>
      db
        .prepare(
          `SELECT waits.id, waits.message_id,
             (SELECT rowid FROM messages WHERE id = waits.message_id) >
               (SELECT rowid FROM messages WHERE id = ?) AS later,
             json_extract(effects.payload_json, '$.now') = 1 AS now
           FROM turns AS waits JOIN effects ON effects.kind = 'turn.start'
             AND ${PENDING_EFFECT} AND json_extract(effects.payload_json, '$.turnId') = waits.id
           WHERE waits.task_id = ? AND waits.status = 'queued'
             AND waits.works_on IS (SELECT works_on FROM turns WHERE id = ?)
           ORDER BY waits.rowid`,
        )
        .all(id, taskId, turnId)
        .map((row) => ({
          id: String(row.id),
          messageId: String(row.message_id),
          later: row.later === 1,
          now: row.now === 1,
        })),
    turnStart(turnId) {
      const row = db
        .prepare(
          `SELECT status FROM effects WHERE kind = 'turn.start' AND status IN ('pending', 'running')
             AND json_extract(payload_json, '$.turnId') = ? ORDER BY rowid LIMIT 1`,
        )
        .get(turnId);
      return row === undefined ? undefined : (String(row.status) as "pending" | "running");
    },
  };
}

/** A row of `turn_attempts`. */
const toAttempt = (row: Row): TurnAttempt => ({
  turnId: String(row.turn_id),
  generation: Number(row.generation),
  phase: String(row.phase) as TurnAttempt["phase"],
  recoveredAt: orNull(row.recovered_at, Number),
  startedAt: orNull(row.started_at, Number),
  subscriptionId: orNull(row.subscription_id, String),
  model: orNull(row.model, String),
  folder: orNull(row.folder, String),
});

/** Keeps a recovery summary on the turn's row, only one of its known shape. */
function keepRecovery(db: DatabaseSync, turnId: string, given: unknown): void {
  const recovery = recoveryOf(given);
  if (recovery === undefined) return;
  db.prepare("UPDATE turns SET recovery_json = ? WHERE id = ?").run(
    JSON.stringify(recovery),
    turnId,
  );
}

/**
 * The turn's attempt begins, `claimed`: the one a restart put back when there is one, else a new
 * one. It keeps what it began on, which a later attempt must still be on.
 */
function beginAttempt(db: DatabaseSync, event: StoredEvent): void {
  const turnId = value(event, "turnId");
  if (event.payload.folderHeld === true) writeMeta(db, FOLDER_HELD_TURN + turnId, 1);
  const on = [
    typeof event.payload.subscriptionId === "string" ? event.payload.subscriptionId : null,
    typeof event.payload.model === "string" ? event.payload.model : null,
    typeof event.payload.folder === "string" ? event.payload.folder : null,
  ];
  const filled = db
    .prepare(
      `UPDATE turn_attempts SET phase = 'claimed', started_at = ?, subscription_id = ?, model = ?,
         folder = ?, updated_at = ?
       WHERE turn_id = ? AND phase = 'queued'
         AND generation = (SELECT MAX(generation) FROM turn_attempts WHERE turn_id = ?)`,
    )
    .run(event.occurredAt, ...on, event.occurredAt, turnId, turnId);
  if (filled.changes > 0) return;
  db.prepare(
    `INSERT INTO turn_attempts (turn_id, generation, phase, started_at, subscription_id, model,
       folder, updated_at)
     VALUES (?, (SELECT COALESCE(MAX(generation), 0) + 1 FROM turn_attempts WHERE turn_id = ?),
       'claimed', ?, ?, ?, ?, ?)`,
  ).run(turnId, turnId, event.occurredAt, ...on, event.occurredAt);
}

/**
 * Moves the turn's latest attempt on to `phase`, only forward: `sending` after `claimed`, and so
 * on; an attempt the agent answered on is never taken back to one it was not.
 */
function attemptTo(db: DatabaseSync, turnId: string, phase: TurnAttempt["phase"], at: number) {
  const order = ["queued", "claimed", "sending", "accepted", "ended"];
  const before = order.slice(0, order.indexOf(phase));
  db.prepare(
    `UPDATE turn_attempts SET phase = ?, updated_at = ?
     WHERE turn_id = ? AND generation = (SELECT MAX(generation) FROM turn_attempts WHERE turn_id = ?)
       AND phase IN (${before.map(() => "?").join(", ")})`,
  ).run(phase, at, turnId, turnId, ...before);
}

const ENDED: Record<string, string> = { finished: "done", failed: "failed", stopped: "stopped" };

/** Sets the task's status as a person sees it, from its turns and open requests. */
export function refreshTask(db: DatabaseSync, event: StoredEvent): void {
  const taskId = event.taskId;
  const turnWith = (status: TurnStatus) =>
    db.prepare("SELECT id FROM turns WHERE task_id = ? AND status = ? LIMIT 1").get(taskId, status);
  const open = db
    .prepare(
      `SELECT kind, turn_id FROM requests WHERE task_id = ? AND status = 'open' AND ${STILL_ASKS}
       ORDER BY rowid`,
    )
    .all(taskId);
  const running = turnWith("running");
  const asking = open.find((request) => request.turn_id === running?.id) ?? open[0];
  let status: string;
  if (running !== undefined && asking?.turn_id === running.id) status = "waiting";
  else if (running !== undefined) status = "running";
  else if (turnWith("queued") !== undefined) status = "queued";
  else if (asking !== undefined) status = "waiting";
  else {
    // The latest live turn that ended: one a message sent here started, never an imported one.
    const last = db
      .prepare(
        `SELECT turns.status FROM turns
           JOIN messages ON messages.id = turns.message_id AND messages.source IS NULL
         WHERE turns.task_id = ? AND turns.status IN ('finished', 'failed', 'stopped')
         ORDER BY turns.rowid DESC`,
      )
      .get(taskId);
    status = last === undefined ? "idle" : (ENDED[String(last.status)] ?? "idle");
  }
  const waitingFor = status === "waiting" ? String(asking?.kind) : null;
  const changed = db
    .prepare(
      `UPDATE tasks SET status = ?, waiting_for = ?, updated_at = ?, last_sequence = ?
       WHERE id = ?`,
    )
    .run(status, waitingFor, event.occurredAt, event.sequence, taskId);
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

const value = (event: StoredEvent, key: string): string => {
  const found = event.payload[key];
  if (typeof found !== "string") throw new Error(`${event.kind} has no ${key}`);
  return found;
};

/** Keeps what the event says became of a private answer. */
const setDelivery = (db: DatabaseSync, event: StoredEvent): void =>
  void db
    .prepare(
      `UPDATE requests SET action_json = json_patch(COALESCE(action_json, '{}'), ?)
       WHERE turn_id = ? AND id = ?`,
    )
    .run(
      JSON.stringify({ delivery: value(event, "delivery") }),
      value(event, "turnId"),
      value(event, "requestId"),
    );

const orNullValue = (event: StoredEvent, key: string): unknown => event.payload[key] ?? null;

/**
 * Where a turn's `heldTo` is kept until its agent has its message or it finished:
 * `turns.subscription_id` is set anew as it begins.
 */
const HELD_TURN = "held-turn:";
export const heldTo = (db: DatabaseSync, turnId: string): string | undefined =>
  readMeta(db, HELD_TURN + turnId);
const dropHeld = (db: DatabaseSync, turnId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(HELD_TURN + turnId);
/** The ended turn of the task that is still held whose message `commandId` sends again. */
export const heldRun = (
  db: DatabaseSync,
  taskId: string,
  commandId: string,
): string | undefined => {
  const ended = db
    .prepare(
      `SELECT turns.id, turns.message_id FROM meta
       JOIN turns ON turns.id = substr(meta.key, length(?1) + 1)
       WHERE meta.key > ?1 AND meta.key < ?1 || '~' AND turns.task_id = ?2
         AND turns.status IN ('failed', 'stopped')`,
    )
    .all(HELD_TURN, taskId)
    .find((row) => commandId.startsWith(sendAgainPrefix(String(row.message_id))));
  return ended && String(ended.id);
};
/** Where a turn's `sentFor` is kept until it ends, and, while it asks the person, what it says. */
const SENT_TURN = "sent-turn:";
const ASKS_TURN = "asks-turn:";
export const sentFor = (db: DatabaseSync, turnId: string): SentFor | undefined => {
  const kept = readMeta(db, SENT_TURN + turnId);
  return kept === undefined ? undefined : (JSON.parse(kept) as SentFor);
};
const asksNoMore = (db: DatabaseSync, turnId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(ASKS_TURN + turnId);
export const dropSentFor = (db: DatabaseSync, turnId: string): void => {
  asksNoMore(db, turnId);
  db.prepare("DELETE FROM meta WHERE key IN (?, ?, ?)").run(
    SENT_TURN + turnId,
    BEGAN_TURN + turnId,
    AWAKE_TURN + turnId,
  );
};
/**
 * Kept of a turn an attempt of which began while its bot's settings file couldn't be opened
 * (`bots/folder-held.ts`): no attempt or call of it, however late, gets the bot's accounts.
 */
const FOLDER_HELD_TURN = "folder-held-turn:";
export const beganHeld = (db: DatabaseSync, turnId: string): boolean =>
  readMeta(db, FOLDER_HELD_TURN + turnId) !== undefined;
/** When the message of a turn a limit stopped went again, where that was late (`TurnRetry.triedAt`). */
const TRIED_TURN = "tried-turn:";
export const keepTriedAt = (db: DatabaseSync, turnId: string, at: number): void =>
  writeMeta(db, TRIED_TURN + turnId, String(at));
/** What a turn began on, until it ends: what tells that a message is for something else. */
const BEGAN_TURN = "began-turn:";
/** How long this computer had been awake as a turn first began, until it ends (`awakeAt`). */
const AWAKE_TURN = "awake-turn:";
export const keepAwakeAt = (db: DatabaseSync, turnId: string, at: number): void => {
  const runs = db.prepare("SELECT 1 FROM turns WHERE id = ? AND status = 'running'");
  if (runs.get(turnId) !== undefined) writeMeta(db, AWAKE_TURN + turnId, Math.round(at));
};
/**
 * What a turn begins on: what its message was sent for, or, for one that keeps none (a routine's, a
 * bot's), its own computer and the subscription and model it `begins` on, wherever its bot is now.
 */
export const startsOn = (
  db: DatabaseSync,
  turnId: string,
  begins: Payload,
): SentFor | undefined => {
  const sent = sentFor(db, turnId);
  if (sent !== undefined) return sent;
  const turn = db.prepare("SELECT task_id, works_on FROM turns WHERE id = ?").get(turnId);
  const now = turn && sendsFor(db, String(turn.task_id));
  if (now === undefined) return undefined;
  const { subscriptionId, model } = begins;
  return {
    ...now,
    worksOn: orNull(turn!.works_on, String),
    ...(typeof subscriptionId === "string" && { subscription: subscriptionId }),
    ...(typeof model === "string" && { model }),
  };
};
function keepBeganOn(db: DatabaseSync, turnId: string, begins: Payload): void {
  const on = startsOn(db, turnId, begins);
  if (on !== undefined) writeMeta(db, BEGAN_TURN + turnId, JSON.stringify(on));
}
export const beganOn = (db: DatabaseSync, turnId: string): SentFor | undefined => {
  const kept = readMeta(db, BEGAN_TURN + turnId);
  return kept === undefined ? undefined : (JSON.parse(kept) as SentFor);
};

/** What the task's bot runs on now, the task's own choices over the bot's; `botId`: of a new task. */
export const sendsFor = (db: DatabaseSync, taskId: string, botId?: string): SentFor | undefined => {
  const row = stmt(
    db,
    `SELECT bots.agent, bots.subscription, bots.works_on, bots.permissions,
         CASE WHEN subscriptions.home IS NOT NULL THEN subscriptions.name END AS name,
         COALESCE(tasks.model, bots.model) AS model, COALESCE(tasks.effort, bots.effort) AS effort,
         COALESCE(tasks.fast, bots.fast) AS fast
       FROM bots LEFT JOIN tasks ON tasks.id = ?1
         LEFT JOIN subscriptions ON subscriptions.id = bots.subscription
       WHERE bots.id = COALESCE(?2, (SELECT bot_id FROM tasks WHERE id = ?1))`,
  ).get(taskId, botId ?? null);
  if (row === undefined) return undefined;
  return {
    agent: String(row.agent),
    subscription: String(row.subscription ?? row.agent),
    name: orNull(row.name, String),
    worksOn: orNull(row.works_on, String),
    model: orNull(row.model, String),
    effort: orNull(row.effort, String),
    fast: row.fast === 1,
    asks: row.permissions === "ask",
  };
};
/** The same of a message sent into a run, or an answer it was given, kept with that until it is over. */
export const steerSentFor = (db: DatabaseSync, messageId: string): SentFor | undefined => {
  const row = db
    .prepare(
      `SELECT json_extract(payload_json, '$.sentFor') AS sent FROM effects
       WHERE kind IN ('turn.steer', 'request.respond') AND status IN ('pending', 'running')
         AND json_extract(payload_json, '$.messageId') = ? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(messageId);
  return row?.sent == null ? undefined : (JSON.parse(String(row.sent)) as SentFor);
};
export const keepSentFor = (db: DatabaseSync, turnId: string, sent: SentFor | undefined): void => {
  if (sent !== undefined) writeMeta(db, SENT_TURN + turnId, JSON.stringify(sent));
};

/** The same for every turn of a task that goes. */
export const dropHeldIn = (db: DatabaseSync, taskId: string): void => {
  const drop = db.prepare(
    "DELETE FROM meta WHERE key IN (SELECT ? || id FROM turns WHERE task_id = ?)",
  );
  for (const kept of [
    HELD_TURN,
    SENT_TURN,
    ASKS_TURN,
    BEGAN_TURN,
    AWAKE_TURN,
    TRIED_TURN,
    FOLDER_HELD_TURN,
  ])
    drop.run(kept, taskId);
};

/**
 * A turn for the message, waiting in its task's lane. Sent for a machine bots work on, it is bound
 * to that machine and to the subscription its bot runs on now. One sent `held` starts only while
 * its bot still works there, on that subscription. A person's keeps all its bot runs on now (`byClient`),
 * and one that comes back from a run it was sent into what its bot ran on then (`steerSentFor`). One
 * that waited for its limit's reset keeps what was kept for the turn that stopped (`waitedAs`).
 */
export function queueTurn(
  db: DatabaseSync,
  event: StoredEvent,
  turnId: string,
  messageId: string,
): void {
  const bot = db
    .prepare(
      `SELECT bots.works_on, bots.subscription FROM tasks JOIN bots ON bots.id = tasks.bot_id
       WHERE tasks.id = ?`,
    )
    .get(event.taskId);
  const steered = steerSentFor(db, messageId);
  const worksOn = steered === undefined ? (bot?.works_on ?? null) : steered.worksOn;
  const subscription = steered?.subscription ?? bot?.subscription ?? null;
  db.prepare(
    `INSERT INTO turns (id, task_id, message_id, status, created_at, works_on, subscription_id)
     VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
  ).run(
    turnId,
    event.taskId,
    messageId,
    event.occurredAt,
    worksOn,
    worksOn === null ? null : subscription,
  );
  if (event.payload.held === true) writeMeta(db, HELD_TURN + turnId, String(bot?.subscription));
  const { byClient, waitedAs } = event.payload;
  const waited = typeof waitedAs === "string" ? sentFor(db, waitedAs) : undefined;
  keepSentFor(db, turnId, waited ?? (byClient === true ? sendsFor(db, event.taskId!) : steered));
  if (waited !== undefined) dropSentFor(db, String(waitedAs));
  // A message that could not steer the turn it was sent to gets a turn of its own.
  db.prepare(
    `UPDATE messages SET status = 'sent', turn_id = NULL, calls_before = NULL
     WHERE id = ? AND status = 'steered'`,
  ).run(messageId);
}

/** The event's task keeps no conversation of its agent to go on with. */
function forgetConversation(db: DatabaseSync, { taskId }: StoredEvent): void {
  db.prepare(
    `UPDATE tasks SET agent_session_id = NULL, agent_subscription = NULL, agent_home = NULL
     WHERE id = ?`,
  ).run(taskId);
}

/** Each changes its rows, then the task's status. */
const projectors: Record<string, Projector> = {
  "turn.queued"(db, event) {
    const messageId = value(event, "messageId");
    const { forwardedAnswer, ordinal } = event.payload;
    if (typeof forwardedAnswer === "string") {
      // The earlier turn never took the answer. Only the new turn can mark it handed.
      db.prepare(
        `UPDATE messages SET text = ?, ordinal = ?, turn_id = NULL, calls_before = NULL,
           handed_at = NULL WHERE id = ?`,
      ).run(forwardedAnswer, Number(ordinal), messageId);
    }
    queueTurn(db, event, value(event, "turnId"), messageId);
    // A delayed steer must never reach a later attempt of the same remote turn.
    if (event.payload.worksOn !== undefined) {
      db.prepare(
        `UPDATE effects SET status = 'cancelled', payload_json = '{}', completed_at = ?, updated_at = ?
         WHERE kind = 'turn.steer' AND status IN ('pending', 'running')
           AND json_extract(payload_json, '$.messageId') = ?`,
      ).run(event.occurredAt, event.occurredAt, messageId);
    }
    // Given before (a steer sent now clears the mark until it is tried, `message.steered`): it
    // stays given in its own turn.
    if (event.payload.handed === true) {
      db.prepare("UPDATE messages SET handed_at = COALESCE(handed_at, ?) WHERE id = ?").run(
        event.occurredAt,
        messageId,
      );
    }
  },
  "turn.began"(db, event) {
    // The subscription it runs on, kept whatever the bot runs on later, and, for a named one, the
    // folder it was confirmed on then: what a retry of this turn may run in.
    const { subscriptionId, ordinal } = event.payload;
    // A message that waited while others ran takes the place where it runs.
    if (typeof ordinal === "number")
      db.prepare(
        "UPDATE messages SET ordinal = ? WHERE id = (SELECT message_id FROM turns WHERE id = ?)",
      ).run(ordinal, value(event, "turnId"));
    db.prepare(
      `UPDATE turns SET status = 'running', started_at = ?, can_steer = ?, subscription_id = ?
       WHERE id = ?`,
    ).run(
      event.occurredAt,
      event.payload.canSteer === true ? 1 : 0,
      typeof subscriptionId === "string" ? subscriptionId : null,
      value(event, "turnId"),
    );
    asksNoMore(db, value(event, "turnId"));
    keepBeganOn(db, value(event, "turnId"), event.payload);
    if (typeof subscriptionId === "string") {
      db.prepare(
        `INSERT OR REPLACE INTO turn_homes (turn_id, home_identity)
         SELECT ?, home_identity FROM subscriptions WHERE id = ? AND home_identity IS NOT NULL`,
      ).run(value(event, "turnId"), subscriptionId);
    }
    // Whether this turn was asked to run fast on a model the agent does not say can.
    db.prepare("UPDATE tasks SET fast_unavailable = ? WHERE id = ?").run(
      event.payload.fastUnavailable === true ? 1 : 0,
      event.taskId,
    );
    if (event.payload.apart === true) forgetConversation(db, event);
    beginAttempt(db, event);
  },
  /** What a restart did to a turn, told on its own: a put-back turn its agent took again. */
  "turn.recovery"(db, event) {
    keepRecovery(db, value(event, "turnId"), event.payload.recovery);
  },
  /** A turn a restart put back while it ran, begun again: its attempt, not the turn, begins. */
  "turn.resumed"(db, event) {
    beginAttempt(db, event);
  },
  /**
   * A turn whose input never went to its agent, put back by a restart: a new attempt, and its
   * start back where it was in its task's lane, ahead of what was queued after it.
   */
  "turn.recovering"(db, event) {
    const turnId = value(event, "turnId");
    db.prepare(
      `INSERT INTO turn_attempts (turn_id, generation, phase, recovered_at, updated_at)
       VALUES (?, (SELECT COALESCE(MAX(generation), 0) + 1 FROM turn_attempts WHERE turn_id = ?),
         'queued', ?, ?)`,
    ).run(turnId, turnId, event.occurredAt, event.occurredAt);
    // Its own start, as it was queued: the same row, so the same place; due now, its attempt not
    // counted, as one put back at a close is.
    db.prepare(
      `UPDATE effects SET status = 'pending', attempt_count = MAX(attempt_count - 1, 0),
         available_at = ?, updated_at = ?
       WHERE kind = 'turn.start' AND ${RUNNING_EFFECT}
         AND json_extract(payload_json, '$.turnId') = ?`,
    ).run(event.occurredAt, event.occurredAt, turnId);
  },
  /**
   * The turn goes on in a new conversation of its agent: the task keeps no conversation to resume,
   * and the turn has a new attempt, begun with its input not yet given, on what the one before it
   * ran on. A restart from here puts it back as it does any such attempt.
   */
  "turn.afresh"(db, event) {
    const turnId = value(event, "turnId");
    forgetConversation(db, event);
    attemptTo(db, turnId, "ended", event.occurredAt);
    db.prepare(
      `INSERT INTO turn_attempts (turn_id, generation, phase, started_at, subscription_id, model,
         folder, updated_at)
       SELECT turn_id, ?, 'claimed', ?, subscription_id, model, folder, ? FROM turn_attempts
       WHERE turn_id = ? ORDER BY generation DESC LIMIT 1`,
    ).run(Number(event.payload.generation), event.occurredAt, event.occurredAt, turnId);
  },
  /** The turn's message given to the agent's program. */
  "turn.handed"(db, event) {
    // A named subscription's turn is kept with the folder its input is given in, which its retry
    // may run in: the folder it began in may have been replaced and confirmed while its session
    // opened, or while an old one closed, and the input then went to a session in the new one. The
    // runner hands it over only while its session's folder is the one confirmed, checked with
    // nothing between that and this commit, so that is the folder read here (read once, as
    // `agent.session`'s is: an event is projected only in the transaction that decided it). A
    // retry's own turn keeps the folder it was allowed to run in; a turn never handed over keeps
    // the folder it began in.
    db.prepare(
      `INSERT OR REPLACE INTO turn_homes (turn_id, home_identity)
       SELECT turns.id, subscriptions.home_identity FROM turns
         JOIN subscriptions ON subscriptions.id = turns.subscription_id
       WHERE turns.id = ? AND subscriptions.home_identity IS NOT NULL
         AND subscriptions.home_changed = 0
         AND NOT EXISTS (SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id)`,
    ).run(value(event, "turnId"));
    // Its bot is told the task's name here, which stays in what it was given when it changes later.
    db.prepare(
      `UPDATE turns SET read_unproven = MAX(read_unproven, 1) WHERE id = ? AND EXISTS (SELECT 1 FROM tasks
         WHERE tasks.id = turns.task_id AND title_person IS NOT NULL AND title_person IS NOT ?)`,
    ).run(value(event, "turnId"), localPerson(db));
    // Given again, in a new conversation that holds them too: what was given late with the turn's
    // own message keeps the mark they share.
    db.prepare(
      `UPDATE messages SET handed_at = ?1 WHERE ${givenLate("messages")}
         AND (task_id, handed_at) = (SELECT asked.task_id, asked.handed_at FROM turns
           JOIN messages AS asked ON asked.id = turns.message_id WHERE turns.id = ?2)`,
    ).run(event.occurredAt, value(event, "turnId"));
    db.prepare(
      "UPDATE messages SET handed_at = ? WHERE id = (SELECT message_id FROM turns WHERE id = ?)",
    ).run(event.occurredAt, value(event, "turnId"));
    // Written, and flushed with this commit, before the input goes: from here a restart can't
    // know whether the agent has it.
    attemptTo(db, value(event, "turnId"), "sending", event.occurredAt);
    // The replies that came back late, given with the turn, and the lines its note told of.
    const {
      replies = [],
      lines = [],
      leftOut = [],
    } = event.payload as Record<string, string[] | undefined>;
    for (const id of [...replies, ...lines]) {
      db.prepare("UPDATE messages SET handed_at = ? WHERE id = ?").run(
        event.occurredAt,
        String(id),
      );
    }
    if (leftOut.length > 0) keepLeftOut(db, String(value(event, "turnId")), leftOut);
  },
  /** With `reason` when the engine asked, not a person. */
  "turn.stopping"(db, event) {
    db.prepare("UPDATE turns SET stop_requested = 1, stop_reason = ? WHERE id = ?").run(
      event.payload.reason === "limit" ? "limit" : null,
      value(event, "turnId"),
    );
  },
  "turn.ended"(db, event) {
    const turnId = value(event, "turnId");
    db.prepare(
      `UPDATE turns SET status = ?, ended_at = ?, failure_kind = ?, failure_message = ?,
         failure_detail = ?, failure_choice = ?, resets_at = ?, stop_reason = ?,
         ran_model = ?, ran_effort = ? WHERE id = ?`,
    ).run(
      value(event, "status"),
      event.occurredAt,
      orNullValue(event, "failureKind") as string | null,
      orNullValue(event, "failureMessage") as string | null,
      orNullValue(event, "failureDetail") as string | null,
      orNullValue(event, "failureChoice") as string | null,
      orNullValue(event, "resetsAt") as number | null,
      event.payload.stopReason === "limit" ? "limit" : null,
      orNullValue(event, "ranModel") as string | null,
      orNullValue(event, "ranEffort") as string | null,
      turnId,
    );
    // Its program ended by itself: what waits in the task doesn't go at once (`recovery.ts`). One
    // that never began had none (`message.requeue`).
    if (event.payload.failureKind === "process-ended")
      db.prepare(
        `UPDATE effects SET available_at = MAX(available_at, ?), updated_at = ?
         WHERE kind = 'turn.start' AND ${PENDING_EFFECT} AND task_id = ?
           AND EXISTS (SELECT 1 FROM turns WHERE id = ? AND started_at IS NOT NULL)`,
      ).run(event.occurredAt + PROGRAM_ENDED_WAIT_MS, event.occurredAt, event.taskId, turnId);
    // One whose agent never had its message stays held for when that is sent again (`heldRun`).
    const had = db.prepare(`SELECT 1 FROM turns WHERE id = ? AND ${HANDED}`).get(turnId);
    if (event.payload.status === "finished" || had) dropHeld(db, turnId);
    if (event.payload.status === "stopped" && !had) leaveOutOfNotes(db, turnId);
    dropSentFor(db, turnId);
    const { replyId, answeredRequest } = event.payload;
    if (typeof replyId === "string" && typeof answeredRequest === "string") {
      db.prepare(
        `UPDATE messages SET answers_json = json_set(answers_json, '$.replyId', ?)
         WHERE task_id = ? AND turn_id = ? AND json_extract(answers_json, '$.turnId') = ?
           AND json_extract(answers_json, '$.requestId') = ?`,
      ).run(replyId, event.taskId, turnId, turnId, answeredRequest);
    }
    keepRecovery(db, turnId, event.payload.recovery);
    keepUsed(db, event);
    keepRunUse(db, event);
    attemptTo(db, turnId, "ended", event.occurredAt);
    // Whatever the turn left open ends with it, but a question: it never expires.
    db.prepare(
      `UPDATE items SET status = 'interrupted', ended_at = ?
       WHERE turn_id = ? AND status = 'running'`,
    ).run(event.occurredAt, turnId);
    broughtByCalls(db, String(event.taskId), turnId);
    // An approval the engine's restart closed says so on its own row, every one of them.
    db.prepare(
      `UPDATE requests SET status = 'closed', closed_by_restart = ?
       WHERE turn_id = ? AND status = 'open' AND kind = 'approval'`,
    ).run(event.payload.failureKind === "engine-restarted" ? 1 : null, turnId);
    db.prepare(
      `UPDATE messages SET status = 'whole'
       WHERE task_id = ? AND turn_id = ? AND role = 'bot' AND status = 'streaming'`,
    ).run(event.taskId, turnId);
    firstAnswer(db, event);
  },
  "turn.cancelled"(db, event) {
    const messageId = value(event, "messageId");
    // The folder it began in goes with it. The copy of a person's message handed to another bot,
    // removed, has no turn here.
    const { turnId } = event.payload;
    if (typeof turnId === "string") {
      db.prepare("DELETE FROM turn_homes WHERE turn_id = ?").run(turnId);
      db.prepare("DELETE FROM turns WHERE id = ?").run(turnId);
      dropHeld(db, turnId);
      dropSentFor(db, turnId);
      db.prepare("DELETE FROM meta WHERE key = ?").run(TRIED_TURN + turnId);
    }
    // An answer an archive set aside stays, its question answered, for the task's next turn.
    if (event.payload.answerKept === true) return;
    // An answer the agent never had: its question is open again, as before it was answered.
    db.prepare(
      `UPDATE requests SET status = 'open', answer_json = NULL, answered_at = NULL, answered_by = NULL
       WHERE status = 'answered' AND (turn_id, id) =
         (SELECT json_extract(answers_json, '$.turnId'), json_extract(answers_json, '$.requestId')
          FROM messages WHERE id = ?)`,
    ).run(messageId);
    passAgain(db, messageId);
    forgetAgain(db, "SELECT ? AS id", messageId);
    db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
    // Its files go with it.
    db.prepare("DELETE FROM files WHERE message_id = ?").run(messageId);
    // And its words, files and links leave the event that sent it, its reactions those that set them.
    db.prepare(
      `UPDATE events SET payload_json = json_set(payload_json, '$.text', '',
         '$.files', json('[]'), '$.copies', json('[]'), '$.links', json('[]'))
       WHERE task_id = ? AND kind = 'message.sent'
         AND json_extract(payload_json, '$.messageId') = ?`,
    ).run(event.taskId, messageId);
    db.prepare(
      `UPDATE events SET payload_json = json_set(payload_json, '$.reactions', json('[]'))
       WHERE task_id = ? AND kind = 'message.reacted'
         AND json_extract(payload_json, '$.messageId') = ?`,
    ).run(event.taskId, messageId);
  },
  /** A steered message given to the agent's program. */
  "message.handed"(db, event) {
    db.prepare("UPDATE messages SET handed_at = ? WHERE id = ?").run(
      event.occurredAt,
      value(event, "messageId"),
    );
  },
  /**
   * A waiting message sent now into the running turn. Its handover mark is cleared, as a steer's
   * is before it is given: `message.handed` sets it again for this steer, as a client's fold does.
   */
  "message.steered"(db, event) {
    db.prepare("DELETE FROM turns WHERE id = ?").run(value(event, "queuedTurnId"));
    dropSentFor(db, value(event, "queuedTurnId"));
    db.prepare(
      `UPDATE messages SET status = 'steered', turn_id = ?, calls_before = ?, handed_at = NULL,
         ordinal = COALESCE(?, ordinal)
       WHERE id = ?`,
    ).run(
      value(event, "turnId"),
      typeof event.payload.callsBefore === "number" ? event.payload.callsBefore : null,
      typeof event.payload.ordinal === "number" ? event.payload.ordinal : null,
      value(event, "messageId"),
    );
  },
  /**
   * The turn goes first: each turn `behind` keeps its id and its row and moves after it, in order.
   * Their starts still waiting are cancelled; the event's command queues new ones behind. `now`: a
   * person sent it now, which its own start keeps.
   */
  "turn.moved-first"(db, event) {
    if (event.payload.now === true)
      db.prepare(
        `UPDATE effects
         SET payload_json = json_set(payload_json, '$.now', json('true')), updated_at = ?
         WHERE kind = 'turn.start' AND ${PENDING_EFFECT}
           AND json_extract(payload_json, '$.turnId') = ?`,
      ).run(event.occurredAt, value(event, "turnId"));
    for (const turnId of event.payload.behind as string[]) {
      // Deleting a turn to move it would also delete its attempts and let it reuse a begin receipt.
      db.prepare("UPDATE turns SET rowid = (SELECT MAX(rowid) + 1 FROM turns) WHERE id = ?").run(
        turnId,
      );
      db.prepare(
        `UPDATE effects SET status = 'cancelled', payload_json = '{}', completed_at = ?,
           updated_at = ?, last_error = 'Moved behind a message sent now.'
         WHERE kind = 'turn.start' AND ${PENDING_EFFECT}
           AND json_extract(payload_json, '$.turnId') = ?`,
      ).run(event.occurredAt, event.occurredAt, turnId);
    }
  },
  "turn.requeued"(db, event) {
    const turnId = value(event, "turnId");
    db.prepare(
      "UPDATE turns SET status = 'queued', started_at = NULL, can_steer = 0 WHERE id = ?",
    ).run(turnId);
    db.prepare("DELETE FROM meta WHERE key = ?").run(AWAKE_TURN + turnId);
    // Its attempt gave nothing, so it doesn't count as begun: the time limit counts from the begin
    // whose input goes. Kept, ended, so the next attempt is a new one with ids of its own.
    db.prepare(
      `UPDATE turn_attempts SET phase = 'ended', started_at = NULL, updated_at = ?
       WHERE turn_id = ? AND generation = (SELECT MAX(generation) FROM turn_attempts WHERE turn_id = ?)`,
    ).run(event.occurredAt, turnId, turnId);
  },
  /**
   * The task no longer has `model` of its own, which its bot's program doesn't offer: what waits in
   * it for its bot as it is now, and for that model, is sent for the bot's model and effort instead.
   */
  "turn.model.left"(db, event) {
    const taskId = event.taskId!;
    const now = sendsFor(db, taskId);
    if (!now) return;
    const waiting = db.prepare("SELECT id FROM turns WHERE task_id = ? AND status = 'queued'");
    for (const { id } of waiting.all(taskId)) {
      const sent = sentFor(db, String(id));
      if (!sent || sent.model !== event.payload.model || sent.agent !== now.agent) continue;
      if (sent.subscription !== now.subscription || sent.worksOn !== now.worksOn) continue;
      keepSentFor(db, String(id), { ...sent, model: now.model, effort: now.effort });
    }
  },
  /** A waiting turn that can't run on what it was sent for: it waits for the person's answer. */
  "turn.held"(db, event) {
    const { turnId, meantFor } = event.payload;
    writeMeta(db, ASKS_TURN + String(turnId), JSON.stringify(meantFor));
  },
  /** The person said to send it with what its bot runs on now: that is what it is sent for. */
  "turn.rebound"(db, event) {
    const turnId = value(event, "turnId");
    asksNoMore(db, turnId);
    keepSentFor(db, turnId, sendsFor(db, event.taskId!));
    const { worksOn, subscription } = sentFor(db, turnId)!;
    db.prepare("UPDATE turns SET works_on = ?, subscription_id = ? WHERE id = ?").run(
      worksOn,
      worksOn === null ? null : subscription,
      turnId,
    );
  },
  "turns.woken"(db, event) {
    // Their starts are made anew behind this, in the order the turns were sent.
    for (const turnId of event.payload.turnIds as string[]) {
      asksNoMore(db, turnId);
      db.prepare(
        `UPDATE effects SET status = 'cancelled', payload_json = '{}', completed_at = ?,
           updated_at = ?, last_error = 'Started again with its machine.'
         WHERE kind = 'turn.start' AND ${PENDING_EFFECT}
           AND json_extract(payload_json, '$.turnId') = ?`,
      ).run(event.occurredAt, event.occurredAt, turnId);
    }
  },
  "agent.session"(db, event) {
    // Kept with the folder its session was opened in: the decider let it through only while that
    // folder is the one its subscription is confirmed on, in this same commit, so that is the one
    // read here. A report whose folder wasn't checked keeps none, which proves nothing.
    // This read is right only because an event is projected once, by the record's `#append`, in
    // the transaction that decided it (a repeated command returns its stored events, unprojected;
    // following, reopening and pruning project nothing). Were events ever projected again later,
    // the folder read here would be the one confirmed then: the folder the session was opened in
    // would have to be carried to this write instead.
    const { subscription, inFolder, givenHash } = event.payload;
    const named = typeof subscription === "string" ? subscription : null;
    db.prepare(
      `UPDATE tasks SET agent_session_id = ?, agent_subscription = ?,
         agent_home = CASE WHEN ? THEN (SELECT home_identity FROM subscriptions WHERE id = ?) END
       WHERE id = ?`,
    ).run(
      value(event, "agentSessionId"),
      named === null
        ? null
        : keptMadeOn(named, typeof givenHash === "string" ? givenHash : undefined),
      inFolder === true ? 1 : 0,
      named,
      event.taskId,
    );
    if (event.payload.begun === true)
      keepBegun(db, String(event.taskId), value(event, "agentSessionId"));
  },
  "bot.message"(db, event) {
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal,
         calls_before, call_id, brief_json, reply_json)
       VALUES (?, ?, 'bot', ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET text = excluded.text, status = excluded.status
         WHERE messages.status <> 'whole'`,
    ).run(
      value(event, "messageId"),
      event.taskId,
      value(event, "text"),
      value(event, "status"),
      value(event, "turnId"),
      event.occurredAt,
      Number(event.payload.ordinal),
      typeof event.payload.callsBefore === "number" ? event.payload.callsBefore : null,
      callOf(event.payload.call),
      event.payload.brief === undefined ? null : JSON.stringify(event.payload.brief),
      event.payload.thread === undefined ? null : JSON.stringify(event.payload.thread),
    );
    attemptTo(db, value(event, "turnId"), "accepted", event.occurredAt);
  },
  "message.progress"(db, event) {
    const mark = db.prepare("UPDATE messages SET progress = ? WHERE id = ? AND task_id = ?");
    for (const id of event.payload.messageIds as string[])
      mark.run(event.payload.progress === true ? 1 : null, id, event.taskId);
  },
  "item.changed"(db, event, { told }) {
    const turnId = value(event, "turnId");
    attemptTo(db, turnId, "accepted", event.occurredAt);
    db.prepare(
      `INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, input_json,
         ordinal, started_task_id, started_at, ended_at, changes_json, engine_tool, engine_title,
         engine_existed, files_read_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?,
         (SELECT COALESCE(MAX(ordinal), 0) + 1 FROM items WHERE turn_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (turn_id, id) DO UPDATE SET kind = excluded.kind, status = excluded.status,
         title = excluded.title, detail_json = excluded.detail_json,
         input_json = COALESCE(excluded.input_json, items.input_json),
         started_task_id = COALESCE(excluded.started_task_id, started_task_id),
         ended_at = COALESCE(items.ended_at, excluded.ended_at),
         changes_json = COALESCE(excluded.changes_json, items.changes_json),
         engine_tool = COALESCE(items.engine_tool, excluded.engine_tool),
         engine_title = COALESCE(items.engine_title, excluded.engine_title),
         engine_existed = COALESCE(items.engine_existed, excluded.engine_existed),
         files_read_json = COALESCE(excluded.files_read_json, items.files_read_json)`,
    ).run(
      turnId,
      value(event, "itemId"),
      event.taskId,
      value(event, "kind"),
      value(event, "status"),
      value(event, "title"),
      JSON.stringify(
        told === undefined ? (event.payload.detail ?? null) : { shown: event.payload.detail, told },
      ),
      event.payload.inputCut === true
        ? "null"
        : event.payload.input === undefined
          ? null
          : JSON.stringify(event.payload.input),
      turnId,
      typeof event.payload.startedTaskId === "string" ? event.payload.startedTaskId : null,
      // An item first reported already done was never seen start: it has an end and no start.
      event.payload.status === "running" ? event.occurredAt : null,
      event.payload.status === "running" ? null : event.occurredAt,
      event.payload.changes !== undefined
        ? JSON.stringify(event.payload.changes)
        : // A command said to have only read is kept as one that changed no file.
          event.payload.onlyReads === true
          ? "[]"
          : null,
      typeof event.payload.engineTool === "string" ? event.payload.engineTool : null,
      typeof event.payload.engineTool !== "string"
        ? null
        : event.payload.engineRefused === true
          ? event.payload.refusedFiles === undefined
            ? null
            : JSON.stringify(event.payload.refusedFiles)
          : typeof event.payload.engineTitle === "string"
            ? event.payload.engineTitle
            : null,
      typeof event.payload.engineTool !== "string"
        ? null
        : event.payload.engineExisted === true
          ? 1
          : event.payload.engineRefused === true
            ? REFUSED
            : null,
      event.payload.filesRead === undefined ? null : JSON.stringify(event.payload.filesRead),
    );
    if (event.payload.status === "completed") {
      recordChanges(db, event, Number(event.payload.changesTotal) > ITEM_CHANGES_MAX);
    }
    if (event.payload.status !== "running")
      broughtByCalls(db, String(event.taskId), turnId, value(event, "itemId"));
  },
  /** More of a completed item's changes than its `item.changed` event carries. */
  "item.files"(db, event) {
    recordChanges(db, event);
  },
  "request.changed"(db, event) {
    const key = [value(event, "turnId"), value(event, "requestId")];
    const action = event.payload.action as RequestAction | undefined;
    if (
      event.payload.status === "answered" &&
      (action?.macAccess === "granted" || action?.macControl === "given")
    ) {
      db.prepare(
        "UPDATE requests SET action_json = ? WHERE turn_id = ? AND id = ? AND status = 'answered'",
      ).run(JSON.stringify(action), ...key);
      return;
    }
    attemptTo(db, value(event, "turnId"), "accepted", event.occurredAt);
    db.prepare(
      `INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at,
         action_json, item_id)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?) ON CONFLICT (turn_id, id) DO NOTHING`,
    ).run(
      ...key,
      event.taskId,
      value(event, "kind"),
      value(event, "prompt"),
      JSON.stringify(event.payload.options ?? []),
      event.occurredAt,
      detailsJson(event.payload),
      typeof event.payload.itemId === "string" ? event.payload.itemId : null,
    );
    // What became of an email a bot asked to send: the engine's own record of it (`mail.state`).
    if (action?.mail !== undefined) {
      db.prepare("UPDATE requests SET action_json = ? WHERE turn_id = ? AND id = ?").run(
        JSON.stringify(action),
        ...key,
      );
    }
    // The bot's access ended under the card of a draft: the engine's own word, beside what it kept.
    if (event.payload.status === "dismissed" && action?.accessEnded === true) {
      db.prepare(
        `UPDATE requests SET action_json = json_set(action_json, '$.accessEnded', json('true'))
         WHERE turn_id = ? AND id = ? AND status = 'open'`,
      ).run(...key);
    }
    // A change to the setting closed the card that asks to turn it off.
    if (event.payload.stopAsking === "changed") {
      db.prepare("UPDATE requests SET action_json = ? WHERE turn_id = ? AND id = ?").run(
        detailsJson(event.payload),
        ...key,
      );
    }
    // The agent stopped waiting: an approval is closed, a question stays open (it never expires).
    const status = value(event, "status");
    if (status === "answered" || status === "dismissed") {
      if (event.payload.unanswered === true)
        db.prepare(
          `UPDATE requests SET action_json =
             json_set(COALESCE(action_json, '{}'), '$.unanswered', json('true'))
           WHERE turn_id = ? AND id = ? AND status = 'open' AND kind = 'approval'`,
        ).run(...key);
      db.prepare(
        `UPDATE requests SET status = ? WHERE turn_id = ? AND id = ? AND status = 'open'
           AND (? = 'answered' OR kind = 'approval')`,
      ).run(status === "answered" ? "answered" : "closed", ...key, status);
    }
  },
  "request.answered"(db, event) {
    const answered = db
      .prepare(
        `UPDATE requests SET status = 'answered', answer_json = ?, answered_at = ?, answered_by = ?
         WHERE turn_id = ? AND id = ? RETURNING kind, action_json`,
      )
      .get(
        JSON.stringify(event.payload.answer),
        event.occurredAt,
        speakerColumns(db, event.payload.speaker)[0],
        value(event, "turnId"),
        value(event, "requestId"),
      );
    if (answered === undefined) return;
    if (event.payload.delivery !== undefined) setDelivery(db, event);
    broughtByYes(db, String(event.taskId), {
      id: value(event, "requestId"),
      kind: answered.kind as AgentRequest["kind"],
      ...keptDetails(answered.action_json),
      optionId: (event.payload.answer as { optionId?: unknown } | null)?.optionId,
    });
  },
  /** What became of a private answer. `reopened`: its program never got it, so it is asked again. */
  "request.delivery"(db, event) {
    setDelivery(db, event);
    if (event.payload.reopened === true)
      db.prepare(
        `UPDATE requests SET status = 'open', answer_json = NULL, answered_at = NULL,
           answered_by = NULL
         WHERE turn_id = ? AND id = ? AND status = 'answered'`,
      ).run(value(event, "turnId"), value(event, "requestId"));
  },
  "request.accounts-closed"(db, event) {
    db.prepare(
      `UPDATE requests SET action_json = json_set(
         json_remove(COALESCE(action_json, '{}'), '$.closesAccounts'), '$.accountsClosed', json('true'))
       WHERE turn_id = ? AND id = ?`,
    ).run(value(event, "turnId"), value(event, "requestId"));
  },
  "request.closed"(db, event) {
    db.prepare(
      `UPDATE requests SET status = 'closed'
       WHERE turn_id = ? AND id = ? AND status IN ('open', 'answered')`,
    ).run(value(event, "turnId"), value(event, "requestId"));
  },
  // The target task's own event projects its state. This copy reaches the sender's followers, and
  // keeps that a call was given the reply, and whose words it holds, which nothing else says.
  "handoff.target"(db, { taskId, payload, occurredAt }) {
    if (payload.targetEnd !== "replied") return;
    passGoogleRead(db, payload.taskId, taskId);
    db.prepare(
      `UPDATE handoffs SET reply_back = ?, person_id = ?, allowed = ?, unproven = ?, given_at = ?
       WHERE task_id = ?`,
    ).run(REPLY_GIVEN, ...speakerColumns(db, payload.speaker), occurredAt, String(payload.taskId));
  },
  /** What a Stop did to a started task's first turn, on the task of the turn that started it. */
  "handoff.stop"(db, event) {
    const changed = db
      .prepare("UPDATE handoffs SET stop = ? WHERE task_id = ? AND source_task_id = ?")
      .run(value(event, "stop"), value(event, "taskId"), event.taskId);
    if (changed.changes !== 1) throw new Error(`${event.kind} names no started task`);
  },
  "request.skipped"(db, event) {
    db.prepare(
      "UPDATE requests SET status = 'skipped', answered_by = ? WHERE turn_id = ? AND id = ?",
    ).run(
      speakerColumns(db, event.payload.speaker)[0],
      value(event, "turnId"),
      value(event, "requestId"),
    );
  },
};

/**
 * Takes the message of a turn stopped before its program had it out of each line that gives its chat
 * to another bot and hasn't been given yet (`chat-note.ts`): its words, and who the line is from.
 * With nobody else's words in it, the line is from who asked that bot. Sent again, the message
 * stays out, as the line no longer counts who wrote it.
 */
function leaveOutOfNotes(db: DatabaseSync, turnId: string): void {
  const message = db
    .prepare(
      `SELECT id, task_id FROM messages WHERE id = (SELECT message_id FROM turns WHERE id = ?)
         AND from_task IS NULL AND ${stoppedUngivenIn("messages.task_id")}`,
    )
    .get(turnId);
  if (message === undefined) return;
  const lines = db
    .prepare(
      `SELECT id, task_id, line_json FROM messages
       WHERE task_id IN (SELECT task_id FROM handoffs WHERE source_task_id = ?1) AND from_task = ?1
         AND handed_at IS NULL AND ${isChatNote("messages")}`,
    )
    .all(String(message.task_id));
  for (const { id, task_id: taskId, line_json: line } of lines) {
    const { ifStopped, ...note } = JSON.parse(String(line)) as ChatNote;
    if (ifStopped === undefined) continue;
    if (ifStopped.id !== message.id) continue;
    const read = note.read.filter((each) => each.id !== message.id);
    db.prepare("UPDATE messages SET line_json = ? WHERE id = ?").run(
      JSON.stringify({ ...note, read, said: ifStopped.said }),
      String(id),
    );
    if (ifStopped.alone)
      db.prepare(
        `UPDATE messages SET (person_id, allowed, unproven) = (
           SELECT person_id, allowed, unproven FROM messages AS request
           WHERE request.task_id = ? AND request.role = 'person' ORDER BY request.ordinal LIMIT 1)
         WHERE id = ?`,
      ).run(String(taskId), String(id));
    else
      db.prepare("UPDATE messages SET person_id = ?, allowed = ?, unproven = ? WHERE id = ?").run(
        ...speakerColumns(db, ifStopped.speaker),
        String(id),
      );
  }
}

/**
 * In SQL, whether the message is the line that says its task's bot is given what was said in a bot
 * team's open chat (`chat-note.ts`).
 */
export const isChatNote = (message: string) => `(${message}.role = 'system'
             AND ${message}.from_task IS NOT NULL AND ${message}.line_json IS NOT NULL
             AND json_extract(${message}.line_json, '$.kind') = 'team-chat-given')`;

/**
 * What a turn is given late, as a condition on the message `late`: a reply that came back, a
 * person's message handed straight to another bot, an answer an archive set aside, or what was
 * said in a bot team's open chat (`isChatNote`, which has a `from_task` too), or the engine's word
 * on a T3 Code thread, never one a turn began with. The same condition says whose words count in the
 * turn (`turns/speaker.ts`). A message's turn is in its own task: looked for there, never among
 * every turn of the record.
 */
export const givenLate = (late: string) => `(${late}.from_task IS NOT NULL
               OR ${late}.handed_to_json IS NOT NULL
               OR (${late}.line_json IS NOT NULL
                 AND json_extract(${late}.line_json, '$.kind') = 't3-thread')
               OR (${late}.answers_json IS NOT NULL AND ${late}.turn_id IS NULL))
             AND NOT EXISTS (SELECT 1 FROM turns AS own WHERE own.task_id = ${late}.task_id
               AND own.message_id = ${late}.id)`;

export const TURN_PROJECTORS: Record<string, Projector> = Object.fromEntries(
  Object.entries(projectors).map(([kind, project]) => [
    kind,
    (db: DatabaseSync, event: StoredEvent, beside: Payload) => {
      project(db, event, beside);
      refreshTask(db, event);
    },
  ]),
);
