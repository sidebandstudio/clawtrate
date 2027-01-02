// A turn that stopped on a usage limit, tried once more because the person asked: at the reset
// time its subscription reported (`turn.retry.schedule`), or at once on another subscription the
// person chose (`turn.retry.move`). Nothing else ever makes a retry: not another limit, not the
// clock, not a reload or a screen opening. A retry is a new turn of the same message, kept apart
// from that message's own actions (`retryOf`): the message, its files, links, sent event, partial
// output and failed turn stay as they were. Each failed turn has at most one retry; the commit that
// queues it is the one that marks it queued.
//
// An app asks for another kind (`message.at-reset`): at the reset the person's message goes again as
// a new one, as Try again sends it. That one's turn is its own message's, so it is no retry
// (`retryOf`); the failed turn's row alone says that it waits, went or didn't.
import type { DatabaseSync } from "node:sqlite";
import type { EngineRecord } from "../record.ts";
import type {
  Decider,
  Decision,
  NewEffect,
  NewEvent,
  Projector,
  StateView,
  StoredEvent,
  Turn,
} from "../types.ts";
import type { EffectHandler } from "../worker.ts";
import { MISSED_GRACE_MS } from "../checkins/schedule.ts";
import { teamRunRefusal } from "../checkins/team-target.ts";
import type { Message, RetryWhy, TurnRetry, WeekLimitRefused } from "../wire/frames.ts";
import {
  ALREADY_READ,
  askedInTeam,
  handedAttempt,
  handedRetryOver,
  queueTurn,
  targetEnded,
  TURN_DECIDERS,
  whyTaskNotRunnable,
} from "./commands.ts";
import { carriedRoutine, isSendersOwn } from "./speaker.ts";
import { runsOnOf } from "./runs-on.ts";
import { dropSentFor, keepSentFor, keepTriedAt, sendsFor, whyOf } from "./state.ts";

/** A failed turn's retry, as the record keeps it. */
export interface Retry {
  /** The turn that failed. */
  turnId: string;
  taskId: string;
  messageId: string;
  /** The subscription the retry runs on: the one it stopped on, or the one it was moved to. */
  subscriptionId: string;
  /** When it is to be queued. */
  at: number;
  state: TurnRetry["state"];
  why: RetryWhy | null;
  /** The retry's own turn, once queued. */
  retryTurnId: string | null;
  /**
   * For a named subscription, the folder it may run in: the one its subscription was confirmed on
   * when the failed turn began, or, moved, the one it was moved to. Never on the wire.
   */
  identity: string | null;
}

/**
 * Whether the folder `retry` may run in is still its subscription's: a default always is; a named
 * one only while its folder is the one recorded with the retry and has not moved or changed.
 */
export function folderHolds(state: StateView, retry: Retry): boolean {
  const subscription = state.subscription(retry.subscriptionId);
  if (subscription === undefined) return false;
  if (subscription.home === null) return true;
  return (
    !subscription.homeChanged &&
    retry.identity !== null &&
    subscription.homeIdentity === retry.identity
  );
}

/**
 * How long after its reset a message is still sent, when the computer was asleep or the engine not
 * running then: later than that, what it asked for may be long past.
 */
export const LATE_TRY_MS = 12 * 60 * 60_000;

type Decided = { events: NewEvent[]; effects: NewEffect[] };
const CANCELLED = "turn.retry.cancelled";
const NOTHING: Decided = { events: [], effects: [] };

/**
 * Why `turn` can never be retried, whatever else changes, or undefined while it may be: a
 * usage-limit failure of the person's own message, or of what a bot was asked in a bot team's
 * chat, with the subscription it ran on recorded, still its task's latest work.
 */
export function whyNeverRetried(state: StateView, turn: Turn): string | undefined {
  if (turn.status !== "failed" || turn.failureKind !== "usage-limit") {
    return "That turn did not stop on a usage limit.";
  }
  if (turn.subscriptionId === undefined) return "Which subscription that turn ran on is not known.";
  if (!state.sentByClient(turn.messageId) && askedInTeam(state, turn) === undefined)
    return "Only your own message is tried again.";
  if (state.lastTurn(turn.taskId)?.id !== turn.id)
    return "That turn is no longer its task's latest.";
  return undefined;
}

/** Whether the limit `turn` stopped on has a reset still to come at `at`, as a retry asked for needs. */
const resetToCome = (turn: Turn, at: number): turn is Turn & { resetsAt: number } =>
  turn.resetsAt !== null && turn.resetsAt > at;

/**
 * Whether a retry of `turn` can still come at `at`: one scheduled, queued or running; or, with none
 * asked for, while the person may still ask (`turn.retry.schedule`): `turn` can be retried at all
 * and its limit's reset is still to come. A bot or subscription that can't run now stops a retry
 * only when its time comes, so it doesn't end one here.
 */
export function retryMayCome(state: StateView, turn: Turn, at: number): boolean {
  const retry = state.retryOf(turn.id);
  // One sent at the reset as a new message (`message.at-reset`) is queued with no turn of its own.
  if (retry !== undefined)
    return retry.state === "scheduled" || (retry.state === "queued" && retry.retryTurnId !== null);
  return whyNeverRetried(state, turn) === undefined && resetToCome(turn, at);
}

/**
 * Why `turn` can't be retried now on `subscriptionId`, or undefined when it can: one that may ever
 * be (`whyNeverRetried`), its bot ready and able to run, on that subscription, whose folder is the
 * one added.
 */
function whyNotRetried(state: StateView, turn: Turn, subscriptionId: string): string | undefined {
  const never = whyNeverRetried(state, turn);
  if (never !== undefined) return never;
  const task = state.task(turn.taskId);
  const bot = task === undefined ? undefined : state.bot(task.botId);
  if (task === undefined || bot === undefined) return "That task does not exist.";
  if (task.archivedAt !== null) return "This task is archived.";
  if (bot.status !== "ready") return `That bot is ${bot.status}.`;
  const unrunnable = whyTaskNotRunnable(state, turn);
  if (unrunnable !== undefined) return unrunnable;
  const stale = teamRunRefusal(state, turn.id);
  if (stale !== undefined) return stale;
  const subscription = state.subscription(subscriptionId);
  if (subscription === undefined || subscription.agent !== bot.agent) {
    return "That subscription can't run this bot.";
  }
  if (subscription.homeChanged) return "That subscription's folder has moved or changed.";
  return undefined;
}

const retryEvent = (retry: Retry, kind: string, payload: Record<string, unknown>): NewEvent => ({
  kind,
  taskId: retry.taskId,
  payload: { turnId: retry.turnId, ...payload },
});

/**
 * A retry not yet run, cancelled with why: still waiting for its time, or queued and not begun,
 * whose own turn alone is removed. One that has begun is a turn like any other: Stop stops it.
 */
export const cancelled = (retry: Retry, why: RetryWhy): NewEvent =>
  retryEvent(retry, CANCELLED, {
    why,
    ...(retry.retryTurnId === null ? {} : { retryTurnId: retry.retryTurnId }),
  });

/** The retries of a task, or of a bot's tasks, that have not run, as `pendingRetries` lists them. */
const pendingOf = (state: StateView, of: { taskId: string } | { botId: string }) =>
  state.pendingRetries(of);

/**
 * Deleting a person's message: refused while any attempt of it runs, a retry of a retry included,
 * and once its program was given it; otherwise each attempt of it not run is cancelled, and every
 * attempt of it goes with it, in the same commit. Undefined when there is nothing of a retry to
 * weigh, and the message is deleted as ever.
 */
export function deleteAttempts(
  state: StateView,
  messageId: string,
): { refused: string } | { events: NewEvent[] } | undefined {
  const attempts = state.turnsOfMessage(messageId);
  const pending = state.pendingRetries({ messageId });
  if (attempts.length <= 1 && pending.length === 0) return undefined;
  if (attempts.some((attempt) => attempt.status === "running")) {
    return { refused: "A retry of this message is running. Stop it first." };
  }
  if (attempts.some((attempt) => attempt.handed)) return { refused: ALREADY_READ };
  const cancels = pending.map((retry) => cancelled(retry, "gone"));
  // Each attempt is removed as a cancel removes one: its turn, and the message with the first.
  const gone = attempts
    .filter((attempt) => attempt.status !== "queued" || attempt.retryOf === undefined)
    .map((attempt): NewEvent => ({
      kind: "turn.cancelled",
      taskId: attempt.taskId,
      payload: { turnId: attempt.id, messageId },
    }));
  return { events: [...cancels, ...gone] };
}

/** Another folder confirmed in a subscription's place: its retries not run are cancelled with it. */
export const cancelRetriesForFolder = (state: StateView, subscriptionId: string): NewEvent[] =>
  state.pendingRetries({ subscriptionId }).map((retry) => cancelled(retry, "folder"));

/** A new message in the task: a retry not run there is cancelled. */
export const cancelRetriesForMessage = (state: StateView, taskId: string): NewEvent[] =>
  pendingOf(state, { taskId }).map((retry) => cancelled(retry, "message"));

/** The bot moved to `subscription`: a retry not run on another one is cancelled, never followed. */
export const cancelRetriesForMove = (state: StateView, botId: string, subscription: string) =>
  pendingOf(state, { botId })
    .filter((retry) => retry.subscriptionId !== subscription)
    .map((retry) => cancelled(retry, "moved"));

/** The failed turn's retry queued now: a new turn of the same message, nothing else of it. */
function queueRetry(state: StateView, retry: Retry, newId: () => string): Decided {
  const queued = queueTurn(
    state,
    retry.taskId,
    retry.messageId,
    newId,
    state.given(retry.messageId),
  );
  const retryTurnId = String(queued.events[0]?.payload.turnId);
  // Its own turn says it is a retry, and of which failed turn, from its first event.
  const events = queued.events.map((event) => ({
    ...event,
    payload: { ...event.payload, retryOf: retry.turnId },
  }));
  return {
    events: [retryEvent(retry, "turn.retry.queued", { retryTurnId }), ...events],
    effects: queued.effects,
  };
}

/**
 * `turn` to be tried at its limit's reset, on the subscription it ran on, or why it can't be. `kind`:
 * what the worker is given for that time.
 */
function schedule(state: StateView, turn: Turn, now: number, kind: string): Decision {
  const why = whyNotRetried(state, turn, turn.subscriptionId ?? "");
  if (why !== undefined) return { refused: why };
  // A named subscription's folder must be the one the turn ran in, as recorded then: a turn
  // from before that record, or a folder confirmed in its place since, gives no permission.
  const ranOn = state.subscription(turn.subscriptionId!);
  if (ranOn !== undefined && ranOn.home !== null) {
    const recorded = state.turnHome(turn.id);
    if (recorded === null || ranOn.homeChanged || ranOn.homeIdentity !== recorded) {
      return { refused: "That subscription's folder has changed since this turn ran." };
    }
  }
  // Its bot moved since: the card it was asked from is out of date. Moving back, or Move and
  // try again, is the person's own choice.
  const botId = state.task(turn.taskId)?.botId;
  if (botId !== undefined && state.bot(botId)?.subscription !== turn.subscriptionId) {
    return { refused: "Its bot is on another subscription now." };
  }
  if (!resetToCome(turn, now)) {
    return { refused: "That limit has no reset still to come." };
  }
  const { id: turnId, taskId, messageId, resetsAt: at } = turn;
  const subscriptionId = turn.subscriptionId!;
  return {
    events: [
      { kind: "turn.retry.scheduled", taskId, payload: { turnId, messageId, subscriptionId, at } },
    ],
    effects: [{ kind, payload: { turnId }, availableAt: at }],
  };
}

/** Why a scheduled retry whose time has come isn't run after all, or undefined when it is. */
function whyNotNow(state: StateView, retry: Retry): RetryWhy | undefined {
  const turn = state.turn(retry.turnId);
  const bot = state.task(retry.taskId)?.botId;
  if (turn === undefined || bot === undefined) return "gone";
  // The same subscription's name on another machine, or at home after its machine went, is
  // another sign-in: the retry runs only where the failed turn ran.
  const bound = state.bot(bot);
  if (bound?.subscription !== retry.subscriptionId || bound.worksOn !== (turn.worksOn ?? null))
    return "moved";
  if (!folderHolds(state, retry)) return "folder";
  if (whyNotRetried(state, turn, retry.subscriptionId) === undefined) return undefined;
  return state.lastTurn(turn.taskId)?.id === turn.id ? "not-runnable" : "not-latest";
}

/** `message` as `message.send` takes it, to go again: its words, files, quotes, links and reply. */
function sameAgain(state: StateView, message: Message): Record<string, unknown> {
  const { taskId, text, files, quotes, replyTo, app } = message;
  // A link the person took back stays taken back.
  const links = message.links.filter((link) => link.state !== "unlinked");
  return {
    taskId,
    text,
    ...(files.length > 0 && { files: files.map((file) => file.id) }),
    ...(quotes?.length && { quotes }),
    ...(links.length > 0 && { links: links.map((link) => link.taskId) }),
    ...(replyTo && state.message(replyTo.messageId) && { replyTo: replyTo.messageId }),
    // Keep even a removed app's id so message.send refuses to send its words alone.
    ...(app !== undefined && { app }),
    // What else the person said into its run goes along.
    again: message.id,
  };
}

export const RETRY_DECIDERS: Record<string, Decider> = {
  /**
   * A person's: their own message whose turn `turnId` stopped on a usage limit goes again at the
   * reset that limit reported, as a new message. Once for each press: pressed twice it is found
   * waiting, and one cancelled can be asked for again.
   */
  "message.at-reset"(state, command) {
    const { taskId, turnId } = command.payload;
    const turn = state.turn(String(turnId ?? ""));
    if (turn === undefined || turn.taskId !== taskId)
      return { refused: "That turn does not exist." };
    const { from } = command;
    const theirs = from === undefined || !state.team() || isSendersOwn(state, from, turn.messageId);
    if (!state.sentByClient(turn.messageId) || !theirs)
      return { refused: "Only your own message is tried again." };
    const known = state.retryOf(turn.id);
    if (known?.state === "scheduled") return NOTHING;
    if (known !== undefined && known.state !== "cancelled")
      return { refused: "That turn was tried again already." };
    return schedule(state, turn, command.at, "message.at-reset");
  },

  /**
   * The engine's own, once that reset has come: the message sent, or why it wasn't. An engine that
   * wasn't running then sends it when it is again (`LATE_TRY_MS`), checked as at the reset. Past
   * the same grace as a routine's run, it says when that was.
   */
  "message.at-reset.send"(state, command, newId) {
    const retry = state.retryOf(String(command.payload.turnId ?? ""));
    if (retry?.state !== "scheduled") return NOTHING;
    const not = (why: RetryWhy) => ({ events: [cancelled(retry, why)], effects: [] });
    const late = command.at - retry.at;
    const why = late > LATE_TRY_MS ? "missed" : whyNotNow(state, retry);
    const message = state.message(retry.messageId);
    if (why !== undefined || message === undefined) return not(why ?? "gone");
    const payload = sameAgain(state, message);
    const sent = TURN_DECIDERS["message.send"]!(state, { ...command, payload }, newId);
    if ("refused" in sent) {
      if (sent.refusedKind !== "week-limit") return not("not-runnable");
      // Its bot's weekly limit alone stopped it, which a send checks last. The person's Send once
      // anyway was for the message they sent then, so this one is held as any other.
      const { tokens, resetsAt } = sent.refusedDetail as unknown as WeekLimitRefused;
      const event = cancelled(retry, "not-runnable");
      return {
        events: [{ ...event, payload: { ...event.payload, week: { tokens, resetsAt } } }],
        effects: [],
      };
    }
    // Whose words it says is as the first one kept it, but never more than a message carried on.
    const speaker = carriedRoutine(state, state.speakerOf(message.id));
    // It runs on what its bot ran on as the person asked for this, whatever that was changed to since.
    const waited = state.sentFor(retry.turnId);
    const as = waited && { waitedAs: retry.turnId, runsOn: runsOnOf(retry.taskId, waited) };
    const events = sent.events
      // This one isn't cancelled by the message it sends itself.
      .filter(({ kind, payload: { turnId } }) => kind !== CANCELLED || turnId !== retry.turnId)
      .map((event) =>
        event.kind === "message.sent"
          ? {
              ...event,
              payload: { ...event.payload, ...(speaker && { speaker }), ...as },
            }
          : event,
      );
    // A message handed to this bot came to nothing where it was handed on, as once Try again is
    // pressed: the new one is this chat's own.
    const handed = handedAttempt(state, state.turn(retry.turnId)!);
    const told = handed === undefined ? [] : targetEnded(state, handed, "failed");
    return {
      events: [
        retryEvent(
          retry,
          "turn.retry.queued",
          late > MISSED_GRACE_MS ? { triedAt: command.at } : {},
        ),
        ...events,
        ...told,
      ],
      effects: sent.effects,
    };
  },

  /**
   * A person's: try the failed turn again at the reset time its usage limit reported, on the
   * subscription it ran on. Only for an eligible turn with a reset still to come, and once: a
   * second press, from here or another client, finds it scheduled.
   */
  "turn.retry.schedule"(state, command) {
    const turn = state.turn(String(command.payload.turnId ?? ""));
    if (turn === undefined) return { refused: "That turn does not exist." };
    const known = state.retryOf(turn.id);
    if (known !== undefined) {
      return known.state === "scheduled"
        ? NOTHING
        : { refused: "That turn was tried again already." };
    }
    return schedule(state, turn, command.at, "turn.retry");
  },

  /**
   * The engine's own, when a scheduled retry's time comes: checked again as when it was asked
   * for, and queued once; otherwise cancelled, saying why, and nothing runs.
   */
  "turn.retry"(state, command, newId) {
    const retry = state.retryOf(String(command.payload.turnId ?? ""));
    if (retry?.state !== "scheduled") return NOTHING;
    const why = whyNotNow(state, retry);
    if (why !== undefined) return { events: [cancelled(retry, why)], effects: [] };
    return queueRetry(state, retry, newId);
  },

  /**
   * The engine's own, at the reset of the limit a person's message handed to another bot failed
   * on, with no retry asked for: none can come now, told to the task it came from
   * (`handedRetryOver`).
   */
  "turn.retry.over"(state, command) {
    const turnId = String(command.payload.turnId ?? "");
    return { events: handedRetryOver(state, turnId, command.at), effects: [] };
  },

  /**
   * A person's: cancel the retry of this failed turn, named by `retryTurnId` once queued. Only one
   * not begun: once its own turn runs, Stop stops it. A cancel for an attempt that is no longer
   * the one pending changes nothing.
   */
  "turn.retry.cancel"(state, command) {
    const retry = state.retryOf(String(command.payload.turnId ?? ""));
    if (retry === undefined) return { refused: "That turn has no retry." };
    const named = command.payload.retryTurnId;
    if ((named ?? null) !== retry.retryTurnId) return NOTHING;
    if (retry.state === "cancelled") return NOTHING;
    if (retry.state === "queued" && state.turn(retry.retryTurnId!)?.status !== "queued") {
      return { refused: "That retry has started. Stop it instead." };
    }
    return { events: [cancelled(retry, "cancelled")], effects: [] };
  },

  /**
   * A person's: move the failed turn's bot to `subscriptionId`, the one the screen showed, and try
   * the turn again there at once, in one commit. A retry scheduled for it is taken over; one
   * already queued, run or cancelled refuses, as does any turn that can't be retried there.
   */
  "turn.retry.move"(state, command, newId) {
    const turn = state.turn(String(command.payload.turnId ?? ""));
    if (turn === undefined) return { refused: "That turn does not exist." };
    const known = state.retryOf(turn.id);
    if (known !== undefined && known.state !== "scheduled") {
      return { refused: "That turn was tried again already." };
    }
    const to = String(command.payload.subscriptionId ?? "");
    const botId = state.task(turn.taskId)?.botId;
    if (botId !== undefined && state.bot(botId)?.subscription === to) {
      return { refused: "Its bot is on that subscription already." };
    }
    const why = whyNotRetried(state, turn, to);
    if (why !== undefined) return { refused: why };
    const moved: NewEvent = { kind: "bot.subscribed", payload: { botId, subscription: to } };
    const others = cancelRetriesForMove(state, botId!, to).filter(
      (event) => event.payload.turnId !== turn.id,
    );
    const retry: Retry = known ?? {
      turnId: turn.id,
      taskId: turn.taskId,
      messageId: turn.messageId,
      subscriptionId: to,
      at: command.at,
      state: "scheduled",
      why: null,
      retryTurnId: null,
      identity: state.subscription(to)?.homeIdentity ?? null,
    };
    const take: NewEvent[] =
      known === undefined
        ? [
            {
              kind: "turn.retry.scheduled",
              taskId: turn.taskId,
              payload: {
                turnId: turn.id,
                messageId: turn.messageId,
                subscriptionId: to,
                at: command.at,
              },
            },
          ]
        : [retryEvent(known, "turn.retry.moved", { subscriptionId: to })];
    const queued = queueRetry(state, retry, newId);
    return { events: [moved, ...others, ...take, ...queued.events], effects: queued.effects };
  },
};

const text = (event: StoredEvent, key: string): string => String(event.payload[key]);

/** A row of the `retries` table changed from `from`, or a fault: each change is decided once. */
function changeRetry(
  db: DatabaseSync,
  event: StoredEvent,
  set: string,
  values: unknown[],
  from: string,
) {
  const changed = db
    .prepare(`UPDATE retries SET ${set} WHERE turn_id = ? AND state IN (${from})`)
    .run(...(values as string[]), text(event, "turnId"));
  if (changed.changes !== 1) throw new Error(`${event.kind} names no retry it can change`);
}

export const RETRY_PROJECTORS: Record<string, Projector> = {
  "turn.retry.scheduled"(db, event) {
    // The folder it may run in: the failed turn's own, on the subscription it ran on; the one now
    // confirmed for another it was moved to. Kept here, never in the event.
    // One cancelled and asked for again takes that one's place (`message.at-reset`).
    db.prepare(
      `INSERT OR REPLACE INTO retries (turn_id, task_id, message_id, subscription_id, at, state, home_identity)
       VALUES (?, ?, ?, ?, ?, 'scheduled', (SELECT CASE WHEN turns.subscription_id = ?
         THEN (SELECT home_identity FROM turn_homes WHERE turn_homes.turn_id = turns.id)
         ELSE (SELECT home_identity FROM subscriptions WHERE subscriptions.id = ?) END
         FROM turns WHERE turns.id = ?))`,
    ).run(
      text(event, "turnId"),
      String(event.taskId),
      text(event, "messageId"),
      text(event, "subscriptionId"),
      Number(event.payload.at),
      text(event, "subscriptionId"),
      text(event, "subscriptionId"),
      text(event, "turnId"),
    );
    // What its bot runs on now, for the message that goes at the reset (`message.at-reset.send`).
    keepSentFor(db, text(event, "turnId"), sendsFor(db, String(event.taskId)));
  },
  "turn.retry.moved"(db, event) {
    changeRetry(
      db,
      event,
      `subscription_id = ?, home_identity = (SELECT home_identity FROM subscriptions WHERE id = ?)`,
      [text(event, "subscriptionId"), text(event, "subscriptionId")],
      "'scheduled'",
    );
  },
  /** Its own turn queued, or, with none, its message sent again as a new one. */
  "turn.retry.queued"(db, event) {
    changeRetry(
      db,
      event,
      "state = 'queued', retry_turn_id = ?",
      [event.payload.retryTurnId ?? null],
      "'scheduled'",
    );
    if (event.payload.retryTurnId != null) dropSentFor(db, text(event, "turnId"));
    const { triedAt } = event.payload;
    if (typeof triedAt === "number") keepTriedAt(db, text(event, "turnId"), triedAt);
  },
  /**
   * Cancelled: one queued loses its own turn, never the message it was of. The table's check knows
   * no `missed`: it is the one kept with no why (`whyOf`).
   */
  "turn.retry.cancelled"(db, event) {
    changeRetry(
      db,
      event,
      "state = 'cancelled', why = ?, week_json = ?",
      [
        event.payload.why === "missed" ? null : text(event, "why"),
        event.payload.week === undefined ? null : JSON.stringify(event.payload.week),
      ],
      "'scheduled', 'queued'",
    );
    dropSentFor(db, text(event, "turnId"));
    const { retryTurnId } = event.payload;
    if (typeof retryTurnId === "string") {
      db.prepare("DELETE FROM turns WHERE id = ? AND status = 'queued'").run(retryTurnId);
    }
  },
};

/** A row of the `retries` table. */
export const toRetry = (row: Record<string, unknown>): Retry => ({
  turnId: String(row.turn_id),
  taskId: String(row.task_id),
  messageId: String(row.message_id),
  subscriptionId: String(row.subscription_id),
  at: Number(row.at),
  state: row.state === "queued" ? "queued" : row.state === "cancelled" ? "cancelled" : "scheduled",
  why: whyOf(row.state, row.why),
  retryTurnId: row.retry_turn_id == null ? null : String(row.retry_turn_id),
  identity: row.home_identity == null ? null : String(row.home_identity),
});

/** The reads the deciders use. */
export function retryView(
  db: DatabaseSync,
): Pick<StateView, "retryOf" | "pendingRetries" | "turnHome"> {
  return {
    turnHome(turnId) {
      const row = db.prepare("SELECT home_identity FROM turn_homes WHERE turn_id = ?").get(turnId);
      return row?.home_identity == null ? null : String(row.home_identity);
    },
    retryOf(turnId) {
      const row = db.prepare("SELECT * FROM retries WHERE turn_id = ?").get(turnId);
      return row === undefined ? undefined : toRetry(row);
    },
    pendingRetries(of) {
      if ("subscriptionId" in of) {
        return db
          .prepare(
            `SELECT * FROM retries WHERE subscription_id = ? AND (state = 'scheduled' OR (state =
               'queued' AND EXISTS (SELECT 1 FROM turns WHERE turns.id = retries.retry_turn_id
                 AND turns.status = 'queued'))) ORDER BY rowid`,
          )
          .all(of.subscriptionId)
          .map(toRetry);
      }
      if ("messageId" in of) {
        return db
          .prepare(
            `SELECT * FROM retries WHERE message_id = ? AND (state = 'scheduled' OR (state = 'queued'
               AND EXISTS (SELECT 1 FROM turns WHERE turns.id = retries.retry_turn_id
                 AND turns.status = 'queued'))) ORDER BY rowid`,
          )
          .all(of.messageId)
          .map(toRetry);
      }
      // Scheduled, or queued with its own turn not begun.
      const pending = `(retries.state = 'scheduled' OR (retries.state = 'queued' AND EXISTS (
          SELECT 1 FROM turns WHERE turns.id = retries.retry_turn_id AND turns.status = 'queued')))`;
      const rows =
        "taskId" in of
          ? db
              .prepare(`SELECT * FROM retries WHERE task_id = ? AND ${pending} ORDER BY rowid`)
              .all(of.taskId)
          : db
              .prepare(
                `SELECT retries.* FROM retries JOIN tasks ON tasks.id = retries.task_id
                 WHERE tasks.bot_id = ? AND ${pending} ORDER BY retries.rowid`,
              )
              .all(of.botId);
      return rows.map(toRetry);
    },
  };
}

/**
 * When a scheduled retry's time comes: the engine's own command to queue it, only while the
 * record still holds it scheduled; otherwise nothing at all is written.
 */
export function retryEffectHandlers(record: EngineRecord): Record<string, EffectHandler> {
  return {
    async "turn.retry"(effect) {
      const turnId = String(effect.payload.turnId);
      const retry = record.view((state) => state.retryOf(turnId));
      if (retry?.state !== "scheduled") return undefined;
      return { kind: "turn.retry", payload: { turnId }, readsOnly: true };
    },
    /** A message's time to go again: only while the record still holds it waiting. */
    async "message.at-reset"(effect) {
      const turnId = String(effect.payload.turnId);
      if (record.view((state) => state.retryOf(turnId))?.state !== "scheduled") return undefined;
      return { kind: "message.at-reset.send", payload: { turnId }, readsOnly: true };
    },
    /** A handed message's run failed on a limit whose reset has come: only while none was asked. */
    async "turn.retry.over"(effect) {
      const turnId = String(effect.payload.turnId);
      if (record.view((state) => state.retryOf(turnId)) !== undefined) return undefined;
      return { kind: "turn.retry.over", payload: { turnId }, readsOnly: true };
    },
  };
}
