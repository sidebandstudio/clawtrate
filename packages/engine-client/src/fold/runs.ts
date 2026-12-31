// A task's turns as the runs its conversation draws, and each turn's work items as its steps.
import {
  BOT_MESSAGE_TOOL,
  engineRowTitle,
  MAX_STEP_PATHS,
  type CardCloseReason,
  type ClosedCard,
  type ReferenceRead,
  type PendingCard,
  type Run,
  type RunState,
  type Step,
} from "@clawtrate/core";
import {
  recoveryOf,
  runReport,
  FREE_MODELS_CHOICE,
  isModelLimitChoice,
  RULES_CHOICE,
  type AgentRequest,
  type T3Call,
  type Turn,
  type WorkItem,
} from "@clawtrate/engine/wire";
import { cardId, drawnAs } from "./cards.ts";

const ENDED: Record<string, RunState> = {
  finished: "completed",
  stopped: "stopped",
  failed: "failed",
};

function runState(turn: Turn, asking: boolean): RunState {
  if (turn.status === "queued") return "queued";
  if (turn.status !== "running") return ENDED[turn.status] ?? "completed";
  if (turn.stopRequested) return "stopping";
  return asking ? "waiting" : "running";
}

const STEP_STATUS: Record<string, Step["status"]> = {
  running: "running",
  completed: "done",
  failed: "failed",
  interrupted: "unknown",
};

/** The title an agent gives a command whose call named no command line: its tool's name. */
const COMMAND_TOOL = "Bash";

/**
 * A command's arguments as the engine recorded them: its command line, the item's title. Null when
 * the title is no command line, so no argument is shown that the call did not have.
 */
export const commandArgs = (item: WorkItem): { command: string } | null =>
  item.title.trim() === "" || item.title === COMMAND_TOOL ? null : { command: item.title };

/**
 * The calls whose item holds one of their arguments as its detail, by the item's title: Claude
 * Code's read, grep and glob, and an ACP agent's read. Each is the tool the screens read it as,
 * and that argument.
 */
const DETAIL_ARGS = new Map<string, readonly [tool: string, arg: string]>([
  ["Read", ["read", "path"]],
  ["Grep", ["grep", "pattern"]],
  ["Glob", ["glob", "pattern"]],
]);

const detailCall = (item: WorkItem) =>
  item.kind === "tool_call" ? DETAIL_ARGS.get(item.title) : undefined;

/** A `DETAIL_ARGS` call's argument: none once it failed, when its detail is its error. */
const detailArg = (item: WorkItem): string | null =>
  detailCall(item) !== undefined &&
  item.status !== "failed" &&
  typeof item.detail === "string" &&
  item.detail !== ""
    ? item.detail
    : null;

/**
 * The tool the screens read an item's line from (`lineOf`), and its arguments, by the item's kind:
 * a command is its command line, a file change its path, a search its query, a call in
 * `DETAIL_ARGS` its detail. Any other is drawn as the call its title names.
 */
function callOf(item: WorkItem): { toolName: string | null; args: Record<string, unknown> } {
  switch (item.kind) {
    case "command":
      return {
        toolName: "exec",
        args: { ...commandArgs(item), ...(item.does && { does: item.does }) },
      };
    case "file_change":
      return { toolName: "edit", args: { path: item.title } };
    case "search":
      return { toolName: "web_search", args: { query: item.title } };
    case "tool_call": {
      const known = detailCall(item);
      if (known === undefined) return { toolName: item.title, args: {} };
      const value = detailArg(item);
      return { toolName: known[0], args: value === null ? {} : { [known[1]]: value } };
    }
    default:
      return { toolName: null, args: {} };
  }
}

const text = (value: string) => ({ text: value, totalChars: value.length });

/**
 * A file change's files as the engine recorded them, at the paths its list of the task's files
 * names them by (`Step.files`): those it is changing while it runs; once done, only those it
 * changed. A file outside the bot's folder is recorded by its name alone, which a file in the
 * folder may share, so it is named by none. Nothing for any other item: a command's changes are
 * not recorded.
 */
function filesOf(item: WorkItem): Pick<Step, "files" | "details"> {
  if (item.kind !== "file_change" || !Array.isArray(item.changes) || item.changes.length === 0)
    return {};
  const done = item.status === "completed";
  const changed = done
    ? item.changes.some((change) => change.applied !== false)
    : item.status === "failed"
      ? false
      : null;
  // Its card reads whether it changed from its details, as from a file tool's result.
  const details = changed === null ? {} : { details: { changed } };
  const named = item.changes.filter(
    (change) => change.outside !== true && (!done || change.applied !== false),
  );
  const paths = [...new Set(named.map((change) => change.path))].slice(0, MAX_STEP_PATHS);
  return paths.length === 0 ? details : { ...details, files: { paths, changed, created: null } };
}

/**
 * The bot a call messages, by its id and its name, what it asked, and once it started a task that
 * task and its first turn when the engine named it (`messagedOf`).
 */
export type Messaged = NonNullable<Step["messaged"]> & { name: string };

/** A call of the engine's T3 Code tools, as its step keeps it: what its card shows. */
function t3Step({ threadId: _thread, runId: _run, ...call }: T3Call): NonNullable<Step["t3"]> {
  return call;
}

const messagedStep = ({ name: _name, ...messaged }: Messaged): NonNullable<Step["messaged"]> =>
  messaged;

/**
 * `messaged`: the bot a `message_bot` call messages, and the task it started. The call is then the
 * Messaged card's (`Step.messaged`), and its line names the bot (`label`). `startedTask`: the task
 * of the bot's own a `start_task` call started, which makes the call the "Started a task" card's
 * (`Step.startedTask`). Either one's Raw is the engine's record alone: its tool, its result and the
 * task it started; the engine keeps no input.
 */
export function stepOf(
  item: WorkItem,
  messaged: Messaged | null = null,
  startedTask: string | null = null,
): Step {
  const reasoning = item.kind === "thinking";
  // A `DETAIL_ARGS` call's detail is its argument, not what it said.
  const detail =
    typeof item.detail === "string" && item.detail !== "" && detailArg(item) === null
      ? item.detail
      : null;
  const status = STEP_STATUS[item.status] ?? "unknown";
  const open = status === "running";
  const { toolName, args } =
    messaged === null
      ? callOf(item)
      : { toolName: BOT_MESSAGE_TOOL, args: { label: messaged.name } };
  const started = messaged?.taskId ?? startedTask;
  const engineTitle = item.engineTitle === undefined ? null : engineRowTitle(item.engineTitle);
  return {
    id: `${reasoning ? "reasoning" : "tool"}:${item.id}`,
    kind: reasoning ? "reasoning" : "tool",
    title: item.title,
    toolName: reasoning ? null : toolName,
    toolCallId: reasoning ? null : item.id,
    status,
    startedAt: item.startedAt ?? null,
    endedAt: item.endedAt ?? null,
    // The title is enough for Readable, but the engine does not keep the call's input for Raw.
    argsText: null,
    // While it runs, what it has written so far; once done, its output (a command's tail).
    output: detail !== null && (open || reasoning) ? text(detail) : null,
    result: open || reasoning ? null : text(detail ?? ""),
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw:
      started === null
        ? null
        : {
            source: "live",
            runId: item.turnId,
            call: { tool: item.title },
            result: { detail: item.detail, startedTaskId: started },
          },
    rawSize: null,
    ...(reasoning ? {} : { args }),
    ...(messaged === null
      ? {}
      : {
          messaged: messagedStep(messaged),
        }),
    ...(startedTask === null ? {} : { startedTask }),
    ...(item.t3Call === undefined ? {} : { t3: t3Step(item.t3Call) }),
    // Only the engine's record says a call was its own: the fold kept it as the engine sent it.
    // Its title as the row shows it, which keeps the step within its bound.
    ...(item.engineTool === undefined ? {} : { engineTool: item.engineTool }),
    ...(item.engineTool !== undefined || item.service === undefined
      ? {}
      : { service: item.service }),
    ...(engineTitle === null ? {} : { engineTitle }),
    ...(item.engineTool !== undefined && item.existed === true ? { existed: true as const } : {}),
    ...(item.engineTool !== undefined && item.mayBeSaved === true
      ? { mayBeSaved: true as const }
      : {}),
    ...(item.kind === "command" ? { commandBearing: true } : {}),
    ...filesOf(item),
  };
}

const CLOSED: Record<string, CardCloseReason> = { answered: "answered", skipped: "dismissed" };

function card(request: AgentRequest): PendingCard {
  return { id: cardId(request), kind: drawnAs(request), since: request.createdAt };
}

function closedCard(request: AgentRequest, turn: Turn): ClosedCard {
  const ended = turn.status === "failed" ? "run-failed" : "run-ended";
  return {
    ...card(request),
    reason: CLOSED[request.status] ?? ended,
    ...(request.answeredAt === undefined ? {} : { answeredAt: request.answeredAt }),
  };
}

/** How Codex and Claude Code record a step that calls the engine's own `send_gmail`. */
const SEND_GMAIL_TITLES: ReadonlySet<string> = new Set([
  "clawtrate: send_gmail",
  "mcp__clawtrate__send_gmail",
]);

/**
 * Whether the turn's one unfinished action is an email whose own card says how it ended, so the
 * run needn't ask the person to check that action. The step's recorded name is enough here, and
 * marks nothing: each call opens at most one card, so a card more than the finished calls of that
 * name is the unfinished call's, and another server's tool of the same name only keeps the line.
 */
function emailSaysHowItEnded(
  items: readonly WorkItem[],
  requests: readonly AgentRequest[],
): boolean {
  const actions = items.filter((each) => each.kind !== "thinking");
  const unfinished = actions.filter(
    (each) => each.status === "interrupted" || each.status === "running",
  );
  const sends = (each: WorkItem) => each.kind === "tool_call" && SEND_GMAIL_TITLES.has(each.title);
  if (unfinished.length !== 1 || !sends(unfinished[0]!)) return false;
  const finished = actions.filter(
    (each) => sends(each) && (each.status === "completed" || each.status === "failed"),
  );
  // To everyone but the email's person, its card has only how it ended.
  const cards = requests.filter(
    ({ action, mailState }) => action?.mail !== undefined || mailState !== undefined,
  );
  return cards.length > finished.length;
}

/**
 * What a restart did to the turn, from its record alone (`Turn.recovery`), with where Review work
 * takes the person when it is an action: the one it names, or else the turn's last action, never
 * its thinking. Where it is a reply is found from the turn's replies (`recoveryReplies`).
 */
function recoveryOfTurn(
  turn: Turn,
  items: readonly WorkItem[],
  requests: readonly AgentRequest[],
): Pick<Run, "recovery"> {
  const kept = recoveryOf(turn.recovery);
  if (kept === undefined) return {};
  const { boundary } = kept;
  const actions = items.filter((each) => each.kind !== "thinking");
  const item =
    kept.outcome === "unknown" && boundary !== undefined && "item" in boundary
      ? (actions.find((each) => each.ordinal === boundary.item) ?? actions.at(-1))
      : undefined;
  return {
    recovery: {
      outcome: kept.outcome,
      ...(kept.reasons === undefined ? {} : { reasons: [...kept.reasons] }),
      ...(kept.action === true && !emailSaysHowItEnded(items, requests)
        ? { action: true as const }
        : {}),
      ...(item === undefined ? {} : { target: { kind: "step" as const, id: item.id } }),
    },
  };
}

/**
 * A run's recovery with what only the turn's replies tell (`replies`, its bot messages in order,
 * by their rows' ids and their ordinals in the task): Review work's reply, the one at the
 * boundary's ordinal, or else the last; and, for a run its agent took again, the first reply of
 * that attempt, before which it says so.
 */
export function recoveryReplies(
  run: Run,
  turn: Turn,
  replies: readonly { id: string; ordinal: number }[],
): Run {
  const recovery = run.recovery;
  const kept = recoveryOf(turn.recovery);
  if (recovery === undefined || kept === undefined || recovery.target !== undefined) return run;
  if (replies.length === 0) return run;
  const at = (id: string): Run => ({
    ...run,
    recovery: { ...recovery, target: { kind: "reply", id } },
  });
  if (kept.outcome === "resumed") {
    const own = `${turn.id}~${kept.generation}/`;
    return at((replies.find((each) => each.id.startsWith(own)) ?? replies[0]!).id);
  }
  const { boundary } = kept;
  if (kept.outcome !== "unknown" || boundary === undefined || !("message" in boundary)) return run;
  return at((replies.find((each) => each.ordinal === boundary.message) ?? replies.at(-1)!).id);
}

/**
 * The files the person gave the bot that a turn's items read, as the engine recorded them: each
 * once, in the order first read, as it was when last read. Nothing for a turn that read none.
 */
function filesReadOf(items: readonly WorkItem[]): Pick<Run, "filesRead"> {
  const read = new Map<string, ReferenceRead>();
  for (const { filesRead } of items)
    for (const { name, addedAt } of filesRead ?? [])
      read.set(name, { name, addedAt: Math.max(addedAt, read.get(name)?.addedAt ?? 0) });
  return read.size === 0 ? {} : { filesRead: [...read.values()] };
}

export type ReplyInfo = {
  messageId: string;
  text: string;
  whole: boolean;
  first: boolean;
} & Pick<Run, "textCall">;

/** Its message to go again at its plan's reset; nothing once a person ended that wait. */
function atResetOf({ retry }: Turn): Pick<Run, "atReset"> {
  if (retry === undefined) return {};
  const { at, state, why, week, triedAt } = retry;
  if (state === "scheduled") return { atReset: { at, state: "waiting" } };
  if (state === "queued")
    return { atReset: { at, state: "sent", ...(triedAt !== undefined && { triedAt }) } };
  if (why === "missed" || why === "moved") return { atReset: { at, state: why } };
  return why === "not-runnable" || why === "folder"
    ? { atReset: { at, state: "not-sent", ...(week && { week }) } }
    : {};
}

/** Part of a model's id: a dot only before a digit, so no file or address. */
const PART = String.raw`(?!\d+(?:\.\d+){3}(?:[/:]|$))[a-z0-9_-]+(?:\.\d[a-z0-9_-]*)*`;
/** A plain id, `[1m]` after it too. */
const PLAIN_ID = new RegExp(String.raw`^${PART}(?:\[\d+m\])?$`, "i");
/** One with its maker, and `:free` or `:8b` after it, but no port. A folder can look the same. */
const MAKERS_ID = new RegExp(
  String.raw`^${PART}(?:/@?${PART}(?::(?!\d+(?:/|$))[\w-]+)?){1,3}$`,
  "i",
);

/**
 * The model the turn's attempt asked for, where that says more than the one it reported (#6788).
 * What was typed as a model can be anything: nothing is said of what doesn't read as one, nor of
 * one with a slash until a program took it.
 */
function askedOf(turn: Turn, reported: string | undefined): Pick<Run, "asked"> {
  const { model, status } = turn;
  // Put back to wait, it has asked for none: its next attempt says which.
  if (model === undefined || status === "queued" || model === reported) return {};
  const took = (turn.handed || status === "finished") && turn.failureKind !== "model-refused";
  if (model.length > 100 || !(PLAIN_ID.test(model) || (took && MAKERS_ID.test(model)))) return {};
  const unrecorded = took && status !== "running" && reported === undefined;
  return { asked: { model, ...(unrecorded && { unrecorded: true as const }) } };
}

/**
 * One turn as a run: `text` is its reply, "" when none; `whole` once the engine holds it whole.
 * `first`: no message the conversation draws stands between the turn's own message and its reply,
 * so the reply's row is the one after that message (`replyRow`), known from the record's order.
 */
export function runOf(
  turn: Turn,
  items: readonly WorkItem[],
  requests: readonly AgentRequest[],
  text: ReplyInfo | null,
  messaged: (item: WorkItem) => Messaged | null = () => null,
  startedTask: (item: WorkItem) => string | null = () => null,
): Run {
  const report = runReport(turn.ranModel, turn.ranEffort, turn.subscriptionId !== undefined);
  const open = requests.filter((request) => request.status === "open");
  const approvals = new Map(
    requests.flatMap((r) => (r.itemId === undefined ? [] : [[r.itemId, r] as const])),
  );
  return {
    id: turn.id,
    bound: true,
    state: runState(turn, open.length > 0),
    ...(turn.status === "finished" && turn.noBrief === true && { noBrief: true as const }),
    origin: "gateway",
    messageId: null,
    anchorItemId: turn.messageId,
    anchorKeyed: true,
    phase: null,
    model: report.ranModel ?? null,
    reportedEffort: report.ranEffort ?? null,
    ...askedOf(turn, report.ranModel),
    text: text?.text ?? "",
    textSource: text === null ? null : "agent",
    textItemId: text?.messageId ?? null,
    ...(text?.textCall && { textCall: text.textCall }),
    ...(text?.first ? { textAfter: { call: null } } : {}),
    // Only a turn that finished wrote its whole reply; one stopped or failed was cut short. A
    // running turn's reply is whole once the engine holds it so.
    textComplete: turn.status === "finished" || (turn.status === "running" && text?.whole === true),
    steps: items.map((item) => {
      const step = stepOf(item, messaged(item), startedTask(item));
      const approval = approvals.get(item.id);
      if (approval === undefined) return step;
      // The call waits on its approval while it is open; the link stays, so its card can say which
      // approval it waited on.
      const waiting = approval.status === "open" && step.status === "running";
      return { ...step, approvalId: cardId(approval), status: waiting ? "waiting" : step.status };
    }),
    pendingCards: open.map(card),
    suspendedCards: [],
    closedCards: requests
      .filter((request) => request.status !== "open")
      .map((r) => closedCard(r, turn)),
    startedAt: turn.startedAt,
    // Whether the turn's message reached the agent's program is the engine's to say (`handed`),
    // never its start time: a failed turn whose message never did is drawn as one that never ran.
    reportedStartAt: turn.status === "failed" && !turn.handed ? null : turn.startedAt,
    ...(turn.handed ? { startSaid: true as const } : {}),
    ...atResetOf(turn),
    endedAt: turn.endedAt,
    ...(turn.status === "failed" && turn.worksOn !== undefined && { failedOn: turn.worksOn }),
    error:
      turn.status === "failed"
        ? {
            message: turn.failureMessage ?? "",
            kind: turn.failureKind,
            ...(turn.failureKind === "usage-limit" && turn.resetsAt !== null
              ? { resetsAt: turn.resetsAt }
              : {}),
            ...(turn.failureKind === "usage-limit" && turn.failureChoice === FREE_MODELS_CHOICE
              ? { free: true as const }
              : {}),
            // Where its program was missing, signed out or refused the model, when that was another
            // computer.
            ...((turn.failureKind === "not-found" ||
              turn.failureKind === "not-signed-in" ||
              turn.failureKind === "model-refused") &&
            turn.worksOn !== undefined
              ? { worksOn: turn.worksOn }
              : {}),
            ...(turn.failureKind === "usage-limit" && isModelLimitChoice(turn.failureChoice)
              ? { choice: turn.failureChoice }
              : {}),
            // The choice an authentication was asked for, or the model refused, on those alone.
            ...((turn.failureKind === "auth-required" || turn.failureKind === "model-refused") &&
            typeof turn.failureChoice === "string" &&
            turn.failureChoice !== ""
              ? { choice: turn.failureChoice }
              : {}),
            ...(turn.failureKind === "other" && turn.failureChoice === RULES_CHOICE
              ? { rules: true as const }
              : {}),
            ...((turn.failureKind === "model-refused" ||
              turn.failureKind === "busy" ||
              turn.failureKind === "process-ended" ||
              turn.failureKind === "other") &&
            typeof turn.failureDetail === "string" &&
            turn.failureDetail !== ""
              ? { detail: turn.failureDetail }
              : {}),
            // The subscription it ran on, as the record kept it: never the bot's current one.
            // A limit on another computer belongs to its own plan. Its id can name an unrelated
            // subscription here, so show the run’s reset without a link to a local plan.
            ...(!(turn.failureKind === "usage-limit" && turn.worksOn !== undefined) &&
            typeof turn.subscriptionId === "string" &&
            turn.subscriptionId !== ""
              ? { subscription: turn.subscriptionId }
              : {}),
          }
        : null,
    // A Stop is a person's, through the engine, which keeps that one was asked but not when. No
    // screen shows the time, only whether it stands.
    stopRequestedAt: turn.stopRequested ? (turn.endedAt ?? turn.startedAt ?? turn.createdAt) : null,
    // What a message sent now does: steer this turn, or wait for one of its own.
    ...(turn.status === "running" ? { steerable: turn.canSteer && !turn.stopRequested } : {}),
    ...(turn.status === "running" && turn.worksOn !== undefined && { filesWait: true as const }),
    // What that Stop did to the runs the turn's messages to other bots started, as the record says.
    ...(turn.handoffs?.length
      ? { handoffs: turn.handoffs.map(({ taskId, botId, stop }) => ({ taskId, botId, stop })) }
      : {}),
    ...(turn.status === "stopped" && turn.failureKind === "engine-restarted"
      ? { restarted: true as const }
      : {}),
    // A step or a card of it says that its program had the message, by the engine's own rule. One a
    // restart or the turn limit stopped says that itself.
    ...(turn.status === "stopped" &&
    turn.handed === false &&
    items.length + requests.length === 0 &&
    turn.stopReason === null &&
    turn.failureKind !== "engine-restarted" &&
    turn.recovery === undefined
      ? { notGiven: true as const }
      : {}),
    ...recoveryOfTurn(turn, items, requests),
    ...filesReadOf(items),
    finishedBeforeStop: false,
    stopError: null,
    lastSeq: null,
    ending: null,
    outcomeKnown: true,
    // The engine records a turn's messages and items only while it runs, so the record of an
    // ended turn holds every row of it.
    ...(ENDED[turn.status] === undefined ? {} : { endReadWhole: true as const }),
    attemptErrors: [],
    omittedSteps: 0,
    reasoningAnchor: null,
    nextReasoning: 0,
    reasoningRevision: 0,
  };
}
