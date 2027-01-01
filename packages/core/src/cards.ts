// Message cards: a typed view over steps, for the "Messaged <bot>" card and the
// "Messaged T3 Code" card. Steps are not changed. Every field comes from the
// step's own call and result as they were sent; where the events do not tie two
// things together, the selector does not either.

import type { ApprovalCard } from "./approvals.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import {
  isOpenStep,
  isTerminal,
  runHasAnswer,
  type Run,
  type RunState,
  type Step,
  type StepRaw,
} from "./runs.ts";
import type { MessageFile } from "./types.ts";

/** The state of another session's run, when this connection received its events. */
export type LinkedRun = {
  id: string;
  sessionKey: string;
  state: RunState;
  /**
   * False when the run is known to have ended but not how (the engine's
   * `outcomeKnown`): its state is then a stand-in and says nothing about the
   * recipient's outcome.
   */
  outcomeKnown: boolean;
  /** True when the run has a readable answer of its own, not an empty or quiet end. */
  hasAnswer: boolean;
  startedAt: number | null;
  endedAt: number | null;
};

/** A message that reached this task from another session (`provenance.kind: "inter_session"`). */
export type InterSessionMessage = {
  /** The transcript item it is. */
  itemId: string;
  text: string;
  sourceSessionKey: string | null;
  sourceTool: string | null;
  senderLabel: string | null;
  senderAgentId: string | null;
  timestamp: number | null;
  /**
   * The run the gateway's row is keyed to (`<runId>:user`, with no run id of its own): the turn it
   * started, shown by this row even when that turn wrote none of its own (#842).
   */
  runId?: string;
  /** On the engine, the files that came with it. */
  files?: MessageFile[];
  /** On the engine, its word on a T3 Code thread the bot wrote to or started: from T3 Code. */
  t3Code?: true;
  /** Paths of fields cut to their bound. */
  cut?: string[];
};

export type BotMessageState =
  // Non-terminal
  /**
   * The call started; delivery is not established. A tool start, or a
   * `toolCall` in history, is the model's request: the gateway may not have
   * executed it.
   */
  | "started"
  | "waiting-for-approval"
  | "sent"
  | "working"
  | "recipient-waiting"
  | "no-reply-yet"
  /**
   * The send was accepted and the recipient's run has ended, but nothing
   * established how: no reply came back in the call, and the run's outcome is
   * unknown.
   */
  | "recipient-outcome-unknown"
  /** The call ended without a result that says what happened, or the sender was stopped. */
  | "unknown"
  // Terminal
  | "replied"
  | "failed"
  | "blocked-by-policy"
  | "not-sent"
  | "recipient-stopped";

export type Recipient = {
  sessionKey: string | null;
  /** From the key's `agent:<id>:` prefix, or the arguments' `agentId`. */
  agentId: string | null;
  label: string | null;
  /** Where the recipient was read from: the result's session key, or the call's arguments. */
  source: "result" | "arguments" | null;
};

export type BotMessageCard = {
  /** Its run and its step: one card per call, though an agent may name calls alike in two runs. */
  id: string;
  stepId: string;
  toolCallId: string | null;
  /** The sender's run. */
  runId: string;
  recipient: Recipient;
  /** A call of the engine's own (`Step.messaged`), whose record says what became of it. */
  engine?: true;
  /** `args.message`. */
  text: string | null;
  /** Only the start of the message is in `text`. */
  textCut?: true;
  /** On the engine, the files it carries: each with its id once sent, else by its name alone. */
  files?: MessageFile[];
  /** `result.details.reply`. A late reply is never attached: no identifier ties it to one card. */
  reply: { text: string } | null;
  /** `result.details.runId`: the recipient's run. */
  recipientRunId: string | null;
  unavailable?: NonNullable<Step["messaged"]>["unavailable"];
  recipientRunState: RunState | null;
  /** True when the recipient's run has a readable answer of its own, once seen. */
  recipientRunHasAnswer: boolean;
  /** `result.details.status` exactly as sent. */
  resultStatus: string | null;
  /** The error the call returned or its result states, whenever it has one, including after Stop. */
  error: string | null;
  /**
   * Whether the message reached the recipient is not established: the call
   * closed without a result, or its result says it was aborted, or it failed
   * while the sender was stopped without a delivery status.
   */
  deliveryUncertain: boolean;
  state: BotMessageState;
  approvalId: string | null;
  /**
   * When the model asked for the send (the tool's start). A request is not a
   * delivery: approval or execution may follow minutes later.
   */
  requestedAt: number | null;
  /** When the gateway reports the message sent. It reports no such time, so this stays null. */
  sentAt: null;
  /** When this connection saw the call's result, if it has one. */
  resultAt: number | null;
  endedAt: number | null;
  /** Bumped when the gateway explicitly corrected the call's result; previous card states then do not hold. */
  correction: number;
};

export type T3CodeState =
  /** The engine is sending it: its call is open and T3 Code hasn't answered. */
  | "sending"
  | "sent"
  /** T3 Code took it, and runs it once the thread's current work ends. */
  | "queued"
  /** T3 Code took it as the answer it was waiting for. */
  | "answered"
  /**
   * It got there, and this is what T3 Code last said of the thread; `waiting` is for the person.
   * `expired` is once the engine stopped asking after a day.
   */
  | NonNullable<NonNullable<Step["t3"]>["watch"]>
  /** T3 Code didn't take it, or it never went out: nothing was sent. */
  | "not-sent"
  /** The call is over, and whether T3 Code took it was never learned. */
  | "unknown";

/** A message a bot sent to a T3 Code thread, or a thread it started there (`Step.t3`). */
export type T3CodeCard = {
  /** Its run and its step: one card per call, though an agent may name calls alike in two runs. */
  id: string;
  stepId: string;
  toolCallId: string | null;
  /** The sender's run. */
  runId: string;
  /** What the engine's record says of the call. */
  call: Omit<NonNullable<Step["t3"]>, "outcome" | "watch">;
  /** Only the start of what was sent is in `call.sent`. */
  textCut?: true;
  state: T3CodeState;
  requestedAt: number | null;
  endedAt: number | null;
  correction: number;
};

export type CardInput = {
  runs: Run[];
  approvals?: ApprovalCard[];
  /** Recipient runs seen on this connection, by run id. */
  linkedRuns?: Record<string, LinkedRun>;
  interSession?: InterSessionMessage[];
};

/** A tool-server tool, by its server and its own name. */
export type McpToolIdentity = { server: string; tool: string };

export type CardOptions = {
  /** Cards returned last time, so states only move forward. */
  previous?: SelectedCards;
  /** Full raw payloads for steps too large to carry theirs inline (the client's `stepRaw`). */
  rawOf?: (step: Step, run: Run) => StepRaw | null;
};

export type SelectedCards = {
  botMessages: BotMessageCard[];
  /** The calls of the engine's T3 Code tools, by its record alone. */
  mcpCalls: T3CodeCard[];
  /**
   * Inter-session messages, shown as incoming messages. The gateway's late
   * reply carries only its source session and tool, not the send it answers,
   * so it is never attached to a card.
   */
  incoming: InterSessionMessage[];
};

export const BOT_MESSAGE_TOOL = "sessions_send";

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** The call's arguments, live (`args`) or from history (`arguments`, possibly a JSON string). */
export function callArgs(raw: StepRaw | null): RawRecord | null {
  const call = asRecord(raw?.call);
  const value = call?.args ?? call?.arguments ?? call?.input;
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return asRecord(value);
}

/** The result's `{content, details}`, live (`result.result`) or from history (the row). */
export function resultBody(raw: StepRaw | null): RawRecord | null {
  const result = asRecord(raw?.result);
  if (!result) return null;
  return asRecord(result.result) ?? result;
}

/**
 * What a bot-to-bot send's result says about the delivery: its `details`,
 * live. `chat.history` keeps only `details.sessionKey` for `sessions_send`;
 * the same fields (`status`, `runId`, `reply`, `error`, `sentBeforeError`)
 * are then in the result's own text, the JSON object the tool returned. That
 * object is read only when the text is exactly one, and `details` wins.
 */
export function sendDetails(body: RawRecord | null): RawRecord | null {
  const details = asRecord(body?.details);
  if (str(details?.status)) return details;
  const blocks = Array.isArray(body?.content) ? body.content : [];
  const texts = blocks
    .map((block) => asRecord(block))
    .filter((block) => block?.type === "text" && typeof block.text === "string");
  if (texts.length !== 1) return details;
  let parsed: RawRecord | null;
  try {
    parsed = asRecord(JSON.parse(texts[0]!.text as string));
  } catch {
    return details;
  }
  if (!parsed || Array.isArray(parsed) || !str(parsed.status)) return details;
  return { ...parsed, ...details };
}

function agentFromKey(key: string | null): string | null {
  return key ? (/^agent:([^:]+):/.exec(key)?.[1] ?? null) : null;
}

function approvalFor(step: Step, approvals: ApprovalCard[]): ApprovalCard | undefined {
  const linked = approvals.filter(
    (approval) =>
      approval.stepId === step.id || (step.approvalId !== null && approval.id === step.approvalId),
  );
  return linked.at(-1);
}

const BOT_RANK: Record<BotMessageState, number> = {
  started: 0,
  "waiting-for-approval": 1,
  sent: 2,
  working: 3,
  "recipient-waiting": 3,
  "no-reply-yet": 4,
  "recipient-outcome-unknown": 4,
  unknown: -1,
  replied: 5,
  failed: 5,
  "blocked-by-policy": 5,
  "not-sent": 5,
  "recipient-stopped": 5,
};

/**
 * §6.1 precedence (Started stands for Sending): forward only; Working and Recipient waiting alternate;
 * No reply yet rests until a terminal state; Unknown can move anywhere; a
 * terminal state is final.
 */
export function advanceBotMessageState(
  previous: BotMessageState | undefined,
  next: BotMessageState,
): BotMessageState {
  if (previous === undefined || previous === "unknown") return next;
  if (BOT_RANK[previous] === 5) return previous;
  // A call that closed without a delivery result becomes Unknown; a known delivery never does.
  if (next === "unknown") return BOT_RANK[previous] <= 1 ? next : previous;
  return BOT_RANK[next] >= BOT_RANK[previous] ? next : previous;
}

function recipientState(run: LinkedRun | undefined): BotMessageState | null {
  if (!run) return null;
  // An ending that history could not establish says nothing about the recipient's outcome.
  if (!run.outcomeKnown && (isTerminal(run.state) || run.state === "stopping")) {
    return "recipient-outcome-unknown";
  }
  switch (run.state) {
    case "queued":
    case "running":
    case "stopping":
      return "working";
    case "waiting":
      return "recipient-waiting";
    case "completed":
      return "no-reply-yet";
    case "failed":
      return "failed";
    case "stopped":
    case "cancelled":
      return "recipient-stopped";
  }
}

/**
 * What the engine's record says became of a message, as the card's state (`Step.messaged`).
 * `no-reply` is told from a reply that may still come by the recipient's run, which is over.
 */
const ENGINE_STATES = {
  waiting: "started",
  refused: "not-sent",
  failed: "failed",
  stopped: "recipient-stopped",
  "no-reply": "no-reply-yet",
  "timed-out": "no-reply-yet",
  "cut-off": "no-reply-yet",
} as const satisfies Record<string, BotMessageState>;

/**
 * The Messaged card of an engine's `message_bot` call (`Step.messaged`), with what it asked: sent,
 * to that bot, opening that task at the run its message started, when the engine named it; replied
 * once the record says that bot replied, which is its own line or in the call's result, so the card
 * holds no reply; else what the record says became of it. The engine keeps no status, so the card
 * claims none (`resultStatus` null). A call that failed gives its result as `error`: the engine's
 * reason when it was refused, or the person's words for it (`refusal`) when it was for its files.
 * When the recipient's own run failed or finished with nothing said it gives none, since that result
 * says nothing of the run.
 */
function engineMessageCard(
  step: Step,
  run: Run,
  messaged: NonNullable<Step["messaged"]>,
): BotMessageCard {
  const theirs =
    messaged.outcome === "failed" ? "failed" : messaged.outcome === "no-reply" ? "completed" : null;
  return {
    id: `${run.id}:${step.id}`,
    stepId: step.id,
    toolCallId: step.toolCallId,
    runId: run.id,
    recipient: {
      sessionKey: messaged.taskId ?? null,
      agentId: messaged.botId ?? null,
      label: messaged.botId === undefined ? str(asRecord(step.args)?.label) : null,
      source: messaged.taskId === undefined ? "arguments" : "result",
    },
    engine: true,
    text: messaged.asked ?? null,
    ...(messaged.askedCut ? { textCut: true as const } : {}),
    ...(messaged.files ? { files: messaged.files } : {}),
    reply: null,
    recipientRunId: messaged.turnId ?? null,
    ...(messaged.unavailable ? { unavailable: messaged.unavailable } : {}),
    recipientRunState: theirs,
    recipientRunHasAnswer: false,
    resultStatus: null,
    error:
      step.status === "failed" && theirs === null
        ? (messaged.refusal ?? str(step.result?.text))
        : null,
    deliveryUncertain: false,
    state: messaged.replied
      ? "replied"
      : messaged.outcome === undefined
        ? "sent"
        : ENGINE_STATES[messaged.outcome],
    approvalId: null,
    requestedAt: step.startedAt,
    sentAt: null,
    resultAt: step.endedAt,
    endedAt: step.endedAt,
    correction: step.correction,
  };
}

function botMessageCard(
  step: Step,
  run: Run,
  raw: StepRaw | null,
  input: CardInput,
): BotMessageCard {
  if (step.messaged) return engineMessageCard(step, run, step.messaged);
  const args = callArgs(raw);
  const body = resultBody(raw);
  const details = sendDetails(body);
  const resultKey = str(details?.sessionKey);
  const argKey = str(args?.sessionKey);
  const recipient: Recipient = {
    sessionKey: resultKey ?? argKey,
    agentId: agentFromKey(resultKey ?? argKey) ?? str(args?.agentId),
    label: str(args?.label),
    source: resultKey
      ? "result"
      : argKey || str(args?.agentId) || str(args?.label)
        ? "arguments"
        : null,
  };
  const recipientRunId = str(details?.runId);
  const linked = recipientRunId ? input.linkedRuns?.[recipientRunId] : undefined;
  const status = str(details?.status);
  const approval = approvalFor(step, input.approvals ?? []);
  const resultReply = str(details?.reply);
  const reply = resultReply ? { text: resultReply } : null;
  const error = str(details?.error) ?? step.error;
  const hasResult = raw?.result !== null && raw?.result !== undefined;

  const fromRecipient = (): BotMessageState =>
    reply ? "replied" : (recipientState(linked) ?? "sent");

  let state: BotMessageState;
  const stopped = run.state === "stopped" || run.state === "stopping";
  if (isOpenStep(step)) {
    state =
      step.status === "waiting" && approval?.status === "pending"
        ? "waiting-for-approval"
        : "started";
  } else if (approval?.status === "denied") {
    state = "not-sent";
  } else if (!status) {
    // No delivery status. A closed call with no result, or a result that says
    // it was aborted, does not say whether the message went out. A returned
    // error stays an error: Stop winning the sender's run does not undo it.
    const aborted = details?.aborted === true;
    if (!hasResult || (step.status === "failed" && aborted)) state = "unknown";
    else state = step.status === "failed" ? "failed" : "unknown";
  } else {
    switch (status) {
      case "ok":
        state = reply ? "replied" : recipientRunId ? fromRecipient() : "sent";
        break;
      case "accepted":
        state = recipientRunId ? fromRecipient() : "sent";
        break;
      case "timeout":
        state =
          details?.sentBeforeError === true
            ? recipientRunId
              ? fromRecipient()
              : "sent"
            : "failed";
        break;
      case "no_reply":
        state = "no-reply-yet";
        break;
      case "queued":
        // No run id: sent, and nothing more is known.
        state = "sent";
        break;
      case "forbidden":
        state = "blocked-by-policy";
        break;
      case "error": {
        const fromRun = recipientState(linked);
        state =
          details?.sentBeforeError === true && fromRun === "recipient-stopped"
            ? "recipient-stopped"
            : "failed";
        break;
      }
      default:
        // A status the map does not list says nothing about delivery.
        state = step.status === "failed" ? "failed" : "unknown";
    }
  }

  return {
    id: `${run.id}:${step.id}`,
    stepId: step.id,
    toolCallId: step.toolCallId,
    runId: run.id,
    recipient,
    text: str(args?.message),
    reply,
    recipientRunId,
    recipientRunState: linked?.state ?? null,
    recipientRunHasAnswer: linked?.hasAnswer ?? false,
    resultStatus: status,
    error:
      state === "failed" || state === "blocked-by-policy" || (hasResult && step.status === "failed")
        ? error
        : null,
    deliveryUncertain: state === "unknown" || (!status && stopped && step.status === "failed"),
    state,
    approvalId: approval?.id ?? null,
    requestedAt: step.startedAt,
    sentAt: null,
    resultAt: hasResult ? step.endedAt : null,
    endedAt: step.endedAt,
    correction: step.correction,
  };
}

/** What a newer engine may say of a thread that this build has no words for is left out. */
const T3_WATCHES: ReadonlySet<unknown> = new Set([
  "working",
  "waiting",
  "finished",
  "failed",
  "stopped",
  "expired",
]);

/** The state of a call to T3 Code: the engine's word, and before it has one, the call's own. */
function t3CodeState(
  step: Step,
  run: Run,
  { outcome, watch }: Pick<NonNullable<Step["t3"]>, "outcome" | "watch">,
) {
  switch (outcome) {
    case "sent":
    case "queued":
    case "answered":
      return watch !== undefined && T3_WATCHES.has(watch) ? watch : outcome;
    case "refused":
    case "failed":
      return "not-sent";
    case "unknown":
      return isOpenStep(step) && !isTerminal(run.state) ? "sending" : "unknown";
  }
}

function t3CodeCard(
  step: Step,
  run: Run,
  { outcome, watch, ...call }: NonNullable<Step["t3"]>,
): T3CodeCard {
  return {
    id: `${run.id}:${step.id}`,
    stepId: step.id,
    toolCallId: step.toolCallId,
    runId: run.id,
    call,
    ...(step.cut?.includes("t3.sent") ? { textCut: true as const } : {}),
    state: t3CodeState(step, run, { outcome, ...(watch && { watch }) }),
    requestedAt: step.startedAt,
    endedAt: step.endedAt,
    correction: step.correction,
  };
}

/** Turn a task's steps into Messaged cards. */
export function selectMessageCards(input: CardInput, options: CardOptions): SelectedCards {
  const rawOf = options.rawOf ?? ((step: Step) => step.raw);
  // A previous state holds only for the same result: an explicit correction starts again from the facts.
  const previousBot = new Map(options.previous?.botMessages.map((card) => [card.id, card]));
  const botMessages: BotMessageCard[] = [];
  const mcpCalls: T3CodeCard[] = [];

  for (const run of input.runs) {
    for (const step of run.steps) {
      if (step.kind !== "tool") continue;
      if (step.t3) mcpCalls.push(t3CodeCard(step, run, step.t3));
      else if (step.toolName === BOT_MESSAGE_TOOL) {
        const card = botMessageCard(step, run, rawOf(step, run), input);
        const last = previousBot.get(card.id);
        const before = last?.correction === card.correction ? last : undefined;
        card.state = advanceBotMessageState(before?.state, card.state);
        // The recipient's outcome once seen holds after its run leaves `linkedRuns`: Finished reads it.
        if (card.recipientRunState === null && before) {
          card.recipientRunState = before.recipientRunState;
          card.recipientRunHasAnswer = before.recipientRunHasAnswer;
        }
        botMessages.push(card);
      }
    }
  }
  return { botMessages, mcpCalls, incoming: [...(input.interSession ?? [])] };
}

/** The linked-run summary of a run. */
export function linkedRunOf(run: Run, sessionKey: string): LinkedRun {
  return {
    id: run.id,
    sessionKey,
    state: run.state,
    outcomeKnown: run.outcomeKnown,
    hasAnswer: runHasAnswer(run),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  };
}
