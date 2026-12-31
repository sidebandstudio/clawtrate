// The account choices (bots.md sections 4 and 11): one radio group, in
// blocks, subscriptions first, and last, set apart, "Let the gateway choose".
// One tab stop: the chosen row, or the first when none is; arrows move and
// choose; Home and End go to the ends; Space or Enter chooses. On the engine
// there is no gateway to choose, each plan goes by its one name, the plans that
// can answer come first and the rest under "Other", and an account that can't
// answer says why and can't be chosen; one that only waits to be set up, or whose agent isn't on the
// computer, has Set up beside it, and one whose agent is too old there has Update under it.

import {
  labelKey,
  type AccountsState,
  type Bot,
  type EngineAgentKind,
  type GatewayAccount,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { OWNER_DOES } from "../access.ts";
import { useBridge } from "../bridge.tsx";
import { CheckIcon, ChevronIcon } from "../icons.tsx";
import { AgentUpdate } from "../setup/FirstRun.tsx";
import { ProviderLogo } from "./logos/ProviderLogo.tsx";
import { StateDot } from "./parts.tsx";
import { KNOWN_PROVIDERS } from "./provider-tiles.ts";
import { providerName as programName, providerPlan, usedUpLine } from "./runs-on-words.ts";
import {
  accountGroups,
  accountLine,
  accountName,
  accountParts,
  awaitsLook,
  GATEWAY_CHOICE,
  newBotState,
  planGroups,
  providerName,
  stateWord,
  uncheckedAgent,
} from "./words.ts";

export { GATEWAY_CHOICE } from "./words.ts";

/** A line said among others, joined by commas: without its own full stop. */
const sayAlong = (line: string | undefined) => line?.replace(/\.$/, "");

export function AccountTitle({
  account,
  accounts,
}: {
  account: GatewayAccount;
  accounts: Pick<AccountsState, "labels" | "accounts">;
}) {
  const { label, id } = accountParts(account, accounts);
  // The id, when it is needed, is a line of its own: the label gives way, never the id.
  return (
    <>
      <span className="b-choice-name">
        {providerName(account.provider)}
        {label && <span> · {label}</span>}
      </span>
      {id && <span className="mono b-choice-id">{id}</span>}
    </>
  );
}

function AccountText({
  account,
  title,
  sub = account.detail,
  accounts,
  bots,
  now,
}: {
  account: GatewayAccount;
  /** Its name in the host's own words; else its provider and label. */
  title: string | undefined;
  /** Its grey line where the caller words it, null for none; else what the host says of it. */
  sub: string | null | undefined;
  accounts: AccountsState;
  bots: readonly Bot[];
  now: number;
}) {
  const line = accountLine(account, accounts, bots, now);
  return (
    <span className="b-choice-text">
      <span className="b-choice-title" title={title ?? accountName(account, accounts)}>
        {title ?? <AccountTitle account={account} accounts={accounts} />}
      </span>
      {sub !== null && (
        <span className="b-choice-sub">
          {sub ?? (
            <>
              {line.kind}
              {line.state && (
                <>
                  {" · "}
                  <span data-tone={line.state.tone ?? undefined}>{line.state.word}</span>
                </>
              )}
              {" · "}
              {line.users}
            </>
          )}
        </span>
      )}
    </span>
  );
}

export function AccountChoices({
  label,
  list,
  accounts,
  bots,
  chosen,
  onChoose,
  disabled,
  gatewayLine,
  now,
  keptToo = false,
  engine = null,
}: {
  label: string;
  list: readonly GatewayAccount[];
  accounts: AccountsState;
  bots: readonly Bot[];
  /** An account id, `GATEWAY_CHOICE`, or null for nothing chosen yet. */
  chosen: string | null;
  onChoose: (value: string) => void;
  disabled: boolean;
  gatewayLine: string;
  now: number;
  keptToo?: boolean;
  /**
   * On the engine: the computer its bots run on, named in an account's state, and what opens the
   * step that sets an agent up, for a person who may. `installs`: the agents that step can put on
   * that computer now, if they aren't on it. Null on a gateway.
   */
  engine?: {
    computer: string;
    showUsedUp?: boolean;
    onSetUp?: ((agent: EngineAgentKind) => void) | undefined;
    /** The way to sign an account in, for one that is signed out. */
    signIn?: ((account: GatewayAccount) => (() => void) | undefined) | undefined;
    installs?: readonly EngineAgentKind[];
  } | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Only the engine's accounts carry a title of its own; a gateway's keep their names and groups.
  const plans =
    engine !== null && engine !== undefined && list.some((each) => each.title !== undefined);
  const groups = plans ? planGroups(list, engine.computer) : accountGroups(list, keptToo);
  // Why an account on the engine can't answer; null for one that can, and on a gateway.
  const unready = (account: GatewayAccount) =>
    engine ? newBotState(account, engine.computer) : null;
  const values = [
    ...groups.flatMap((group) =>
      group.accounts.filter((a) => unready(a) === null).map((a) => a.id),
    ),
    ...(engine ? [] : [GATEWAY_CHOICE]),
  ];
  // An agent that isn't on the computer: its Set up stands once, on the first of its accounts.
  const missing = new Map<string, string>();
  for (const { accounts: rows } of engine ? groups : [])
    for (const { id, provider, status } of rows)
      if (
        status === "not-found" &&
        !missing.has(provider) &&
        engine?.installs?.some((agent) => agent === provider)
      )
        missing.set(provider, id);
  const isMissing = (account: GatewayAccount) => missing.get(account.provider) === account.id;
  // One that waits for its free models to be chosen, or for its agent: the person who may has the
  // way there.
  const setUp = (account: GatewayAccount) =>
    isMissing(account) || (account.freeModels === "offered" && unready(account) !== null)
      ? engine?.onSetUp
      : undefined;
  // An agent too old there for any bot: its update stands once, under the first of its accounts.
  const old = new Map<string, string>();
  for (const { accounts: rows } of engine ? groups : [])
    for (const { id, provider, programNeeds } of rows)
      if (programNeeds === "runs" && !old.has(provider)) old.set(provider, id);
  // With no row that can be chosen, the first still takes the tab stop, so its state can be read.
  const stop =
    chosen && values.includes(chosen) ? chosen : (values[0] ?? groups[0]?.accounts[0]?.id);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = values.indexOf(
      (document.activeElement as HTMLElement | null)?.dataset.value ?? "",
    );
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % values.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
      next = (index - 1 + values.length) % values.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = values.length - 1;
    if (next === null) return;
    event.preventDefault();
    const value = values[next]!;
    ref.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(value)}"]`)?.focus();
    if (!disabled) onChoose(value);
  };

  const radio = (
    value: string,
    content: React.ReactNode,
    name: string,
    state: string | null,
    logo: React.ReactNode = null,
    /** Its state is said by the button beside it, or by its line. */
    quiet = false,
  ) => (
    <button
      type="button"
      className="b-choice"
      role="radio"
      aria-checked={chosen === value}
      aria-disabled={disabled || state !== null || undefined}
      aria-label={name}
      tabIndex={value === stop ? 0 : -1}
      data-value={value}
      data-state={state === null ? undefined : "unready"}
      onClick={() => !disabled && state === null && onChoose(value)}
    >
      {logo}
      {state === null || quiet ? (
        content
      ) : (
        <span className="settings-account-main">
          {content}
          <span className="settings-card-state">
            <span className="settings-card-dot" aria-hidden="true" />
            <span title={state}>{state}</span>
          </span>
        </span>
      )}
      <CheckIcon className="b-tick" />
    </button>
  );

  return (
    <div
      role="radiogroup"
      aria-label={label}
      ref={ref}
      onKeyDown={onKey}
      data-testid="account-choices"
      data-plans={plans ? "" : undefined}
    >
      {groups.map((group) => (
        <div key={group.title}>
          {group.title && group.title !== label && <h4 className="b-group">{group.title}</h4>}
          <ul className="b-choices">
            {group.accounts.map((account) => {
              const line = accountLine(account, accounts, bots, now);
              const onSetUp = setUp(account);
              const why = unready(account);
              const onSignIn = why === null || onSetUp ? undefined : engine?.signIn?.(account);
              const state =
                account.freeModels === "offered" && why !== null && !onSetUp
                  ? `${why}. ${OWNER_DOES}`
                  : why;
              const limit =
                engine?.showUsedUp && chosen === account.id ? usedUpLine(account, now) : null;
              const title = plans ? programName(account, accounts.accounts) : account.title;
              // Each plan's grey line is the plan itself, as on the Subscriptions page.
              const sub = account.namesNoPaidPlan
                ? "Needs a paid plan"
                : plans
                  ? providerPlan(account)
                  : account.detail;
              const name = (
                title !== undefined
                  ? [title, sayAlong(sub ?? undefined), limit, state]
                  : [accountName(account, accounts), line.kind, line.state?.word, line.users]
              )
                .filter(Boolean)
                .join(", ");
              // On the engine, its agent's logo beside it; a gateway's rows draw none.
              const agent = engine ? engineAgentLogo(account.provider) : null;
              return (
                <li key={account.id} className={(onSetUp ?? onSignIn) && "b-choice-set-up"}>
                  {radio(
                    account.id,
                    <AccountText
                      account={account}
                      title={title}
                      // Where a button takes the state's place, the state is its line.
                      sub={
                        onSignIn || (onSetUp && isMissing(account))
                          ? why
                          : limit
                            ? [sub, limit].filter(Boolean).join(" · ")
                            : sub
                      }
                      accounts={accounts}
                      bots={bots}
                      now={now}
                    />,
                    name,
                    state,
                    agent && <AgentLogo logo={agent} className="b-agent-logo" />,
                    onSetUp !== undefined || onSignIn !== undefined,
                  )}
                  {onSignIn && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      disabled={disabled}
                      aria-label={`Sign in to ${title ?? uncheckedAgent(account)}`}
                      onClick={onSignIn}
                    >
                      Sign in
                    </button>
                  )}
                  {onSetUp && (
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      disabled={disabled}
                      aria-label={`Set up ${uncheckedAgent(account)}`}
                      onClick={() => onSetUp(account.provider as EngineAgentKind)}
                    >
                      Set up
                    </button>
                  )}
                  {engine &&
                    (account.status === "unchecked" || awaitsLook(account, engine.computer)) && (
                      <LookAgain
                        account={account}
                        name={awaitsLook(account, engine.computer) ? title : undefined}
                        row={() =>
                          ref.current?.querySelector<HTMLElement>(
                            `[data-value="${CSS.escape(account.id)}"]`,
                          ) ?? null
                        }
                      />
                    )}
                  {old.get(account.provider) === account.id && (
                    <AgentUpdate agent={account.provider} className="b-choice-update" />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {accounts.labels && list.some((account) => !account.label) && (
        <p className="b-hint" data-testid="unlabelled-hint">
          {engine
            ? "A subscription without a label is named by its id."
            : "An account without a label is named by its id on the gateway. Settings → Accounts can label it."}
        </p>
      )}
      {!engine && (
        <ul className="b-choices b-gw">
          <li>
            {radio(
              GATEWAY_CHOICE,
              <span className="b-choice-text">
                <span className="b-choice-title">Let the gateway choose</span>
                <span className="b-choice-sub b-wrap">{gatewayLine}</span>
              </span>,
              `Let the gateway choose. ${gatewayLine}`,
              null,
            )}
          </li>
        </ul>
      )}
    </div>
  );
}

/**
 * On the engine, beside an account whose agent's program couldn't be checked, or an added one no
 * look of its own has finished on (`name`): looks again, as Refresh does; the row changes with the
 * answer. It keeps focus while it looks, and when the look finds the agent and it goes, the focus it
 * had goes to the account's row.
 */
export function LookAgain({
  account,
  name,
  row,
}: {
  account: GatewayAccount;
  /** What an added one is called: its own look is the one that is missing. */
  name?: string | undefined;
  /** The account's row, where focus goes when this goes. */
  row: () => HTMLElement | null;
}) {
  const bridge = useBridge();
  const [looking, setLooking] = useState(false);
  const self = useRef<HTMLButtonElement>(null);
  const rowNow = useRef(row);
  useLayoutEffect(() => {
    rowNow.current = row;
  });
  useLayoutEffect(() => {
    const button = self.current;
    return () => {
      // Still in the page here: focus it held would fall to the page once it goes.
      if (button !== null && button === document.activeElement)
        queueMicrotask(() => rowNow.current()?.focus());
    };
  }, []);
  return (
    <button
      ref={self}
      type="button"
      className="button"
      aria-label={`Check again for ${name ?? uncheckedAgent(account)}`}
      aria-disabled={looking || undefined}
      aria-busy={looking || undefined}
      onClick={() => {
        if (looking) return;
        setLooking(true);
        void bridge
          .invoke({
            type: "refreshAccounts",
            fresh: true,
            ...(name !== undefined && { named: true as const }),
          })
          .catch(() => {})
          .finally(() => setLooking(false));
      }}
    >
      Check again
    </button>
  );
}

/** A row that opens the account's page in Settings: its name, its state, and a chevron. */
export function AccountRow({
  account,
  accounts,
  bots,
  now,
  onOpen,
  computer,
}: {
  account: GatewayAccount;
  accounts: AccountsState;
  bots: readonly Bot[];
  now: number;
  onOpen: () => void;
  /**
   * On the engine, the computer its bots run on: an agent that couldn't be checked says so, with
   * Check again, and one whose program isn't there says where.
   */
  computer?: string | undefined;
}) {
  const state = stateWord(account, now, computer);
  const self = useRef<HTMLButtonElement>(null);
  const { label } = accountParts(account, accounts);
  // Two rows that would read alike are told apart by the plain end of the id ("home" of
  // "openai:home"), in the name; the whole id stays on the account's page, seen or spoken.
  const reads = (each: GatewayAccount) => {
    const own = accountParts(each, accounts).label;
    return `${each.provider} ${own ? labelKey(own) : ""}`;
  };
  const twin = accounts.accounts.some(
    (other) => other.id !== account.id && reads(other) === reads(account),
  );
  const end = twin ? account.id.slice(account.id.indexOf(":") + 1) : null;
  const part = label && end ? `${label} · ${end}` : (label ?? end);
  const name = `${providerName(account.provider)}${part ? ` · ${part}` : ""}`;
  // Said in full to a screen reader: its kind, its state and who uses it; the row shows less.
  const line = accountLine(account, accounts, bots, now);
  // An account the engine names in its own words, its title and line, is drawn in them, as New
  // bot draws it.
  const own = account.title !== undefined;
  const spoken = (
    own
      ? [account.title, sayAlong(account.detail), state.word]
      : [name, line.kind, line.state?.word, line.users]
  )
    .filter(Boolean)
    .join(", ");
  const logo = KNOWN_PROVIDERS.find((each) => each.providers.includes(account.provider))?.logo;
  // An account through Claude Code or Codex shows that program's logo.
  const agent = engineAgentLogo(account.provider);
  return (
    <li>
      <button
        type="button"
        className="b-choice"
        ref={self}
        data-account={account.id}
        aria-label={`${spoken}. Open.`}
        onClick={onOpen}
      >
        {agent ? (
          <AgentLogo logo={agent} className="b-agent-logo" />
        ) : (
          <ProviderLogo logo={logo ?? null} name={providerName(account.provider)} />
        )}
        {/* Its provider, then its label and who uses it: the id is on its page, not on the list
            (no machine words). */}
        {/* Its text and state on one line; where they don't fit, the state goes under the text. */}
        <span className="settings-account-main">
          <span className="b-choice-text">
            <span className="b-choice-title" title={own ? account.title : name}>
              <span className="b-choice-name">
                {own ? account.title : providerName(account.provider)}
              </span>
            </span>
            <span className="b-choice-sub">
              {own ? account.detail : part ? `${part} · ${line.users}` : line.users}
            </span>
          </span>
          <StateDot tone={state.tone ?? "ok"} word={state.word} />
        </span>
        <ChevronIcon />
      </button>
      {computer !== undefined && account.status === "unchecked" && (
        <LookAgain account={account} row={() => self.current} />
      )}
    </li>
  );
}
