// An email as its card shows it, whole: who it is from and to, its subject and its text. The card of
// one to send (MailCard.tsx) and of one to save as a draft (SaveDraftCard.tsx) draw the same letter. A
// long text scrolls inside it.
import type { ReactNode } from "react";

/** Whether an element's text runs onto a second line where it stands. */
function wraps(element: Element): boolean {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size > 1;
}

/**
 * A value too long for one line beside its name goes under it, left-aligned (rule 6); a short one
 * stays beside. Each is measured beside its name, first before the card is drawn and then a frame
 * after each change of the list's width.
 */
function placeValues(list: HTMLDListElement | null) {
  if (!list) return;
  const place = () => {
    for (const row of list.querySelectorAll<HTMLElement>(".fields-row")) {
      delete row.dataset.under;
      if (wraps(row.querySelector("dd > span")!)) row.dataset.under = "";
    }
    return list.clientWidth;
  };
  let width = place();
  let frame = 0;
  const observer = new ResizeObserver(() => {
    if (list.clientWidth === width) return;
    cancelAnimationFrame(frame);
    // Not in this callback: moving a value changes the list's height, which it observes.
    frame = requestAnimationFrame(() => (width = place()));
  });
  observer.observe(list);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}

export function MailLetter({
  label,
  rows,
  subject,
  body,
  children,
}: {
  /** What it is, for a screen reader: "The email". */
  label: string;
  rows: readonly (readonly [string, string])[];
  subject: string;
  body: string;
  /** What goes with it, under its text. */
  children?: ReactNode;
}) {
  return (
    <article className="mail-letter" aria-label={label}>
      <dl className="fields" ref={placeValues}>
        {rows.map(([name, value]) => (
          <div className="fields-row" key={name}>
            <dt>{name}</dt>
            <dd>
              <span>{value}</span>
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="mail-subject">{subject || "No subject"}</h3>
      <p className="mail-body">{body}</p>
      {children}
    </article>
  );
}
