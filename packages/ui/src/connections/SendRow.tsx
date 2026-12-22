// Send email on an account's page: Off or Ask, never Allow. Ask lets the bot propose an email, and
// each one still waits for its own approval. The engine offers the choice to the owner on its own
// computer alone; anywhere else the row says what is recorded, and Off can still be chosen.

import type { Bot, GoogleAccount } from "@clawtrate/core";
import { createContext, useId, useRef } from "react";
import { ChevronIcon, SendIcon } from "../icons.tsx";
import { SettingsRow } from "../settings/parts.tsx";
import { ACCESS_WORDS, SEND_ASK_OFFERED, mayAsk, sendOf, sendWords } from "./words.ts";

/** Whether this app offers the choice. Only a check passes anything but the constant. */
export const SendAskOffered = createContext(SEND_ASK_OFFERED);

/** Send email before the app offers the choice: Ask when the engine recorded that, else Off. */
export function SendUnavailable({ asks }: { asks: boolean }) {
  return (
    <SettingsRow
      icon={<SendIcon />}
      title={ACCESS_WORDS.send}
      line={asks ? ACCESS_WORDS.sendAsks : ACCESS_WORDS.sendLine}
    >
      <span data-testid="access-send">{asks ? ACCESS_WORDS.ask : ACCESS_WORDS.off}</span>
    </SettingsRow>
  );
}

export function SendRow({
  account,
  bot,
  canAsk,
  reviewed,
  busy,
  onChoose,
}: {
  account: GoogleAccount;
  bot: Bot;
  /** The engine takes an Ask from this app. */
  canAsk: boolean;
  /** The engine's state these choices are drawn on. */
  reviewed: number;
  busy: boolean;
  /** The choice, and the state the owner was looking at as they opened the menu. */
  onChoose: (mode: "off" | "ask", reviewed: number) => void;
}) {
  const id = useId();
  const send = sendOf(account, bot.id);
  const line = sendWords(account, bot, canAsk);
  // A menu can stay open while the engine's state moves on under it. The choice goes with what was
  // on screen as it opened, so the engine refuses one made on a bot or account changed since.
  const opened = useRef<number | null>(null);
  const open = () => {
    opened.current = reviewed;
  };
  const chooses = send === "ask" || mayAsk(account, canAsk);
  return (
    <SettingsRow
      icon={<SendIcon />}
      title={<span id={`${id}-name`}>{ACCESS_WORDS.send}</span>}
      line={
        <span id={`${id}-line`} className={line.renew ? "cx-renew" : undefined}>
          {line.text}
        </span>
      }
    >
      {chooses ? (
        <span className="cx-mode">
          <select
            // Another bot or account is another menu: one open on the last goes, choosing nothing.
            key={`${account.id} ${bot.id}`}
            aria-labelledby={`${id}-name`}
            aria-describedby={`${id}-line`}
            data-testid="access-send"
            value={send === "ask" ? "ask" : "off"}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onPointerDown={open}
            onKeyDown={open}
            onChange={(event) => {
              const seen = opened.current ?? reviewed;
              opened.current = null;
              if (!busy) onChoose(event.target.value === "ask" ? "ask" : "off", seen);
            }}
          >
            <option value="off">{ACCESS_WORDS.off}</option>
            <option value="ask">{ACCESS_WORDS.ask}</option>
          </select>
          <ChevronIcon />
        </span>
      ) : (
        <span data-testid="access-send">{ACCESS_WORDS.off}</span>
      )}
    </SettingsRow>
  );
}
