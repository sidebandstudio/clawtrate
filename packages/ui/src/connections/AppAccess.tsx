// Settings › App access, the engine's owner alone: for each Google account, every bot and what it
// may do there, read Gmail, save drafts and read the calendar, each Off or Allow and all off at
// first. An account whose identity isn't confirmed offers nothing. Turning access off, for one
// ability or all of a bot's, and disconnecting the account each ask first, naming who loses
// access, from the state as it is now. Today's tab lists the account's attempts, allowed and
// refused, without anything a bot read or wrote.

import type {
  Bot,
  GoogleAbility,
  GoogleAccount,
  GoogleActivity,
  HelloStamp,
} from "@clawtrate/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { clockTime } from "../format.ts";
import { CalendarIcon, EditIcon, LinkIcon, MailIcon, SendIcon } from "../icons.tsx";
import type { SectionView } from "../bots/AccountsSection.tsx";
import {
  ABILITY_ORDER,
  ABILITY_WORDS,
  ACCESS_WORDS,
  accountLine,
  allowedFor,
  holdsAny,
  renewFor,
  botLine,
  disconnectWords,
  outcomeWord,
  removeWords,
  startOfDay,
  todays,
  todayTab,
  turnOffWords,
} from "./words.ts";
import "./app-access.css";
import { useMinuteClock } from "../cards/context.tsx";

const ICONS: Record<GoogleAbility, ReactNode> = {
  read: <MailIcon />,
  draft: <EditIcon />,
  "calendar-read": <CalendarIcon />,
};

/** A question open, with the account and bot it was asked about: it acts on those alone. */
type Asking =
  | { kind: "off"; ability: GoogleAbility; accountId: string; botId: string }
  | { kind: "remove"; accountId: string; botId: string }
  | { kind: "disconnect"; accountId: string };
/** Where an action was asked, and so where what it answered shows: an account, or a bot there. */
type Scope = { accountId: string; botId?: string };
type Activity =
  | { status: "reading" }
  | { status: "failed" }
  | { status: "read"; rows: GoogleActivity[]; at: number };

/** The accounts Settings shows: only to the owner, and only once there is one. */
export const shownAccounts = (accounts: readonly GoogleAccount[] | undefined) =>
  accounts && accounts.length > 0 ? accounts : null;

export function useAppAccessSection({
  bots,
  back,
  announce,
  shown,
}: {
  bots: readonly Bot[];
  back: ReactNode;
  announce: (text: string) => void;
  shown: boolean;
}): SectionView {
  const bridge = useBridge();
  const state = useClawtrateState();
  const accounts = state.connections?.accounts ?? [];
  const reviewed = state.connections?.reviewed ?? 0;
  const { gatewayId, target, hello } = state.connection;
  const stamp: HelloStamp = { gatewayId, target, hello };
  const id = useId();

  const [accountId, setAccountId] = useState<string | null>(null);
  const account =
    accounts.find((each) => each.id === accountId) ??
    accounts.find((each) => each.state === "connected" && each.confirmed) ??
    accounts[0];
  // The account shown stays shown: disconnecting it never moves the section to another.
  if (account && accountId === null) setAccountId(account.id);
  const [botId, setBotId] = useState<string | null>(null);
  const bot = bots.find((each) => each.id === botId) ?? bots[0];
  const [tab, setTab] = useState<"access" | "today">("access");
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  // What each account's last write answered when it went wrong, by account, and the bot it was
  // for: drawn once, in that account's card, in Access and Today alike, while that bot is shown.
  // It goes only when a new write for that account is sent, or the account leaves the list;
  // opening or cancelling a question never clears it.
  const [answers, setAnswers] = useState<
    Readonly<Record<string, { botId?: string | undefined; text: string }>>
  >({});
  const [why, setWhy] = useState(false);
  const [activity, setActivity] = useState<{ of: string; read: Activity } | null>(null);
  const [reads, setReads] = useState(0);
  const askRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const botPicker = useRef<HTMLSelectElement>(null);
  const accountPicker = useRef<HTMLSelectElement>(null);
  // A picker with the keyboard can go with what it picks: the account (a new connection's accounts
  // start empty until its first shell), or the bot row. The keyboard is then nowhere, and it goes
  // to the section's heading.
  const pickerHeld = useRef(false);
  const holdPicker = {
    onFocus: () => {
      pickerHeld.current = true;
    },
    onBlur: (event: { currentTarget: HTMLElement }) => {
      if (event.currentTarget.isConnected) pickerHeld.current = false;
    },
  };
  useLayoutEffect(() => {
    if (!pickerHeld.current || !shown) return;
    const now = document.activeElement;
    if (now !== null && now !== document.body) return;
    pickerHeld.current = false;
    document.getElementById("b-section-title")?.focus();
  });

  const allowed = account && bot ? allowedFor(account, bot.id) : [];
  // Allowed before the bot's setup changed: shown off, with a line, until it's turned on again.
  const renew = account && bot ? renewFor(account, bot.id) : [];
  // Whether Remove has anything to take: any grant the bot holds here, an Ask or a stale Allow too.
  const holds = account && bot ? holdsAny(account, bot.id) : false;
  const canGrant = !!account && account.state === "connected" && account.confirmed;

  // A question stays only while it is still true: an ability turned off elsewhere, or an account
  // gone, takes it away. It stays only on the account it was asked about, and the bot: when that
  // account is no longer listed, the section shows another, and the question goes, sending nothing.
  const stillAsking =
    asking !== null &&
    !!account &&
    account.id === asking.accountId &&
    (asking.kind === "disconnect" || bot?.id === asking.botId) &&
    (asking.kind === "disconnect"
      ? account.state !== "disconnected"
      : asking.kind === "remove"
        ? allowed.length > 0
        : allowed.includes(asking.ability));
  useEffect(() => {
    if (asking && !stillAsking) setAsking(null);
  }, [asking, stillAsking]);
  useEffect(() => {
    if (stillAsking) askRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [stillAsking, asking?.kind]);

  // Today's attempts: read for the account shown when Today opens, again each time it does.
  const accountShown = shown && tab === "today" ? account?.id : undefined;
  useEffect(() => {
    if (!accountShown) return;
    let current = true;
    setActivity({ of: accountShown, read: { status: "reading" } });
    bridge
      .invoke({
        type: "readGoogleActivity",
        connectionId: accountShown,
        // Today from this device's midnight, never a fixed 24 hours: a clock change makes a day
        // 23 or 25 hours long.
        since: startOfDay(Date.now()),
        stamp: { gatewayId, target, hello },
      })
      .then(
        (rows) =>
          current &&
          setActivity({ of: accountShown, read: { status: "read", rows, at: Date.now() } }),
        () => current && setActivity({ of: accountShown, read: { status: "failed" } }),
      );
    return () => {
      current = false;
    };
  }, [bridge, accountShown, gatewayId, target, hello, reads]);
  const read = activity?.of === account?.id ? activity?.read : undefined;
  // Today as it is now on this device: an attempt from before midnight goes as the day turns.
  const now = useMinuteClock();
  const today = read?.status === "read" ? todays(read.rows, now) : null;

  const close = () => {
    setAsking(null);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const ask = (next: Asking, from: HTMLElement) => {
    opener.current = from;
    setAsking(next);
  };
  useEffect(() => {
    setAnswers((held) => {
      const kept = Object.entries(held).filter(([of]) => accounts.some((each) => each.id === of));
      return kept.length === Object.keys(held).length ? held : Object.fromEntries(kept);
    });
  }, [accounts]);
  // Remove and Disconnect leave the person on their picker the moment they are confirmed, and it
  // stays there whatever answers: the bot picker after Remove, the account picker after
  // Disconnect, or the section's heading when that picker is gone.
  const land = (then: "picker" | "account") => {
    const picker = then === "account" ? accountPicker.current : botPicker.current;
    (picker?.isConnected ? picker : document.getElementById("b-section-title"))?.focus();
  };
  // One action at a time: while one is under way the section's others wait, and what it answers
  // goes on its own account's card. Any other action, done, leaves focus on the control that
  // asked, or the bot picker when that control is gone.
  const run = async (
    work: () => Promise<unknown>,
    said: string,
    of: Scope,
    then: "opener" | "picker" | "account" = "opener",
  ) => {
    setBusy(true);
    // A new write for the account is sent: what it answered before goes.
    setAnswers(({ [of.accountId]: _sent, ...rest }) => rest);
    if (then !== "opener") land(then);
    try {
      await work();
      announce(said);
      setAsking(null);
      requestAnimationFrame(() => {
        if (then !== "opener") return land(then);
        const from = opener.current;
        (from?.isConnected && !from.matches(":disabled")
          ? from
          : (botPicker.current ?? accountPicker.current)
        )?.focus();
      });
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : String(failure);
      setAnswers((held) => ({ ...held, [of.accountId]: { botId: of.botId, text } }));
      if (then !== "opener") requestAnimationFrame(() => land(then));
    } finally {
      setBusy(false);
    }
  };
  const held = account ? answers[account.id] : undefined;
  const answer = held && (held.botId === undefined || held.botId === bot?.id) ? held.text : null;
  // Remove: the engine takes every grant the bot holds on the account, whatever this window
  // lists. Only an engine that says whether each grant still works is offered it.
  const removeAccess = (connectionId: string, removed: Bot) =>
    bridge.invoke({ type: "removeGoogleAccess", connectionId, botId: removed.id, reviewed, stamp });
  const setAccess = (
    abilities: GoogleAbility[],
    mode: "off" | "allow",
    connectionId = account!.id,
    to = bot!.id,
  ) =>
    bridge.invoke({
      type: "setGoogleAccess",
      connectionId,
      botId: to,
      abilities,
      mode,
      reviewed,
      stamp,
    });

  const head = account && (
    <div className="facts settings-card aa-pick">
      <div className="b-row">
        <span className="aa-mark" aria-hidden="true">
          <LinkIcon />
        </span>
        <span className="b-row-main">
          <span id={`${id}-account`}>{ACCESS_WORDS.google}</span>
          {/* An engine from before says nothing true of the account's state: no word for it. */}
          {account.grantsKnown && (
            <small data-testid="access-account-state">{accountLine(account)}</small>
          )}
        </span>
        <select
          ref={accountPicker}
          {...holdPicker}
          className="input aa-choose"
          aria-label={ACCESS_WORDS.account}
          value={account.id}
          onChange={(event) => {
            setAccountId(event.target.value);
            setAsking(null);
          }}
        >
          {accounts.map((each) => (
            <option key={each.id} value={each.id}>
              {each.address}
            </option>
          ))}
        </select>
      </div>
      {/* Each bot's access only from an engine that says whether each grant still works. */}
      {bot && account.grantsKnown && (
        <div className="b-row">
          <Avatar bot={bot} className="aa-avatar" />
          <span className="b-row-main">
            <span>{ACCESS_WORDS.bot}</span>
            <small data-testid="access-bot-line">{botLine(account, bot.id)}</small>
          </span>
          <select
            ref={botPicker}
            {...holdPicker}
            className="input aa-choose"
            aria-label={ACCESS_WORDS.bot}
            value={bot.id}
            onChange={(event) => {
              setBotId(event.target.value);
              setAsking(null);
            }}
          >
            {bots.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {answer && (
        <p className="form-error" role="alert" data-testid="access-answer">
          {answer}
        </p>
      )}
    </div>
  );

  const tabs = account && (
    <div className="seg aa-tabs" role="tablist" aria-label={ACCESS_WORDS.section}>
      {(["access", "today"] as const).map((each) => (
        <button
          key={each}
          type="button"
          role="tab"
          aria-selected={tab === each}
          tabIndex={tab === each ? 0 : -1}
          onClick={() => {
            setTab(each);
            if (each === "today") setReads((n) => n + 1);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const next = tab === "access" ? "today" : "access";
            // Read now: the event's target is gone by the time the frame comes.
            const list = event.currentTarget.parentElement;
            setTab(next);
            if (next === "today") setReads((n) => n + 1);
            requestAnimationFrame(() =>
              list?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(),
            );
          }}
        >
          {each === "access" ? ACCESS_WORDS.access : todayTab(today?.length ?? null)}
        </button>
      ))}
    </div>
  );

  const question = (title: string, body: string, act: string, onAct: () => void) => (
    <div
      className="facts settings-card aa-ask"
      role="group"
      aria-labelledby={`${id}-ask`}
      ref={askRef}
      data-testid="access-confirm"
    >
      <h4 id={`${id}-ask`}>{title}</h4>
      <p>{body}</p>
      <div className="b-actions">
        <button type="button" className="button" data-variant="quiet" onClick={close}>
          {ACCESS_WORDS.cancel}
        </button>
        <button
          type="button"
          className="button"
          data-tone="danger"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={onAct}
        >
          {act}
        </button>
      </div>
    </div>
  );

  const disconnectQuestion =
    account &&
    asking?.kind === "disconnect" &&
    stillAsking &&
    (() => {
      const words = disconnectWords(account.address);
      // The account it was asked about, never the one shown at the press.
      const { accountId } = asking;
      return question(words.title, words.body, ACCESS_WORDS.disconnectNow, () =>
        run(
          () => bridge.invoke({ type: "disconnectGoogle", connectionId: accountId, stamp }),
          `${account.address} disconnected`,
          { accountId },
          "account",
        ),
      );
    })();

  const disconnectLink = account && account.state !== "disconnected" && (
    <div className="aa-bar">
      <span />
      <button
        type="button"
        className="link-button aa-quiet"
        disabled={busy}
        onClick={(event) => ask({ kind: "disconnect", accountId: account.id }, event.currentTarget)}
      >
        {ACCESS_WORDS.disconnect}
      </button>
    </div>
  );

  const notice = (title: string, line: string) => (
    <div className="facts settings-card aa-notice" data-testid="access-notice">
      <h4>{title}</h4>
      <p>{line}</p>
    </div>
  );

  let accessBody: ReactNode = null;
  if (account && !account.grantsKnown)
    // An engine from before can't say which grants still work, nor truly whether the account is
    // confirmed: no switch, count or state word could be true.
    accessBody = (
      <>
        <p className="aa-line" data-testid="access-update">
          {ACCESS_WORDS.chooseNeedsUpdate}
        </p>
        {disconnectLink}
        {disconnectQuestion}
      </>
    );
  else if (account && account.state === "disconnected")
    accessBody = (
      <>{notice(ACCESS_WORDS.disconnected, ACCESS_WORDS.disconnectedLine(account.address))}</>
    );
  else if (account && !account.confirmed)
    accessBody = (
      <>
        {notice(ACCESS_WORDS.waiting, ACCESS_WORDS.waitingLine(account.address))}
        {disconnectLink}
        {disconnectQuestion}
      </>
    );
  else if (account && account.state === "needs-reconnect")
    accessBody = (
      <>
        {notice(ACCESS_WORDS.signInAgain, ACCESS_WORDS.signInAgainLine(account.address))}
        {disconnectLink}
        {disconnectQuestion}
      </>
    );
  else if (account && !bot)
    accessBody = (
      <>
        <p className="aa-line">{ACCESS_WORDS.noBots}</p>
        {disconnectLink}
        {disconnectQuestion}
      </>
    );
  else if (account && bot) {
    const offQuestion =
      asking?.kind === "off" &&
      stillAsking &&
      (() => {
        const words = turnOffWords(bot.name, asking.ability, account.address);
        const { ability, accountId, botId: asked } = asking;
        return question(words.title, words.body, ACCESS_WORDS.turnOff, () =>
          run(
            () => setAccess([ability], "off", accountId, asked),
            `${ABILITY_WORDS[asking.ability].name} off for ${bot.name}`,
            { accountId, botId: asked },
          ),
        );
      })();
    const removeQuestion =
      asking?.kind === "remove" &&
      stillAsking &&
      (() => {
        // It names only what is allowed now: an Ask or a stale Allow gives no access to lose.
        const words = removeWords(bot.name, allowed, account.address);
        const { accountId, botId: asked } = asking;
        return question(words.title, words.body, ACCESS_WORDS.removeAccess, () =>
          run(
            () => removeAccess(accountId, bot),
            `${bot.name}'s access removed`,
            { accountId, botId: asked },
            "picker",
          ),
        );
      })();
    accessBody = (
      <>
        <h4 className="b-group">{ACCESS_WORDS.allowTo(bot.name)}</h4>
        <div className="facts settings-card aa-abilities">
          {ABILITY_ORDER.map((ability) => {
            const words = ABILITY_WORDS[ability];
            const held = account.offered.includes(ability);
            const on = allowed.includes(ability);
            return (
              <div className="b-row" key={ability}>
                <span className="aa-icon">{ICONS[ability]}</span>
                <span className="b-row-main">
                  <span id={`${id}-${ability}`}>{words.name}</span>
                  <small data-renew={renew.includes(ability) || undefined}>
                    {!held
                      ? ACCESS_WORDS.notHeld
                      : renew.includes(ability)
                        ? ACCESS_WORDS.renew(bot.name)
                        : words.line}
                  </small>
                </span>
                <button
                  type="button"
                  className="b-switch"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`${id}-${ability}`}
                  data-testid={`access-${ability}`}
                  disabled={!canGrant || (!held && !on) || busy}
                  aria-busy={busy || undefined}
                  onClick={(event) => {
                    if (on)
                      return ask(
                        { kind: "off", ability, accountId: account.id, botId: bot.id },
                        event.currentTarget,
                      );
                    setAsking(null);
                    opener.current = event.currentTarget;
                    void run(
                      () => setAccess([ability], "allow"),
                      `${words.name} allowed for ${bot.name}`,
                      { accountId: account.id, botId: bot.id },
                    );
                  }}
                />
              </div>
            );
          })}
          <div className="b-row">
            <span className="aa-icon">
              <SendIcon />
            </span>
            <span className="b-row-main">
              <span>{ACCESS_WORDS.send}</span>
              <small>{ACCESS_WORDS.sendLine}</small>
            </span>
            <span className="settings-state">
              <span className="status-dot" aria-hidden="true" />
              {ACCESS_WORDS.off}
            </span>
          </div>
        </div>
        <div className="aa-bar">
          <span className="aa-line">{why ? ACCESS_WORDS.whyNote : ACCESS_WORDS.whyLine}</span>
          <button
            type="button"
            className="link-button"
            aria-expanded={why}
            onClick={() => setWhy(!why)}
          >
            {why ? ACCESS_WORDS.close : ACCESS_WORDS.why}
          </button>
        </div>
        {offQuestion}
        <div className="aa-bar">
          <button
            type="button"
            className="button"
            data-tone="danger"
            disabled={!holds || busy}
            onClick={(event) => {
              if (allowed.length > 0)
                return ask(
                  { kind: "remove", accountId: account.id, botId: bot.id },
                  event.currentTarget,
                );
              // Nothing allowed now: nobody loses access, so it goes at once without asking.
              opener.current = event.currentTarget;
              void run(
                () => removeAccess(account.id, bot),
                `${bot.name}'s access removed`,
                { accountId: account.id, botId: bot.id },
                "picker",
              );
            }}
          >
            {ACCESS_WORDS.remove(bot.name)}
          </button>
          <button
            type="button"
            className="link-button aa-quiet"
            disabled={busy}
            onClick={(event) =>
              ask({ kind: "disconnect", accountId: account.id }, event.currentTarget)
            }
          >
            {ACCESS_WORDS.disconnect}
          </button>
        </div>
        {removeQuestion}
        {disconnectQuestion}
      </>
    );
  }

  const todayBody =
    read === undefined || read.status === "reading" ? (
      <p className="aa-line" aria-busy="true">
        {ACCESS_WORDS.loading}
      </p>
    ) : read.status === "failed" ? (
      <div className="aa-bar">
        <span className="aa-line">{ACCESS_WORDS.readFailed}</span>
        <button type="button" className="link-button" onClick={() => setReads((n) => n + 1)}>
          {ACCESS_WORDS.tryAgain}
        </button>
      </div>
    ) : today!.length === 0 ? (
      notice(ACCESS_WORDS.noAttempts, ACCESS_WORDS.noAttemptsLine)
    ) : (
      <ul className="facts settings-card aa-today" data-testid="access-today">
        {today!.map((row) => {
          const who = bots.find((each) => each.id === row.botId);
          const named = row.botName !== null && who ? who : null;
          const outcome = outcomeWord(row.outcome);
          return (
            <li className="b-row" key={row.id}>
              {named ? (
                <Avatar bot={named} className="aa-avatar" />
              ) : (
                <span className="aa-icon">{ICONS[row.ability]}</span>
              )}
              <span className="b-row-main">
                <span>{ABILITY_WORDS[row.ability].name}</span>
                <small>
                  {row.botName ?? ACCESS_WORDS.removedBot} · {clockTime(row.at)}
                </small>
              </span>
              <span className="settings-state" data-tone={outcome.tone}>
                <span className="status-dot" aria-hidden="true" data-tone={outcome.tone} />
                {outcome.word}
              </span>
            </li>
          );
        })}
      </ul>
    );

  return {
    title: ACCESS_WORDS.section,
    back,
    body: (
      <div className="settings-cards app-access" data-testid="app-access">
        {head}
        {tabs}
        <div
          role="tabpanel"
          aria-label={tab === "access" ? ACCESS_WORDS.access : ACCESS_WORDS.today}
        >
          {tab === "access" ? accessBody : todayBody}
        </div>
        <p className="aa-note">{ACCESS_WORDS.ownerOnly}</p>
      </div>
    ),
    foot: null,
  };
}
