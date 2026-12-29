import { draftHead, type Draft } from "@clawtrate/core";
import {
  createContext,
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { compareTexts, visibleText, type Row } from "../work/compare.ts";
import { CompareLines } from "../work/CompareLines.tsx";
import { Announcer, CopyButton } from "./parts.tsx";

export type DraftChoice = { draft: Draft; number: number };
type Choices = ReadonlyMap<string, DraftChoice>;
export const DraftChoices = createContext<{ choices: Choices; button: ReactNode } | null>(null);

// A different draft at the same position must never inherit a choice.
export const draftKey = (messageId: string, index: number, draft: Draft) =>
  JSON.stringify([messageId, index, draft]);

function words(draft: Draft) {
  const who = draft.replyTo;
  const target =
    who?.name && who.handle ? `${who.name} (${who.handle})` : (who?.name ?? who?.handle);
  return [
    draftHead(draft),
    draft.to && `To: ${draft.to}`,
    draft.subject && `Subject: ${draft.subject}`,
    target && `In reply to ${target}`,
    draft.body,
  ]
    .filter(Boolean)
    .join("\n");
}

export function DraftCompare({ choices, children }: { choices: Choices; children: ReactNode }) {
  const title = useId();
  const [picked, pick] = useState<string[] | null>(null);
  const close = () => pick(null);
  if (picked && (choices.size < 2 || picked.some((key) => !choices.has(key)))) close();
  // A new draft can move the button while the dialog still has the keyboard.
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !picked &&
      (!document.activeElement || document.activeElement === document.body)
    )
      trigger.current?.focus();
    wasOpen.current = !!picked;
  }, [picked]);
  let [left, right] = picked?.map((key) => choices.get(key)) ?? [];
  if (left && right && left.number > right.number) [left, right] = [right, left];
  const button = (
    <button
      ref={trigger}
      type="button"
      className="button"
      data-size="sm"
      aria-label="Compare drafts"
      aria-haspopup="dialog"
      onClick={() => pick(choices.size === 2 ? [...choices.keys()] : [])}
    >
      Compare
    </button>
  );
  return (
    <>
      <DraftChoices.Provider value={choices.size > 1 ? { choices, button } : null}>
        {children}
      </DraftChoices.Provider>
      {picked && (
        <Dialog kind="copy" labelledBy={title} onClose={close}>
          <div className="b-head">
            <h2 id={title}>{left && right ? "Compare drafts" : "Choose two drafts"}</h2>
          </div>
          <div className="b-body">
            {left && right ? (
              <Difference
                first={words(left.draft)}
                second={words(right.draft)}
                from={left.number}
                to={right.number}
              />
            ) : (
              <div className="compare-choices draft-choices">
                {[...choices].map(([key, choice]) => {
                  const selected = picked[0] === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="compare-choice"
                      aria-pressed={selected}
                      onClick={() => pick(selected ? [] : [...picked, key])}
                    >
                      <b>
                        Draft {choice.number}
                        {selected && " · Selected"}
                      </b>
                      <span className="compare-choice-name">
                        {visibleText(words(choice.draft))}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="b-foot">
            {left && right && (
              <div className="b-actions b-create-pair">
                <Announcer>
                  <CopyButton words what={`draft ${left.number}`} text={left.draft.body} />
                  <CopyButton words what={`draft ${right.number}`} text={right.draft.body} />
                </Announcer>
              </div>
            )}
            <button className="button" type="button" onClick={close}>
              {left && right ? "Close" : "Cancel"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function differentEndings(first: string, second: string, rows: Row[]) {
  if (!first.includes("\r") && !second.includes("\r")) return false;
  const left = first.match(/\r?\n/g) ?? [];
  const right = second.match(/\r?\n/g) ?? [];
  // A line inserted on just one side must not shift the rest of the comparison.
  const paired = rows.filter((row) => row.kind === "same" || row.parts);
  const a = paired.filter((row) => row.kind !== "added").map((row) => left[row.left - 1]);
  const b = paired.filter((row) => row.kind !== "removed").map((row) => right[row.right - 1]);
  return a.some((end, i) => end && b[i] && end !== b[i]);
}

const focusComparison = (node: HTMLDivElement | null) => node?.focus();

const Difference = memo(function Difference({
  first,
  second,
  from,
  to,
}: {
  first: string;
  second: string;
  from: number;
  to: number;
}) {
  const result = compareTexts(first.replaceAll("\r\n", "\n"), second.replaceAll("\r\n", "\n"));
  const left = `Draft ${from}`;
  const right = `Draft ${to}`;
  return (
    <div
      className="reader-compare"
      role="region"
      aria-label="Draft comparison"
      tabIndex={0}
      ref={focusComparison}
      data-b-focus=""
    >
      <div className="compare-sides">
        <p>− {left}</p>
        <p>+ {right}</p>
      </div>
      {result.status === "compared" ? (
        <>
          {differentEndings(first, second, result.rows) && <p>Line endings also differ.</p>}
          {result.marksCut && <p>Some changes are marked by line only.</p>}
          <CompareLines rows={result.rows} sides={{ removed: `${left}: `, added: `${right}: ` }} />
        </>
      ) : (
        <p role="status">
          {result.status === "same"
            ? first === second
              ? "The fields and text match."
              : "Only the line endings differ."
            : result.status === "line-ends"
              ? "Only the final line ending differs."
              : result.status === "too-long"
                ? "These drafts are too long to compare."
                : "These drafts differ too much to compare line by line."}
        </p>
      )}
      <p className="b-hint">Copy takes only the body. Quoted messages are excluded.</p>
    </div>
  );
});
