// Settings → Accounts (bots.md section 7): every account in its group with
// its kind, state and the bots on it; an account's page with its label, kind,
// state, who uses it and its id; connecting, renaming and disconnecting.

import {
  labelProblem,
  normalizeLabel,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { composing } from "../held-keys.ts";
import { useBridge } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { BackIcon, ChevronIcon, LockIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AccountRow } from "./AccountChoices.tsx";
import { ClaudePlan } from "./ClaudePlan.tsx";
import { CLAUDE_PLAN_WORDS } from "./claude-plan-words.ts";
import { Connect, keptLabel } from "./Connect.tsx";
import { foundChoices, FoundRows, useFindAccounts, type FoundPath } from "./FoundAccounts.tsx";
import { Confirm } from "./Dialog.tsx";
import { BackTo } from "../settings/parts.tsx";
import { Note, StateDot } from "./parts.tsx";
import {
  accountGroups,
  accountName,
  failedReadsNote,
  howMade,
  kindWord,
  lockText,
  providerName,
  stateWord,
  usedBy,
} from "./words.ts";

export type SectionView = {
  title: ReactNode;
  /** The way back above the title: a `BackTo`. */
  back: ReactNode;
  body: ReactNode;
  foot: ReactNode;
  /** Buttons at the right end of the title row. */
  actions?: ReactNode;
  /** A logo or icon in front of the title. */
  mark?: ReactNode;
};

/** The section's page: the list, an account, the connect component, or an existing sign-in. */
type Page =
  | { page: "list" }
  | { page: "existing" }
  | { page: "account"; id: string }
  | { page: "connect"; startWith: string | null; found?: FoundPath; foundKind?: string };

export function useAccountsSection({
  accounts,
  refreshOnOpen,
  shown = true,
  bots,
  connection,
  info,
  announce,
  toNav,
  openBot = null,
}: {
  accounts: AccountsState;
  refreshOnOpen: boolean;
  /** The section is on screen: only then is the gateway's finder asked. */
  shown?: boolean;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  toNav: ReactNode;
  /** Closes Settings and opens a bot's own conversation; null when the shell isn't shown. */
  openBot?: ((botId: string) => void) | null;
}): { view: SectionView | null; connect: ReactNode | null } {
  const bridge = useBridge();
  // A label step left open comes back where it was left (section 6).
  const [page, setPage] = useState<Page>(() =>
    keptLabel(accounts) ? { page: "connect", startWith: null } : { page: "list" },
  );
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<GatewayAccount | null>(null);
  // Where Disconnect… was asked: another gateway can have the same profile id.
  const confirmedOn = useRef(accounts.readOn ?? shownStamp(connection));
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const admin = connection.canManage;
  const engine = connection.engine === true;
  const computer = engine ? (connection.computer ?? "this computer") : undefined;
  useFindAccounts(connection, shown);

  // Settings reads the accounts when it opens, and so the locks of the bots on them.
  const refreshed = useRef(false);
  useEffect(() => {
    if (!refreshOnOpen || refreshed.current) return;
    refreshed.current = true;
    void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [bridge, refreshOnOpen]);

  // Opening a page puts focus on its heading; back to the list puts it on the row that opened the
  // page (the account's, Connect an account, or Your Claude plan), as Settings' other pages do, else the heading.
  const go = (next: Page) => {
    const opener =
      next.page === "list"
        ? page.page === "account"
          ? `[data-account="${CSS.escape(page.id)}"]`
          : page.page === "connect"
            ? page.foundKind
              ? `[data-found="${CSS.escape(page.foundKind)}"]`
              : '[data-open="connect"]'
            : page.page === "existing"
              ? '[data-open="existing"]'
              : null
        : null;
    flushSync(() => {
      setPage(next);
      setEditing(false);
      setLabelError(null);
    });
    (
      (opener ? document.querySelector<HTMLElement>(opener) : null) ??
      document.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  };
  const back = (label: string, to: () => void) => (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={label}
      onClick={to}
    >
      <BackIcon />
    </button>
  );
  if (page.page === "connect") {
    return {
      view: null,
      connect: (
        <Connect
          from="settings"
          draftName={null}
          forBot={null}
          accounts={accounts}
          bots={bots}
          connection={connection}
          info={info}
          announce={announce}
          onDone={() => go({ page: "list" })}
          onLeave={() => go({ page: "list" })}
          {...(page.startWith ? { startWith: page.startWith } : {})}
          {...(page.found ? { startFound: page.found } : {})}
        >
          {(view) => (
            <>
              <header className="b-section-head">
                {back(view.backLabel, view.onBack)}
                <h3 id="b-section-title" tabIndex={-1}>
                  {view.title}
                </h3>
              </header>
              <div className="b-section-body">{view.body}</div>
              {view.foot && <footer className="b-section-foot">{view.foot}</footer>}
            </>
          )}
        </Connect>
      ),
    };
  }

  // A bot on the person's Claude plan, through Claude Code on the gateway's Mac (#1657).
  if (page.page === "existing") {
    return {
      view: {
        title: CLAUDE_PLAN_WORDS.title,
        back: (
          <BackTo name="Accounts" label="Back to accounts" onClick={() => go({ page: "list" })} />
        ),
        body: (
          <ClaudePlan
            // One gateway's page: another, or the same pointed at anew, starts it again.
            key={`${connection.gatewayId}\n${connection.target}`}
            accounts={accounts}
            bots={bots}
            connection={connection}
            announce={announce}
            onMessage={openBot}
          />
        ),
        foot: null,
      },
      connect: null,
    };
  }

  const account =
    page.page === "account" ? accounts.accounts.find((each) => each.id === page.id) : undefined;
  if (page.page === "account" && account) {
    const users = usedBy(account.id, accounts.bindings, bots, {
      now,
      connected: connection.status === "connected",
      connectedAt: connection.connectedAt,
    });
    const { tone, word } = stateWord(account, now, computer);
    const keeper = account.keptBy
      ? (bots.find((bot) => bot.id === account.keptBy)?.name ?? account.keptBy)
      : null;
    const method = accounts.methods.find(
      (m) => m.provider === account.provider && m.flow !== "key",
    );
    const keyed = accounts.keyProviders.some((k) => k.provider === account.provider);
    const save = async () => {
      const value = normalizeLabel(label);
      const problem = labelProblem(accounts.accounts, account.id, value);
      if (problem) {
        setLabelError(problem);
        announce(problem);
        return;
      }
      setBusy(true);
      try {
        await bridge.invoke({ type: "setAccountLabel", profileId: account.id, label: value });
        announce("Label saved");
        setEditing(false);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setLabelError(message);
        announce(message);
      } finally {
        setBusy(false);
      }
    };
    const body = (
      <>
        <dl className="facts" data-testid="account-facts">
          <div>
            <dt>Provider</dt>
            <dd>{providerName(account.provider)}</dd>
          </div>
          {editing ? (
            <div className="b-row b-edit-row">
              <dt>Label</dt>
              <dd className="b-edit">
                <input
                  className="input"
                  maxLength={32}
                  value={label}
                  aria-label="Label"
                  aria-invalid={labelError ? true : undefined}
                  aria-describedby={labelError ? "b-relabel-error" : undefined}
                  autoFocus
                  onChange={(event) => {
                    setLabel(event.target.value);
                    setLabelError(null);
                  }}
                  onKeyDown={(event) => {
                    if (composing(event)) return;
                    if (event.key === "Enter") void save();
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
                  disabled={busy}
                  onClick={() => void save()}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="button"
                  data-variant="quiet"
                  data-size="sm"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
              </dd>
            </div>
          ) : (
            <div className="b-row">
              <dt>Label</dt>
              <dd className="b-wrap-value b-label-value">
                {accounts.labels ? (
                  <>
                    <span>{account.label ?? "None"}</span>
                    {admin && !engine && (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        aria-label={account.label ? "Edit label" : "Add a label"}
                        onClick={() => {
                          setLabel(account.label ?? "");
                          setEditing(true);
                        }}
                      >
                        {account.label ? "Edit" : "Add a label"}
                      </button>
                    )}
                  </>
                ) : (
                  "Shown to admin connections"
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>Kind</dt>
            <dd>{kindWord(account)}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>
              <StateDot tone={tone ?? "ok"} word={word} />
            </dd>
          </div>
          {!engine && (
            <div>
              <dt>Used by</dt>
              <dd>
                {account.keptBy
                  ? `Only ${keeper} can use it`
                  : users.length > 0
                    ? users
                        .map((each) =>
                          each.lock
                            ? `${each.bot.name} (${lockText(each.lock, true)})`
                            : each.bot.name,
                        )
                        .join(", ")
                    : "No bots"}
              </dd>
            </div>
          )}
          {!engine && (
            <div>
              <dt>On the gateway</dt>
              <dd className="mono b-wrap-value">{account.id}</dd>
            </div>
          )}
        </dl>
        {labelError && (
          <p className="b-field-error" id="b-relabel-error" role="alert">
            {labelError}
          </p>
        )}
        {!engine && (
          <p className="b-hint">
            {howMade(account)}. The gateway keeps the sign-in; Clawtrate can't read it.
            {keeper ? ` Kept in ${keeper}'s own store. Other bots can't use it.` : ""}
          </p>
        )}
        {admin && !engine && (
          <div className="b-actions" style={{ marginTop: 18 }}>
            {account.kind === "subscription" && method ? (
              <button
                type="button"
                className="button"
                data-size="sm"
                data-variant={tone ? "primary" : undefined}
                onClick={() => go({ page: "connect", startWith: method.id })}
              >
                Sign in again
              </button>
            ) : account.kind === "key" && keyed && !account.keptBy ? (
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => go({ page: "connect", startWith: null })}
              >
                Replace key
              </button>
            ) : (
              <span className="b-hint" style={{ margin: 0 }}>
                Signed in on the gateway. Sign it in again there.
              </span>
            )}
            <span className="spacer" />
            {account.logoutSupported && (
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                data-tone="danger"
                onClick={() => {
                  confirmedOn.current = accounts.readOn ?? shownStamp(connection);
                  setConfirm(account);
                }}
              >
                Disconnect…
              </button>
            )}
          </div>
        )}
        {confirm && (
          <Confirm
            title={`Disconnect ${accountName(confirm, accounts)}?`}
            text={(() => {
              const names = users.map((each) => each.bot.name);
              return names.length > 0
                ? `${names.join(" and ")} ${names.length === 1 ? "uses" : "use"} it. ${names.length === 1 ? "It shows" : "They show"} No account until you choose another, and Clawtrate doesn't start ${names.length === 1 ? "it" : "them"} until then. Your gateway removes the sign-in.`
                : "No bot uses it. Your gateway removes the sign-in.";
            })()}
            action="Disconnect"
            busy={busy}
            onCancel={() => setConfirm(null)}
            onAction={() => {
              const target = confirm;
              setBusy(true);
              void screenStamp(bridge, confirmedOn.current)
                .then((stamp) =>
                  bridge.invoke({ type: "disconnectAccount", profileId: target.id, stamp }),
                )
                .then(
                  () => {
                    announce(`Disconnected ${accountName(target, accounts)}`);
                    setConfirm(null);
                    go({ page: "list" });
                  },
                  (error: unknown) =>
                    announce(error instanceof Error ? error.message : String(error)),
                )
                .finally(() => setBusy(false));
            }}
          />
        )}
      </>
    );
    return {
      view: {
        title: accountName(account, accounts),
        back: (
          <BackTo name="Accounts" label="Back to accounts" onClick={() => go({ page: "list" })} />
        ),
        body,
        foot: null,
      },
      connect: null,
    };
  }

  const groups = accountGroups(accounts.accounts, true);
  // Found on the gateway's computer, after the accounts it already holds.
  const found = admin ? foundChoices(accounts, connection) : [];
  const loading = accounts.status === "loading" || accounts.status === "idle";
  // Some bots' reads failed while others answered: the rows may not be all of them (#1292).
  const partial = failedReadsNote(accounts, bots);
  // The saved accounts couldn't be read: one line with Try again, and what still works below it.
  const failed = accounts.status === "error" && accounts.accounts.length === 0;
  // The page's one filled button, named by its row's title.
  const connectRow = engine ? (
    <div className="settings-card-row">
      <span className="settings-card-text">
        <small>Adding another subscription isn&apos;t available yet.</small>
      </span>
    </div>
  ) : (
    admin &&
    (accounts.accounts.length > 0 || found.length > 0 || failed) && (
      <div className="settings-card-row">
        <span className="settings-card-text">
          <span className="settings-card-title" id="connect-account-title">
            Connect an account
          </span>
          <small>Use a plan or a key you already have.</small>
        </span>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-open="connect"
          aria-labelledby="connect-account-title"
          onClick={() => go({ page: "connect", startWith: null })}
        >
          Connect
        </button>
      </div>
    )
  );
  // A bot on the person's Claude plan, through Claude Code on the gateway's Mac (#1657): its own
  // page one level down, shown also when there are no accounts.
  const moreRows = (
    <dl className="facts settings-card settings-more-rows">
      {connectRow}
      {!engine && (
        <div>
          <button
            type="button"
            className="b-open"
            data-testid="existing-sign-in"
            data-open="existing"
            aria-label={`${CLAUDE_PLAN_WORDS.title}. ${CLAUDE_PLAN_WORDS.elsewhere.line} Open.`}
            onClick={() => go({ page: "existing" })}
          >
            <span className="settings-card-text">
              <span>{CLAUDE_PLAN_WORDS.title}</span>
              {/* Drawn before any check, so it says only what is true wherever the gateway runs. */}
              <small>{CLAUDE_PLAN_WORDS.elsewhere.line}</small>
            </span>
            <ChevronIcon />
          </button>
        </div>
      )}
    </dl>
  );
  // The first level as cards under their labels: each group of accounts, the ones found, then
  // Connect an account and an existing sign-in.
  const body = (
    <div className="settings-cards settings-accounts">
      {loading && accounts.accounts.length === 0 ? (
        <div aria-busy="true" aria-label="Loading accounts" style={{ marginTop: 16 }}>
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
          <div className="skeleton" style={{ height: 58, width: "100%" }} />
        </div>
      ) : (
        <>
          {failed && !engine && (
            <Note tone="warn" testId="accounts-failed">
              <p>Couldn't load the gateway's accounts.</p>
              <div className="b-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => void bridge.send({ type: "refreshAccounts" })}
                >
                  Try again
                </button>
              </div>
            </Note>
          )}
          {partial && !failed && (
            <Note tone="warn" testId="accounts-partial">
              <p>{partial}</p>
              <div className="b-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => void bridge.send({ type: "refreshAccounts" })}
                >
                  Try again
                </button>
              </div>
            </Note>
          )}
          {groups.length > 0 ? (
            groups.map((group, at) => (
              <div key={group.title}>
                <h4 className="b-group">
                  {group.title}
                  {/* Who keeps the sign-ins, behind the first group's "i". */}
                  {at === 0 && !engine && <InfoTip id="accounts-note" about="Accounts" />}
                </h4>
                {at === 0 && !engine && (
                  <InfoCard id="accounts-note">
                    Your bots run on these. Your gateway signs in and keeps each sign-in; Clawtrate
                    never sees a password or keeps a sign-in.
                    {!accounts.labels &&
                      " Labels are shown to admin connections only, so accounts are named by provider and id here."}
                  </InfoCard>
                )}
                <ul className="b-choices settings-account-rows settings-card">
                  {group.accounts.map((each) => (
                    <AccountRow
                      key={each.id}
                      account={each}
                      accounts={accounts}
                      bots={bots}
                      now={now}
                      onOpen={() => go({ page: "account", id: each.id })}
                      computer={computer}
                    />
                  ))}
                </ul>
              </div>
            ))
          ) : found.length > 0 || failed || engine ? null : (
            <div className="work-empty">
              <span className="empty-mark">
                <LockIcon />
              </span>
              <h4>No accounts yet</h4>
              <p>Connect a subscription you already have, and choose it when you create a bot.</p>
              {admin && (
                <div style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="button"
                    data-variant="primary"
                    data-open="connect"
                    onClick={() => go({ page: "connect", startWith: null })}
                  >
                    Connect an account
                  </button>
                </div>
              )}
            </div>
          )}
          <FoundRows
            choices={found}
            connection={connection}
            onChoose={(path) => {
              // Back returns to the found row that was pressed.
              const foundKind = found.find((each) => each.path === path)?.row.kind;
              go({
                page: "connect",
                startWith: null,
                found: path,
                ...(foundKind ? { foundKind } : {}),
              });
            }}
          />
          {moreRows}
        </>
      )}
    </div>
  );
  return { view: { title: "Accounts", back: toNav, body, foot: null }, connect: null };
}
