// An account's page in Settings › Connections: the account, then a tab for each bot and what that
// bot may do there, each ability a switch that acts as it is pressed. The account's other states
// (disconnected, waiting to confirm, needs to sign in again, an engine from before, no bots yet)
// stand in the permissions' place. And what opens over it: the accounts to switch to, "…", and
// the question before a bot's access is removed.

import type { Bot, GoogleAbility, GoogleAccount } from "@clawtrate/core";
import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Avatar } from "../Avatar.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  LockIcon,
  MoreIcon,
  PersonIcon,
  ShieldIcon,
} from "../icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "../settings/parts.tsx";
import { CalendarMark, GmailMark, GoogleMark } from "./parts.tsx";
import { SendRow, SendUnavailable } from "./SendRow.tsx";
import {
  ABILITY_ORDER,
  ABILITY_WORDS,
  ACCESS_WORDS,
  accountState,
  allowedFor,
  holds,
  renewFor,
  mayAsk,
  sendOf,
} from "./words.ts";

/** The choice of Off or Ask for sending; none while this app doesn't offer it. */
export type SendChoice = Pick<ComponentProps<typeof SendRow>, "canAsk" | "reviewed" | "onChoose">;

const ICONS: Record<GoogleAbility, ReactNode> = {
  read: <GmailMark />,
  draft: <EditIcon />,
  "calendar-read": <CalendarMark />,
};

/**
 * The keyboard, left nowhere as what held it on the page went, goes to the chosen bot's tab, or on
 * a bot's page to the account's card, or with no account to the page's title.
 */
export function landOnTab(accountId: string | null) {
  const now = document.activeElement;
  if (now !== null && now !== document.body) return;
  document
    .querySelector<HTMLElement>(
      accountId === null
        ? "#b-section-title"
        : `.cx-tabs [role="tab"][aria-selected="true"], [data-bot-account="${CSS.escape(accountId)}"]`,
    )
    ?.focus();
}

export function AccountPage({
  account,
  accounts,
  bots,
  bot,
  busy,
  answer,
  send,
  onBot,
  onToggle,
  onSwitch,
  onRemove,
}: {
  /** None while no account is listed, as on a reconnect. */
  account: GoogleAccount | undefined;
  accounts: readonly GoogleAccount[];
  bots: readonly Bot[];
  bot: Bot | undefined;
  busy: boolean;
  answer: string | null;
  send: SendChoice | null;
  onBot: (botId: string) => void;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
  onSwitch: () => void;
  onRemove: () => void;
}) {
  const id = useId();
  if (!account) return <div className="sp-page" data-testid="connections-account" />;

  const state = accountState(account);
  let permissions: ReactNode;
  if (state)
    permissions = (
      <div className="sp-group">
        {state.title === null ? (
          <p className="cx-line" data-testid="access-update">
            {state.line}
          </p>
        ) : (
          <SettingsCard testId="access-notice">
            <SettingsRow title={state.title} line={state.line} />
          </SettingsCard>
        )}
      </div>
    );
  else if (!bot)
    permissions = (
      <div className="sp-group">
        <p className="cx-line">{ACCESS_WORDS.noBots}</p>
      </div>
    );
  else {
    permissions = (
      <SettingsGroup heading={ACCESS_WORDS.permissions}>
        <BotTabs bots={bots} bot={bot} base={id} onBot={onBot} />
        <div
          className="cx-panel"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${bot.id}`}
        >
          <div className="cx-permissions">
            <SettingsCard testId="access-abilities">
              <AbilityRows
                account={account}
                bot={bot}
                busy={busy}
                send={send}
                onToggle={onToggle}
              />
            </SettingsCard>
          </div>
          <AccessEnd account={account} bot={bot} busy={busy} send={send} onRemove={onRemove} />
        </div>
      </SettingsGroup>
    );
  }

  return (
    <SettingsPage>
      <div data-testid="connections-account">
        <div className="sp-group">
          <SettingsCard>
            <SettingsRow
              icon={<PersonIcon />}
              title={<span data-testid="access-address">{account.address}</span>}
              line={ACCESS_WORDS.googleAccount}
            >
              {accounts.length > 1 ? (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  aria-haspopup="dialog"
                  aria-label={`${ACCESS_WORDS.switchAccount}, ${account.address}`}
                  onClick={onSwitch}
                >
                  {ACCESS_WORDS.switchAccount}
                </button>
              ) : null}
            </SettingsRow>
          </SettingsCard>
          {answer && (
            <p className="form-error cx-answer" role="alert" data-testid="access-answer">
              {answer}
            </p>
          )}
        </div>
        {permissions}
      </div>
    </SettingsPage>
  );
}

/** A bot's abilities on an account, one row each: the same on the account's page and the bot's. */
export function AbilityRows({
  account,
  bot,
  busy,
  send,
  onToggle,
}: {
  account: GoogleAccount;
  bot: Bot;
  busy: boolean;
  send: SendChoice | null;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
}) {
  const id = useId();
  const allowed = allowedFor(account, bot.id);
  // Allowed before the bot's setup changed: shown off, with a line, until it's turned on again.
  const renew = renewFor(account, bot.id);
  return (
    <>
      {ABILITY_ORDER.map((ability) => {
        const words = ABILITY_WORDS[ability];
        const offered = account.offered.includes(ability);
        const on = allowed.includes(ability);
        const why = ability === "draft" && `${id}-why`;
        return (
          <div className="cx-ability" key={ability}>
            <SettingsSwitchRow
              icon={ICONS[ability]}
              title={words.name}
              info={why && <InfoTip id={why} about={words.name} describes={false} />}
              line={
                !offered ? (
                  ACCESS_WORDS.notHeld
                ) : renew.includes(ability) ? (
                  <span className="cx-renew">{ACCESS_WORDS.renew(bot.name)}</span>
                ) : (
                  words.line
                )
              }
              testId={`access-${ability}`}
              on={on}
              disabled={!offered && !on}
              busy={busy}
              onToggle={() => onToggle(ability, on)}
            />
            {why && <InfoCard id={why}>{ACCESS_WORDS.whyNote}</InfoCard>}
          </div>
        );
      })}
      {send ? (
        <SendRow account={account} bot={bot} busy={busy} {...send} />
      ) : (
        <SendUnavailable asks={sendOf(account, bot.id) === "ask"} />
      )}
    </>
  );
}

/**
 * Under a bot's abilities on an account: Remove while it holds something there, else a line, and
 * who may approve an email where the bot can be set to ask.
 */
export function AccessEnd({
  account,
  bot,
  busy,
  send,
  onRemove,
}: {
  account: GoogleAccount;
  bot: Bot;
  busy: boolean;
  send: SendChoice | null;
  onRemove: () => void;
}) {
  return (
    <>
      {holds(account, bot.id) ? (
        <div className="cx-end">
          <RemoveButton
            name={ACCESS_WORDS.remove(bot.name)}
            accountId={account.id}
            busy={busy}
            onPress={onRemove}
          />
        </div>
      ) : (
        <p className="cx-line">{ACCESS_WORDS.startsOff(bot.name)}</p>
      )}
      {((send && mayAsk(account, send.canAsk)) || sendOf(account, bot.id) === "ask") && (
        <p className="cx-line cx-lock">
          <LockIcon />
          {ACCESS_WORDS.approveLine}
        </p>
      )}
    </>
  );
}

/**
 * A tab for each bot, its face and name. Many scroll sideways inside the row, the chosen one kept
 * in view; the arrow keys, Home and End choose another in the same press, and take the keyboard
 * with them.
 */
function BotTabs({
  bots,
  bot,
  base: id,
  onBot,
}: {
  bots: readonly Bot[];
  bot: Bot;
  /** The page's id: each tab's is `<base>-tab-<bot>`, and the panel's `<base>-panel`. */
  base: string;
  onBot: (botId: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = row.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !tab) return;
    const start = tab.offsetLeft;
    const end = start + tab.offsetWidth;
    if (start < list.scrollLeft) list.scrollLeft = start;
    else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth;
  }, [bot.id]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = bots.findIndex((each) => each.id === bot.id);
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % bots.length
        : event.key === "ArrowLeft"
          ? (at - 1 + bots.length) % bots.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? bots.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const to = bots[next]!;
    row.current?.querySelector<HTMLElement>(`#${CSS.escape(`${id}-tab-${to.id}`)}`)?.focus();
    onBot(to.id);
  };
  return (
    <div
      className="cx-tabs"
      role="tablist"
      aria-label={ACCESS_WORDS.bot}
      ref={row}
      onKeyDown={onKeyDown}
    >
      {bots.map((each) => (
        <button
          key={each.id}
          type="button"
          role="tab"
          id={`${id}-tab-${each.id}`}
          aria-selected={each.id === bot.id}
          aria-controls={`${id}-panel`}
          tabIndex={each.id === bot.id ? 0 : -1}
          onClick={() => onBot(each.id)}
        >
          <Avatar bot={each} className="cx-avatar" />
          <span>{each.name}</span>
        </button>
      ))}
    </div>
  );
}

/** A control that goes with what it acts on: the keyboard on it goes to the bot's tab. */
export function useLandOnTab(ref: RefObject<HTMLElement | null>, accountId: string | null) {
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && document.activeElement === button) queueMicrotask(() => landOnTab(accountId));
    };
  }, [ref, accountId]);
}

/** "…", while it holds something. */
export function MoreButton({
  buttonRef,
  accountId,
  onPress,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  accountId: string | null;
  onPress: () => void;
}) {
  useLandOnTab(buttonRef, accountId);
  return (
    <button
      ref={buttonRef}
      type="button"
      className="icon-button cx-more-button"
      aria-label={ACCESS_WORDS.more}
      aria-haspopup="dialog"
      onClick={onPress}
    >
      <MoreIcon />
    </button>
  );
}

/** Remove {bot}'s access. */
function RemoveButton({
  name,
  accountId,
  busy,
  onPress,
}: {
  name: string;
  accountId: string;
  busy: boolean;
  onPress: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLandOnTab(ref, accountId);
  return (
    <button
      ref={ref}
      type="button"
      className="link-button cx-remove"
      aria-haspopup="dialog"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
    >
      {name}
    </button>
  );
}

/** A small card over the page: its title, a Close, and what it holds. */
function Sheet({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog kind="confirm" labelledBy={`${id}-title`} onClose={onClose} testId={testId}>
      <div className="cx-sheet">
        <header className="cx-sheet-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {title}
          </h2>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label={ACCESS_WORDS.close}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        {children}
      </div>
    </Dialog>
  );
}

/** Each account, the one shown ticked; choosing one shows its page. */
function AccountChoices({
  accounts,
  shown,
  onChoose,
}: {
  accounts: readonly GoogleAccount[];
  shown: string;
  onChoose: (id: string) => void;
}) {
  return (
    <div className="cx-choices">
      {accounts.map((each) => (
        <button
          key={each.id}
          type="button"
          className="cx-choice"
          aria-current={each.id === shown || undefined}
          data-b-focus={each.id === shown ? "" : undefined}
          onClick={() => onChoose(each.id)}
        >
          <GoogleMark size={19} />
          <span className="cx-choice-words">{each.address}</span>
          {each.id === shown && <CheckIcon className="cx-check" />}
        </button>
      ))}
    </div>
  );
}

/** Switch: the Google accounts, to show another's page. */
export function AccountsDialog({
  accounts,
  shown,
  onChoose,
  onClose,
}: {
  accounts: readonly GoogleAccount[];
  shown: string;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={ACCESS_WORDS.accounts} testId="connections-accounts" onClose={onClose}>
      <AccountChoices
        accounts={accounts}
        shown={shown}
        onChoose={(id) => (id === shown ? onClose() : chooseAndLand(onChoose, id))}
      />
    </Sheet>
  );
}

/** Another account's page, with the keyboard on its title once the card that chose it has gone. */
function chooseAndLand(onChoose: (id: string) => void, id: string) {
  onChoose(id);
  requestAnimationFrame(() => document.querySelector<HTMLElement>("#b-section-title")?.focus());
}

/** "…": the account, the other accounts, and removing the shown bot's access. */
export function MoreDialog({
  account,
  accounts,
  bot,
  onChoose,
  onRemove,
  onClose,
}: {
  account: GoogleAccount;
  accounts: readonly GoogleAccount[];
  /** The bot whose access can be removed here, when it holds some. */
  bot: Bot | undefined;
  onChoose: (id: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={ACCESS_WORDS.google} testId="connections-more" onClose={onClose}>
      <div className="cx-identity">
        <GoogleMark size={25} tile />
        <span>{account.address}</span>
      </div>
      {accounts.length > 1 && (
        <>
          <h3 className="cx-sheet-group">{ACCESS_WORDS.accounts}</h3>
          <AccountChoices
            accounts={accounts}
            shown={account.id}
            onChoose={(id) => (id === account.id ? onClose() : chooseAndLand(onChoose, id))}
          />
        </>
      )}
      {bot && (
        <>
          <h3 className="cx-sheet-group">{ACCESS_WORDS.manageAccess}</h3>
          <div className="cx-choices">
            <button type="button" className="cx-choice" onClick={onRemove}>
              <ShieldIcon />
              <span className="cx-choice-words">
                <span>{ACCESS_WORDS.remove(bot.name)}</span>
                <small>{ACCESS_WORDS.removeLine}</small>
              </span>
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/** The question before a bot's access to an account is removed. */
export function RemoveConfirm({
  bot,
  address,
  busy,
  fallbackFocus,
  onRemove,
  onCancel,
}: {
  bot: string;
  address: string;
  busy: boolean;
  fallbackFocus: RefObject<HTMLElement | null>;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <Confirm
      title={ACCESS_WORDS.removeTitle(bot)}
      text={ACCESS_WORDS.removeBody(bot, address)}
      action={ACCESS_WORDS.removeAction}
      busy={busy}
      fallbackFocus={fallbackFocus}
      onAction={onRemove}
      onCancel={onCancel}
    />
  );
}

/** The question before Save drafts goes off for a bot that may ask to send: both go. */
export function DraftsOffConfirm({
  bot,
  address,
  busy,
  fallbackFocus,
  onTurnOff,
  onCancel,
}: {
  bot: string;
  address: string;
  busy: boolean;
  fallbackFocus: RefObject<HTMLElement | null>;
  onTurnOff: () => void;
  onCancel: () => void;
}) {
  return (
    <Confirm
      title={ACCESS_WORDS.draftsOffTitle}
      text={ACCESS_WORDS.draftsOffBody(bot, address)}
      action={ACCESS_WORDS.draftsOffAction}
      busy={busy}
      fallbackFocus={fallbackFocus}
      onAction={onTurnOff}
      onCancel={onCancel}
    />
  );
}
