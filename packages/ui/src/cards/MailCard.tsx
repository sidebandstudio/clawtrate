// An email a bot asks to send (`send_gmail`): the exact email, whole, in one card, and what became
// of it as the engine recorded it. Send goes only from the app of the person who connected the
// account, and names the email it showed; anywhere else the card says where it can be sent from,
// and offers Don't send to a device that answers cards. "Sent" is drawn only when the engine
// recorded Gmail's receipt.

import type { ApprovalCard as Approval, ApprovalDecision, ApprovalMail } from "@clawtrate/core";
import { useState } from "react";
import { useCardEnv } from "./context.tsx";
import { mailRows, mailShown, mailWords, maySend, pressFailed } from "./mail-words.ts";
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

export function MailCardView({
  card,
  mail,
  domId,
}: {
  card: Approval;
  mail: ApprovalMail;
  domId: string;
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const mine = maySend(env.connection.scopes);
  const shown = mailShown(card, mail);
  const machine = engineMachine(env.connection);
  const words = mailWords(shown, mail, env.bot?.name ?? "The bot", mine, machine);
  // Declining sends nothing: any device that answers cards may.
  const declinable = shown === "waiting" && (mine || env.connection.canApprove);
  const decide = async (decision: ApprovalDecision) => {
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
      setFailed(pressFailed(error));
    } finally {
      setBusy(false);
    }
  };
  const disabled = busy || !env.connected;
  const rows = mailRows(mail);
  return (
    <section
      className="card request mail-card"
      data-kind="approval"
      data-state={shown === "waiting" ? "pending" : shown}
      data-testid="mail-card"
      id={domId}
      aria-labelledby={`${domId}-title`}
    >
      <header className="request-head">
        <h2 className="request-title" id={`${domId}-title`}>
          {words.title}
        </h2>
      </header>
      <p className="request-summary mail-line" role={shown === "waiting" ? undefined : "status"}>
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
      </article>
      {declinable && (
        <div className="request-actions">
          {mine && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={disabled}
              onClick={() => void decide("allow-once")}
            >
              Send
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => void decide("deny")}
          >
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
