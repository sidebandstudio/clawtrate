// Send email on an account's page: Off or Ask, never Allow. Ask lets the bot propose an email, and
// each one still waits for its own approval. The engine offers the choice to the owner on its own
// computer alone; anywhere else the row says what is recorded, and Off can still be chosen.

import type { Bot, GoogleAccount } from "@clawtrate/core";
import { createContext, useId, useRef, type ComponentProps } from "react";
import { ChevronIcon, SendIcon } from "../icons.tsx";
import { SettingsRow } from "../settings/parts.tsx";
import { NamedFor, useLandOnTab } from "./AccountPage.tsx";
import { ACCESS_WORDS, SEND_ASK_OFFERED, mayAsk, sendOf, sendWords } from "./words.ts";

/** Whether this app offers the choice. Only a check passes anything but the constant. */
export const SendAskOffered = createContext(SEND_ASK_OFFERED);

/** Send email before the app offers the choice: Ask when the engine recorded that, else Off. */
export function SendUnavailable({
  asks,
  unavailable,
}: {
  asks: boolean;
  unavailable: string | null;
}) {
  return (
    <SettingsRow
      icon={<SendIcon />}
      title={ACCESS_WORDS.send}
      line={unavailable ?? (asks ? ACCESS_WORDS.sendApproval : ACCESS_WORDS.sendLine)}
    >
      <span data-testid="access-send">{asks ? ACCESS_WORDS.ask : ACCESS_WORDS.off}</span>
    </SettingsRow>
  );
}

export function SendRow({
  account,
  bot,
  canAsk,
  unavailable,
  whyNot,
  reviewed,
  busy,
  onChoose,
}: {
  account: GoogleAccount;
  bot: Bot;
  /** The engine takes an Ask from this app. */
  canAsk: boolean;
  unavailable: string | null;
  /** The id of the page's line saying why nothing can be turned on for the bot, where one does. */
  whyNot?: string | undefined;
  /** The engine's state these choices are drawn on. */
  reviewed: number;
  busy: boolean;
  /** The choice, and the state the owner was looking at as they opened the menu. */
  onChoose: (mode: "off" | "ask", reviewed: number) => void;
}) {
  const id = useId();
  const send = sendOf(account, bot.id);
  const line = sendWords(account, bot, canAsk, whyNot === undefined);
  const chooses = send === "ask" || (whyNot === undefined && mayAsk(account, canAsk));
  return (
    <SettingsRow
      icon={<SendIcon />}
      title={
        <span id={`${id}-name`}>
          {chooses ? (
            <NamedFor words={ACCESS_WORDS.send} bot={bot} account={account} />
          ) : (
            ACCESS_WORDS.send
          )}
        </span>
      }
      line={
        <span id={`${id}-line`} className={line.renew ? "cx-renew" : undefined}>
          {unavailable ?? line.text}
        </span>
      }
    >
      {chooses ? (
        <SendMenu
          // Another bot or account is another menu: one open on the last goes, choosing nothing.
          key={`${account.id} ${bot.id}`}
          id={id}
          accountId={account.id}
          asks={send === "ask"}
          reviewed={reviewed}
          busy={busy}
          onChoose={onChoose}
        />
      ) : (
        <span data-testid="access-send" aria-describedby={whyNot}>
          {ACCESS_WORDS.off}
        </span>
      )}
    </SettingsRow>
  );
}

/** Off or Ask. Off can take the menu with it, where Ask can't be set again. */
function SendMenu({
  id,
  accountId,
  asks,
  reviewed,
  busy,
  onChoose,
}: {
  /** The row's: its name and line are the menu's. */
  id: string;
  accountId: string;
  asks: boolean;
} & Pick<ComponentProps<typeof SendRow>, "reviewed" | "busy" | "onChoose">) {
  const ref = useRef<HTMLSelectElement>(null);
  useLandOnTab(ref, accountId);
  // A menu can stay open while the engine's state moves on under it. The choice goes with what was
  // on screen as it opened, so the engine refuses one made on a bot or account changed since.
  const opened = useRef<number | null>(null);
  const open = () => {
    opened.current = reviewed;
  };
  return (
    <span className="cx-mode">
      <select
        ref={ref}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-line`}
        data-testid="access-send"
        value={asks ? "ask" : "off"}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onPointerDown={open}
        onKeyDown={open}
        onBlur={() => {
          opened.current = null;
        }}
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
  );
}
