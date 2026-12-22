// A bot's page in Settings › Connections: a card for each Google account with what the bot may do
// there, and under them removing all of its access. The switches, Send email, Remove and what each
// of the account's other states says are the account page's own.

import type { Bot, GoogleAbility, GoogleAccount, GoogleOffer } from "@clawtrate/core";
import { useId, useLayoutEffect, useRef } from "react";
import { Confirm } from "../bots/Dialog.tsx";
import { ShieldIcon } from "../icons.tsx";
import { SettingsCard, SettingsPage, SettingsRow } from "../settings/parts.tsx";
import { AbilityRows, AccessEnd, landOnTab, type SendChoice } from "./AccountPage.tsx";
import { BY_WORDS, heldAccounts } from "./bot-words.ts";
import { GoogleMark } from "./parts.tsx";
import { ACCESS_WORDS, accountState, googleOff, googleOffWords, listed } from "./words.ts";

export function BotPage({
  bot,
  accounts,
  busy,
  answerOn,
  sendFor,
  offer,
  onToggle,
  onRemove,
  onRemoveAll,
}: {
  bot: Bot;
  /** None while no engine has said which there are. */
  accounts: readonly GoogleAccount[] | undefined;
  busy: boolean;
  /**
   * What a change for this bot on the account last answered, when it went wrong: said on the
   * account's card, or under all of its removals when it was one of them.
   */
  answerOn: (account: GoogleAccount) => { text: string; ofAll?: boolean } | null;
  sendFor: (account: GoogleAccount) => SendChoice | null;
  offer: GoogleOffer | undefined;
  onToggle: (account: GoogleAccount, ability: GoogleAbility, on: boolean) => void;
  onRemove: (account: GoogleAccount) => void;
  onRemoveAll: (accounts: readonly GoogleAccount[]) => void;
}) {
  const held = heldAccounts(accounts ?? [], bot.id);
  const left = held.flatMap((account) => {
    const answer = answerOn(account);
    return answer?.ofAll ? [{ id: account.id, text: answer.text }] : [];
  });
  return (
    <SettingsPage>
      <div data-testid="connections-bot">
        {accounts?.map((account) => {
          const answer = answerOn(account);
          return (
            <BotOnAccount
              key={account.id}
              bot={bot}
              account={account}
              busy={busy}
              answer={answer && !answer.ofAll ? answer.text : null}
              send={sendFor(account)}
              offer={offer}
              onToggle={(ability, on) => onToggle(account, ability, on)}
              onRemove={() => onRemove(account)}
            />
          );
        })}
        {held.length > 0 && (
          <div className="sp-group cx-remove-all">
            <SettingsCard>
              <RemoveAllRow
                bot={bot}
                many={held.length > 1}
                busy={busy}
                onPress={() => onRemoveAll(held)}
              />
            </SettingsCard>
            {left.map(({ id, text }) => (
              <p
                key={id}
                className="form-error cx-answer"
                role="alert"
                data-testid="remove-all-answer"
              >
                {text}
              </p>
            ))}
          </div>
        )}
        {accounts?.length === 0 && <p className="cx-line">{BY_WORDS.noAccounts}</p>}
      </div>
    </SettingsPage>
  );
}

/** One account's card for the bot: a group named by the account, which the keyboard can land on. */
function BotOnAccount({
  bot,
  account,
  busy,
  answer,
  send,
  offer,
  onToggle,
  onRemove,
}: {
  bot: Bot;
  account: GoogleAccount;
  busy: boolean;
  answer: string | null;
  send: SendChoice | null;
  offer: GoogleOffer | undefined;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const state = accountState(account, offer);
  return (
    <div
      className="cx-panel cx-bot-account"
      role="group"
      aria-labelledby={`${id}-google ${id}-address`}
      tabIndex={-1}
      data-bot-account={account.id}
    >
      <SettingsCard>
        <SettingsRow
          icon={<GoogleMark size={24} />}
          tile
          title={<span id={`${id}-google`}>{ACCESS_WORDS.google}</span>}
          line={<span id={`${id}-address`}>{account.address}</span>}
        />
        {state === null ? (
          <div className="cx-permissions cx-bot-rows">
            <AbilityRows
              account={account}
              bot={bot}
              busy={busy}
              send={send}
              offer={offer}
              onToggle={onToggle}
            />
          </div>
        ) : (
          state.title !== null && (
            <SettingsRow testId="access-notice" title={state.title} line={state.line} />
          )
        )}
      </SettingsCard>
      {answer && (
        <p className="form-error cx-answer" role="alert" data-testid="access-answer">
          {answer}
        </p>
      )}
      {state === null && googleOff(account, offer) && (
        <p className="cx-line" data-testid="access-off">
          {googleOffWords}
        </p>
      )}
      {state === null ? (
        <AccessEnd
          account={account}
          bot={bot}
          busy={busy}
          send={send}
          offer={offer}
          onRemove={onRemove}
        />
      ) : (
        state.title === null && (
          <p className="cx-line" data-testid="access-update">
            {state.line}
          </p>
        )
      )}
    </div>
  );
}

/** Remove all of the bot's access. Gone with what it removed: the keyboard goes to the title. */
function RemoveAllRow({
  bot,
  many,
  busy,
  onPress,
}: {
  bot: Bot;
  many: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && document.activeElement === button) queueMicrotask(() => landOnTab(null));
    };
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      className="sp-row"
      aria-haspopup="dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-line`}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
    >
      <span className="sp-icon" aria-hidden="true">
        <ShieldIcon />
      </span>
      <span className="sp-words">
        <span className="sp-title" id={`${id}-title`}>
          {BY_WORDS.removeAll(bot.name)}
        </span>
        <span className="sp-line" id={`${id}-line`}>
          {many ? BY_WORDS.removeAllLine : ACCESS_WORDS.removeLine}
        </span>
      </span>
    </button>
  );
}

/** The question before all of a bot's access is removed: it names each account. */
export function RemoveAllConfirm({
  bot,
  accounts,
  busy,
  onRemove,
  onCancel,
}: {
  bot: string;
  accounts: readonly GoogleAccount[];
  busy: boolean;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <Confirm
      title={BY_WORDS.removeAllTitle(bot)}
      text={ACCESS_WORDS.removeBody(bot, listed(accounts.map((each) => each.address)))}
      action={ACCESS_WORDS.removeAction}
      busy={busy}
      onAction={onRemove}
      onCancel={onCancel}
    />
  );
}
