// A turn no person asked for (the gateway's own, an automation's, another session's) that ended
// with no answer (#680). OpenClaw 2026.11.10 ends it with an error it marks not to show
// (`suppressErrorNotice: true` on its lifecycle error, its `chat` error and the task's row, beside
// `status: "failed"`). 2026.10.6 sends no such mark: it ends such a turn as a `final` with no
// message. The mark is the gateway's own, but it marks more than a quiet answer: the same end, with
// the same words, follows a turn that ended with reasoning only, or empty, or with an error the
// gateway gave no cause for. Its history tells them apart: it leaves out a row whose answer was the
// silent token, and keeps every other (`answeredNothing`). So a marked end is a quiet answer only
// once a history read asked after it, one that holds every row of the run (`historyCoversRun`), has
// found no row of it that answered nothing; until then it shows as the quiet answer it is meant to
// be, and a read refused, failed or not reaching the run's start leaves the failure.

import { interSessionStart } from "./mapping.ts";
import { answeredNothing, capError, type Run } from "./runs.ts";

type RawRecord = Record<string, unknown>;

const asRecord = (value: unknown): RawRecord | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RawRecord)
    : null;

/**
 * A run's ids: its own, and the other id of each queue pair naming it (the send's and the
 * gateway's own, `historyQueuePairs`), as `{ gateway: client }`.
 */
export function runAliases(runId: string, pairs: Readonly<Record<string, string>>): string[] {
  return [
    runId,
    ...Object.entries(pairs).flatMap(([gateway, client]) =>
      gateway === runId ? [client] : client === runId ? [gateway] : [],
    ),
  ];
}

/** Whether history holds no row of the run that answered nothing (`answeredNothing`). */
export function quietInHistory(messages: unknown, runId: string): boolean {
  const rows = Array.isArray(messages) ? messages : [];
  return !rows.some((entry) => {
    const message = asRecord(entry);
    const meta = asRecord(message?.__openclaw);
    return (
      message !== null &&
      meta?.runId === runId &&
      interSessionStart(message) === null &&
      answeredNothing(message)
    );
  });
}

/**
 * The text both OpenClaw versions put in place of a row too large for `chat.history`, on a row they
 * mark `truncated: true`, `reason: "oversized"` (2026.10.6 and 2026.11.10 `chat-history-budget`,
 * `CHAT_HISTORY_OVERSIZED_PLACEHOLDER`). What the row said can't be read from it: it is no answer.
 */
export const OVERSIZED_PLACEHOLDER = "[chat.history omitted: message too large]";

const hasText = (message: RawRecord): boolean => {
  const meta = asRecord(message.__openclaw);
  const replaced = meta?.truncated === true && meta.reason === "oversized";
  return typeof message.content === "string"
    ? message.content.trim() !== ""
    : Array.isArray(message.content) &&
        message.content.some((part) => {
          const block = asRecord(part);
          return (
            block?.type === "text" &&
            typeof block.text === "string" &&
            block.text.trim() !== "" &&
            !(replaced && block.text === OVERSIZED_PLACEHOLDER)
          );
        });
};

/**
 * Whether no row of the bot's in the run has text: it answered nothing (a step is no answer). The
 * message from another session that started the run is not the bot's, though some gateways name
 * the run on its row (`interSessionStart`).
 */
const answeredNoText = (messages: unknown, runId: string): boolean =>
  !(Array.isArray(messages) ? messages : []).some((entry) => {
    const message = asRecord(entry);
    return (
      message?.role === "assistant" &&
      asRecord(message.__openclaw)?.runId === runId &&
      interSessionStart(message) === null &&
      hasText(message)
    );
  });

/**
 * The runs a history read rebuilt, the one the task's row says failed with an end the gateway
 * marked not to show failed too, when none of its rows has text (#766). OpenClaw 2026.11.10 keeps
 * such a turn (one no person asked for that ended with reasoning only, or said nothing after it) as
 * rows of reasoning that end `stopReason: "stop"`; its record of the failure is hidden
 * (`run-failed-before-reply`, `display: false`), and `chat.history` doesn't return it. So the rows
 * alone rebuild a completed run, and only the row (`lastRunId`, `lastRunError` and the mark) says
 * otherwise. The row names its latest run alone, so no other run takes its failure; a run with
 * text in any of its rows answered, and never does, nor does one with no row that answered nothing
 * (`quietInHistory`), which #680 reads as a quiet answer. Its failure has no message unless the
 * run's own is keyed (#686).
 */
export function failedByRow(
  runs: Run[],
  messages: unknown,
  row: RawRecord | undefined,
  pairs: Readonly<Record<string, string>>,
): Run[] {
  const runId = row?.suppressErrorNotice === true ? row.lastRunId : null;
  const error = typeof row?.lastRunError === "string" ? row.lastRunError.trim() : "";
  if (typeof runId !== "string" || !runId || !error) return runs;
  const ids = new Set(runAliases(runId, pairs));
  let changed = false;
  const settled = runs.map((run) => {
    if (!ids.has(run.id) || run.state !== "completed" || !run.outcomeKnown) return run;
    // A quiet answer by #680's own reading (no row of it answered nothing) is an answer too.
    if (!answeredNoText(messages, run.id) || quietInHistory(messages, run.id)) return run;
    changed = true;
    return {
      ...run,
      state: "failed" as const,
      error: { message: capError(error), kind: null, quiet: true as const },
      anchorItemId: run.anchorKeyed ? run.anchorItemId : null,
    };
  });
  return changed ? settled : runs;
}
