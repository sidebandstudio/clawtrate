// A card that can't be drawn while its bot waits for the person (#1408): in its place stands who
// asked, and another try. Any other card that fails leaves the quiet line every part of a chat does.
import { waitsForAnother } from "@clawtrate/core";
import type { ReactNode } from "react";
import { MessageBoundary, NOT_DRAWN } from "../MessageBoundary.tsx";

export function RequestBoundary({
  shows,
  asks,
  bot,
  waits,
  domId,
  elsewhere,
  children,
}: {
  /** What the card is drawn from: a failure stays only until this changes. */
  shows: unknown;
  /** What it waits for, or null when it waits for nothing. */
  asks: "approval" | "question" | null;
  bot: string;
  /** Whom it waits for (`waitsForWords`), where the engine says. */
  waits?: string | undefined;
  /** The card's own id, so what leads to it (Review, a notification) leads here. */
  domId: string;
  /** Drawn in another chat than its own. */
  elsewhere?: true;
  children: ReactNode;
}) {
  const title =
    waitsForAnother(bot, waits) ??
    (asks === "approval" ? `${bot} needs your approval` : `${bot} asked you a question`);
  const instead = (again: () => void) => (
    <section
      className="card request"
      data-kind={asks}
      data-state="pending"
      data-pending={elsewhere ? undefined : "true"}
      id={domId}
      tabIndex={-1}
      role="region"
      aria-label={title}
      data-testid="request-not-drawn"
    >
      <div role="alert">
        <h2 className="request-title">{title}</h2>
        <p className="request-foot">{NOT_DRAWN.part}</p>
      </div>
      <div className="card-actions">
        <button
          type="button"
          className="button"
          onClick={() => {
            again();
            // The button goes with this line: the focus goes to the card, never to its Allow.
            requestAnimationFrame(() =>
              document.getElementById(domId)?.focus({ preventScroll: true }),
            );
          }}
        >
          Try again
        </button>
      </div>
    </section>
  );
  return (
    <MessageBoundary shows={shows} instead={asks === null ? undefined : instead}>
      {children}
    </MessageBoundary>
  );
}
