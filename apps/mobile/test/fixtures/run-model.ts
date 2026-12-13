// Plain fixtures of core's run model for the phone's presentation tests: a task as the screens
// list it, a transcript with its items, and a run with its steps, built in their own shapes, with
// no client and no gateway history, session row or agent event to read them from.

import {
  emptyActivity,
  newRun,
  type Run,
  type Step,
  type StepText,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";

/** A task of `botId` at `key`, idle and read, named by its key's last part unless `title` says. */
export function task(fields: Pick<Task, "key" | "botId"> & Partial<Task>): Task {
  return {
    sessionId: null,
    title: fields.key.split(":").at(-1)!,
    preview: null,
    updatedAt: null,
    status: "idle",
    unread: false,
    ...fields,
  };
}

/** A message of `role` with one text bubble, or the blocks given. */
export function said(
  role: TranscriptItem["role"],
  id: string,
  text: string | TranscriptItem["blocks"],
  fields: Partial<TranscriptItem> = {},
): TranscriptItem {
  return {
    id,
    role,
    timestamp: null,
    model: null,
    blocks: typeof text === "string" ? [{ kind: "text", text }] : text,
    ...fields,
  };
}

/** A transcript of `key`, read and ready, with no runs unless `fields` brings them. */
export function transcript(
  key: string,
  items: TranscriptItem[] = [],
  fields: Partial<Transcript> = {},
): Transcript {
  return {
    ...emptyActivity,
    sessionKey: key,
    status: "ready",
    items,
    error: null,
    hasMore: false,
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: null,
    ...fields,
  };
}

/** A run of `id`, running and bound to its task, as a client follows one. */
export function run(id: string, fields: Partial<Run> = {}): Run {
  return newRun(
    id,
    { state: "running", origin: "gateway", bound: true, ...fields },
    fields.startedAt ?? null,
  );
}

/** A step's text, whole. */
export const stepText = (text: string): StepText => ({ text, totalChars: text.length });

/** A call `callId` of `tool`, running, titled as core titles it unless `fields` says. */
export function toolStep(callId: string, tool: string, fields: Partial<Step> = {}): Step {
  return {
    id: `tool:${callId}`,
    kind: "tool",
    title: tool.charAt(0).toUpperCase() + tool.slice(1),
    toolName: tool,
    toolCallId: callId,
    status: "running",
    startedAt: null,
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
    ...fields,
  };
}
