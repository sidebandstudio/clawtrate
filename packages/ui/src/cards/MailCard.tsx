// An email a bot asks to send (`send_gmail`): the exact email, whole, in one card, and what became
// of it as the engine recorded it. Send goes only from a device of the person who connected the
// account, and names the email it showed; anywhere else the card says who can send it, and offers
// Don't send to a device that answers cards. "Sent" is drawn only when the engine recorded Gmail's
// receipt. Its files are drawn as any file a bot hands over, each by its whole name and size.

import type { ApprovalCard as Approval, ApprovalDecision, ApprovalMail } from "@clawtrate/core";
import { useState, type FocusEvent, type RefObject } from "react";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import { mailRows, mailShown, mailWords, mayDecline, maySend, pressFailed } from "./mail-words.ts";
import { MailLetter } from "./MailLetter.tsx";
import { MessageFiles } from "./MessageFiles.tsx";
import { engineMachine } from "../format.ts";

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
  const words = mailWords(
    shown,
    mail,
    env.bot?.name ?? "The bot",
    mine,
    machine,
    card,
    env.connection.noDeviceMark,
  );
  const declinable = shown === "waiting" && mayDecline(card, mine, env.connection.canApprove);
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
      <MailLetter label="The email" rows={mailRows(mail)} subject={mail.subject} body={mail.body}>
        {/* Part of the email. Each opens beside the chat while the engine keeps its copy; after,
            it is its name and size. */}
        {mail.files !== undefined && mail.files.length > 0 && (
          <div className="mail-files" role="group" aria-label="Files">
            <MessageFiles taskKey={env.taskKey} files={mail.files} sender={null} />
          </div>
        )}
      </MailLetter>
      {/* Answer rights describe an open request. After it closes, the owner's own
          marked device can also open the browser. This never enables Send. */}
      {shown === "unconfirmed" &&
        (env.connection.scopes.includes("owner") || env.connection.ownersDevice === true) && (
          <div className="request-actions">
            <a
              className="button"
              href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(mail.from)}#sent`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Sent
            </a>
          </div>
        )}
      {declinable && (
        <div className="request-actions">
          {mine && (
            <DecideButton
              type="button"
              className="button"
              data-variant="primary"
              {...off}
              onClick={() => void decide("allow-once")}
            >
              Send
            </DecideButton>
          )}
          <DecideButton
            type="button"
            className="button"
            {...off}
            onClick={() => void decide("deny")}
          >
            Don’t send
          </DecideButton>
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
