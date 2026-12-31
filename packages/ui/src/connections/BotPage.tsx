// A bot's page in Settings › Connections: a card for each Google account with what the bot may do
// there, under them removing all of its access, and then each place in Slack or Discord where it
// answers, which opens that service's page. The switches, Send email, Remove and what each
// of the account's other states says are the account page's own.

import type { Bot, GoogleAbility, GoogleAccount, GoogleOffer } from "@clawtrate/core";
import { useId, useLayoutEffect, useRef } from "react";
import { Confirm } from "../bots/Dialog.tsx";
import { ShieldIcon } from "../icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "../settings/parts.tsx";
import {
  AbilityRows,
  AccessEnd,
  ModelLine,
  PausedLine,
  useLanding,
  type SendChoice,
} from "./AccountPage.tsx";
import { BY_WORDS, heldAccounts } from "./bot-words.ts";
import { nextStep } from "./connect-words.ts";
import { GoogleMark } from "./parts.tsx";
import { PlaceName, type ServicePlace } from "./ServiceLinks.tsx";
import { ServiceMark } from "./service-marks.tsx";
import { ACCESS_WORDS, accountState, googleOff, googleOffWords, listed } from "./words.ts";

export function BotPage({
  bot,
  accounts,
  none,
  busy,
  answerOn,
  notRemoved,
  sendFor,
  offer,
  whoElse,
  places,
  onToggle,
  onRemove,
  onRemoveAll,
  onPlace,
  onSignInAgain,
  onConnect,
}: {
  bot: Bot;
  /** None while no engine has said which there are. */
  accounts: readonly GoogleAccount[] | undefined;
  /** Why there is none, for a bot that answers nowhere either. */
  none: string;
  busy: boolean;
  /** What a change for this bot on the account last answered, when it went wrong. */
  answerOn: (account: GoogleAccount) => string | null;
  /** What Remove all left, or got no answer about, each account's in a sentence. */
  notRemoved: readonly { accountId: string; text: string }[];
  sendFor: (account: GoogleAccount) => SendChoice | null;
  offer: GoogleOffer | undefined;
  /** Who else can change the bot, over its switches; null for nobody. */
  whoElse: string | null;
  /** Where it answers in Slack or Discord. */
  places: readonly ServicePlace[];
  onToggle: (account: GoogleAccount, ability: GoogleAbility, on: boolean) => void;
  onRemove: (account: GoogleAccount) => void;
  onRemoveAll: (accounts: readonly GoogleAccount[]) => void;
  onPlace: (place: ServicePlace) => void;
  /** Opens the account's own page, where its sign-in is renewed. */
  onSignInAgain: (account: GoogleAccount) => void;
  onConnect?: (() => void) | undefined;
}) {
  const held = heldAccounts(accounts ?? [], bot.id);
  const left = notRemoved.filter((each) => held.some((account) => account.id === each.accountId));
  return (
    <SettingsPage>
      <div data-testid="connections-bot">
        {whoElse && accounts?.some((account) => accountState(account, offer) === null) && (
          <p className="cx-line cx-changers" data-testid="access-changers">
            {whoElse}
          </p>
        )}
        <PausedLine bot={bot} accounts={accounts ?? []} offer={offer} />
        {accounts?.some((account) => accountState(account, offer) === null) && (
          <ModelLine bot={bot} />
        )}
        {accounts?.map((account) => (
          <BotOnAccount
            key={account.id}
            bot={bot}
            account={account}
            busy={busy}
            answer={answerOn(account)}
            send={sendFor(account)}
            offer={offer}
            onToggle={(ability, on) => onToggle(account, ability, on)}
            onRemove={() => onRemove(account)}
            onSignInAgain={() => onSignInAgain(account)}
          />
        ))}
        {held.length > 0 && (
          <div className="sp-group cx-remove-all">
            <SettingsCard>
              <RemoveAllRow
                bot={bot}
                many={held.length > 1}
                googleOnly={places.length > 0}
                busy={busy}
                onPress={() => onRemoveAll(held)}
              />
            </SettingsCard>
            {left.map(({ accountId, text }) => (
              <p
                key={accountId}
                className="form-error cx-answer"
                role="alert"
                data-testid="remove-all-answer"
              >
                {text}
              </p>
            ))}
          </div>
        )}
        {places.length > 0 && (
          <SettingsGroup>
            <SettingsCard testId="bot-places">
              {places.map((place) => (
                <SettingsOpenRow
                  key={place.key}
                  icon={<ServiceMark service={place.service} size={20} />}
                  tile
                  title={<PlaceName service={place.service} where={place.where} />}
                  line={<span aria-hidden="true">{place.where}</span>}
                  onOpen={() => onPlace(place)}
                />
              ))}
            </SettingsCard>
          </SettingsGroup>
        )}
        {!accounts?.length && places.length === 0 && <p className="cx-line">{none}</p>}
        {onConnect && (
          <button className="button" type="button" disabled={busy} onClick={onConnect}>
            Connect Google account
          </button>
        )}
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
  onSignInAgain,
}: {
  bot: Bot;
  account: GoogleAccount;
  busy: boolean;
  answer: string | null;
  send: SendChoice | null;
  offer: GoogleOffer | undefined;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
  onRemove: () => void;
  onSignInAgain: () => void;
}) {
  const id = useId();
  const state = accountState(account, offer);
  // Its page has the way to sign in again, where this engine offers one.
  const opens = account.state === "needs-reconnect" && nextStep(account, offer)?.does === "sign-in";
  return (
    <div
      className="cx-panel cx-bot-account"
      role="group"
      aria-labelledby={`${id}-google ${id}-address`}
      tabIndex={-1}
      data-bot-account={account.id}
    >
      <SettingsCard>
        {opens ? (
          <SettingsOpenRow
            icon={<GoogleMark size={24} />}
            tile
            title={
              <>
                <span aria-hidden="true">{ACCESS_WORDS.google}</span>
                <span className="visually-hidden">
                  <span id={`${id}-google`}>{ACCESS_WORDS.google}</span>
                  {", "}
                  <span id={`${id}-address`}>{account.address}</span>
                </span>
              </>
            }
            line={<span aria-hidden="true">{account.address}</span>}
            off={busy}
            onOpen={onSignInAgain}
          />
        ) : (
          <SettingsRow
            icon={<GoogleMark size={24} />}
            tile
            title={<span id={`${id}-google`}>{ACCESS_WORDS.google}</span>}
            line={<span id={`${id}-address`}>{account.address}</span>}
          />
        )}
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
  googleOnly,
  busy,
  onPress,
}: {
  bot: Bot;
  many: boolean;
  googleOnly: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const land = useLanding();
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && document.activeElement === button) queueMicrotask(() => land(null));
    };
  }, [land]);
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
          {BY_WORDS.removeAll(bot.name, googleOnly)}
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
  googleOnly,
  accounts,
  busy,
  onRemove,
  onCancel,
}: {
  bot: string;
  googleOnly: boolean;
  accounts: readonly GoogleAccount[];
  busy: boolean;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <Confirm
      title={`${BY_WORDS.removeAll(bot, googleOnly)}?`}
      text={ACCESS_WORDS.removeBody(bot, listed(accounts.map((each) => each.address)))}
      action={ACCESS_WORDS.removeAction}
      busy={busy}
      onAction={onRemove}
      onCancel={onCancel}
    />
  );
}
