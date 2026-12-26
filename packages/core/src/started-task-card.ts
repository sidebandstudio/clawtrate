// The "Started a task" card (F-587): each task a bot starts with the gateway's `sessions_spawn`
// (`visible: true`), or on OpenClaw 2026.11.10 with `sessions_create`, in the conversation it was
// started from. A typed view over that call's step
// and the task list; nothing is kept. What the bot wrote, its label and its brief, is content,
// cleaned and bounded like any title. Which task the card opens, and that it was started from
// here, come only from the gateway's own fields: the call's result names the task
// (`childSessionKey`), and the task list of this connection lists that task as started from this
// conversation (`Task.startedBy.fromKey`).

import { providerName } from "./accounts.ts";
import { BOT_MESSAGE_TOOL, callArgs, resultBody, sendDetails } from "./cards.ts";
import { cleanLine } from "./gateway-names.ts";
import { asRecord, botIdFromSessionKey, REPORT_RUN_PREFIX } from "./mapping.ts";
import { isOpenStep, type Run, type Step, type StepRaw } from "./runs.ts";
import { CREATE_TASK_TOOL, START_TASK_TOOL } from "./start-tasks.ts";
import { MAX_TITLE_CHARS } from "./state-bounds.ts";
import type { ClawtrateState, Task, TaskStatus, TranscriptItem } from "./types.ts";

/** The longest first line of a brief a card shows. */
export const MAX_BRIEF_LINE_CHARS = 280;

/** The longest refusal reason a card shows. */
export const MAX_REFUSAL_CHARS = 1_120;

export type StartedTaskState =
  /** The call is open: nothing yet says whether the gateway started the task. */
  | "starting"
  /** The gateway started it, and the task list here does not list it as started from here. */
  | "started"
  /** Listed as started from here, and its row says nothing of a run: the sidebar shows no state. */
  | "idle"
  // The task's own state, as its row in the task list says it (`Task.status`).
  | "queued"
  | "working"
  | "waiting"
  | "blocked"
  | "done"
  | "done-with-failures"
  | "failed"
  | "stopped"
  /** The gateway refused the start or it failed: `reason` says why, in the gateway's words. */
  | "couldnt-start"
  /** The call closed without a result that says what happened. */
  | "unknown";

/** A listed task's state, word for word what its row in the task list says. */
const FROM_STATUS: Record<TaskStatus, StartedTaskState> = {
  running: "working",
  queued: "queued",
  waiting: "waiting",
  blocked: "blocked",
  done: "done",
  idle: "idle",
  "done-with-failures": "done-with-failures",
  failed: "failed",
  stopped: "stopped",
};

export type StartedTaskCard = {
  /** Its run and its step: one card per call, though an agent may name calls alike in two runs. */
  id: string;
  stepId: string;
  toolCallId: string | null;
  /** The run of this conversation that made the call. */
  runId: string;
  /**
   * The bot doing the work: the one the result's task key names, or before a result, or for a
   * refusal, the call's `agentId`. Null when neither names one: the conversation's own bot.
   */
  agentId: string | null;
  /** The bot's label for the task, cleaned and bounded. */
  label: string | null;
  /** The first line of the bot's brief, cleaned and bounded. */
  brief: string | null;
  /** The task the gateway's result names (`childSessionKey`), only on an accepted start. */
  taskKey: string | null;
  /**
   * That task in this connection's task list, listed as started from this conversation: the only
   * task Open goes to, and the only source of its state. Null when the list does not hold it so.
   */
  task: Task | null;
  /** What the card calls the task: its listed title, or the bot's label. */
  title: string | null;
  state: StartedTaskState;
  /**
   * The gateway's reason, as it gave it, when the start was refused or failed, or when a task it
   * made never ran its first message (`firstRunFailed`).
   */
  reason: string | null;
  /**
   * The gateway made the task but its first run didn't start (OpenClaw 2026.11.10's
   * `sessions_create` answering `runStarted: false` with its `runError`): the card keeps the task
   * and says the brief didn't run, with `reason`. Also when the task's row says its first message
   * failed because the task was still being set up (`Task.stillSettingUp`, #1314), with no reason.
   */
  firstRunFailed: boolean;
  /**
   * The model the gateway's model allowlist refused the start for (`modelRefusal`), when that is
   * the reason: the card says so in plain words instead of the gateway's.
   */
  refusedModel: RefusedModel | null;
  /** `result.status` exactly as sent. */
  resultStatus: string | null;
  /** The transcript item of the bot's report after the task ended (`REPORT_RUN_PREFIX`). */
  reportedBack: string | null;
  requestedAt: number | null;
  endedAt: number | null;
  correction: number;
};

/** A model as the gateway names it, `<provider>/<model>`, split at its first slash. */
export type RefusedModel = { provider: string; model: string };

/**
 * The model a refused start names, when the gateway refused it because its model allowlist
 * (`modelPolicy.allow`) doesn't allow that model; null for any other reason. Read from the
 * gateway's own words, on both versions (docs/research, #799):
 * - a start with no `model`, whose task would run on the conversation's model:
 *   `model not allowed: <provider/model>` (2026.10.6 and 2026.11.10);
 * - a start naming a `model`: `sessions_spawn model "<asked>" is not usable: model not allowed:
 *   <provider/model>`, to which 2026.11.10 adds `. Rejected by <list>. Add the model or its
 *   provider wildcard to <list>, or choose an allowed model.`
 */
export function modelRefusal(error: string | null): RefusedModel | null {
  // Checked before trimming, which would drop a leading or trailing U+FEFF and keep the rest.
  if (UNSHOWABLE.test(error ?? "")) return null;
  const text = error?.trim() ?? "";
  // The model's name echoes what the bot asked for. One with a control or format character (a
  // bidirectional override or isolate, a zero-width character) could be drawn as another name,
  // and cleaning it would show a name the gateway didn't give: so it is no recognised refusal,
  // and the card keeps the gateway's words, cleaned and quoted, as for any other. A text past the
  // card's bound for those words is not read either.
  if (text.length > MAX_REFUSAL_CHARS) return null;
  const found = MODEL_REFUSAL.exec(text);
  return found ? { provider: found[1]!, model: found[2]! } : null;
}
/** Control, format (bidirectional overrides and isolates, zero-width), private-use or unassigned. */
const UNSHOWABLE = /\p{C}/u;
const MODEL_REFUSAL =
  /^(?:sessions_spawn model "[^"\r\n]*" is not usable: )?model not allowed: ([^\s/]+)\/(\S+?)(?:\. Rejected by \S+\. Add the model or its provider wildcard to \S+, or choose an allowed model\.)?$/;

/** What the card says of a start refused for its model (`refusedModel`). */
export function refusedModelLine(ref: RefusedModel): string {
  return `This gateway doesn't allow tasks on ${providerName(ref.provider)}'s ${ref.model}.`;
}

export type StartedTaskInput = {
  runs: Run[];
  items: TranscriptItem[];
  /** The conversation the cards are drawn in. */
  taskKey: string;
  /** The task list of the connection the conversation is shown from (`tasksShownHere`). */
  tasks: Record<string, Task[]>;
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** The first line with text of what a bot wrote, cleaned (`cleanLine`) and cut to `max`; null when none. */
function firstLine(value: unknown, max: number): string | null {
  const text = str(value);
  const line = text?.split(/\r?\n/).find((each) => cleanLine(each, max) !== "");
  return line ? cleanLine(line, max) : null;
}

/**
 * The call's arguments: the whole payload when it is here, else what the step keeps of them
 * (`Step.args`), as an open call's payload is not read before it ends.
 */
function argsOf(step: Step, raw: StepRaw | null): Record<string, unknown> | null {
  return callArgs(raw) ?? step.args ?? null;
}

/**
 * What the call's result says: the whole payload's, else the tool's JSON object as the step keeps
 * its result text, when it keeps all of it. A start's result is a short object, so the step holds
 * it whole; a payload that could not be read, or was let go, then leaves the card what it knew.
 */
function resultOf(step: Step, raw: StepRaw | null): Record<string, unknown> | null {
  if (step.toolName === CREATE_TASK_TOOL) return createdOf(step, raw);
  const details = sendDetails(resultBody(raw));
  if (details) return details;
  const kept = keptResult(step);
  return kept && str(kept.status) ? kept : null;
}

/** The tool's JSON object as the step keeps its result text, when it keeps all of it. */
function keptResult(step: Step): Record<string, unknown> | null {
  // Kept whole by this app, and not cut by the gateway when it stored the row (`resultCut`).
  if (!step.result || step.resultCut === true || step.result.text.length < step.result.totalChars)
    return null;
  return jsonObject(step.result.text);
}

function jsonObject(text: unknown): Record<string, unknown> | null {
  if (typeof text !== "string") return null;
  try {
    const parsed = asRecord(JSON.parse(text));
    return parsed && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A `sessions_create` result read as a start's. A refusal is the gateway's `{status, tool, error}`,
 * as `sessions_spawn`'s; a task it made is `{sessionKey, sessionId, runStarted, runId}`, with no
 * status, whose `details` carry the same in the run's events and only `sessionKey` in history
 * (its display projection; OpenClaw 2026.11.10): it reads as
 * `{status: "accepted", childSessionKey}` with the rest of what the text says.
 */
function createdOf(step: Step, raw: StepRaw | null): Record<string, unknown> | null {
  const body = resultBody(raw);
  const blocks = Array.isArray(body?.content) ? body.content : [];
  const texts = blocks.map((block) => asRecord(block)).filter((block) => block?.type === "text");
  const fromText = texts.length === 1 ? jsonObject(texts[0]!.text) : null;
  const details = asRecord(body?.details);
  const result =
    fromText || details ? { ...fromText, ...(details ?? {}) } : body ? null : keptResult(step);
  if (!result) return null;
  if (str(result.status)) return result;
  const key = str(result.sessionKey);
  return key ? { ...result, status: "accepted", childSessionKey: key } : null;
}

/** A hidden helper's key (`agent:<bot>:subagent:<id>`): the task list leaves it out. */
const HIDDEN_KEY = /^agent:[^:]+:subagent:/;

/**
 * Whether a call is a task started for the person to see: the gateway's `sessions_spawn`, whose
 * result names a task outside the hidden helpers, or, before a result and for a refusal, whose
 * call asked for one (`visible: true`); or 2026.11.10's `sessions_create`, which makes nothing
 * else. A hidden helper stays a step line.
 */
export function isTaskStart(step: Step, raw: StepRaw | null): boolean {
  if (step.kind !== "tool") return false;
  if (step.startedTask !== undefined) return true;
  // `sessions_create` makes only tasks the person sees.
  if (step.toolName === CREATE_TASK_TOOL) return true;
  if (step.toolName !== START_TASK_TOOL) return false;
  const details = resultOf(step, raw);
  const key = details?.status === "accepted" ? str(details.childSessionKey) : null;
  if (key) return !HIDDEN_KEY.test(key);
  return argsOf(step, raw)?.visible === true;
}

/**
 * The task list as the conversation on screen may use it: the list in state when it was read on
 * the gateway the host is pointed at now (`discovery.tasksRead`), else none. The host resets the
 * list and every transcript together when it is pointed at another gateway, so a conversation and
 * the list in one state are the same gateway's; this keeps a card from using a list read on
 * another target or another gateway's identity whatever the order of updates.
 */
export function tasksShownHere(
  state: Pick<ClawtrateState, "tasksByBot" | "discovery" | "connection">,
): Record<string, Task[]> {
  const read = state.discovery.tasksRead;
  const { target, gatewayId, connectedAt } = state.connection;
  if (!read) return state.tasksByBot;
  // While either side's gateway is unnamed (a list read before the gateway named itself, or a
  // connection whose gateway hasn't named itself yet), the list holds only on the connection that
  // read it; once both are named, they must name the same gateway.
  const same =
    read.target === target &&
    (read.gatewayId === null || gatewayId === null
      ? read.connectedAt === connectedAt
      : read.gatewayId === gatewayId);
  return same ? state.tasksByBot : NONE;
}

/** No tasks: one object, so a view that compares lists sees no change. */
const NONE: Record<string, Task[]> = Object.freeze({});

/** The listed task with this key that the list says was started from `fromKey`, or null. */
export function startedTaskOf(
  tasks: Record<string, Task[]>,
  key: string | null,
  fromKey: string,
): Task | null {
  if (!key) return null;
  for (const list of Object.values(tasks)) {
    const task = list.find((each) => each.key === key);
    if (task) return task.startedBy?.fromKey === fromKey ? task : null;
  }
  return null;
}

/**
 * Whether a run id as `chat.history` gives it is `id` with parts masked. The gateway's history
 * redaction can take a secret-looking stretch of a report's run id (a run of digits in a random
 * key, say) and keep only its first and last characters around "…" (`maskToken`, OpenClaw
 * 2026.10.6). So each "…" stands for at least one character, and what it keeps is in order.
 */
export function maskedFrom(seen: string, id: string): boolean {
  const parts = seen.split("…");
  if (parts.length < 2 || !id.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (const part of parts.slice(1, -1)) {
    const found = id.indexOf(part, at + 1);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1)!;
  return id.endsWith(last) && id.length - last.length > at;
}

/**
 * The bot's report after this start's own run ended: the item whose run is exactly that report.
 * One the gateway's redaction masked counts only when, of every report this conversation's own
 * calls can bring (`candidates`: each start's and each follow-up's), this start's alone fits it.
 */
function reportOf(
  items: TranscriptItem[],
  key: string | null,
  runId: string | null,
  candidates: readonly string[],
): string | null {
  if (!key || !runId) return null;
  const run = `${REPORT_RUN_PREFIX}${key}:${runId}`;
  const reports = items.filter((item) => item.role === "assistant" && item.reportRunId);
  const exact = reports.find((item) => item.reportRunId === run);
  if (exact) return exact.id;
  const masked = reports.find(
    (item) =>
      item.reportRunId!.includes("…") &&
      maskedFrom(item.reportRunId!, run) &&
      candidates.filter((each) => maskedFrom(item.reportRunId!, each)).length === 1,
  );
  return masked?.id ?? null;
}

/**
 * Every report this conversation's own calls can bring, as `announce:v1:<task key>:<run>`: each
 * accepted start's (hidden helpers' included) and each follow-up's, from the gateway's results.
 */
function reportCandidates(runs: Run[], rawOf: (step: Step, run: Run) => StepRaw | null): string[] {
  const out: string[] = [];
  for (const run of runs) {
    for (const step of run.steps) {
      if (step.kind !== "tool") continue;
      if (
        step.toolName !== START_TASK_TOOL &&
        step.toolName !== CREATE_TASK_TOOL &&
        step.toolName !== BOT_MESSAGE_TOOL
      )
        continue;
      const result = resultOf(step, rawOf(step, run));
      const key = str(result?.childSessionKey) ?? str(result?.sessionKey);
      const child = str(result?.runId);
      if (key && child) out.push(`${REPORT_RUN_PREFIX}${key}:${child}`);
    }
  }
  return out;
}

/**
 * The card of an engine's `start_task` call (`Step.startedTask`): started, a task of the bot's own.
 * The engine keeps no status and no input of the call, so the card claims no result status and
 * shows no brief line; Open and the state come from the task list, as on a gateway.
 */
function engineStartedCard(
  step: Step,
  run: Run,
  taskKey: string,
  input: StartedTaskInput,
): StartedTaskCard {
  const task = startedTaskOf(input.tasks, taskKey, input.taskKey);
  return {
    id: `${run.id}:${step.id}`,
    stepId: step.id,
    toolCallId: step.toolCallId,
    runId: run.id,
    agentId: null,
    label: null,
    brief: null,
    taskKey,
    task,
    title: task ? cleanLine(task.title, MAX_TITLE_CHARS) || null : null,
    state: task ? FROM_STATUS[task.status] : "started",
    reason: null,
    firstRunFailed: false,
    refusedModel: null,
    resultStatus: null,
    reportedBack: null,
    requestedAt: step.startedAt,
    endedAt: step.endedAt,
    correction: step.correction,
  };
}

function startedTaskCard(
  step: Step,
  run: Run,
  raw: StepRaw | null,
  input: StartedTaskInput,
  candidates: readonly string[],
): StartedTaskCard {
  if (step.startedTask !== undefined) return engineStartedCard(step, run, step.startedTask, input);
  const args = argsOf(step, raw);
  const details = resultOf(step, raw);
  const status = str(details?.status);
  const accepted = status === "accepted";
  const taskKey = accepted ? str(details?.childSessionKey) : null;
  const childRun = accepted ? str(details?.runId) : null;
  const task = startedTaskOf(input.tasks, taskKey, input.taskKey);
  // A task made whose first run didn't start (only `sessions_create` says so): `runStarted: false`
  // with the gateway's `runError`. Without one it is a task made with no message, idle by design
  // (`createSessionsCreateTool` adds `runError` only when a message was given).
  // A task made whose first message the gateway couldn't run because the task was still being set
  // up (#1314): its row names that run (`Task.stillSettingUp`). The gateway's words aren't shown.
  const firstRunFailed =
    (accepted && details?.runStarted === false && str(details?.runError) !== null) ||
    (childRun !== null && task?.stillSettingUp === childRun);
  const labelText = str(args?.label);
  const label = labelText ? cleanLine(labelText, MAX_TITLE_CHARS) || null : null;
  const hasResult = (raw?.result !== null && raw?.result !== undefined) || step.result !== null;

  let state: StartedTaskState;
  let reason: string | null = null;
  let given: string | null = null;
  if (isOpenStep(step)) state = "starting";
  else if (accepted) {
    state = task ? FROM_STATUS[task.status] : "started";
    // Its brief never ran: failed, until its row says a run of its own (the person wrote in it).
    if (firstRunFailed && (state === "started" || state === "idle")) state = "failed";
    if (firstRunFailed) reason = str(details?.runError);
  } else if (status === "forbidden" || status === "error") {
    state = "couldnt-start";
    given = str(details?.error);
    reason = given ?? step.error;
  } else if (hasResult && step.status === "failed") {
    // A result that is not the gateway's object (an exception's text): still a refusal, in its words.
    state = "couldnt-start";
    reason = step.error;
  } else state = "unknown";

  return {
    id: `${run.id}:${step.id}`,
    stepId: step.id,
    toolCallId: step.toolCallId,
    runId: run.id,
    agentId: (taskKey ? botIdFromSessionKey(taskKey) : null) ?? str(args?.agentId),
    label,
    // `sessions_create` calls the brief `message`.
    brief: firstLine(args?.task ?? args?.message, MAX_BRIEF_LINE_CHARS),
    taskKey,
    task,
    // The listed title is the gateway's copy of a label a bot or person wrote: cleaned the same way.
    title: (task ? cleanLine(task.title, MAX_TITLE_CHARS) : "") || label,
    state,
    reason: reason === null ? null : cleanLine(reason, MAX_REFUSAL_CHARS) || null,
    firstRunFailed,
    // Only from the gateway's own result object, never an exception's text.
    refusedModel: modelRefusal(given),
    resultStatus: status,
    reportedBack: reportOf(input.items, taskKey, childRun, candidates),
    requestedAt: step.startedAt,
    endedAt: step.endedAt,
    correction: step.correction,
  };
}

/** The "Started a task" cards of a conversation, in the order of its calls. */
export function selectStartedTasks(
  input: StartedTaskInput,
  rawOf: (step: Step, run: Run) => StepRaw | null = (step) => step.raw,
): StartedTaskCard[] {
  const cards: StartedTaskCard[] = [];
  const candidates = reportCandidates(input.runs, rawOf);
  for (const run of input.runs) {
    for (const step of run.steps) {
      const raw = rawOf(step, run);
      if (isTaskStart(step, raw)) cards.push(startedTaskCard(step, run, raw, input, candidates));
    }
  }
  return cards;
}
