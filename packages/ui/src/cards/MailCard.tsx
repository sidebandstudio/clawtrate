// An email a bot asks to send (`send_gmail`): the exact email, whole, in one card, and what became
// of it as the engine recorded it. Send goes only from the app of the person who connected the
// account, and names the email it showed; anywhere else the card says where it can be sent from,
// and offers Don't send to a device that answers cards. "Sent" is drawn only when the engine
// recorded Gmail's receipt.

import type { ApprovalCard as Approval, ApprovalDecision, ApprovalMail } from "@clawtrate/core";
import { useState } from "react";
import { useCardEnv } from "./context.tsx";
import { mailRows, mailShown, mailWords, maySend } from "./mail-words.ts";
import { engineMachine } from "../format.ts";
import { metaLine } from "../work/artifact.ts";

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
  const [failed, setFailed] = useState(false);
  const mine = maySend(env.connection.scopes);
  const shown = mailShown(card, mail);
  const machine = engineMachine(env.connection);
  const words = mailWords(shown, mail, env.bot?.name ?? "The bot", mine, machine);
  // Declining sends nothing: any device that answers cards may.
  const declinable = shown === "waiting" && (mine || env.connection.canApprove);
  const decide = async (decision: ApprovalDecision) => {
    setBusy(true);
    setFailed(false);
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
    } catch {
      setFailed(true);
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
        <dl className="fields">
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
        {mail.attachments.length > 0 && (
          <ul className="mail-files" aria-label="Attached files">
            {mail.attachments.map((file, index) => (
              <li key={index}>
                <span className="mail-file-name">{file.name}</span>
                <span className="mail-file-meta">
                  {metaLine({ name: file.name, mimeType: file.type, sizeBytes: file.size })}
                </span>
              </li>
            ))}
          </ul>
        )}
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
      {failed && shown === "waiting" && (
        <p className="request-ended" role="alert">
          This didn't go through.
        </p>
      )}
    </section>
  );
}
