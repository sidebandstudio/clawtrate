import {
  actionsLineOf,
  actionWords,
  activeRun,
  askUserQuestionId,
  foldLineOf,
  groupFeed,
  mergeThoughts,
  readingContextOf,
  replyRow,
  segmentFromStep,
  type ActionCall,
  type FeedEntry,
  type ReadingContext,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { actionKey } from "../../../../packages/ui/src/actions/view-state.ts";
import { shownLineOf } from "./memory.ts";
import { messageBubbleKey } from "../../../../packages/ui/src/message-words.ts";
import { isMessagedStep } from "./messaged.ts";
import type { ChatShownRow } from "./questions.ts";

type Detail = Extract<ChatShownRow, { kind: "action" | "thought" | "messaged" }>;
type ActivityDetail = Detail & { activityId: string };
type ReadStep = (step: Step, run: Run) => ActionCall;
type Running = Extract<ChatShownRow, { kind: "running" }>;
type Finished = Extract<ChatShownRow, { kind: "run-line" }>;

export type ActivityRow = {
  kind: "activity";
  id: string;
  details: Detail[];
  /** True when collapsed live details exist without needing to materialize `details` eagerly. */
  hasDetails?: boolean;
  running: Running | null;
  finished: Finished | null;
  text: string;
};
export type ApprovalNotice = { kind: "approval"; id: string };
export type ConversationRow =
  | (ChatShownRow & { activityId?: string })
  | ActivityRow
  | ApprovalNotice;

/**
 * A run's line unfolds to its actions, or to the record of what the gateway reported (`RunRecord`),
 * with `effort` the one this device recorded for the run. With neither, it is its words alone.
 */
export const runUnfolds = (row: ActivityRow, effort: string | null) =>
  row.hasDetails === true ||
  row.details.length > 0 ||
  (row.finished !== null && actionWords.RUN_LINE.record(row.finished.model, effort) !== "");

/**
 * What a row's calls, or its thought's segments, are known by: each by its run as well
 * (`actionKey`), since another run can use the same id.
 */
const keysOf = (row: Detail) =>
  row.kind === "action"
    ? row.calls.map(actionKey)
    : row.kind === "messaged"
      ? [actionKey({ id: row.callId, runId: row.runId })]
      : row.thought.segments.map(actionKey);

/** Whether `keys` holds a call or step of a run: by the two, or by its id where no run was named. */
const holds = (keys: ReadonlySet<string>, id: string, runId: string | undefined) =>
  keys.has(actionKey({ id, runId })) || keys.has(id);

function actionDetail(calls: readonly ActionCall[], ctx: ReadingContext): Detail {
  const first = calls[0]!;
  const line = calls.length === 1 ? shownLineOf(first, ctx) : foldLineOf([...calls], ctx);
  return { kind: "action", id: first.id, text: line.title, spoken: line.spoken, calls };
}

/** What the stream has reported but the transcript hasn't drawn yet. */
function liveDetails(
  run: Run,
  transcript: Transcript,
  ctx: ReadingContext,
  drawnCalls: ReadonlySet<string>,
  drawnThoughts: ReadonlySet<string>,
  historicalThoughts: Map<string, number>,
  openQuestions: ReadonlySet<string>,
  showThinking: boolean,
  readStep: ReadStep,
  excerpt: (text: string) => string,
): Detail[] {
  const entries = run.steps.flatMap<FeedEntry<null>>((step) => {
    if (step.kind === "reasoning") {
      if (!showThinking || holds(drawnThoughts, step.id, run.id) || !step.output?.text.trim())
        return [];
      const text = excerpt(step.output.text);
      // Older history can give the same segment a row id without its live step id.
      const already = historicalThoughts.get(text) ?? 0;
      if (already > 0) {
        historicalThoughts.set(text, already - 1);
        return [];
      }
      return [{ type: "reasoning", segment: { ...segmentFromStep(step, run.id), text } }];
    }
    const id = step.toolCallId ?? step.id;
    if (holds(drawnCalls, id, run.id)) return [{ type: "break", id, ref: null }];
    if (
      openQuestions.size > 0 &&
      (openQuestions.has(actionKey({ id, runId: run.id })) ||
        openQuestions.has(askUserQuestionId(run.id, id)) ||
        openQuestions.has(askUserQuestionId(transcript.sessionKey, id)))
    )
      return [{ type: "break", id, ref: null }];
    return isMessagedStep(step)
      ? [{ type: "card", id, ref: null }]
      : [{ type: "action", call: readStep(step, run) }];
  });
  const rows: Detail[] = [];
  const thought = (value: ReturnType<typeof mergeThoughts> | null) => {
    if (value)
      rows.push({ kind: "thought", id: value.id, thought: value, revision: run.reasoningRevision });
  };
  for (const group of groupFeed(entries, ctx)) {
    if (group.type === "thought") thought(group.thought);
    if (group.type === "card") {
      thought(group.thought);
      rows.push({ kind: "messaged", id: group.key, callId: group.key, runId: run.id });
    }
    if (group.type === "action" || group.type === "fold") {
      const calls =
        group.type === "action" ? [group.call] : group.members.map((member) => member.call);
      if (group.type === "action") thought(group.thought);
      else for (const member of group.members) thought(member.thought);
      rows.push(actionDetail(calls, ctx));
    }
  }
  return rows;
}

type Placed<T> = { row: T; at: number };
type Block = {
  row: ActivityRow;
  at: number;
  calls: ActionCall[];
  details: Placed<ActivityDetail>[];
  finishedAt: number;
  /** Deferred live-detail synthesis for collapsed runs that already have their summary text. */
  deferred?: () => Detail[];
};

/** Fold the work after placing the question cards and outbox. Those rows keep their own places. */
export function withRunActivity(
  rows: readonly ChatShownRow[],
  transcript: Transcript,
  showThinking: boolean,
  readStep: ReadStep,
  excerpt: (text: string) => string = (text) => text,
  isOpen: (id: string) => boolean = () => false,
  waitingMessages: readonly string[] = [],
): ConversationRow[] {
  const active = activeRun(transcript);
  const ctx = readingContextOf(transcript);
  const owner = new Map<string, Run>();
  const runsById = new Map<string, Run>();
  const prompts = new Map<string, Run>();
  const positions = new Map<string, number>();
  const pending = new Set<string>();
  const approvalRuns = new Set<string>();
  const approvalCards = new Set<string>();
  for (const approval of transcript.approvals) {
    if (approval.status !== "pending") continue;
    if (approval.runId && !approval.runEnded) approvalRuns.add(approval.runId);
    // A queued turn's approval names the gateway's id of the run this client keeps under the send's.
    const runId =
      approval.runId === null
        ? undefined
        : (transcript.queueAliases[approval.runId] ?? approval.runId);
    if (approval.toolCallId) pending.add(actionKey({ id: approval.toolCallId, runId }));
    if (approval.stepId) pending.add(actionKey({ id: approval.stepId, runId }));
  }
  for (const run of transcript.runs) {
    runsById.set(run.id, run);
    for (const id of [run.anchorItemId, run.messageId]) if (id) prompts.set(id, run);
    if (run.pendingCards.some((card) => card.kind === "approval")) approvalRuns.add(run.id);
    for (const step of run.steps) {
      const id = step.toolCallId ?? step.id;
      const key = actionKey({ id, runId: run.id });
      owner.set(key, run);
      if (step.approvalId && step.status === "waiting") pending.add(key);
      if (holds(pending, step.id, run.id)) pending.add(key);
      if (holds(pending, id, run.id) && (run.state === "running" || run.state === "waiting"))
        approvalRuns.add(run.id);
    }
  }

  // A helper waits in the message, without making this run ask for approval.
  for (const key of waitingMessages) pending.add(key);
  const kept: Placed<ConversationRow>[] = [];
  const blocks = new Map<string, Block>();
  const drawnCalls = new Set<string>();
  const drawnThoughts = new Set<string>();
  const questions = new Set<string>();
  const timestamps = new Map(transcript.items.map((item) => [item.id, item.timestamp]));
  const steers = new Map(
    transcript.outbox
      .filter((message) => message.mode === "steer")
      .map((message) => [message.id, message.leftAt ?? message.createdAt]),
  );
  const interrupts: Array<{ at: number; time: number }> = [];
  const block = (id: string, at: number) => {
    const existing = blocks.get(id);
    if (existing) return existing;
    const made: Block = {
      at,
      calls: [],
      details: [],
      finishedAt: at,
      row: { kind: "activity", id, details: [], running: null, finished: null, text: "" },
    };
    blocks.set(id, made);
    return made;
  };
  const replyPlace = (run: Run) => {
    const live = positions.get(`live:${run.id}`);
    if (live !== undefined) return live;
    const reply = replyRow(run, transcript.items);
    return reply ? positions.get(messageBubbleKey(reply.itemId, reply.block)) : undefined;
  };
  const place = (run: Run, at: number) => {
    const anchor = positions.get(run.anchorItemId ?? "") ?? positions.get(run.messageId ?? "");
    if (anchor !== undefined) return anchor + 1;
    return Math.min(at, replyPlace(run) ?? at);
  };
  const add = (target: Block, detail: Detail, at: number) => {
    const placed = (row: Detail): Placed<ActivityDetail> => ({
      row: { ...row, activityId: target.row.id },
      at,
    });
    if (detail.kind === "action") {
      if (
        detail.calls.some(
          (call) =>
            holds(pending, call.id, call.runId) && call.status === "waiting" && call.readOnly,
        )
      )
        approvalCards.add(target.row.id);
      target.calls.push(...detail.calls);
      if (pending.size > 0) {
        const waiting = detail.calls.filter((call) => holds(pending, call.id, call.runId));
        if (waiting.length > 0) {
          for (const call of waiting) kept.push(placed(actionDetail([call], ctx)));
          const rest = detail.calls.filter((call) => !holds(pending, call.id, call.runId));
          if (rest.length > 0) target.details.push(placed(actionDetail(rest, ctx)));
          return;
        }
      }
    }
    if (detail.kind === "messaged" && holds(pending, detail.callId, detail.runId))
      kept.push(placed(detail));
    else target.details.push(placed(detail));
  };

  let turn = "history";
  for (let at = 0; at < rows.length; at += 1) {
    const row = rows[at]!;
    const folds = row.kind === "action" || row.kind === "thought" || row.kind === "messaged";
    // A call's or a thought's place is kept by its run as well (`keysOf`), never by its id alone.
    if (!folds) positions.set(row.id, at);
    if (row.kind === "event" || row.kind === "received" || (row.kind === "user" && !row.steered))
      turn = row.id;
    if (row.kind === "approval-card" && row.card.runId) approvalCards.add(row.card.runId);
    if (row.kind === "question") questions.add(row.id);
    // An asked line is the call of the run going on, a late card its own run's: another run can
    // use the same call id.
    if (row.kind === "asked" && active) questions.add(actionKey({ id: row.id, runId: active.id }));
    if (row.kind === "late-question") {
      const key = actionKey({ id: row.card.toolCallId, runId: row.card.runId });
      questions.add(key);
      positions.set(key, at);
    }
    const time =
      row.kind === "question" || row.kind === "approval-card"
        ? row.card.createdAt
        : row.kind === "user" && row.steered
          ? timestamps.get(row.id)
          : steers.get(row.id);
    if (time != null) interrupts.push({ at, time });
    if (row.kind === "run-line") {
      const target = block(row.runId, at);
      target.row.finished = row;
      target.finishedAt = at;
      continue;
    }
    if (row.kind === "running" && active) {
      block(active.id, at).row.running = row;
      continue;
    }
    if (folds) {
      const keys = keysOf(row);
      let run: Run | undefined;
      for (const key of keys) {
        (row.kind === "thought" ? drawnThoughts : drawnCalls).add(key);
        if (!run) run = owner.get(key);
      }
      if (!run && row.kind === "thought" && row.runId) run = runsById.get(row.runId);
      if (!run) run = prompts.get(turn);
      const target = block(run?.id ?? `history:${turn}`, at);
      // A fold from history may straddle a step that is still held only in the stream.
      const ids = row.kind === "action" ? row.calls.map((call) => call.id) : [];
      if (row.kind === "action" && ids.length > 1 && run) {
        const first = run.steps.findIndex((step) => step.toolCallId === ids[0]);
        const last = run.steps.findIndex((step) => step.toolCallId === ids.at(-1));
        if (
          first !== -1 &&
          last > first + 1 &&
          run.steps
            .slice(first + 1, last)
            .some((step) => step.toolCallId && !ids.includes(step.toolCallId))
        ) {
          row.calls.forEach((call, index) => {
            const position = at + index / (2 * row.calls.length);
            positions.set(actionKey(call), position);
            add(target, actionDetail([call], ctx), position);
          });
          continue;
        }
      }
      for (const key of keys) positions.set(key, at);
      add(target, row, at);
      continue;
    }
    kept.push({ row, at });
  }

  for (const run of transcript.runs) {
    const needsApproval = approvalRuns.has(run.id);
    // A run that only thought has no run line, and on the engine no row of history holds its
    // thought: the thought the stream reported opens at the run's place, before its reply.
    const thought =
      showThinking &&
      run.origin !== "history" &&
      run.steps.some((step) => step.kind === "reasoning" && step.output?.text.trim());
    const target =
      blocks.get(run.id) ??
      (needsApproval
        ? block(run.id, rows.length)
        : thought
          ? block(run.id, place(run, rows.length))
          : undefined);
    if (!target) continue;
    const start = place(run, target.at);
    if (run === active || run.origin !== "history") {
      // Completed engine runs have `origin !== "history"` even when every step is already drawn in
      // `rows`; skip live detail synthesis and step-order placement when nothing is missing.
      let hasUndrawnTool = false;
      let hasUndrawnThought = false;
      let hasPendingStep = false;
      for (let i = 0; i < run.steps.length; i += 1) {
        const step = run.steps[i]!;
        if (step.kind === "reasoning") {
          if (showThinking && !holds(drawnThoughts, step.id, run.id) && step.output?.text.trim()) {
            hasUndrawnThought = true;
          }
          continue;
        }
        const id = step.toolCallId ?? step.id;
        if (holds(pending, id, run.id) || holds(pending, step.id, run.id)) hasPendingStep = true;
        if (holds(drawnCalls, id, run.id)) continue;
        if (
          questions.size > 0 &&
          (questions.has(actionKey({ id, runId: run.id })) ||
            questions.has(askUserQuestionId(run.id, id)) ||
            questions.has(askUserQuestionId(transcript.sessionKey, id)))
        )
          continue;
        hasUndrawnTool = true;
      }
      const hasUndrawn = hasUndrawnTool || hasUndrawnThought;
      if (hasUndrawn) {
        const materialize = (append: (detail: Detail, at: number) => void) => {
          const historicalThoughts = new Map<string, number>();
          for (const { row: detail } of target.details) {
            if (detail.kind !== "thought") continue;
            for (const segment of detail.thought.segments) {
              if (!owner.has(actionKey(segment)))
                historicalThoughts.set(
                  segment.text,
                  (historicalThoughts.get(segment.text) ?? 0) + 1,
                );
            }
          }
          // History supplies the positions of known calls. The run's step order places the
          // steps still in the stream around those calls and the question they asked.
          const known = run.steps.map((step) => {
            const id = step.toolCallId ?? step.id;
            return (
              positions.get(actionKey({ id, runId: run.id })) ??
              positions.get(id) ??
              positions.get(askUserQuestionId(run.id, id)) ??
              positions.get(askUserQuestionId(transcript.sessionKey, id))
            );
          });
          const tail =
            replyPlace(run) ??
            (run === active ? positions.get("running") : undefined) ??
            (target.row.finished ? target.finishedAt : target.at);
          const insertion = new Map<string, number>();
          for (let i = 0; i < run.steps.length; i += 1) {
            if (known[i] !== undefined) continue;
            const step = run.steps[i]!;
            const time = step.startedAt;
            // A history-only step can enter Core's list before an earlier live step when
            // they share no call anchor. The recorded times can place those two.
            let dated = -1;
            if (time !== null) {
              for (let j = 0; j < run.steps.length; j += 1) {
                const each = run.steps[j]!;
                if (
                  each.rowTimes &&
                  known[j] !== undefined &&
                  each.startedAt !== null &&
                  time < each.startedAt
                ) {
                  dated = j;
                  break;
                }
              }
            }
            const before = dated >= 0 ? Math.min(dated, i) : i;
            let previous: number | undefined;
            for (let j = before - 1; j >= 0; j -= 1) {
              if (known[j] !== undefined) {
                previous = known[j];
                break;
              }
            }
            let next: number | undefined;
            if (dated >= 0 && dated < i) {
              next = known[dated];
            } else {
              for (let j = i + 1; j < known.length; j += 1) {
                if (known[j] !== undefined) {
                  next = known[j];
                  break;
                }
              }
            }
            const low = previous ?? start - 1;
            const high = next ?? Math.max(low + 1, tail);
            const after =
              time === null
                ? undefined
                : interrupts.find((each) => each.at > low && each.at <= high && each.time > time);
            // Keep room between two calls that came from the same historical fold.
            const boundary = after?.at ?? high;
            insertion.set(
              step.toolCallId ?? step.id,
              boundary - Math.min(0.5, (boundary - low) / 2),
            );
          }
          for (const detail of liveDetails(
            run,
            transcript,
            ctx,
            drawnCalls,
            drawnThoughts,
            historicalThoughts,
            questions,
            showThinking,
            readStep,
            excerpt,
          )) {
            const detailPlace = (id: string) => insertion.get(id) ?? start - 0.5;
            if (detail.kind === "action" && detail.calls.length > 1) {
              let group: ActionCall[] = [];
              let at = detailPlace(detail.id);
              for (const call of detail.calls) {
                const next = detailPlace(call.id);
                if (next !== at) {
                  append(actionDetail(group, ctx), at);
                  group = [];
                  at = next;
                }
                group.push(call);
              }
              append(actionDetail(group, ctx), at);
            } else {
              append(detail, detailPlace(detail.id));
            }
          }
        };
        // A collapsed run that already has its own summary text (finished or running) and no
        // pending approval steps only needs to know whether it unfolds; defer building its
        // action/thought rows until expanded or explicitly inspected.
        if (
          !isOpen(target.row.id) &&
          (target.row.finished !== null || target.row.running !== null) &&
          !needsApproval &&
          !hasPendingStep &&
          hasUndrawnTool
        ) {
          target.row.hasDetails = true;
          target.deferred = () => {
            const extra: Placed<ActivityDetail>[] = [...target.details];
            materialize((detail, at) => {
              extra.push({ row: { ...detail, activityId: target.row.id }, at });
            });
            return extra.sort((left, right) => left.at - right.at).map(({ row }) => row);
          };
        } else {
          materialize((detail, at) => add(target, detail, at));
        }
      }
    }
    // Only a disclosure takes the prompt or reply as its anchor. A status without
    // activity stays at the end, where someone following a long reply can see it.
    if (target.row.finished || target.details.length || target.row.hasDetails || needsApproval)
      target.at = start;
    // The lifecycle can arrive before the gateway links the action. Until then the notice
    // is the only place that says it is waiting.
    if (needsApproval && !approvalCards.has(run.id))
      kept.push({ row: { kind: "approval", id: run.id }, at: target.at });
  }

  const visible: Placed<ConversationRow>[] = [];
  for (const { at, row, calls, details, finishedAt, deferred } of blocks.values()) {
    if (deferred) {
      let computed: Detail[] | null = null;
      Object.defineProperty(row, "details", {
        enumerable: true,
        configurable: true,
        get() {
          if (computed === null) computed = deferred();
          return computed;
        },
      });
      row.text = row.finished?.text ?? row.running?.text ?? "";
      visible.push({ row, at: at - 0.75 });
      continue;
    }
    row.details = details.sort((left, right) => left.at - right.at).map(({ row }) => row);
    const thoughts = row.details.flatMap((detail) =>
      detail.kind === "thought" ? [detail.thought] : [],
    );
    row.text =
      row.finished?.text ??
      row.running?.text ??
      (calls.length > 0
        ? actionsLineOf(calls, ctx)
        : thoughts.length
          ? (() => {
              const ms = mergeThoughts(thoughts).ms;
              return actionWords.thoughtFor(ms === null ? null : actionWords.durationWords(ms));
            })()
          : "");
    if (!row.text && row.details.length === 0) continue;
    // A finished run that only thought would say "Thought" above its own Thought line.
    if (
      !row.running &&
      !row.finished &&
      thoughts.length > 0 &&
      thoughts.length === row.details.length
    ) {
      visible.push(...details);
      continue;
    }
    // The disclosure precedes both the details at its anchor and the row at that position.
    visible.push({ row, at: at - 0.75 });
    if (isOpen(row.id)) {
      visible.push(...details);
      if (row.finished) visible.push({ row: row.finished, at: Math.max(at, finishedAt) });
    }
  }

  return [...visible, ...kept].sort((left, right) => left.at - right.at).map(({ row }) => row);
}
