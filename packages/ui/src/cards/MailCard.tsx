// An email a bot asks to send (`send_gmail`): the exact email, whole, in one card, and what became
// of it as the engine recorded it. Send goes only from a device of the person who connected the
// account, and names the email it showed; anywhere else the card says who can send it, and offers
// Don't send to a device that answers cards. "Sent" is drawn only when the engine recorded Gmail's
// receipt. Its files are drawn as any file a bot hands over, each by its whole name and size.

import type { ApprovalCard as Approval, ApprovalDecision, ApprovalMail } from "@clawtrate/core";
import { useState, type FocusEvent, type RefObject } from "react";
import { useCardEnv } from "./context.tsx";
import { mailRows, mailShown, mailWords, maySend, pressFailed } from "./mail-words.ts";
import { MessageFiles } from "./MessageFiles.tsx";
import { engineMachine } from "../format.ts";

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

/**
 * The card whose Send or Don't send was last pressed here, until the press fails. Only its result
 * takes focus, from the card that held it (ApprovalCard.tsx), so a card that changes without a press
 * here never takes it. Kept outside the card: once answered, a card on the engine is drawn anew.
 */
let pressedHere: string | null = null;

export function MailCardView({
  card,
  mail,
  domId,
  track,
  resultRef,
}: {
  card: Approval;
  mail: ApprovalMail;
  domId: string;
  /** Whether focus is in the card, for the card around it. */
  track: { onFocus: () => void; onBlur: (event: FocusEvent) => void };
  /** What takes focus once the buttons go after a press here. */
  resultRef: RefObject<HTMLElement | null>;
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const mine = maySend(env.connection.scopes, card);
  const shown = mailShown(card, mail);
  const machine = engineMachine(env.connection);
  const words = mailWords(shown, mail, env.bot?.name ?? "The bot", mine, machine, card);
  // Declining sends nothing: any device that answers cards may, unless the engine says otherwise.
  const declinable =
    shown === "waiting" && (card.you?.decline ?? (mine || env.connection.canApprove));
  const decide = async (decision: ApprovalDecision) => {
    if (busy) return;
    pressedHere = card.id;
    setBusy(true);
    setFailed(null);
    try {
      await env.invoke({
        type: "resolveApproval",
        key: env.taskKey,
        approvalId: card.id,
        decision,
        expiresInDays: null,
        // The email this card shows: the engine sends it only if it is still this one.
        shownDigest: decision === "deny" ? null : mail.digest,
      });
    } catch (error) {
      if (pressedHere === card.id) pressedHere = null;
      setFailed(pressFailed(error));
    } finally {
      setBusy(false);
    }
  };
  // A press leaves the buttons focusable: turning one off drops the focus it has, and the result
  // then has none to take.
  const off = { disabled: !env.connected, "aria-disabled": busy || undefined };
  const rows = mailRows(mail);
  return (
    <section
      className="card request mail-card"
      data-kind="approval"
      data-state={shown === "waiting" ? "pending" : shown}
      data-testid="mail-card"
      id={domId}
      aria-labelledby={`${domId}-title`}
      {...track}
    >
      <header className="request-head">
        <h2 className="request-title" id={`${domId}-title`}>
          {words.title}
        </h2>
      </header>
      <p
        className="request-summary mail-line"
        role={shown === "waiting" ? undefined : "status"}
        tabIndex={shown === "waiting" ? undefined : -1}
        ref={(node) => {
          if (shown !== "waiting" && pressedHere === card.id) resultRef.current = node;
        }}
      >
        {words.line}
      </p>
      <article className="mail-letter" aria-label="The email">
        <dl className="fields" ref={placeValues}>
          {rows.map(([label, value]) => (
            <div className="fields-row" key={label}>
              <dt>{label}</dt>
              <dd>
                <span>{value}</span>
              </dd>
            </div>
          ))}
        </dl>
        <h3 className="mail-subject">{mail.subject || "No subject"}</h3>
        <p className="mail-body">{mail.body}</p>
        {/* Part of the email. Each opens beside the chat while the engine keeps its copy; after,
            it is its name and size. */}
        {mail.files !== undefined && mail.files.length > 0 && (
          <div className="mail-files" role="group" aria-label="Files">
            <MessageFiles taskKey={env.taskKey} files={mail.files} />
          </div>
        )}
      </article>
      {declinable && (
        <div className="request-actions">
          {mine && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              {...off}
              onClick={() => void decide("allow-once")}
            >
              Send
            </button>
          )}
          <button type="button" className="button" {...off} onClick={() => void decide("deny")}>
            Don’t send
          </button>
        </div>
      )}
      {/* A press whose answer was lost may still have been taken: the record's state says so. */}
      {failed !== null && shown === "waiting" && (
        <p className="request-ended" role="alert">
          {failed}
        </p>
      )}
    </section>
  );
}
