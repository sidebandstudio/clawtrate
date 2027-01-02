import { hashText } from "../bots/files.ts";
import { canPause, helperRemovalMark } from "./helper.ts";
import { NO_TEAM_FILES, teamChatRefusal, teamHold, teamTargetRefusal } from "./team-target.ts";
import { verifyTeamCreate } from "./team-create.ts";
import { NOT_ONE_LINE } from "../bots/bot.ts";
import { whyNotReady } from "../bots/record.ts";
import { proposalReceipt } from "../briefs/propose.ts";
import { runsIn } from "../devices/writes.ts";
import { planOutUntil, subscriptionName } from "../subscriptions/record.ts";
import { cutAtWord, graphemes } from "../tasks/commands.ts";
import {
  endWaitingRuns,
  needsSubscription,
  sendToTask,
  whyCommandRefused,
  whyNotRunnable,
} from "../turns/commands.ts";
import { routinePastLimit } from "../turns/run-limit.ts";
import { personPastWeek, routinePastWeek } from "../turns/week-limit.ts";
import {
  CHOICE_NEEDED_LINE,
  isOffered,
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
  MISSED_REASONS,
  NOT_OFFERED_LINE,
  PLAN_SKIPPED,
  SLASH_COMMAND_LINES,
  TEAM_UNCONFIRMED,
  type ChatService,
  type MissedWhy,
  type RoutineFile,
} from "../wire/frames.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { chosenFiles, lostLine, sameFiles } from "./files.ts";
import { reworded } from "./words.ts";
import {
  carriedRoutine,
  chatOfRoutine,
  SENDER,
  SERVICE_NAMES,
  type From,
} from "../turns/speaker.ts";
import { nameRefusal } from "../tools/put.ts";
import { servedType } from "../tools/send-file.ts";
import type {
  Command,
  Decider,
  Decision,
  Message,
  NewEffect,
  NewEvent,
  Payload,
  StateView,
  Task,
} from "../types.ts";
import {
  BOT_MIN_EVERY_MS,
  clockParts,
  isTime,
  isTooSoonAfter,
  lastRun,
  missedSlots,
  nextRun,
  parseSchedule,
  sameSchedule,
  shortestGap,
  slotToFire,
  wallMinute,
  type Schedule,
} from "./schedule.ts";
import {
  BRIEF_READS,
  isOver,
  MAX_BOT_CHECKINS,
  REMOVED_KEEP_MS,
  skippedThrough,
  type BriefDelivery,
  type BriefRead,
  type CheckIn,
  type CheckInRun,
  type CheckInTarget,
  type RunStatus,
} from "./state.ts";

/** A check-in's name is at most this many characters, as a person sees them. */
export const CHECKIN_NAME_MAX_CHARS = 80;
const NAME_REFUSED =
  `A routine's name is one line of at most ${CHECKIN_NAME_MAX_CHARS} characters, ` +
  "with no control or hidden characters.";

/** `value` as a check-in's name, or undefined when it is not one. Every maker's is held to this. */
export function checkInName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  const fits = name !== "" && graphemes(name).length <= CHECKIN_NAME_MAX_CHARS;
  return fits && !NOT_ONE_LINE.test(name) ? name : undefined;
}

/** A check-in's name made from any text: one line, what breaks or hides taken out, cut to fit. */
export function nameFrom(text: string): string {
  const line = text.replace(/\s+/gu, " ").replace(new RegExp(NOT_ONE_LINE.source, "gu"), "").trim();
  return line === "" ? "" : cutAtWord(line, CHECKIN_NAME_MAX_CHARS);
}
/** A check-in's text is at most this many bytes. */
export const CHECKIN_TEXT_MAX_BYTES = 64 * 1024;

/** Whether a bot can be given check-ins and their runs. */
const ready = (state: StateView, botId: string): boolean => state.bot(botId)?.status === "ready";

/**
 * The task a check-in's runs go on in, while it is open and nothing in it came from Slack or
 * Discord: those words are only ever answered, and a check-in's run does more, with nobody there.
 * With a team, only one of the person's the routine is from (`runsIn`).
 */
function openTask(state: StateView, checkIn: CheckIn, taskId: string | null): Task | undefined {
  const task = taskId === null ? undefined : state.task(taskId);
  if (task === undefined || task.archivedAt !== null) return undefined;
  if (!runsIn(state, checkIn, task.id)) return undefined;
  return state.chatService(task.id) === undefined ? task : undefined;
}

/**
 * What the person reviewed for Run now or team confirmation, with the exact bytes of its files and
 * whether each is still there, which no change of the routine tells. A claim changes the speaker
 * without changing the edit id. An unusable chat must never be replaced by a new one here.
 */
function runGuard(state: StateView, checkIn: CheckIn): string | undefined {
  const { id, botId, name, text, schedule, target } = checkIn;
  const { purpose = null, reads = null, deliver = null } = checkIn;
  const { person, of = null, unproven = null } = state.checkInSpeaker(id);
  const kept = target === "one-task" ? checkIn.taskId : null;
  if (kept !== null && openTask(state, checkIn, kept) === undefined) return undefined;
  const files = state.keptFiles(id).map((file) => [file.id, file.hash, file.lost === true]);
  return hashText(
    JSON.stringify([
      ...[id, botId, name, text, schedule, target, purpose, reads, deliver],
      ...[person, of, unproven, kept, files],
    ]),
  );
}

/**
 * `runGuard` as a person reviews it for Run now. A run since, from another window or by its schedule,
 * needs another review: it may be the very work this one was for. A run that was skipped is none.
 */
export function reviewGuard(state: StateView, checkIn: CheckIn): string | undefined {
  const guard = runGuard(state, checkIn);
  return guard && hashText(JSON.stringify([guard, state.lastSentRun(checkIn.id)?.id ?? null]));
}

/**
 * Why the check-in's bot can't run it now, as `message.send` refuses a message, or undefined: the
 * task it keeps, while open, with that task's own model; else a new task, which has none.
 */
function whyNotRun(state: StateView, checkIn: CheckIn): string | undefined {
  const open = checkIn.target === "one-task" ? openTask(state, checkIn, checkIn.taskId) : undefined;
  return (
    whyNotRunnable(state, { botId: checkIn.botId, model: open?.model ?? null }) ??
    whyCommandRefused(state, checkIn.botId, checkIn.text)
  );
}

const NOTHING: Decision = { events: [], effects: [] };
const TARGETS: readonly CheckInTarget[] = ["new-task", "one-task"];
const NOT_READY = "That bot is not ready.";
/** Why a call or command about a routine is refused while its bot is not ready. */
const notReady = (state: StateView, botId: string): string => {
  const name = state.bot(botId)?.name;
  return name === undefined ? NOT_READY : `${name} isn't ready yet.`;
};

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

const changed = (checkIn: CheckIn, fields: Payload): NewEvent => ({
  kind: "checkin.changed",
  payload: { checkInId: checkIn.id, fields },
});

/** The time zone a check-in's lines give its times in. */
export const lineZone = (schedule: Schedule): string =>
  schedule.kind === "cron" ? schedule.timeZone : "UTC";

/** `at` as a line gives it: `2026-12-24 09:00 (UTC)`. */
export function clockTime(at: number, timeZone: string): string {
  if (Number.isNaN(new Date(at).getTime())) return "a time past what a date holds";
  const parts = clockParts(at, timeZone);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} (${timeZone})`;
}

/** A run nothing ran when it was due, and why, where that is known. */
type Missed = { slot: number; why?: MissedWhy };

/** The line missed runs leave in the check-in's task: one for all those of a gap. */
export function missedLine(checkIn: CheckIn, slot: number, since = slot, days = 1): string {
  const zone = lineZone(checkIn.schedule);
  const when = clockTime(slot, zone);
  return since === slot
    ? `The routine "${checkIn.name}" was missed at ${when}.`
    : `The routine "${checkIn.name}" was missed on ${days === 1 ? "1 day" : `${days} days`}, from ${clockTime(since, zone)} to ${when}.`;
}

const missedReason = (missed: Missed | undefined): string =>
  missed?.why === undefined ? "Its time was missed." : MISSED_REASONS[missed.why];

/** What that line tells of them, oldest first. */
function missedGap(checkIn: CheckIn, missed: readonly Missed[]) {
  const [first, last] = [missed[0]!, missed.at(-1)!];
  const zone = lineZone(checkIn.schedule);
  const days = new Set(missed.map(({ slot }) => clockTime(slot, zone).slice(0, 10))).size;
  const why = missed.every((each) => each.why === first.why) ? first.why : undefined;
  return {
    text: missedLine(checkIn, last.slot, first.slot, days),
    fields: {
      ...missedFields(checkIn, last.slot),
      ...(missed.length > 1 && {
        sinceWallAt: missedFields(checkIn, first.slot).wallAt,
        days,
      }),
      ...(why && { why }),
    },
  };
}

function missedFields(checkIn: CheckIn, dueAt: number) {
  const timeZone = lineZone(checkIn.schedule);
  return {
    kind: "routine-missed",
    name: checkIn.name,
    dueAt,
    timeZone,
    wallAt: wallMinute(dueAt, timeZone),
  } satisfies Message["missedRun"];
}

type PlanOut = NonNullable<NonNullable<Message["missedRun"]>["plan"]>;

/** The plan of the check-in's bot while it is used up: a run would only fail (`planOutUntil`). */
function planOut(state: StateView, checkIn: CheckIn, at: number): PlanOut | undefined {
  const bot = state.bot(checkIn.botId);
  // The plan of a bot that works on another computer is that computer's.
  if (bot === undefined || bot.worksOn !== null) return undefined;
  const subscription = state.subscription(bot.subscription ?? bot.agent);
  const until = subscription && planOutUntil(state.subscriptionState(subscription.id), at);
  return until === undefined
    ? undefined
    : { id: subscription!.id, name: subscriptionName(subscription!), until };
}

/** The line the first run skipped while a plan is used up leaves, as an older app shows it. */
const planOutLine = (checkIn: CheckIn, plan: PlanOut): string =>
  `“${checkIn.name}” didn't run: ${plan.name}${PLAN_SKIPPED}`;

/**
 * One run of a check-in: its record, and what it sends. Only a scheduled run moves the schedule
 * past the time of the tick (`tickAt`). `away`: why the machine its bot works on couldn't run it
 * when it came due. `pastLimit`: why its bot's limit skips it, when nothing else does, with the
 * lines that says in the bot's chat; `week`, for its weekly limit. `out`: its bot's plan, used up
 * when the run came due. `ends`: the turn that only
 * waits for an answer, which gives way to this run where it is the last run's and waits for no approval.
 * `missed`: the runs before this one, or with no `slot` up to it, that nothing ran, oldest first.
 * `lost`: its files found gone just now, which keep it from starting.
 */
function run(
  state: StateView,
  checkIn: CheckIn,
  slot: number | null,
  due: number,
  newId: () => string,
  tickAt?: number,
  tooSoon = false,
  away?: string,
  pastLimit?: { reason: string; lines: NewEvent[]; week: boolean },
  out?: { plan: PlanOut; at: number },
  ends?: string,
  missed: readonly Missed[] = [],
  lost: readonly RoutineFile[] = [],
): Decision {
  const events: NewEvent[] = [];
  let effects: NewEffect[] = [];
  const keep = checkIn.target === "one-task";
  const unrunnable = whyNotRun(state, checkIn);
  // No subscription is chosen yet, so nothing of it counts as missed.
  const unchosen = unrunnable !== undefined && needsSubscription(state.bot(checkIn.botId)!);
  const gap = unchosen ? [] : missed;
  // A missed run's line goes to the task its runs go to: the kept one, or the latest.
  const reuse = keep
    ? checkIn.taskId
    : slot === null || gap.length > 0
      ? (state.lastRunWithTask(checkIn.id)?.taskId ?? null)
      : null;
  // A task deleted, archived or written in from Slack or Discord since, or one that isn't the
  // routine's person's, is left as it is; the run makes a new one.
  let taskId = openTask(state, checkIn, reuse)?.id ?? null;
  const task = (): string => {
    if (taskId !== null) return taskId;
    const made = newId();
    const from = chatOfRoutine(state, state.checkInFrom(checkIn.id));
    const titled = { title: checkIn.name, titleSource: "routine" };
    const payload = { botId: checkIn.botId, ...titled, ...from };
    events.push({ kind: "task.created", taskId: made, payload });
    // A run of a check-in a bot made is that bot's start, one deeper than where it was scheduled.
    if (checkIn.madeBy === "bot" && checkIn.startedByTask !== null) {
      // The routine names itself: its run starts under the chain it kept when it was scheduled.
      const origin = {
        botId: checkIn.botId,
        taskId: checkIn.startedByTask,
        depth: checkIn.chainDepth,
        checkInId: checkIn.id,
      };
      events.push({ kind: "task.origin", taskId: made, payload: origin });
    }
    return (taskId = made);
  };
  /** A line about a run that didn't happen, in the chat its runs go to. */
  const say = (words: string, missedRun?: NonNullable<Message["missedRun"]>): void => {
    const at = task();
    const ordinal = (state.messages(at).at(-1)?.ordinal ?? 0) + 1;
    const payload = {
      messageId: newId(),
      role: "system",
      status: "whole",
      ordinal,
      checkInId: checkIn.id,
      text: words,
      ...(missedRun && { missedRun }),
    };
    events.push({ kind: "message.sent", taskId: at, payload });
  };
  // The missed ones have one line, before anything the run itself says or sends.
  let missedTask: string | null = null;
  if (gap.length > 0) {
    const known = taskId !== null;
    const { text: words, fields: told } = missedGap(checkIn, gap);
    say(words, told);
    missedTask = taskId;
    // A run in a chat of its own leaves the line in the chat it had, or takes one made for it.
    if (slot !== null && !keep && known) taskId = null;
  }
  const lineEvents = events.length;
  let status: RunStatus = "sent";
  let reason: string | null = null;
  let turnId: string | null = null;
  const last = state.lastSentRun(checkIn.id);
  /**
   * Why a planned run couldn't start, with what puts it right. Each reason is said once, until a
   * run has started since: a routine that stays so would leave a line at every time it comes due.
   */
  const sayWhy = (why: string): void => {
    if (tickAt === undefined) return;
    const latest = state.lastRunWithTask(checkIn.id)?.taskId ?? null;
    const words = `didn't run: ${why}`;
    const told = (latest === null ? [] : state.messages(latest)).some(
      (message) =>
        message.checkInId === checkIn.id &&
        message.role === "system" &&
        message.createdAt > (last?.firedAt ?? 0) &&
        message.text.endsWith(words),
    );
    if (told) return;
    const chat = taskId ?? missedTask ?? openTask(state, checkIn, latest)?.id ?? null;
    // Under a brief, the app says already why the next one wasn't written.
    if (checkIn.purpose === "brief" && chat !== null && state.messages(chat).some((m) => m.brief))
      return;
    taskId = chat;
    say(`“${checkIn.name}” ${words}`);
  };
  const lastTurn = last?.turnId == null ? undefined : state.turn(last.turnId);
  // A run by hand holds up no planned one: in one chat that waits behind it, else both work.
  const holdsUp = tickAt === undefined || state.lastPlannedRun(checkIn.id)?.id === last?.id;
  // In one chat it can be queued behind the run that gave way to it, which may ask for an approval.
  const ahead = lastTurn?.status === "queued" ? state.runningTurn(lastTurn.taskId) : lastTurn;
  const open =
    ahead?.status === "running" && !ahead.stopRequested
      ? state.openRequests(ahead.taskId).filter((request) => request.turnId === ahead.id)
      : [];
  // Only for a run that is sent: where this one is skipped for another reason, that one waits on.
  const givesWay =
    lastTurn?.id === ends &&
    open.length > 0 &&
    open.every((request) => request.kind === "question") &&
    ready(state, checkIn.botId) &&
    unrunnable === undefined &&
    pastLimit === undefined &&
    out === undefined &&
    lost.length === 0;
  if (unchosen) {
    // Nothing is made for it, as for a failure, but nothing failed.
    status = "skipped-no-subscription";
    reason = unrunnable;
  } else if (slot === null) {
    status = "skipped-missed";
    reason = missedReason(gap.at(-1));
  } else if (tooSoon) {
    status = "skipped-too-soon";
    reason = `It ran less than ${BOT_MIN_EVERY_MS / 60_000} minutes before.`;
  } else if (away !== undefined) {
    // Nothing is made for it: it would only wait for the machine, and never runs elsewhere.
    status = "skipped-away";
    reason = away;
    // A one-time routine has no next time, and is off from now on.
    if (checkIn.schedule.kind === "once") {
      taskId ??=
        openTask(state, checkIn, state.lastRunWithTask(checkIn.id)?.taskId ?? null)?.id ?? null;
      say(`“${checkIn.name}” didn't run: ${away}`, {
        ...missedFields(checkIn, due),
        kind: "routine-away",
      });
    }
  } else if (
    holdsUp &&
    !givesWay &&
    (lastTurn?.status === "queued" || lastTurn?.status === "running")
  ) {
    status = "skipped-busy";
    reason =
      open.length > 0 ? "the last run is waiting for you." : "Its last run has not finished.";
  } else if (
    tickAt !== undefined &&
    checkIn.purpose === "brief" &&
    taskId !== null &&
    state.pendingRetries({ taskId }).length > 0
  ) {
    // Sending a new message cancels a pending retry. Only a manual brief may do that.
    status = "skipped-busy";
    reason = "A retry is waiting in this chat.";
  } else if (!ready(state, checkIn.botId)) {
    status = "failed";
    const bot = state.bot(checkIn.botId);
    // Its runs and its chat say the same.
    reason =
      bot === undefined
        ? "The bot wasn't ready to run it."
        : bot.status !== "removed" && bot.failure === "missing"
          ? `${whyNotReady(bot)} Put it back, or remove ${bot.name}.`
          : whyNotReady(bot);
    if (bot !== undefined && bot.status !== "removed") sayWhy(reason);
  } else if (unrunnable !== undefined) {
    // No turn is made for it, and no message of the routine's.
    status = "failed";
    reason = unrunnable;
    const { name, agent } = state.bot(checkIn.botId)!;
    sayWhy(
      unrunnable === CHOICE_NEEDED_LINE
        ? `${name} has no model chosen. Choose one in ${name}'s settings.`
        : unrunnable === SLASH_COMMAND_LINES[agent]
          ? `Its message starts with a slash command, which ${name} doesn't take. Change it in Routines to start with a word.`
          : unrunnable,
    );
  } else if (pastLimit !== undefined) {
    // Skipped, never kept for later: only the bot's chat and the routine's row say so.
    status = "skipped-run-limit";
    reason = pastLimit.reason;
    events.push(...pastLimit.lines);
  } else if (out !== undefined) {
    // A run would only fail, in a chat of its own and with a notification each time.
    const { plan, at } = out;
    const latest = state.lastRunWithTask(checkIn.id)?.taskId ?? null;
    taskId ??= openTask(state, checkIn, latest)?.id ?? null;
    status = "skipped-run-limit";
    reason = `${plan.name}${PLAN_SKIPPED}`;
    // One line for each time the plan runs out: none while the last one's reset is still ahead, and
    // none without a chat its runs go to, as no chat is made for it. The routine's row says it.
    const told = (taskId === null ? [] : state.messages(taskId)).some(
      ({ checkInId, missedRun: { plan: before } = {} }) =>
        checkInId === checkIn.id && before?.id === plan.id && before.until > at,
    );
    if (taskId !== null && !told)
      say(planOutLine(checkIn, plan), {
        ...missedFields(checkIn, due),
        kind: "routine-plan-out",
        plan,
      });
  } else if (lost.length > 0) {
    // No other file of that name is taken. Until it is chosen again the times it comes due pass
    // without a word (`checkin.fire`): this is the one time it is said.
    status = "failed";
    reason = lostLine(lost);
    // A routine in a bot team's chat takes no other file: it can only let this one go.
    const team =
      checkIn.target === "one-task" &&
      state.scheduledTeam(checkIn.id, checkIn.taskId ?? undefined) !== undefined;
    sayWhy(lostLine(lost, (it) => `${team ? `Remove ${it}` : `Choose ${it} again`} in Routines`));
  } else {
    // A bot's own check-in is its words, never the person's.
    const from = checkIn.madeBy === "bot" ? { fromBot: checkIn.botId } : {};
    // Its words are those of whoever made it or last changed it, never the owner's own.
    const speaker = carriedRoutine(state, state.checkInSpeaker(checkIn.id));
    const sent = sendToTask(state, task(), checkIn.text, newId, {
      checkInId: checkIn.id,
      ...from,
      ...(speaker && { speaker }),
      ...(checkIn.files && {
        files: checkIn.files.map((file) => ({ ...file, from: file.id })),
        copiedFromRoutine: checkIn.id,
      }),
      botId: checkIn.botId,
    });
    events.push(...sent.events);
    effects = sent.effects;
    // The turn its message starts, from that message: a retry cancelled ahead of it comes first.
    const started = sent.events.find((event) => event.kind === "message.sent")?.payload.startsTurn;
    turnId = typeof started === "string" ? started : null;
  }
  const fields: Payload = keep && taskId !== null ? { taskId } : {};
  // Run now has verified the original chat and sent a message there. Leave the schedule off.
  if (status === "sent" && checkIn.pausedReason === "team") {
    fields.teamHold = null;
    fields.pausedReason = "person";
  }
  if (tickAt !== undefined) {
    const next = afterFiring(state, checkIn, tickAt);
    if (checkIn.skipAt !== undefined && checkIn.skipAt <= (slot ?? due)) fields.skipAt = null;
    if (
      fields.skipAt === null ||
      checkIn.skipThrough !== undefined ||
      checkIn.movedThrough !== undefined
    )
      fields.skipThrough = Math.max(checkIn.skipThrough ?? tickAt, tickAt);
    Object.assign(fields, { nextRunAt: next }, next === null ? { enabled: false } : {});
  }
  // A one-time routine at either limit stays, marked as not run, until it has.
  if (status === "skipped-run-limit" && pastLimit && checkIn.schedule.kind === "once")
    Object.assign(fields, { weekSkippedSlot: slot, skippedDaily: !pastLimit.week });
  else if (status === "sent" && checkIn.notRun !== undefined) fields.weekSkippedSlot = null;
  // The missed before it, each a run of its own. Their ids are in the order they were due, as runs
  // that fired at one time are listed by id: the last is the routine's newest.
  const earlier = slot === null ? gap.slice(0, -1) : gap;
  const ids = [...earlier, null].map(() => newId()).sort();
  // What it says or sends in the chat the line is in comes after the line.
  const own = events.splice(lineEvents).map((event) => {
    const { ordinal } = event.payload;
    return missedTask !== null && event.taskId === missedTask && typeof ordinal === "number"
      ? { ...event, payload: { ...event.payload, ordinal: ordinal + 1 } }
      : event;
  });
  events.push(...own);
  for (const [n, each] of earlier.entries()) {
    const run: Omit<CheckInRun, "firedAt"> = {
      id: ids[n]!,
      checkInId: checkIn.id,
      slot: each.slot,
      taskId: missedTask,
      turnId: null,
      status: "skipped-missed",
      reason: missedReason(each),
    };
    events.push({ kind: "checkin.ran", payload: { checkInId: checkIn.id, run, fields: {} } });
  }
  const ran: Omit<CheckInRun, "firedAt"> = {
    id: ids.at(-1)!,
    checkInId: checkIn.id,
    slot: slot ?? gap.at(-1)?.slot ?? due,
    taskId,
    turnId,
    status,
    reason,
  };
  // The tools end that turn's question calls on it (`tools/server.ts`).
  const gaveWay = givesWay && status === "sent" ? { ends } : {};
  const gone = status === "failed" && lost.length > 0 ? { lost: lost.map((file) => file.id) } : {};
  const payload = { checkInId: checkIn.id, run: ran, fields, ...gaveWay, ...gone };
  events.push({ kind: "checkin.ran", payload });
  return { events, effects };
}

/** What a check-in's schedule and fields are from a command's payload, or why not. */
function fieldsOf(
  payload: Payload,
  partial: boolean,
): { name?: string; text?: string; schedule?: Schedule; target?: CheckInTarget } | string {
  const out: { name?: string; text?: string; schedule?: Schedule; target?: CheckInTarget } = {};
  if ("name" in payload || !partial) {
    if (text(payload, "name") === undefined) return "A routine needs a name.";
    const name = checkInName(payload.name);
    if (name === undefined) return NAME_REFUSED;
    out.name = name;
  }
  if ("text" in payload || !partial) {
    const value = text(payload, "text");
    if (value === undefined) return "A routine needs text.";
    if (Buffer.byteLength(value) > CHECKIN_TEXT_MAX_BYTES) return "That text is too long.";
    if (value.includes("\u0000")) return "A routine's text cannot hold a NUL character.";
    out.text = value;
  }
  if ("schedule" in payload || !partial) {
    const schedule = parseSchedule(payload.schedule);
    if ("refused" in schedule) return schedule.refused;
    out.schedule = schedule;
  }
  if ("target" in payload || !partial) {
    const target = payload.target ?? "new-task";
    if (!TARGETS.includes(target as CheckInTarget)) return "Runs go to a new task or one task.";
    out.target = target as CheckInTarget;
  }
  return out;
}

const PURPOSE_REFUSED = "A routine can only be marked as a brief.";
const READS_REFUSED =
  "A brief reads any of overnight, questions, routines and tasks, each listed once.";
const DELIVER_REFUSED = "A brief goes to its bot's chat, and to the phone or not.";
const NO_EMAIL = "A brief isn't sent by email.";
const NOT_A_BRIEF = "Only a brief says what it reads and where it goes.";
const BRIEF_NEEDS = "A brief needs what it reads and where it goes.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as a brief's reads, each kind once and nothing else, or undefined when it is not. */
function readsOf(value: unknown): BriefRead[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const kinds = value.map((each) =>
    isObject(each) && Object.keys(each).length === 1 && BRIEF_READS.includes(each.kind as never)
      ? (each.kind as BriefRead["kind"])
      : undefined,
  );
  if (kinds.includes(undefined) || new Set(kinds).size !== kinds.length) return undefined;
  return kinds.map((kind) => ({ kind: kind! }));
}

/** `value` as a brief's delivery, or why it is not one. */
function deliveryOf(value: unknown): BriefDelivery | string {
  if (!isObject(value)) return DELIVER_REFUSED;
  if ("email" in value) return NO_EMAIL;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "chat,phone" || value.chat !== true || typeof value.phone !== "boolean") {
    return DELIVER_REFUSED;
  }
  return { chat: true, phone: value.phone };
}

type BriefFields = {
  purpose?: "brief" | null;
  reads?: BriefRead[] | null;
  deliver?: BriefDelivery | null;
};

/**
 * The brief fields a command's payload sets on `current` (none: a new routine), or why they are
 * refused. A field not given keeps what `current` has. A brief has its reads and its delivery; a
 * routine that is not one has neither, and one made a plain routine again loses both.
 */
function briefFields(payload: Payload, current?: CheckIn): BriefFields | string {
  const out: BriefFields = {};
  if ("purpose" in payload) {
    const { purpose } = payload;
    if (purpose !== null && purpose !== "brief") return PURPOSE_REFUSED;
    out.purpose = purpose;
  }
  if ("reads" in payload) {
    const reads = readsOf(payload.reads);
    if (reads === undefined) return READS_REFUSED;
    out.reads = reads;
  }
  if ("deliver" in payload) {
    const deliver = deliveryOf(payload.deliver);
    if (typeof deliver === "string") return deliver;
    out.deliver = deliver;
  }
  const brief = (out.purpose === undefined ? current?.purpose : out.purpose) === "brief";
  if (!brief) {
    if (out.reads !== undefined || out.deliver !== undefined) return NOT_A_BRIEF;
    return current?.purpose === "brief" ? { purpose: null, reads: null, deliver: null } : {};
  }
  if ((out.reads ?? current?.reads) === undefined) return BRIEF_NEEDS;
  if ((out.deliver ?? current?.deliver) === undefined) return BRIEF_NEEDS;
  return out;
}

const CHAT_ONLY_BRIEF = "Only a brief routine names the chat its runs go to.";
const CHAT_ONE_TASK = "A routine that names its chat runs in that chat every time.";
const CHAT_GONE = "That chat no longer exists.";
const CHAT_OTHER_BOT = "That chat is another bot's.";
const CHAT_ARCHIVED = "That chat is archived.";
const CHAT_STARTED_BY_BOT = "A bot started that chat. Briefs go to chats you started.";
const chatFromService = (service: ChatService): string =>
  `That chat is from ${SERVICE_NAMES[service]}. Briefs go to chats you started in Clawtrate.`;
const CHAT_HAS_BRIEF = "That chat already has a brief routine.";
const CHAT_FIXED = "A routine's chat is chosen when it is made.";

/**
 * The task a new brief routine's runs go to (`taskId`), or why it is refused: only a brief whose
 * runs stay in one task names one, and only the person's own open task of the same bot that no
 * other brief routine goes to and nothing came to from Slack or Discord. An imported routine whose runs stayed in one task keeps it, while it
 * is an open task of the same bot. Anything else is refused.
 */
function chatOf(
  state: StateView,
  payload: Payload,
  botId: string,
  brief: boolean,
  target: CheckInTarget,
  imported: boolean,
): string | { refused: string; refusedDetail?: { briefId: string } } {
  const taskId = payload.taskId;
  if (!brief && !imported) return { refused: CHAT_ONLY_BRIEF };
  if (target !== "one-task") return { refused: CHAT_ONE_TASK };
  const task = typeof taskId === "string" && taskId !== "" ? state.task(taskId) : undefined;
  if (task === undefined) return { refused: CHAT_GONE };
  if (task.botId !== botId) return { refused: CHAT_OTHER_BOT };
  if (task.archivedAt !== null) return { refused: CHAT_ARCHIVED };
  const service = state.chatService(task.id);
  if (service !== undefined) return { refused: chatFromService(service) };
  if (!brief) return task.id;
  if (task.startedBy !== null) return { refused: CHAT_STARTED_BY_BOT };
  const existing = state.briefOfTask(task.id);
  if (existing !== undefined)
    return { refused: CHAT_HAS_BRIEF, refusedDetail: { briefId: existing.id } };
  return task.id;
}

const PASSED = "That time has passed.";
const RAN_OR_SKIPPED = "This routine already ran or skipped that time. Choose another time.";

/** Those of the routine's files that `ids`, the engine's own, say are gone. */
const foundLost = (checkIn: CheckIn | undefined, ids: unknown): RoutineFile[] =>
  Array.isArray(ids) ? (checkIn?.files?.filter(({ id }) => ids.includes(id)) ?? []) : [];

function checkInOf(state: StateView, command: Command): CheckIn | undefined {
  const id = text(command.payload, "checkInId");
  return id === undefined ? undefined : state.checkIn(id);
}

const GONE = { refused: "That routine does not exist." };
export const CHANGED = { refused: "the routine has changed since." };
/** Why a put-back is refused once the routine is no longer kept: purged, or past its hour. */
const NOT_KEPT = { refused: "That routine can't be put back." };

/**
 * A guard names the last change it requires, even if the same fields have come back.
 * Older apps send no guard.
 */
const superseded = (state: StateView, checkInId: string, command: Command): boolean => {
  const { ifChange } = command.payload;
  return typeof ifChange === "string" && state.changeOf(checkInId) !== ifChange;
};

/**
 * What keeps a deleted routine from being put back now, while it is still kept: `full`, one its
 * bot scheduled, while the bot holds as many as it may; and `brief`, the brief routine made since
 * for the chat this brief named. Either, both or neither.
 */
export function restoreBlocked(
  state: StateView,
  checkIn: CheckIn,
): { full: boolean; brief: CheckIn | undefined } {
  const full =
    checkIn.madeBy === "bot" &&
    !isOver(state, checkIn) &&
    state.botMadeCheckIns(checkIn.botId) >= MAX_BOT_CHECKINS;
  // A brief that named its chat isn't put back beside one made for that chat since.
  const chat = checkIn.purpose === "brief" && checkIn.target === "one-task" ? checkIn.taskId : null;
  const there = chat === null ? undefined : state.briefOfTask(chat);
  return { full, brief: there?.id === checkIn.id ? undefined : there };
}

/** Why nothing ran a run due at `slot`, from what `checkin.fire` was told; empty where unknown. */
function whyMissed({ slept, began }: Payload, slot: number): { why?: MissedWhy } {
  const sleep = slept as { from: number; to: number } | undefined;
  if (sleep && slot > sleep.from && slot <= sleep.to) return { why: "asleep" };
  const { bootedAt, startedAt } = (began ?? {}) as { bootedAt?: number; startedAt?: number };
  if (bootedAt === undefined || startedAt === undefined) return {};
  // Before the computer last started it may have been off, or on with Clawtrate closed.
  return slot >= bootedAt && slot < startedAt ? { why: "closed" } : {};
}

/** The next run of a check-in that has just fired at `due`: none left for a `once`. */
const afterFiring = (state: StateView, checkIn: CheckIn, at: number): number | null =>
  checkIn.schedule.kind === "once" ? null : state.nextCheckInRun(checkIn, at);

/** Why a client's command that names who made a check-in is refused. */
const MADE_BY_REFUSED = "Who made a routine is not given: the engine sets it.";
/** Why a client's `checkin.create` that names a source is refused: only the import gives one. */
const SOURCE_REFUSED = "A routine's source is the import's to give, not a client's.";

/** The files of a routine that came here without their bytes, from a move, to be chosen again. */
const lostFilesOf = (given: unknown, newId: () => string): RoutineFile[] =>
  (Array.isArray(given) ? given.slice(0, MAX_MESSAGE_FILES) : []).flatMap((file) =>
    isObject(file) && nameRefusal(file.name) === undefined
      ? [
          {
            id: newId(),
            name: file.name as string,
            type: servedType(typeof file.type === "string" ? file.type : ""),
            size:
              typeof file.size === "number" &&
              Number.isSafeInteger(file.size) &&
              file.size >= 0 &&
              file.size <= MAX_SENT_FILE_BYTES
                ? file.size
                : 0,
          },
        ]
      : [],
  );

/**
 * A check-in from a command's payload, made by `by`; one with a `source` is the import's. Only the
 * engine says who made one: `checkin.create` is a person's, or the import's when the import
 * commits it, and a bot's own comes from its tool, which says the chat it `runsIn`, if one.
 */
export function createCheckIn(
  state: StateView,
  command: Command,
  newId: () => string,
  by: "person" | "bot",
  runsIn: string | null = null,
): Decision {
  const { payload, at } = command;
  const botId = text(payload, "botId");
  if (botId === undefined) return { refused: NOT_READY };
  if (!ready(state, botId)) return { refused: notReady(state, botId) };
  // Never scheduled for a bot a newer build made on an agent this one doesn't offer.
  if (!isOffered(state.bot(botId)?.agent)) return { refused: NOT_OFFERED_LINE };
  const fields = fieldsOf(payload, false);
  if (typeof fields === "string") return { refused: fields };
  const team = command.kind === "checkin.team.create";
  if (team) {
    const refusal = verifyTeamCreate(state, command, fields);
    if (refusal) return { refused: refusal };
  }
  const brief = briefFields(payload);
  if (typeof brief === "string") return { refused: brief };
  const sourceId = text(payload, "source") ?? null;
  const schedule = fields.schedule as Schedule;
  // An imported schedule never fires until a person turns it on.
  const imported = sourceId !== null;
  const movedThrough = imported ? payload.movedThrough : undefined;
  if (
    movedThrough !== undefined &&
    (!isTime(movedThrough) || schedule.kind === "once" || brief.purpose === "brief")
  )
    return { refused: "That skipped time doesn't belong to this routine." };
  const existing = sourceId === null ? undefined : state.checkInOfSource(sourceId);
  if (existing !== undefined) {
    // A move can stop after the routine landed but before its bot left the other machine.
    if (existing.movedThrough === undefined && movedThrough === undefined) return NOTHING;
    const rescheduled = !sameSchedule(existing.schedule, schedule);
    if (!rescheduled && (movedThrough ?? -1) <= (existing.movedThrough ?? -1)) return NOTHING;
    if (
      existing.botId !== botId ||
      !state.bot(botId)?.arriving ||
      existing.pausedReason !== "imported" ||
      existing.purpose === "brief" ||
      brief.purpose === "brief"
    )
      return {
        refused: "The routine changed during the move. Its skipped time could not be kept.",
      };
    const change = { schedule, movedThrough: movedThrough ?? null, changeId: newId() };
    return { events: [changed(existing, change)], effects: [] };
  }
  // Never import one the person removed.
  if (sourceId !== null && state.checkInSourceRemoved(sourceId)) return NOTHING;
  // The dedicated command has already verified the root. Ordinary creates keep their own rules.
  let chat: string | null = null;
  if (team) {
    chat = payload.taskId as string;
  } else if ("taskId" in payload) {
    const isBrief = brief.purpose === "brief";
    const named = chatOf(state, payload, botId, isBrief, fields.target!, sourceId !== null);
    if (typeof named !== "string") return named;
    const changed = teamChatRefusal(state, named);
    if (changed) return { refused: changed };
    chat = named;
  }
  const next = imported ? null : nextRun(schedule, at);
  if (!imported && next === null) return { refused: PASSED };
  const checkIn = {
    ...fields,
    ...(brief.purpose === "brief" ? brief : {}),
    id: newId(),
    botId,
    enabled: !imported,
    pausedReason: imported ? "imported" : null,
    nextRunAt: next,
    ...(movedThrough !== undefined && { movedThrough }),
    madeBy: imported ? "import" : by,
    sourceId,
    ...(chat === null ? {} : { taskId: chat }),
  };
  // After the routine's own id, which is the first a create makes.
  const files =
    payload.files === undefined
      ? undefined
      : chosenFiles(state, botId, payload.files, newId, {
          from: command.from,
          runsIn: chat ?? runsIn,
        });
  if (files !== undefined && "refused" in files) return files;
  if (files?.files.length && chat !== null && state.teamDestination(chat) !== undefined)
    return { refused: NO_TEAM_FILES };
  const lostFiles = imported ? lostFilesOf(payload.lostFiles, newId) : [];
  const kept = {
    ...(files !== undefined && files.files.length > 0 && { files: files.files }),
    ...(lostFiles.length > 0 && { lostFiles }),
  };
  return {
    events: [{ kind: "checkin.created", payload: { checkIn, ...kept } }, ...(files?.drops ?? [])],
    effects: [],
  };
}

/** Only a person reviewing their own proven chat can replace the migration hold.
 * A fresh read and the write check exactly the same facts. No team details travel
 * in the proof, and changing the routine or its destination invalidates it. */
export function teamConfirmation(
  state: StateView,
  routine: CheckIn,
  from: From | undefined,
  at: number,
) {
  const { id, taskId, botId, schedule } = routine;
  const original = state.confirmableTeam(id);
  if (
    !from ||
    from.allowed === "operate" ||
    (!from.owner && !from.person) ||
    !taskId ||
    routine.target !== "one-task" ||
    original?.taskId !== taskId
  )
    return;
  const person = from.owner ? null : from.person!;
  const author = state.checkInFrom(id);
  if (
    state.chatFrom(taskId) !== person ||
    (author === state.ownerPerson() ? null : author) !== person
  )
    return;
  if (person !== null) {
    const member = state.person(person);
    if (!member || member.removed || member.role === "member") return;
  }
  const task = state.task(taskId);
  const lead = state.bot(botId);
  const destination = state.teamDestination(taskId);
  if (
    !task ||
    !task.title ||
    task.botId !== botId ||
    !lead ||
    !isOffered(lead.agent) ||
    !destination ||
    teamChatRefusal(state, taskId)
  )
    return;
  const guard = runGuard(state, routine);
  if (!guard || (schedule.kind === "once" && state.ranAt(id, schedule.at))) return;
  const next = state.nextCheckInRun(routine, at);
  if (typeof next !== "number" || next <= at) return;
  const proof = hashText(
    JSON.stringify([
      person,
      from.allowed,
      guard,
      routine.changeId,
      original.revision,
      task.title,
      lead.name,
      destination,
    ]),
  );
  return { proof, chat: task.title, lead: lead.name, next };
}

/** Run now; with `reviewed`, only while the routine is as its `reviewGuard` was made from. */
function runNow(
  state: StateView,
  command: Command,
  newId: () => string,
  reviewed: boolean,
): Decision {
  const checkIn = checkInOf(state, command);
  if (checkIn === undefined) return GONE;
  if (!ready(state, checkIn.botId)) return { refused: notReady(state, checkIn.botId) };
  const held = teamTargetRefusal(state, checkIn, command.at);
  if (held !== undefined) return { refused: held };
  const lost = checkIn.files?.filter((file) => file.lost) ?? [];
  if (reviewed) {
    const guard = reviewGuard(state, checkIn);
    if (guard === undefined) return { refused: "The chat this routine runs in can't be used now." };
    // A file found gone at this very press is a change too, and the one to name.
    if (command.payload.runGuard !== guard)
      return lost.length > 0 ? { refused: lostLine(lost) } : CHANGED;
  }
  const unrunnable = whyNotRun(state, checkIn);
  if (unrunnable !== undefined) return { refused: unrunnable };
  if (lost.length > 0) return { refused: lostLine(lost) };
  // A person's Run now is new work: refused at the bot's weekly limit, as their message is.
  const pastWeek = personPastWeek(state, state.bot(checkIn.botId)!, command);
  if (pastWeek !== undefined) return pastWeek;
  return run(state, checkIn, command.at, command.at, newId);
}

/** The check-in commands. */
export const CHECKIN_DECIDERS: Record<string, Decider> = {
  "checkin.team.create"(state, command, newId) {
    return createCheckIn(state, command, newId, "person");
  },

  "checkin.create"(state, command, newId) {
    if ("madeBy" in command.payload) return { refused: MADE_BY_REFUSED };
    // The import commits under the engine's own ids, which no client may send.
    if ("source" in command.payload && !command.id.startsWith(REPORT_ID_PREFIX)) {
      return { refused: SOURCE_REFUSED };
    }
    const decided = createCheckIn(state, command, newId, "person");
    if (!("events" in decided)) return decided;
    // Turned on from a proposal's card: its receipt, in the same write, or nothing at all.
    const made = decided.events[0]?.payload.checkIn as CheckIn | undefined;
    // An import's repeat makes nothing, and takes no press.
    if (made === undefined) return decided;
    const receipt = proposalReceipt(state, command, "turned-on", made);
    if (receipt === undefined) return decided;
    if ("refused" in receipt) return receipt;
    return { ...decided, events: [...decided.events, receipt.event] };
  },

  /** Changes only the fields given. */
  "checkin.update"(state, command, newId) {
    if ("madeBy" in command.payload) return { refused: MADE_BY_REFUSED };
    if ("taskId" in command.payload) return { refused: CHAT_FIXED };
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return command.payload.ifChange === undefined ? GONE : CHANGED;
    if (superseded(state, checkIn.id, command)) return CHANGED;
    // One of a bot that can't run here is paused or removed, never changed.
    if (!isOffered(state.bot(checkIn.botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    const fieldsGiven = fieldsOf(command.payload, true);
    if (typeof fieldsGiven === "string") return { refused: fieldsGiven };
    // What a brief reads and where it goes are kept unless given, so an app that knows nothing of
    // them, editing the time, leaves them as they were.
    const brief = briefFields(command.payload, checkIn);
    if (typeof brief === "string") return { refused: brief };
    // A brief kept in its chat stays there: an edit never moves it to a new task each run (an
    // absent or null target counts as one). One made a brief in its chat, or brought back to it,
    // isn't one beside a brief that already goes there.
    const target = fieldsGiven.target ?? checkIn.target;
    if (target === "one-task") {
      const why = teamTargetRefusal(state, { ...checkIn, target }, command.at);
      if (why) return { refused: why };
    } else if (
      state.scheduledTeam(
        checkIn.id,
        checkIn.target === "one-task" ? (checkIn.taskId ?? undefined) : undefined,
      ) !== undefined
    )
      return { refused: CHAT_FIXED };
    const isBrief = (brief.purpose === undefined ? checkIn.purpose : brief.purpose) === "brief";
    if (isBrief && checkIn.taskId !== null) {
      const kept = checkIn.purpose === "brief" && checkIn.target === "one-task";
      if (kept && target !== "one-task") return { refused: CHAT_FIXED };
      if (!kept && target === "one-task") {
        const there = state.briefOfTask(checkIn.taskId);
        if (there !== undefined && there.id !== checkIn.id) return { refused: CHAT_HAS_BRIEF };
      }
    }
    const given = { ...fieldsGiven, ...brief };
    const changeId = newId();
    const chosen =
      command.payload.files === undefined
        ? undefined
        : chosenFiles(state, checkIn.botId, command.payload.files, newId, {
            from: command.from,
            current: checkIn.files,
            runsIn: target === "one-task" ? checkIn.taskId : null,
          });
    if (chosen !== undefined && "refused" in chosen) return chosen;
    // A team's routine takes no file: not in place of a missing one either. It can only let one go.
    if (
      target === "one-task" &&
      chosen?.files.some(({ id }) => !checkIn.files?.some((file) => file.id === id)) &&
      state.scheduledTeam(checkIn.id, checkIn.taskId ?? undefined) !== undefined
    )
      return { refused: NO_TEAM_FILES };
    const files = chosen && !sameFiles(checkIn.files, chosen.files) ? chosen : undefined;
    if (Object.keys(given).length === 0 && files === undefined) return NOTHING;
    const fields: Payload = { ...given, changeId };
    const schedule = fieldsGiven.schedule ?? checkIn.schedule;
    // Recomputing an unchanged schedule would step over a run already due on the next tick.
    const rescheduled =
      fieldsGiven.schedule !== undefined && !sameSchedule(checkIn.schedule, schedule);
    if (rescheduled || (isBrief && skippedThrough(checkIn) !== undefined)) {
      // Only the owner editing the current version can supersede a live skip.
      if (
        checkIn.skipAt !== undefined &&
        checkIn.skipAt > command.at &&
        (command.kind !== "checkin.update" ||
          command.from?.owner !== true ||
          command.payload.clearSkipAt !== checkIn.skipAt ||
          typeof command.payload.ifChange !== "string")
      )
        return { refused: "A run is set to skip. Undo the skip before changing the schedule." };
      // Only the previous computer has the receipts for those runs.
      if (checkIn.movedThrough !== undefined && checkIn.movedThrough > command.at)
        return {
          refused:
            "This computer's clock is behind the last run time. Wait for it to catch up before changing the schedule.",
        };
      const { skipAt, ...unskipped } = checkIn;
      const live = skipAt !== undefined && skipAt > command.at;
      const through = skippedThrough(live ? unskipped : checkIn);
      // A move carries the cutoff, not the receipts. It still holds when the new schedule's last
      // time up to it was one of the old schedule's; any other time is the new schedule's to run.
      const last =
        through === undefined || isBrief || schedule.kind === "once"
          ? null
          : lastRun(schedule, through);
      const decided = last !== null && nextRun(checkIn.schedule, last - 1) === last;
      if (skipAt !== undefined) fields.skipAt = null;
      if (decided) fields.skipThrough = through;
      else {
        if (checkIn.skipThrough !== undefined) fields.skipThrough = null;
        if (checkIn.movedThrough !== undefined) fields.movedThrough = null;
      }
      const upcomingOnce = schedule.kind === "once" && schedule.at > command.at;
      if (checkIn.enabled || upcomingOnce) {
        // A new schedule drops the skip but still shares this routine's fire receipts.
        const next = state.nextCheckInRun({ id: checkIn.id, schedule }, command.at);
        if (next === null)
          return {
            refused: upcomingOnce ? RAN_OR_SKIPPED : PASSED,
          };
        if (checkIn.enabled) fields.nextRunAt = next;
      }
    }
    if (fieldsGiven.schedule !== undefined) {
      // A routine the bot made keeps its ten-minute minimum even when a person changes the time.
      if (checkIn.madeBy === "bot") {
        const next = nextRun(fieldsGiven.schedule, command.at);
        const last = state.lastPlannedRun(checkIn.id);
        const gap = shortestGap(fieldsGiven.schedule);
        if (
          (gap !== undefined && gap < BOT_MIN_EVERY_MS) ||
          (next !== null && last && isTooSoonAfter(next, last.firedAt))
        ) {
          return {
            refused: `A bot made this routine. Leave at least ${BOT_MIN_EVERY_MS / 60_000} minutes between scheduled runs.`,
          };
        }
      }
      // A bot's own change of it says whose it is instead (`checkin.bot.change`).
      fields.askedFor = true;
    }
    // Saved from a proposal's card: its receipt, of the routine as this write leaves it.
    const after = { ...checkIn, schedule };
    const receipt = proposalReceipt(state, command, "changed", after);
    if (receipt !== undefined && "refused" in receipt) return receipt;
    const words = reworded(checkIn, given as Payload);
    const event = changed(checkIn, fields);
    if (files !== undefined) event.payload.files = files.files;
    if (words.length > 0) {
      const rest = !(words.includes("name") && words.includes("text"));
      const named = words.join() === "name";
      event.payload.speaker = { ...SENDER, ...(rest && { rest }), ...(named && { named }) };
    }
    return {
      events: [event, ...(receipt ? [receipt.event] : []), ...(files?.drops ?? [])],
      effects: [],
    };
  },

  /**
   * The engine's, before Run now: the files of the routine whose bytes it found gone. Run now is
   * refused with their names, and no time it comes due says them again.
   */
  "checkin.lost"(state, command) {
    const checkIn = checkInOf(state, command);
    const lost = foundLost(checkIn, command.payload.lost).map((file) => file.id);
    if (checkIn === undefined || lost.length === 0) return NOTHING;
    const event = changed(checkIn, {});
    return { events: [{ ...event, payload: { ...event.payload, lost } }], effects: [] };
  },

  "checkin.confirmTeam"(state, command, newId) {
    const routine = checkInOf(state, command);
    if (!routine) return GONE;
    const review = teamConfirmation(state, routine, command.from, command.at);
    if (!review || command.payload.proof !== review.proof)
      return { refused: "The team or its chat changed. Check the team again." };
    const event = changed(routine, {
      // Only the engine's hold interrupted a schedule that was on.
      ...(!routine.unconfirmedTeam && {
        enabled: true,
        pausedReason: null,
        teamHold: null,
        nextRunAt: review.next,
      }),
      changeId: newId(),
    });
    event.payload.teamConfirmed = true;
    if (!routine.unconfirmedTeam) return { events: [event], effects: [] };
    // A personal pause never reached the due-time hold that ends waiting runs.
    // Binding the destination must not release work queued before the update.
    const { events, effects } = endWaitingRuns(state, command, routine.id, TEAM_UNCONFIRMED, newId);
    return { events: [...events, event], effects };
  },

  /**
   * `ifChange`, optional: an Undo of a pause, which does nothing once that pause is superseded.
   * The id this change makes is the receipt's `made`, for an Undo of it.
   */
  "checkin.enable"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return GONE;
    if (superseded(state, checkIn.id, command)) return NOTHING;
    const why = teamTargetRefusal(state, checkIn, command.at);
    if (why) return { refused: why };
    if (checkIn.enabled) return NOTHING;
    if (!ready(state, checkIn.botId)) return { refused: notReady(state, checkIn.botId) };
    if (!isOffered(state.bot(checkIn.botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    const { schedule } = checkIn;
    if (schedule.kind === "once" && state.ranAt(checkIn.id, schedule.at)) {
      return { refused: RAN_OR_SKIPPED };
    }
    const next = state.nextCheckInRun(checkIn, command.at);
    if (next === null) return { refused: PASSED };
    const fields = {
      enabled: true,
      pausedReason: null,
      nextRunAt: next,
      changeId: newId(),
      ...(checkIn.pausedReason === "team" && { teamHold: null }),
    };
    return { events: [changed(checkIn, fields)], effects: [] };
  },

  /**
   * `pausedReason`, optional: `imported` puts back a routine that came over with its bot, turned on
   * and then put back by Undo, as it was; any other value, or none, is the person's pause.
   * `ifChange`, optional: an Undo of a resume, which does nothing once that resume is superseded.
   * The id this change makes is the receipt's `made`, for an Undo of it.
   */
  "checkin.disable"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return GONE;
    if (!canPause(checkIn) || superseded(state, checkIn.id, command)) return NOTHING;
    if (!checkIn.enabled) {
      // Keep the team hold but revoke the helper deletion's right to resume this routine.
      return { events: [changed(checkIn, { changeId: newId() })], effects: [] };
    }
    const reason = command.payload.pausedReason === "imported" ? "imported" : "person";
    const fields = { enabled: false, pausedReason: reason, nextRunAt: null, changeId: newId() };
    return { events: [changed(checkIn, fields)], effects: [] };
  },

  "checkin.skip"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return GONE;
    const { ifChange, slot, skip = true } = command.payload;
    // A run can move the time without an edit. Undo can bring the same time back.
    if (
      ifChange !== (checkIn.changeId ?? null) ||
      slot !== (skip ? checkIn.nextRunAt : checkIn.skipAt)
    )
      return CHANGED;
    if (
      typeof skip !== "boolean" ||
      typeof slot !== "number" ||
      slot <= command.at ||
      (skip && !checkIn.enabled) ||
      checkIn.schedule.kind === "once" ||
      checkIn.purpose === "brief"
    )
      return { refused: "Choose an upcoming time of an active repeating routine." };
    if (!isOffered(state.bot(checkIn.botId)?.agent)) return { refused: NOT_OFFERED_LINE };
    if (!skip) {
      // A pause leaves no time to move back, and a clock change can leave an earlier run due.
      // Undo changes the revision, but leaves a helper's removal free to resume the routine.
      const mark = helperRemovalMark(checkIn);
      const changeId = (mark ?? "") + newId();
      const fields: Payload = { skipAt: null, changeId };
      if (checkIn.nextRunAt !== null && slot < checkIn.nextRunAt) fields.nextRunAt = slot;
      return { events: [changed(checkIn, fields)], effects: [], ...(mark && { made: [changeId] }) };
    }
    if (checkIn.skipAt !== undefined && checkIn.skipAt > command.at)
      return { refused: "This routine already has a run set to skip." };
    const nextRunAt = state.nextCheckInRun(checkIn, slot);
    if (nextRunAt === null) return { refused: "There is no later run." };
    const fields: Payload = { skipAt: slot, nextRunAt, changeId: newId() };
    if (checkIn.skipAt !== undefined) fields.skipThrough = skippedThrough(checkIn);
    return { events: [changed(checkIn, fields)], effects: [] };
  },

  /** Its person wants it on as it is: its unread runs are counted anew (`unread.ts`). */
  "checkin.keep"(state, command) {
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return GONE;
    return { events: [{ kind: "checkin.kept", payload: { checkInId: checkIn.id } }], effects: [] };
  },

  /** Kept for an hour to be put back. The id this delete makes is the receipt's `made`. */
  "checkin.remove"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    if (checkIn === undefined) return command.payload.ifChange === undefined ? GONE : CHANGED;
    if (superseded(state, checkIn.id, command)) return CHANGED;
    // An imported one keeps its source, so the next import leaves it out.
    const source = checkIn.sourceId === null ? {} : { sourceId: checkIn.sourceId };
    const changeId = newId();
    return {
      events: [
        { kind: "checkin.removed", payload: { checkInId: checkIn.id, changeId, ...source } },
      ],
      effects: [],
    };
  },

  /**
   * Puts back a routine the person deleted within the hour, with its runs, as it was. One that was
   * on runs next from now: what fell due while it was deleted is not run. One whose bot is removed
   * comes back stopped, as that bot's others are, and starts again with them when the bot is back;
   * one its bot's removal paused, whose bot came back meanwhile, starts again.
   * One the bot scheduled is refused while the bot already holds as many as it may. `ifChange`,
   * optional: the delete it undoes, which does nothing once superseded (put back and deleted
   * again). The id this put-back makes is the receipt's `made`.
   */
  "checkin.restore"(state, command, newId) {
    const id = text(command.payload, "checkInId");
    const checkIn = id === undefined ? undefined : state.removedCheckIn(id);
    const removedAt = id === undefined ? undefined : state.removedAt(id);
    if (checkIn === undefined || removedAt === undefined) return NOT_KEPT;
    // Past its hour it can't be put back, whether or not the scheduler has purged it yet.
    if (command.at >= removedAt + REMOVED_KEEP_MS) return NOT_KEPT;
    if (superseded(state, checkIn.id, command)) return NOTHING;
    const inTheWay = restoreBlocked(state, checkIn);
    if (inTheWay.full) {
      const name = state.bot(checkIn.botId)?.name ?? "This bot";
      return {
        refused: `${name} has already set up ${MAX_BOT_CHECKINS} routines, the most it can.`,
      };
    }
    if (inTheWay.brief !== undefined) return { refused: CHAT_HAS_BRIEF };
    const botRemoved = state.bot(checkIn.botId)?.status === "removed";
    // One its bot's removal paused, whose bot came back while it was deleted, starts again as the
    // bot's others did then.
    const resumes = checkIn.pausedReason === "bot-removed" && !botRemoved;
    const on = checkIn.enabled || resumes;
    const why = on && !botRemoved && teamTargetRefusal(state, checkIn, command.at);
    if (why) return { refused: why };
    const next = on && !botRemoved ? state.nextCheckInRun(checkIn, command.at) : null;
    const fields: Payload = !on
      ? {}
      : botRemoved
        ? { enabled: false, pausedReason: "bot-removed", nextRunAt: null }
        : resumes
          ? next === null
            ? {}
            : { enabled: true, pausedReason: null, nextRunAt: next }
          : next === null
            ? { enabled: false, nextRunAt: null }
            : { nextRunAt: next };
    fields.changeId = newId();
    const source = checkIn.sourceId === null ? {} : { sourceId: checkIn.sourceId };
    return {
      events: [{ kind: "checkin.restored", payload: { checkInId: checkIn.id, fields, ...source } }],
      effects: [],
    };
  },

  /** The scheduler's: a routine deleted more than an hour before goes for good, with its runs. */
  "checkin.purge"(state, command) {
    const id = text(command.payload, "checkInId");
    if (id === undefined || state.removedCheckIn(id) === undefined) return NOTHING;
    return { events: [{ kind: "checkin.purged", payload: { checkInId: id } }], effects: [] };
  },

  /** Runs it now, once, and leaves its schedule where it was. */
  "checkin.run"(state, command, newId) {
    return runNow(state, command, newId, false);
  },

  /** Run now of what the person was shown (`checkin.get` with `review`), checked in this write. */
  "checkin.run.reviewed"(state, command, newId) {
    return runNow(state, command, newId, true);
  },

  /**
   * The scheduler's: a run that is due, with `away`, the name of its bot's machine when that isn't
   * connected, or when `two` computers have connected on its join, `ends`, the last run's turn
   * when that only waits for an answer, and `lost`, its files whose bytes were found gone. `slept` is
   * when the computer last slept, and `began` when it and the engine started, which tell why a run
   * was missed. Its command id is made from the
   * check-in and the slot, so the same run is decided once; a slot the schedule has moved past does
   * nothing.
   */
  "checkin.fire"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    const due = command.payload.slot;
    if (checkIn === undefined || !checkIn.enabled || typeof due !== "number") return NOTHING;
    if (checkIn.nextRunAt !== due) return NOTHING;
    // A `once` fires at its own time and no other.
    const { schedule } = checkIn;
    if (schedule.kind === "once" && due !== schedule.at) return NOTHING;
    // Use the time we can send for the record, limits and next run. A file check begun
    // within the grace period keeps that run if there is no current one to send.
    const slotAt = (at: number) =>
      slotToFire(schedule, due, at, (after) => state.nextCheckInRun(checkIn, after));
    const { scanAt } = command.payload;
    const slot =
      slotAt(command.at) ??
      (isTime(scanAt) && scanAt >= due && scanAt < command.at ? slotAt(scanAt) : null);
    // Decide the slot once, before anything can create a replacement chat, end a question
    // or add a line there. No turn or task was started by this attempt. What an earlier run left
    // waiting ends with it, so nothing of it starts once the team is kept or put back.
    const hold = teamHold(state, checkIn, command.at);
    if (hold) {
      const run: Omit<CheckInRun, "firedAt"> = {
        id: newId(),
        checkInId: checkIn.id,
        slot: slot ?? due,
        taskId: null,
        turnId: null,
        status: "failed",
        reason: hold.reason,
      };
      const fields = {
        enabled: false,
        nextRunAt: null,
        pausedReason: null,
        teamHold: hold.pause,
        changeId: newId(),
      };
      const payload = { checkInId: checkIn.id, run, fields };
      const { events, effects } = endWaitingRuns(state, command, checkIn.id, hold.reason, newId);
      return { events: [...events, { kind: "checkin.ran", payload }], effects };
    }
    // One a bot made fires no sooner than the bot's minimum after its last fire, whatever its
    // schedule or a change of the clock says. A person's Run now is none of the bot's.
    const last = checkIn.madeBy === "bot" ? state.lastPlannedRun(checkIn.id) : undefined;
    const tooSoon = last !== undefined && isTooSoonAfter(command.at, last.firedAt);
    // A file of it is gone and that was said: its times pass until the person chooses it again.
    if (checkIn.files?.some((file) => file.lost)) {
      const next = afterFiring(state, checkIn, command.at);
      const passed = next === null ? { nextRunAt: null, enabled: false } : { nextRunAt: next };
      return { events: [changed(checkIn, passed)], effects: [] };
    }
    const lost = foundLost(checkIn, command.payload.lost);
    const machine = text(command.payload, "away");
    const away =
      machine &&
      (command.payload.two === true
        ? `Two computers had connected as ${machine}.`
        : `${machine} wasn't connected.`);
    // What a person runs by hand (`checkin.run`) is never held to the daily limit. With both
    // reached, the week's is said: it holds longer, and a one-time routine's line is there.
    const week = routinePastWeek(state, checkIn, command.at, newId);
    const daily = week ? undefined : routinePastLimit(state, checkIn, command.at, newId);
    const pastLimit = week ? { ...week, week: true } : daily && { ...daily, week: false };
    // A one-time routine has no next time: its run fails out loud, where a skip could go unseen.
    const plan = schedule.kind === "once" ? undefined : planOut(state, checkIn, command.at);
    const out = plan && { plan, at: command.at };
    const ends = text(command.payload, "ends");
    const slots =
      schedule.kind === "cron" && slot !== due
        ? missedSlots(schedule, due, slot, command.at, checkIn.lastRunAt, (after) =>
            state.nextCheckInRun(checkIn, after),
          )
        : [];
    const missed = slots.map((each) => ({ slot: each, ...whyMissed(command.payload, each) }));
    return run(
      ...([state, checkIn, slot, due, newId, command.at, tooSoon] as const),
      ...([away, pastLimit, out, ends, missed, lost] as const),
    );
  },

  /**
   * In a copied record (`copied.ts`): the run that came due at `slot` before its bots worked here is
   * missed, whatever its schedule, as the engine it was copied from may have run it. One line says it
   * for all such runs in a row.
   */
  "checkin.passed"(state, command, newId) {
    const checkIn = checkInOf(state, command);
    const slot = command.payload.slot;
    if (checkIn === undefined || !checkIn.enabled || typeof slot !== "number") return NOTHING;
    if (checkIn.nextRunAt !== slot) return NOTHING;
    const missed = checkIn.lastStatus === "skipped-missed" ? [] : [{ slot }];
    return run(
      ...([state, checkIn, null, slot, newId, command.at, false] as const),
      ...([undefined, undefined, undefined, undefined, missed] as const),
    );
  },

  /**
   * The scheduler's, when a slot it fires was already decided: the schedule moves past that slot
   * without a run, so one slot that comes back can never hold a check-in still.
   */
  "checkin.advance"(state, command) {
    const checkIn = checkInOf(state, command);
    const slot = command.payload.slot;
    if (checkIn === undefined || !checkIn.enabled || typeof slot !== "number") return NOTHING;
    if (checkIn.nextRunAt !== slot) return NOTHING;
    const next = afterFiring(state, checkIn, Math.max(slot, command.at));
    const fields = next === null ? { nextRunAt: null, enabled: false } : { nextRunAt: next };
    return { events: [changed(checkIn, fields)], effects: [] };
  },
};
