import {
  actionsLineOf,
  actionWords,
  activeRun,
  askUserQuestionId,
  callFromStep,
  foldLineOf,
  groupFeed,
  lineOf,
  mergeThoughts,
  readingContextOf,
  segmentFromStep,
  type ActionCall,
  type FeedEntry,
  type ReadingContext,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { isMessagedStep } from "./messaged.ts";
import type { ChatShownRow } from "./questions.ts";

type Detail = Extract<ChatShownRow, { kind: "action" | "thought" | "messaged" }>;
type Running = Extract<ChatShownRow, { kind: "running" }>;
type Finished = Extract<ChatShownRow, { kind: "run-line" }>;

export type ActivityRow = {
  kind: "activity";
  id: string;
  details: Detail[];
  running: Running | null;
  finished: Finished | null;
  text: string;
};
export type ConversationRow = ChatShownRow | ActivityRow;

const callsOf = (row: Detail) =>
  row.kind === "action"
    ? row.calls.map((call) => call.id)
    : row.kind === "messaged"
      ? [row.callId]
      : [];

function actionDetail(calls: readonly ActionCall[], ctx: ReadingContext): Detail {
  const first = calls[0]!;
  const line = calls.length === 1 ? lineOf(first, ctx) : foldLineOf([...calls], ctx);
  return { kind: "action", id: first.id, text: line.title, spoken: line.spoken, calls };
}

/** What the stream has reported but the transcript hasn't drawn yet. */
function liveDetails(
  run: Run,
  transcript: Transcript,
  drawnCalls: ReadonlySet<string>,
  drawnThoughts: ReadonlySet<string>,
  historicalThoughts: Map<string, number>,
  openQuestions: ReadonlySet<string>,
  showThinking: boolean,
  read: (call: ActionCall) => ActionCall,
  excerpt: (text: string) => string,
): Detail[] {
  const ctx = readingContextOf(transcript);
  const entries = run.steps.flatMap<FeedEntry<null>>((step) => {
    if (step.kind === "reasoning") {
      if (!showThinking || drawnThoughts.has(step.id) || !step.output?.text.trim()) return [];
      const text = excerpt(step.output.text);
      // Older history can give the same segment a row id without its live step id.
      const already = historicalThoughts.get(text) ?? 0;
      if (already > 0) {
        historicalThoughts.set(text, already - 1);
        return [];
      }
      return [{ type: "reasoning", segment: { ...segmentFromStep(step), text } }];
    }
    const call = read(callFromStep(step, run));
    if (drawnCalls.has(call.id)) return [{ type: "break", id: call.id, ref: null }];
    if (
      openQuestions.size > 0 &&
      (openQuestions.has(call.id) ||
        openQuestions.has(askUserQuestionId(run.id, call.id)) ||
        openQuestions.has(askUserQuestionId(transcript.sessionKey, call.id)))
    )
      return [{ type: "break", id: call.id, ref: null }];
    return isMessagedStep(step)
      ? [{ type: "card", id: call.id, ref: null }]
      : [{ type: "action", call }];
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
      rows.push({ kind: "messaged", id: group.key, callId: group.key });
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

type Block = { row: ActivityRow; at: number; calls: ActionCall[] };

/** Fold the work after placing the question cards and outbox. Those rows keep their own places. */
export function withRunActivity(
  rows: readonly ChatShownRow[],
  transcript: Transcript,
  showThinking: boolean,
  read: (call: ActionCall) => ActionCall,
  excerpt: (text: string) => string = (text) => text,
): ConversationRow[] {
  const active = activeRun(transcript);
  const ctx = readingContextOf(transcript);
  const owner = new Map<string, Run>();
  const prompts = new Map<string, Run>();
  const positions = new Map<string, number>();
  const pending = new Set<string>();
  for (const approval of transcript.approvals) {
    if (approval.status !== "pending") continue;
    if (approval.toolCallId) pending.add(approval.toolCallId);
    if (approval.stepId) pending.add(approval.stepId);
  }
  for (const run of transcript.runs) {
    for (const id of [run.anchorItemId, run.messageId]) if (id) prompts.set(id, run);
    for (const step of run.steps) {
      const id = step.toolCallId ?? step.id;
      owner.set(id, run);
      if (step.approvalId && step.status === "waiting") pending.add(id);
      if (pending.has(step.id)) pending.add(id);
    }
  }

  const kept: Array<{ row: ChatShownRow; at: number }> = [];
  const blocks = new Map<string, Block>();
  const drawnCalls = new Set<string>();
  const drawnThoughts = new Set<string>();
  const questions = new Set<string>();
  const block = (id: string, at: number) => {
    const existing = blocks.get(id);
    if (existing) return existing;
    const made: Block = {
      at,
      calls: [],
      row: { kind: "activity", id, details: [], running: null, finished: null, text: "" },
    };
    blocks.set(id, made);
    return made;
  };
  const place = (run: Run | undefined | null, at: number) => {
    const anchor = positions.get(run?.anchorItemId ?? "") ?? positions.get(run?.messageId ?? "");
    return anchor === undefined ? at : anchor + 1;
  };
  const add = (target: Block, detail: Detail, at: number) => {
    if (detail.kind === "action") {
      target.calls.push(...detail.calls);
      const waiting = detail.calls.filter((call) => pending.has(call.id));
      if (waiting.length > 0) {
        for (const call of waiting) kept.push({ row: actionDetail([call], ctx), at });
        const rest = detail.calls.filter((call) => !pending.has(call.id));
        if (rest.length > 0) target.row.details.push(actionDetail(rest, ctx));
        return;
      }
    }
    if (detail.kind === "messaged" && pending.has(detail.callId)) kept.push({ row: detail, at });
    else target.row.details.push(detail);
  };

  let turn = "history";
  rows.forEach((row, at) => {
    positions.set(row.id, at);
    if (row.kind === "event" || row.kind === "received" || (row.kind === "user" && !row.steered))
      turn = row.id;
    if (row.kind === "asked" || row.kind === "question") questions.add(row.id);
    if (row.kind === "run-line") {
      block(row.runId, at).row.finished = row;
      return;
    }
    if (row.kind === "running" && active) {
      block(active.id, at).row.running = row;
      return;
    }
    if (row.kind === "action" || row.kind === "thought" || row.kind === "messaged") {
      const ids = callsOf(row);
      ids.forEach((id) => drawnCalls.add(id));
      const segments = row.kind === "thought" ? row.thought.segments : [];
      segments.forEach(({ id }) => drawnThoughts.add(id));
      const run =
        [...ids, ...segments.map(({ id }) => id)].map((id) => owner.get(id)).find(Boolean) ??
        prompts.get(turn);
      add(block(run?.id ?? `history:${turn}`, at), row, at);
      return;
    }
    kept.push({ row, at });
  });

  for (const run of transcript.runs) {
    const target = blocks.get(run.id);
    if (!target) continue;
    if (run === active || run.origin !== "history") {
      const historicalThoughts = new Map<string, number>();
      for (const detail of target.row.details) {
        if (detail.kind !== "thought") continue;
        for (const segment of detail.thought.segments) {
          if (!owner.has(segment.id))
            historicalThoughts.set(segment.text, (historicalThoughts.get(segment.text) ?? 0) + 1);
        }
      }
      for (const detail of liveDetails(
        run,
        transcript,
        drawnCalls,
        drawnThoughts,
        historicalThoughts,
        questions,
        showThinking,
        read,
        excerpt,
      ))
        add(target, detail, place(run, target.at));
    }
    if (target.row.finished || target.row.details.length) target.at = place(run, target.at);
  }

  const byPlace = new Map<number, ActivityRow[]>();
  for (const { at, row, calls } of blocks.values()) {
    const thoughts = row.details.flatMap((detail) =>
      detail.kind === "thought" ? [detail.thought] : [],
    );
    const ms = thoughts.length ? mergeThoughts(thoughts).ms : null;
    row.text =
      row.finished?.text ??
      row.running?.text ??
      (calls.length > 0
        ? actionsLineOf(calls, ctx)
        : thoughts.length
          ? actionWords.thoughtFor(ms === null ? null : actionWords.durationWords(ms))
          : "");
    if (!row.text && row.details.length === 0) continue;
    const summaries = byPlace.get(at) ?? [];
    summaries.push(row);
    byPlace.set(at, summaries);
  }

  const conversation: ConversationRow[] = [];
  const summaries = [...byPlace].sort(([left], [right]) => left - right);
  let next = 0;
  for (const { row, at } of kept) {
    // A summary can take the place of a row that is now inside it.
    while (next < summaries.length && summaries[next]![0] <= at) {
      conversation.push(...summaries[next++]![1]);
    }
    conversation.push(row);
  }
  for (const [, remaining] of summaries.slice(next)) conversation.push(...remaining);
  return conversation;
}
