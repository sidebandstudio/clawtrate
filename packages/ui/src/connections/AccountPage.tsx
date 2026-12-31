// An account's page in Settings › Connections: the account, then a tab for each bot and what that
// bot may do there, each ability a switch that acts as it is pressed. The account's other states
// (disconnected, waiting to confirm, needs to sign in again, an engine from before, no bots yet)
// stand in the permissions' place. And what opens over it: the accounts to switch to, "…", and
// the question before a bot's access is removed.

import type { Bot, GoogleAbility, GoogleAccount, GoogleGroup, GoogleOffer } from "@clawtrate/core";
import {
  useCallback,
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
import { useBridge } from "../bridge.tsx";
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  LockIcon,
  MoreIcon,
  PersonIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  UnlinkIcon,
} from "../icons.tsx";
import {
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "../settings/parts.tsx";
import { AddPermissionRow, SaidLine, StepButton, type Said } from "./connect-parts.tsx";
import {
  CONNECT_WORDS,
  GROUP_OF,
  groupToAdd,
  nextStep,
  shownGroups,
  unavailableHere,
} from "./connect-words.ts";
import { CalendarMark, GmailMark, GoogleMark } from "./parts.tsx";
import { SendRow, SendUnavailable } from "./SendRow.tsx";
import {
  ABILITY_ORDER,
  ABILITY_WORDS,
  abilityLine,
  ACCESS_WORDS,
  accountState,
  allowedFor,
  canSend,
  googleOff,
  googleOffWords,
  holds,
  isPaused,
  renewFor,
  renewLine,
  sendOf,
} from "./words.ts";

/** The choice of Off or Ask for sending; none while this app doesn't offer it. */
export type SendChoice = Pick<ComponentProps<typeof SendRow>, "canAsk" | "reviewed" | "onChoose">;

export const ICONS: Record<GoogleAbility, ReactNode> = {
  read: <GmailMark />,
  draft: <EditIcon />,
  "calendar-read": <CalendarMark />,
};

/**
 * The keyboard, left nowhere as what held it on the page went, goes to the chosen bot's tab, with
 * none chosen to the first, or on a bot's page to the account's card. With no account, or neither
 * there, to the page's title.
 */
function landOnTab(accountId: string | null) {
  const now = document.activeElement;
  if (now !== null && now !== document.body) return;
  const place =
    accountId === null
      ? null
      : document.querySelector<HTMLElement>(
          `.cx-tabs [role="tab"][tabindex="0"], [data-bot-account="${CSS.escape(accountId)}"]`,
        );
  (place ?? document.querySelector<HTMLElement>("#b-section-title"))?.focus();
}

/** `landOnTab`, except when the engine went and took what held the keyboard: that moves nothing. */
export function useLanding(): (accountId: string | null) => void {
  const bridge = useBridge();
  return useCallback(
    (accountId) => {
      if (bridge.getState().connections) landOnTab(accountId);
    },
    [bridge],
  );
}

export function AccountPage({
  account,
  none,
  accounts,
  bots,
  bot,
  busy,
  answer,
  said,
  send,
  offer,
  whoElse,
  onBot,
  onToggle,
  onSwitch,
  onRemove,
  onSignIn,
  onAdd,
  onDisconnect,
}: {
  /** None while no account is listed, as on a reconnect. */
  account: GoogleAccount | undefined;
  /** Why there is none, said in the page's place. */
  none: string;
  accounts: readonly GoogleAccount[];
  bots: readonly Bot[];
  /** None while there is no bot, or once the one chosen is gone. */
  bot: Bot | undefined;
  busy: boolean;
  answer: string | null;
  said: Said | null;
  send: SendChoice | null;
  /** What the engine offers its owner here for Google; undefined for anything less. */
  offer: GoogleOffer | undefined;
  /** Who else can change the bot, over its switches; null for nobody. */
  whoElse: string | null;
  onBot: (botId: string) => void;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
  onSwitch: () => void;
  onRemove: () => void;
  onSignIn: () => void;
  onAdd: (group: GoogleGroup) => void;
  onDisconnect: () => void;
}) {
  const id = useId();
  if (!account)
    return (
      <SettingsPage>
        <p className="cx-none" data-testid="connections-account">
          {none}
        </p>
      </SettingsPage>
    );

  const state = accountState(account, offer);
  const step = nextStep(account, offer);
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
            <SettingsRow title={state.title} line={state.line}>
              {step && (
                <StepButton
                  word={step.word}
                  primary={step.does === "sign-in"}
                  busy={busy}
                  onPress={step.does === "sign-in" ? onSignIn : onDisconnect}
                />
              )}
            </SettingsRow>
          </SettingsCard>
        )}
      </div>
    );
  else if (bots.length === 0)
    permissions = (
      <div className="sp-group">
        <p className="cx-line">{ACCESS_WORDS.noBots}</p>
      </div>
    );
  else if (!bot)
    permissions = (
      <SettingsGroup heading={ACCESS_WORDS.permissions}>
        <BotTabs bots={bots} bot={undefined} base={id} accountId={account.id} onBot={onBot} />
        <div
          className="cx-panel"
          role="tabpanel"
          id={`${id}-panel`}
          aria-label={ACCESS_WORDS.permissions}
        >
          <p className="cx-line" data-testid="access-bot-gone">
            {ACCESS_WORDS.botGone}
          </p>
        </div>
      </SettingsGroup>
    );
  else {
    permissions = (
      <SettingsGroup heading={ACCESS_WORDS.permissions}>
        <BotTabs bots={bots} bot={bot} base={id} accountId={account.id} onBot={onBot} />
        <BotPanel base={id} bot={bot} accountId={account.id}>
          {whoElse && (
            <p className="cx-line cx-changers" data-testid="access-changers">
              {whoElse}
            </p>
          )}
          <PausedLine bot={bot} accounts={[account]} offer={offer} />
          <ModelLine bot={bot} />
          <div className="cx-permissions">
            <SettingsCard testId="access-abilities">
              <AbilityRows
                account={account}
                bot={bot}
                busy={busy}
                send={send}
                offer={offer}
                onAdd={onAdd}
                onToggle={onToggle}
              />
            </SettingsCard>
          </div>
          <AccessEnd
            account={account}
            bot={bot}
            busy={busy}
            send={send}
            offer={offer}
            onRemove={onRemove}
          />
        </BotPanel>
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
          {said && <SaidLine said={said} />}
          {!state && googleOff(account, offer) && (
            <p className="cx-line" data-testid="access-off">
              {googleOffWords}
            </p>
          )}
        </div>
        {permissions}
      </div>
    </SettingsPage>
  );
}

/** A control's words, and in its name also whose it is and where: each account has one like it. */
export const NamedFor = ({
  words,
  bot,
  account,
}: {
  words: string;
  bot: Pick<Bot, "name">;
  account: Pick<GoogleAccount, "address">;
}) => (
  <>
    <span aria-hidden="true">{words}</span>
    <span className="visually-hidden">{`${words}, ${bot.name}, ${account.address}`}</span>
  </>
);

const MODEL_LINE = "cx-model-line";

/** Why none of a bot's access can be turned on: once on a page, over its switches, which name it. */
export const ModelLine = ({ bot }: { bot: Bot }) =>
  bot.google?.access === undefined ? null : (
    <p className="cx-line cx-changers" id={MODEL_LINE} data-testid="access-model">
      {bot.google.access}
    </p>
  );

const PAUSED_LINE = "cx-paused-line";

/** Why nothing the bot has on these accounts works now: once on a page, over the switches that name it. */
export const PausedLine = ({
  bot,
  accounts,
  offer,
}: {
  bot: Bot;
  accounts: readonly GoogleAccount[];
  offer: GoogleOffer | undefined;
}) =>
  accounts.some(
    (account) =>
      accountState(account, offer) === null &&
      !googleOff(account, offer) &&
      isPaused(account, bot.id),
  ) ? (
    <p className="cx-line cx-changers cx-paused" id={PAUSED_LINE} data-testid="access-paused">
      {ACCESS_WORDS.pausedLine(bot.name)}
    </p>
  ) : null;

/** A bot's abilities on an account, one row each: the same on the account's page and the bot's. */
export function AbilityRows({
  account,
  bot,
  busy,
  send,
  offer,
  onAdd,
  onToggle,
}: {
  account: GoogleAccount;
  bot: Bot;
  busy: boolean;
  send: SendChoice | null;
  offer: GoogleOffer | undefined;
  /** On the account's own page: a permission its sign-in doesn't hold can be added there. */
  onAdd?: (group: GoogleGroup) => void;
  onToggle: (ability: GoogleAbility, on: boolean) => void;
}) {
  const id = useId();
  const allowed = allowedFor(account, bot.id);
  // Allowed before the bot's setup changed: shown off, with a line, until it's turned on again.
  const renew = renewFor(account, bot.id);
  // Then nothing can be turned on, and what is on can still go off.
  // The same on a model that may not use an account, which the page says once (`ModelLine`).
  const onModel = bot.google?.access === undefined;
  const off = googleOff(account, offer) || !onModel;
  const paused = !googleOff(account, offer) && isPaused(account, bot.id);
  const pageLines = [onModel ? null : MODEL_LINE, paused ? PAUSED_LINE : null]
    .filter(Boolean)
    .join(" ");
  const shown = shownGroups(account, offer);
  const asks = sendOf(account, bot.id) === "ask";
  const mailOff = unavailableHere(offer, "mail");
  const sends = !mailOff && canSend(account, bot, send?.canAsk === true);
  return (
    <>
      {ABILITY_ORDER.map((ability) => {
        const words = ABILITY_WORDS[ability];
        const offered = account.offered.includes(ability);
        const unavailable = unavailableHere(offer, GROUP_OF[ability]);
        const on = allowed.includes(ability);
        // What is on can always go off.
        if (!on && !shown.includes(GROUP_OF[ability])) return null;
        const why = ability === "draft" && `${id}-why`;
        const info = why && <InfoTip id={why} about={words.name} describes={false} />;
        const add = onAdd && groupToAdd(account, ability, offer);
        return (
          <div className="cx-ability" key={ability}>
            {add ? (
              <AddPermissionRow
                name={words.name}
                icon={ICONS[ability]}
                info={info}
                line={ACCESS_WORDS.notHeld}
                testId={`access-${ability}`}
                busy={busy}
                onAdd={() => onAdd(add)}
              />
            ) : (
              <SettingsSwitchRow
                icon={ICONS[ability]}
                title={<NamedFor words={words.name} bot={bot} account={account} />}
                info={info}
                line={
                  unavailable ? (
                    unavailable
                  ) : !offered ? (
                    ACCESS_WORDS.notHeld
                  ) : !off && renew.includes(ability) ? (
                    <span className="cx-renew">{renewLine(account, bot, ability)}</span>
                  ) : (
                    abilityLine(account, ability)
                  )
                }
                testId={`access-${ability}`}
                on={on}
                disabled={!on && (!offered || off || !!unavailable)}
                describedBy={pageLines || undefined}
                busy={busy}
                onToggle={() => onToggle(ability, on)}
              />
            )}
            {why && (
              <InfoCard id={why}>
                {sends ? `${ACCESS_WORDS.whyNote} ${ACCESS_WORDS.whySends}` : ACCESS_WORDS.whyNote}
              </InfoCard>
            )}
          </div>
        );
      })}
      {!asks && !shown.includes("mail") ? null : send ? (
        <SendRow
          account={account}
          bot={bot}
          busy={busy}
          {...send}
          unavailable={mailOff}
          whyNot={onModel ? undefined : MODEL_LINE}
        />
      ) : (
        <SendUnavailable asks={asks} unavailable={mailOff} />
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
  offer,
  onRemove,
}: {
  account: GoogleAccount;
  bot: Bot;
  busy: boolean;
  send: SendChoice | null;
  offer: GoogleOffer | undefined;
  onRemove: () => void;
}) {
  return (
    <>
      {holds(account, bot.id) ? (
        <div className="cx-end">
          <RemoveButton
            name={ACCESS_WORDS.remove(bot.name)}
            account={account}
            busy={busy}
            onPress={onRemove}
          />
        </div>
      ) : (
        !googleOff(account, offer) &&
        bot.google?.access === undefined && (
          <p className="cx-line">{ACCESS_WORDS.startsOff(bot.name)}</p>
        )
      )}
      {!unavailableHere(offer, "mail") && canSend(account, bot, send?.canAsk === true) && (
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
 * with them. With none chosen the keyboard comes in on the first.
 */
function BotTabs({
  bots,
  bot,
  base: id,
  accountId,
  onBot,
}: {
  bots: readonly Bot[];
  bot: Bot | undefined;
  /** The page's id: each tab's is `<base>-tab-<bot>`, and the panel's `<base>-panel`. */
  base: string;
  accountId: string;
  onBot: (botId: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const at = Math.max(
    0,
    bots.findIndex((each) => each.id === bot?.id),
  );
  useLayoutEffect(() => {
    const list = row.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !tab) return;
    const start = tab.offsetLeft;
    const end = start + tab.offsetWidth;
    if (start < list.scrollLeft) list.scrollLeft = start;
    else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth;
  }, [bot?.id]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // From the tab with the keyboard: with none chosen, it can be any of them.
    const { id: held } = event.target as HTMLElement;
    const from = bots.findIndex((each) => `${id}-tab-${each.id}` === held);
    const next =
      event.key === "ArrowRight"
        ? (from + 1) % bots.length
        : event.key === "ArrowLeft"
          ? (from - 1 + bots.length) % bots.length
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
      {bots.map((each, index) => (
        <BotTab
          key={each.id}
          bot={each}
          base={id}
          accountId={accountId}
          selected={each.id === bot?.id}
          tabIndex={index === at ? 0 : -1}
          onClick={() => onBot(each.id)}
        />
      ))}
    </div>
  );
}

function BotTab({
  bot,
  base,
  accountId,
  selected,
  ...rest
}: {
  bot: Bot;
  base: string;
  accountId: string;
  selected: boolean;
} & Pick<ComponentProps<"button">, "tabIndex" | "onClick">) {
  const ref = useRef<HTMLButtonElement>(null);
  useLandOnTab(ref, accountId);
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      id={`${base}-tab-${bot.id}`}
      aria-selected={selected}
      aria-controls={`${base}-panel`}
      {...rest}
    >
      <Avatar bot={bot} className="cx-avatar" />
      <span title={bot.name}>{bot.name}</span>
    </button>
  );
}

/** What the chosen bot may do there, which goes with it. */
function BotPanel({
  base,
  bot,
  accountId,
  children,
}: {
  base: string;
  bot: Bot;
  accountId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLandOnTab(ref, accountId);
  return (
    <div
      ref={ref}
      className="cx-panel"
      role="tabpanel"
      id={`${base}-panel`}
      aria-labelledby={`${base}-tab-${bot.id}`}
    >
      {children}
    </div>
  );
}

/** What goes with what it acts on, a control or a group: the keyboard there goes to the bot's tab. */
export function useLandOnTab(ref: RefObject<HTMLElement | null>, accountId: string | null) {
  const land = useLanding();
  useLayoutEffect(() => {
    const held = ref.current;
    return () => {
      if (held?.contains(document.activeElement)) queueMicrotask(() => land(accountId));
    };
  }, [ref, accountId, land]);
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
  account,
  busy,
  onPress,
}: {
  name: string;
  account: GoogleAccount;
  busy: boolean;
  onPress: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLandOnTab(ref, account.id);
  return (
    <button
      ref={ref}
      type="button"
      className="link-button cx-remove"
      aria-label={`${name}, ${account.address}`}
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
export function Sheet({
  title,
  testId,
  fallbackFocus,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  fallbackFocus?: RefObject<HTMLElement | null> | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog
      kind="confirm"
      labelledBy={`${id}-title`}
      fallbackFocus={fallbackFocus}
      onClose={onClose}
      testId={testId}
    >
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
  onAdd,
}: {
  accounts: readonly GoogleAccount[];
  shown: string;
  onChoose: (id: string) => void;
  /** Connects another; none where no account can be connected. */
  onAdd?: (() => void) | undefined;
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
      {onAdd && (
        <button type="button" className="cx-choice" onClick={onAdd}>
          <PlusIcon />
          <span className="cx-choice-words">{CONNECT_WORDS.addAnother}</span>
        </button>
      )}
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

/**
 * "…": the account and where its sign-in is kept, the other accounts and another to add, and what
 * can be done with this one: remove the shown bot's access, sign in again, disconnect.
 */
export function MoreDialog({
  account,
  accounts,
  bot,
  keptIn,
  onChoose,
  onRemove,
  onAdd,
  onSignIn,
  onDisconnect,
  onClose,
}: {
  account: GoogleAccount;
  accounts: readonly GoogleAccount[];
  /** The bot whose access can be removed here, when it holds some. */
  bot: Bot | undefined;
  /** The computer whose keychain keeps its sign-in; none where that isn't known. */
  keptIn: string | null;
  onChoose: (id: string) => void;
  onRemove: () => void;
  /** Each only where the engine offers it for this account. */
  onAdd: (() => void) | undefined;
  onSignIn: (() => void) | undefined;
  onDisconnect: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Sheet title={ACCESS_WORDS.google} testId="connections-more" onClose={onClose}>
      <div className="cx-identity">
        <GoogleMark size={25} tile />
        <span className="cx-choice-words">
          <span>{account.address}</span>
          {keptIn && <small>{CONNECT_WORDS.keptIn(keptIn)}</small>}
        </span>
      </div>
      {(accounts.length > 1 || onAdd) && (
        <>
          <h3 className="cx-sheet-group">{ACCESS_WORDS.accounts}</h3>
          <AccountChoices
            accounts={accounts}
            shown={account.id}
            onChoose={(id) => (id === account.id ? onClose() : chooseAndLand(onChoose, id))}
            onAdd={onAdd}
          />
        </>
      )}
      {(bot || onSignIn || onDisconnect) && (
        <>
          <h3 className="cx-sheet-group">{ACCESS_WORDS.manageAccess}</h3>
          <div className="cx-choices">
            {bot && (
              <button type="button" className="cx-choice" onClick={onRemove}>
                <ShieldIcon />
                <span className="cx-choice-words">
                  <span>{ACCESS_WORDS.remove(bot.name)}</span>
                  <small>{ACCESS_WORDS.removeLine}</small>
                </span>
              </button>
            )}
            {onSignIn && (
              <button type="button" className="cx-choice" onClick={onSignIn}>
                <RefreshIcon />
                <span className="cx-choice-words">{CONNECT_WORDS.signIn}</span>
              </button>
            )}
            {onDisconnect && (
              <button type="button" className="cx-choice" onClick={onDisconnect}>
                <UnlinkIcon />
                <span className="cx-choice-words">
                  <span className="cx-danger">{CONNECT_WORDS.disconnect}</span>
                  <small>{CONNECT_WORDS.disconnectLine}</small>
                </span>
              </button>
            )}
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
