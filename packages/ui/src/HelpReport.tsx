import { REPORT_EMAIL, REPORT_MAILTO, type ReportLine } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { copyText, selectContents } from "./clipboard.ts";
import { SOURCE_URL } from "./help-prompt.ts";
import { CloseIcon } from "./icons.tsx";

// The destination stays outside the report. Only the person pastes it into a form or email.
const BUG_FORM = SOURCE_URL + "/issues/new?template=bug.yml";

export function HelpReport({
  lines,
  onBack,
  onClose,
}: {
  lines: readonly ReportLine[];
  onBack: () => void;
  onClose: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const preview = useRef<HTMLPreElement>(null);
  const [included, setIncluded] = useState(() => lines.map(() => true));
  const [said, setSaid] = useState("");
  const [copying, setCopying] = useState(false);
  useEffect(() => title.current?.focus(), []);
  const selected = lines.filter((_, index) => included[index]);
  const text = selected.map((line) => line.text).join("\n");
  const ready = selected.some((line) => line.finding);
  const copy = async () => {
    if (!ready || copying) return;
    setCopying(true);
    setSaid("");
    const result = await copyText(text);
    setCopying(false);
    if (result === "copied") setSaid("Report copied.");
    else if (preview.current) {
      preview.current.focus();
      selectContents(preview.current);
      setSaid("The report is selected. Press ⌘C to copy it.");
    }
  };
  return (
    <div className="b-sheet get-help">
      <header className="b-head">
        <h2 id="help-title" tabIndex={-1} ref={title}>
          Report a problem
        </h2>
        <button type="button" className="icon-button b-close" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>
      <div className="b-body">
        <p className="help-lead">
          Choose what to include. This is the whole report. Clawtrate won’t send it for you.
        </p>
        <fieldset className="help-includes" disabled={copying}>
          <legend className="visually-hidden">Include in the report</legend>
          {lines.map(({ label }, index) => (
            <label key={label}>
              <input
                type="checkbox"
                checked={included[index]}
                onChange={() => {
                  setSaid("");
                  setIncluded((was) => was.map((on, i) => (index === i ? !on : on)));
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {text && (
          <pre
            className="help-report"
            ref={preview}
            tabIndex={0}
            role="region"
            aria-label="Report preview"
          >
            {text}
          </pre>
        )}
        <p className="help-send">
          <a href={REPORT_MAILTO} target="_blank" rel="noreferrer" aria-describedby="help-email">
            Email {REPORT_EMAIL}
          </a>
          <span id="help-email">Goes to the Clawtrate team.</span>
        </p>
        <p className="help-send">
          <a href={BUG_FORM} target="_blank" rel="noreferrer" aria-describedby="help-public">
            Open the GitHub form
          </a>
          <span id="help-public">
            Anyone can read it, with your username. Needs a GitHub account.
          </span>
        </p>
        <p className="help-send">
          Security issue?{" "}
          <a href={SOURCE_URL + "/security/advisories/new"} target="_blank" rel="noreferrer">
            Report it privately on GitHub
          </a>
        </p>
      </div>
      <footer className="b-foot">
        <div role="status" className="help-report-status" id="help-report-status">
          {ready ? said : "Include at least one problem to copy the report."}
        </div>
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            aria-disabled={!ready || copying || undefined}
            aria-describedby={!ready ? "help-report-status" : undefined}
            onClick={() => void copy()}
          >
            Copy report
          </button>
          <button type="button" className="button" onClick={onBack}>
            Back
          </button>
        </div>
      </footer>
    </div>
  );
}
