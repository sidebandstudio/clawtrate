// Settings › Providers on the engine: every subscription the bots can run on, with its plan and how
// many bots are on it, amber when it is signed out, and the one new bots start on; and one
// subscription's page, where new bots are started on it and a named one is renamed and removed, its
// bots moved in the same write. One whose folder moved or changed says so, amber, in its row and on
// top of its page, and the owner confirms it there. An agent's own that is signed out has Sign in,
// which is first run's, on that agent's row. With none, first run's page is a press away.

import type {
  AccountsState,
  Bot,
  ConnectionState,
  EngineAgentKind,
  FolderRemoval,
  GatewayAccount,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { LookAgain } from "./AccountChoices.tsx";
import type { SectionView } from "./AccountsSection.tsx";
import { Confirm } from "./Dialog.tsx";
import {
  botNames,
  botsOn,
  botsWord,
  isAgentsOwn,
  movesTo,
  nameProblem,
  openLabel,
  shortName,
  planWord,
  RUNS_ON_WORDS as W,
  signedOut,
  signedOutLine,
  subscriptionGroups,
  subscriptionName,
} from "./runs-on-words.ts";
import { untilWords } from "./UsedUp.tsx";
import { PROVIDER_ROW_WORDS as R, stateWord, uncheckedLine } from "./words.ts";

export function useProvidersSection({
  accounts,
  bots,
  connection,
  announce,
  toNav,
  shown: open,
  initialShown = null,
  onClose,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  announce: (text: string) => void;
  toNav: ReactNode;
  /** The section is on screen: once it isn't, its page and its edit box close. */
  shown: boolean;
  /** The subscription whose page it opens on, when opened from elsewhere. */
  initialShown?: string | null;
  /** Closes Settings, for first run's page. */
  onClose: () => void;
}): SectionView {
  const bridge = useBridge();
  const now = useUsedUpClock(accounts.accounts);
  // Each time Providers is shown on the engine, each added subscription is looked at on its own
  // folder, so its row says its own sign-in. No other screen asks for those looks. Once for each
  // opening: asked when the connection is there, and only then counted, so an opening that began
  // while it was away asks once it is back; whatever the connection does after, nothing more.
  const looked = useRef(false);
  useEffect(() => {
    if (!open) {
      looked.current = false;
      return;
    }
    if (looked.current || connection.engine !== true || connection.status !== "connected") return;
    looked.current = true;
    void bridge.send({ type: "refreshAccounts", named: true }).catch(() => {});
  }, [open, connection.engine, connection.status, bridge]);
  // The engine's agent rows: first run's page opens only at an agent the record has a row for.
  const { engineAgents } = useClawtrateState();
  const [shown, setShown] = useState<string | null>(initialShown);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  // The name the edit box opened on: a rename is refused once it isn't the name any more.
  const [was, setWas] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  // What became of a removed subscription's folder, said on the list whatever it was, with the
  // engine it was removed from and that machine's name then: shown only while that engine is.
  const [removal, setRemoval] = useState<Removal | null>(null);
  // Each removal pressed, counted: an answer acts only while its removal is the newest one.
  const removals = useRef(0);
  // The subscriptions whose folder is being confirmed: each Confirm is off until its own answer.
  const [confirming, setConfirming] = useState<ReadonlySet<string>>(new Set());
  // Each Confirm's refusal, by subscription: shown only on its own page, while its folder still
  // needs confirming.
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const stale = Object.keys(refused).filter(
    (id) => !accounts.accounts.some((each) => each.id === id && each.homeChanged),
  );
  if (stale.length > 0)
    setRefused((was) =>
      Object.fromEntries(Object.entries(was).filter(([id]) => !stale.includes(id))),
    );
  // The page shown now, for an answer that comes after the person moved on.
  const shownNow = useRef(shown);
  // Whether Providers is the section on screen now, and Settings still open: false once it isn't.
  const openNow = useRef(open);
  useEffect(() => {
    shownNow.current = shown;
    openNow.current = open;
  });
  useEffect(
    () => () => {
      openNow.current = false;
    },
    [],
  );
  // Another engine connected: a removal sent to the one before, said or still waiting for its
  // answer, ends here, and holds nothing on this one.
  const placeSeen = useRef<Place>(connection);
  useEffect(() => {
    if (samePlace(placeSeen.current, connection)) return;
    placeSeen.current = connection;
    removals.current += 1;
    setBusy(false);
    setRemoval(null);
  }, [connection]);
  const admin = connection.canAdmin;
  // Only the owner's own app says a folder is still theirs.
  const owner = connection.scopes.includes("owner");
  // Another section shown: back to the list, with nothing being edited or asked.
  if (!open && (shown !== null || editing || asking || removal !== null)) {
    setShown(null);
    setEditing(false);
    setAsking(false);
    setError(null);
    setRemoval(null);
  }

  // Opening a page puts focus on its heading; back to the list, on the row that opened it.
  const go = (next: string | null) => {
    const opener = next === null && shown !== null ? `[data-account="${CSS.escape(shown)}"]` : null;
    setShown(next);
    setEditing(false);
    setAsking(false);
    setError(null);
    requestAnimationFrame(() =>
      (
        (opener ? document.querySelector<HTMLElement>(opener) : null) ??
        document.querySelector<HTMLElement>("#b-section-title")
      )?.focus(),
    );
  };

  // A removal's answer, while the removed subscription's page is still the one chosen: back to the
  // list. Focus moves only when it was left nowhere, as when the confirmation went with the page;
  // wherever the person has put it since, it stays.
  const leaveRemoved = () => {
    setShown(null);
    setEditing(false);
    setAsking(false);
    setError(null);
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at !== null && at !== document.body && at.isConnected) return;
      document.querySelector<HTMLElement>("#b-section-title")?.focus();
    });
  };

  const failed = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : String(failure);
    setError(message);
    announce(message);
  };
  // One press, one write; refused, that subscription's page says why in its grey line, opened on
  // it when the list is still what's shown.
  const confirmHome = async (account: GatewayAccount) => {
    const { id } = account;
    setConfirming((was) => new Set(was).add(id));
    setRefused(({ [id]: _, ...rest }) => rest);
    try {
      await bridge.invoke({ type: "confirmAccountHome", profileId: id });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setRefused((was) => ({ ...was, [id]: message }));
      announce(message);
      if (shownNow.current === null) go(id);
    } finally {
      setConfirming((was) => {
        const next = new Set(was);
        next.delete(id);
        return next;
      });
    }
  };
  const confirmButton = (account: GatewayAccount, describedBy?: string) =>
    owner && (
      <button
        type="button"
        className="button"
        data-bs="confirm-home"
        aria-describedby={describedBy}
        disabled={confirming.has(account.id)}
        onClick={() => void confirmHome(account)}
      >
        {W.confirm}
      </button>
    );

  // Signed back in as first run signs it in: its page, at that agent's row, over the shell. Only
  // where that page can open: on the engine, to a connection that may, with the agent's row there.
  const canSignIn = (account: GatewayAccount) =>
    admin &&
    connection.engine === true &&
    signedOut(account) &&
    !account.homeChanged &&
    (engineAgents ?? []).some((each) => each.agent === account.provider);
  const signInButton = (account: GatewayAccount, filled: boolean) =>
    canSignIn(account) && (
      <button
        type="button"
        className="button"
        data-variant={filled ? "primary" : undefined}
        data-bs="sign-in"
        onClick={() => {
          if (requestAgentsPage(account.provider as EngineAgentKind, "providers")) onClose();
        }}
      >
        {FIRST_RUN_WORDS.signIn}
      </button>
    );

  const account = shown === null ? undefined : accounts.accounts.find((each) => each.id === shown);
  if (account) return subscriptionPage(account);

  const rows = subscriptionGroups(accounts.accounts).flatMap((group) => group.accounts);
  // One filled button on the card: the first Sign in; any other is a grey pill.
  const firstSignIn = rows.find(canSignIn)?.id;
  const loading =
    rows.length === 0 && (accounts.status === "loading" || accounts.status === "idle");
  const body = (
    <div className="settings-cards settings-accounts">
      {removal && samePlace(removal.place, connection) && (
        <p className="b-hint" role="status" data-testid="removed-folder">
          {W.folderAfter[removal.folder.outcome](removal.machine)}
          {removal.folder.home !== undefined &&
            (removal.folder.outcome === "kept" || removal.folder.outcome === "given") && (
              <>
                {" "}
                <code>{removal.folder.home}</code>
              </>
            )}
        </p>
      )}
      {loading ? (
        <div aria-busy="true" aria-label="Loading" style={{ marginTop: 16 }}>
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
        </div>
      ) : rows.length > 0 ? (
        <ul className="b-choices settings-account-rows settings-card" data-testid="providers">
          {rows.map((each) => (
            <ProviderRow
              siblings={accounts.accounts}
              key={each.id}
              account={each}
              bots={botsOn(each, accounts.bindings).length}
              computer={connection.computer ?? "this computer"}
              now={now}
              onOpen={() => go(each.id)}
              beside={
                each.homeChanged ? confirmButton(each) : signInButton(each, each.id === firstSignIn)
              }
            />
          ))}
        </ul>
      ) : (
        // None at all: first run's page, with each agent's Set up or Sign in, is the way on.
        <>
          <p className="b-hint" data-testid="no-subscriptions">
            {W.noSubscriptions}
          </p>
          {admin && (
            <dl className="facts settings-card">
              <div>
                <button
                  type="button"
                  className="b-open settings-card-row"
                  data-page="agents"
                  onClick={() => {
                    if (requestAgentsPage(null, "providers")) onClose();
                  }}
                >
                  <span className="settings-card-text">
                    <span className="settings-card-title">{FIRST_RUN_WORDS.again}</span>
                  </span>
                  <span className="settings-card-open" aria-hidden="true">
                    <ChevronIcon />
                  </span>
                </button>
              </div>
            </dl>
          )}
        </>
      )}
    </div>
  );
  return { title: W.section, back: toNav, body, foot: null };

  function subscriptionPage(account: GatewayAccount): SectionView {
    const named = !isAgentsOwn(account);
    const plan = planWord(account);
    const on = botsOn(account, accounts.bindings).map(
      (id) => bots.find((bot) => bot.id === id)?.name ?? id,
    );
    // Why the name typed can't be kept, in our own words; Done is off while it shows.
    const problem = editing ? nameProblem(name, account.nameMax) : null;
    const rename = async () => {
      if (problem !== null) return;
      setBusy(true);
      setError(null);
      try {
        const stamp = await screenStamp(bridge, accounts.readOn ?? shownStamp(connection));
        const label = name.trim();
        await bridge.invoke({ type: "setAccountLabel", profileId: account.id, label, stamp, was });
        setEditing(false);
      } catch (failure) {
        // The field stays open with what was typed; Done again renames over the name it has now.
        const now = bridge.getState().accounts.accounts.find((each) => each.id === account.id);
        setWas(now?.label ?? was);
        failed(failure);
      } finally {
        setBusy(false);
      }
    };
    // Its bots move where new bots start, named before the press, in the same write as the removal.
    const to = on.length === 0 ? undefined : movesTo(account, accounts.accounts);
    const remove = async () => {
      const shownOn = accounts.readOn ?? shownStamp(connection);
      const mine = (removals.current += 1);
      const machine = connection.computer ?? "this computer";
      let place: Place = shownOn;
      // Its answer acts only while no removal was pressed since and its engine is still the one
      // connected: never on another machine's screen, its page or its focus.
      const ours = () =>
        removals.current === mine && samePlace(place, bridge.getState().connection);
      // The removed subscription's page is still the one chosen, in Providers, on screen.
      const stillOnIt = () => openNow.current && shownNow.current === account.id;
      setBusy(true);
      setRemoval(null);
      try {
        const stamp = await screenStamp(bridge, shownOn);
        place = stamp;
        const removed = await bridge.invoke({
          type: "disconnectAccount",
          profileId: account.id,
          stamp,
          ...(to === undefined ? {} : { moveBotsTo: to.id }),
        });
        if (!ours()) return;
        const folder = removed ? removed.folder : undefined;
        if (folder !== undefined) setRemoval({ folder, machine, place });
        if (stillOnIt()) leaveRemoved();
      } catch (failure) {
        if (!ours()) return;
        // Said on its own page; once the person has moved on, only announced.
        if (!stillOnIt()) return announce(errorText(failure));
        setAsking(false);
        failed(failure);
      } finally {
        if (removals.current === mine) setBusy(false);
      }
    };
    const startHere = async () => {
      setBusy(true);
      setError(null);
      try {
        await bridge.invoke({ type: "setNewBotsStart", profileId: account.id });
      } catch (failure) {
        failed(failure);
      } finally {
        setBusy(false);
      }
    };
    const nameRow =
      named &&
      (editing ? (
        <div className="b-row b-edit-row">
          <dt>{W.name}</dt>
          <dd className="b-edit">
            <input
              className="input"
              value={name}
              maxLength={account.nameMax}
              aria-label={W.name}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? "b-subscription-name-line" : undefined}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void rename();
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(false);
                }
              }}
            />
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={busy || problem !== null}
              onClick={() => void rename()}
            >
              {W.done}
            </button>
          </dd>
          {problem && (
            <small className="b-edit-line" id="b-subscription-name-line">
              {problem}
            </small>
          )}
        </div>
      ) : (
        <div>
          <button
            type="button"
            className="b-open"
            data-bs="rename"
            disabled={!admin}
            onClick={() => {
              setName(account.label ?? "");
              setWas(account.label ?? "");
              setError(null);
              setEditing(true);
            }}
          >
            <span>{W.name}</span>
            <span className="b-open-value">
              <span>{account.label}</span>
            </span>
            <ChevronIcon />
          </button>
        </div>
      ));
    const body = (
      <div className="settings-cards" data-testid="subscription" data-account={account.id}>
        {account.homeChanged && (
          <div className="facts settings-card" data-testid="home-changed">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <small id="b-home-changed" data-tone="warn">
                  {W.homeChanged}
                </small>
              </span>
              {confirmButton(account, "b-home-changed")}
            </div>
          </div>
        )}
        {(nameRow || plan) && (
          <dl className="facts settings-card">
            {nameRow}
            {plan && (
              <div>
                <dt>{W.plan}</dt>
                <dd>{plan}</dd>
              </div>
            )}
          </dl>
        )}
        {(error ?? refused[account.id]) && (
          // Only a race or a refused name reaches here: the engine's sentence, grey.
          <p className="b-hint" id="b-subscription-error" role="alert">
            {error ?? refused[account.id]}
          </p>
        )}
        <dl className="facts settings-card">
          {/* On, it stays on: new bots start elsewhere once another is chosen. */}
          <div className="b-row">
            <dt id="b-starts-here-label">{W.startsHere}</dt>
            <dd>
              <button
                type="button"
                className="b-switch"
                role="switch"
                aria-checked={account.startsHere === true}
                aria-labelledby="b-starts-here-label"
                data-bs="starts-here"
                disabled={!admin || busy || account.startsHere === true}
                onClick={() => void startHere()}
              />
            </dd>
          </div>
          <div>
            <dt>{W.botsOn}</dt>
            <dd className="b-wrap-value">{botNames(on)}</dd>
          </div>
        </dl>
        {/* Never an agent's own. With bots on it, the row names where they move. */}
        {named &&
          admin &&
          (to === undefined ? (
            <div className="b-actions b-subscription-remove">{removeButton()}</div>
          ) : (
            <div className="facts settings-card">
              <div className="settings-card-row">
                <span className="settings-card-text">
                  <small id="b-subscription-moves" className="b-subscription-moves">
                    {W.movesTo(on, subscriptionName(to, accounts.accounts))}
                  </small>
                </span>
                {removeButton("b-subscription-moves")}
              </div>
            </div>
          ))}
        {asking && (
          <Confirm
            title={W.removeTitle(subscriptionName(account, accounts.accounts))}
            text={
              to === undefined
                ? W.keepsFolders
                : `${W.movesTo(on, subscriptionName(to, accounts.accounts))} ${W.keepsFolders}`
            }
            action={W.remove}
            busy={busy}
            onAction={() => void remove()}
            onCancel={() => setAsking(false)}
          />
        )}
      </div>
    );
    // Removing it is asked once, then one write; its own folder goes only when nothing is in it.
    function removeButton(describedBy?: string) {
      return (
        <button
          type="button"
          className="button"
          data-tone="danger"
          data-bs="remove-subscription"
          aria-describedby={describedBy}
          disabled={busy}
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
        >
          {W.removeAsk}
        </button>
      );
    }
    return {
      title: subscriptionName(account, accounts.accounts),
      back: (
        <button
          type="button"
          className="icon-button b-back"
          data-variant="quiet"
          aria-label={`Back to ${W.section}`}
          onClick={() => go(null)}
        >
          <BackIcon />
        </button>
      ),
      body,
      foot: null,
    };
  }
}

const errorText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** The engine a screen's write went to: the host's target, and the engine's own id once known. */
type Place = Pick<ConnectionState, "target" | "gatewayId">;

/** The same engine: one target, and no two different ids (one not named yet is no other). */
const samePlace = (a: Place, b: Place) =>
  a.target === b.target && (a.gatewayId === b.gatewayId || !a.gatewayId || !b.gatewayId);

/** A removal's answer: its folder, the machine's name when it was pressed, and its engine. */
type Removal = { folder: FolderRemoval; machine: string; place: Place };

/**
 * The time the rows' used-up marks are judged at: now, and again the moment the nearest of their
 * resets comes, so each mark ends on its own clock. Nothing is written when one does.
 */
function useUsedUpClock(accounts: readonly GatewayAccount[]): number {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(
    ...accounts.flatMap((each) =>
      each.out?.until !== undefined && each.out.until !== null && each.out.until > now
        ? [each.out.until]
        : [],
    ),
  );
  useEffect(() => {
    if (next === Infinity) return;
    // No longer than a timer can hold: a far reset is waited for in steps.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}

/**
 * A subscription's own used-up mark, from the engine's record of it: until its reset, or for now
 * when its agent gave no time; null once that time has come.
 */
function usedUpLine(account: GatewayAccount, now: number): string | null {
  const out = account.out;
  if (out === undefined) return null;
  if (out.until === null) return R.usedUpForNow;
  return out.until > now ? R.usedUpUntil(untilWords(out.until, now)) : null;
}

/**
 * What a subscription's row says under its name, whether in amber, and its sign-in as the row's
 * hook gives it. An agent's own row reads its agent's state, as ever. An added one reads only its
 * own evidence, looks of its own folder, never its agent's. From an engine that doesn't say, it
 * makes no sign-in claim, and only a program found missing from the computer is said. A moved or
 * changed folder is said first; then an added one's confirmed sign-out, unreachable sign-in or
 * missing program; then a used-up mark; then an added one's unknown or unchecked sign-in; else its
 * plan (unless that is its name among `siblings`), its bots and whether new bots start here.
 */
export function providerRowState(
  account: GatewayAccount,
  siblings: readonly GatewayAccount[],
  bots: number,
  computer: string,
  now: number,
): { line: string; warn: boolean; signIn: string | undefined } {
  const plain = (line: string) => ({ line, warn: false });
  const warn = (line: string) => ({ line, warn: true });
  const usedUp = usedUpLine(account, now);
  const normal = () =>
    plain(
      // Its plan, unless that is already its name or it has none, then its bots.
      [
        planWord(account) !== shortName(account, siblings) ? planWord(account) : null,
        botsWord(bots),
        account.startsHere ? W.startsHere : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  if (isAgentsOwn(account)) {
    const signIn = account.status ?? undefined;
    // Its agent's program couldn't be looked at: nothing is known of it but that, with Check again.
    const said =
      account.status === "unchecked"
        ? warn(uncheckedLine(account))
        : account.status === "not-found"
          ? warn(stateWord(account, 0, computer).word)
          : account.homeChanged
            ? warn(W.homeChanged)
            : signedOut(account)
              ? warn(signedOutLine(bots))
              : usedUp !== null
                ? warn(usedUp)
                : normal();
    return { ...said, signIn };
  }
  const own = account.ownSignIn;
  const signIn =
    own === "not-signed-in" && account.ownSignedOutBecause === "unreachable" ? "unreachable" : own;
  const said = account.homeChanged
    ? warn(W.homeChanged)
    : signIn === "unreachable"
      ? warn(R.unreachable)
      : own === "not-signed-in"
        ? warn(bots > 0 ? `${R.signedOut} · ${botsWord(bots)}` : R.signedOut)
        : own === "not-found" || (own === undefined && account.status === "not-found")
          ? warn(`Not on ${computer}`)
          : usedUp !== null
            ? warn(usedUp)
            : own === "unknown"
              ? plain(R.unknown)
              : own === "unchecked"
                ? plain(R.notCheckedYet)
                : normal();
  return { ...said, signIn };
}

/**
 * A subscription's row: its name, then what `providerRowState` says, with Confirm beside it when its
 * folder moved or changed, or an agent's own Sign in when signed out.
 */
export function ProviderRow({
  account,
  bots,
  computer,
  now,
  onOpen,
  beside,
  siblings,
}: {
  account: GatewayAccount;
  /** Every subscription, so the agent's own is never named like a named one. */
  siblings: readonly GatewayAccount[];
  bots: number;
  /** The computer its bots run on, where a program that isn't there is said to be missing. */
  computer: string;
  /** When its used-up mark is judged. */
  now: number;
  onOpen: () => void;
  /** Beside the row: the owner's Confirm when its folder moved or changed, Sign in when signed out. */
  beside: ReactNode;
}) {
  const self = useRef<HTMLButtonElement>(null);
  const logo = engineAgentLogo(account.provider);
  const name = subscriptionName(account, siblings);
  const unchecked = isAgentsOwn(account) && account.status === "unchecked";
  const usedUp = usedUpLine(account, now);
  const { line, warn: out, signIn } = providerRowState(account, siblings, bots, computer, now);
  return (
    <li>
      <button
        type="button"
        className="b-choice"
        ref={self}
        data-account={account.id}
        data-sign-in={signIn}
        data-used-up={
          usedUp === null || line !== usedUp
            ? undefined
            : account.out?.until === null
              ? "for-now"
              : "until"
        }
        aria-label={openLabel([name, line])}
        onClick={onOpen}
      >
        {logo && <AgentLogo logo={logo} className="b-agent-logo" />}
        <span className="b-choice-text">
          <span className="b-choice-title">
            <span className="b-choice-name">{name}</span>
          </span>
          {line && (
            <span className="b-choice-sub">
              {out ? <span data-tone="warn">{line}</span> : line}
            </span>
          )}
        </span>
        <ChevronIcon />
      </button>
      {unchecked && <LookAgain account={account} row={() => self.current} />}
      {beside}
    </li>
  );
}
