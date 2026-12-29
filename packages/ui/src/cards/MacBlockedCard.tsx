// A bot's request waits on a Mac it couldn't start using. The card says what the engine found there,
// where to change it, and offers one more look. Nothing looks again without a press.
import type { ApprovalCard as Approval } from "@clawtrate/core";
import { useState, type FocusEvent, type RefObject } from "react";
import { availableMac, machineName } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { useCardEnv } from "./context.tsx";
import { DecideButton } from "./DecideButton.tsx";
import {
  MAC_LAST_FOUND,
  macAwayLine,
  macBlockedWords,
  type MacBlock,
} from "./mac-blocked-words.ts";
import { whoAllows } from "./model.ts";

export function MacBlockedCard({
  card,
  block,
  domId,
  section,
  track,
  resultRef,
}: {
  card: Approval;
  block: MacBlock;
  domId: string;
  section: RefObject<HTMLElement | null>;
  track: { onFocus: () => void; onBlur: (event: FocusEvent) => void };
  /** The settled card's line, which takes the focus the card had. */
  resultRef: RefObject<HTMLElement | null>;
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const here = env.connection.scopes.includes("owner");
  const may = availableMac(env.connection);
  const mac = may ?? machineName(env.connection);
  const words = macBlockedWords(block, env.bot?.name ?? "The bot", mac, here);
  if (card.status !== "pending")
    return (
      <p
        className="request-ended"
        id={domId}
        role="status"
        tabIndex={-1}
        ref={(node) => {
          resultRef.current = node;
        }}
      >
        {words.settled}
      </p>
    );
  const send = async (decision: "allow-once" | "deny") => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await env.invoke({
        type: "resolveApproval",
        key: env.taskKey,
        approvalId: card.id,
        decision,
        expiresInDays: null,
        shownDigest: null,
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  // A press leaves the buttons focusable, so the settled line can take the focus.
  const off = { disabled: !env.connected, "aria-disabled": busy || undefined };
  const checks = may !== undefined && card.you?.answer !== false;
  const declines = checks || (env.connection.canApprove && card.you?.decline === true);
  return (
    <section
      className="card request"
      data-kind="approval"
      data-state="pending"
      data-testid="approval-card"
      id={domId}
      ref={section}
      aria-labelledby={`${domId}-title`}
      {...track}
    >
      <header className="request-head">
        <h2 className="request-title mac-title" id={`${domId}-title`}>
          {words.title}
        </h2>
        <InfoTip id={`${domId}-about`} about="checking again" />
      </header>
      <InfoCard id={`${domId}-about`}>{words.about}</InfoCard>
      <p className="request-summary mac-away">
        {env.connected ? words.line : here ? MAC_LAST_FOUND : macAwayLine(mac)}
      </p>
      {!checks && (
        <p className="request-ended">
          {card.you?.answer === false
            ? whoAllows(card, mac)
            : `Only someone who can manage bots on ${mac} can check again.`}
        </p>
      )}
      {(checks || declines) && (
        <div className="request-actions" data-row={checks ? "main" : undefined}>
          {checks && (
            <DecideButton
              type="button"
              className="button"
              data-variant="primary"
              {...off}
              onClick={() => void send("allow-once")}
            >
              Check again
            </DecideButton>
          )}
          {declines && (
            <DecideButton
              type="button"
              className="button"
              {...off}
              onClick={() => void send("deny")}
            >
              Not now
            </DecideButton>
          )}
        </div>
      )}
      {failed && (
        <p className="request-ended" role="alert">
          This request couldn't go through.
        </p>
      )}
    </section>
  );
}
