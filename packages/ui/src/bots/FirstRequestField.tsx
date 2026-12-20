// New bot's optional first request (#3734), on its Runs on step above Create: the field, the
// example a press fills in, and the line that says what each button sends.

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
  disabled,
  onChange,
}: {
  /** The new bot's name, as the dialog shows it. */
  bot: string;
  request: string;
  disabled: boolean;
  onChange: (request: string) => void;
}) {
  return (
    <>
      <div className="b-job-label">
        <label htmlFor="b-request">{FIRST_REQUEST}</label>
        {!requestGiven(request) && (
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
                const field = document.getElementById("b-request");
                if (!(field instanceof HTMLTextAreaElement)) return;
                field.focus();
                field.setSelectionRange(field.value.length, field.value.length);
                // The line under it says what each button sends: keep it in view too.
                document.getElementById("b-request-line")?.scrollIntoView?.({ block: "nearest" });
              });
            }}
          >
            {FILL_EXAMPLE}
          </button>
        )}
      </div>
      <textarea
        className="input b-job"
        id="b-request"
        data-testid="first-request"
        rows={2}
        maxLength={MAX_FIRST_REQUEST_CHARS}
        placeholder={requestPlaceholder(bot)}
        value={request}
        disabled={disabled}
        aria-describedby="b-request-line"
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="b-hint" id="b-request-line" data-testid="first-request-line">
        {requestLine(bot, request)}
      </p>
    </>
  );
}
