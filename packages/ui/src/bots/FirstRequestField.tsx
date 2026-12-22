// New bot's optional first request (#3734), on its Runs on step above Create, and first setup's:
// the field, the example a press fills in, and the line that says what each button sends.

import { useLayoutEffect, useRef } from "react";
import {
  FILL_EXAMPLE,
  FIRST_REQUEST,
  FIRST_REQUEST_EXAMPLE,
  MAX_FIRST_REQUEST_CHARS,
  requestGiven,
  requestLine,
  requestPlaceholder,
} from "./first-request.ts";

export function FirstRequestField({
  bot,
  request,
  plain,
  count = 1,
  grow = false,
  disabled,
  onChange,
}: {
  /** The new bot's name, as the dialog shows it. */
  bot: string;
  request: string;
  /** The button beside Create and ask, which sends nothing; Create unless it says more. */
  plain?: string;
  /** The bots the Create makes; more than one names them in the line. */
  count?: number;
  /** First setup's: one line to start with, growing with what is typed. */
  grow?: boolean;
  disabled: boolean;
  onChange: (request: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const given = requestGiven(request);
  // While a request is typed the field grows: the line under it, which says what each button
  // sends, stays in view with it.
  useLayoutEffect(() => {
    if (given && document.activeElement === field.current)
      line.current?.scrollIntoView?.({ block: "nearest" });
  }, [request, given]);
  // First setup's field is one line until more is typed: it takes the height of its words.
  useLayoutEffect(() => {
    const typed = field.current;
    if (!grow || !typed) return;
    typed.style.height = "auto";
    typed.style.height = `${typed.scrollHeight}px`;
  }, [grow, request]);
  // Arriving with a request already written, as on again from the step before: its line in view.
  useLayoutEffect(() => {
    if (given) line.current?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <div className="b-job-label">
        <label htmlFor="b-request">{FIRST_REQUEST}</label>
        {!given && (
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            disabled={disabled}
            onClick={() => {
              onChange(FIRST_REQUEST_EXAMPLE);
              // Ready to edit, at its end.
              requestAnimationFrame(() => {
                const filled = field.current;
                if (!filled) return;
                filled.focus();
                filled.setSelectionRange(filled.value.length, filled.value.length);
                // The line under it says what each button sends: keep it in view too.
                line.current?.scrollIntoView?.({ block: "nearest" });
              });
            }}
          >
            {FILL_EXAMPLE}
          </button>
        )}
      </div>
      <textarea
        ref={field}
        className="input b-job"
        id="b-request"
        data-testid="first-request"
        rows={grow ? 1 : 2}
        data-grow={grow || undefined}
        maxLength={MAX_FIRST_REQUEST_CHARS}
        placeholder={requestPlaceholder(bot)}
        value={request}
        disabled={disabled}
        aria-describedby="b-request-line"
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="b-hint" id="b-request-line" data-testid="first-request-line" ref={line}>
        {requestLine(bot, request, plain, count)}
      </p>
    </>
  );
}
