// A draft a bot asks to save in Gmail (`save_gmail_draft`), while it waits: the whole draft, in the
// letter of the card of an email to send, and what a yes does with it. The engine saves exactly the
// draft the card holds, and sends nothing. Who may answer is any approval's; once answered, it is
// drawn as any answered approval, with the letter inside.

import type { ApprovalCard as Approval, ApprovalDecision, ApprovalDraft } from "@clawtrate/core";
import { useState, type FocusEvent, type KeyboardEvent, type RefObject } from "react";
import { askedByRule } from "../bots/rule-words.ts";
import { allowedOn, machineName } from "../format.ts";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import { draftWords, mailRows, pressFailed } from "./mail-words.ts";
import { MailLetter } from "./MailLetter.tsx";
import { accountsLine, sendableDecisions, whoAllows } from "./model.ts";
import { cardStands } from "./still.ts";

export function DraftLetter({ draft }: { draft: ApprovalDraft }) {
  return (
    <MailLetter
      label="The draft"
      rows={mailRows(draft)}
      subject={draft.subject}
      body={draft.body}
    />
  );
}

export function SaveDraftCardView({
  card,
  draft,
  domId,
  section,
  track,
}: {
  card: Approval;
  draft: ApprovalDraft;
  domId: string;
  section: RefObject<HTMLElement | null>;
  /** Whether focus is in the card, for the card around it, whose answered line then takes it. */
  track: { onFocus: () => void; onBlur: (event: FocusEvent) => void };
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const bot = env.bot?.name ?? "The bot";
  const words = draftWords(draft.from, bot);
  const ends = accountsLine(card, bot);
  const { connection, connected } = env;
  // With a team, the engine says what it takes from this device.
  const { answer = true, decline = true } = card.you ?? {};
  const offered = sendableDecisions(card, false, connection);
  // Offline the buttons stay, turned off, as on any approval.
  const readOnly = connected && !connection.canApprove;
  const saves = !readOnly && answer && offered.has("allow-once");
  const declines = !readOnly && decline;
  const decide = async (decision: ApprovalDecision) => {
    if (busy || !connected || !connection.canApprove) return;
    setBusy(true);
    setFailed(null);
    try {
      await env.invoke({
        type: "resolveApproval",
        key: env.taskKey,
        approvalId: card.id,
        decision,
        expiresInDays: null,
        shownDigest: null,
      });
    } catch (error) {
      setFailed(pressFailed(error));
    } finally {
      setBusy(false);
    }
  };
  // ⌘↵ inside the card is its yes, as on any approval. Don't save has no shortcut.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    // A held key saves nothing (#5578).
    if (saves && !event.repeat && cardStands(event.currentTarget)) void decide("allow-once");
  };
  // A press leaves the buttons focusable: turning one off drops the focus it has, and the answered
  // card's line then has none to take.
  const off = { disabled: !connected, "aria-disabled": busy || undefined };
  return (
    <section
      ref={section}
      className="card request"
      data-kind="approval"
      data-state="pending"
      data-pending="true"
      data-testid="save-draft-card"
      id={domId}
      tabIndex={-1}
      aria-labelledby={`${domId}-title`}
      onKeyDown={onKeyDown}
      {...track}
    >
      <header className="request-head">
        <h2 className="request-title" id={`${domId}-title`}>
          {words.title}
        </h2>
      </header>
      <p className="request-summary mail-line">{words.line}</p>
      {card.ruleAsked && <p className="request-reason">{askedByRule(bot)}</p>}
      <DraftLetter draft={draft} />
      {readOnly ? (
        <p className="request-ended">
          You can read this request but not answer it from this device.
        </p>
      ) : (
        !answer && (
          <p className="request-ended">
            {whoAllows(
              card,
              allowedOn(connection) ?? machineName(connection),
              connection.noDeviceMark,
            )}
          </p>
        )
      )}
      {ends && <p className="request-foot">{ends}</p>}
      {(saves || declines) && (
        <div className="request-actions">
          {saves && (
            <DecideButton
              type="button"
              className="button"
              data-variant="primary"
              {...off}
              onClick={() => void decide("allow-once")}
            >
              Save draft
            </DecideButton>
          )}
          {declines && (
            <DecideButton
              type="button"
              className="button"
              {...off}
              onClick={() => void decide("deny")}
            >
              Don't save
            </DecideButton>
          )}
        </div>
      )}
      {/* A press whose answer was lost may still have been taken: the record's state says so. */}
      {failed !== null && (
        <p className="request-ended" role="alert">
          {failed}
        </p>
      )}
    </section>
  );
}
