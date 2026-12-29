// What only the engine's tools commit and read. None of these kinds is in the scope table, so no
// client can send one; the tool endpoint commits them for the bot its token stands for.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { mark } from "@clawtrate/agents";
import { clockTime, createCheckIn, lineZone, nameFrom } from "../checkins/commands.ts";
import { BOT_MIN_EVERY_MS, nextRun, parseSchedule, type Schedule } from "../checkins/schedule.ts";
import { cronWords, everyWords, zoneCity } from "../checkins/schedule-words.ts";
import { soonAfterRun } from "../checkins/bot-changes.ts";
import { NO_TEAM_FILES, teamChatRefusal, teamRunRefusal } from "../checkins/team-target.ts";
import { MAX_BOT_CHECKINS, type CheckIn } from "../checkins/state.ts";
import { keptFromBot, notSentTo, passGoogleRead } from "../connections/google-models.ts";
import { guardMark } from "../situation.ts";
import { cutAtWord, titleFrom } from "../tasks/commands.ts";
import { chainFrom, chainOf, chainText, tidy } from "../tasks/chain.ts";
import { LAST_SHOWN } from "../tasks/shown.ts";
import { personBegan, startPastLimit } from "../turns/run-limit.ts";
import { startPastWeek } from "../turns/week-limit.ts";
import { GAVE_UP, TASK_ONLY } from "../turns/task-result.ts";
import {
  checkedMessage,
  lateReply,
  nextOrdinal,
  replyRun,
  sendToTask,
  unfinishedBack,
  whyCommandRefused,
  whyNotRunnable,
} from "../turns/commands.ts";
import type {
  Decider,
  Handoff,
  Message,
  NewEvent,
  Payload,
  Projector,
  Reader,
  StateView,
  Task,
  TaskFile,
  Turn,
} from "../types.ts";
import {
  ALLOW_RUN,
  MAX_MESSAGE_FILES,
  MAX_TASK_FILE_BYTES,
  reachesComputer,
  SAME_NAME_MAX,
  type RoutineMade,
} from "../wire/frames.ts";
import { ownPartOf, subscriptionName } from "../subscriptions/record.ts";
import { shownName } from "../bots/index.ts";
import { macAccessWritten, macLevelOf, macPermission } from "../bots/mac-access.ts";
import { isClosedTo } from "../bots/bot.ts";
import { MAX_DOCUMENT_NAME_CHARS, servedType } from "./send-file.ts";
import { MOVED_DURING_RUN, OTHER_COMPUTER, retriedTurns } from "./tool.ts";
import { namedFiles, type KnownFile, type SameName } from "../checkins/files.ts";
import { copyFiles, FILE_NOT_HERE, newFiles, type NamedFile } from "./put.ts";
import { type ChatApproved, chatNoteEvents } from "../turns/chat-note.ts";
import { firstMessageOf, MAX_TASKS_PER_MESSAGE, MESSAGE_FULL } from "../turns/first-message.ts";
import { chatPerson, NOT_MANAGING, RUN_READ_OTHERS } from "../devices/writes.ts";
import { carried, chatOfTurn, forRoutine, speakerColumns, turnPerson } from "../turns/speaker.ts";
import { ownWritten, turnDepth } from "./written.ts";

/**
 * The reply of a handoff's first turn as it came back to the task that asked, once it has: never a
 * message the bot sent from that task with `message_task`, nor the engine's word that the run ended
 * without finishing.
 */
export const cameBack = (state: StateView, handoff: Handoff): Message | undefined =>
  state
    .messages(handoff.sourceTaskId)
    .find(
      (message) =>
        message.fromTask === handoff.taskId &&
        message.unfinished === undefined &&
        !ownWritten(state, message),
    );

/**
 * Whether the bot's own tool `start_task` started the task, from any task of the bot: the tasks a
 * bot may send to with `message_task`.
 */
export const startedWithTool = (state: StateView, task: Task): boolean =>
  task.startedBy?.botId === task.botId && state.handoffOf(task.id)?.tool === "start_task";

/**
 * Whether the turn answers another bot's reply that came back to its task. A message the bot sent
 * itself from another task of its own is no reply.
 */
export const answersReply = (state: StateView, turn: Turn): boolean => {
  const message = state.message(turn.messageId);
  return message?.fromTask !== undefined && !ownWritten(state, message);
};

/**
 * The files a handoff carries: those of the request its turn answers, then those of each steer of
 * the person's the agent was given in that turn before the call, in order. A steer not yet given,
 * or sent after the call, stays with the turn. As many as one message carries and the new task
 * has room for; the names of the rest are in `left`.
 */
function carriedFiles(state: StateView, turn: Turn): { files: NamedFile[]; left: string[] } {
  const steers = state
    .messages(turn.taskId)
    .filter(
      (message) =>
        message.status === "steered" &&
        message.turnId === turn.id &&
        state.given(message.id) &&
        state.sentByClient(message.id),
    );
  const files: NamedFile[] = [];
  const left: string[] = [];
  let room = MAX_TASK_FILE_BYTES;
  for (const file of [state.message(turn.messageId), ...steers].flatMap(
    (message) => message?.files ?? [],
  )) {
    if (files.length >= MAX_MESSAGE_FILES || file.size > room) {
      left.push(file.name);
      continue;
    }
    room -= file.size;
    files.push({ ...file, from: file.id });
  }
  return { files, left };
}

/**
 * The files a bot sends another bot with its message, as `file.put` puts each in the new task; none
 * for no `given`. Their bytes are in the engine's store before the command (`outgoing.ts`).
 */
function startedFiles(
  given: unknown,
  takesFiles: boolean,
  newId: () => string,
): { files: TaskFile[]; puts: { file: TaskFile; hash: string }[] } | { refused: string } {
  if (given === undefined) return { files: [], puts: [] };
  if (!takesFiles) return { refused: "Bad files." };
  const made = newFiles(given, MAX_TASK_FILE_BYTES, newId);
  if ("refused" in made) return made;
  return { files: made.puts.map(({ file }) => file), puts: made.puts };
}

/**
 * A task a tool started is one deeper than the task that started it, whichever bot each is of; a
 * task started by a person is at depth 0. A tool starts no task deeper than this.
 */
export const MAX_TASK_CHAIN = 3;
/** The line saying a bot scheduled a check-in shows its text cut to this many characters. */
export const LINE_TEXT_CHARS = 60;

/** `text` as one line of data: spaces for line breaks, no control or format character. */
const oneLine = (text: string): string =>
  text
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();

export { MAX_BOT_CHECKINS };

/** What the bot is told where its words name a file the chat has two of. */
const whichFile = ({ name, files }: SameName<KnownFile>, zone: string): string =>
  `This chat has ${files.length} different files named ${JSON.stringify(shownName(name))}` +
  `${files.length > SAME_NAME_MAX ? `, the newest ${SAME_NAME_MAX} of them` : ""}: ` +
  files
    .slice(0, SAME_NAME_MAX)
    .map(
      (file) =>
        `${file.id}, ${file.size} bytes, from ${file.by === "bot" ? "a bot" : "the person"} at ` +
        clockTime(file.at, zone),
    )
    .join("; ") +
  ". Ask the person which one to use, then call this again with its id in files.";

/** The files a bot's schedule takes, in order, both when it asks and when it writes. */
export function scheduleFiles(
  state: StateView,
  taskId: string,
  target: unknown,
  text: unknown,
  chosen: unknown,
): KnownFile[] | { refused: string } | { unsure: SameName<KnownFile> } {
  const ofTeam = target === "one-task" && state.teamDestination(taskId) !== undefined;
  const inChat = ofTeam || state.chatService(taskId) !== undefined ? [] : state.chatFiles(taskId);
  const ids = Array.isArray(chosen) ? chosen.map(String) : [];
  if (ofTeam && ids.length > 0) return { refused: NO_TEAM_FILES };
  const byId = new Map(inChat.map((file) => [file.id, file]));
  if (!ids.every((id) => byId.has(id))) return { refused: FILE_NOT_HERE };
  const named = namedFiles(words(text) ?? "", inChat);
  const unsure = named.choose.find(({ files }) => !files.some(({ id }) => ids.includes(id)));
  if (unsure !== undefined) return { unsure };
  const selected = new Set([...named.uses.map(({ id }) => id), ...ids]);
  return [...selected].map((id) => byId.get(id)!);
}

/** The names of the files, as the line in the chat gives them. */
const filesText = (files: readonly KnownFile[]): string =>
  files.map(({ name }) => JSON.stringify(shownName(name))).join(", ");

/**
 * The values a cron field of numbers (minute or hour) takes, from 0 to `max`. A part it cannot read
 * is taken as every value, so the gap it gives is never longer than the real one.
 */
function fieldValues(field: string, max: number): number[] {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (match === null) return Array.from({ length: max + 1 }, (_, value) => value);
    const step = Number(match[4] ?? 1);
    const from = match[2] === undefined ? 0 : Number(match[2]);
    const to =
      match[3] !== undefined ? Number(match[3]) : match[2] === undefined || match[4] ? max : from;
    for (let value = from; value <= Math.min(to, max); value += Math.max(step, 1))
      values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/**
 * The shortest gap between two runs of the schedule on the clock, in any year: from its minute and
 * hour fields for a cron (a change of the clock is left to the check at each fire).
 */
function shortestGap(schedule: Schedule): number | undefined {
  if (schedule.kind === "once") return undefined;
  if (schedule.kind === "every") return schedule.ms;
  const [minuteField = "*", hourField = "*"] = schedule.expression.split(" ");
  const minutes = fieldValues(minuteField, 59);
  const hours = new Set(fieldValues(hourField, 23));
  const first = minutes[0] ?? 0;
  const last = minutes.at(-1) ?? 0;
  let gap = Infinity;
  for (let index = 1; index < minutes.length; index++) {
    gap = Math.min(gap, (minutes[index] as number) - (minutes[index - 1] as number));
  }
  // From the last minute of an hour to the first of the next, across midnight too.
  for (const hour of hours) if (hours.has((hour + 1) % 24)) gap = Math.min(gap, 60 - last + first);
  return gap === Infinity ? undefined : gap * 60_000;
}

/**
 * How a line says when a check-in runs, in the words of its card and of Routines. A cron expression
 * they have no words for is said as written.
 */
function howOften(schedule: Schedule): string {
  if (schedule.kind === "once") return "once";
  if (schedule.kind === "every") return everyWords(schedule.ms);
  const said = cronWords(schedule.expression);
  const zone = zoneCity(schedule.timeZone);
  return said === null
    ? `on the cron schedule ${schedule.expression} (${zone})`
    : `${said} ${zone}`;
}

/** A check-in's name as its bot gives it, else one made from its text. */
export const ownCheckInName = (named: unknown, body: string): string =>
  typeof named === "string" ? named : nameFrom(titleFrom(body)) || "Routine";

const words = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const hashPath = (taskId: string, path: string) =>
  createHash("sha256").update(taskId).update("\0").update(path).digest("hex");

/**
 * Whether a hand-off's card is of the file at a path, given that path's name and hash. The first of
 * its paths is the one it was handed from. An earlier version added those of other files with the
 * same bytes after it, or alone to a file handed with no path, so the name is checked too.
 */
const OWNS_PATH = `json_extract(messages.file_json, '$.name') = ? AND ? =
  (SELECT key FROM json_each(messages.file_json, '$.paths') ORDER BY id LIMIT 1)`;

export function toolView(
  db: DatabaseSync,
): Pick<
  StateView,
  | "taskFileBytes"
  | "handedFile"
  | "handedAtPath"
  | "filesHandedIn"
  | "canUseMac"
  | "macYes"
  | "ownTasks"
> {
  return {
    ownTasks(botId, before, limit, from) {
      const reached = `AND (tasks.id = ? OR tasks.started_by_task = ? OR tasks.id IN (
          SELECT json_extract(link.value, '$.taskId') FROM messages
            JOIN json_each(messages.links_json) AS link
          WHERE messages.task_id = ? AND json_extract(link.value, '$.unlinkedAt') IS NULL))`;
      const own = from === undefined ? [botId] : [botId, from, from, from];
      // Each task with the time it is ordered by: its last message's, else its own making.
      const listed = `WITH listed AS (
          SELECT tasks.id AS id, tasks.rowid AS row_id, last.created_at AS last_at,
            COALESCE(last.created_at, tasks.created_at) AS sort_at
          FROM tasks LEFT JOIN messages AS last ON last.task_id = tasks.id
            AND last.ordinal = ${LAST_SHOWN}
          WHERE tasks.bot_id = ? AND tasks.archived_at IS NULL
            ${from === undefined ? "" : reached})`;
      const after = before === undefined ? "" : "WHERE sort_at < ? OR (sort_at = ? AND row_id < ?)";
      const keys = before === undefined ? [] : [before.at, before.at, before.row];
      const page = `${listed} SELECT * FROM listed ${after}
        ORDER BY sort_at DESC, row_id DESC LIMIT ?`;
      const rows = db.prepare(page).all(...own, ...keys, limit);
      const count = `${listed} SELECT count(*) AS n FROM listed ${after}`;
      const all = db.prepare(count).get(...own, ...keys);
      return {
        tasks: rows.map((row) => ({
          id: String(row.id),
          lastMessageAt: row.last_at == null ? null : Number(row.last_at),
          at: Number(row.sort_at),
          row: Number(row.row_id),
        })),
        more: Math.max(0, Number(all?.n ?? 0) - rows.length),
      };
    },
    canUseMac(botId, taskId) {
      return (
        db
          .prepare(
            `SELECT 1 FROM bots JOIN tasks ON tasks.bot_id = bots.id
        WHERE bots.id = ? AND tasks.id = ? AND bots.works_on IS NULL AND bots.status = 'ready'
        AND (bots.can_use_mac > 0 OR tasks.can_use_mac > 0)`,
          )
          .get(botId, taskId) !== undefined
      );
    },
    macYes(botId) {
      const own = db.prepare("SELECT can_use_mac FROM bots WHERE id = ?").get(botId);
      const chats = db
        .prepare("SELECT id, can_use_mac FROM tasks WHERE bot_id = ? AND can_use_mac > 0")
        .all(botId);
      return {
        bot: Number(own?.can_use_mac ?? 0),
        chats: Object.fromEntries(chats.map((row) => [String(row.id), Number(row.can_use_mac)])),
      };
    },
    taskFileBytes(taskId) {
      const row = db
        .prepare(
          // What its routine gives a chat at each run is the same kept bytes again: it takes no
          // room from the person's own.
          `SELECT COALESCE(SUM(size), 0) AS bytes FROM files WHERE task_id = ? AND NOT EXISTS (
             SELECT 1 FROM messages WHERE id = files.message_id AND role = 'person'
               AND check_in_id IS NOT NULL)`,
        )
        .get(taskId);
      return Number(row?.bytes ?? 0);
    },
    handedFile(taskId, path, hash) {
      const pathHash = hashPath(taskId, path);
      const row = db
        .prepare(
          `SELECT files.id AS id, json_extract(messages.file_json, ?) AS linked
           FROM files JOIN messages ON messages.id = files.message_id
           WHERE files.task_id = ? AND files.hash = ? AND ${OWNS_PATH}
           ORDER BY linked DESC LIMIT 1`,
        )
        .get(`$.paths.${pathHash}`, taskId, hash, basename(path), pathHash);
      return row === undefined ? undefined : String(row.id);
    },
    filesHandedIn: (taskId, turnId) =>
      db
        .prepare(
          `SELECT files.id, files.name, files.type, files.hash, files.created_at,
             json_extract(messages.file_json, '$.app') AS app,
             json_extract(messages.file_json, '$.updates') AS updates
           FROM messages JOIN files ON files.id = json_extract(messages.file_json, '$.id')
           WHERE messages.task_id = ? AND messages.turn_id = ? AND messages.file_json IS NOT NULL
           ORDER BY messages.ordinal`,
        )
        .all(taskId, turnId)
        .map((row) => ({
          id: String(row.id),
          name: String(row.name),
          type: String(row.type),
          hash: String(row.hash),
          at: Number(row.created_at),
          ...(row.app == null ? {} : { app: String(row.app) }),
          ...(row.updates == null ? {} : { updates: String(row.updates) }),
        })),
    handedAtPath(taskId, path) {
      const pathHash = hashPath(taskId, path);
      // Linking an older delivery again makes it the latest for this path, regardless of its age.
      const row = db
        .prepare(
          `SELECT json_extract(file_json, '$.id') AS id, json_extract(file_json, ?) AS linked
           FROM messages WHERE task_id = ? AND file_json IS NOT NULL AND ${OWNS_PATH}
           ORDER BY linked DESC LIMIT 1`,
        )
        .get(`$.paths.${pathHash}`, taskId, basename(path), pathHash);
      return row === undefined ? undefined : String(row.id);
    },
  };
}

/** Marks the block of another bot's message; the mark that ends it never occurs inside it. */
const { open: OPEN_MARK, close: CLOSE_MARK } = mark("bot-message");

/**
 * A message another bot's agent sent, as its task's agent is given it: a label saying whose it is,
 * outside a marked block that holds the body. `name` is the sending bot's, or undefined once that
 * bot has been removed.
 */
export function fromBotText(name: string | undefined, body: string): string {
  const label =
    name === undefined
      ? "A message from a bot that has since been removed, not from the person:"
      : `A message from the bot ${guardMark(name)}, not from the person:`;
  // No mark inside, in any case or spacing, reads as one: nothing inside can end the block.
  return `${label}\n${marked(body)}`;
}

/**
 * A message the bot sent itself with `message_task` from another task of its own, as this task's
 * agent is given it: its own words from there, in the marked block, never the person's. `title` is
 * that task's, or undefined once it is gone.
 */
export function fromOwnTaskText(title: string | undefined, taskId: string, body: string): string {
  const label =
    title === undefined
      ? "A message you sent yourself from another task of yours, since removed; not a message from the person:"
      : `A message you sent yourself from your task "${guardMark(title)}" (task_id ${taskId}); not a message from the person:`;
  return `${label}\n${marked(body)}`;
}

/** `body` in the marked block; no mark inside it, the ending one included, reads as a mark. */
const marked = (body: string): string => `${OPEN_MARK}\n${guardMark(body)}\n${CLOSE_MARK}`;

/**
 * A run of a check-in the bot scheduled for itself, as its agent is given it: its own words from
 * before, in the marked block, never the person's. `name` is the check-in's, or undefined once it
 * has been removed.
 */
export function checkInText(name: string | undefined, body: string): string {
  const label =
    name === undefined
      ? "A check-in you scheduled for yourself, since removed; not a message from the person:"
      : `Your check-in "${guardMark(name)}", which you scheduled for yourself; not a message from the person:`;
  return `${label}\n${marked(body)}`;
}

/** How a tool's call is refused once a Stop of its turn was decided before it. */
export const TURN_STOPPED = "This turn was stopped, so it starts no task.";

/** How a task started at a depth past the chain's limit is refused, by every tool. */
const CHAIN_FULL =
  `This task was started by a chain of ${MAX_TASK_CHAIN} tasks, each started from the ` +
  "one before by a tool, the most there may be: it cannot start another.";

/** How a message a bot sends to a task of its own past the chain's limit is refused. */
const WRITE_CHAIN_FULL =
  `This message comes from a chain of ${MAX_TASK_CHAIN} tasks, each started or sent to from ` +
  "the one before by a tool, the most there may be: it can't go further.";

/** How `message_task` refuses a task it may not send to, by what the task is. */
const SEND_ONLY_STARTED = "You can send only to a task you started with start_task.";
const WRITE_REFUSED = {
  gone: "That task does not exist.",
  otherBot: `That task is another bot's. ${SEND_ONLY_STARTED}`,
  notStarted: `You didn't start that task, so you can't send to it. ${SEND_ONLY_STARTED}`,
  here: "That is the task you are in. Answer here instead.",
  archived: "That task is archived, so nothing can be sent to it.",
  retrying:
    "That task is waiting to run again after a plan's limit, so nothing can be sent to it now.",
  stopped: "This turn was stopped, so it sends nothing.",
  someoneElses: "That task is someone else's, so you can't send to it here. Say so in your reply.",
};

/** A command that changes nothing. */
const NONE = { events: [], effects: [] };

export const TOOL_DECIDERS: Record<string, Decider> = {
  /**
   * A person's sign-in that a bot opened or waited for (`signed-in`), or a bot's read of a
   * subscription's models (`models`), once the look after found it signed in: a line in the task,
   * with `models`, how many that look listed. Nothing else changes.
   */
  "subscription.checked"(state, { payload }, newId) {
    const { taskId, subscriptionId, check, models } = payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    const found =
      typeof subscriptionId === "string" ? state.subscription(subscriptionId) : undefined;
    if (
      task === undefined ||
      found === undefined ||
      (check !== "signed-in" && check !== "models") ||
      typeof models !== "number" ||
      !Number.isSafeInteger(models) ||
      models < 0
    )
      return { events: [], effects: [] };
    const line = {
      kind: "subscription-checked",
      check,
      agent: found.agent,
      subscription: ownPartOf(state, found),
      models,
    };
    const named = subscriptionName(found);
    const text =
      check === "signed-in" ? `${named} is signed in.` : `${named}'s models were read again.`;
    return {
      events: [
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text,
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            line,
          },
        },
      ],
      effects: [],
    };
  },
  // A person can answer before an installation or a final Mac check fails.
  // Use the recorded choice to grant access and confirm that same card atomically.
  // Not verified, a card with no check of its own closes too: the bot's rules refused its call.
  "computer.confirm"(state, { id, payload }) {
    const { turnId, requestId, verified } = payload;
    if (typeof turnId !== "string" || typeof requestId !== "string") return NONE;
    const request = state.request(turnId, requestId);
    const action = request?.action;
    if (
      request?.status !== "answered" ||
      action?.computer !== "consent" ||
      (action.macAccess !== "checking" && (verified === true || action.macAccess === "granted"))
    )
      return NONE;
    const { taskId } = request;
    const turn = state.turn(turnId);
    const task = state.task(taskId);
    const bot = task && state.bot(task.botId);
    const option = (request.answer as { optionId?: unknown } | null)?.optionId;
    const reinstall = action.reinstallFor !== undefined;
    if (
      verified !== true ||
      turn?.status !== "running" ||
      turn.stopRequested ||
      bot?.status !== "ready" ||
      bot.worksOn !== null ||
      (option !== "allow_once" && option !== "always_allow" && option !== ALLOW_RUN) ||
      (reinstall && !bot.canUseMac) ||
      // A yes covers what its card asked for: the level changed since.
      (action.macLevel ?? "control") !== macLevelOf(bot)
    )
      return {
        events: [{ kind: "request.closed", taskId, payload: { turnId, requestId } }],
        effects: [],
      };
    const events: NewEvent[] = [];
    // A yes for one run, or to a card that offered no more, is for its turn alone
    // (`tools/computer.ts`).
    const offersMore = request.options.some((each) => each.id === "always_allow");
    if (!reinstall && option !== ALLOW_RUN && offersMore)
      events.push(
        {
          kind: "computer.changed",
          payload: { botId: bot.id, on: true, ...(option === "allow_once" && { taskId }) },
        },
        ...macAccessWritten(state, bot.id, id),
      );
    events.push({
      kind: "request.changed",
      taskId,
      payload: {
        turnId,
        requestId,
        status: "answered",
        action: { ...action, macAccess: "granted" },
      },
    });
    return { events, effects: [] };
  },

  "computer.permission": macPermission,
  /**
   * A `message_bot` call that waited, its wait ended before the reply: the reply comes back to the
   * task the call was made in when it comes, with no turn of its own. With `back`, its program gave
   * the call up while its run went on, and the reply starts a turn there, as one not waited for
   * does, unless that run then ends without finishing. One that came already, its task's first turn
   * finished, comes back now, unless it is back there already. In a bot team's chat, one that ended
   * without finishing before the call heard is told now, as its end tells a call that waits no more.
   */
  "handoff.late"(state, command, newId) {
    const taskId = typeof command.payload.taskId === "string" ? command.payload.taskId : "";
    const handoff = state.handoffOf(taskId);
    if (handoff?.tool !== "message_bot" || handoff.replyBack || handoff.replyLate) return NONE;
    const back = command.payload.back === true;
    const first = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
    const late: NewEvent = {
      kind: "handoff.late",
      taskId: handoff.sourceTaskId,
      payload: { taskId, ...(back && { back }) },
    };
    if (first?.status === "queued" || first?.status === "running") {
      return { events: [late], effects: [] };
    }
    if (
      first !== undefined &&
      first.status !== "finished" &&
      state.botTeamChat(handoff.sourceTaskId)
    ) {
      const now = back ? { ...handoff, gaveUp: true } : { ...handoff, replyLate: true };
      const told = unfinishedBack(state, now, first, newId, first.failureKind);
      return told.events.length === 0 ? NONE : { ...told, events: [late, ...told.events] };
    }
    if (first?.status !== "finished" || cameBack(state, handoff) !== undefined) return NONE;
    if (back) return replyRun(state, { ...handoff, gaveUp: true }, first, newId);
    return { events: [late, ...lateReply(state, handoff, first, newId)], effects: [] };
  },
  /**
   * A `message_bot` call that waited was given the reply: the item of the call that asked says so
   * from then on, and the reply's words count in that call's turn (`wordsOf`). Nothing for a reply
   * that comes back as a message of its own: one that was to and couldn't, as its bot could run
   * nothing just then, is only what the call was given.
   */
  "handoff.replied"(state, command) {
    const taskId = typeof command.payload.taskId === "string" ? command.payload.taskId : "";
    const handoff = state.handoffOf(taskId);
    const target = state.task(taskId);
    if (handoff?.tool !== "message_bot") return NONE;
    if ((handoff.replyBack || handoff.replyLate) && cameBack(state, handoff)) return NONE;
    if (handoff.turnId === null || state.turn(handoff.turnId)?.status !== "finished") return NONE;
    if (target === undefined || state.task(handoff.sourceTaskId) === undefined) return NONE;
    const targetState = target.archivedAt === null ? "open" : "archived";
    const from = carried(state, handoff.turnId);
    const payload = { taskId, targetState, targetEnd: "replied", ...from };
    return {
      events: [{ kind: "handoff.target", taskId: handoff.sourceTaskId, payload }],
      effects: [],
    };
  },

  /**
   * A retry's `message_bot` call gives the reply to a request an earlier attempt made and stopped
   * waiting for: one still to come is the call's alone, as the first call's was, until its own
   * wait ends (`handoff.late`); one that came back already, and was given to no turn, is given.
   */
  "handoff.take"(state, command) {
    const taskId = typeof command.payload.taskId === "string" ? command.payload.taskId : "";
    const handoff = state.handoffOf(taskId);
    if (handoff?.tool !== "message_bot") return NONE;
    const { sourceTaskId, replyLate } = handoff;
    const back = cameBack(state, handoff);
    if (back !== undefined) {
      if (state.given(back.id) || state.turnOfMessage(back.id) !== undefined) return NONE;
      const payload = { messageId: back.id };
      return {
        events: [{ kind: "message.handed", taskId: sourceTaskId, payload }],
        effects: [],
      };
    }
    const status = handoff.turnId === null ? undefined : state.turn(handoff.turnId)?.status;
    if (!replyLate || (status !== "queued" && status !== "running")) return NONE;
    const payload = { taskId, late: false };
    return { events: [{ kind: "handoff.late", taskId: sourceTaskId, payload }], effects: [] };
  },

  /**
   * A new task of a ready bot with its first message, which starts a turn, all in one commit. The
   * task keeps which bot and task started it and is one deeper than that task; a message from
   * another bot is marked as that bot's, and refused when that bot is closed to it. Its name is
   * the one given, else made from the message.
   */
  "task.start"(state, command, newId) {
    const { botId, text, title, startedBy } = command.payload;
    const target = typeof botId === "string" ? state.bot(botId) : undefined;
    if (typeof botId !== "string" || target?.status !== "ready") {
      return { refused: "That bot is not ready." };
    }
    const body = words(text);
    if (body === undefined) return { refused: "A message needs text." };
    const by = (startedBy ?? {}) as {
      botId?: unknown;
      taskId?: unknown;
      turnId?: unknown;
      tool?: unknown;
    };
    const parent = typeof by.taskId === "string" ? state.task(by.taskId) : undefined;
    if (typeof by.botId !== "string" || parent === undefined) {
      return { refused: "A started task names the task that started it." };
    }
    // A tool's task is bound to the turn whose call made it, which is still running and not asked
    // to stop: a Stop decided first leaves nothing for a late call to start.
    const tool = by.tool === "message_bot" || by.tool === "start_task" ? by.tool : undefined;
    const source = typeof by.turnId === "string" ? state.turn(by.turnId) : undefined;
    if (by.turnId !== undefined || by.tool !== undefined) {
      if (tool === undefined || source === undefined || source.taskId !== parent.id) {
        return { refused: "A started task names the turn that started it." };
      }
      if (source.status !== "running" || source.stopRequested) return { refused: TURN_STOPPED };
      const why = teamRunRefusal(state, source.id, tool === "message_bot" ? botId : undefined);
      if (why) return { refused: why };
    }
    const fromBot = botId === by.botId ? undefined : by.botId;
    const handoff = command.payload.handoff;
    if (
      handoff !== undefined &&
      ((handoff !== "here" && handoff !== "task") ||
        tool !== "start_task" ||
        source === undefined ||
        parent.botId !== botId ||
        fromBot !== undefined ||
        !state.sentByClient(source.messageId))
    )
      return { refused: "Only the person's request can be handed to a task of your own." };
    // Only a new task is refused: one started before, and its reply, go on.
    if (fromBot !== undefined && isClosedTo(target.closedTo, fromBot)) {
      return { refused: `You can't message ${target.name}.` };
    }
    if (fromBot !== undefined && keptFromBot(state, parent.id, target.id)) {
      return { refused: notSentTo(target.name) };
    }
    // The turn keeps its computer even if the person moves the bot while it runs.
    const machine = source === undefined ? state.bot(parent.botId)?.worksOn : source.worksOn;
    if (!reachesComputer(machine, target.worksOn)) {
      return { refused: fromBot === undefined ? MOVED_DURING_RUN : OTHER_COMPUTER };
    }
    // Refused as `message.send` refuses one, before anything is kept: a new task has no model.
    const unrunnable =
      whyNotRunnable(state, { botId, model: null }) ?? whyCommandRefused(state, botId, body);
    if (unrunnable !== undefined) return { refused: unrunnable };
    // One deeper than the turn that started it: a turn a message the bot sent from another task of
    // its own started may be deeper than its task.
    const depth =
      (source === undefined ? (parent.startedBy?.depth ?? 0) : turnDepth(state, source)) + 1;
    if (depth > MAX_TASK_CHAIN) return { refused: CHAIN_FULL };
    // However deep, every task one message leads to counts for that message.
    const firstMessageId = source && firstMessageOf(state, source);
    if (
      firstMessageId !== undefined &&
      state.tasksStarted(firstMessageId) >= MAX_TASKS_PER_MESSAGE
    ) {
      return { refused: MESSAGE_FULL };
    }
    // Files go only with a message to another bot, kept already in the engine's store.
    const outgoing = startedFiles(command.payload.files, tool === "message_bot", newId);
    if ("refused" in outgoing) return outgoing;
    // Last, so its chat says its runs are used only when that alone stopped this.
    const pastLimit = startPastLimit(state, target, command.at, {
      fromBot: fromBot !== undefined,
      persons: handoff !== undefined,
    });
    if (pastLimit !== undefined) return { refused: pastLimit };
    const pastWeek = startPastWeek(state, target, command.at, {
      fromBot: fromBot !== undefined,
      persons: handoff !== undefined,
    });
    if (pastWeek !== undefined) return { refused: pastWeek };
    // A call that does not wait has the reply come back, unless the turn making it answers a reply
    // that came back: two bots never answer each other's replies on and on.
    const answering = source !== undefined && answersReply(state, source);
    const replyBack =
      handoff === "here" ||
      (tool === "message_bot" && command.payload.replyBack === true && !answering);
    const taskId = newId();
    const named = words(title);
    // A handoff carries the files the person gave the turn so far, from the record alone. The
    // caller cannot supply ids or extend another task's linked-task access.
    // Keep the indentation of a helper's brief. Validation above still refuses blank requests.
    const checked = checkedMessage(state, taskId, { text: tool === "message_bot" ? text : body });
    if ("refused" in checked) return checked;
    const { files, left } =
      handoff !== undefined && source
        ? carriedFiles(state, source)
        : { files: outgoing.files, left: [] };
    // The task's bot is told, in its brief, the names of any files that stayed behind.
    const brief = left.length
      ? `${checked.body}\n\nThese files were attached but stayed in the chat this task came ` +
        `from: ${left.join(", ")}. If you need them, say so.`
      : checked.body;
    const sent = sendToTask(state, taskId, brief, newId, { ...(files.length && { files }), botId });
    const [message, ...rest] = sent.events;
    if (message === undefined) throw new Error("A sent message has its event.");
    if (handoff !== undefined && files.length) message.payload.copiedFromTask = parent.id;
    // It is the words of the turn that started it, whichever bot it goes to.
    Object.assign(
      message.payload,
      carried(state, source?.id),
      firstMessageId && { firstMessageId },
    );
    // What did not fit is named in the new task, as a result's files that do not fit are.
    const leftLine: NewEvent[] = left.length
      ? [
          {
            kind: "message.sent",
            taskId,
            payload: {
              messageId: newId(),
              role: "system",
              ordinal: Number(message.payload.ordinal) + 1,
              text: `Not all the files fit in this task. These stayed in the chat it was started from: ${left.join(", ")}.`,
            },
          },
        ]
      : [];
    // Asked from a bot team's open chat, it is given what was said there.
    const chatNote =
      tool !== "message_bot"
        ? []
        : chatNoteEvents(
            state,
            {
              ...{ source: parent, target, taskId },
              ordinal: Number(message.payload.ordinal) + 1,
              chatOrdinal: nextOrdinal(state, parent.id),
              request: message.payload.speaker as Payload | undefined,
              // Asked about first: nothing of the chat goes that the card didn't say.
              ...(command.payload.chatApproved !== undefined && {
                approved: command.payload.chatApproved as ChatApproved,
              }),
            },
            newId,
          );
    const events: NewEvent[] = [
      {
        kind: "task.created",
        taskId,
        payload: { botId, title: "", ...chatOfTurn(state, source?.id) },
      },
      {
        kind: "task.origin",
        taskId,
        payload: {
          botId: by.botId,
          taskId: by.taskId,
          depth,
          // Bound together when made: the turn and tool that started it, and its own first turn.
          ...(source === undefined
            ? {}
            : {
                turnId: source.id,
                tool,
                to: botId,
                firstTurnId: message.payload.startsTurn,
                firstMessageId,
                ...(handoff && { handoff }),
                ...(replyBack ? { replyBack } : {}),
              }),
        },
      },
      // The files are the new task's before its message, in the same commit, carries them.
      ...outgoing.puts.map((payload) => ({ kind: "file.put", taskId, payload })),
      fromBot === undefined ? message : { ...message, payload: { ...message.payload, fromBot } },
      ...rest,
      ...leftLine,
      ...chatNote,
      {
        kind: "task.titled",
        taskId,
        payload:
          named === undefined
            ? { title: titleFrom(body), source: "first-message" }
            : { title: named, source: "agent" },
      },
    ];
    return { events, effects: sent.effects };
  },

  /**
   * A message a bot's agent sends from a task of its own (`from`, with the running turn the call
   * was made in) to another of its tasks that it started with `start_task`: from the bot, never the
   * person, with that task as where it was written. It starts a turn of its own there, after any
   * already running or queued, and is one deeper than the turn that sent it. It carries the words
   * of that turn.
   */
  "task.write"(state, command, newId) {
    const { botId, taskId, text, from } = command.payload;
    const by = (from ?? {}) as { taskId?: unknown; turnId?: unknown };
    const target = typeof taskId === "string" ? state.task(taskId) : undefined;
    const source = typeof by.turnId === "string" ? state.turn(by.turnId) : undefined;
    if (typeof botId !== "string" || source === undefined || source.taskId !== by.taskId) {
      return { refused: "A message names the turn that sent it." };
    }
    if (state.task(source.taskId)?.botId !== botId) return { refused: "That task is not yours." };
    const stale = teamRunRefusal(state, source.id);
    if (stale) return { refused: stale };
    if (target === undefined) return { refused: WRITE_REFUSED.gone };
    if (target.botId !== botId) return { refused: WRITE_REFUSED.otherBot };
    if (target.id === source.taskId) return { refused: WRITE_REFUSED.here };
    if (!startedWithTool(state, target)) return { refused: WRITE_REFUSED.notStarted };
    // With a team, only into a chat of the person whose words this turn has.
    if (state.team() && turnPerson(state, source.id) !== chatPerson(state, target.id))
      return { refused: WRITE_REFUSED.someoneElses };
    if (target.archivedAt !== null) return { refused: WRITE_REFUSED.archived };
    if (source.status !== "running" || source.stopRequested) {
      return { refused: WRITE_REFUSED.stopped };
    }
    if (source.worksOn !== undefined && source.worksOn !== state.bot(botId)?.worksOn) {
      return { refused: MOVED_DURING_RUN };
    }
    // A new message there would take the place of the retry the person asked for.
    if (state.pendingRetries({ taskId: target.id }).length > 0) {
      return { refused: WRITE_REFUSED.retrying };
    }
    const body = words(text);
    if (body === undefined) return { refused: "A message needs text." };
    const unrunnable = whyNotRunnable(state, target) ?? whyCommandRefused(state, botId, body);
    if (unrunnable !== undefined) return { refused: unrunnable };
    if (turnDepth(state, source) + 1 > MAX_TASK_CHAIN) return { refused: WRITE_CHAIN_FULL };
    const checked = checkedMessage(state, target.id, { text: body });
    if ("refused" in checked) return checked;
    // The bot's own new work: refused at its weekly limit, as a task it starts is.
    const bot = state.bot(botId);
    const pastWeek =
      bot && startPastWeek(state, bot, command.at, { fromBot: false, persons: false });
    if (pastWeek !== undefined) return { refused: pastWeek };
    return sendToTask(state, target.id, checked.body, newId, {
      fromBot: botId,
      fromTask: source.taskId,
      ...carried(state, source.id),
      firstMessageId: firstMessageOf(state, source),
    });
  },

  /**
   * A check-in the bot schedules for itself from a task of its own: made by the bot, on, going to
   * that task unless it asks for a new task each run, with a line in the task saying when it runs.
   * An `every` counts from now. Held to the bot's own limits: how many, and how often; in work a
   * routine's run led to, its first run no sooner than that minimum after that run.
   */
  "checkin.schedule"(state, command, newId) {
    const { botId, taskId, text, target } = command.payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    if (task === undefined || bot === undefined || task.botId !== bot.id) {
      return { refused: "That task is not yours." };
    }
    if (task.archivedAt !== null) return { refused: "This task is archived." };
    const turn = state.runningTurn(task.id);
    if (turn?.worksOn !== undefined && turn.worksOn !== bot.worksOn)
      return { refused: MOVED_DURING_RUN };
    const stale =
      (turn && teamRunRefusal(state, turn.id)) ??
      (target === "one-task" ? teamChatRefusal(state, task.id) : undefined);
    if (stale) return { refused: stale };
    // The tasks its runs make are started by this one, and held to the same chain.
    const depth = (task.startedBy?.depth ?? 0) + 1;
    if (depth > MAX_TASK_CHAIN) return { refused: CHAIN_FULL };
    if (state.botMadeCheckIns(bot.id) >= MAX_BOT_CHECKINS) {
      return {
        refused:
          `You already have ${MAX_BOT_CHECKINS} check-ins you scheduled, the most a bot may. ` +
          "The person can remove one.",
      };
    }
    const given = { ...(command.payload.schedule as Payload) };
    if (given.kind === "every") given.anchor = command.at;
    if (given.kind === "cron" && typeof given.timeZone === "string") {
      try {
        new Intl.DateTimeFormat("en", { timeZone: given.timeZone });
      } catch {
        return { refused: `The time zone ${given.timeZone} is not known.` };
      }
    }
    const schedule = parseSchedule(given);
    if ("refused" in schedule) return schedule;
    const gap = shortestGap(schedule);
    if (gap !== undefined && gap < BOT_MIN_EVERY_MS) {
      return {
        refused: `A check-in you schedule runs at most every ${BOT_MIN_EVERY_MS / 60_000} minutes.`,
      };
    }
    // In work a routine's run led to, a check-in that would run soon after it is that routine
    // running again: held to the same minimum from that run.
    const zone = lineZone(schedule);
    const soonest = nextRun(schedule, command.at);
    const soon = soonest === null ? undefined : soonAfterRun(state, bot.id, task.id, soonest, zone);
    if (soonest !== null && soon !== undefined) {
      return {
        refused:
          `That would run it first at ${clockTime(soonest, zone)}, ${soon.after}. A check-in you ` +
          `schedule ${soon.within} runs no sooner than ${BOT_MIN_EVERY_MS / 60_000} minutes ` +
          "after that run.",
      };
    }
    const body = words(text) ?? "";
    // A name given is checked as every check-in's is; without one, it is made from the text.
    const name = ownCheckInName(command.payload.name, body);
    const selected = scheduleFiles(state, task.id, target, body, command.payload.files);
    if ("refused" in selected) return selected;
    if ("unsure" in selected) return { refused: whichFile(selected.unsure, zone) };
    const files = selected.map(({ id }) => id);
    const payload = { botId: bot.id, name, text: body, schedule, target, files };
    const runsIn = target === "one-task" ? task.id : null;
    const created = createCheckIn(state, { ...command, payload }, newId, "bot", runsIn);
    if ("refused" in created) return created;
    const made = created.events[0]?.payload.checkIn as CheckIn;
    const checkIn = {
      ...made,
      // Its runs go to this task, or to new ones started from it.
      taskId: made.target === "one-task" ? task.id : null,
      startedByTask: task.id,
      chainDepth: depth,
      askedFor: personBegan(state, state.runningTurn(task.id)),
    };
    // Its runs carry the words of the turn that scheduled it. With a team, it is made only where the
    // turn's own words are the person's whose chat this is.
    const speaker = forRoutine(state, turn?.id);
    if (state.team() && turnPerson(state, turn?.id) !== chatPerson(state, task.id))
      return { refused: speaker?.several === true ? RUN_READ_OTHERS : NOT_MANAGING };
    const events: NewEvent[] = [
      {
        kind: "checkin.created",
        payload: { ...created.events[0]!.payload, checkIn, ...(speaker && { speaker }) },
      },
    ];
    const first = clockTime(Number(checkIn.nextRunAt), lineZone(schedule));
    const line =
      `${bot.name} scheduled the routine "${checkIn.name}", ${howOften(schedule)}` +
      `${checkIn.target === "new-task" ? ", each run in a new task" : ""}: ` +
      `"${cutAtWord(oneLine(body), LINE_TEXT_CHARS)}" Its first run is ${first}.` +
      (files.length === 0 ? "" : ` Uses ${filesText(selected)}.`);
    const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
    const routineMade = {
      checkInId: checkIn.id,
      ...(turn && { turnId: turn.id }),
      ...{ name: checkIn.name, schedule, text: body },
      ...(checkIn.target === "new-task" && { newTask: true as const }),
      firstRunAt: Number(checkIn.nextRunAt),
    } satisfies RoutineMade;
    const said = { messageId: newId(), role: "system", text: line, status: "whole", ordinal };
    events.push({ kind: "message.sent", taskId: task.id, payload: { ...said, routineMade } });
    return { events, effects: [] };
  },

  "file.link"(state, command) {
    const { taskId, fileId, path } = command.payload;
    if (typeof taskId !== "string" || typeof fileId !== "string" || typeof path !== "string") {
      return { refused: "Bad file." };
    }
    const pathHash = hashPath(taskId, path);
    if (state.handedAtPath(taskId, path) === fileId) return { events: [], effects: [] };
    return {
      events: [{ kind: "file.linked", taskId, payload: { fileId, pathHash } }],
      effects: [],
    };
  },

  /**
   * A file the endpoint has stored, handed over in the task as a bot's message. A `document` name
   * says the file is one format of that document: the files the same turn hands with the same
   * name share one id, which is all a client groups them by.
   */
  "file.send"(state, command, newId) {
    const { taskId, name, type, size, hash, caption, path, linked } = command.payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (task === undefined) return { refused: "That task does not exist." };
    if (typeof size !== "number" || typeof hash !== "string") return { refused: "Bad file." };
    if (state.taskFileBytes(task.id) + size > MAX_TASK_FILE_BYTES) {
      return { refused: "This task has no room for more files." };
    }
    const messages = state.messages(task.id);
    // A task can hold two files with the same name. Keep the full path out of the hand-off.
    const pathHash = typeof path === "string" ? hashPath(task.id, path) : undefined;
    // A page names the page of this task it revises; any other name is refused.
    const { revises } = command.payload;
    const revisedFile =
      typeof revises === "string"
        ? messages.find(
            (each) =>
              each.file?.id === revises &&
              each.file.type === "application/vnd.clawtrate.page" &&
              type === "application/vnd.clawtrate.page",
          )?.file
        : undefined;
    const revised = revisedFile?.id;
    if (revises !== undefined && revised === undefined)
      return { refused: "That page isn't one of this conversation's pages." };
    const page = revisedFile && firstPageVersion(messages, revisedFile);
    const previous =
      revised ??
      (linked === true && typeof path === "string" ? state.handedAtPath(task.id, path) : undefined);
    const turnId = state.runningTurn(task.id)?.id ?? null;
    const named =
      typeof command.payload.document === "string"
        ? oneLine(command.payload.document).slice(0, MAX_DOCUMENT_NAME_CHARS)
        : "";
    // Only within one turn and the ones it retries, whose formats it doesn't send again: a document
    // sent again later is another delivery of it.
    const turn = turnId === null ? undefined : state.turn(turnId);
    const attempts = turn === undefined ? [] : [...retriedTurns(state, turn), turn.id];
    const same =
      named === ""
        ? undefined
        : messages.find(
            (each) =>
              each.turnId != null &&
              attempts.includes(each.turnId) &&
              each.file?.document?.name === named,
          )?.file?.document;
    const file = {
      id: newId(),
      name: String(name),
      type: String(type),
      size,
      ...(previous && { updates: previous }),
      ...(page && { page }),
      ...(state.app(command.payload.app)?.botId === task.botId && {
        app: String(command.payload.app),
      }),
      ...(named !== "" && { document: { id: same?.id ?? newId(), name: named } }),
    };
    const payload = {
      messageId: newId(),
      turnId,
      text: typeof caption === "string" ? caption : "",
      ordinal: (messages.at(-1)?.ordinal ?? 0) + 1,
      file,
      hash,
      ...(pathHash && { pathHash }),
    };
    return { events: [{ kind: "file.sent", taskId: task.id, payload }], effects: [] };
  },
};

/**
 * The first version of the page `file` is a version of: the one each of its revisions names as its
 * `page`. A revision recorded before revisions named it is followed back by what it `updates`.
 */
function firstPageVersion(messages: readonly Message[], file: TaskFile): string {
  let at = file;
  const seen = new Set<string>();
  while (at.page === undefined && at.updates !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    const before = messages.find((each) => each.file?.id === at.updates)?.file;
    if (!before) break;
    at = before;
  }
  return at.page ?? at.id;
}

export const TOOL_PROJECTORS: Record<string, Projector> = {
  "computer.changed"(db, { payload }) {
    const { botId, taskId, on } = payload;
    // On View only a yes is for looking (2). One given for control before stays as it is (1).
    const yes = `CASE WHEN ? = 0 THEN 0 WHEN can_use_mac = 1 THEN 1
      ELSE 1 + (SELECT mac_view_only FROM bots WHERE id = ?) END`;
    const given = [Number(on), String(botId)];
    if (typeof taskId === "string") {
      db.prepare(`UPDATE tasks SET can_use_mac = ${yes} WHERE id = ?`).run(...given, taskId);
      return;
    }
    db.prepare(`UPDATE bots SET can_use_mac = ${yes} WHERE id = ?`).run(...given, String(botId));
    if (!on) db.prepare("UPDATE tasks SET can_use_mac = 0 WHERE bot_id = ?").run(String(botId));
  },
  /**
   * With `late: false`, a call waits for the reply again, and it no longer comes back by itself.
   * With `back`, it comes back as a reply not waited for does, unless the run then ends without
   * finishing.
   */
  "handoff.late"(db, event) {
    const { taskId, late, back } = event.payload;
    const change = late === false ? [0, 2, 2] : back === true ? [GAVE_UP, 0, 0] : [2, 0, GAVE_UP];
    const [to, from, or] = change as [number, number, number];
    db.prepare("UPDATE handoffs SET reply_back = ? WHERE task_id = ? AND reply_back IN (?, ?)").run(
      to,
      String(taskId),
      from,
      or,
    );
  },
  "task.origin"(db, event) {
    // The task it was started from, then the tasks above that one as it keeps them: nearest first,
    // so a task deleted later leaves the chain as it was. A routine's run starts under the chain
    // the routine kept when it was scheduled, never a look-up of the task that scheduled it.
    const from = String(event.payload.taskId);
    const routine =
      typeof event.payload.checkInId === "string"
        ? db.prepare("SELECT chain_json FROM check_ins WHERE id = ?").get(event.payload.checkInId)
        : undefined;
    const chain =
      routine?.chain_json != null
        ? tidy(chainOf(routine.chain_json), event.taskId)
        : chainFrom(db, event.taskId, from, String(event.payload.botId));
    const changed = db
      .prepare(
        `UPDATE tasks SET started_by_bot = ?, started_by_task = ?, chain_depth = ?, chain_json = ?,
           updated_at = ?, last_sequence = ? WHERE id = ?`,
      )
      .run(
        String(event.payload.botId),
        from,
        Number(event.payload.depth ?? 0),
        chainText(chain),
        event.occurredAt,
        event.sequence,
        event.taskId,
      );
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
    passGoogleRead(db, event.payload.checkInId ?? from, event.taskId);
    const { turnId, tool, to, firstTurnId, replyBack } = event.payload;
    if (typeof turnId !== "string") return;
    db.prepare(
      `INSERT INTO handoffs (task_id, source_task_id, source_turn_id, tool, bot_id, turn_id,
         reply_back)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.taskId,
      String(event.payload.taskId),
      turnId,
      String(tool),
      String(to),
      typeof firstTurnId === "string" ? firstTurnId : null,
      replyBack === true ? 1 : event.payload.handoff === "task" ? TASK_ONLY : 0,
    );
    const { firstMessageId } = event.payload;
    if (typeof firstMessageId !== "string") return;
    db.prepare(
      `INSERT INTO message_starts (first_message_id, tasks) VALUES (?, 1)
       ON CONFLICT (first_message_id) DO UPDATE SET tasks = tasks + 1`,
    ).run(firstMessageId);
  },
  "file.linked"(db, event) {
    const { fileId, pathHash } = event.payload;
    db.prepare(
      `UPDATE messages SET file_json = json_set(file_json, ?, ?)
       WHERE task_id = ? AND id = (SELECT message_id FROM files WHERE id = ?)`,
    ).run(`$.paths.${pathHash}`, event.sequence, event.taskId, String(fileId));
  },
  "file.sent"(db, event) {
    const { messageId, turnId, text, ordinal, file, hash } = event.payload as {
      messageId: string;
      turnId?: string | null;
      text: string;
      ordinal: number;
      file: { id: string; name: string; type: string; size: number };
      hash: string;
    };
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, file_json, created_at, ordinal,
         from_task, person_id, allowed, unproven)
       VALUES (?, ?, 'bot', ?, 'whole', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      messageId,
      event.taskId,
      text,
      turnId ?? null,
      JSON.stringify(
        typeof event.payload.pathHash === "string"
          ? { ...file, paths: { [event.payload.pathHash]: event.sequence } }
          : file,
      ),
      event.occurredAt,
      ordinal,
      typeof event.payload.fromTask === "string" ? event.payload.fromTask : null,
      ...speakerColumns(db, event.payload.speaker),
    );
    passGoogleRead(db, event.payload.fromTask, event.taskId);
    if (event.payload.copies) {
      copyFiles(db, event);
    } else {
      db.prepare(
        `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        file.id,
        event.taskId,
        messageId,
        file.name,
        file.type,
        file.size,
        hash,
        event.occurredAt,
      );
    }
    const changed = db
      .prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?")
      .run(event.occurredAt, event.sequence, event.taskId);
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
};

/** `task.handed` answers at most this many files a page, and this many when none is asked. */
export const TASK_HANDED_PAGE = 200;

/**
 * The endpoint's own reads of the files table, not in the scope table, so no client's; and
 * `task.handed`, which is.
 */
export const TOOL_READERS: Record<string, Reader> = {
  /**
   * The files the task's bot handed over with `send_file`, newest first, each name cleaned for
   * showing as a folder's names are (`shownName`): each is the one file a
   * bot's message names (`file_json`), never one a person attached (`files_json`). A page after
   * the ordinal `after`, of at most `TASK_HANDED_PAGE`, with the task's total; `next` is the
   * ordinal the next page starts after, null on the last.
   */
  "task.handed"(db, payload) {
    const { taskId, after = null, limit = TASK_HANDED_PAGE } = payload;
    if (typeof taskId !== "string") return { refused: "Bad read." };
    if (after !== null && (!Number.isSafeInteger(after) || (after as number) < 1)) {
      return { refused: "Bad read." };
    }
    if (!Number.isSafeInteger(limit) || (limit as number) < 1) return { refused: "Bad read." };
    if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) === undefined) {
      return { refused: "That task does not exist." };
    }
    const size = Math.min(limit as number, TASK_HANDED_PAGE);
    // Both by the index of the task's messages that carry a handed file.
    const handed = `FROM messages JOIN files ON files.id = json_extract(messages.file_json, '$.id')
        AND files.task_id = messages.task_id
      WHERE messages.task_id = ? AND messages.file_json IS NOT NULL`;
    const rows = db
      .prepare(
        `SELECT files.id, files.name, files.type, files.size, files.created_at, messages.ordinal,
           json_extract(messages.file_json, '$.document.id') AS document_id,
           json_extract(messages.file_json, '$.document.name') AS document_name
         ${handed} AND (? IS NULL OR messages.ordinal < ?)
         ORDER BY messages.ordinal DESC LIMIT ?`,
      )
      .all(taskId, after as number | null, after as number | null, size + 1);
    const total = Number(db.prepare(`SELECT COUNT(*) AS n ${handed}`).get(taskId)?.n ?? 0);
    const files = rows.slice(0, size).map((row) => ({
      id: String(row.id),
      name: shownName(String(row.name)),
      type: servedType(String(row.type)),
      size: Number(row.size),
      at: Number(row.created_at),
      ordinal: Number(row.ordinal),
      ...(typeof row.document_id === "string" &&
        typeof row.document_name === "string" && {
          document: { id: row.document_id, name: row.document_name },
        }),
    }));
    const next = rows.length > size ? (files.at(-1)?.ordinal ?? null) : null;
    return { value: { files, total, next } };
  },
  "file.stored"(db, payload) {
    const row = db
      .prepare("SELECT name, type, size, hash FROM files WHERE id = ? AND task_id = ?")
      .get(String(payload.fileId), String(payload.taskId));
    return { value: row ?? null };
  },
  "file.used"(db, payload) {
    const row = db
      .prepare(
        "SELECT 1 FROM files WHERE hash = ?1 UNION ALL SELECT 1 FROM check_in_files WHERE hash = ?1",
      )
      .get(String(payload.hash));
    return { value: row !== undefined };
  },
};
