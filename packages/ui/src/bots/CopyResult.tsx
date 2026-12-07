// The rows a copy or an import ends with (docs/design/bots.md sections 24 and 25): one per write,
// each with the word its read-back gave and, for a value another writer changed, "Review change";
// then the ending's buttons. Duplicate <Bot> and Import a bot show the same.

import type { CopyPlan } from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { copyEnding, reviewLines, rowLabel, rowWord, ROWS_LEAD } from "./copy-words.ts";
import { Note, Wait } from "./parts.tsx";

function CopyRows({ plan }: { plan: CopyPlan }) {
  const [review, setReview] = useState<string | null>(null);
  return (
    <ul className="b-copy-rows" data-testid="copy-rows">
      {plan.rows.map((row) => (
        <li key={row.key} data-status={row.status}>
          <span className="b-copy-row-label">{rowLabel(row, plan.name)}</span>
          <span className="b-copy-row-word">{rowWord(row)}</span>
          {row.status === "changed" && row.key !== "made" && (
            <>
              <button
                type="button"
                className="button b-copy-review"
                data-variant="quiet"
                data-size="sm"
                aria-expanded={review === row.key}
                onClick={() => setReview((was) => (was === row.key ? null : row.key))}
              >
                Review change
              </button>
              {review === row.key && (
                <span className="b-copy-review-lines">
                  {reviewLines(row).map((line) => (
                    <span key={line}>{line}</span>
                  ))}
                </span>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The result's title and body, from the plan as last read. */
export function copyResultView({
  plan,
  sourceName,
  working,
  error,
}: {
  plan: CopyPlan;
  /** Whom the copy can still differ from: the source bot, or the bot the file came from. */
  sourceName: string;
  working?: "check" | "retry" | undefined;
  error?: string | undefined;
}): { title: string; body: ReactNode } {
  const ending = copyEnding(plan, sourceName);
  return {
    title: ending.title,
    body: (
      <>
        {ending.warning && (
          <Note tone="warn" testId="copy-limits">
            <p>{ending.warning}</p>
          </Note>
        )}
        <p className="b-delete-lead">{ending.line}</p>
        <p className="b-hint b-copy-lead">{ROWS_LEAD}</p>
        <CopyRows plan={plan} />
        {working && (
          <Wait>{working === "check" ? "Reading the copy again…" : "Writing again…"}</Wait>
        )}
        {error && (
          <Note tone="danger">
            <p>{error}</p>
          </Note>
        )}
        {ending.after && <p className="b-hint b-copy-after">{ending.after}</p>}
      </>
    ),
  };
}

/** The result's buttons: Leave it as it is or Close, Check again, Try again, Open <Copy>. */
export function CopyResultFoot({
  plan,
  sourceName,
  busy,
  canRetry,
  onAgain,
  onOpen,
  onClose,
}: {
  plan: CopyPlan;
  sourceName: string;
  busy: boolean;
  /** The connection can write again: Try again is offered only then. */
  canRetry: boolean;
  onAgain: (how: "check" | "retry") => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const ending = copyEnding(plan, sourceName);
  return (
    <div className="b-actions b-delete-actions">
      <button
        type="button"
        className="button"
        data-variant="quiet"
        disabled={busy}
        onClick={onClose}
      >
        {ending.check || ending.retry || !ending.open ? "Leave it as it is" : "Close"}
      </button>
      {ending.check && (
        <button
          type="button"
          className="button"
          data-variant="quiet"
          disabled={busy}
          onClick={() => onAgain("check")}
        >
          Check again
        </button>
      )}
      {ending.retry && canRetry && (
        <button type="button" className="button" disabled={busy} onClick={() => onAgain("retry")}>
          Try again
        </button>
      )}
      {ending.open && (
        <button type="button" className="button" disabled={busy} onClick={onOpen}>
          Open {plan.name}
        </button>
      )}
    </div>
  );
}
