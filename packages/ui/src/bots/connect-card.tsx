// Connecting, in one card (the product desk's pattern), as both a provider account and T3 Code use
// it: the mark and name at the top with one grey line and, once there is one, the state; the steps
// in order under it; a quiet row at its foot. Done, the card is its top row alone.

import type { Bot } from "@clawtrate/core";
import type { ReactNode } from "react";
import { Presence } from "../Avatar.tsx";

export function ConnectCard({
  mark,
  title,
  line,
  state,
  heading,
  focus = false,
  testId,
  foot,
  children,
}: {
  mark: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  /**
   * The state at the right end of the top row: a dot and its words; with `motion`, a change of
   * words comes in with a short fade (T3 Code's card).
   */
  state?: { tone: "ok" | "warn" | "off"; words: string; testId?: string; motion?: boolean } | null;
  /** What happened, said first to a screen reader where the row shows it as its state. */
  heading?: string;
  /** The top row takes focus when the card shows. */
  focus?: boolean;
  testId?: string;
  foot?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="b-connect-card" data-testid={testId}>
      <div
        className="b-connect-head"
        tabIndex={focus ? -1 : undefined}
        data-b-focus={focus ? "" : undefined}
      >
        {heading && <h3 className="visually-hidden">{heading}</h3>}
        {mark}
        <span className="b-connect-name">
          <span className="b-connect-title">{title}</span>
          {line}
        </span>
        {state && (
          <span className="settings-card-state" data-testid={state.testId}>
            <span className="settings-card-dot" data-tone={state.tone} aria-hidden="true" />
            {state.motion ? (
              <span key={state.words} className="t3-connect-words">
                {state.words}
              </span>
            ) : (
              <span>{state.words}</span>
            )}
          </span>
        )}
      </div>
      {children && <div className="b-connect-body">{children}</div>}
      {foot && <div className="b-connect-key">{foot}</div>}
    </div>
  );
}

/**
 * The card's waiting line: the bot's small creature at work, and words a light crosses, as in a
 * running turn. Without a bot, the waiting dot. Reduced motion holds both still.
 */
export function CardWait({ bot, children }: { bot: Bot | null; children: ReactNode }) {
  return (
    <p className="b-wait b-connect-wait" role="status">
      {bot ? (
        <Presence bot={bot} state="working" hidden />
      ) : (
        <span className="status-dot" data-status="connecting" />
      )}
      <span className="b-connect-phrase">{children}</span>
    </p>
  );
}
