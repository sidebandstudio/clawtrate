// The account choices (bots.md sections 4 and 11): one radio group, in
// blocks, subscriptions first, and last, set apart, "Let the gateway choose".
// One tab stop: the chosen row, or the first when none is; arrows move and
// choose; Home and End go to the ends; Space or Enter chooses.

import { type AccountsState, type Bot, type GatewayAccount } from "@clawtrate/core";
import { useRef, type KeyboardEvent } from "react";
import { CheckIcon, ChevronIcon } from "../icons.tsx";
import { ProviderLogo } from "./logos/ProviderLogo.tsx";
import { StateDot } from "./parts.tsx";
import { KNOWN_PROVIDERS } from "./provider-tiles.ts";
import {
  accountGroups,
  accountLine,
  accountName,
  accountParts,
  GATEWAY_CHOICE,
  providerName,
  stateWord,
} from "./words.ts";

export { GATEWAY_CHOICE } from "./words.ts";

export function AccountTitle({
  account,
  accounts,
  shown,
}: {
  account: GatewayAccount;
  accounts: Pick<AccountsState, "labels" | "accounts">;
  shown?: readonly GatewayAccount[];
}) {
  const { label, id } = accountParts(account, accounts, shown);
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
  accounts,
  shown,
  bots,
  now,
}: {
  account: GatewayAccount;
  accounts: AccountsState;
  shown: readonly GatewayAccount[];
  bots: readonly Bot[];
  now: number;
}) {
  const line = accountLine(account, accounts, bots, now);
  return (
    <span className="b-choice-text">
      <span className="b-choice-title" title={accountName(account, accounts, shown)}>
        <AccountTitle account={account} accounts={accounts} shown={shown} />
      </span>
      <span className="b-choice-sub">
        {line.kind}
        {line.state && (
          <>
            {" · "}
            <span data-tone={line.state.tone ?? undefined}>{line.state.word}</span>
          </>
        )}
        {" · "}
        {line.users}
      </span>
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
}) {
  const ref = useRef<HTMLDivElement>(null);
  const groups = accountGroups(list, keptToo);
  const shown = groups.flatMap((group) => group.accounts);
  const values = [...shown.map((a) => a.id), GATEWAY_CHOICE];
  const stop = chosen && values.includes(chosen) ? chosen : values[0];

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

  const radio = (value: string, content: React.ReactNode, name: string) => (
    <button
      type="button"
      className="b-choice"
      role="radio"
      aria-checked={chosen === value}
      aria-disabled={disabled || undefined}
      aria-label={name}
      tabIndex={value === stop ? 0 : -1}
      data-value={value}
      onClick={() => !disabled && onChoose(value)}
    >
      {content}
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
    >
      {groups.map((group) => (
        <div key={group.title}>
          <h4 className="b-group">{group.title}</h4>
          <ul className="b-choices">
            {group.accounts.map((account) => {
              const line = accountLine(account, accounts, bots, now);
              const name = [
                accountName(account, accounts, shown),
                line.kind,
                line.state?.word,
                line.users,
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <li key={account.id}>
                  {radio(
                    account.id,
                    <AccountText
                      account={account}
                      accounts={accounts}
                      shown={shown}
                      bots={bots}
                      now={now}
                    />,
                    name,
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {accounts.labels &&
        shown.some(
          (account) => !account.label && accountParts(account, accounts, shown).id !== null,
        ) && (
          <p className="b-hint" data-testid="unlabelled-hint">
            An account without a label is named by its id on the gateway. Settings → Accounts can
            label it.
          </p>
        )}
      <ul className="b-choices b-gw">
        <li>
          {radio(
            GATEWAY_CHOICE,
            <span className="b-choice-text">
              <span className="b-choice-title">Let the gateway choose</span>
              <span className="b-choice-sub b-wrap">{gatewayLine}</span>
            </span>,
            `Let the gateway choose. ${gatewayLine}`,
          )}
        </li>
      </ul>
    </div>
  );
}

/** A row that opens the account's page in Settings: its name, its state, and a chevron. */
export function AccountRow({
  account,
  accounts,
  shown,
  bots,
  now,
  onOpen,
}: {
  account: GatewayAccount;
  accounts: AccountsState;
  shown?: readonly GatewayAccount[];
  bots: readonly Bot[];
  now: number;
  onOpen: () => void;
}) {
  const state = stateWord(account, now);
  const { label, id } = accountParts(account, accounts, shown);
  // Two rows that would read alike are told apart by the plain end of the id ("home" of
  // "openai:home"), in the name; the whole id stays on the account's page, seen or spoken.
  const end = id ? id.slice(id.indexOf(":") + 1) : null;
  const part = label && end ? `${label} · ${end}` : (label ?? end);
  const name = `${providerName(account.provider)}${part ? ` · ${part}` : ""}`;
  // Said in full to a screen reader: its kind, its state and who uses it; the row shows less.
  const line = accountLine(account, accounts, bots, now);
  const spoken = [name, line.kind, line.state?.word, line.users].filter(Boolean).join(", ");
  const logo = KNOWN_PROVIDERS.find((each) => each.providers.includes(account.provider))?.logo;
  return (
    <li>
      <button
        type="button"
        className="b-choice"
        data-account={account.id}
        aria-label={`${spoken}. Open.`}
        onClick={onOpen}
      >
        <ProviderLogo logo={logo ?? null} name={providerName(account.provider)} />
        {/* Its provider, then its label and who uses it: the id is on its page, not on the list
            (no machine words). */}
        {/* Its text and state on one line; where they don't fit, the state goes under the text. */}
        <span className="settings-account-main">
          <span className="b-choice-text">
            <span className="b-choice-title" title={name}>
              <span className="b-choice-name">{providerName(account.provider)}</span>
            </span>
            <span className="b-choice-sub">{part ? `${part} · ${line.users}` : line.users}</span>
          </span>
          <StateDot tone={state.tone ?? "ok"} word={state.word} />
        </span>
        <ChevronIcon />
      </button>
    </li>
  );
}
