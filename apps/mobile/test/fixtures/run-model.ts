// Plain fixtures of core's run model for the phone's presentation tests: a task as the screens
// list it, and a transcript with its items, built in their own shapes, with no client and no
// gateway history or session row to read them from.

import { emptyActivity, type Task, type Transcript, type TranscriptItem } from "@clawtrate/core";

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
