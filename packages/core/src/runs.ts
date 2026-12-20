// The run engine: turns a task's live `chat` and `agent` events, the user's own
// sends and stops, and its `chat.history` into runs and steps the interface can
// draw. Run states and transitions follow the table in
// docs/research/grok-bot-flows.md §5.6. Every function here is pure apart from
// the raw table, which keeps the exact gateway payloads off the state snapshots.

import type {
  ApprovalAccess,
  ApprovalCard,
  ApprovalKind,
  ApprovalSourceAccess,
  SentRequest,
  SettlingRecord,
} from "./approvals.ts";
import { projectArgs, projectDetails } from "./actions.ts";
import {
  asRecord,
  interSessionStart,
  liveTextFromChatMessage,
  RUN_FAILED_BEFORE_REPLY,
  storedTerminalError,
  type RawRecord,
} from "./mapping.ts";
import { filePathsOf } from "./file-paths.ts";
import { neverRan, notRunCause, startSeen } from "./not-run.ts";
import { steersInto } from "./no-reply.ts";
import type { Transcript, TranscriptItem } from "./types.ts";
import { capId, digestOf, extendDigest, jsonLength, sameDigest, type Digest } from "./bounds.ts";
import {
  MAX_CLOSED_CARDS_PER_RUN,
  MAX_ID_CHARS,
  MAX_INLINE_RAW_CHARS,
  MAX_PENDING_QUESTIONS_PER_TASK,
  MAX_PREAMBLES_PER_RUN,
  MAX_TEXT_TAIL,
  MAX_QUESTION_OPTIONS,
  MAX_RUN_LIST,
  MAX_SETTLING_RECORDS,
  MAX_SETTLED_APPROVAL_COUNT,
  MAX_SETTLED_QUESTION_COUNT,
  MAX_QUEUE_ALIAS_COUNT,
  MAX_STEER_ALIAS_COUNT,
  MAX_STEERS_PER_RUN,
  MAX_STEPS_PER_TASK,
  MAX_STOPPED_NAMED,
} from "./state-bounds.ts";

/** A tool row shows at most this many characters of the title of the record its call acted on. */
export const ENGINE_ROW_TITLE_CHARS = 60;

/** A half of a surrogate pair standing alone: no character, and escaped long in JSON. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A record's title as a tool row shows it: one line, its control characters and runs of spaces
 * as one space, cut to `ENGINE_ROW_TITLE_CHARS` with an ellipsis; null for none. Taking it again
 * leaves it as it is, and its JSON is at most twice its length and its quotes.
 */
export function engineRowTitle(value: string): string | null {
  const text = value.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (text === "") return null;
  const cut =
    text.length > ENGINE_ROW_TITLE_CHARS
      ? `${text.slice(0, ENGINE_ROW_TITLE_CHARS - 1).trimEnd()}…`
      : text;
  return cut.replace(LONE_SURROGATE, "\uFFFD");
}

export type RunState =
  | "queued"
  | "running"
  | "waiting"
  | "stopping"
  | "completed"
  | "stopped"
  | "failed"
  | "cancelled";

export const TERMINAL_RUN_STATES: readonly RunState[] = [
  "completed",
  "stopped",
  "failed",
  "cancelled",
];

export function isTerminal(state: RunState): boolean {
  return TERMINAL_RUN_STATES.includes(state);
}

/** A run that is doing or about to do work: running, waiting or stopping. */
export function isActive(state: RunState): boolean {
  return state === "running" || state === "waiting" || state === "stopping";
}

/**
 * A card that blocks the run: an approval the run waits on (`agent` lifecycle
 * `waiting-approval`) or a question from `ask_user` (`question.requested`).
 * Secure Form and Computer cards are not in the capability map.
 */
/**
 * Ids starting `lifecycle:` stand for an approval known only from the run's
 * `waiting-approval` phase; they give way to the approval record once it is seen.
 */
export type PendingCard = { id: string; kind: "approval" | "question"; since: number | null };

export type CardCloseReason =
  /** The gateway reported the approval resolved. */
  | "resolved"
  /** The question was answered. */
  | "answered"
  /** The question was dismissed; the bot carries on without an answer. */
  | "dismissed"
  /** The question timed out; the bot carries on without an answer. */
  | "expired"
  /** Resolved while this client was not watching. */
  | "closed"
  /** "Closed: the run ended". */
  | "run-ended"
  /** "Closed: the run failed". */
  | "run-failed"
  /** "Cancelled": the user pressed Stop. */
  | "cancelled";

export type ClosedCard = PendingCard & {
  reason: CardCloseReason;
  /** When the person answered it, where the engine recorded that. */
  answeredAt?: number;
};

export type StepKind = "tool" | "reasoning";
/**
 * `waiting` is a tool step held by its own pending approval; the approval is not a second step.
 * `unknown` is a tool step whose run ended before its result arrived here: nothing established
 * how it ended (it may have succeeded, failed or never returned), and history's finished copy
 * replaces it.
 */
export type StepStatus = "running" | "waiting" | "done" | "failed" | "unknown";

/** A step that has not finished. */
export function isOpenStep(step: Step): boolean {
  return step.status === "running" || step.status === "waiting";
}

/** Display text, capped so long output never bloats every state snapshot. */
export type StepText = {
  text: string;
  totalChars: number;
  /**
   * When the text is longer than this app keeps: its last characters, where a
   * tool writes its notices ("[Read output capped …]"), and its line count,
   * read from the whole text as it arrived.
   */
  tail?: string;
  lines?: number;
};

/**
 * Exactly what the gateway sent for a step. Live tool steps keep the `tool`
 * event's `data` at start and at result; steps rebuilt from history keep the
 * transcript's `toolCall` block and `toolResult` row. Reasoning keeps the last
 * `thinking` event, or the transcript's `thinking` block.
 */
export type StepRaw = {
  source: "live" | "history";
  runId: string;
  call: unknown;
  result: unknown;
};

export type Step = {
  /**
   * A tool step is `tool:<toolCallId>`, the gateway's own id. A reasoning
   * step's id is derived from its place in its run, never from its text
   * (`reasoningStepId`): the run, the nearest tool call before it in the run
   * (or the run's start), and how many reasoning blocks came since that
   * anchor. Live and history compute the same function.
   *
   * Promised: unique within a task. On a resync of the same history window a
   * reasoning card keeps its id whenever the reasoning blocks before it since
   * its anchor are the same in number; a card the live stream showed as one,
   * that history holds as several blocks, keeps its id for the first of them.
   * Not promised: when history shows a reasoning block, since the same anchor,
   * that the live stream never showed on its own, the cards after it there
   * shift by one; nothing across a reopening or a different history window.
   */
  id: string;
  kind: StepKind;
  /** Short title derived from the tool name, the same live and from history. */
  title: string;
  /** The gateway's own English title for the call (`item` events' `title`), as sent; live only. */
  gatewayTitle?: string;
  /** The tool name exactly as the gateway sent it, for example `sessions_send` or `coder__send_message`. */
  toolName: string | null;
  toolCallId: string | null;
  status: StepStatus;
  startedAt: number | null;
  endedAt: number | null;
  /** Pretty-printed arguments, capped. The exact arguments are in `raw.call`. */
  argsText: StepText | null;
  /** Output while the step runs (tool partial results, command output, reasoning text). */
  output: StepText | null;
  /** The final result text. */
  result: StepText | null;
  error: string | null;
  /** The pending or last approval this tool call waited on. */
  approvalId: string | null;
  /** The tool's own failure kind, for example `overall-timeout` for an exec that ran out of time. */
  failureKind: string | null;
  /**
   * The gateway cut this step's text: a history row it came from says so
   * (`__openclaw.truncated`, for tool calls, results and reasoning alike), or
   * its live result did (`details.truncated`). Its whole text is then not
   * known here; `readStepRaw` asks for more and says if it is still cut.
   */
  truncated: boolean;
  /** The gateway marked the result `replaceable`: a later `replace` frame may correct it. */
  replaceable: boolean;
  /**
   * How many times the gateway explicitly corrected this step's finished
   * result (a `replace` frame, or the transcript's canonical copy of a
   * replaceable result). Views that keep state across renders start again
   * from the facts when it changes.
   */
  correction: number;
  /**
   * For a reasoning segment: the length and digest of its whole text, live or
   * persisted, however much of it is displayed. Whether a later cumulative
   * frame continues the segment is decided against this, never against the
   * displayed text. Null for tool steps.
   */
  continuation: Digest | null;
  /** Paths of fields cut to their bound (`bounds.ts`); the transcript or `readStepRaw` holds them whole. */
  cut?: string[];
  /**
   * On the engine, a `message_bot` call that started a task of another bot: that bot and that task,
   * which draw the call as its Messaged card (`selectMessageCards`), and that task's first turn, the
   * recipient's run, when the engine named it. `raw` stays the engine's record.
   */
  messaged?: {
    botId: string;
    taskId: string;
    turnId?: string;
    unavailable?: "archived" | "gone" | "unlisted";
    /**
     * The other bot's reply came back to this task: a message here names that task as the one it
     * came from (the record's `fromTask`), and the reply is its own "Message from" line; or the
     * call waited and was given it (`answered`).
     */
    replied?: true;
    /**
     * The call waited and was given the other bot's reply, which is the step's `result`. The words
     * the call asked are its `argsText`, on every such step whose record kept them.
     */
    answered?: true;
  };
  /**
   * On the engine, a `message_bot` call that has started no task: running (its record names it
   * only once it returns), or refused, so nothing reached the bot. The bot as the call named it,
   * and that bot's id when it is a listed bot; the words it asked are the step's `argsText`.
   */
  asking?: { to: string; botId?: string };
  /**
   * On the engine, a `start_task` call that started a task of the bot's own: that task, which
   * draws the call as its "Started a task" card (`selectStartedTasks`).
   */
  startedTask?: string;
  /**
   * On the engine, a call its own tool handler took, as its record says (`WorkItem.engineTool`):
   * that tool's name, such as `read_task`. Never read from the tool's name: another server's tool
   * of the same name, an imported row and a row from an engine before it kept them have none.
   */
  engineTool?: string;
  /**
   * With `engineTool`: the title of the record the call acted on, as a row shows it
   * (`engineRowTitle`): one line, at most `ENGINE_ROW_TITLE_CHARS` long.
   */
  engineTitle?: string;
  /**
   * With `engineTool`: the call found its item already there and made nothing (`remember`), so the
   * row offers nothing to undo it.
   */
  existed?: true;
  /**
   * The raw call and result as known so far, inline when its JSON form is at
   * most `RAW_INLINE_LIMIT` characters (set at the tool's start and again when
   * it finishes). Otherwise null; read it with the client's `stepRaw` (bridge
   * command `readStepRaw`).
   */
  raw: StepRaw | null;
  /** Length of the raw JSON, known once the step has finished. */
  rawSize: number | null;
  /**
   * What the reading of an action (`actions.ts`) needs of the call's
   * arguments: `projectArgs`, at most `MAX_ACTION_FACTS_CHARS`. Absent for
   * reasoning, or when the arguments were not an object.
   */
  args?: Record<string, unknown> | null;
  /**
   * What the reading needs of the result's `details` (`projectDetails`), at
   * most `MAX_ACTION_FACTS_CHARS`. Absent until a result carries details;
   * history keeps them for some tools only.
   */
  details?: Record<string, unknown> | null;
  /** The gateway marked the call as a shell command (`commandBearing` on its item or result). */
  commandBearing?: boolean;
  /**
   * The step's times are its history rows' timestamps (when the message and
   * the result were written), not the call's own start and end, which only
   * the live events report: no duration is read from them.
   */
  rowTimes?: boolean;
  /** Tool steps dropped to keep the run within its bounds directly before this one. */
  omittedBefore?: number;
  /** The gateway cut this step's result text when it stored it (history's `__openclaw.truncated`). */
  resultCut?: boolean;
  /**
   * For a file tool's call (`read`, `write`, `edit`, `apply_patch`): the paths
   * its arguments name, as the gateway's file list reads them, and what its
   * result's details said. Absent for every other step.
   */
  files?: StepFiles;
};

/**
 * The files one file-tool call names. `changed` and `created` are the result's
 * `details.changed` and `details.created` as sent; null until a result says.
 */
export type StepFiles = { paths: string[]; changed: boolean | null; created: boolean | null };

function stepFiles(name: string | null, args: unknown): StepFiles | undefined {
  const paths = filePathsOf(name, args);
  return paths.length > 0 ? { paths, changed: null, created: null } : undefined;
}

/** A finished file step with what its result's details said. */
function settleFiles(step: Step, details: RawRecord | null, isError: boolean): Step {
  if (!step.files) return step;
  const flag = (value: unknown) => (typeof value === "boolean" ? value : null);
  return {
    ...step,
    files: {
      ...step.files,
      changed: isError ? false : flag(details?.changed),
      created: isError ? false : flag(details?.created),
    },
  };
}

/**
 * How a run failed. `kind` is the gateway's own classification where it sends
 * one (`chat` `errorKind`, for example `timeout`), never parsed from the text.
 */
/** Tool calls in a row that time out before this client stops the run (F-101). */
export const TIMEOUTS_IN_A_ROW = 3;

/** Whether a finished tool step ran out of time, as its own result says. */
export function timedOut(step: Step): boolean {
  if (step.kind !== "tool" || step.status === "running") return false;
  const details = step.details as Record<string, unknown> | null | undefined;
  return (
    details?.timedOut === true ||
    (typeof step.failureKind === "string" && /timeout/i.test(step.failureKind))
  );
}

/**
 * How many of a run's latest finished tool calls in a row timed out: counted back from the
 * last one to finish, up to a call that finished in time (F-101). A call still running or
 * waiting for its approval has not finished, so it neither counts nor breaks the count.
 */
export function timeoutsInARow(run: Run): number {
  const finished = run.steps
    .filter((step) => step.kind === "tool" && !isOpenStep(step))
    .sort((a, b) => (a.endedAt ?? a.startedAt ?? 0) - (b.endedAt ?? b.startedAt ?? 0));
  let count = 0;
  for (let i = finished.length - 1; i >= 0 && timedOut(finished[i]!); i -= 1) count += 1;
  return count;
}

/** The run is being stopped as the gateway's follow-up to a Stop of this client's (#645). */
export function markStoppedAsFollowUp(activity: TaskActivity, runId: string): TaskActivity {
  return updateRun(activity, runId, (run) => ({ ...run, stoppedAsFollowUp: true }));
}

/**
 * That stop was refused or given up: the turn goes on as it was, with nothing said about it. It
 * was this client's own doing, never the person's Stop, so no error is shown for it (#645).
 */
export function unmarkStoppedAsFollowUp(activity: TaskActivity, runId: string): TaskActivity {
  // Only a run still marked: one rebuilt since (the task closed and opened again) may be stopping
  // for the person's own Stop, which a late answer to this client's abort must not undo.
  if (!findRun(activity, runId)?.stoppedAsFollowUp) return activity;
  return updateRun(revertStop(activity, runId, ""), runId, ({ stoppedAsFollowUp: _, ...run }) => ({
    ...run,
    stopError: null,
  }));
}

/** The run is being stopped because its tool calls kept timing out. */
export function markStoppedForTimeouts(
  activity: TaskActivity,
  runId: string,
  count: number,
): TaskActivity {
  return updateRun(activity, runId, (run) => ({ ...run, stoppedForTimeouts: count }));
}

/** The run passed the "Turn time limit" of that many minutes, and is being stopped (F-100). */
export function markTurnLimit(
  activity: TaskActivity,
  runId: string,
  minutes: number,
): TaskActivity {
  return updateRun(activity, runId, (run) => ({ ...run, turnLimit: minutes }));
}

/**
 * On the engine, what a person's Stop of a run did to a run its `message_bot` call started, as the
 * engine's record keeps it. Only `stopped` is a confirmed stop.
 */
export type HandoffStop =
  | "pending"
  | "cancelled"
  | "finished"
  | "refused"
  | "uncertain"
  | "stopped";

/**
 * What this client's Stop of a run did to what the run started, each as the gateway said. The
 * recipients come from the run's own record (its `sessions_send` results), however the stop's
 * end reached this client. Processes are not here: the gateway's process list does not say which
 * run started a process, so none is stopped with a run.
 */
export type StoppedWith = {
  /** Helper runs the gateway aborted with it (`chat.abort` `runIds` other than the run's own). */
  helpers: number;
  /** The session keys of other bots' runs this run's messages started, aborted with it. */
  bots: string[];
  /** Session keys of messages to other bots whose run could not be stopped or named. */
  uncertain: string[];
  /** Session keys of recipients' runs whose stop the gateway refused. */
  refused: string[];
  /** Session keys of recipients' runs whose stop got no answer: they may still be going. */
  unanswered: string[];
  /**
   * Session keys whose recipient's stopped run then made the gateway start a turn of its own in
   * this task (its note that the delivery failed), which this client stopped as well (#645).
   */
  followUps: string[];
  /** Names not kept past `MAX_STOPPED_NAMED` of a kind; every one of them was still asked. */
  omitted: number;
  /** The recipients have been asked to stop (once per run). */
  recipientsAsked: boolean;
};

/** A stop's record before anything is known of what it ended: a new one each time. */
const noCompanions = (): StoppedWith => ({
  helpers: 0,
  bots: [],
  uncertain: [],
  refused: [],
  unanswered: [],
  followUps: [],
  omitted: 0,
  recipientsAsked: false,
});

/** Record what a Stop also ended, or could not end. */
export function noteStoppedWith(
  activity: TaskActivity,
  runId: string,
  change: (current: StoppedWith) => StoppedWith,
): TaskActivity {
  return updateRun(activity, runId, (run) => {
    const next = change(run.stoppedWith ?? noCompanions());
    let omitted = next.omitted;
    const keep = (list: string[]) => {
      omitted += Math.max(0, list.length - MAX_STOPPED_NAMED);
      return list.slice(0, MAX_STOPPED_NAMED);
    };
    return {
      ...run,
      stoppedWith: {
        helpers: next.helpers,
        bots: keep(next.bots),
        uncertain: keep(next.uncertain),
        refused: keep(next.refused),
        unanswered: keep(next.unanswered),
        followUps: keep(next.followUps),
        omitted,
        recipientsAsked: next.recipientsAsked,
      },
    };
  });
}

/**
 * A `/stop` typed in this task stopped these runs: each counts as stopped by this client, so what
 * it started is stopped too, as after Stop.
 */
export function markStopAsked(activity: TaskActivity, runIds: string[], now: number): TaskActivity {
  let next = activity;
  for (const runId of runIds) {
    next = updateRun(requestStop(next, runId, now), runId, (run) =>
      run.state === "stopped" && run.stopRequestedAt === null
        ? { ...run, stopRequestedAt: now }
        : run,
    );
  }
  return next;
}

export type RunError = {
  message: string;
  kind: string | null;
  /**
   * What the gateway sent that said the run failed, named, and its JSON length: the content
   * itself is never in the state. It is kept beside the step payloads (`RawTable`, under
   * `runErrorRawId`) and read with `readRunRaw` when Raw is opened (F-301). Absent when nothing
   * the gateway sent established the failure here (one of this client's own, or one read from
   * history).
   */
  raw?: RunErrorRaw;
  /**
   * The gateway failed the run's message before any run of it started: its history keeps a
   * "run-failed-before-reply" row for it (`not-run.ts`).
   */
  beforeReply?: true;
  /**
   * The gateway marked the end as one not to show (`suppressErrorNotice`, OpenClaw 2026.11.10),
   * as it does for a turn no person asked for that ended with no answer (#680). Such a run fails
   * only when its history says it answered nothing (`Run.quietEnd`).
   */
  quiet?: true;
  /**
   * Why the provider refused it, as the gateway classified the failure (`errorDetail`
   * `failoverReason`, OpenClaw 2026.10.6 and 2026.11.10): only on the live end, which carries it.
   */
  reason?: FailureReason;
  /** On the engine, a run its subscription's usage limit stopped: when that limit resets. */
  resetsAt?: number;
  /**
   * On the engine, the subscription the run ran on, by the engine's id for it (an account's
   * `subscription`), as the record kept it when the run began. Not there when it isn't known.
   */
  subscription?: string;
  /**
   * On the engine, for an `auth-required` run: the model choice the agent said needs signing in.
   * It is about that choice alone; no subscription is signed out by it. For a `model-refused` run:
   * the model the run asked its agent for, by the agent's id for it.
   */
  choice?: string;
  /** On the engine, for a `model-refused` or `busy` run: its program's own words, when it gave any. */
  detail?: string;
};

/** Why a provider refused a run, in the gateway's own classification (`failoverReason`). */
export type FailureReason = "auth" | "billing" | "rate-limit" | "timeout";

/** The gateway's failover reasons Get help names, each as one of `FailureReason`. */
const FAILOVER_REASONS: Readonly<Record<string, FailureReason>> = {
  auth: "auth",
  auth_permanent: "auth",
  billing: "billing",
  rate_limit: "rate-limit",
  overloaded: "rate-limit",
  timeout: "timeout",
};

/** A chat error's typed reason (`errorDetail.failoverReason`), or null for any other. */
export function failoverReasonOf(detail: unknown): FailureReason | null {
  const reason = asRecord(detail)?.failoverReason;
  return typeof reason === "string" && Object.hasOwn(FAILOVER_REASONS, reason)
    ? FAILOVER_REASONS[reason]!
    : null;
}

/** What a failed run's Raw holds (F-301). */
export type RunErrorRaw = {
  /** Exactly what it is: `chat-event`, `lifecycle-data` or `send-answer`. */
  holds: "chat-event" | "lifecycle-data" | "send-answer";
  /** Its JSON length. Past `MAX_RAW_ENTRY_CHARS` it was not kept. */
  chars: number;
};

/** Where a failed run's Raw is kept in the raw table: not a step id, so no step's drop takes it. */
export const runErrorRawId = (runId: string) => `run-error\u0000${runId}`;

/**
 * What the run's terminal lifecycle event said, as sent: `stopReason`, and for
 * a timeout `timeoutPhase` and whether the provider had started.
 */
export type RunEnding = {
  stopReason: string | null;
  timeoutPhase: string | null;
  providerStarted: boolean | null;
  status: string | null;
};

/** Why a restart didn't carry a run on, as the engine keeps it. */
export type RecoveryReason = "model" | "account" | "folder" | "time-limit" | "restarts";

/** What a restart did to a run on the engine (`Run.recovery`). */
export type RunRecovery = {
  /**
   * `resumed`: its message had never reached its agent; it went again and the agent took it.
   * `not-resumed`: its message had never reached its agent, and a limit kept it from going again.
   * `unknown`: its message reached its agent, or may have: what it did is not known.
   * `waiting`: it was asking a question, which stays open for an answer.
   */
  outcome: "resumed" | "not-resumed" | "unknown" | "waiting";
  /** Why it was not carried on, in the engine's order; absent for none. */
  reasons?: RecoveryReason[];
  /** An action of it had started and had no result when the engine stopped. */
  action?: true;
  /**
   * The one place in the run its note is about, by the step's id among its `steps` or the reply's
   * row: for `unknown`, where its work stood, which Review work takes the person to; for `resumed`,
   * the first reply of the attempt its agent took, before which it says so.
   */
  target?: { kind: "step" | "reply"; id: string };
};

export type Run = {
  /** The gateway's run id, or this client's idempotency key until the gateway answers. */
  id: string;
  /** True once the gateway has named this run. */
  bound: boolean;
  state: RunState;
  /** Who started it: this client, another client or the gateway, or only known from history. */
  origin: "local" | "gateway" | "history";
  /** The outgoing message that started it, while it is in the outbox. */
  messageId: string | null;
  /** Whether this device still holds the files for a retry after the message left the outbox. */
  retryFiles?: "held" | "gone";
  /** The direct address now answers as another gateway. This run's message stays here. */
  retryGatewayChanged?: true;
  /** A Computer Use change from this card belongs to the previous gateway. */
  computerUseGatewayChanged?: true;
  /** What the same gateway reported after an unconfirmed disable. */
  computerUseReadback?: "already-off" | "changed";
  /** The transcript item (the user's message) the run belongs under, once known. */
  anchorItemId: string | null;
  /**
   * `anchorItemId` is the person's message the run is known to have started from: the message
   * that started it from another task, the row the gateway keyed `<runId>:user`, or this client's
   * own sent message. Otherwise it is only where the run is drawn (the latest message before its
   * first row), which never decides what Try again sends, and never survives a history merge
   * (#686).
   */
  anchorKeyed?: true;
  /** Latest preparation phase from `chat` status or `agent` run_status events. */
  phase: string | null;
  model: string | null;
  /** Reply text streaming right now. The durable transcript owns it after the run. */
  text: string;
  /** Which projection the text comes from. The map says a run's text arrives as one or the other. */
  textSource: "chat" | "agent" | null;
  textItemId: string | null;
  /**
   * The call recorded on this exact reply (`textItemId`). The first `storedUpTo` UTF-16 units
   * of `text` match the stored message now. A later write can change them, even on completion.
   */
  textCall?: { id: string; storedUpTo: number };
  /**
   * `textItemId` is an earlier message's: the gateway started another message after it (its
   * `lifecycle` `model` event, sent at each message's start). No call of a later message places it
   * beside itself, nor does that message's preamble item take it.
   */
  textEarlier?: true;
  /**
   * Since when this connection has followed the run's `agent` stream as it came: the live start
   * of the call `call`, or the run's own `lifecycle` start (`call: null`), and how many `assistant`
   * items began since. A connection drops nothing silently (a gap closes it), so nothing came
   * between that this client did not see. Forgotten on every read that subscribes again
   * (`unfollowed`): a client that was away, or opened the task late, may have missed an item.
   */
  followed?: { call: string | null; items: number };
  /**
   * The run's text item was the first to begin after `followed`'s point: after the start of the
   * call `call`, or of the run (`call: null`). Where history holds it is then known by that call
   * (`replyRow`). Absent otherwise.
   */
  textAfter?: { call: string | null };
  /**
   * A live end of the run (`chat` final, aborted or error, `lifecycle` end or error) came, and no
   * history read asked since has landed: the rows the gateway wrote of it may not be read yet, so
   * its reply is drawn from the engine (`replyAwaited`, #912). Each such end schedules that read.
   */
  endUnread?: true;
  /** True once the gateway reported the reply complete. */
  textComplete: boolean;
  steps: Step[];
  pendingCards: PendingCard[];
  /** Cards that were pending when Stop was pressed: closed if the stop takes, restored if it fails. */
  suspendedCards: PendingCard[];
  closedCards: ClosedCard[];
  startedAt: number | null;
  /**
   * When the gateway says the run started: its lifecycle start's `startedAt`,
   * else that event's own time, or the history snapshot's. Null until the
   * gateway has reported it; `startedAt` may be this client's own time.
   */
  reportedStartAt: number | null;
  /**
   * The history snapshot's start time for a run this client followed live with none of its own.
   * Stop's follow-up goes by it (#842), but it is no evidence the run started (`startSeen`): the
   * gateway keeps a snapshot for a message it then fails before running it.
   */
  snapshotStartAt?: number;
  endedAt: number | null;
  error: RunError | null;
  /** When the user pressed Stop. */
  stopRequestedAt: number | null;
  /** "Finished before Stop took effect". */
  finishedBeforeStop: boolean;
  /** Set when the stop request itself failed and the run kept going. */
  stopError: string | null;
  /** Highest per-run `agent` event seq seen, for gap detection. */
  lastSeq: number | null;
  /** The terminal lifecycle or chat event's structured fields, when it carried any. */
  ending: RunEnding | null;
  /**
   * False when the run is known to have ended but nothing established how: a
   * rebuild from history whose rows do not say. The state is then a stand-in.
   */
  outcomeKnown: boolean;
  /** Errors of attempts the gateway retried, newest last, at most `MAX_ATTEMPT_ERRORS`. */
  attemptErrors: string[];
  /**
   * Steps dropped to keep the task within `MAX_STEPS_PER_TASK`, older
   * finished ones first, then the oldest open ones. The gateway's transcript
   * still holds them; their raw payloads are no longer kept here.
   */
  omittedSteps: number;
  /** Of `omittedSteps`, the tool steps: actions the run reported that are not kept. */
  omittedTools?: number;
  /** Tool steps dropped after the last tool step kept: the gap at the run's end. */
  omittedToolsAtEnd?: number;
  /**
   * The run's end time is its last history row's timestamp, not a time the
   * gateway's lifecycle reported: no duration is read from it.
   */
  endFromRows?: boolean;
  /**
   * History holds an assistant row of this run: the gateway ran it, whatever this client saw
   * of its events. Kept through every history merge (`not-run.ts`).
   */
  ranInHistory?: true;
  /**
   * The id `mapHistory` gives this failed run's error row: the run's last row (`stopReason:
   * "error"`), text only, whose text is the error. An item with that id is that row alone; its
   * failure card says it, so it is not drawn as a reply too (#723). Absent otherwise.
   */
  errorItemId?: string;
  /**
   * An event of the run said it started where none of its other fields keeps it: one that came
   * after the run's end (a lifecycle error saying the provider started, after the `chat` error), or
   * an attempt's error saying the provider started. Evidence that a run started is kept whatever
   * order it came in (`not-run.ts`, #686).
   */
  startSaid?: true;
  /**
   * The gateway ended the run with an end it marked not to show (`suppressErrorNotice`, OpenClaw
   * 2026.11.10): a turn no person asked for that ended with no answer. It is a quiet answer, the
   * run `completed` with nothing to show, as 2026.10.6 ends one, unless the gateway's history
   * holds a row of it that answered nothing (`unansweredInHistory`): then it is the failure the
   * gateway sent. `pending` until a history read asked after the end has looked, `settled` once
   * one found no such row (#680); `unread` while it is the failure because that read failed, until
   * a later read of the task's history looks (#767).
   */
  quietEnd?: "pending" | "settled" | "unread";
  /**
   * While `quietEnd` is `pending` or `unread`: the end as the gateway sent it, the run's error if
   * it failed.
   */
  quietError?: RunError;
  /**
   * History holds an assistant row of this run that answered nothing: no text and no tool call (a
   * turn that ended with reasoning only, or empty), or one that failed. Kept through every merge.
   */
  unansweredInHistory?: true;
  /**
   * History holds a final assistant row of this run with readable text (not empty, thinking only,
   * or an oversized placeholder). Kept through every merge, for `linkedRunOf`.
   */
  answeredInHistory?: true;
  /**
   * On the engine, the run gave the person something no message of its own holds after the last
   * message sent into it: a task it started, also one it started by messaging another bot, or a
   * question it asked. Also when where it stands against that message is not known. Absent
   * otherwise.
   */
  gaveBack?: true;
  /** On the engine, the engine stopped the run because it restarted while the run was working. */
  restarted?: true;
  /**
   * On the engine, what a restart did to the run, from the record (the turn's `recovery`), never
   * from any words. Absent for a run no restart found at work, and for one an engine from before
   * it stopped at a restart (`restarted` alone).
   */
  recovery?: RunRecovery;
  /**
   * The anchor the run's next reasoning block is numbered from: `t.<toolCallId>`
   * of the latest tool call, `c` when a history window began inside the run
   * so its start is not visible, or null for the run's start.
   */
  reasoningAnchor: string | null;
  /** Reasoning blocks since `reasoningAnchor`: the next one's number. */
  nextReasoning: number;
  /**
   * Increases each time a reconciliation with history removes, adds or
   * re-anchors any reasoning step id in this run. View state keyed by a
   * reasoning step id of this run (an open card, a selected raw view) is
   * valid only while this is unchanged; when it changes, clear it.
   */
  reasoningRevision: number;
  /**
   * Text the model wrote beside a tool call (`item` of kind `preamble`), in
   * order, newest last, at most `MAX_PREAMBLES_PER_RUN`. Absent until one arrives.
   */
  preambles?: Preamble[];
  /**
   * The person's messages the gateway took into this run as steers, by their own ids, newest
   * last, at most `MAX_STEERS_PER_RUN`: each one's bare `chat` final came while it was an alias of
   * this run (`steer: "joined"` on its outgoing message). A steer whose row history matched by its
   * sequence number, with no key, is known by that row's own id (`__openclaw.id`) instead. History
   * marks such a message (`TranscriptItem.steered`) only when a row of the run follows it; this
   * record outlives the outbox for a steer no row followed (#1244). Absent until one joins.
   */
  steers?: string[];
  /**
   * On the engine, while the run's turn runs: whether a message sent now steers it, as the engine
   * decides (`Turn.canSteer`, and no Stop asked). False, the message waits for a turn of its own.
   * Absent on a gateway's run and on a turn that is not running.
   */
  steerable?: boolean;
  /**
   * A history read asked after the run ended held every row of it (`historyCoversRun`): what
   * history shows after its messages is all the gateway wrote of it. Only then is the run said to
   * have given nothing back (`unansweredMessage`, #1244). Absent otherwise.
   */
  endReadWhole?: true;
  /**
   * The id of the request frame of the `chat.send` that started this run, as this client
   * set it: what "Copy request ID" copies and Raw shows (F-301). Absent for a run this
   * client did not start, or whose send's frame has not left.
   */
  requestId?: string;
  /**
   * What stopped with this run when this client stopped it, as the gateway reported each
   * (F-296, F-297, F-298). Absent until a Stop of this client's is confirmed.
   */
  stoppedWith?: StoppedWith;
  /**
   * On the engine, what a person's Stop of this run did to each run its `message_bot` calls
   * started, in the order they were started, read from the engine's record: each by the task it
   * started (two may be one bot's) and that task's bot. Absent when none.
   */
  handoffs?: { taskId: string; botId: string; stop: HandoffStop }[];
  /**
   * This client stopped the run because that many of its tool calls in a row timed out
   * (`TIMEOUTS_IN_A_ROW`; F-101). 0 once that stop failed (the gateway refused it): the run goes
   * on, it is not stopped for its timeouts again, and a later Stop is not put down to them.
   * Absent otherwise.
   */
  stoppedForTimeouts?: number;
  /**
   * This client stopped the run on its own because it is the turn the gateway starts in a task
   * once a recipient's run that this client stopped for a Stop in the task has ended (#645): the
   * gateway's note that the delivery failed, which may resend the stopped message. Absent
   * otherwise.
   */
  stoppedAsFollowUp?: boolean;
  /**
   * The run passed the "Turn time limit" (F-100), in minutes, and this client asked the gateway
   * to stop it, as any Stop: it is `stopping` until the gateway confirms. 0 when the limit was
   * reached but did not stop it (no one current run, no write access, or the gateway refused):
   * the limit is not asked again and no later stop is put down to it. Absent otherwise.
   */
  turnLimit?: number;
  /**
   * The gateway is retrying the model request by itself (`run_status` `retrying`): which attempt
   * of how many, and why (`rate_limit`, …). Absent once the model answers again (F-082).
   */
  retry?: { attempt: number; of: number; reason: string | null };
  /** Paths of fields cut to their bound; a cut `text` is not extended by later deltas. */
  cut?: string[];
};

/**
 * Text the model wrote in the same message as a tool call (conversation.md
 * 7.6). It is shown as the bot's bubble directly before the call it came
 * with: the first tool step to start after it, named by its call id, so
 * dropping older steps never moves it.
 */
export type Preamble = {
  /** The gateway's item id. */
  id: string;
  /**
   * The `assistant` stream's item whose text this is, as its call started: the run's text while
   * that item is the run's (`Run.textItemId`) is drawn here, not as the reply. Absent when the
   * stream had none.
   */
  item?: string;
  text: string;
  /** The item's `end` arrived: no caret. */
  ended: boolean;
  /**
   * The tool call id of the first tool step to start after it; null until
   * one starts. When that step is dropped to keep the run within its bound,
   * the next kept tool step after it, or null when none follows.
   */
  beforeCall: string | null;
};

export type OutgoingStatus =
  /** Waiting for the gateway's owner to approve write access. */
  | "awaiting-access"
  /**
   * Held while a question from the run is pending. The gateway would take a
   * plain message as the answer and the asking run would error, so the
   * message goes out as a steer once the question is answered or dismissed.
   */
  | "held"
  /** Held until the active run is terminal. */
  | "queued"
  /**
   * Held or queued when a Stop was confirmed: nothing starts by itself after
   * a stop, so it stays here, never sent, until the person sends it (retry)
   * or removes it (delete).
   */
  | "not-sent"
  | "sending"
  /** The gateway accepted it; it leaves the outbox once history has it. */
  | "sent"
  /**
   * The send got no answer: whether the gateway took it is unknown. History is
   * read for its key; it leaves the outbox if history holds it, and becomes
   * `unconfirmed`, with retry and delete, if not.
   */
  | "checking"
  /**
   * The gateway accepted it, but its run has ended and history holds no row
   * tied to it: delivery is not established. It can be retried with the same
   * idempotency key, so the gateway delivers it at most once, or deleted.
   */
  | "unconfirmed"
  /**
   * No answer came, and the history read since does not hold it: whether the
   * gateway took it is not known. Nothing establishes acceptance, so it is
   * never shown as accepted. It can be retried with the same idempotency key,
   * so the gateway delivers it at most once, or deleted; a later history
   * read that holds its key still settles it.
   */
  | "unknown"
  /**
   * The gateway handled it as a command without starting a run (a `/stop`
   * answered `{ok, aborted, runIds}`): nothing more comes of it, and no
   * history row is expected. It can be dismissed.
   */
  | "handled"
  | "failed"
  | "cancelled";

export type OutgoingMessage = {
  /** Also the `idempotencyKey`, so a retry can never deliver it twice. */
  id: string;
  /** A retry of a not-run message can only go to the gateway that held the first send. */
  retryGatewayId?: string;
  /**
   * Why a Not sent message waits, when its row says so: `another-gateway`, its files were
   * attached for a gateway this connection isn't, and are kept for it (Send works there again);
   * `files-unavailable`, they are gone, so it can only be written again with them;
   * `stopped-before-it-ran`, the gateway says it was stopped before it ran (#1299), and Send sends
   * it under a new id. Its row gives the reason in full.
   */
  notSentReason?: "another-gateway" | "files-unavailable" | "stopped-before-it-ran";
  text: string;
  /**
   * How it was delivered: a new run, a steer into the active run, or queued
   * after it. A queued message keeps `queue` once it starts and through every
   * retry, until it starts or is removed, so a start the gateway refuses is
   * told apart from a send that failed however often it is tried again.
   */
  mode: "new" | "steer" | "queue";
  status: OutgoingStatus;
  /** The run it started or was steered into. */
  runId: string | null;
  /** `chat.send`'s `messageSeq`, when the gateway returned one. */
  messageSeq: number | null;
  /**
   * When its `chat.send` frame was handed to the connection, for the attempt
   * under way; null while it waits in this client, in the task's delivery
   * chain or for access. The one record of whether it has left: a confirmed
   * Stop parks every message that has not, whatever its status says.
   */
  leftAt: number | null;
  createdAt: number;
  error: string | null;
  /** Files sent with it, without their content. */
  attachments: OutgoingAttachmentInfo[];
  /** The gateway's id of the message this one replies to (`chat.send` `replyToId`, F-067). */
  replyToId?: string;
  quotes?: TranscriptItem["quotes"];
  /**
   * On the engine, the call a spoken message is said in (`TranscriptItem.callId`), while it goes or
   * waits for the turn before it. Absent on every other message.
   */
  callId?: string;
  /**
   * The gateway's id of the session its task's history came from when it was written
   * (`TaskActivity.sessionId`), kept through this client's own sends of it, and set anew when the
   * person sends it again (`retryMessage`). Only history of that session settles it by its
   * sequence number, while its own key settles it in any session of the task (`reconcileOutbox`).
   * Empty when that session's id was past the id cap: only its key settles it. Absent when no read
   * had named one; such a message settles as before.
   */
  sessionId?: string;
  /**
   * Where the gateway put a steer, by its own record; its acknowledgement says neither
   * (docs/research/steer-stop.md). `joined`: the bare `chat` final under the steer's own id
   * came while the run it was sent into went on. `withdrawn`: a Stop's `chat.abort` with that
   * id answered that it cancelled it, so it never runs, and that id cannot be sent again.
   */
  steer?: "joined" | "withdrawn";
  /**
   * What was known of its delivery under this id when it was sent again: Unknown or Unconfirmed;
   * the gateway may hold it. A "send the same again" answer (`UNAVAILABLE`, retryable) leaves it
   * so, never Failed (#1299). A new id, or a press of a Failed one, clears it.
   */
  earlierDelivery?: "unknown" | "unconfirmed";
  /**
   * On the engine: its command went, again under its id, and no answer came. It is never sent
   * again, nor waits for a connection: the engine's own message takes its place if it has one.
   */
  unanswered?: true;
  /**
   * On the engine: drawn by this client while its command is on its way, under an id of its own
   * that the engine has never seen, until the engine's own message replaces it. Nothing can be
   * done to it before then.
   */
  onItsWay?: true;
  /**
   * The gateway refused the marker that says it comes from Clawtrate (`send-marker.ts`), so it
   * went without it; sent again, it goes the same way, as the gateway took it.
   */
  unmarked?: true;
  /**
   * The identity of the gateway it was written for, once known; it goes to no other (`deliver`).
   * Written before the gateway named itself, it takes the name its connection gives.
   */
  gatewayId?: string;
};

export type OutgoingAttachmentInfo = { fileName: string; mimeType: string; sizeBytes: number };

/**
 * One option of a question. `index` is its place in the gateway's list and
 * `value` the gateway's own value for it, when it gives one; they identify
 * the option however its label or the list was cut, and an answer names the
 * option by `index`, never by its shown label.
 */
export type QuestionOption = {
  index: number;
  label: string;
  description: string | null;
  value: string | null;
};

/** One answer to a question: text as typed, or a shown option named by its original place. */
export type QuestionAnswer = string | { option: number };

export type QuestionItem = {
  /** `questionId`, the key its answer is sent under. */
  id: string;
  header: string;
  question: string;
  /** The first `MAX_QUESTION_OPTIONS` options, each with its original place. */
  options: QuestionOption[];
  /** Options the gateway sent past `MAX_QUESTION_OPTIONS`, not shown. */
  optionsOmitted: number;
  multiSelect: boolean;
  /** Free text is allowed; `ask_user` sets this on every question. */
  allowsOther: boolean;
};

export type QuestionStatus =
  | "pending"
  | "answered"
  /** The user closed it; the bot was told there is no answer. */
  | "dismissed"
  | "expired"
  /** Cancelled because the run was stopped. */
  | "cancelled"
  /** No longer pending on the gateway, and this client did not see how it ended. */
  | "closed";

/** A question card from `ask_user`. */
export type QuestionCard = {
  id: string;
  runId: string | null;
  status: QuestionStatus;
  questions: QuestionItem[];
  createdAt: number | null;
  expiresAt: number | null;
  answers: Record<string, string[]> | null;
  /** An answer or dismissal is on its way. */
  submitting: boolean;
  /** The last answer or dismissal failed. */
  error: string | null;
  /** The `question.requested` record as received. */
  raw: unknown;
  /**
   * Every question in the record is an ordinary ask-user question
   * (`isOrdinaryQuestionRecord`), decided on the whole record when the card
   * was admitted, before anything was cut. Only such a card is answerable as
   * options and text; any other is shown readable.
   */
  ordinary: boolean;
  /** The answer or dismissal this client sent (`question.resolve`), as sent. */
  sent: SentRequest | null;
  /** The records the gateway sent that settled it, by source: `question.resolved`, the reply. */
  settledBy: SettlingRecord[];
  /** Paths of fields cut to their bound. A cut option label is answered with its full text, read again. */
  cut?: string[];
};

export type CaughtUp = { reason: "gap" | "reconnect"; at: number };

/** Everything live about one task. */
export type TaskActivity = {
  runs: Run[];
  outbox: OutgoingMessage[];
  questions: QuestionCard[];
  /** Exec, plugin and generic approvals for this task. */
  approvals: ApprovalCard[];
  /** Whether this connection can see approvals. On a read-only connection it cannot, which is not "none". */
  approvalAccess: ApprovalAccess;
  /** Whether each kind's list loaded: one kind failing leaves the others shown, and says so. */
  approvalSources: Record<ApprovalKind, ApprovalSourceAccess>;
  /**
   * Run ids a steer send returned, mapped to the run the steer was sent into.
   * Tentative: a steer the gateway joins to that run is acknowledged by one bare
   * `chat final` under its own id, which is dropped; any event showing a run of
   * its own (lifecycle, reasoning, text, a tool, or a final with a message)
   * removes the alias, and the steer is a run of its own. History is never read
   * through these.
   */
  steerAliases: Record<string, string>;
  /**
   * The gateway's own run id for a turn it ran from its queue, mapped to the
   * send's run id that the turn's lifecycle and end carry: the two are one run.
   * Learned from `sessions.changed` (`runId` beside `clientRunId`) or from
   * history (a user row keyed `<send id>:user` followed by rows under the
   * gateway's id). Applied for as long as it is kept: a late frame under the
   * gateway's id updates the one run, and history rows under it are that run's.
   */
  queueAliases: Record<string, string>;
  /** Set after the task was reloaded because of an event gap or a reconnect. */
  caughtUp: CaughtUp | null;
  /**
   * Pending questions not kept because the task already holds
   * `MAX_PENDING_QUESTIONS_PER_TASK`; the next `question.list` read brings
   * them back once one settles.
   */
  questionsOmitted: number;
  /** Runs started elsewhere not kept because the task held `MAX_RUN_LIST` runs. */
  runsOmitted: number;
  /**
   * The gateway's id of the session the task's latest history read came from (`chat.history`
   * `sessionId`), absent when that read named none and empty when the id was past the id cap,
   * which is kept as no id: a message written now is bound to it.
   */
  sessionId?: string;
};

export const emptyActivity: TaskActivity = {
  runs: [],
  outbox: [],
  questions: [],
  approvals: [],
  approvalAccess: "unavailable",
  approvalSources: { exec: "unavailable", plugin: "unavailable", "system-agent": "unavailable" },
  steerAliases: {},
  queueAliases: {},
  caughtUp: null,
  questionsOmitted: 0,
  runsOmitted: 0,
};

/**
 * Characters of text a step keeps on the snapshot; the full text stays in the
 * raw table. Within `MAX_STEP_BODY_CHARS` JSON characters unless the text is
 * heavily escaped, when the schema cuts it further.
 */
export const MAX_STEP_TEXT = 2_000;
/** Raw payloads up to this JSON length travel inline with the step. */
export const RAW_INLINE_LIMIT = MAX_INLINE_RAW_CHARS;
/** JSON characters of raw payloads the host keeps across all tasks; the oldest give way. */
export const MAX_RAW_BYTES = 32 * 1024 * 1024;
/** One raw payload the host keeps; a larger one is not kept, and `readStepRaw` reads it from history once history holds it. */
export const MAX_RAW_ENTRY_CHARS = 262_144;
/** Finished runs kept per task. */
export const MAX_RUNS_PER_TASK = 16;
/** Closed cards kept per run. */
export const MAX_CLOSED_CARDS = MAX_CLOSED_CARDS_PER_RUN;
/** Steer aliases kept per task. */
export const MAX_STEER_ALIASES = MAX_STEER_ALIAS_COUNT;
/** Queue aliases kept per task, the newest. */
export const MAX_QUEUE_ALIASES = MAX_QUEUE_ALIAS_COUNT;
/** Settled question cards kept per task. */
export const MAX_SETTLED_QUESTIONS = MAX_SETTLED_QUESTION_COUNT;
/** Settled approvals kept per task. */
export const MAX_SETTLED_APPROVALS = MAX_SETTLED_APPROVAL_COUNT;
/**
 * Steps one run keeps, and one task keeps across its runs
 * (`MAX_STEPS_PER_TASK`): older finished ones give way first, then the
 * oldest open ones, every one counted in `omittedSteps`.
 */
export const MAX_STEPS_PER_RUN = MAX_STEPS_PER_TASK;
export { MAX_STEPS_PER_TASK };

/**
 * A step's whole raw call and result, read on demand (`readStepRaw`), or why
 * it cannot be read yet. A step whose payload was too large for the raw table
 * is readable once the gateway's history holds it; until then it is
 * `not-available-yet`, never presented as recoverable.
 */
/**
 * A failed run's Raw, read when it is opened (`readRunRaw`, F-301): what the gateway sent that
 * failed it, as received and named by what it is; or that it was too large to keep; or that it
 * is not kept here, which never says whether the gateway sent anything.
 */
export type RunRawRead =
  | { status: "available"; holds: RunErrorRaw["holds"]; payload: unknown }
  | { status: "too-large"; holds: RunErrorRaw["holds"]; chars: number; limit: number }
  | { status: "not-kept"; holds: RunErrorRaw["holds"] | null };

export type StepRead =
  | { status: "available"; raw: StepRaw }
  | { status: "not-available-yet"; reason: string }
  /**
   * History holds the step, but the gateway cut its row to a display length
   * even at the length asked for (`__openclaw.truncated`): `raw` is what it
   * sent, the beginning of what it stored with the gateway's own marker after
   * it, and `receivedChars` the length of the longest text the rebuilt step
   * exposes (its arguments, output or result), not of the raw payload.
   */
  | { status: "cut-by-gateway"; raw: StepRaw; receivedChars: number; reason: string }
  /**
   * History returned something at this step's place, but nothing shows it is
   * this step (a reasoning text that does not begin with the step's own, a
   * different call id): it is not offered as the step's text.
   */
  | { status: "not-established"; reason: string }
  /**
   * The gateway replaced the message that holds this step with its
   * oversized placeholder (a message above its 131,072-byte limit): it will
   * not return this text in full, so asking again does not help.
   */
  | { status: "too-large-for-gateway"; reason: string };

/** Full raw payloads, keyed by task and step id. Owned by the client, never snapshotted. */
export class RawTable {
  private readonly entries = new Map<string, { task: string; raw: StepRaw; size: number }>();
  private readonly perTask = new Map<string, number>();
  private sum = 0;
  private readonly budget: number;
  private readonly entryMax: number;

  /**
   * `budget` is the most JSON characters kept, the oldest entries giving way
   * first; one entry larger than `entryMax` is not kept. A table built aside
   * for one read, and dropped after it, may take both as unbounded.
   */
  constructor(budget: number = MAX_RAW_BYTES, entryMax: number = MAX_RAW_ENTRY_CHARS) {
    this.budget = budget;
    this.entryMax = entryMax;
  }

  /** Keys pass the id cap, so a long id is kept and looked up as the same short value as in the state. */
  private key(sessionKey: string, stepId: string): string {
    return `${capId(sessionKey, MAX_ID_CHARS)}\u0000${capId(stepId, MAX_ID_CHARS)}`;
  }

  get(sessionKey: string, stepId: string): StepRaw | null {
    return this.entries.get(this.key(sessionKey, stepId))?.raw ?? null;
  }

  delete(sessionKey: string, stepId: string): void {
    this.drop(this.key(sessionKey, stepId));
  }

  set(sessionKey: string, stepId: string, raw: StepRaw): void {
    const key = this.key(sessionKey, stepId);
    this.drop(key);
    const size = rawSize(raw);
    if (size > this.budget || size > this.entryMax) return;
    const task = capId(sessionKey, MAX_ID_CHARS);
    this.entries.set(key, { task, raw, size });
    this.charge(task, size);
    for (const [oldest] of this.entries) {
      if (this.sum <= this.budget) break;
      this.drop(oldest);
    }
  }

  private charge(task: string, size: number): void {
    this.sum += size;
    const next = (this.perTask.get(task) ?? 0) + size;
    if (next === 0) this.perTask.delete(task);
    else this.perTask.set(task, next);
  }

  private drop(key: string): number {
    const entry = this.entries.get(key);
    if (!entry) return 0;
    this.entries.delete(key);
    this.charge(entry.task, -entry.size);
    return entry.size;
  }

  patch(sessionKey: string, stepId: string, patch: Partial<StepRaw>): StepRaw | null {
    const current = this.get(sessionKey, stepId);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.set(sessionKey, stepId, next);
    return next;
  }

  /** JSON characters held, in all and for one task. */
  get total(): number {
    return this.sum;
  }

  usage(sessionKey: string): number {
    return this.perTask.get(capId(sessionKey, MAX_ID_CHARS)) ?? 0;
  }

  /** Keep of a task's payloads only those under these ids: its retained steps and failed runs. */
  retainTask(sessionKey: string, ids: Iterable<string>): void {
    const task = capId(sessionKey, MAX_ID_CHARS);
    const kept = new Set(Array.from(ids, (id) => this.key(sessionKey, id)));
    for (const [key, entry] of this.entries) {
      if (entry.task === task && !kept.has(key)) this.drop(key);
    }
  }

  clearTask(sessionKey: string): void {
    const task = capId(sessionKey, MAX_ID_CHARS);
    for (const [key, entry] of [...this.entries]) if (entry.task === task) this.drop(key);
  }

  clear(): void {
    this.entries.clear();
    this.perTask.clear();
    this.sum = 0;
  }
}

export type EngineContext = {
  sessionKey: string;
  now: number;
  raw: RawTable;
  scrub?: (text: string) => string;
};

// Small readers ------------------------------------------------------------------

/** Add records to those kept: a newer record from the same source replaces the older one. */
export function withRecords(kept: SettlingRecord[], added: SettlingRecord[]): SettlingRecord[] {
  if (added.length === 0) return kept;
  let out = kept;
  for (const each of added) out = [...out.filter((one) => one.via !== each.via), each];
  return out.slice(-MAX_SETTLING_RECORDS);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const block = asRecord(part);
      return block && block.type === "text" && typeof block.text === "string" ? block.text : "";
    })
    .join("");
}

/** Errors are shown in full up to this many characters, like step text. */
export const MAX_ERROR_CHARS = MAX_STEP_TEXT;
/** Attempt errors kept per run. */
export const MAX_ATTEMPT_ERRORS = 5;

export function capError(text: string): string {
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS - 1)}…` : text;
}

/** OpenClaw escapes the provider's rejection for Markdown. A run's reason is plain text. */
function runErrorWords(text: string): string {
  const prefix = "LLM request rejected: ";
  return text.startsWith(prefix)
    ? prefix + text.slice(prefix.length).replace(/\\([!-/:-@[-`{-~])/g, "$1")
    : text;
}

function capRunError(error: RunError | null, ctx: EngineContext): RunError | null {
  if (!error) return error;
  const message = capError(ctx.scrub?.(error.message) ?? error.message);
  const kind = error.kind === null ? null : (ctx.scrub?.(error.kind) ?? error.kind);
  return message === error.message && kind === error.kind ? error : { ...error, message, kind };
}

function scrubRawValue(value: unknown, scrub: (text: string) => string): unknown {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map((item) => scrubRawValue(item, scrub));
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [scrub(key), scrubRawValue(item, scrub)]),
  );
}

/**
 * Keep what the gateway sent that failed the run, with credentials removed. One larger than
 * a raw entry is not kept, and its Raw says so.
 */
function rawEvent(
  ctx: EngineContext,
  runId: string,
  holds: RunErrorRaw["holds"],
  payload: RawRecord,
): RunErrorRaw {
  const chars = jsonLength(payload);
  const id = runErrorRawId(runId);
  if (chars > MAX_RAW_ENTRY_CHARS) {
    ctx.raw.delete(ctx.sessionKey, id);
    return { holds, chars };
  }
  let call = payload;
  try {
    if (ctx.scrub) call = scrubRawValue(payload, ctx.scrub) as RawRecord;
  } catch {
    // An unusually deep payload can exceed the scrubber's recursion limit.
    ctx.raw.delete(ctx.sessionKey, id);
    return { holds, chars };
  }
  ctx.raw.set(ctx.sessionKey, id, {
    source: "live",
    runId,
    call,
    result: null,
  });
  return { holds, chars: call === payload ? chars : jsonLength(call) };
}

export function capText(text: string): StepText {
  if (text.length <= MAX_STEP_TEXT) return { text, totalChars: text.length };
  return {
    text: text.slice(0, MAX_STEP_TEXT),
    totalChars: text.length,
    tail: text.slice(-MAX_TEXT_TAIL),
    lines: text.replace(/\n$/, "").split("\n").length,
  };
}

/** Append to capped text: past the cap only the count grows, so a long stream stays cheap. */
function appendText(current: StepText | null, delta: string): StepText {
  if (!current) return capText(delta);
  const room = MAX_STEP_TEXT - current.text.length;
  return {
    text: room > 0 ? current.text + delta.slice(0, room) : current.text,
    totalChars: current.totalChars + delta.length,
  };
}

function prettyArgs(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value ?? {}, null, 2) ?? "";
}

/** "coder__send_message" to "Coder Send Message"; "ls" to "Ls". */
export function toolTitle(name: string | null): string {
  if (!name) return "Tool";
  const words = name.split(/[_\s.]+/).filter(Boolean);
  if (words.length === 0) return name;
  return words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ");
}

function rawSize(raw: StepRaw): number {
  try {
    return JSON.stringify(raw).length;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** When a step finishes, inline its raw payload if it is small enough. */
function settleRaw(step: Step, ctx: EngineContext): Step {
  const raw = ctx.raw.get(ctx.sessionKey, step.id);
  if (!raw) return step;
  const size = rawSize(raw);
  return { ...step, raw: size <= RAW_INLINE_LIMIT ? raw : null, rawSize: size };
}

// Runs -----------------------------------------------------------------------------

export function newRun(
  id: string,
  init: Partial<Run> & Pick<Run, "state" | "origin">,
  now: number | null,
): Run {
  return {
    id,
    bound: false,
    messageId: null,
    anchorItemId: null,
    phase: null,
    model: null,
    text: "",
    textSource: null,
    textItemId: null,
    textComplete: false,
    steps: [],
    pendingCards: [],
    suspendedCards: [],
    closedCards: [],
    startedAt: now,
    reportedStartAt: null,
    endedAt: null,
    error: null,
    stopRequestedAt: null,
    finishedBeforeStop: false,
    stopError: null,
    lastSeq: null,
    ending: null,
    outcomeKnown: true,
    attemptErrors: [],
    omittedSteps: 0,
    reasoningAnchor: null,
    nextReasoning: 0,
    reasoningRevision: 0,
    ...init,
  };
}

export function findRun(activity: TaskActivity, runId: string): Run | undefined {
  return activity.runs.find((run) => run.id === runId);
}

/**
 * Whether the run has a question pending, by the question records as well as
 * the run's cards, so a plain message is never sent while the gateway would
 * take it as the answer. A pending question holds every outgoing message, and
 * this is the one definition of it: the engine and the interface both use it.
 */
export function questionPending(activity: TaskActivity, run?: Run): boolean {
  return (
    activity.questions.some((question) => question.status === "pending") ||
    (run !== undefined &&
      [...run.pendingCards, ...run.suspendedCards].some((card) => card.kind === "question"))
  );
}

/**
 * The run Stop aborts, or null when no one current run is established. A steer's or a queued
 * turn's own run id stands for the run it belongs to; every active run is counted the same way,
 * so a steer the gateway acknowledged under an id of its own is not a second candidate. With two
 * runs active and nothing tying them (an older run whose end a reconnect missed, beside the one
 * the gateway runs now), Stop is withheld until the gateway establishes which one is current.
 */
export function runningRunId(activity: TaskActivity, asked: string): string | null {
  const canonical = (id: string) => activity.steerAliases[id] ?? activity.queueAliases[id] ?? id;
  const direct = canonical(asked);
  const active = new Set(
    activity.runs.filter((run) => isActive(run.state)).map((run) => canonical(run.id)),
  );
  return active.size === 1 && active.has(direct) ? direct : null;
}

/** The task's run that is running, waiting or stopping, if any. */
export function activeRun(activity: TaskActivity): Run | undefined {
  return activity.runs.find((run) => isActive(run.state));
}

function replaceRun(activity: TaskActivity, run: Run): TaskActivity {
  return { ...activity, runs: activity.runs.map((each) => (each.id === run.id ? run : each)) };
}

/** The request frame that started a run left with this id (F-301). */
export function noteRunRequest(
  activity: TaskActivity,
  runId: string,
  requestId: string,
): TaskActivity {
  return updateRun(activity, runId, (run) => ({
    ...run,
    requestId: capId(requestId, MAX_ID_CHARS),
  }));
}

function updateRun(activity: TaskActivity, runId: string, fn: (run: Run) => Run): TaskActivity {
  const run = findRun(activity, runId);
  if (!run) return activity;
  const next = fn(run);
  return next === run ? activity : replaceRun(activity, next);
}

/**
 * Move a run to a terminal state. A terminal state is final: a run that is
 * already terminal is returned unchanged. Pending cards close with the reason
 * the table gives, and steps still running are closed.
 */
export function finishRun(
  run: Run,
  to: Exclude<RunState, "queued" | "running" | "waiting" | "stopping">,
  ctx: EngineContext,
  error: RunError | null = null,
  endedAt: number | null = ctx.now,
): Run {
  if (isTerminal(run.state)) return run;
  const reason: CardCloseReason =
    to === "failed" ? "run-failed" : to === "completed" ? "run-ended" : "cancelled";
  const steps = run.steps.map((step) => {
    if (!isOpenStep(step)) return step;
    const closed: Step =
      step.kind === "reasoning"
        ? { ...step, status: "done", endedAt }
        : { ...step, status: "unknown", endedAt };
    return settleRaw(closed, ctx);
  });
  return {
    ...run,
    state: to,
    endedAt,
    error: capRunError(error ?? run.error, ctx),
    steps,
    pendingCards: [],
    suspendedCards: [],
    closedCards: [
      ...run.closedCards,
      ...[...run.suspendedCards, ...run.pendingCards].map((card) => ({ ...card, reason })),
    ],
    finishedBeforeStop: run.state === "stopping" && to === "completed",
    textComplete: run.textComplete || to === "completed",
  };
}

/**
 * An end the gateway marked not to show (`suppressErrorNotice`, #680): a quiet answer, ended with
 * nothing to show and `pending` until history has been read, unless what history already holds of
 * the run says it answered nothing. Then it is the failure the gateway sent.
 */
function endMarkedQuiet(run: Run, ctx: EngineContext, error: RunError, at: number | null): Run {
  if (run.unansweredInHistory === true) return finishRun(run, "failed", ctx, error, at);
  const ended = finishRun(run, "completed", ctx, null, at);
  return ended === run
    ? run
    : { ...ended, quietEnd: "pending", quietError: capRunError(error, ctx)! };
}

/**
 * An assistant row that answered nothing: no text and no tool call (reasoning only, or empty), or
 * one that failed. OpenClaw 2026.11.10's history leaves out a row whose answer was its silent
 * token (`NO_REPLY`), reasoning or not, and keeps every other (`shouldDropAssistantHistoryMessage`).
 */
export function answeredNothing(message: RawRecord): boolean {
  if (message.role !== "assistant") return false;
  const stopReason = str(message.stopReason);
  if (stopReason === "aborted" || asRecord(message.openclawAbort)) return false;
  if (stopReason === "error") return true;
  // A row 2026.11.10's history replaced for its size: what it answered can't be told.
  const shown = meta(message);
  if (shown.truncated === true && shown.reason === "oversized") return true;
  if (typeof message.content === "string") return !message.content.trim();
  const content = Array.isArray(message.content) ? message.content : [];
  return !content.some((part) => {
    const block = asRecord(part);
    if (block?.type === "toolCall" || block?.type === "tool_use") return true;
    return block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "";
  });
}

/**
 * Settle the quiet ends a history read has looked at (#680). A run whose history says it answered
 * nothing fails as the gateway sent it, whenever that row was read. Any other run whose marked end
 * waited for that read (`pendingBefore`) is a quiet answer when the read was made (`read`); the
 * failure the gateway sent when it was made and didn't show the run whole (`failed`); and the
 * failure, still to be read (`quietEnd: "unread"`), when it failed or couldn't be made
 * (`unread`). A later read that looks settles an unread end as it would a pending one (#767).
 */
export function settleQuietEnds(
  runs: Run[],
  pendingBefore: ReadonlySet<string>,
  outcome: "read" | "unread" | "failed" = "read",
): Run[] {
  let changed = false;
  const settled = runs.map((run) => {
    if (run.quietEnd !== "pending" && run.quietEnd !== "unread") return run;
    const unanswered = run.unansweredInHistory === true;
    if (!unanswered && !pendingBefore.has(run.id)) return run;
    if (!unanswered && outcome === "unread") {
      if (run.quietEnd === "unread") return run;
      changed = true;
      return {
        ...run,
        state: "failed" as const,
        error: run.quietError ?? null,
        quietEnd: "unread" as const,
      };
    }
    changed = true;
    const { quietEnd: _waiting, quietError, ...rest } = run;
    if (unanswered || outcome === "failed")
      return { ...rest, state: "failed" as const, error: quietError ?? null };
    return { ...rest, state: "completed" as const, error: null, quietEnd: "settled" as const };
  });
  return changed ? settled : runs;
}

/** The runs of a task whose quiet end waits for a history read (#680). */
export function quietPending(runs: readonly Run[]): Set<string> {
  return new Set(runs.filter((run) => run.quietEnd === "pending").map((run) => run.id));
}

/**
 * The runs of a task a read of its own history may settle: those whose quiet end waits for one,
 * and those a read failed for, which stay the failure until one is made (#767).
 */
export function quietToRead(runs: readonly Run[]): Set<string> {
  return new Set(
    runs
      .filter((run) => run.quietEnd === "pending" || run.quietEnd === "unread")
      .map((run) => run.id),
  );
}

/**
 * A run whose end this client inferred (`outcomeKnown: false`: nothing showed how it ended),
 * taken back to where it stood before that inference, so that the end the gateway sends or
 * stores settles it as it really ended: `stopping` if a Stop was asked, otherwise
 * `running`. A run whose end is known is returned as it is.
 */
export function reopenInferred(run: Run): Run {
  if (!isTerminal(run.state) || run.outcomeKnown) return run;
  return {
    ...run,
    state: run.stopRequestedAt !== null ? "stopping" : "running",
    endedAt: null,
    outcomeKnown: true,
    finishedBeforeStop: false,
  };
}

/** Find or create the run an event belongs to. Runs started elsewhere appear as `running`. */
function ensureRun(activity: TaskActivity, runId: string, ctx: EngineContext): TaskActivity {
  const existing = findRun(activity, runId);
  if (existing)
    return existing.bound ? activity : replaceRun(activity, { ...existing, bound: true });
  const run = newRun(runId, { state: "running", origin: "gateway", bound: true }, ctx.now);
  // Keep queued runs last: they start only after this one.
  const queuedAt = activity.runs.findIndex((each) => each.state === "queued");
  const runs = [...activity.runs];
  runs.splice(queuedAt === -1 ? runs.length : queuedAt, 0, run);
  return { ...activity, runs };
}

/** Close the reasoning segment that is streaming, if any. */
function closeReasoning(run: Run, ctx: EngineContext, at: number | null): Run {
  const last = run.steps.at(-1);
  if (!last || last.kind !== "reasoning" || last.status !== "running") return run;
  return {
    ...run,
    steps: [...run.steps.slice(0, -1), settleRaw({ ...last, status: "done", endedAt: at }, ctx)],
  };
}

/**
 * A step text cut to its bound is named in the step's `cut` at the first cut,
 * however it was cut (the engine's character cap or the schema's), so the
 * interface can always tell that the whole text is elsewhere.
 */
function flagCutTexts(step: Step): Step {
  const known = step.cut ?? [];
  const missing = (["argsText", "output", "result"] as const)
    .filter((field) => {
      const value = step[field];
      return value !== null && value.text.length < value.totalChars;
    })
    .map((field) => `${field}.text`)
    .filter((path) => !known.includes(path));
  return missing.length === 0 ? step : { ...step, cut: [...known, ...missing] };
}

function upsertStep(run: Run, written: Step): Run {
  const step = flagCutTexts(written);
  const index = run.steps.findIndex((each) => each.id === step.id);
  if (index === -1) {
    // A new tool call is the anchor the reasoning after it is numbered from.
    const anchor = step.kind === "tool" && step.toolCallId ? toolAnchor(step.toolCallId) : null;
    const anchored =
      anchor !== null && anchor !== run.reasoningAnchor
        ? { reasoningAnchor: anchor, nextReasoning: 0 }
        : {};
    // Text written before this call, still waiting for its call, is this call's.
    const preambles =
      step.kind === "tool" && step.toolCallId && run.preambles?.some((p) => p.beforeCall === null)
        ? run.preambles.map((p) =>
            p.beforeCall === null ? { ...p, beforeCall: step.toolCallId } : p,
          )
        : run.preambles;
    return {
      ...run,
      ...anchored,
      ...(preambles ? { preambles } : {}),
      steps: [...run.steps, step],
    };
  }
  const steps = [...run.steps];
  steps[index] = step;
  return { ...run, steps };
}

// Local actions -------------------------------------------------------------------

/** "User sends with no active run in the task": a new run in `running`, named by the idempotency key. */
export function startLocalRun(
  activity: TaskActivity,
  message: OutgoingMessage,
  now: number,
): TaskActivity {
  const run = newRun(message.id, { state: "running", origin: "local", messageId: message.id }, now);
  const queuedAt = activity.runs.findIndex((each) => each.state === "queued");
  const runs = [...activity.runs];
  runs.splice(queuedAt === -1 ? runs.length : queuedAt, 0, run);
  return { ...activity, runs };
}

/** "Send when it's done", or a send while the active run is `stopping`. */
export function queueLocalRun(
  activity: TaskActivity,
  message: OutgoingMessage,
  now: number,
): TaskActivity {
  const run = newRun(message.id, { state: "queued", origin: "local", messageId: message.id }, now);
  return { ...activity, runs: [...activity.runs, run] };
}

/** Whether the gateway is running a run under this message's own id. */
export function gatewayRunning(activity: TaskActivity, messageId: string): boolean {
  const run = findRun(activity, messageId);
  return run !== undefined && isActive(run.state) && (run.bound || run.origin !== "local");
}

/**
 * A held message goes back to the queue, always with a queued run the scheduler can start, in the
 * place of the run it had, so it stays ahead of messages queued after it and its id names one run.
 * That run may be a local one the gateway never named, or one the gateway named and ended; a run
 * the gateway is still running under the message's id is left as it is (the message is out).
 * A message with no run (held as it was sent, or a steer held after it was sent) gets one ahead of
 * the queued runs of messages written after it.
 */
export function requeueLocalRun(
  activity: TaskActivity,
  message: OutgoingMessage,
  now: number,
): TaskActivity {
  const run = findRun(activity, message.id);
  if (!run) {
    const written = (id: string) => activity.outbox.findIndex((each) => each.id === id);
    const place = written(message.id);
    const queued = newRun(
      message.id,
      { state: "queued", origin: "local", messageId: message.id },
      now,
    );
    const after = activity.runs.findIndex(
      (each) => each.state === "queued" && written(each.id) > place,
    );
    const runs = [...activity.runs];
    runs.splice(after === -1 ? runs.length : after, 0, queued);
    return { ...activity, runs };
  }
  if (gatewayRunning(activity, message.id)) return activity;
  return replaceRun(
    activity,
    newRun(message.id, { state: "queued", origin: "local", messageId: message.id }, now),
  );
}

/**
 * A queued run that is about to be sent goes from `queued` to `running`: the queued one with
 * that id, beside an earlier run of the same message the gateway named. A held steer released
 * this way is a run of its own from here, so its alias to the run it was sent into goes: Stop
 * and the composer then find this run before its first event.
 */
export function startQueuedRun(activity: TaskActivity, runId: string, now: number): TaskActivity {
  const queued = activity.runs.find((run) => run.id === runId && run.state === "queued");
  if (!queued) return activity;
  const { [runId]: _joined, ...steerAliases } = activity.steerAliases;
  return {
    ...activity,
    steerAliases,
    runs: activity.runs.map((run) =>
      run === queued ? { ...run, state: "running", startedAt: now } : run,
    ),
  };
}

/**
 * "Cancel" on the chip, or the task was archived or deleted: the queued run with that id, beside
 * an earlier run of the same message the gateway named.
 */
export function cancelQueuedRun(activity: TaskActivity, runId: string, now: number): TaskActivity {
  const queued = activity.runs.find((run) => run.id === runId && run.state === "queued");
  if (!queued) return activity;
  return {
    ...activity,
    runs: activity.runs.map((run) =>
      run === queued ? { ...run, state: "cancelled", endedAt: now } : run,
    ),
  };
}

/**
 * The gateway named the run a local send started. When events for that id
 * arrived first, they made their own run; fold the local one into it.
 */
export function bindRun(activity: TaskActivity, localId: string, runId: string): TaskActivity {
  const local = findRun(activity, localId);
  if (!local) return activity;
  if (localId === runId)
    return local.bound ? activity : replaceRun(activity, { ...local, bound: true });
  const remote = findRun(activity, runId);
  if (!remote) {
    const renamed = { ...local, id: runId, bound: true };
    return { ...activity, runs: activity.runs.map((run) => (run.id === localId ? renamed : run)) };
  }
  const merged: Run = {
    ...remote,
    origin: "local",
    messageId: local.messageId,
    startedAt: local.startedAt ?? remote.startedAt,
  };
  return {
    ...activity,
    runs: activity.runs
      .filter((run) => run.id !== localId)
      .map((run) => (run.id === runId ? merged : run)),
  };
}

/**
 * Forget a local run whose send never got an answer. Whether the gateway
 * started it is unknown; if it did, its events or history bring it back.
 */
export function dropUnboundRun(activity: TaskActivity, runId: string): TaskActivity {
  const run = findRun(activity, runId);
  if (!run || run.bound || run.origin !== "local") return activity;
  return { ...activity, runs: activity.runs.filter((each) => each !== run) };
}

/**
 * A send whose outcome is not known (no answer, the connection dropped, or an
 * acceptance that named no run): its optimistic run goes, unless the person has
 * asked to stop it. That run stays `stopping`, unnamed, so the Stop is not
 * forgotten: a history read names it (then it is stopped) or settles it
 * (`settleUnboundStops`).
 */
export function dropUnboundRunUnlessStopping(activity: TaskActivity, runId: string): TaskActivity {
  return findRun(activity, runId)?.state === "stopping"
    ? activity
    : dropUnboundRun(activity, runId);
}

/**
 * After a history read, the runs the person asked to stop before the gateway
 * named them, whose send is no longer awaiting its answer: one the gateway has
 * in flight under the send's id is now named (and is to be stopped); one
 * history holds is settled by the merge; one nothing shows is settled as
 * stopped with no known outcome, keeping `stopRequestedAt`, so a later read
 * that finds it in flight still stops it.
 */
export function settleUnboundStops(
  runs: Run[],
  inFlightRunId: string | null,
  historyRunIds: ReadonlySet<string>,
  awaitingAnswer: ReadonlySet<string>,
  ctx: EngineContext,
): Run[] {
  return runs.map((run) => {
    if (run.bound || run.state !== "stopping" || run.origin !== "local") return run;
    if (run.id === inFlightRunId) return { ...run, bound: true };
    if (historyRunIds.has(run.id) || awaitingAnswer.has(run.id)) return run;
    return { ...finishRun(run, "stopped", ctx), outcomeKnown: false };
  });
}

/** "The gateway refuses to start the run": `running` or `queued` to `failed`, "Couldn't start". */
export function failRunStart(
  activity: TaskActivity,
  runId: string,
  error: RunError,
  ctx: EngineContext,
): TaskActivity {
  return updateRun(activity, runId, (run) => finishRun(run, "failed", ctx, error));
}

/** "User presses Stop": `running` or `waiting` to `stopping`; pending cards close as cancelled. */
export function requestStop(activity: TaskActivity, runId: string, now: number): TaskActivity {
  return updateRun(activity, runId, (run) => {
    if (run.state !== "running" && run.state !== "waiting") return run;
    return {
      ...run,
      state: "stopping",
      stopRequestedAt: now,
      stopError: null,
      pendingCards: [],
      suspendedCards: [...run.suspendedCards, ...run.pendingCards],
    };
  });
}

/**
 * The stop request itself failed (no write access, or the gateway refused it):
 * the run goes on as it was, `waiting` again with its pending cards restored if
 * it had any. This is the one transition outside the §5.6 table; without it a
 * run would show "Stopping…" forever.
 */
export function revertStop(activity: TaskActivity, runId: string, error: string): TaskActivity {
  return updateRun(activity, runId, (run) =>
    run.state === "stopping"
      ? {
          ...run,
          state: run.suspendedCards.length > 0 ? "waiting" : "running",
          pendingCards: [...run.suspendedCards, ...run.pendingCards],
          suspendedCards: [],
          stopRequestedAt: null,
          ...(run.turnLimit === undefined ? {} : { turnLimit: 0 }),
          stopError: error,
        }
      : run,
  );
}

/**
 * A Stop whose first abort had not gone is withdrawn before it went: a run still stopping goes
 * on as `revertStop` leaves it; one settled stopped with no known outcome keeps that inference,
 * unconfirmed, but no read that names it later sends its abort.
 */
export function retireStopIntent(
  activity: TaskActivity,
  runId: string,
  error: string,
): TaskActivity {
  const reverted = revertStop(activity, runId, error);
  return updateRun(reverted, runId, (run) =>
    run.state === "stopped" && !run.outcomeKnown && run.stopRequestedAt !== null
      ? { ...run, stopRequestedAt: null }
      : run,
  );
}

/**
 * A steer was sent into the active run, and the gateway answered with a run id
 * of the steer's own. Whether it joined that run is known only from what comes
 * under that id (`steerOwnRun`); until then its bare acknowledgement is not
 * shown as a run. A steer leaves pending approvals and questions pending
 * (capability map, run behavior), so the joined run's state does not change here.
 */
export function registerSteerAlias(
  activity: TaskActivity,
  aliasId: string,
  targetId: string,
): TaskActivity {
  if (aliasId === targetId) return activity;
  // Its events or a history read may have come first: a run showing something of its own is its
  // own run, and no alias is recorded; an empty one (the bare acknowledgement, or history's
  // in-flight id with nothing under it) is only the steer, and goes.
  const shown = findRun(activity, aliasId);
  if (
    shown &&
    (shown.steps.length > 0 ||
      shown.text ||
      shown.origin === "local" ||
      // The gateway's events reported its start: a run of its own, if nothing of it shows yet.
      (shown.origin === "gateway" && shown.reportedStartAt !== null))
  )
    return activity;
  return {
    ...activity,
    runs: shown ? activity.runs.filter((run) => run !== shown) : activity.runs,
    steerAliases: { ...activity.steerAliases, [aliasId]: targetId },
  };
}

/**
 * The gateway ran a send's turn under an id of its own (a turn it took from its
 * queue): it reports `run_status` under that id, and the turn's lifecycle and
 * end under the send's id, `clientRunId`. The two are one run: the gateway's id
 * becomes a queue alias of the send's run. A run already shown under the
 * gateway's id is folded in: dropped when it holds nothing, or renamed when the
 * send's run is not shown yet.
 */
export function registerRunAlias(
  activity: TaskActivity,
  gatewayRunId: string,
  clientRunId: string,
): TaskActivity {
  if (gatewayRunId === clientRunId || activity.queueAliases[gatewayRunId] === clientRunId)
    return activity;
  const shown = findRun(activity, gatewayRunId);
  let runs = activity.runs;
  if (shown && shown.origin === "gateway") {
    if (shown.steps.length === 0 && !shown.text) runs = runs.filter((run) => run !== shown);
    else if (!findRun(activity, clientRunId))
      runs = runs.map((run) => (run === shown ? { ...run, id: clientRunId } : run));
  }
  return {
    ...activity,
    runs,
    queueAliases: { ...activity.queueAliases, [gatewayRunId]: clientRunId },
  };
}

/**
 * The pairs a history page shows of a queued turn's two ids, read from the page alone,
 * whatever this client holds (a reconnect that missed the pairing frame, or a transcript
 * built from history only): a user row keyed `<send id>:user` (OpenClaw 2026.10.6) followed
 * by rows under a run id the page has not shown before. A steer's user row is followed by
 * the rows of the run it was sent into, which came before it, and an ordinary turn's by
 * rows under the send's own id: neither pairs. Nor does a failure's row, whose place proves nothing.
 *
 * A place pairs only when no other message on the page could own those rows: every earlier send
 * on it has rows of its own (or joined a run as a steer), and no message with no key is still
 * without rows after it. Two quick sends can put the first one's reply after the second's prompt:
 * that reply is then paired by a key or the gateway's own pairing, or by nothing, never by its
 * place (#686).
 */
export function historyQueuePairs(
  messages: unknown,
): Array<[gatewayRunId: string, clientRunId: string]> {
  const pairs: Array<[string, string]> = [];
  // Run ids the page has shown so far, sends and their rows alike.
  const seen = new Set<string>();
  // Sends on the page with no rows of their own yet, and whether a message with no key has no rows
  // after it yet.
  const waiting = new Set<string>();
  let unkeyed = false;
  let sendId: string | null = null;
  const rows = Array.isArray(messages) ? messages : [];
  // The runs a message from another session started (`interSessionStart`): each is that message's
  // own, never a queued send's under another id. Neither the message's row, which names the run on
  // some gateways, nor any row of that run is evidence of a pair.
  const startedElsewhere = new Set<string>();
  for (const entry of rows) {
    const message = asRecord(entry);
    const started = message ? interSessionStart(message) : null;
    if (started !== null) startedElsewhere.add(started);
  }
  for (const entry of rows) {
    const message = asRecord(entry);
    if (!message) continue;
    if (message.role === "user") {
      const key = rowIdempotencyKey(message);
      sendId = key?.endsWith(":user") ? key.slice(0, -":user".length) : null;
      if (sendId) {
        seen.add(sendId);
        waiting.add(sendId);
      } else unkeyed = true;
      continue;
    }
    if (interSessionStart(message) !== null) continue;
    const runId = str(meta(message).runId);
    if (!runId || startedElsewhere.has(runId)) continue;
    // A failure's row never pairs by its place: a later message may sit between the send and it,
    // and the failure, with its Try again, would then belong to that one. Only a key, or a pairing
    // the gateway names (`sessions.changed` `clientRunId`), gives a failure its message (#686).
    const failure =
      (message.role === "custom" && message.customType === RUN_FAILED_BEFORE_REPLY) ||
      str(message.stopReason) === "error";
    const alone = !unkeyed && waiting.size === 1;
    if (sendId && runId !== sendId && !seen.has(runId) && !failure && alone) {
      pairs.push([runId, sendId]);
      waiting.delete(sendId);
    }
    // A send followed at once by rows of a run shown before is a steer into it: no run of its own.
    if (sendId && seen.has(runId)) waiting.delete(sendId);
    waiting.delete(runId);
    seen.add(runId);
    // Rows came after a message with no key: they are its own, or it joined their run.
    unkeyed = false;
    sendId = null;
  }
  return pairs;
}

/**
 * The gateway's answer to a send names a run that is already over: a send it
 * aborted before the turn ran (`status: "timeout"`, `summary: "aborted"`,
 * from its abort of a send not yet registered), or a send it had already
 * finished (`ok`) or failed (`error`). No event of that run will follow, so the
 * answer settles it. Any other status (`started`, `in_flight`, `accepted`)
 * leaves it to the run's events.
 */
export function settleRunFromSendAnswer(
  activity: TaskActivity,
  runId: string,
  answer: RawRecord,
  ctx: EngineContext,
): TaskActivity {
  const status = str(answer.status);
  const endedAt = num(answer.endedAt) ?? ctx.now;
  return updateRun(activity, runId, (run) => {
    if (isTerminal(run.state) || run.state === "queued") return run;
    if (status === "timeout" && answer.summary === "aborted")
      return finishRun(run, "stopped", ctx, null, endedAt);
    if (status === "ok") return finishRun(run, "completed", ctx, null, endedAt);
    if (status === "error") {
      const message = str(answer.summary) ?? "The gateway reported an error.";
      const raw = rawEvent(ctx, run.id, "send-answer", answer);
      return finishRun(run, "failed", ctx, { message, kind: "gateway", raw }, endedAt);
    }
    return run;
  });
}

/**
 * Whether an active run under a steer's own id holds nothing of its own: no step, no reply text,
 * no pending card, no assistant row in history, no error, and no live `lifecycle start`. A run
 * built only from `chat.history`'s `inFlightRun` carries `startedAt` in `reportedStartAt`
 * (`origin: "history"`, `followed` unset), which OpenClaw 2026.10.6 populates from any admitted
 * steer's abort controller before the steer joins; that is not a turn of its own.
 */
function isEmptySteerRun(run: Run): boolean {
  return (
    isActive(run.state) &&
    run.steps.length === 0 &&
    !run.text &&
    run.pendingCards.length === 0 &&
    !run.ranInHistory &&
    run.error === null &&
    (run.reportedStartAt === null || (run.origin === "history" && run.followed === undefined))
  );
}

/**
 * #1723: a run kept under a steer's own id never outlives the run the steer joined. The gateway
 * acknowledges a joined steer with one bare `chat final` under the steer's id and nothing else
 * (OpenClaw 2026.10.6 and 2026.11.13); that acknowledgement is recorded in the joined run's
 * `steers` (`tookSteer`). Once that run has ended on the gateway's word (`outcomeKnown`), a run still
 * in flight under one of its steers' ids that holds nothing of its own (`isEmptySteerRun`) is only
 * the steer, and goes, with no line of its own. A steer the gateway ran as a turn of its own reports
 * its own live start (or has steps, text or history rows), and is never touched. Never on a timer.
 */
export function settleJoinedSteerRuns(runs: Run[]): Run[] {
  const joined = new Set<string>();
  for (const run of runs)
    if (isTerminal(run.state) && run.outcomeKnown)
      for (const steer of run.steers ?? []) joined.add(steer);
  if (joined.size === 0) return runs;
  const stray = (run: Run) => joined.has(run.id) && isEmptySteerRun(run);
  return runs.some(stray) ? runs.filter((run) => !stray(run)) : runs;
}

/**
 * #1723: OpenClaw 2026.10.6 registers every admitted steer in `chatAbortControllers` with a newer
 * `startedAtMs` than the run it steers into, so `chat.history` reports the steer's id as
 * `inFlightRun` (with no events or text) while the steer waits to join. Drop that empty
 * history-only run before merging while the run it steered into is active, or once the steer is
 * known to have joined or been withdrawn. A late steer that became its own turn after the joined
 * run ended (and never got a bare `chat final`) is kept.
 */
export function dropSteerInFlightRuns(
  fromHistory: Run[],
  activity: TaskActivity,
  inFlightRunId: string | null,
): Run[] {
  if (inFlightRunId === null) return fromHistory;
  const candidate = fromHistory.find((run) => run.id === inFlightRunId);
  if (!candidate || !isEmptySteerRun(candidate)) return fromHistory;
  const existing = findRun(activity, inFlightRunId);
  if (existing && !isEmptySteerRun(existing)) return fromHistory;
  const settled =
    activity.runs.some((run) => run.steers?.includes(inFlightRunId)) ||
    activity.outbox.some(
      (message) =>
        message.id === inFlightRunId &&
        (message.steer === "joined" || message.steer === "withdrawn"),
    );
  let activeTarget = false;
  if (!settled && Object.hasOwn(activity.steerAliases, inFlightRunId)) {
    const targetId = canonicalRunId(activity, activity.steerAliases[inFlightRunId]!);
    const fromTarget = fromHistory.find((run) => run.id === targetId);
    const liveTarget = findRun(activity, targetId);
    const ended =
      (fromTarget !== undefined && isTerminal(fromTarget.state) && fromTarget.outcomeKnown) ||
      (liveTarget !== undefined && isTerminal(liveTarget.state) && liveTarget.outcomeKnown);
    activeTarget =
      !ended &&
      ((liveTarget !== undefined && isActive(liveTarget.state)) ||
        (fromTarget !== undefined && isActive(fromTarget.state)));
  }
  if (!settled && !activeTarget) return fromHistory;
  return fromHistory.filter((run) => run !== candidate);
}

function settleJoinedSteers(activity: TaskActivity): TaskActivity {
  const runs = settleJoinedSteerRuns(activity.runs);
  return runs === activity.runs ? activity : { ...activity, runs };
}

/**
 * The run a steer is an alias of keeps the steer's id, once the gateway took the steer in: under
 * the id it has now, through a rename to its send's id (`registerRunAlias`).
 */
function tookSteer(activity: TaskActivity, steerId: string): TaskActivity {
  const target = activity.steerAliases[steerId];
  if (target === undefined) return activity;
  return updateRun(activity, canonicalRunId(activity, target), (run) =>
    run.steers?.includes(steerId)
      ? run
      : { ...run, steers: [...(run.steers ?? []), steerId].slice(-MAX_STEERS_PER_RUN) },
  );
}

/** The run an event's id stands for: through the task's queue aliases, or itself. */
function canonicalRunId(activity: TaskActivity, runId: string): string {
  return activity.queueAliases[runId] ?? runId;
}

/**
 * An event under a steer's own run id. A bare acknowledgement (a `chat` final
 * with no message, all a joined steer gets) is dropped. Anything showing a run
 * of its own, an error that ends it included, removes the alias: the steer is a run of its own, kept under its
 * own id. Null when the event is to be dropped.
 */
function steerOwnRun(
  activity: TaskActivity,
  runId: string,
  event: "chat" | "agent",
  payload: RawRecord,
): TaskActivity | null {
  if (!Object.hasOwn(activity.steerAliases, runId)) return activity;
  const message = asRecord(payload.message);
  const own =
    event === "agent"
      ? ["lifecycle", "assistant", "thinking", "tool", "item", "command_output"].includes(
          str(payload.stream) ?? "",
        ) &&
        // A steer withdrawn before it ran ends aborted with no start of its own: not a run.
        !(payload.stream === "lifecycle" && asRecord(payload.data)?.aborted === true)
      : payload.state === "delta"
        ? contentText(message?.content) !== "" || typeof payload.deltaText === "string"
        : // An error ends a run of its own: a joined steer is acknowledged by a bare final only.
          payload.state === "error" || (message !== null && contentText(message.content) !== "");
  if (!own) return null;
  const steerAliases = { ...activity.steerAliases };
  delete steerAliases[runId];
  return { ...activity, steerAliases };
}

// Questions -----------------------------------------------------------------------

function mapQuestionItems(value: unknown): QuestionItem[] {
  return (Array.isArray(value) ? value : []).flatMap((entry) => {
    const item = asRecord(entry);
    const id = str(item?.questionId);
    if (!item || !id) return [];
    const options = (Array.isArray(item.options) ? item.options : []).flatMap((option, index) => {
      const record = asRecord(option);
      const label = str(record?.label);
      return label
        ? [{ index, label, description: str(record?.description), value: str(record?.value) }]
        : [];
    });
    return [
      {
        id,
        header: typeof item.header === "string" ? item.header : "",
        question: typeof item.question === "string" ? item.question : "",
        // The first options, by their place; the rest are counted, never renumbered.
        options: options.slice(0, MAX_QUESTION_OPTIONS),
        optionsOmitted: Math.max(0, options.length - MAX_QUESTION_OPTIONS),
        multiSelect: item.multiSelect === true,
        allowsOther: item.isOther === true,
      },
    ];
  });
}

/** Question fields the ordinary ask-user card has no way to show or answer (`QuestionSchema`). */
const UNORDINARY_QUESTION_FIELDS = [
  "url",
  "presentation",
  "resource",
  "answerFormat",
  "defaultAnswers",
  "isSecret",
  "secretStore",
  "secretStoreExisting",
] as const;

/**
 * Whether a question record holds only ordinary ask-user questions: one to
 * three questions, each with two to four options that are a label and
 * optionally a description and nothing else, and none of a link, a form
 * presentation, a resource, a lines format, an empty-answer allowance,
 * default answers or a secret. Such a record is answerable on the ordinary
 * card; any other is shown readable and is not answerable there.
 */
export function isOrdinaryQuestionRecord(record: RawRecord): boolean {
  const questions = record.questions;
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 3) return false;
  return questions.every((entry) => {
    const question = asRecord(entry);
    if (!question || !str(question.questionId)) return false;
    // `false` for a flag, or an empty default list, asks for nothing.
    const plain = UNORDINARY_QUESTION_FIELDS.every(
      (field) =>
        question[field] === undefined ||
        question[field] === false ||
        (field === "defaultAnswers" &&
          Array.isArray(question[field]) &&
          (question[field] as unknown[]).length === 0),
    );
    if (!plain || question.allowEmpty === true) return false;
    const options = question.options;
    if (!Array.isArray(options) || options.length < 2 || options.length > 4) return false;
    return options.every((each) => {
      const option = asRecord(each);
      if (!option || !str(option.label)) return false;
      return Object.keys(option).every(
        (key) =>
          key === "label" ||
          (key === "description" &&
            (option.description === undefined || typeof option.description === "string")),
      );
    });
  });
}

function readAnswers(value: unknown): Record<string, string[]> | null {
  const answers = asRecord(asRecord(value)?.answers);
  if (!answers) return null;
  const out: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(answers)) {
    if (Array.isArray(list))
      out[key] = list.filter((each): each is string => typeof each === "string");
  }
  return out;
}

/**
 * `question.requested`, or a pending record from `question.list`: the card
 * shows, and its run goes from `running` to `waiting`.
 */
export function applyQuestionRequested(
  activity: TaskActivity,
  record: RawRecord,
  ctx: EngineContext,
): TaskActivity {
  const id = str(record.id);
  if (!id || (record.status !== undefined && record.status !== "pending")) return activity;
  const runId = str(record.runId);
  const existing = activity.questions.find((question) => question.id === id);
  // A settled question stays settled, and an ended run takes no new question:
  // a late or repeated event must never make either actionable again. A run
  // remembers the questions it settled among its closed cards, also where the
  // question itself is not kept (a recipient's run in a task nobody has open).
  if (existing && existing.status !== "pending") return activity;
  if (!existing && questionSettled(activity, id)) return activity;
  const known = runId ? findRun(activity, runId) : undefined;
  // An ended run takes no question; that one was asked still says it started.
  if (known && isTerminal(known.state))
    return noteLateStart(activity, known, (run) => ({
      ...run,
      pendingCards: [...run.pendingCards, { id, kind: "question", since: null }],
    }));
  if (
    !existing &&
    activity.questions.filter((question) => question.status === "pending").length >=
      MAX_PENDING_QUESTIONS_PER_TASK
  ) {
    // Not kept, and said so; the next `question.list` read brings it back once one settles.
    return { ...activity, questionsOmitted: activity.questionsOmitted + 1 };
  }
  const card: QuestionCard = {
    id,
    runId,
    status: "pending",
    questions: mapQuestionItems(record.questions),
    createdAt: num(record.createdAtMs),
    expiresAt: num(record.expiresAtMs),
    answers: null,
    submitting: existing?.submitting ?? false,
    error: existing?.error ?? null,
    raw: record,
    ordinary: isOrdinaryQuestionRecord(record),
    sent: existing?.sent ?? null,
    settledBy: [],
  };
  let next: TaskActivity = {
    ...activity,
    questions: existing
      ? activity.questions.map((question) => (question.id === id ? card : question))
      : [...activity.questions, card],
  };
  if (!runId) return next;
  const run = findRun(next, runId);
  if (run && (isTerminal(run.state) || run.state === "stopping")) return next;
  next = ensureRun(next, runId, ctx);
  return updateRun(next, runId, (current) => {
    if (current.pendingCards.some((pending) => pending.id === id)) return current;
    return {
      ...current,
      state: "waiting",
      pendingCards: [
        ...current.pendingCards,
        { id, kind: "question", since: card.createdAt ?? ctx.now },
      ],
    };
  });
}

/**
 * A question in a session nobody here has open, whose run this client follows
 * as a recipient's: the run waits on it, holding only the card's id; the
 * question itself is not kept.
 */
export function foreignQuestionRequested(
  activity: TaskActivity,
  record: RawRecord,
  ctx: EngineContext,
): TaskActivity {
  const next = applyQuestionRequested(activity, record, ctx);
  return next.questions.length > 0 ? { ...next, questions: [] } : next;
}

/** The runs that hold a question known only by its id (`questionMarkers`). */
export function runsWithQuestionMarkers(activity: TaskActivity): Run[] {
  const ids = new Set(questionMarkers(activity));
  return activity.runs.filter((run) =>
    [...run.pendingCards, ...run.suspendedCards].some(
      (card) => card.kind === "question" && ids.has(card.id),
    ),
  );
}

/**
 * Questions a task's runs wait on that the task holds no record of: a run that
 * waited on a question while nobody here had its task open keeps only the
 * card's id, and keeps it when the task is opened. Each settles through the
 * same rules as a question with its record: `question.resolved`, or a
 * `question.list` read that no longer lists it.
 */
export function questionMarkers(activity: TaskActivity): string[] {
  return activity.runs.flatMap((run) =>
    [...run.pendingCards, ...run.suspendedCards]
      .filter(
        (card) =>
          card.kind === "question" &&
          !activity.questions.some((question) => question.id === card.id),
      )
      .map((card) => card.id),
  );
}

/** That question settled: its run goes on. */
export function foreignQuestionResolved(activity: TaskActivity, payload: RawRecord): TaskActivity {
  const id = str(payload.id);
  if (!id || !activity.runs.some((run) => run.pendingCards.some((card) => card.id === id))) {
    return activity;
  }
  const reason: CardCloseReason =
    payload.status === "answered"
      ? "answered"
      : payload.status === "expired"
        ? "expired"
        : payload.status === "cancelled"
          ? "dismissed"
          : "closed";
  return { ...activity, runs: activity.runs.map((run) => closeCard(run, id, reason)) };
}

/** Whether a run of the task settled this question: it is among the run's closed cards. */
export function questionSettled(activity: TaskActivity, id: string): boolean {
  return activity.runs.some((run) =>
    run.closedCards.some((card) => card.kind === "question" && card.id === id),
  );
}

function closeCard(run: Run, cardId: string, reason: CardCloseReason): Run {
  const suspended = run.suspendedCards.find((each) => each.id === cardId);
  if (suspended) {
    return {
      ...run,
      suspendedCards: run.suspendedCards.filter((each) => each !== suspended),
      closedCards: [...run.closedCards, { ...suspended, reason }],
    };
  }
  const card = run.pendingCards.find((pending) => pending.id === cardId);
  if (!card) return run;
  const pendingCards = run.pendingCards.filter((pending) => pending !== card);
  return {
    ...run,
    state: run.state === "waiting" && pendingCards.length === 0 ? "running" : run.state,
    pendingCards,
    closedCards: [...run.closedCards, { ...card, reason }],
  };
}

/**
 * `question.resolved` (or the answer to this client's own `question.resolve`).
 * Answered, dismissed or expired, the bot carries on: the run returns to
 * `running` once no other card is pending. A question cancelled by Stop is
 * already closed as cancelled on its run.
 */
/**
 * A question settled. `record` is what the gateway sent that says so, kept
 * as the evidence; an outcome this client applied from its own answer has none.
 */
export function applyQuestionResolved(
  activity: TaskActivity,
  payload: RawRecord,
  record?: SettlingRecord,
): TaskActivity {
  const id = str(payload.id);
  const question = id ? activity.questions.find((each) => each.id === id) : undefined;
  if (!id || !question) return activity;
  const run = question.runId ? findRun(activity, question.runId) : undefined;
  const stopped = run !== undefined && (run.state === "stopping" || run.state === "stopped");
  const status: QuestionStatus =
    payload.status === "answered"
      ? "answered"
      : payload.status === "expired"
        ? "expired"
        : payload.status === "cancelled"
          ? stopped
            ? "cancelled"
            : "dismissed"
          : "closed";
  let next: TaskActivity = {
    ...activity,
    questions: activity.questions.map((each) =>
      each.id === id
        ? {
            ...each,
            status,
            answers: readAnswers(payload.answers) ?? each.answers,
            submitting: false,
            error: null,
            settledBy: record ? withRecords(each.settledBy, [record]) : each.settledBy,
          }
        : each,
    ),
  };
  if (run && status !== "cancelled") {
    const reason: CardCloseReason = status === "closed" ? "closed" : status;
    next = updateRun(next, run.id, (current) => closeCard(current, id, reason));
  }
  return next;
}

/**
 * Questions still pending when their run has ended are no longer actionable:
 * the run cannot take an answer. Idempotent.
 */
export function settleQuestionsOfEndedRuns(activity: TaskActivity): TaskActivity {
  let changed = false;
  const questions = activity.questions.map((question) => {
    if (question.status !== "pending" || !question.runId) return question;
    const run = findRun(activity, question.runId);
    // Only an end the gateway established closes it; an inferred one leaves it to the gateway.
    if (!run || !isTerminal(run.state) || !run.outcomeKnown) return question;
    changed = true;
    return { ...question, status: "closed" as const, submitting: false };
  });
  return changed ? { ...activity, questions } : activity;
}

/** An answer or dismissal is being sent, or failed. */
export function markQuestion(
  activity: TaskActivity,
  id: string,
  patch: Pick<QuestionCard, "submitting" | "error"> & Partial<Pick<QuestionCard, "sent">>,
): TaskActivity {
  return {
    ...activity,
    questions: activity.questions.map((question) =>
      question.id === id ? { ...question, ...patch } : question,
    ),
  };
}

/** After a reload: pending questions the gateway no longer lists were settled elsewhere. */
export function settleMissingQuestions(
  activity: TaskActivity,
  pendingIds: Set<string>,
  /** Ids pending when the list was asked for; one that arrived since is never settled by it. */
  pendingBefore?: ReadonlySet<string>,
): TaskActivity {
  let next = activity;
  for (const question of activity.questions) {
    if (
      question.status === "pending" &&
      !pendingIds.has(question.id) &&
      (pendingBefore === undefined || pendingBefore.has(question.id))
    ) {
      next = applyQuestionResolved(next, { id: question.id, status: "closed" });
    }
  }
  for (const id of questionMarkers(activity)) {
    if (!pendingIds.has(id) && (pendingBefore === undefined || pendingBefore.has(id))) {
      next = foreignQuestionResolved(next, { id, status: "closed" });
    }
  }
  return next;
}

// Outbox ---------------------------------------------------------------------------

export function updateMessage(
  activity: TaskActivity,
  id: string,
  patch: Partial<OutgoingMessage>,
): TaskActivity {
  return {
    ...activity,
    outbox: activity.outbox.map((message) =>
      message.id === id ? { ...message, ...patch } : message,
    ),
  };
}

export function removeMessage(activity: TaskActivity, id: string): TaskActivity {
  return { ...activity, outbox: activity.outbox.filter((message) => message.id !== id) };
}

// Live events ---------------------------------------------------------------------

export type ApplyResult = { activity: TaskActivity };

/** Keep a settled preflight reason when the other terminal event gave a generic error. */
function withComputerUseReason(
  activity: TaskActivity,
  run: Run,
  reason: unknown,
  ctx: EngineContext,
  holds: RunErrorRaw["holds"],
  payload: RawRecord,
): TaskActivity {
  if (
    !neverRan(run) ||
    notRunCause(run.error?.message)?.kind === "computer-use-timeout" ||
    typeof reason !== "string" ||
    notRunCause(reason)?.kind !== "computer-use-timeout"
  )
    return activity;
  const error = {
    ...run.error,
    message: reason,
    kind: run.error?.kind ?? null,
    raw: rawEvent(ctx, run.id, holds, payload),
  };
  return replaceRun(activity, { ...run, error: capRunError(error, ctx) });
}

/**
 * A `chat` event for this task. `projectedText` is the visible text of the
 * message snapshot after the client package's stream projection merged deltas.
 */
export function applyChatEvent(
  activity: TaskActivity,
  payload: RawRecord,
  projectedText: string | null,
  ctx: EngineContext,
): TaskActivity {
  return settleJoinedSteers(applyChatEventTo(activity, payload, projectedText, ctx));
}

function applyChatEventTo(
  activity: TaskActivity,
  payload: RawRecord,
  projectedText: string | null,
  ctx: EngineContext,
): TaskActivity {
  const raw = str(payload.runId);
  if (!raw) return activity;
  const runId = canonicalRunId(activity, raw);
  const own = steerOwnRun(activity, runId, "chat", payload);
  // The bare final is the gateway's word that the steer joined the run (its id is the message's).
  if (!own) {
    if (payload.state !== "final") return activity;
    const joined = tookSteer(updateMessage(activity, runId, { steer: "joined" }), runId);
    const stray = findRun(joined, runId);
    return stray && isEmptySteerRun(stray)
      ? { ...joined, runs: joined.runs.filter((run) => run !== stray) }
      : joined;
  }
  activity = own;
  const existing = findRun(activity, runId);
  const state = payload.state;
  if (existing && isTerminal(existing.state)) {
    // An end this client only inferred gives way to the end the gateway sends.
    const ends = state === "final" || state === "aborted" || state === "error";
    if (existing.outcomeKnown || !ends) {
      // Reply text after the end still says the run started.
      const text =
        state === "delta" || state === "final"
          ? (projectedText ?? contentText(asRecord(payload.message)?.content))
          : "";
      if (state === "error")
        return withComputerUseReason(
          activity,
          existing,
          payload.errorMessage,
          ctx,
          "chat-event",
          payload,
        );
      return noteLateStart(activity, existing, (run) => ({ ...run, text: text || run.text }));
    }
    activity = replaceRun(activity, reopenInferred(existing));
  }
  let next = ensureRun(activity, runId, ctx);
  next = updateRun(next, runId, (run) => {
    switch (state) {
      case "status":
        return { ...run, phase: str(payload.phase) ?? run.phase };
      case "delta": {
        if (run.textSource === "agent") return run;
        // Text already cut to its bound is not followed further; the transcript holds it whole.
        if (run.cut?.includes("text")) return run;
        const text = projectedText ?? run.text;
        return closeReasoning({ ...run, textSource: "chat", text }, ctx, ctx.now);
      }
      case "final": {
        const finalText = contentText(asRecord(payload.message)?.content);
        const withText =
          run.textSource === "agent"
            ? run
            : { ...run, textSource: "chat" as const, text: finalText || run.text };
        return finishRun({ ...withText, textComplete: true }, "completed", ctx);
      }
      case "aborted":
        return finishRun({ ...run, ending: endingOf(payload, run.ending) }, "stopped", ctx);
      case "error": {
        const ended = { ...run, ending: endingOf(payload, run.ending) };
        const reason = failoverReasonOf(payload.errorDetail);
        const error: RunError = {
          message: runErrorWords(str(payload.errorMessage) ?? "The run failed."),
          kind: str(payload.errorKind),
          ...(reason ? { reason } : {}),
          raw: rawEvent(ctx, run.id, "chat-event", payload),
          ...(payload.suppressErrorNotice === true ? { quiet: true as const } : {}),
        };
        return error.quiet
          ? endMarkedQuiet(ended, ctx, error, ctx.now)
          : finishRun(ended, "failed", ctx, error);
      }
      default:
        return run;
    }
  });
  return next;
}

/** An `agent` event for this task. */
export function applyAgentEvent(
  activity: TaskActivity,
  payload: RawRecord,
  ctx: EngineContext,
): ApplyResult {
  const applied = applyAgentEventTo(activity, payload, ctx);
  const settled = settleJoinedSteers(applied.activity);
  return settled === applied.activity ? applied : { ...applied, activity: settled };
}

function applyAgentEventTo(
  activity: TaskActivity,
  payload: RawRecord,
  ctx: EngineContext,
): ApplyResult {
  const raw = str(payload.runId);
  const stream = str(payload.stream);
  const data = asRecord(payload.data) ?? {};
  if (!raw || !stream) return { activity };
  const runId = canonicalRunId(activity, raw);
  const own = steerOwnRun(activity, runId, "agent", payload);
  if (!own) return { activity };
  activity = own;
  const existing = findRun(activity, runId);
  const seq = num(payload.seq);
  // A repeated or older frame is dropped. Forward jumps are normal: the gateway
  // coalesces assistant and thinking frames after numbering them, so they are
  // not taken as loss; loss is the connection-level frame gap.
  if (existing && seq !== null && existing.lastSeq !== null && seq <= existing.lastSeq)
    return { activity };
  const ts = num(payload.ts) ?? ctx.now;
  const apply = (run: Run, ctx: EngineContext): Run => {
    switch (stream) {
      case "lifecycle":
        return applyLifecycle(run, data, ts, ctx);
      case "run_status": {
        const phase = str(data.phase) ?? run.phase;
        // The gateway retries a failed model request by itself and says which attempt (F-082).
        const attempt = num(data.attempt);
        const of = num(data.maxAttempts);
        const retry =
          phase === "retrying" && attempt !== null && of !== null
            ? { attempt, of, reason: str(data.reason) }
            : undefined;
        const { retry: _was, ...rest } = run;
        return retry ? { ...rest, phase, retry } : { ...rest, phase };
      }
      case "thinking":
        return applyThinking(run, data, payload, ts, ctx);
      case "assistant":
        return applyAssistant(run, data, ts, ctx);
      case "tool":
        return applyTool(run, data, ts, ctx);
      case "item":
        return applyItem(run, data, ts, ctx);
      case "command_output":
        return applyCommandOutput(run, data);
      default:
        return run;
    }
  };
  const replacement = stream === "tool" && data.phase === "result" && data.replace === true;
  if (existing && isTerminal(existing.state) && !replacement) {
    // An end this client only inferred gives way to the end the gateway sends.
    const ends = stream === "lifecycle" && (data.phase === "end" || data.phase === "error");
    if (existing.outcomeKnown || !ends) {
      const observed = noteLateStart(activity, existing, (run) =>
        apply(run, { ...ctx, raw: new RawTable() }),
      );
      return {
        activity:
          // The same terminal test as either order: a settled or exhausted-fallback error.
          stream === "lifecycle" && data.phase === "error" && isDefinitiveLifecycleError(data)
            ? withComputerUseReason(
                observed,
                findRun(observed, existing.id) ?? existing,
                lifecycleErrorText(data),
                ctx,
                "lifecycle-data",
                data,
              )
            : observed,
      };
    }
    activity = replaceRun(activity, reopenInferred(existing));
  }

  let next = ensureRun(activity, runId, ctx);
  next = updateRun(next, runId, (run) => {
    if (seq !== null && (run.lastSeq === null || seq > run.lastSeq)) run = { ...run, lastSeq: seq };
    // The model answered again: a retry it was waiting on is over.
    if (run.retry && (stream === "assistant" || stream === "thinking" || stream === "tool")) {
      const { retry: _over, ...rest } = run;
      run = rest;
    }
    return apply(run, ctx);
  });
  return { activity: next };
}

/**
 * An event an ended run takes nothing more from may still show the run started (`startSeen`): a
 * lifecycle error saying the provider started, arriving after the `chat` error, or a step, reply
 * text, a preamble or a card arriving after the end. The run keeps that (`startSaid`): evidence
 * that it started is never lost to the order events came in (#686). The event is tried on a copy,
 * as if the run were still going, with a raw table of its own, so nothing else of it is kept.
 */
function noteLateStart(activity: TaskActivity, run: Run, apply: (run: Run) => Run): TaskActivity {
  if (run.startSaid || startSeen(run)) return activity;
  if (!startSeen(apply({ ...run, state: "running" }))) return activity;
  return replaceRun(activity, { ...run, startSaid: true });
}

function applyLifecycle(run: Run, data: RawRecord, ts: number, ctx: EngineContext): Run {
  switch (data.phase) {
    case "start":
      return {
        ...run,
        startedAt: num(data.startedAt) ?? run.startedAt ?? ts,
        reportedStartAt: num(data.startedAt) ?? ts,
        // Followed from its start only when nothing of it came before.
        ...(!run.followed && run.steps.length === 0 && run.textItemId === null
          ? { followed: { call: null, items: 0 } }
          : {}),
      };
    case "model": {
      // Each model call starts a new reasoning segment, and a new message: text still streaming
      // and not placed beside a call is an earlier message's.
      const earlier = run.textItemId !== null && !textPlaced(run);
      return closeReasoning(
        { ...run, model: str(data.model) ?? run.model, ...(earlier ? { textEarlier: true } : {}) },
        ctx,
        ts,
      );
    }
    case "waiting-approval": {
      if (run.state !== "running" && run.state !== "waiting") return run;
      const id =
        str(data.approvalId) ??
        str(data.id) ??
        `lifecycle:${run.pendingCards.length + run.closedCards.length + 1}`;
      if (run.pendingCards.some((card) => card.id === id)) return { ...run, state: "waiting" };
      return {
        ...run,
        state: "waiting",
        pendingCards: [...run.pendingCards, { id, kind: "approval", since: ts }],
      };
    }
    case "approval-resolved": {
      // Without an id, only a stand-in from `waiting-approval` can be closed here;
      // an approval record is closed by its own resolved event.
      const id = str(data.approvalId) ?? str(data.id);
      const card = id
        ? run.pendingCards.find((each) => each.id === id)
        : run.pendingCards.find((each) => each.id.startsWith("lifecycle:"));
      if (!card) return run;
      const pendingCards = run.pendingCards.filter((each) => each !== card);
      return {
        ...run,
        state: run.state === "waiting" && pendingCards.length === 0 ? "running" : run.state,
        pendingCards,
        closedCards: [...run.closedCards, { ...card, reason: "resolved" }],
      };
    }
    case "end": {
      run = { ...run, ending: endingOf(data, run.ending) };
      return terminalFromLifecycle(run, "end", data, num(data.endedAt) ?? ts, ctx);
    }
    case "error": {
      if (data.aborted !== true && !isDefinitiveLifecycleError(data)) {
        // An attempt failed and the gateway may retry or fall back: the run goes on.
        const text = str(data.error) ?? str(asRecord(data.error)?.message) ?? "An attempt failed.";
        const message = capError(ctx.scrub?.(text) ?? text);
        return {
          ...run,
          attemptErrors: [...run.attemptErrors, message].slice(-MAX_ATTEMPT_ERRORS),
          // The attempt reached the provider: the run started, whatever ends it.
          ...(data.providerStarted === true ? { startSaid: true as const } : {}),
        };
      }
      run = { ...run, ending: endingOf(data, run.ending) };
      return terminalFromLifecycle(run, "error", data, ts, ctx);
    }
    default:
      return run;
  }
}

const TIMEOUT_PHASES = new Set(["queue", "preflight", "provider", "post_turn", "gateway_draining"]);
const HARD_TIMEOUT_PHASES = new Set(["preflight", "provider", "post_turn"]);

type TerminalReason =
  | "completed"
  | "hard_timeout"
  | "timed_out"
  | "superseded"
  | "cancelled"
  | "aborted"
  | "blocked"
  | "abandoned"
  | "failed";

/**
 * The gateway's own reading of a terminal lifecycle event
 * (`resolveAgentRunLifecycleTerminalFacts` and `resolveAgentRunTerminalFacts`
 * in OpenClaw 2026.10.6), reduced to what the run table needs.
 */
export function classifyLifecycleTerminal(phase: "end" | "error", data: RawRecord): TerminalReason {
  const stopReason = str(data.stopReason);
  const timeoutPhase =
    typeof data.timeoutPhase === "string" && TIMEOUT_PHASES.has(data.timeoutPhase.trim())
      ? data.timeoutPhase.trim()
      : null;
  const status = str(data.status)?.toLowerCase() ?? null;
  const timedOut =
    stopReason === "timeout" ||
    timeoutPhase !== null ||
    status === "timeout" ||
    status === "timed_out";
  const aborted = data.aborted === true || status === "aborted";
  const cancellationStatus =
    status === "cancelled" ||
    status === "canceled" ||
    status === "aborted" ||
    status === "superseded";
  const cancelled = cancellationStatus || aborted;
  const failed =
    phase === "error" || status === "error" || status === "failed" || stopReason === "error";
  const isAbortReason = (value: string | null) => value === "aborted" || value === "restart";
  const isCancelReason = (value: string | null) => value === "rpc" || value === "stop";
  const normalized =
    !timedOut &&
    cancelled &&
    !isAbortReason(stopReason) &&
    !isCancelReason(stopReason) &&
    stopReason !== "superseded" &&
    (stopReason === null || cancellationStatus)
      ? aborted
        ? "aborted"
        : "stop"
      : stopReason;
  const factStatus = timedOut ? "timeout" : cancelled || failed ? "error" : "ok";
  const liveness = str(data.livenessState)?.trim().toLowerCase() ?? null;
  const restart = normalized === "restart";
  const providerStarted = typeof data.providerStarted === "boolean" ? data.providerStarted : null;
  const hardTimeout =
    (timeoutPhase !== null && HARD_TIMEOUT_PHASES.has(timeoutPhase)) ||
    (!restart && factStatus === "timeout" && providerStarted === true);
  const cancelledFact = restart || (factStatus !== "ok" && isCancelReason(normalized));
  if (hardTimeout) return "hard_timeout";
  if (normalized === "superseded") return "superseded";
  if (liveness === "blocked") return "blocked";
  if (isAbortReason(normalized) && !restart) return "aborted";
  if (cancelledFact) return "cancelled";
  if (liveness === "abandoned") return "abandoned";
  if (factStatus === "timeout") return "timed_out";
  if (factStatus === "error") return "failed";
  return "completed";
}

/** A lifecycle error ends the run only when the gateway says it is definitive (`isDefinitiveRunLifecycle`). */
export function isDefinitiveLifecycleError(data: RawRecord): boolean {
  return (
    data.executionSettled === true ||
    data.fallbackExhaustedFailure === true ||
    classifyLifecycleTerminal("error", data) !== "failed"
  );
}

/** A lifecycle event's error, sent as text or as `{ message }`: read the same whenever it arrives. */
function lifecycleErrorText(data: RawRecord): string | null {
  const text = str(data.error) ?? str(asRecord(data.error)?.message);
  return text === null ? null : runErrorWords(text);
}

function terminalFromLifecycle(
  run: Run,
  phase: "end" | "error",
  data: RawRecord,
  at: number,
  ctx: EngineContext,
): Run {
  const reason = classifyLifecycleTerminal(phase, data);
  const message = lifecycleErrorText(data) ?? (phase === "error" ? "The run failed." : null);
  switch (reason) {
    case "completed":
      return finishRun(run, "completed", ctx, null, at);
    case "superseded":
    case "cancelled":
    case "aborted":
      return finishRun(run, "stopped", ctx, null, at);
    case "hard_timeout":
    case "timed_out":
      return finishRun(
        run,
        "failed",
        ctx,
        {
          message: message ?? "The run timed out.",
          kind: "timeout",
          raw: rawEvent(ctx, run.id, "lifecycle-data", data),
        },
        at,
      );
    case "blocked":
    case "abandoned":
    case "failed": {
      const error: RunError = {
        message: message ?? "The run failed.",
        kind: reason,
        raw: rawEvent(ctx, run.id, "lifecycle-data", data),
        ...(data.suppressErrorNotice === true ? { quiet: true as const } : {}),
      };
      return error.quiet
        ? endMarkedQuiet(run, ctx, error, at)
        : finishRun(run, "failed", ctx, error, at);
    }
  }
}

/**
 * The gateway's `agent.wait` record of a run, asked with no wait. A record of a run that ended
 * (`ok`, `error`, or a `timeout` with an end, as OpenClaw 2026.10.6's `isTerminalAgentWaitTimeout`
 * reads it) settles the run as its terminal lifecycle event would. A bare `timeout` (the run is
 * still going, or the gateway does not know it) and `pending` (still queued) leave it as it is.
 */
export function settleRunFromWait(
  activity: TaskActivity,
  runId: string,
  answer: RawRecord,
  ctx: EngineContext,
): TaskActivity {
  const status = str(answer.status);
  const ended =
    status === "ok" ||
    status === "error" ||
    (status === "timeout" &&
      answer.pendingError !== true &&
      (num(answer.endedAt) !== null ||
        str(answer.stopReason) !== null ||
        str(answer.livenessState) !== null ||
        classifyLifecycleTerminal("end", answer) === "hard_timeout"));
  if (!ended) return activity;
  // OpenClaw reads a run its revoked access cut short as aborted (`resolveAgentRunWaitTerminalFacts`).
  const facts =
    status !== "ok" && str(answer.stopReason) === "auth-revoked"
      ? { ...answer, stopReason: "aborted" }
      : answer;
  return updateRun(activity, runId, (run) => {
    // An end established already is final; an inferred one gives way to the gateway's.
    if (run.state === "queued" || (isTerminal(run.state) && run.outcomeKnown)) return run;
    return terminalFromLifecycle(
      reopenInferred(run),
      status === "error" ? "error" : "end",
      facts,
      num(answer.endedAt) ?? ctx.now,
      ctx,
    );
  });
}

function endingOf(data: RawRecord, previous: RunEnding | null): RunEnding {
  return {
    stopReason: str(data.stopReason) ?? previous?.stopReason ?? null,
    timeoutPhase: str(data.timeoutPhase) ?? previous?.timeoutPhase ?? null,
    providerStarted:
      typeof data.providerStarted === "boolean"
        ? data.providerStarted
        : (previous?.providerStarted ?? null),
    status: str(data.status) ?? previous?.status ?? null,
  };
}

function applyThinking(
  run: Run,
  data: RawRecord,
  payload: RawRecord,
  ts: number,
  ctx: EngineContext,
): Run {
  const last = run.steps.at(-1);
  const delta = typeof data.delta === "string" ? data.delta : "";
  const cumulative = typeof data.text === "string" ? data.text : null;
  if (last && last.kind === "reasoning" && last.status === "running") {
    // Continuation is decided against the whole earlier text, by its length
    // and digest, never against the displayed prefix: a restart that shares
    // the first 16 000 characters is still a restart.
    const evidence = last.continuation;
    let next: Digest | null = null;
    if (cumulative === null) {
      next = evidence ? extendDigest(evidence, delta) : null;
    } else if (
      evidence &&
      cumulative.length >= evidence.length &&
      sameDigest(digestOf(cumulative.slice(0, evidence.length)), evidence)
    ) {
      next = extendDigest(evidence, cumulative.slice(evidence.length));
    }
    if (next) {
      const output = cumulative !== null ? capText(cumulative) : appendText(last.output, delta);
      ctx.raw.patch(ctx.sessionKey, last.id, { call: payload });
      return upsertStep(run, { ...last, output, continuation: next });
    }
    // Nothing establishes that it continues: a new segment, the earlier one kept as it was.
    run = closeReasoning(run, ctx, ts);
  }
  const id = reasoningStepId(run.id, run.reasoningAnchor, run.nextReasoning);
  run = { ...run, nextReasoning: run.nextReasoning + 1 };
  const text = cumulative ?? delta;
  ctx.raw.set(ctx.sessionKey, id, { source: "live", runId: run.id, call: payload, result: null });
  return upsertStep(run, {
    id,
    kind: "reasoning",
    title: "Reasoning",
    toolName: null,
    toolCallId: null,
    status: "running",
    startedAt: ts,
    endedAt: null,
    argsText: null,
    output: capText(text),
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: digestOf(text),
    raw: null,
    rawSize: null,
  });
}

/** The reasoning anchor a tool call sets. */
function toolAnchor(toolCallId: string): string {
  return `t.${toolCallId}`;
}

/**
 * A reasoning step's id: a pure function of its place in its run. `anchor`
 * is the nearest tool call before it (`t.<toolCallId>`), `c` for a run whose
 * start a history window does not show, or null for the run's start; `n`
 * counts the reasoning blocks since that anchor. The live stream and history
 * compute it alike, so nothing has to be matched. The run id and the anchor
 * have `%` and `:` escaped (`idPart`), so neither can hold the `:` that separates the parts
 * and no two places share an id, whatever characters the gateway's ids use;
 * ordinary ids (letters, digits, `-`, `_`, `.`) are unchanged by it.
 */
export function reasoningStepId(runId: string, anchor: string | null, n: number): string {
  return `reasoning:${idPart(runId)}:${anchor === null ? "s" : idPart(anchor)}:${n}`;
}

/**
 * One part of a reasoning id: `%` and `:` escaped, every other code unit kept as
 * it is, a lone surrogate included. The parts can then hold no separator, so
 * two places never share an id, and no string the gateway sends can make it throw.
 */
function idPart(value: string): string {
  return value.replace(/%/g, "%25").replace(/:/g, "%3A");
}

function applyAssistant(run: Run, data: RawRecord, ts: number, ctx: EngineContext): Run {
  const closed = closeReasoning(run, ctx, ts);
  if (closed.textSource === "chat") return closed;
  const itemId = str(data.itemId);
  const delta = typeof data.delta === "string" ? data.delta : "";
  const cumulative = typeof data.text === "string" ? data.text : null;
  const sameItem = itemId === null || itemId === closed.textItemId;
  // Text cut to its bound is not extended by deltas: they would join non-adjacent text.
  if (cumulative === null && sameItem && closed.cut?.includes("text")) return closed;
  const text = cumulative ?? (sameItem ? closed.text + delta : delta);
  const { textEarlier: _earlier, textAfter: _after, ...rest } = closed;
  if (sameItem) return { ...closed, textSource: "agent", text };
  // A new item: the first since the point the stream is followed from is that point's text.
  const followed = closed.followed && { ...closed.followed, items: closed.followed.items + 1 };
  return {
    ...rest,
    ...(followed ? { followed } : {}),
    ...(followed?.items === 1 ? { textAfter: { call: followed.call } } : {}),
    textSource: "agent",
    textItemId: itemId,
    text,
  };
}

/**
 * A call's step first appears live: the stream is followed from its start. The same call's later
 * frames (its `item` start and its `tool` start both come) keep the count.
 */
function followFrom(run: Run, toolCallId: string): Run {
  return run.followed?.call === toolCallId
    ? run
    : { ...run, followed: { call: toolCallId, items: 0 } };
}

/** The run as a read that subscribes again leaves it: what the stream brought is not known whole. */
export function unfollowed(run: Run): Run {
  if (!run.followed && !run.textAfter) return run;
  const { followed: _followed, textAfter: _after, ...rest } = run;
  return rest;
}

function toolStepId(toolCallId: string): string {
  return `tool:${toolCallId}`;
}

/** Spread into a step: its file facts when it names files, nothing otherwise. */
function withFiles(files: StepFiles | undefined): { files?: StepFiles } {
  return files ? { files } : {};
}

function blankToolStep(toolCallId: string, name: string | null, ts: number | null): Step {
  return {
    id: toolStepId(toolCallId),
    kind: "tool",
    title: toolTitle(name),
    toolName: name,
    toolCallId,
    status: "running",
    startedAt: ts,
    endedAt: null,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
  };
}

function applyTool(run: Run, data: RawRecord, ts: number, ctx: EngineContext): Run {
  const toolCallId = str(data.toolCallId);
  if (!toolCallId) return run;
  const id = toolStepId(toolCallId);
  const name = str(data.name);
  const current = closeReasoning(run, ctx, ts);
  const existing = current.steps.find((step) => step.id === id);
  // A finished step takes only an explicit replacement of a result marked replaceable.
  const replacing =
    existing !== undefined &&
    !isOpenStep(existing) &&
    data.phase === "result" &&
    data.replace === true &&
    existing.replaceable;
  if (existing && !isOpenStep(existing) && !replacing) return current;
  const step = existing ?? blankToolStep(toolCallId, name, ts);
  switch (data.phase) {
    case "start": {
      ctx.raw.set(ctx.sessionKey, id, { source: "live", runId: run.id, call: data, result: null });
      // The call is known now; carry it inline while the tool runs when it is small.
      return upsertStep(
        followFrom(existing ? current : textBesideCall(current), toolCallId),
        settleRaw(
          {
            ...step,
            toolName: name ?? step.toolName,
            title: toolTitle(name ?? step.toolName),
            argsText: capText(prettyArgs(data.args)),
            args: projectArgs(data.args, name ?? step.toolName, ctx.scrub),
            ...(data.commandBearing === true ? { commandBearing: true } : {}),
            ...withFiles(stepFiles(name ?? step.toolName, data.args)),
          },
          ctx,
        ),
      );
    }
    case "update": {
      const partial = asRecord(data.partialResult);
      const text = contentText(partial?.content);
      return upsertStep(current, { ...step, output: text ? capText(text) : step.output });
    }
    case "result": {
      const { text, details } = toolResultFacts(data);
      const isError = data.isError === true;
      if (!ctx.raw.patch(ctx.sessionKey, id, { result: data })) {
        ctx.raw.set(ctx.sessionKey, id, {
          source: "live",
          runId: run.id,
          call: null,
          result: data,
        });
      }
      const finished: Step = {
        ...step,
        toolName: name ?? step.toolName,
        status: isError ? "failed" : "done",
        endedAt: replacing ? ts : (step.endedAt ?? ts),
        result: capText(text),
        error: isError ? capError(text || "The tool reported an error.") : null,
        failureKind: isError ? str(details?.failureKind) : null,
        truncated: details?.truncated === true,
        replaceable: data.replaceable === true,
        details: projectDetails(details),
        ...(data.commandBearing === true ? { commandBearing: true } : {}),
        correction: replacing ? step.correction + 1 : step.correction,
      };
      return upsertStep(current, settleRaw(settleFiles(finished, details, isError), ctx));
    }
    default:
      return current;
  }
}

/**
 * A tool result's text and details in either shipped shape: the ordinary
 * `result: {content, details}`, or the native one with the presentation text
 * in `output` and the details directly in `result`.
 */
function toolResultFacts(data: RawRecord): { text: string; details: RawRecord | null } {
  const result = asRecord(data.result);
  if (Array.isArray(result?.content)) {
    return { text: contentText(result.content), details: asRecord(result.details) };
  }
  const output = data.output;
  const text = typeof output === "string" ? output : contentText(output);
  return { text, details: result };
}

/** `item` frames add the gateway's timing to the tool step they describe. */
function applyItem(run: Run, data: RawRecord, ts: number, ctx: EngineContext): Run {
  if (data.kind === "preamble") return applyPreamble(run, data);
  if (data.kind !== "tool") return run;
  const toolCallId = str(data.toolCallId);
  if (!toolCallId) return run;
  if (data.phase === "start") run = closeReasoning(run, ctx, ts);
  const existing = run.steps.find((each) => each.id === toolStepId(toolCallId));
  // The item start comes just before the tool start: the step shows from it.
  if (!existing && data.phase !== "start") return run;
  const step = existing ?? blankToolStep(toolCallId, str(data.name), num(data.startedAt));
  const title = str(data.title);
  const started = data.phase === "start" ? followFrom(run, toolCallId) : run;
  return upsertStep(existing ? started : textBesideCall(started), {
    ...step,
    ...(data.commandBearing === true ? { commandBearing: true } : {}),
    ...(title ? { gatewayTitle: title } : {}),
    startedAt: num(data.startedAt) ?? step.startedAt,
    endedAt: isOpenStep(step) ? step.endedAt : (num(data.endedAt) ?? step.endedAt),
  });
}

/**
 * As a tool call starts, the `assistant` stream's item that was streaming is text beside that
 * call, placed once, by its item id (`Preamble.item`), never by its words. When the gateway sent a
 * `preamble` item that waits for this call (2026.10.6), that item holds the message's text and
 * takes the stream's item. OpenClaw 2026.11.10 sends none: the stream's item becomes the text
 * beside the call, and the next item would replace it. An item already placed, by an earlier call
 * of the same message, places nothing again.
 */
function textBesideCall(run: Run): Run {
  const itemId = run.textItemId;
  // An item id comes only with the `assistant` stream's text, never the chat stream's. An earlier
  // message's text (`textEarlier`) is never placed beside a later message's call, at any of its
  // calls: it stays the reply, where it was read.
  if (itemId === null || run.textEarlier || !run.text.trim() || textPlaced(run)) return run;
  const list = run.preambles ?? [];
  const waiting = list.findLastIndex((p) => p.beforeCall === null);
  if (waiting !== -1)
    return { ...run, preambles: list.map((p, i) => (i === waiting ? { ...p, item: itemId } : p)) };
  const next: Preamble = {
    id: itemId,
    item: itemId,
    text: run.text,
    ended: true,
    beforeCall: null,
  };
  return { ...run, preambles: [...list, next].slice(-MAX_PREAMBLES_PER_RUN) };
}

/**
 * The run's text is an `assistant` item a call already placed as the text beside it: it is drawn
 * there, not again as the reply. Decided by the item's id, never by its words.
 */
export function textPlaced(run: Pick<Run, "textItemId" | "preambles">): boolean {
  const itemId = run.textItemId;
  return itemId !== null && (run.preambles ?? []).some((p) => p.item === itemId);
}

/**
 * Whether a run has a readable answer of its own: live reply text not already placed beside a tool
 * call, or a final reply row in history. A marked quiet end (`quietEnd`) has none while history is
 * pending or once settled as silent.
 */
export function runHasAnswer(
  run: Pick<Run, "text" | "textItemId" | "preambles" | "answeredInHistory" | "quietEnd">,
): boolean {
  if (run.quietEnd !== undefined) return false;
  return run.answeredInHistory === true || (run.text.trim() !== "" && !textPlaced(run));
}

/**
 * The text block of history that holds the run's reply while the engine still draws it, or null.
 * No row names an item of the `assistant` stream, so it is known by where it stands, never by its
 * words: the reply's item was the first to begin after a call this connection saw start, or after
 * the run's own start (`Run.textAfter`), with nothing missed since. A message's text streams
 * before its row is written, so the first text history holds after that call's block (or, from
 * the start, in the first row after the person's message the run is keyed to) is that item's,
 * provided no other call comes between. It is not found when:
 * - another call's block comes first, or the run's rows there end, or a person's message is in
 *   between (a steer): a row of another message may be there;
 * - that text is in a row the gateway wrote itself (`gatewayRow`), never streamed;
 * - that text comes after a call in its own row (`afterCall`): the call's own message wrote it,
 *   not the reply's, so it is the first text of no later message;
 * - the gateway cut a row of that item, or put its placeholder for a message too large there
 *   (`truncated`): the words there aren't the reply's whole words;
 * - the reply is placed beside a call, or the run's start is not keyed to the person's row.
 * So a row is given up only where it is the reply's own message, whose words the live reply shows.
 * The engine's run then draws it, and history's row does too, until the run ends.
 */
export function replyRow(
  run: Run,
  items: readonly TranscriptItem[],
): { itemId: string; block: number } | null {
  const after = run.textAfter;
  if (!after || !run.text.trim() || textPlaced(run)) return null;
  let item: TranscriptItem | undefined;
  let from = 0;
  if (after.call !== null) {
    for (let i = items.length - 1; i >= 0 && !item; i--) {
      const at = items[i]!.blocks.findIndex(
        (block) => block.kind === "tool-call" && block.callId === after.call,
      );
      if (at !== -1) [item, from] = [items[i], at + 1];
    }
  } else if (run.anchorKeyed && run.anchorItemId !== null) {
    const anchor = items.findIndex((each) => each.id === run.anchorItemId);
    if (anchor !== -1) item = items[anchor + 1];
  }
  // A row the gateway cut, or replaced with its placeholder for a message too large, holds other
  // words than the reply's.
  if (!item || item.role !== "assistant" || item.runless || item.truncated) return null;
  for (let i = from; i < item.blocks.length; i++) {
    const block = item.blocks[i]!;
    if (block.kind === "tool-call") return null;
    if (block.kind === "text" && block.text.trim())
      return block.gatewayRow || block.afterCall ? null : { itemId: item.id, block: i };
  }
  return null;
}

/**
 * A run a live event ended whose reply history may not hold yet (`Run.endUnread`), the place its
 * row comes in still empty: right after the call the reply followed (`Run.textAfter`), or after
 * the run's last call, or after the person's message when it made none. The gateway writes that
 * row when the message ends, before the run's end, so the read asked after the end fills that
 * place. Until it lands the reply is drawn from the run, stopped, failed or completed, and it never
 * leaves the screen (#912). Any bot row history holds at that place, the reply's or another, ends
 * the wait, so a row history already draws is never drawn twice. A person's row there, a steer's,
 * or a system row is never the reply's and doesn't.
 */
export function replyAwaited(run: Run, items: readonly TranscriptItem[]): boolean {
  if (!run.endUnread || !run.text.trim() || textPlaced(run)) return false;
  const call = run.textAfter
    ? run.textAfter.call
    : (run.steps.findLast((step) => step.kind === "tool" && step.toolCallId)?.toolCallId ?? null);
  const repliedAfter = (i: number) => items.slice(i + 1).some((each) => each.role === "assistant");
  if (call !== null) {
    for (let i = 0; i < items.length; i++) {
      const blocks = items[i]!.blocks;
      const at = blocks.findIndex((b) => b.kind === "tool-call" && b.callId === call);
      if (at === -1) continue;
      return (
        !repliedAfter(i) &&
        !blocks
          .slice(at + 1)
          .some((b) => b.kind === "tool-call" || (b.kind === "text" && b.text.trim()))
      );
    }
    // The call's own row isn't read yet, so neither is the reply's after it.
    return true;
  }
  const anchor = items.findIndex((each) => each.id === run.anchorItemId);
  return anchor === -1 || !repliedAfter(anchor);
}

/** `Run.endUnread` on each run that the live event taking `before` to `after` ended. */
export function markEndsUnread(before: TaskActivity, after: TaskActivity): TaskActivity {
  if (after.runs === before.runs) return after;
  let changed = false;
  const runs = after.runs.map((run) => {
    if (run.endUnread || !isTerminal(run.state)) return run;
    const was = findRun(before, run.id);
    // An end this client only inferred gives way to the gateway's real end, and that end is new.
    if (was && isTerminal(was.state) && (was.outcomeKnown || !run.outcomeKnown)) return run;
    changed = true;
    return { ...run, endUnread: true as const };
  });
  return changed ? { ...after, runs } : after;
}

/** A history read asked after these runs' live ends landed: it holds what the gateway wrote of them. */
export function endsRead(runs: Run[], asked: ReadonlySet<string>): Run[] {
  if (asked.size === 0) return runs;
  return runs.map((run) => {
    if (!run.endUnread || !asked.has(run.id)) return run;
    const { endUnread: _read, ...rest } = run;
    return rest;
  });
}

/** Text beside a tool call: its updates replace its text in place; `end` ends it. */
function applyPreamble(run: Run, data: RawRecord): Run {
  const id = str(data.itemId);
  const text = typeof data.progressText === "string" ? data.progressText : null;
  if (!id || (text === null && data.phase !== "end")) return run;
  const list = run.preambles ?? [];
  const existing = list.find((each) => each.id === id);
  // An item with no text of its own (the gateway sends one only with text) holds nothing.
  if (!existing && !text?.trim()) return run;
  const ended = data.phase === "end";
  const next: Preamble = existing
    ? { ...existing, text: text ?? existing.text, ended: existing.ended || ended }
    : { id, text: text ?? "", ended, beforeCall: null };
  const preambles = existing
    ? list.map((each) => (each.id === id ? next : each))
    : [...list, next].slice(-MAX_PREAMBLES_PER_RUN);
  return { ...run, preambles };
}

/** Exec output, streamed into the step of the call that produced it. */
function applyCommandOutput(run: Run, data: RawRecord): Run {
  if (data.phase !== "delta") return run;
  // The call's own id when the event carries it; otherwise exec's `command:<toolCallId>` item.
  const itemId = str(data.itemId);
  const toolCallId =
    str(data.toolCallId) ??
    (itemId?.startsWith("command:") ? itemId.slice("command:".length) : null);
  if (!toolCallId) return run;
  const step = run.steps.find((each) => each.id === toolStepId(toolCallId));
  if (!step || !isOpenStep(step) || typeof data.output !== "string") return run;
  return upsertStep(run, { ...step, output: appendText(step.output, data.output) });
}

// History ---------------------------------------------------------------------------

function meta(message: RawRecord): RawRecord {
  return asRecord(message["__openclaw"]) ?? {};
}

/**
 * History rows read through the task's queue aliases: a turn the gateway ran
 * from its queue is stored under the gateway's own run id, while its live
 * events carry the send's id. Steer aliases are never applied here: a steer
 * the gateway admitted as a run of its own keeps its own rows and anchor.
 * Rows (and the in-flight run) naming a queue alias name the run it stands
 * for, so history and the live run are one run, not two. Rows without an
 * alias are returned as they are.
 */
export function throughRunAliases(
  messages: unknown,
  inFlight: RawRecord | null,
  aliases: Readonly<Record<string, string>>,
): { messages: unknown; inFlight: RawRecord | null } {
  const target = (id: unknown) =>
    typeof id === "string" && Object.hasOwn(aliases, id) ? aliases[id]! : null;
  const rows = Array.isArray(messages)
    ? messages.map((entry) => {
        const message = asRecord(entry);
        const to = message ? target(meta(message).runId) : null;
        return to ? { ...message, __openclaw: { ...meta(message!), runId: to } } : entry;
      })
    : messages;
  const flight = inFlight && target(inFlight.runId);
  return { messages: rows, inFlight: flight ? { ...inFlight, runId: flight } : inFlight };
}

export { RUN_FAILED_BEFORE_REPLY };

/** The display id `mapHistory` gives a row, so runs can anchor to transcript items. */
export function historyItemId(message: RawRecord, index: number): string {
  return `${str(meta(message).id) ?? `row-${index}`}:${index}`;
}

function rowTime(message: RawRecord): number | null {
  return num(message.timestamp) ?? num(meta(message).recordTimestampMs);
}

/**
 * Rebuild a task's runs and steps from `chat.history`. Rows are grouped by
 * `__openclaw.runId`. The run in `inFlightRun` is `running`; every other run is
 * terminal, `stopped` or `failed` when its last assistant row says it was
 * aborted or errored, otherwise `completed`. `windowCut` says the page does
 * not reach the transcript's start (`hasMore`): then the run of the page's
 * first row, unless that row is a user's, may have begun before it, and its
 * reasoning before its first visible tool call is numbered from the anchor
 * `c`, so it never takes the ids a window that sees the run's start gives.
 */
export function runsFromHistory(
  messages: unknown,
  inFlight: string | RawRecord | null,
  ctx: EngineContext,
  options: { windowCut?: boolean; busy?: boolean } = {},
): Run[] {
  const snapshot = typeof inFlight === "string" ? { runId: inFlight } : inFlight;
  const inFlightRunId = str(snapshot?.runId);
  const runs = new Map<string, Run>();
  const lastAssistant = new Map<string, RawRecord>();
  /** The item id `mapHistory` gives each run's last assistant row. */
  const lastAssistantItem = new Map<string, string>();
  /** Runs whose last persisted content is a thinking block: that segment may still be streaming. */
  const trailingThinking = new Map<string, boolean>();
  let anchor: string | null = null;
  /**
   * Runs that a message from another session started, by run id: `chat.history`
   * shows such a message as an assistant row with `provenance.kind:
   * "inter_session"` and, like a user row, the key `${runId}:user` of the run
   * it started (OpenClaw 2026.10.6), not as a user row.
   */
  const startedBy = new Map<string, string>();
  /**
   * The user row the gateway keyed for each run, by run id: its idempotency key
   * `${runId}:user`, or the bare key. A row by position only
   * (the latest user row before the run's first row) is not this: two quick sends put a
   * later message there (#686).
   */
  const keyedBy = new Map<string, string>();
  /** The runs `keyedBy` holds by a row the gateway wrote itself, until a person's row takes its place. */
  const gatewayKeyed = new Set<string>();
  /** Runs the gateway failed before any of them started, with what it kept of why. */
  const beforeReply = new Map<string, string>();
  const rows = Array.isArray(messages) ? messages : [];
  const first = asRecord(rows[0]);
  // A page that begins with the message that started a run begins at that run's start, whether or
  // not the gateway names the run on that row (`interSessionStart`): nothing of it is cut.
  const cutRunId =
    options.windowCut && first && first.role !== "user" && interSessionStart(first) === null
      ? (str(meta(first).runId) ?? str(asRecord(first.openclawAbort)?.runId))
      : null;

  rows.forEach((entry, index) => {
    const message = asRecord(entry);
    if (!message) return;
    if (message.role === "user") {
      anchor = historyItemId(message, index);
      // A steer's row is keyed by the steer's own id, never by the run it joined. A row the
      // gateway wrote itself (`sessions.recover` starts a run with one) anchors the run it is keyed
      // by only while no person's row carries that key.
      const key = rowIdempotencyKey(message);
      const keyed = key?.endsWith(":user") ? key.slice(0, -":user".length) : key;
      const byGateway = gatewayAuthored(message);
      if (keyed && (!keyedBy.has(keyed) || (gatewayKeyed.has(keyed) && !byGateway))) {
        keyedBy.set(keyed, anchor);
        if (byGateway) gatewayKeyed.add(keyed);
        else gatewayKeyed.delete(keyed);
      }
      return;
    }
    const provenance = asRecord(message.provenance) ?? asRecord(meta(message).provenance);
    // Told by its key, whether or not the gateway names the run on it (`interSessionStart`).
    const started = interSessionStart(message);
    if (started !== null) {
      startedBy.set(started, historyItemId(message, index));
      return;
    }
    if (provenance?.kind === "inter_session" && !str(meta(message).runId)) return;
    // The gateway's injected aborted-partial row names its run in `openclawAbort`.
    const runId = str(meta(message).runId) ?? str(asRecord(message.openclawAbort)?.runId);
    if (!runId) return;
    // The gateway's record of a message it failed before any run of it started, and its words.
    // One the gateway keeps hidden (`display: false`, for an end it marks not to show) isn't one.
    if (
      message.role === "custom" &&
      message.customType === RUN_FAILED_BEFORE_REPLY &&
      message.display !== false
    ) {
      const summary = str(asRecord(message.openclawRunError)?.summary);
      beforeReply.set(
        runId,
        summary ?? (typeof message.content === "string" ? message.content : ""),
      );
    }
    const at = rowTime(message);
    const keyedAnchor = startedBy.get(runId) ?? keyedBy.get(runId);
    let run =
      runs.get(runId) ??
      newRun(
        runId,
        {
          state: "running",
          origin: "history",
          bound: true,
          anchorItemId: keyedAnchor ?? anchor,
          ...(keyedAnchor ? { anchorKeyed: true as const } : {}),
          reasoningAnchor: runId === cutRunId ? "c" : null,
        },
        at,
      );
    if (message.role === "assistant") {
      lastAssistant.set(runId, message);
      lastAssistantItem.set(runId, historyItemId(message, index));
      run = { ...run, model: str(message.model) ?? run.model, endedAt: at ?? run.endedAt };
      // What tells a quiet answer from a turn that ended with none (#680).
      if (answeredNothing(message)) run = { ...run, unansweredInHistory: true };
      const content = Array.isArray(message.content) ? message.content : [];
      if (typeof message.content === "string" && message.content.trim())
        trailingThinking.set(runId, false);
      content.forEach((part) => {
        const block = asRecord(part);
        if (!block) return;
        if (block.type === "text" && typeof block.text === "string" && block.text.trim())
          trailingThinking.set(runId, false);
        if (
          block.type === "thinking" &&
          typeof block.thinking === "string" &&
          block.thinking.trim()
        ) {
          trailingThinking.set(runId, true);
          // The same function of its place as the live stream's.
          const id = reasoningStepId(runId, run.reasoningAnchor, run.nextReasoning);
          run = { ...run, nextReasoning: run.nextReasoning + 1 };
          ctx.raw.set(ctx.sessionKey, id, { source: "history", runId, call: block, result: null });
          run = upsertStep(
            run,
            settleRaw(
              {
                id,
                kind: "reasoning",
                title: "Reasoning",
                toolName: null,
                toolCallId: null,
                status: "done",
                startedAt: at,
                endedAt: at,
                rowTimes: true,
                argsText: null,
                output: capText(block.thinking),
                result: null,
                error: null,
                approvalId: null,
                failureKind: null,
                // A reasoning row carries the gateway's cut like a tool row does.
                truncated: meta(message).truncated === true,
                replaceable: false,
                correction: 0,
                continuation: digestOf(block.thinking),
                raw: null,
                rawSize: null,
              },
              ctx,
            ),
          );
        } else if (block.type === "toolCall" || block.type === "tool_use") {
          const toolCallId = str(block.id);
          if (!toolCallId) return;
          trailingThinking.set(runId, false);
          const name = str(block.name);
          const id = toolStepId(toolCallId);
          ctx.raw.set(ctx.sessionKey, id, { source: "history", runId, call: block, result: null });
          run = upsertStep(run, {
            ...blankToolStep(toolCallId, name, at),
            // The row's time is when the message was written, not when the call started.
            rowTimes: true,
            argsText: capText(prettyArgs(block.arguments ?? block.input)),
            args: projectArgs(block.arguments ?? block.input, name, ctx.scrub),
            ...withFiles(stepFiles(name, block.arguments ?? block.input)),
            truncated: meta(message).truncated === true,
          });
        }
      });
    } else if (message.role === "toolResult" || message.role === "tool") {
      trailingThinking.set(runId, false);
      const toolCallId = str(message.toolCallId) ?? str(message.tool_call_id);
      const step = toolCallId
        ? run.steps.find((each) => each.id === toolStepId(toolCallId))
        : undefined;
      if (step) {
        const text = contentText(message.content);
        const isError = message.isError === true;
        ctx.raw.patch(ctx.sessionKey, step.id, { result: message });
        run = upsertStep(
          run,
          settleRaw(
            settleFiles(
              {
                ...step,
                status: isError ? "failed" : "done",
                endedAt: at ?? step.startedAt,
                result: capText(text),
                error: isError ? capError(text || "The tool reported an error.") : null,
                failureKind: isError ? str(asRecord(message.details)?.failureKind) : null,
                truncated: step.truncated || meta(message).truncated === true,
                // The gateway cut this result's stored text.
                ...(meta(message).truncated === true ? { resultCut: true } : {}),
                details: projectDetails(message.details),
              },
              asRecord(message.details),
              isError,
            ),
            ctx,
          ),
        );
      }
      run = { ...run, endedAt: at ?? run.endedAt };
    }
    runs.set(runId, run);
  });

  // The run in flight: what its rows hold, plus the current progress its
  // snapshot carries (tool and item events, never thinking), replayed by step
  // id so a step the rows already finished is not repeated. A run with no row
  // yet is built from the snapshot alone.
  if (inFlightRunId) {
    // Rows give no start time of their own; the snapshot's is the gateway's (#842).
    const fromRows = runs.get(inFlightRunId);
    if (fromRows && fromRows.reportedStartAt === null)
      runs.set(inFlightRunId, { ...fromRows, reportedStartAt: num(snapshot?.startedAt) });
    let activity: TaskActivity = {
      ...emptyActivity,
      runs: [
        runs.get(inFlightRunId) ??
          newRun(
            inFlightRunId,
            {
              state: "running",
              origin: "history",
              bound: true,
              // As for a run with rows: the message from another session that started it, or
              // the person's keyed row (#645).
              anchorItemId: startedBy.get(inFlightRunId) ?? keyedBy.get(inFlightRunId) ?? anchor,
              ...(startedBy.has(inFlightRunId) || keyedBy.has(inFlightRunId)
                ? { anchorKeyed: true as const }
                : {}),
              reportedStartAt: num(snapshot?.startedAt),
            },
            num(snapshot?.startedAt),
          ),
      ],
    };
    for (const entry of Array.isArray(snapshot?.events) ? snapshot.events : []) {
      const event = asRecord(entry);
      if (event)
        activity = applyAgentEvent(activity, { ...event, runId: inFlightRunId }, ctx).activity;
    }
    // The snapshot's events were not followed as they came on this connection (`Run.followed`).
    let run = unfollowed(activity.runs[0]!);
    // A thinking block that is still the run's last activity may be the
    // segment streaming now: it stays open, as the live view has it, so the
    // next cumulative frame continues it rather than starting another.
    const last = run.steps.at(-1);
    if (trailingThinking.get(inFlightRunId) && last?.kind === "reasoning") {
      run = {
        ...run,
        steps: [
          ...run.steps.slice(0, -1),
          { ...last, status: "running", endedAt: null, raw: null, rawSize: null },
        ],
      };
    }
    const text = typeof snapshot?.text === "string" ? snapshot.text : "";
    runs.set(inFlightRunId, text && !run.text ? { ...run, text } : run);
  }

  // The newest run of the rows; the queued turn the gateway reports in flight is not one of them.
  const newest = [...runs.keys()].filter((id) => id !== inFlightRunId).at(-1);
  return [...runs.values()].map((each) => {
    const built: Run = lastAssistant.has(each.id) ? { ...each, ranInHistory: true } : each;
    if (built.id === inFlightRunId) return built;
    const lastRow = lastAssistant.get(built.id);
    const lastStop = str(lastRow?.stopReason);
    const endShown =
      lastStop === "stop" ||
      lastStop === "length" ||
      lastStop === "aborted" ||
      lastStop === "error" ||
      asRecord(lastRow?.openclawAbort)?.aborted === true ||
      (beforeReply.has(built.id) && !lastRow);
    // The newest run, its rows stopping short of an end, while the gateway has a turn of the
    // task in flight or queued: the gateway has not said it ended (it may wait on an approval
    // or a question, with a steer queued behind it). It stays open until its end is said.
    if (options.busy && built.id === newest && !endShown) return built;
    const last = lastAssistant.get(built.id);
    const stopReason = str(last?.stopReason);
    // Its end is its last row's time, not one its lifecycle reported. A failure sits only under
    // the message its run is known to have started from: a row by position may be a later
    // message, already answered, and Try again would send that one again. With no such row the
    // failure has no message (`anchorItemId` null), and is said to be for an earlier one.
    const stopped = stopReason === "aborted" || asRecord(last?.openclawAbort)?.aborted === true;
    const failed = !stopped && ((beforeReply.has(built.id) && !last) || stopReason === "error");
    const run: Run = {
      ...built,
      endFromRows: true,
      ...(failed ? { anchorItemId: startedBy.get(built.id) ?? keyedBy.get(built.id) ?? null } : {}),
    };
    if (stopped) {
      return finishRun(run, "stopped", ctx, null, run.endedAt);
    }
    const notRun = beforeReply.get(run.id);
    if (notRun !== undefined && !last) {
      // A row with no words keeps no reason: none is made up for the gateway.
      const message = notRun.trim();
      return finishRun(run, "failed", ctx, { message, kind: null, beforeReply: true }, run.endedAt);
    }
    if (stopReason === "error") {
      // The gateway writes the failure as the run's last row; its text is the error itself.
      const message = runErrorWords(
        str(last?.errorMessage) || liveTextFromChatMessage(last).trim() || "The run failed.",
      );
      const failedRun = finishRun(run, "failed", ctx, { message, kind: null }, run.endedAt);
      const content = last?.content;
      const textOnly =
        typeof content === "string" ||
        (Array.isArray(content) && content.every((part) => asRecord(part)?.type === "text"));
      // Left to the row unless the card says its whole text in the gateway's own error message,
      // and only for a row with the gateway's own id (never a positional id on the page, #1277):
      // an error the card cuts, a message where the row holds other words, a row with no
      // message whose text may be the model's partial reply, or an ID-less row keeps the row.
      const said =
        last !== undefined &&
        str(meta(last).id) !== null &&
        (str(last.errorMessage) !== null || storedTerminalError(last, run.id)) &&
        failedRun.error?.message === runErrorWords(liveTextFromChatMessage(last).trim());
      return textOnly && said
        ? { ...failedRun, errorItemId: lastAssistantItem.get(run.id)! }
        : failedRun;
    }
    // Only a final reply establishes completion. A last row that stops for a
    // tool, or no reply row at all, says the run ended but not how.
    const finished = finishRun(run, "completed", ctx, null, run.endedAt);
    if (stopReason === "stop" || stopReason === "length") {
      const answered =
        last !== undefined && !answeredNothing(last) && contentText(last.content).trim() !== "";
      return answered ? { ...finished, answeredInHistory: true } : finished;
    }
    return { ...finished, outcomeKnown: false };
  });
}

/** A step closed only because its run ended, with no result of its own: how it ended is not known. */
function closedByRunEnd(step: Step): boolean {
  return step.status === "unknown";
}

function mergeStep(live: Step, history: Step): { step: Step; source: "live" | "history" } {
  // A finished step beats a running one. Between two finished steps the live
  // one keeps the raw frames the user watched, unless the gateway marked its
  // result replaceable: then the transcript holds the canonical result.
  // So does a step closed here only because its run ended, when history knows how it ended.
  const inferred = closedByRunEnd(live) && !closedByRunEnd(history);
  if (
    ((isOpenStep(live) || inferred) && !isOpenStep(history)) ||
    (live.replaceable && !isOpenStep(history))
  ) {
    return {
      step: {
        ...history,
        startedAt: live.startedAt ?? history.startedAt,
        // A finished live step keeps the end the events reported; else the end is history's row
        // time. A step its run's end closed here had no end of its own reported.
        ...(isOpenStep(live) || inferred
          ? live.rowTimes || history.rowTimes
            ? { rowTimes: true }
            : {}
          : { endedAt: live.endedAt, rowTimes: live.rowTimes === true }),
        ...(live.omittedBefore ? { omittedBefore: live.omittedBefore } : {}),
        // What the live stream established about the call stays: history keeps no `commandBearing`.
        args: history.args ?? live.args ?? null,
        ...(live.gatewayTitle ? { gatewayTitle: live.gatewayTitle } : {}),
        ...(live.commandBearing || history.commandBearing ? { commandBearing: true } : {}),
        // The canonical copy replaced a finished, replaceable result: an explicit correction.
        correction: isOpenStep(live) || inferred ? live.correction : live.correction + 1,
      },
      source: "history",
    };
  }
  // A live step whose start the stream missed has no call: no arguments, no file, and a raw
  // payload without its call. History's copy has the call, and its payload has both halves.
  const truncated = history.truncated && !live.truncated;
  const files = !live.files && history.files ? history.files : undefined;
  const missedCall = live.kind === "tool" && live.argsText === null && history.argsText !== null;
  return {
    step:
      truncated || files || missedCall
        ? {
            ...live,
            ...(truncated ? { truncated: true } : {}),
            ...withFiles(files),
            ...(missedCall ? { argsText: history.argsText, args: history.args ?? null } : {}),
          }
        : live,
    source: missedCall ? "history" : "live",
  };
}

/**
 * Merge one run's steps by id. Reasoning ids are derived from their place
 * (`reasoningStepId`), live and from history alike, so nothing is matched.
 * Once history holds the finished run and every live tool step, its steps,
 * reasoning included, give the order. A confirmed reasoning-only reply keeps its observed
 * segment times and events. All other reasoning comes from history. Until then
 * history reasoning is not added. Either way no reasoning text is shown
 * twice, and none is dropped before the transcript has it.
 */
function mergeSteps(
  live: Run,
  history: Run,
  fromHistory: Set<string>,
): { steps: Step[]; omittedSteps: number; omittedTools: number; omittedToolsAtEnd: number } {
  const pick = ({ step, source }: { step: Step; source: "live" | "history" }) => {
    if (source === "history") fromHistory.add(step.id);
    return step;
  };
  const historyIds = new Set(history.steps.map((step) => step.id));
  const liveById = new Map(live.steps.map((step) => [step.id, step]));
  const complete =
    isTerminal(history.state) &&
    live.steps.every((step) => step.kind !== "tool" || historyIds.has(step.id)) &&
    (history.steps.some((step) => step.kind === "reasoning") ||
      !live.steps.some((step) => step.kind === "reasoning"));
  if (complete) {
    // The reply's history has no segment times or live events. Keep the ones actually observed
    // only when the whole reasoning-only sequence agrees at every derived id, including text
    // beyond the display bound. A split, re-anchor or correction takes history in full.
    const sameThought =
      (runHasAnswer(live) || runHasAnswer(history)) &&
      !history.omittedSteps &&
      !live.omittedSteps &&
      history.steps.length === live.steps.length &&
      history.steps.every((step, i) => {
        const seen = live.steps[i]!;
        return (
          step.kind === "reasoning" &&
          step.id === seen.id &&
          seen.status === "done" &&
          !seen.rowTimes &&
          !seen.truncated &&
          !step.truncated &&
          seen.continuation &&
          step.continuation &&
          sameDigest(seen.continuation, step.continuation)
        );
      });
    // Retention counts again from the transcript's complete record, in its order.
    return {
      steps: history.steps.map((step) => {
        const current = liveById.get(step.id);
        if (step.kind === "reasoning")
          return sameThought && current ? current : pick({ step, source: "history" });

        const merged = pick(current ? mergeStep(current, step) : { step, source: "history" });
        // Retention counts again from history's whole record: its own gaps, not the live run's.
        const { omittedBefore: _, ...rest } = merged;
        return step.omittedBefore ? { ...rest, omittedBefore: step.omittedBefore } : rest;
      }),
      omittedSteps: history.omittedSteps,
      omittedTools: history.omittedTools ?? 0,
      omittedToolsAtEnd: history.omittedToolsAtEnd ?? 0,
    };
  }
  // History tool steps the live run lacks go in at their place in history's
  // order, after the history step before them (a reasoning card at the same
  // place included), so a step retention dropped comes back where it was and
  // gives way again in the same order.
  const steps = [...live.steps];
  let cursor = 0;
  let restored = 0;
  let atEnd = live.omittedToolsAtEnd ?? 0;
  for (const step of history.steps) {
    const index = steps.findIndex((each) => each.id === step.id);
    if (step.kind === "reasoning") {
      // Not added before the run ends, but a live card at the same place keeps the order.
      if (index !== -1) cursor = index + 1;
      continue;
    }
    if (index === -1) {
      steps.splice(cursor, 0, pick({ step, source: "history" }));
      cursor += 1;
      restored += 1;
      // The gap it came back from is one action smaller.
      const next = steps.findIndex((each, i) => i >= cursor && each.kind === "tool");
      const after = next === -1 ? null : steps[next]!;
      if (after?.omittedBefore) {
        const { omittedBefore, ...rest } = after;
        steps[next] = omittedBefore > 1 ? { ...rest, omittedBefore: omittedBefore - 1 } : rest;
      } else if (next === -1 && atEnd > 0) atEnd -= 1;
    } else {
      steps[index] = pick(mergeStep(steps[index]!, step));
      cursor = index + 1;
    }
  }
  return {
    steps,
    omittedSteps: Math.max(0, live.omittedSteps - restored),
    omittedTools: Math.max(0, (live.omittedTools ?? 0) - restored),
    omittedToolsAtEnd: atEnd,
  };
}

export type HistoryMerge = {
  runs: Run[];
  /** Steps taken from history, by id: their payload in the rebuild, under the same id, replaces the live one. */
  fromHistory: Set<string>;
};

/**
 * Whether a merge removed, added or re-anchored a reasoning id of the run.
 * Steps retention had dropped and history brings back, older than every step
 * still shown, are not a change.
 */
function reasoningIdsChanged(live: Run, merged: Step[]): boolean {
  const reasoning = (steps: Step[]) => steps.filter((step) => step.kind === "reasoning");
  const liveIds = new Set(live.steps.map((step) => step.id));
  const mergedIds = new Set(merged.map((step) => step.id));
  if (reasoning(live.steps).some((step) => !mergedIds.has(step.id))) return true;
  const firstKept = merged.findIndex((step) => liveIds.has(step.id));
  return merged.some(
    (step, index) =>
      step.kind === "reasoning" &&
      !liveIds.has(step.id) &&
      !(live.omittedSteps > 0 && firstKept !== -1 && index < firstKept),
  );
}

/**
 * Where a run's next reasoning block is numbered from after a merge: the
 * side whose anchor comes later in the merged steps (the run's start, or a
 * window's cut, before every step), and on the same anchor the larger count.
 */
function mergedAnchor(
  live: Run,
  history: Run,
  steps: Step[],
): { reasoningAnchor: string | null; nextReasoning: number } {
  if (live.reasoningAnchor === history.reasoningAnchor)
    return {
      reasoningAnchor: live.reasoningAnchor,
      nextReasoning: Math.max(live.nextReasoning, history.nextReasoning),
    };
  const place = (anchor: string | null) =>
    anchor?.startsWith("t.")
      ? steps.findIndex((step) => step.id === toolStepId(anchor.slice(2)))
      : -1;
  return place(history.reasoningAnchor) > place(live.reasoningAnchor)
    ? { reasoningAnchor: history.reasoningAnchor, nextReasoning: history.nextReasoning }
    : { reasoningAnchor: live.reasoningAnchor, nextReasoning: live.nextReasoning };
}

/**
 * Merge a reloaded history into the live runs without duplicating anything.
 * Runs match by id and steps by id. A live terminal state is final. A live
 * run that history shows ended takes history's terminal state, which is how a
 * terminal event lost in a gap is recovered. Pure: the caller commits the raw
 * payloads of the steps reported in `fromHistory`, so a step and its raw
 * lookup always come from the same source.
 *
 * A history that only infers a run's end (`outcomeKnown: false`: rows that stop at a tool call,
 * with the run not in flight) does not end a live run while the gateway has another turn of the
 * task in flight or queued (`busy`): then the gateway has not said this one ended. A steer into a
 * run waiting on an approval or a question is such a case: OpenClaw 2026.10.6 keeps that run
 * waiting and holds the steer as a queued turn of its own, which `chat.history` reports as the
 * run in flight. The run ends when its own end arrives, or history's rows establish it.
 */
export function mergeHistoryRuns(
  live: Run[],
  history: Run[],
  ctx: EngineContext,
  busy = false,
): HistoryMerge {
  const liveById = new Map(live.map((run) => [run.id, run]));
  const historyIds = new Set(history.map((run) => run.id));
  const fromHistory = new Set<string>();
  const merged = history.map((fromRun) => {
    const current = liveById.get(fromRun.id);
    if (!current) {
      for (const step of fromRun.steps) fromHistory.add(step.id);
      return fromRun;
    }
    const inferredOnly = !fromRun.outcomeKnown && busy;
    const { steps, omittedSteps, omittedTools, omittedToolsAtEnd } = mergeSteps(
      current,
      inferredOnly && !isTerminal(current.state) ? keepOpenSteps(current, fromRun) : fromRun,
      fromHistory,
    );
    let run: Run = {
      ...current,
      steps,
      omittedSteps,
      ...(omittedTools || current.omittedTools !== undefined ? { omittedTools } : {}),
      ...(omittedToolsAtEnd || current.omittedToolsAtEnd !== undefined
        ? { omittedToolsAtEnd }
        : {}),
      // A keyed anchor wins; else history's own placement, now. A position this client or an earlier
      // read assigned never survives the merge: it was only where to draw the run (#686).
      ...(fromRun.anchorKeyed
        ? { anchorItemId: fromRun.anchorItemId, anchorKeyed: true as const }
        : current.anchorKeyed
          ? { anchorItemId: current.anchorItemId, anchorKeyed: true as const }
          : { anchorItemId: fromRun.anchorItemId }),
      model: current.model ?? fromRun.model,
      // A live event that made the run may carry no start time; history's snapshot can (#842).
      ...(current.reportedStartAt === null &&
      current.snapshotStartAt === undefined &&
      fromRun.reportedStartAt !== null
        ? { snapshotStartAt: fromRun.reportedStartAt }
        : {}),
      ...mergedAnchor(current, fromRun, steps),
      reasoningRevision: current.reasoningRevision + (reasoningIdsChanged(current, steps) ? 1 : 0),
      // A row of the run in history is the gateway's word that it ran: kept once seen.
      ...(fromRun.ranInHistory || current.ranInHistory ? { ranInHistory: true as const } : {}),
      // So is a row of it that answered nothing (#680).
      ...(fromRun.unansweredInHistory || current.unansweredInHistory
        ? { unansweredInHistory: true as const }
        : {}),
      // And a final reply row with readable text.
      ...(fromRun.answeredInHistory || current.answeredInHistory
        ? { answeredInHistory: true as const }
        : {}),
      // History's word that the gateway failed it before running it stays with the live error.
      ...(fromRun.error?.beforeReply && current.error && !current.error.beforeReply
        ? { error: { ...current.error, beforeReply: true as const } }
        : {}),
    };
    // An end this client only inferred gives way to the end history establishes.
    if (isTerminal(fromRun.state) && fromRun.outcomeKnown) run = reopenInferred(run);
    if (!isTerminal(run.state) && isTerminal(fromRun.state) && !inferredOnly) {
      run = {
        ...finishRun(
          run,
          fromRun.state as "completed" | "stopped" | "failed",
          ctx,
          fromRun.error,
          fromRun.endedAt ?? ctx.now,
        ),
        outcomeKnown: fromRun.outcomeKnown,
        // Its end is history's row time, not one its lifecycle reported.
        endFromRows: true,
      };
    }
    // The row history marks as the error is left out only while the card says its words: a live
    // error the merge kept can say something else, and a mark from an earlier read goes (#723).
    const { errorItemId: _earlier, ...unmarked } = run;
    return fromRun.errorItemId !== undefined &&
      (run.error?.message === fromRun.error?.message ||
        runErrorWords(run.error?.message ?? "") === fromRun.error?.message)
      ? { ...unmarked, errorItemId: fromRun.errorItemId }
      : unmarked;
  });
  const runs = [...merged, ...live.filter((run) => !historyIds.has(run.id))].sort(
    (a, b) => Number(a.state === "queued") - Number(b.state === "queued"),
  );
  return { runs, fromHistory };
}

/**
 * History's copy of a run whose end it only infers, while the gateway still runs the task. It
 * does not hold the finished run, so its steps merge into the live ones as a running run's do,
 * and a live open reasoning step it lacks stays. A call it closed only because of that inferred
 * end is open as the live one is, so the live step stays open, takes from history only what it
 * lacks (the call, when the stream missed its start), and its own result closes it. A call
 * history holds a result for is history's.
 */
function keepOpenSteps(live: Run, history: Run): Run {
  const open = new Map(live.steps.filter(isOpenStep).map((step) => [step.id, step.status]));
  return {
    ...history,
    state: live.state,
    steps: history.steps.map((step) => {
      const status = closedByRunEnd(step) ? open.get(step.id) : undefined;
      return status ? { ...step, status } : step;
    }),
  };
}

/**
 * Runs that were active before a reload and that the gateway no longer has in
 * flight, with no transcript row, have ended without saying how. They settle
 * (`stopped` if a stop was pending, otherwise `completed`) with
 * `outcomeKnown: false`, so none waits forever; but not while the gateway has a turn of the
 * task in flight or queued (`busy`), since then it has not said that nothing runs.
 */
export function settleVanishedRuns(
  runs: Run[],
  activeBefore: ReadonlySet<string>,
  historyRunIds: ReadonlySet<string>,
  inFlightRunId: string | null,
  ctx: EngineContext,
  busy = false,
  /** Runs a terminal `sessions.changed` row named, by id, to the phase it reported. */
  namedEnded?: ReadonlyMap<string, "end" | "error">,
  /** Runs whose end history holds only in its rows' shape, never as a reply. */
  historyInferred?: ReadonlySet<string>,
): Run[] {
  return runs.map((run) => {
    const named = namedEnded?.get(run.id);
    if (run.state === "queued") return run;
    // A terminal state history only inferred (its rows' shape, or the vanished
    // rule) gives way to the phase a terminal row named; an established one is final.
    if (isTerminal(run.state) && (!named || run.outcomeKnown)) return run;
    if (!named && !activeBefore.has(run.id)) return run;
    if (
      run.id === inFlightRunId ||
      (historyRunIds.has(run.id) && (!named || !historyInferred?.has(run.id)))
    )
      return run;
    if (!named) {
      if (busy && run.id !== inFlightRunId && !historyRunIds.has(run.id)) return run;
      const settled = finishRun(run, run.state === "stopping" ? "stopped" : "completed", ctx);
      return { ...settled, outcomeKnown: false };
    }
    // The row said this run ended and history could not say how: settle it as
    // the row said, with the reply unknown rather than invented.
    const to: "failed" | "completed" = named === "error" ? "failed" : "completed";
    const settled = isTerminal(run.state) ? { ...run, state: to } : finishRun(run, to, ctx);
    // The row said how it ended; whether it ended with a reply, only history could say.
    return named === "error"
      ? { ...settled, outcomeKnown: true }
      : { ...settled, outcomeKnown: false };
  });
}

const sizes = new WeakMap<object, number>();

/** A size measured once per immutable object. */
export function cachedSize<T extends object>(value: T, measure: (value: T) => number): number {
  let size = sizes.get(value);
  if (size === undefined) {
    size = measure(value);
    sizes.set(value, size);
  }
  return size;
}

/**
 * Roughly the JSON characters a task's activity takes, for the retention
 * alarm only. The bound itself is the schema's arithmetic (`state-bounds.ts`).
 */
export function activitySize(activity: TaskActivity): number {
  let size = 0;
  for (const run of activity.runs) size += cachedSize(run, jsonLength);
  for (const message of activity.outbox) size += cachedSize(message, jsonLength);
  for (const approval of activity.approvals) size += cachedSize(approval, jsonLength);
  for (const question of activity.questions) size += cachedSize(question, jsonLength);
  return size;
}

/**
 * At most `MAX_STEPS_PER_RUN` steps in each run and `MAX_STEPS_PER_TASK` in
 * the task: the oldest finished steps give way first (oldest runs first),
 * then the oldest open ones. Every drop is counted on its run.
 */
function capSteps(runs: Run[]): Run[] {
  let next = runs.map((run) => dropSteps(run, run.steps.length - MAX_STEPS_PER_RUN));
  let excess = next.reduce((sum, run) => sum + run.steps.length, 0) - MAX_STEPS_PER_TASK;
  for (const open of [false, true]) {
    if (excess <= 0) break;
    next = next.map((run) => {
      if (excess <= 0) return run;
      const drop = new Set<Step>();
      for (const step of run.steps) {
        if (excess <= 0) break;
        if (!open && isOpenStep(step)) continue;
        drop.add(step);
        excess -= 1;
      }
      return withoutSteps(run, drop);
    });
  }
  return next.every((run, index) => run === runs[index]) ? runs : next;
}

/** Drop a run's `excess` oldest steps, finished ones first. */
function dropSteps(run: Run, excess: number): Run {
  if (excess <= 0) return run;
  const drop = new Set<Step>();
  for (const step of run.steps) {
    if (drop.size >= excess) break;
    if (!isOpenStep(step)) drop.add(step);
  }
  for (const step of run.steps) {
    if (drop.size >= excess) break;
    drop.add(step);
  }
  return withoutSteps(run, drop);
}

/**
 * A run without some of its steps, every drop counted: on the run, and for
 * tool steps on the next tool step kept (`omittedBefore`), or at the run's
 * end, so the interface says in line where actions are not kept. Text
 * written before a dropped call is placed before the next call kept.
 */
function withoutSteps(run: Run, drop: Set<Step>): Run {
  if (drop.size === 0) return run;
  const steps: Step[] = [];
  const moved = new Map<string, string | null>();
  let waiting: string[] = [];
  let pending = 0;
  let tools = 0;
  for (const step of run.steps) {
    if (drop.has(step)) {
      if (step.kind === "tool") {
        pending += 1 + (step.omittedBefore ?? 0);
        tools += 1;
        if (step.toolCallId) waiting.push(step.toolCallId);
      }
      continue;
    }
    if (step.kind === "tool") {
      for (const id of waiting) moved.set(id, step.toolCallId);
      waiting = [];
      steps.push(pending ? { ...step, omittedBefore: (step.omittedBefore ?? 0) + pending } : step);
      pending = 0;
    } else steps.push(step);
  }
  for (const id of waiting) moved.set(id, null);
  const preambles = run.preambles?.map((p) =>
    p.beforeCall !== null && moved.has(p.beforeCall)
      ? { ...p, beforeCall: moved.get(p.beforeCall)! }
      : p,
  );
  return {
    ...run,
    steps,
    omittedSteps: run.omittedSteps + drop.size,
    omittedTools: (run.omittedTools ?? 0) + tools,
    ...(pending ? { omittedToolsAtEnd: (run.omittedToolsAtEnd ?? 0) + pending } : {}),
    ...(preambles ? { preambles } : {}),
  };
}

/**
 * Bound what a task keeps, by count: the newest finished runs, the newest
 * closed cards per run, the newest steer aliases, settled questions and
 * approvals, and steps per run and per task. Field lengths are bounded by the
 * schema where state is written. Idempotent.
 */
export function retainActivity(activity: TaskActivity): TaskActivity {
  let changed = false;
  const finished = activity.runs.filter((run) => isTerminal(run.state));
  let runs = activity.runs;
  if (finished.length > MAX_RUNS_PER_TASK) {
    const drop = new Set(finished.slice(0, finished.length - MAX_RUNS_PER_TASK));
    runs = runs.filter((run) => !drop.has(run));
    changed = true;
  }
  if (runs.some((run) => run.closedCards.length > MAX_CLOSED_CARDS)) {
    runs = runs.map((run) =>
      run.closedCards.length > MAX_CLOSED_CARDS
        ? { ...run, closedCards: run.closedCards.slice(-MAX_CLOSED_CARDS) }
        : run,
    );
    changed = true;
  }
  let runsOmitted = activity.runsOmitted;
  if (runs.length > MAX_RUN_LIST) {
    // Runs this client started are its user's: runs started elsewhere give way first, oldest first.
    let excess = runs.length - MAX_RUN_LIST;
    for (const mine of [false, true]) {
      runs = runs.filter((run) => {
        if (excess <= 0 || (run.origin === "local") !== mine) return true;
        excess -= 1;
        runsOmitted += 1;
        return false;
      });
    }
    changed = true;
  }
  const capped = capSteps(runs);
  if (capped !== runs) {
    runs = capped;
    changed = true;
  }
  let steerAliases = activity.steerAliases;
  const aliasKeys = Object.keys(steerAliases);
  if (aliasKeys.length > MAX_STEER_ALIASES) {
    steerAliases = Object.fromEntries(
      aliasKeys.slice(-MAX_STEER_ALIASES).map((key) => [key, activity.steerAliases[key]!]),
    );
    changed = true;
  }
  let queueAliases = activity.queueAliases;
  const queueKeys = Object.keys(queueAliases);
  if (queueKeys.length > MAX_QUEUE_ALIASES) {
    queueAliases = Object.fromEntries(
      queueKeys.slice(-MAX_QUEUE_ALIASES).map((key) => [key, activity.queueAliases[key]!]),
    );
    changed = true;
  }
  let questions = activity.questions;
  const settled = questions.filter((question) => question.status !== "pending");
  if (settled.length > MAX_SETTLED_QUESTIONS) {
    const drop = new Set(settled.slice(0, settled.length - MAX_SETTLED_QUESTIONS));
    questions = questions.filter((question) => !drop.has(question));
    changed = true;
  }
  let approvals = activity.approvals;
  const settledApprovals = approvals.filter((approval) => approval.status !== "pending");
  if (settledApprovals.length > MAX_SETTLED_APPROVALS) {
    const drop = new Set(
      settledApprovals.slice(0, settledApprovals.length - MAX_SETTLED_APPROVALS),
    );
    approvals = approvals.filter((approval) => !drop.has(approval));
    changed = true;
  }
  return changed
    ? { ...activity, runs, runsOmitted, steerAliases, queueAliases, questions, approvals }
    : activity;
}

/** A user row's idempotency key: under `__openclaw`, or on the row itself. */
function rowIdempotencyKey(message: RawRecord): string | null {
  return str(meta(message).idempotencyKey) ?? str(message.idempotencyKey);
}

/**
 * Whether a row key names a message this client kept pictures of, to find that copy
 * (`readSentPicture`): its own id, bare or with `:user` after it, or, for a message that isn't a
 * steer, `:user` after the run id its send's answer named. This is a lookup of the client's own
 * copy only; no row is taken as a message's delivery by it, which only the message's own key or a
 * keyless row at its sequence number gives (`reconcileOutbox`). A steer's `runId` is the run it
 * joined, another message's, so a steer is named by its own key only.
 */
export function namesOutgoing(
  rowKey: string | null,
  outgoing: Pick<OutgoingMessage, "id" | "mode" | "runId">,
): boolean {
  if (rowKey === null) return false;
  if (rowKey === outgoing.id || rowKey === `${outgoing.id}:user`) return true;
  return (
    outgoing.mode !== "steer" && outgoing.runId !== null && rowKey === `${outgoing.runId}:user`
  );
}

/** A user row the gateway wrote itself (`provenance.kind: "internal_system"`), never a person's message. */
function gatewayAuthored(message: RawRecord): boolean {
  const provenance = asRecord(message.provenance) ?? asRecord(meta(message).provenance);
  return provenance?.kind === "internal_system";
}

/** What a history request keeps of one message, to match it by sequence number (`reconcileOutbox`). */
export type SequenceEvidence = Pick<OutgoingMessage, "id" | "messageSeq" | "sessionId">;

/**
 * What a history request keeps of the outbox as it is asked: of each message the gateway had
 * accepted with a sequence number, that number, its id and the session it was bound to, and
 * nothing else of it (no words, no files). At most one task's outbox, dropped with the request.
 */
export function sequenceEvidence(outbox: readonly OutgoingMessage[]): SequenceEvidence[] {
  return outbox
    .filter(
      (message) =>
        (message.status === "sent" || message.status === "unconfirmed") &&
        message.messageSeq !== null,
    )
    .map((message) => ({
      id: message.id,
      messageSeq: message.messageSeq,
      ...(message.sessionId !== undefined ? { sessionId: message.sessionId } : {}),
    }));
}

/**
 * Match outgoing messages to the user rows history now holds, by identifiers
 * only: the row's idempotency key, or the `messageSeq` `chat.send` returned
 * when the row carries no key. Text is never evidence: a message no identifier
 * ties to a row stays visible, to be retried or deleted, rather than being
 * retired by a look-alike. Matched messages leave the outbox, and their runs
 * anchor to the row. A row's key is the id of the message it was sent as, bare
 * or with `:user` after it (`chat.send` keys the row by the send's idempotency
 * key, the message's id), so it is that message in whichever session of the
 * task the gateway wrote it, and no other: a run id a send's answer named, or
 * the run a steer joined, is not a message's identity. A message
 * bound to a session (`sessionId`) is settled by sequence number only from
 * history that names that session (`sessionId` here, null when the read named
 * none or a session past the id cap): another session's row at its number is
 * another message's, and one bound to a session past the id cap (empty) is
 * settled by its key alone. `asked` is
 * what the outbox held when the read was asked (`sequenceEvidence`): only a
 * sequence number a message already held then, bound to the session it is
 * bound to now, is matched, since the read may have been answered from before
 * a number the message was given since, or before a Resend bound it to another
 * session, and a row at that number is then another message's. A key is
 * matched however early the read was asked.
 */
export function reconcileOutbox(
  activity: TaskActivity,
  messages: unknown,
  sessionId: string | null = null,
  asked: readonly SequenceEvidence[] = activity.outbox,
): TaskActivity {
  const rows = (Array.isArray(messages) ? messages : [])
    .map((entry, index) => ({ message: asRecord(entry), index }))
    .filter(
      (row): row is { message: RawRecord; index: number } =>
        row.message?.role === "user" && !gatewayAuthored(row.message),
    );
  const used = new Set<number>();
  const anchors = new Map<string, string>();
  const matchedSteers = new Map<string, string>();
  const outbox = activity.outbox.filter((outgoing) => {
    if (
      outgoing.status !== "sending" &&
      outgoing.status !== "sent" &&
      outgoing.status !== "checking" &&
      outgoing.status !== "unconfirmed" &&
      outgoing.status !== "unknown" &&
      outgoing.status !== "failed"
    ) {
      return true;
    }
    // Bound to a session this history doesn't name: its sequence number is no evidence here.
    const elsewhere =
      outgoing.sessionId !== undefined &&
      (outgoing.sessionId === "" || outgoing.sessionId !== sessionId);
    const byKey = rows.find((row) => {
      const key = rowIdempotencyKey(row.message);
      return !used.has(row.index) && (key === outgoing.id || key === `${outgoing.id}:user`);
    });
    const bySeq =
      byKey ??
      (!elsewhere &&
      (outgoing.status === "sent" || outgoing.status === "unconfirmed") &&
      outgoing.messageSeq !== null &&
      asked.some(
        (each) =>
          each.id === outgoing.id &&
          each.messageSeq === outgoing.messageSeq &&
          each.sessionId === outgoing.sessionId,
      )
        ? rows.find(
            (row) =>
              !used.has(row.index) &&
              num(meta(row.message).seq) === outgoing.messageSeq &&
              rowIdempotencyKey(row.message) === null,
          )
        : undefined);
    if (!bySeq) return true;
    used.add(bySeq.index);
    anchors.set(outgoing.id, historyItemId(bySeq.message, bySeq.index));
    // A steer's row matched by its sequence number carries no key of the steer's: the run that took
    // it in knows it from now on by the row's own id (#1244).
    const rowId = str(meta(bySeq.message).id);
    if (bySeq !== byKey && outgoing.mode === "steer" && rowId !== null)
      matchedSteers.set(outgoing.id, rowId);
    return false;
  });
  if (outbox.length === activity.outbox.length) return activity;
  const runs = activity.runs.map((each) => {
    const steers = each.steers?.map((id) => matchedSteers.get(id) ?? id);
    const run =
      steers && steers.some((id, i) => id !== each.steers![i]) ? { ...each, steers } : each;
    const anchor = run.messageId ? anchors.get(run.messageId) : undefined;
    // This client's own message, matched by its key or the gateway's sequence number: keyed.
    return anchor
      ? {
          ...run,
          messageId: null,
          anchorItemId: run.anchorKeyed ? run.anchorItemId : anchor,
          anchorKeyed: true as const,
        }
      : run;
  });
  return { ...activity, outbox, runs };
}

/** Shown on a message the gateway accepted that history does not hold. */
export const UNCONFIRMED_ERROR =
  "The gateway accepted this message, but its history does not show it. It may not have been delivered.";

/** On a message the gateway says was stopped before it ran (#1299): Not sent, to send again or not. */
export const STOPPED_BEFORE_IT_REACHED =
  "Stopped before it reached the bot. Send it again if you still want it.";

/** Whether a message is unsent work this client still holds: its frame has not left. */
/** A message that hasn't left this device: queued, held, or sending before it went. */
export function notLeft(message: OutgoingMessage): boolean {
  if (message.status === "queued" || message.status === "held") return true;
  return (
    (message.status === "sending" || message.status === "awaiting-access") &&
    message.leftAt === null
  );
}

/**
 * After a confirmed Stop nothing starts by itself (conversation.md §15–16).
 * It is decided per stopped run, at the change that stops it: when a run that
 * was active becomes `stopped`, every message whose frame has not left
 * (`leftAt`) becomes `not-sent`, whatever its status said (queued, held, or
 * released and still waiting in the delivery chain), and their queued runs are
 * cancelled. Another run being active, or ending later, changes nothing. A
 * message whose frame left is not touched; it settles as the gateway answers
 * it. A message sent after the stop, or sent again by the person, was not
 * waiting when it stopped, so it is never parked by it.
 */
export function parkAfterStop(
  before: TaskActivity,
  after: TaskActivity,
  now: number,
): TaskActivity {
  // A turn this client stopped on its own as the gateway's follow-up to a Stop (#645) parks
  // nothing: what the person sent after their Stop is theirs to send.
  const stopped = after.runs.some((run) => {
    const was = findRun(before, run.id)?.state;
    return run.state === "stopped" && was !== undefined && isActive(was) && !run.stoppedAsFollowUp;
  });
  if (!stopped) return after;
  const parked = after.outbox.filter(notLeft);
  if (parked.length === 0) return after;
  let next = after;
  for (const message of parked) {
    next = updateMessage(cancelQueuedRun(next, message.id, now), message.id, {
      status: "not-sent",
      runId: null,
    });
  }
  return next;
}

/**
 * Steers the gateway answered it withdrew (`chat.abort` naming their own ids, the messages'
 * ids): never run, so on the shelf, Not sent, as a message a Stop parked is. Only a steer still
 * known by its alias alone qualifies. One whose own run the gateway's events showed (the alias
 * went with them) was delivered, and the answer stopped that run: it is not withdrawn.
 */
export function markWithdrawn(activity: TaskActivity, ids: readonly unknown[]): TaskActivity {
  let next = activity;
  for (const message of activity.outbox)
    if (
      // Sent as a steer, by its key's alias; a Resend since may have changed its mode.
      Object.hasOwn(activity.steerAliases, message.id) &&
      // A retry may be queued or parked under the same key when the confirmation arrives.
      // Keep that confirmation unless the steer is settled or the person cancelled the retry.
      message.steer === undefined &&
      message.status !== "cancelled" &&
      message.status !== "handled" &&
      ids.includes(message.id)
    )
      next = {
        // A Resend's own run under the withdrawn key never ran either.
        ...updateMessage(next, message.id, { status: "not-sent", steer: "withdrawn", runId: null }),
        runs: next.runs.filter((run) => run.id !== message.id || run.origin !== "local"),
      };
  return next;
}

/** Shown on a message no answer came for and history does not hold. */
export const UNKNOWN_ERROR =
  "No answer came from the gateway, and its history does not show this message. Whether it was received is not known.";

/**
 * After a history read: a message the gateway accepted whose run has ended,
 * and that the read did not tie to a row, is `unconfirmed`. Its run ending
 * means history should hold it; without a row nothing establishes delivery.
 * A message no answer came for (`checking`) was never shown to be accepted:
 * the read not finding it makes it `unknown`, never `unconfirmed`.
 */
export function markUnconfirmed(activity: TaskActivity): TaskActivity {
  let changed = false;
  const outbox = activity.outbox.map((message) => {
    if (message.status === "checking") {
      changed = true;
      return { ...message, status: "unknown" as const, error: UNKNOWN_ERROR };
    }
    if (message.status !== "sent") return message;
    const run = message.runId ? findRun(activity, message.runId) : undefined;
    if (run && !isTerminal(run.state)) return message;
    changed = true;
    return { ...message, status: "unconfirmed" as const, error: UNCONFIRMED_ERROR };
  });
  return changed ? { ...activity, outbox } : activity;
}

/**
 * Whether a failed run's card shows `run.error.message` as its reason: a plain failure, not
 * a message the gateway couldn't run, a gateway time limit, or a refused send (which draws no card).
 */
export function cardSaysError(run: Run): boolean {
  return (
    run.state === "failed" &&
    run.error?.kind !== "not-started" &&
    Boolean(run.error?.message?.trim()) &&
    !neverRan(run) &&
    !run.ending?.timeoutPhase
  );
}

/**
 * The history item a failed run's card says word for word (#723, #1277): the card stands in for
 * it, so the conversation, replies, activity and search leave the row out. A card with words of
 * its own, such as the gateway's time limit, leaves its row drawn.
 */
export function saidErrorRow(run: Run): string | undefined {
  return cardSaysError(run) ? run.errorItemId : undefined;
}

/**
 * The person's message that comes after a run's anchor, under which the run's ending is drawn: by
 * where the anchor stands in the transcript, since the anchor may be another session's message,
 * an assistant row (#645). An anchor the transcript doesn't show keeps the earlier rule (the user
 * message after it among the person's own). Null: the ending goes last.
 */
export function userMessageAfter(
  items: ReadonlyArray<{ id: string; role: string }>,
  anchor: string,
): string | null {
  const at = items.findIndex((item) => item.id === anchor);
  if (at < 0) {
    const users = items.filter((item) => item.role === "user").map((item) => item.id);
    return users[users.indexOf(anchor) + 1] ?? null;
  }
  return items.slice(at + 1).find((item) => item.role === "user")?.id ?? null;
}

/**
 * Where a finished run that history holds draws its ending and its line: before the person's
 * next message after every message sent into it, its steers included (#1244), or last (null).
 */
export function endingPlace(
  run: Run,
  transcript: Pick<Transcript, "items" | "runs" | "steerAliases" | "queueAliases">,
): string | null {
  const last = steersInto(run, transcript).at(-1)?.id ?? run.anchorItemId;
  return last === null ? null : userMessageAfter(transcript.items, last);
}

/**
 * A history item whose visible text is exactly a failed run's error, when the card shown
 * says those words: a gateway time limit or not-run card has words of its own (#1277).
 */
export function echoesError(item: TranscriptItem, run: Run): boolean {
  if (!cardSaysError(run)) return false;
  const text = item.blocks
    .flatMap((block) => (block.kind === "text" && block.text.trim() ? [block.text] : []))
    .join("\n\n");
  return echoesRunError(text, run);
}

/** A reply consisting of the gateway's failure, including escaped copies of the same words. */
export function echoesRunError(text: string, run: Run): boolean {
  if (run.state !== "failed") return false;
  // The row's text may escape punctuation for markdown ("fail\\."); the event's does not.
  const plain = (value: string) => value.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1").trim();
  const error = plain(run.error?.message ?? "");
  return error !== "" && plain(text) === error;
}

/**
 * The row of a stopped or failed run that history holds, between its message and `at`, that its
 * ending speaks for: its last text, when the gateway wrote the failure as that row (`echo`, the
 * card says it once), or a reply the gateway had not reported complete (`incomplete`).
 */
export function cutRow(
  run: Run,
  items: readonly TranscriptItem[],
  at: string | null,
): { kind: "echo" | "incomplete"; itemId: string } | null {
  if (run.state !== "stopped" && run.state !== "failed") return null;
  const group = items.slice(
    items.findIndex((item) => item.id === run.anchorItemId) + 1,
    at === null ? undefined : items.findIndex((item) => item.id === at),
  );
  const last = [...group]
    .reverse()
    .find(
      (item) =>
        item.role === "assistant" &&
        item.runless !== true &&
        item.blocks.some((block) => block.kind === "text" && block.text.trim()),
    );
  if (!last || stopNoteSaysCut(run)) return null;
  if (run.state === "failed" && echoesError(last, run))
    return last.blocks.every((block) => block.kind === "text")
      ? { kind: "echo", itemId: last.id }
      : null;
  return run.textComplete ? null : { kind: "incomplete", itemId: last.id };
}

/**
 * A confirmed stop draws its note, "Stopped after …", under the reply, so the reply needs no
 * "Couldn't finish" caption saying so again (#2430). A turn limit's card and an unconfirmed stop don't
 * say it.
 */
export function stopNoteSaysCut(run: Pick<Run, "state" | "outcomeKnown" | "turnLimit">): boolean {
  return run.state === "stopped" && run.outcomeKnown && (run.turnLimit ?? 0) === 0;
}

const saidRows = new WeakMap<object, ReadonlySet<string>>();

/**
 * The history item ids that a transcript's failed-turn cards stand in for: the row the gateway's
 * id ties to its run (`saidErrorRow`), and an anchored run's last row that only repeats its error
 * (`cutRow`), the only way a row with no gateway id is known (#1277). Read once per transcript:
 * every reply link of a conversation asks.
 */
export function saidErrorRows(
  transcript: Pick<Transcript, "items" | "runs" | "steerAliases" | "queueAliases">,
): ReadonlySet<string> {
  const kept = saidRows.get(transcript);
  if (kept) return kept;
  const ids = new Set<string>();
  for (const run of transcript.runs ?? []) {
    const id = saidErrorRow(run);
    if (id !== undefined) ids.add(id);
    if (run.anchorItemId === null) continue;
    const cut = cutRow(run, transcript.items, endingPlace(run, transcript));
    if (cut?.kind === "echo") ids.add(cut.itemId);
  }
  saidRows.set(transcript, ids);
  return ids;
}
