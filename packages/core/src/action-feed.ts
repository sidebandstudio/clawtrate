// How a run's actions are laid out (docs/design/conversation.md, sections 7.4
// to 7.8): one pure function over a run's ordered record, live or from
// history, so the live run, a reload and a second device draw the same cards.
// Actions of one key in a row fold; a bubble, a card or a note between them
// breaks the fold; reasoning is not shown, so it breaks nothing, and belongs
// to the next action, else to the reply that follows, else to the run's end.

import { KIND_PHRASES, PHRASES, RUN_LINE, durationWords } from "./action-words.ts";
import {
  kindOf,
  lineOf,
  outcomeOf,
  problemOf,
  type ActionCall,
  type ReadingContext,
} from "./actions.ts";
import { isTerminal, type ClosedCard, type Run, type Step } from "./runs.ts";
import type { Transcript, TranscriptBlock } from "./types.ts";

/** One reasoning segment, as the engine keeps it. */
export type ThoughtSegment = {
  id: string;
  /** The run its step is of, when known: another run can use the same id. */
  runId?: string;
  text: string;
  startedAt: number | null;
  endedAt: number | null;
};

/** The reasoning that led to one thing: one or more segments, their durations added. */
export type Thought = {
  /** The first segment's id: the "Thought" line's view state is kept under it. */
  id: string;
  segments: ThoughtSegment[];
  /** The summed duration, or null when a segment has no times or the sum is zero. */
  ms: number | null;
};

/**
 * An item of a run's ordered record. `card` is a card in the column (a
 * Messaged or T3 Code card): it never folds and ends a fold, but not a
 * column. `bubble` is the bot's text. `break` is anything else shown between
 * (a request card, a note, your message): it ends the fold and the column.
 */
export type FeedEntry<R> =
  | { type: "action"; call: ActionCall }
  | { type: "reasoning"; segment: ThoughtSegment }
  | { type: "card"; id: string; ref: R }
  | { type: "bubble"; id: string; ref: R }
  | { type: "break"; id: string; ref: R };

export type FeedMember = { call: ActionCall; thought: Thought | null };

export type FeedGroup<R> =
  | { type: "action"; key: string; call: ActionCall; thought: Thought | null }
  | { type: "fold"; key: string; members: FeedMember[] }
  | { type: "card"; key: string; ref: R; thought: Thought | null }
  | { type: "bubble"; key: string; ref: R }
  | { type: "break"; key: string; ref: R }
  /** Reasoning over a reply or a break (`reply`), or at the end of a run with neither an action nor a reply after it. */
  | { type: "thought"; key: string; thought: Thought; place: "reply" | "end" };

/** Several "Thought" lines as one: their segments in order, their durations added (7.11). */
export function mergeThoughts(thoughts: Thought[]): Thought {
  return thoughtOf(thoughts.flatMap((t) => t.segments));
}

function thoughtOf(segments: ThoughtSegment[]): Thought {
  const spans = segments.map((s) =>
    s.startedAt !== null && s.endedAt !== null && s.endedAt >= s.startedAt
      ? s.endedAt - s.startedAt
      : null,
  );
  const total = spans.every((s) => s !== null) ? spans.reduce<number>((t, s) => t + s!, 0) : null;
  // Under half a second reads as no duration: the line says "Thought", never a zero (7.5).
  return { id: segments[0]!.id, segments, ms: total !== null && total >= 500 ? total : null };
}

/**
 * Group a run's ordered record into cards, folds, bubbles and "Thought"
 * lines (7.4, 7.5). Pure: the same record always gives the same groups, keyed
 * by the gateway's tool call ids (a fold by its first member's).
 */
export function groupFeed<R>(entries: FeedEntry<R>[], ctx: ReadingContext = {}): FeedGroup<R>[] {
  // Where each reasoning segment belongs: the next action or card, else the next bubble.
  const owner = new Map<number, number | "end">();
  entries.forEach((entry, i) => {
    if (entry.type !== "reasoning") return;
    let target: number | "end" = "end";
    let bubble: number | null = null;
    for (let j = i + 1; j < entries.length; j++) {
      const next = entries[j]!;
      if (next.type === "action" || next.type === "card") {
        target = j;
        break;
      }
      // Without commands shown, the bot's words end a stretch of thinking: reasoning before them
      // is their Thought line, so it never shows after the words it came before (7.11).
      if (next.type === "bubble" && ctx.quiet) {
        bubble = j;
        break;
      }
      if (next.type === "bubble" && bubble === null) bubble = j;
      // A question, an approval or your message between ends a stretch of thinking too (#1814).
      if (next.type === "break") {
        target = bubble ?? j;
        break;
      }
    }
    owner.set(i, target === "end" && bubble !== null ? bubble : target);
  });
  const segmentsFor = (j: number | "end") =>
    entries.flatMap((entry, i) =>
      entry.type === "reasoning" && owner.get(i) === j ? [entry.segment] : [],
    );
  const thoughtFor = (j: number | "end") => {
    const segments = segmentsFor(j);
    return segments.length ? thoughtOf(segments) : null;
  };

  const groups: FeedGroup<R>[] = [];
  // The group an action with the same key may join: only while nothing has been shown since.
  let open: { key: string; index: number } | null = null;
  entries.forEach((entry, i) => {
    switch (entry.type) {
      case "reasoning":
        return;
      case "action": {
        const key = kindOf(entry.call, ctx).key;
        const thought = thoughtFor(i);
        const last = open ? groups[open.index] : undefined;
        if (key !== null && open && open.key === key && last) {
          const member = { call: entry.call, thought };
          if (last.type === "action") {
            groups[open.index] = {
              type: "fold",
              key: last.key,
              members: [{ call: last.call, thought: last.thought }, member],
            };
          } else if (last.type === "fold") {
            last.members.push(member);
          }
          return;
        }
        groups.push({ type: "action", key: entry.call.id, call: entry.call, thought });
        open = key !== null ? { key, index: groups.length - 1 } : null;
        return;
      }
      case "card":
        groups.push({ type: "card", key: entry.id, ref: entry.ref, thought: thoughtFor(i) });
        open = null;
        return;
      case "bubble": {
        const thought = thoughtFor(i);
        if (thought) groups.push({ type: "thought", key: thought.id, thought, place: "reply" });
        groups.push({ type: "bubble", key: entry.id, ref: entry.ref });
        open = null;
        return;
      }
      case "break": {
        const thought = thoughtFor(i);
        if (thought) groups.push({ type: "thought", key: thought.id, thought, place: "reply" });
        groups.push({ type: "break", key: entry.id, ref: entry.ref });
        open = null;
        return;
      }
    }
  });
  const end = thoughtFor("end");
  if (end) groups.push({ type: "thought", key: end.id, thought: end, place: "end" });
  return groups;
}

/** Every action call in a list of groups, in order. */
export function callsOf<R>(groups: FeedGroup<R>[]): ActionCall[] {
  return groups.flatMap((g) =>
    g.type === "action" ? [g.call] : g.type === "fold" ? g.members.map((m) => m.call) : [],
  );
}

// Questions ----------------------------------------------------------------------------

export { askUserQuestionId } from "./late-questions.ts";

// From the engine's state ------------------------------------------------------------

/**
 * What a task's transcript tells the reading: the gateway's map of
 * tool-server names, the built-in and plugin tools of its inventory, and the
 * bot's workspace root, each only as the gateway gave it.
 */
export function readingContextOf(transcript: {
  mcpTools: Transcript["mcpTools"];
  builtinTools?: string[] | undefined;
  workspaceRoot?: string | null | undefined;
  runsOn?: string | undefined;
}): ReadingContext {
  return {
    toolServers: transcript.mcpTools,
    builtinTools: transcript.builtinTools ?? [],
    workspaceRoot: transcript.workspaceRoot ?? null,
    ...(transcript.runsOn ? { runsOn: transcript.runsOn } : {}),
  };
}

function parseArgs(text: string | null | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A JSON text as sent, `null` included; the text itself when it is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Whether a run that ended left a call open because it hit its time limit. */
function cutOff(run: Pick<Run, "state" | "error" | "ending">): boolean {
  return (
    run.state === "failed" &&
    (run.error?.kind === "turn-limit" ||
      run.error?.kind === "timeout" ||
      !!run.ending?.timeoutPhase)
  );
}

/** A tool step as the reading takes it. */
export function callFromStep(
  step: Step,
  run: Pick<Run, "state" | "error" | "ending" | "origin"> & Partial<Pick<Run, "id">>,
): ActionCall {
  const open = step.status === "running" || step.status === "waiting";
  // A step whose run ended before its result arrived here (`unknown`): no result is known, so it
  // reads as a call its run's end left without one, as an open call at that end does.
  const unended = step.status === "unknown";
  const status: ActionCall["status"] =
    !open && !unended
      ? "returned"
      : unended && !isTerminal(run.state)
        ? "unreturned"
        : isTerminal(run.state)
          ? cutOff(run)
            ? "cut-off"
            : run.state === "stopped" || run.state === "cancelled"
              ? "stopped"
              : "unreturned"
          : step.status === "waiting"
            ? "waiting"
            : "running";
  return {
    id: step.toolCallId ?? step.id,
    name: step.toolName ?? "",
    args: step.args ?? parseArgs(step.argsText?.text),
    status,
    isError: step.status === "failed",
    text: open || unended ? null : (step.result?.text ?? ""),
    details: step.details ?? null,
    // The gateway cut what it stored of the result: what only the cut part said is not known.
    ...(!open && !unended && step.resultCut ? { cut: true } : {}),
    // Kept short here: the text's end and line count, read from the whole text as it arrived.
    ...(!open && !unended && step.result?.tail !== undefined
      ? { textTail: step.result.tail, textLines: step.result.lines ?? null }
      : {}),
    commandBearing: step.commandBearing === true,
    // History rows' times are not the call's own: no duration is read from them.
    startedAt: step.rowTimes ? null : step.startedAt,
    // An open call has no end yet; one its run's end closed has none of its own.
    endedAt: open || unended || step.rowTimes ? null : step.endedAt,
    fromHistory: run.origin === "history" && !step.details,
    partial: open || unended ? (step.output?.text ?? null) : null,
    runStopped: run.state === "stopped" || run.state === "cancelled",
    ...(step.gatewayTitle ? { gatewayTitle: step.gatewayTitle } : {}),
    ...(step.engineTool === undefined ? {} : { engineTool: step.engineTool }),
    ...(step.engineTitle === undefined ? {} : { engineTitle: step.engineTitle }),
    ...(step.service === undefined ? {} : { service: step.service }),
    ...(step.existed === true ? { existed: true as const } : {}),
    ...(step.mayBeSaved === true ? { mayBeSaved: true as const } : {}),
    ...(step.t3 === undefined ? {} : { t3: step.t3.sent }),
    ...(run.id === undefined ? {} : { runId: run.id }),
  };
}

/** The tool steps of a task's runs that history's call blocks read (`callSteps`). */
export type CallSteps = {
  get(callId: string, runId: string | undefined): { step: Step; run: Run } | undefined;
  /** The step a call was read from (`callFromStep`), again; none for one read from history alone. */
  of(call: Pick<ActionCall, "id" | "runId">): { step: Step; run: Run } | undefined;
};

/**
 * Every tool step of a task's runs, by its call id and run: another run can reuse a call's id
 * (#1322), so a block of a known run reads that run's step alone, and one whose run isn't known
 * reads the one run's that made the call, none when several did.
 */
export function callSteps(transcript: Pick<Transcript, "runs" | "queueAliases">): CallSteps {
  const byCall = new Map<string, Map<string, { step: Step; run: Run }>>();
  for (const run of transcript.runs)
    for (const step of run.steps)
      if (step.kind === "tool" && step.toolCallId) {
        const byRun = byCall.get(step.toolCallId) ?? new Map<string, { step: Step; run: Run }>();
        byCall.set(step.toolCallId, byRun.set(run.id, { step, run }));
      }
  const get: CallSteps["get"] = (callId, runId) => {
    const byRun = byCall.get(callId);
    if (runId === undefined) return byRun?.size === 1 ? [...byRun.values()][0] : undefined;
    // A queued turn's rows name the gateway's id of the run this client keeps under the send's.
    const alias = transcript.queueAliases[runId];
    return byRun?.get(runId) ?? (alias === undefined ? undefined : byRun?.get(alias));
  };
  return { get, of: (call) => (call.runId === undefined ? undefined : get(call.id, call.runId)) };
}

/** A tool-call block of a history item, as the reading takes it; its step, when the engine has one, says more. */
export function callFromBlock(
  block: Extract<TranscriptBlock, { kind: "tool-call" }>,
  step: Step | undefined,
  run: Pick<Run, "state" | "error" | "ending" | "origin"> | undefined,
): ActionCall {
  if (step && run) {
    const fromStep = callFromStep(step, run);
    // A viewer sent only item events has no arguments for the call: history's block has them.
    const call = Object.keys(fromStep.args).length
      ? fromStep
      : { ...fromStep, args: parseArgs(block.argumentsText) };
    // History holds no result, and the step's error says nothing (it came from an item's end,
    // not a result): nothing establishes how the call ended.
    if (!block.result && call.isError && !call.text)
      return { ...call, status: "unreturned", isError: false, text: null };
    // History holds a result the engine's step does not have yet (history is newer), or more of
    // the same text than the step kept short: read the fuller text.
    const shortCopy =
      step.result !== null &&
      step.result.totalChars > step.result.text.length &&
      !!block.result &&
      block.result.text.length > step.result.text.length &&
      block.result.text.startsWith(step.result.text.slice(0, 200));
    if (block.result && (call.status !== "returned" || !call.text || shortCopy)) {
      // History's text replaces the engine's short copy, its kept end and count with it.
      const { textTail: _tail, textLines: _lines, ...rest } = call;
      // History's mark of an MCP App, which a step that hasn't ended here doesn't have yet.
      const app = block.result.facts?.mcpApp;
      return {
        ...rest,
        ...(app ? { details: { ...rest.details, mcpApp: app } } : {}),
        status: "returned",
        isError: block.result.isError,
        text: block.result.text,
        // Cut or whole as history's row is, not as the engine's shorter copy was.
        cut: block.result.clipped === true,
        partial: null,
      };
    }
    return call;
  }
  return {
    id: block.callId,
    name: block.name,
    args: parseArgs(block.argumentsText),
    // History holds no result for it, and nothing here says why.
    status: block.result ? "returned" : "unreturned",
    isError: block.result?.isError === true,
    text: block.result?.text ?? null,
    details: block.result?.facts ?? null,
    ...(block.result?.clipped ? { cut: true } : {}),
    rowArgs: block.argumentsAbsent
      ? { kept: false }
      : { kept: true, value: parseJson(block.argumentsText) },
    commandBearing: false,
    startedAt: null,
    endedAt: null,
    fromHistory: true,
  };
}

/** A reasoning step as a segment, of its run when named. */
export function segmentFromStep(step: Step, runId?: string): ThoughtSegment {
  return {
    id: step.id,
    ...(runId === undefined ? {} : { runId }),
    text: step.output?.text ?? "",
    startedAt: step.rowTimes ? null : step.startedAt,
    endedAt: step.status === "running" || step.rowTimes ? null : step.endedAt,
  };
}

// The status line ----------------------------------------------------------------------

/**
 * The call whose running words the status line says (7.8): the latest to
 * start while it runs; when it ends, the earliest still running.
 */
export function phraseCall(calls: ActionCall[], ctx: ReadingContext = {}): ActionCall | null {
  const running = (c: ActionCall) => {
    const o = outcomeOf(c, ctx).outcome;
    return o === "running" || o === "review";
  };
  const latest = calls.at(-1);
  if (latest && running(latest)) return latest;
  return calls.find(running) ?? null;
}

/**
 * The status line's phrase for a running action while "Show commands" is off
 * (7.11): what the bot is doing, by the action's kind ("Using the computer",
 * "Reading files"), never the call. A message to a bot or to T3 Code keeps
 * its card's words ("Messaging Juniper"); a command under review says so.
 */
export function kindPhrase(call: ActionCall, ctx: ReadingContext = {}): string {
  const line = lineOf(call, { ...ctx, quiet: true });
  if (line.outcome === "review") return PHRASES.reviewing;
  if (line.kind === "message" || line.kind === "t3") return line.running;
  return KIND_PHRASES[line.kind];
}

// What retention left out --------------------------------------------------------------

/** How many of a run's actions are drawn, how many the gateway reported, and where the rest were. */
export type RetentionAccount = {
  /** Actions the gateway reported for the run: every one the engine saw, and any more drawn. */
  reported: number;
  /** Actions drawn, from the engine's record and history's together. */
  shown: number;
  /** Actions missing directly before a drawn call, by its call id; only where some are missing. */
  before: Map<string, number>;
  /** Actions missing after the last drawn call the engine kept. */
  atEnd: number;
};

/**
 * The one account of what a run's transcript draws against what the gateway
 * reported, after the live record and history are combined (7.7). `drawn` is
 * every call id the transcript draws for the run, in order, from the engine's
 * steps and from history's rows alike. A call the engine dropped
 * (`omittedBefore`, `omittedToolsAtEnd`) that history draws is not missing;
 * a gap is said only where calls are missing from what is drawn, and the
 * run line's counts are these.
 */
export function retentionAccount(
  run: Pick<Run, "steps"> & Partial<Pick<Run, "omittedTools" | "omittedToolsAtEnd">>,
  drawn: readonly string[],
): RetentionAccount {
  const kept = new Map<string, number>();
  for (const step of run.steps)
    if (step.kind === "tool" && step.toolCallId) kept.set(step.toolCallId, step.omittedBefore ?? 0);
  const seen = new Set<string>();
  const before = new Map<string, number>();
  // Calls drawn since the last call the engine kept, which the engine did not keep.
  let extras = 0;
  for (const id of drawn) {
    if (seen.has(id)) continue;
    seen.add(id);
    const dropped = kept.get(id);
    if (dropped === undefined) {
      extras += 1;
      continue;
    }
    if (dropped > extras) before.set(id, dropped - extras);
    extras = 0;
  }
  const atEnd = Math.max(0, (run.omittedToolsAtEnd ?? 0) - extras);
  const missing = [...before.values()].reduce((sum, n) => sum + n, 0) + atEnd;
  const engine = kept.size + (run.omittedTools ?? 0);
  return {
    reported: Math.max(engine, seen.size + missing),
    shown: seen.size,
    before,
    atEnd,
  };
}

// The run line ------------------------------------------------------------------------

export type RunLine = {
  /** "Worked for 1m 12s", "Stopped after 40s", "Couldn't finish after 12s". */
  label: string;
  /** The actions the run reported: those shown and those not kept. */
  actions: number;
  /** Of them, the actions shown; less than `actions` when some were not kept. */
  shown: number;
  /** Failed and Not run. */
  failed: number;
  /** "1 unavailable", "1 not sent", "1 stopped", "1 unknown", in that order. */
  problems: string[];
  /** The whole line, for its accessible name. */
  text: string;
  /** How long it worked, in milliseconds, when the gateway reported both ends; else null. */
  worked: number | null;
};

/**
 * The run line (7.7): only for a run that ended with at least one action. It
 * counts actions, not cards, and reports a duration only when the gateway
 * reported both ends.
 */
/**
 * What a line of actions says of how they went (7.7): how many failed or did
 * not run, then the other problems ("1 unavailable"). A run line and the line
 * of history with no run say the same.
 */
export function outcomeCounts(
  calls: ActionCall[],
  ctx: ReadingContext = {},
): { failed: number; problems: string[] } {
  const problems = calls.map((c) => problemOf(outcomeOf(c, ctx).outcome));
  const failed = problems.filter((p) => p === "failed" || p === "notRun").length;
  const n = (p: string) => problems.filter((each) => each === p).length;
  const others = [
    n("unavailable") ? RUN_LINE.problem.unavailable(n("unavailable")) : "",
    n("suppressed") ? RUN_LINE.problem.suppressed(n("suppressed")) : "",
    n("stopped") ? RUN_LINE.problem.stopped(n("stopped")) : "",
    n("unknown") ? RUN_LINE.problem.unknown(n("unknown")) : "",
  ].filter(Boolean);
  return { failed, problems: others };
}

/** The line of history with no run (7.11): its actions, then how they went. */
export function actionsLineOf(calls: ActionCall[], ctx: ReadingContext = {}): string {
  const { failed, problems } = outcomeCounts(calls, ctx);
  return [RUN_LINE.actions(calls.length), failed ? RUN_LINE.failedCount(failed) : "", ...problems]
    .filter(Boolean)
    .join(" · ");
}

/** The time a run spent waiting on the person's answers, a span two requests share counted once. */
function waitedFor(cards: readonly ClosedCard[]): number {
  const spans = cards
    .flatMap(({ since, answeredAt }) =>
      since !== null && answeredAt !== undefined && answeredAt > since
        ? [[since, answeredAt] as const]
        : [],
    )
    .sort((a, b) => a[0] - b[0]);
  let waited = 0;
  let reached = -Infinity;
  for (const [from, to] of spans) {
    if (to <= reached) continue;
    waited += to - Math.max(from, reached);
    reached = to;
  }
  return waited;
}

export function runLineOf(
  run: Pick<Run, "state" | "startedAt" | "endedAt" | "reportedStartAt"> &
    Partial<Pick<Run, "omittedTools" | "endFromRows" | "closedCards" | "error">>,
  calls: ActionCall[],
  ctx: ReadingContext = {},
  /** What the transcript draws of the run (`retentionAccount`); without it, the engine's count. */
  account?: Pick<RetentionAccount, "reported" | "shown">,
): RunLine | null {
  const reported = account?.reported ?? calls.length + (run.omittedTools ?? 0);
  const drawn = account?.shown ?? calls.length;
  if (!isTerminal(run.state) || run.state === "cancelled" || reported === 0) return null;
  // Only times the gateway reported: its lifecycle start, and an end that is not a history row's.
  const start = run.reportedStartAt;
  const end = run.endFromRows ? null : run.endedAt;
  // The time the run waited on the person is not time it worked.
  const worked =
    start === null || end === null ? null : end - start - waitedFor(run.closedCards ?? []);
  // Under a second reads as no duration: "Worked for 0s" looks like a fault.
  const after = worked !== null && worked >= 1000 ? durationWords(worked) : null;
  const label =
    run.state === "stopped"
      ? RUN_LINE.stopped(after)
      : run.state === "failed"
        ? // Its machine dropped before its end was known: no time worked, and no failure, is said.
          run.error?.kind === "machine-away"
          ? RUN_LINE.disconnected
          : RUN_LINE.failed(after)
        : RUN_LINE.worked(after);
  const { failed, problems: others } = outcomeCounts(calls, ctx);
  const count = RUN_LINE.actions(reported);
  const shown = reported > drawn ? RUN_LINE.shown(drawn) : "";
  const text = [label, count, shown, failed ? RUN_LINE.failedCount(failed) : "", ...others]
    .filter(Boolean)
    .join(" · ");
  return { label, actions: reported, shown: drawn, failed, problems: others, text, worked };
}
