// Calls with a task's bot. Speech runs on the person's device: it sends the engine the words as the
// task's messages and speaks the bot's replies itself, so the engine keeps only what a call was,
// never a sound. A call is on until a person hangs up, or until the device that started it has had
// no connection for `CALL_DROP_MS` (`call.drop`, the engine's own).
import type { DatabaseSync } from "node:sqlite";
import { graphemes } from "@clawtrate/agents";
import { missingFolderLine } from "../bots/record.ts";
import { stmt } from "../statements.ts";
import { ARCHIVED } from "../turns/commands.ts";
import { sentBy } from "../turns/speaker.ts";
import type { Decider, Message, Projector, StateView, StoredEvent } from "../types.ts";
import {
  callSettleIdOf,
  isCallStartId,
  CALL_PACE_MAX,
  CALL_PACE_MIN,
  MAX_CALL_SUBJECT_CHARS,
  MAX_CALL_VOICE_CHARS,
  MAX_PAGE_CALLS,
  NOT_ONE_LINE,
  type Call,
  type CallEnd,
  type CallFeedback,
  type CallSpeech,
} from "../wire/frames.ts";

export const CALL_SETTLED = "That call was cancelled before it started.";
export const CALL_NOT_SETTLEABLE = "That isn't a call start that can be settled.";
export const NO_CALL = "That call does not exist.";
export const CALL_NOT_YOURS = "Only the person on this call can do that.";
export const CALL_OVER = "That call has ended.";
export const CALL_ON_IN_TASK = "This chat already has a call on.";
export const CALL_ON_HERE = "This device is already on a call.";
export const CALL_SPEECH = "A call's speech runs on the device only.";
export const CALL_VOICE = `A call's voice is a name of up to ${MAX_CALL_VOICE_CHARS} characters, on one line.`;
export const CALL_PACE = `A call's pace is from ${CALL_PACE_MIN} to ${CALL_PACE_MAX}.`;
export const CALL_FEEDBACK = "A call's feedback is good, bad or none.";
export const NOT_SPOKEN = "That message isn't a reply spoken on this call.";
export const HEARD_PART = "What was heard is a place in the reply's text.";

/** A call that is on, and who started it: a device's id, or null for the owner's own app. */
export interface LiveCall {
  id: string;
  taskId: string;
  startedBy: string | null;
}

export interface CallView {
  call(id: string): Call | undefined;
  /** The task's call that is on, if one is. */
  liveCall(taskId: string): Call | undefined;
  /** The call that is on that a device, or the owner's own app (null), started. */
  liveCallBy(startedBy: string | null): LiveCall | undefined;
  /** Every call that is on. */
  liveCalls(): LiveCall[];
  /** Who started a call, on or over, as `LiveCall.startedBy`; undefined for no such call. */
  callStartedBy(id: string): string | null | undefined;
  /**
   * The call a turn's words came from: its message's, or the newest of the person's steers in it
   * that came from one and was handed to the agent (`message.hand`). A steer never given to it, as
   * one a turn ended before taking, is not the turn's words. Undefined for a turn no call's words
   * reached.
   */
  turnCall(turnId: string): string | undefined;
  /**
   * The messages `messageIds` and every person's message in the turns `turnIds`, given to the agent
   * or not yet: whether each was said on a call, and who sent it (`sentBy`).
   */
  saidBy(
    taskId: string,
    messageIds: readonly string[],
    turnIds: readonly string[],
  ): { spoken: boolean; by: string | null | undefined }[];
  /** Whether the task ever had a call. */
  hadCall(taskId: string): boolean;
  /** Whether ending this turn will finish a reply that belongs to a call. */
  hasStreamingCallReply(taskId: string, turnId: string): boolean;
}

type Row = Record<string, unknown>;

/** The call an event's message names, as kept: its id, or null. */
export function callOf(given: unknown): string | null {
  if (typeof given !== "object" || given === null) return null;
  const { id } = given as Record<string, unknown>;
  return typeof id === "string" ? id : null;
}

export const toCall = (row: Row): Call => ({
  id: String(row.id),
  taskId: String(row.task_id),
  botId: String(row.bot_id),
  startedAt: Number(row.started_at),
  endedAt: row.ended_at == null ? null : Number(row.ended_at),
  ended: row.ended == null ? null : (String(row.ended) as CallEnd),
  incomplete: row.incomplete === 1,
  subject: row.subject == null ? null : String(row.subject),
  speech: String(row.speech) as CallSpeech,
  voice: row.voice == null ? null : String(row.voice),
  pace: Number(row.pace),
  feedback: row.feedback == null ? null : (String(row.feedback) as CallFeedback),
});

const toLive = (row: Row): LiveCall => ({
  id: String(row.id),
  taskId: String(row.task_id),
  startedBy: row.started_by == null ? null : String(row.started_by),
});

export function callView(db: DatabaseSync): CallView {
  return {
    call(id) {
      const row = db.prepare("SELECT * FROM calls WHERE id = ?").get(id);
      return row === undefined ? undefined : toCall(row);
    },
    liveCall(taskId) {
      const row = db.prepare("SELECT * FROM calls WHERE task_id = ? AND ended IS NULL").get(taskId);
      return row === undefined ? undefined : toCall(row);
    },
    liveCallBy(startedBy) {
      const row = db
        .prepare("SELECT * FROM calls WHERE ended IS NULL AND started_by IS ? LIMIT 1")
        .get(startedBy);
      return row === undefined ? undefined : toLive(row);
    },
    liveCalls() {
      return db.prepare("SELECT * FROM calls WHERE ended IS NULL ORDER BY rowid").all().map(toLive);
    },
    callStartedBy(id) {
      const row = db.prepare("SELECT started_by FROM calls WHERE id = ?").get(id);
      return row === undefined ? undefined : row.started_by == null ? null : String(row.started_by);
    },
    hasStreamingCallReply(taskId, turnId) {
      // Most tasks have never had a call. Check the task's call index before touching its messages.
      if (!db.prepare("SELECT 1 FROM calls WHERE task_id = ? LIMIT 1").get(taskId)) return false;
      return (
        db
          .prepare(
            `SELECT 1 FROM messages WHERE task_id = ? AND turn_id = ? AND role = 'bot'
             AND status = 'streaming' AND call_id IS NOT NULL LIMIT 1`,
          )
          .get(taskId, turnId) !== undefined
      );
    },
    turnCall(turnId) {
      // Asked at each reply's first words. Only a task that had a call has its messages read.
      const row = db
        .prepare(
          `SELECT call_id FROM messages WHERE call_id IS NOT NULL
             AND task_id = (SELECT task_id FROM turns WHERE id = ?1
               AND EXISTS (SELECT 1 FROM calls WHERE calls.task_id = turns.task_id))
             AND (id = (SELECT message_id FROM turns WHERE id = ?1)
               OR (turn_id = ?1 AND role = 'person' AND handed_at IS NOT NULL))
           ORDER BY ordinal DESC LIMIT 1`,
        )
        .get(turnId);
      return row === undefined ? undefined : String(row.call_id);
    },
    saidBy(taskId, messageIds, turnIds) {
      return stmt(
        db,
        `SELECT call_id IS NOT NULL AS spoken,
             (SELECT json_extract(payload_json, '$.speaker') FROM events
              WHERE events.command_id = messages.command_id AND kind = 'message.sent') AS speaker
           FROM messages WHERE task_id = ? AND (id IN (SELECT value FROM json_each(?))
             OR (role = 'person' AND turn_id IN (SELECT value FROM json_each(?))))`,
      )
        .all(taskId, JSON.stringify(messageIds), JSON.stringify(turnIds))
        .map((row) => ({
          spoken: row.spoken === 1,
          by: sentBy(row.speaker == null ? undefined : JSON.parse(String(row.speaker))),
        }));
    },
    hadCall: (taskId) =>
      stmt(db, "SELECT 1 FROM calls WHERE task_id = ? LIMIT 1").get(taskId) !== undefined,
  };
}

/**
 * The task's calls a page of its messages shows: each call its messages were said in, each call
 * started from `from` and before `to`, and with `live`, the call on. The newest `MAX_PAGE_CALLS`,
 * oldest first.
 */
export function pageCalls(
  db: DatabaseSync,
  taskId: string,
  range: { said: readonly string[]; from: number; to: number; live: boolean },
): Call[] {
  return stmt(
    db,
    `SELECT * FROM calls WHERE task_id = ?
         AND (id IN (SELECT value FROM json_each(?)) OR (started_at >= ? AND started_at < ?)
           OR (? AND ended IS NULL))
       ORDER BY started_at DESC, rowid DESC LIMIT ?`,
  )
    .all(
      taskId,
      JSON.stringify(range.said),
      range.from,
      range.to,
      range.live ? 1 : 0,
      MAX_PAGE_CALLS,
    )
    .map(toCall)
    .reverse();
}

const text = (payload: Record<string, unknown>, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** A voice as a call keeps it: a name on one line, null for the device's own; undefined when not one. */
function voiceOf(given: unknown): string | null | undefined {
  if (given === undefined || given === null) return null;
  if (typeof given !== "string") return undefined;
  const name = given.trim();
  if (name === "" || name.length > MAX_CALL_VOICE_CHARS || NOT_ONE_LINE.test(name))
    return undefined;
  return name;
}

function paceOf(given: unknown): number | undefined {
  if (given === undefined) return 1;
  return typeof given === "number" && given >= CALL_PACE_MIN && given <= CALL_PACE_MAX
    ? given
    : undefined;
}

/** A call's end, the same for a person's hang-up and the engine's drop. */
/** The call's messages, in their order: what was said in it and the bot's replies to it. */
const callMessages = (state: StateView, call: Call): Message[] =>
  state.messages(call.taskId).filter((message) => message.call?.id === call.id);

/** Whether a reply's playback was cut before its end (`call.heard`). */
const cutOff = (message: Message): boolean =>
  message.heardUpTo !== undefined && message.heardUpTo < message.text.length;

/**
 * What a reply spoken on a call finishing as `text` does to its call: one that has ended, not yet
 * incomplete, whose last reply this is, is made incomplete when the person heard less of it than
 * it finished as (`call.incomplete`). A cut is only known once the reply is whole: it may have been
 * heard to its last word so far, and the call ended, while the agent was still writing it.
 */
export function finishedCut(state: StateView, messageId: string, callId: string, text: string) {
  const call = state.call(callId);
  if (call === undefined || call.ended === null || call.incomplete) return [];
  const messages = callMessages(state, call);
  const last = messages.findLast((message) => message.role === "bot");
  if (last?.id !== messageId || last.heardUpTo === undefined || last.heardUpTo >= text.length)
    return [];
  return [{ kind: "call.incomplete", taskId: call.taskId, payload: { callId } }];
}

/**
 * Whether the call's last reply was cut before its end: it ended mid-sentence. A reply still being
 * written is not yet known to be cut: its whole text may still come shorter. It is decided once
 * it is whole (`finishedCut`).
 */
const endedCut = (messages: readonly Message[]): boolean => {
  const last = messages.findLast((message) => message.role === "bot");
  return last?.status === "whole" && cutOff(last);
};

/**
 * A call's end, the same for a person's hang-up and the engine's drop: incomplete when it said so
 * or its last reply was cut off. A call with words in it has its subject asked of its bot's agent
 * (`call.name`), in a lane of its own, so nothing waits on it.
 */
function ending(state: StateView, call: Call, ended: CallEnd, incomplete: boolean) {
  const messages = callMessages(state, call);
  const said = messages.some((message) => message.role === "person" && message.text.trim() !== "");
  return {
    events: [
      {
        kind: "call.ended",
        taskId: call.taskId,
        payload: { callId: call.id, ended, incomplete: incomplete || endedCut(messages) },
      },
    ],
    effects: said ? [{ kind: "call.name", payload: { callId: call.id }, diesWithAgent: true }] : [],
  };
}

/** What a client does on a call it names, beside a message said in it: only its person may. */
const ON_A_CALL: ReadonlySet<string> = new Set(["call.end", "call.heard", "call.feedback"]);

/** The call a client's command would act on or be said in, by its id; null for none. */
export const callNamed = (kind: string, payload: Record<string, unknown>): string | null =>
  kind === "message.send"
    ? callOf(payload.call)
    : ON_A_CALL.has(kind)
      ? (text(payload, "callId") ?? null)
      : null;

const NOTHING = { events: [], effects: [] };

export const CALL_DECIDERS: Record<string, Decider> = {
  // A start can still be in flight on the old connection. Either report its outcome
  // or close its id in this same commit, without starting or ending a call here.
  "call.settle"(state, command) {
    const { commandId } = command.payload;
    if (!isCallStartId(commandId) || command.id !== callSettleIdOf(commandId))
      return { refused: CALL_NOT_SETTLEABLE };
    const receipt = state.receipt(commandId);
    if (!receipt) return { ...NOTHING, seal: commandId };
    if (receipt.kind === "call.settled") return NOTHING;
    if (receipt.kind !== "call.start") return { refused: CALL_NOT_SETTLEABLE };
    return receipt.status === "accepted" ? { ...NOTHING, made: receipt.made.slice(0, 1) } : NOTHING;
  },
  /**
   * A call with the task's bot, from the device the server names (`startedBy`; none is the
   * owner's own app). One call on a task at a time, and one a device.
   */
  "call.start"(state, command, newId) {
    const { payload } = command;
    const task = state.task(text(payload, "taskId") ?? "");
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt !== null) return { refused: ARCHIVED };
    const bot = state.bot(task.botId);
    if (bot?.status !== "ready" || bot.failure === "missing")
      return { refused: missingFolderLine(bot) ?? "That bot is not ready." };
    if (payload.speech !== "local") return { refused: CALL_SPEECH };
    const voice = voiceOf(payload.voice);
    if (voice === undefined) return { refused: CALL_VOICE };
    const pace = paceOf(payload.pace);
    if (pace === undefined) return { refused: CALL_PACE };
    const startedBy = text(payload, "startedBy") ?? null;
    if (state.liveCall(task.id) !== undefined) return { refused: CALL_ON_IN_TASK };
    if (state.liveCallBy(startedBy) !== undefined) return { refused: CALL_ON_HERE };
    return {
      events: [
        {
          kind: "call.started",
          taskId: task.id,
          payload: { callId: newId(), botId: task.botId, speech: "local", voice, pace, startedBy },
        },
      ],
      effects: [],
    };
  },

  /** A person hangs up: `incomplete` when it ended mid-sentence. One already ended writes nothing. */
  "call.end"(state, command) {
    const call = state.call(text(command.payload, "callId") ?? "");
    if (call === undefined) return { refused: NO_CALL };
    if (call.ended !== null) return { events: [], effects: [] };
    return ending(state, call, "hung-up", command.payload.incomplete === true);
  },

  /** The engine's own: the call's device has had no connection for `CALL_DROP_MS`. */
  "call.drop"(state, command) {
    const call = state.call(text(command.payload, "callId") ?? "");
    if (call === undefined || call.ended !== null) return { events: [], effects: [] };
    return ending(state, call, "disconnected", false);
  },

  /**
   * How much of a reply spoken on the call the person heard before its playback was cut, by a
   * hang-up or by their talking over it: a place in its text, in UTF-16 units. The reply is kept
   * whole. Its last reply cut makes an ended call incomplete. The same place again writes nothing.
   */
  "call.heard"(state, command) {
    const call = state.call(text(command.payload, "callId") ?? "");
    if (call === undefined) return { refused: NO_CALL };
    const message = state.message(text(command.payload, "messageId") ?? "");
    if (message?.role !== "bot" || message.call?.id !== call.id) return { refused: NOT_SPOKEN };
    const { upTo } = command.payload;
    if (
      !Number.isSafeInteger(upTo) ||
      (upTo as number) < 0 ||
      (upTo as number) > message.text.length
    )
      return { refused: HEARD_PART };
    if (message.heardUpTo === upTo) return { events: [], effects: [] };
    const heard = { ...message, heardUpTo: upTo as number };
    const messages = callMessages(state, call).map((each) =>
      each.id === message.id ? heard : each,
    );
    const incomplete = call.ended !== null && !call.incomplete && endedCut(messages);
    return {
      events: [
        {
          kind: "call.heard",
          taskId: call.taskId,
          payload: {
            callId: call.id,
            messageId: message.id,
            upTo,
            ...(incomplete && { incomplete }),
          },
        },
      ],
      effects: [],
    };
  },

  /**
   * The engine's own: the subject its bot's agent gave a call that has ended (`call.name`). Kept
   * once, cut to `MAX_CALL_SUBJECT_CHARS` on one line; anything else writes nothing.
   */
  "call.subject"(state, command) {
    const call = state.call(text(command.payload, "callId") ?? "");
    const given = command.payload.subject;
    if (call === undefined || call.ended === null || call.subject !== null) return NOTHING;
    if (typeof given !== "string") return NOTHING;
    const subject = given.replace(new RegExp(NOT_ONE_LINE.source, "gu"), " ").trim();
    // Counted as the namer's cut counts it (`cutAtWord`): in whole characters as a person sees them.
    if (subject === "" || graphemes(subject).length > MAX_CALL_SUBJECT_CHARS) return NOTHING;
    return {
      events: [{ kind: "call.named", taskId: call.taskId, payload: { callId: call.id, subject } }],
      effects: [],
    };
  },

  /** Good call or Bad call, or null to take it back; the same as it has writes nothing. */
  "call.feedback"(state, command) {
    const call = state.call(text(command.payload, "callId") ?? "");
    if (call === undefined) return { refused: NO_CALL };
    const { feedback } = command.payload;
    if (feedback !== "good" && feedback !== "bad" && feedback !== null)
      return { refused: CALL_FEEDBACK };
    if (call.feedback === feedback) return { events: [], effects: [] };
    return {
      events: [{ kind: "call.rated", taskId: call.taskId, payload: { callId: call.id, feedback } }],
      effects: [],
    };
  },
};

const callId = (event: StoredEvent): string => {
  const value = event.payload.callId;
  if (typeof value !== "string") throw new Error(`${event.kind} has no callId`);
  return value;
};

/** A call's change moves its task's sequence on, as a reaction does, and nothing else of it. */
function touched(db: DatabaseSync, event: StoredEvent): void {
  db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
}

function changed(db: DatabaseSync, event: StoredEvent, sql: string, ...values: unknown[]): void {
  const done = db.prepare(sql).run(...(values as never[]), callId(event));
  if (done.changes !== 1) throw new Error(`${event.kind} names no call`);
  touched(db, event);
}

export const CALL_PROJECTORS: Record<string, Projector> = {
  "call.started"(db, event) {
    const { botId, speech, voice, pace, startedBy } = event.payload;
    db.prepare(
      `INSERT INTO calls (id, task_id, bot_id, started_by, started_at, speech, voice, pace)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      callId(event),
      event.taskId,
      String(botId),
      typeof startedBy === "string" ? startedBy : null,
      event.occurredAt,
      String(speech),
      typeof voice === "string" ? voice : null,
      Number(pace),
    );
    touched(db, event);
  },
  "call.ended"(db, event) {
    changed(
      db,
      event,
      "UPDATE calls SET ended = ?, ended_at = ?, incomplete = ? WHERE id = ?",
      String(event.payload.ended),
      event.occurredAt,
      event.payload.incomplete === true ? 1 : 0,
    );
  },
  "call.heard"(db, event) {
    const done = db
      .prepare("UPDATE messages SET heard_up_to = ? WHERE id = ? AND call_id = ?")
      .run(Number(event.payload.upTo), String(event.payload.messageId), callId(event));
    if (done.changes !== 1) throw new Error(`${event.kind} names no message of the call`);
    if (event.payload.incomplete === true)
      db.prepare("UPDATE calls SET incomplete = 1 WHERE id = ?").run(callId(event));
    touched(db, event);
  },
  "call.incomplete"(db, event) {
    changed(db, event, "UPDATE calls SET incomplete = 1 WHERE id = ?");
  },
  "call.named"(db, event) {
    changed(db, event, "UPDATE calls SET subject = ? WHERE id = ?", String(event.payload.subject));
  },
  "call.rated"(db, event) {
    const { feedback } = event.payload;
    changed(
      db,
      event,
      "UPDATE calls SET feedback = ? WHERE id = ?",
      typeof feedback === "string" ? feedback : null,
    );
  },
};
