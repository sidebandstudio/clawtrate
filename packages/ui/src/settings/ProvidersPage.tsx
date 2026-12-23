// Settings › Providers on the engine, its list. Subscriptions: each with its agent's logo, its name,
// its plan or what it needs (in words, amber), Default where its agent's new bots start, and the
// faces of the bots on it; its page is behind its chevron. Bots: each with its job in a line and the
// subscription it runs on, which its row changes in the sheet the bot's own settings open. Last, a
// way to Usage.

import {
  isJobDocument,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { ChevronIcon, TrendIcon } from "../icons.tsx";
import { LookAgain } from "../bots/AccountChoices.tsx";
import { StateDot } from "../bots/parts.tsx";
import { personalityExcerpt } from "../bots/Personality.tsx";
import { RunsOnSheet } from "../bots/RunsOnSubscription.tsx";
import { readBotJob, useJobSave } from "../bots/setup-ask.ts";
import { offerScope } from "../bots/setup-offers.ts";
import {
  botsOn,
  botsWord,
  isAgentsOwn,
  openLabel,
  providerName,
  providerPlan,
  providerRowState,
  RUNS_ON_WORDS,
  signedInDot,
  startsHereSaid,
  usedUpLine,
} from "../bots/runs-on-words.ts";
import { WORKS_ON_WORDS } from "../bots/works-on-words.ts";
import {
  AgentTile,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";
import "./providers-page.css";

export const PROVIDERS_WORDS = {
  subscriptions: "Subscriptions",
  bots: "Bots",
  /** Beside the subscription its agent's new bots start on. */
  default: "Default",
  defaultLine: "The default applies to new bots. Each bot uses its own selected account.",
  /** Where a subscription has no bot on it. */
  none: "No bots",
  usage: "View all usage",
  /** At the title: opens the page that adds a subscription. */
  add: "Add account",
  /** More bots on a subscription than its faces show. */
  more: (count: number) => `+${count}`,
} as const;

/** The faces a subscription's row shows before it counts the rest. */
const FACES = 3;

/**
 * The list: the subscriptions, then the bots, then the way to Usage. `beside` is what a row holds
 * besides itself: Confirm for a moved folder, Sign in for a signed-out one.
 */
export function ProvidersList({
  rows,
  accounts,
  bots,
  connection,
  now,
  announce,
  onOpen,
  beside,
  onUsage,
}: {
  rows: readonly GatewayAccount[];
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  now: number;
  announce: (text: string) => void;
  onOpen: (account: string) => void;
  beside: (account: GatewayAccount) => ReactNode;
  /** Opens Usage; absent where there is none. */
  onUsage?: (() => void) | undefined;
}) {
  const computer = connection.computer ?? "this computer";
  const defaults = rows.some((each) => startsHereSaid(each, accounts.accounts));
  return (
    <SettingsPage>
      {/* Its own card, not the shared one: each row keeps its Sign in, Confirm or Check again
          under it, and the list's ids, names and order for the links that come back to it. */}
      <SettingsGroup
        heading={PROVIDERS_WORDS.subscriptions}
        foot={defaults ? PROVIDERS_WORDS.defaultLine : null}
      >
        <ul className="b-choices providers-card" data-testid="providers">
          {rows.map((each) => (
            <ProviderRow
              key={each.id}
              account={each}
              siblings={accounts.accounts}
              on={botsOn(each, accounts.bindings)}
              bots={bots}
              computer={computer}
              now={now}
              onOpen={() => onOpen(each.id)}
              beside={beside(each)}
            />
          ))}
        </ul>
      </SettingsGroup>
      {bots.length > 0 && (
        <BotRows bots={bots} accounts={accounts} connection={connection} announce={announce} />
      )}
      {onUsage && (
        <div className="b-actions providers-actions">
          <button type="button" className="button" data-bs="view-usage" onClick={onUsage}>
            <TrendIcon />
            {PROVIDERS_WORDS.usage}
          </button>
        </div>
      )}
    </SettingsPage>
  );
}

/**
 * A subscription's row: its logo, its name with Default where its agent's new bots start, then its
 * plan, or what `providerRowState` says when it needs something; at its end, the faces of its bots,
 * with Confirm beside it when its folder moved or changed, or Sign in when signed out.
 */
export function ProviderRow({
  account,
  siblings,
  on,
  bots,
  computer,
  now,
  onOpen,
  beside,
}: {
  account: GatewayAccount;
  /** Every subscription, so the agent's own is never named like a named one. */
  siblings: readonly GatewayAccount[];
  /** The ids of the bots on it, as the record binds them. */
  on: readonly string[];
  /** The bots the faces are drawn from. */
  bots: readonly Bot[];
  /** The computer its bots run on, where a program that isn't there is said to be missing. */
  computer: string;
  /** When its used-up mark is judged. */
  now: number;
  onOpen: () => void;
  beside: ReactNode;
}) {
  const self = useRef<HTMLButtonElement>(null);
  const name = providerName(account, siblings);
  const unchecked = isAgentsOwn(account) && account.status === "unchecked";
  const usedUp = usedUpLine(account, now);
  const { line, warn, usual, signIn } = providerRowState(
    account,
    siblings,
    on.length,
    computer,
    now,
  );
  const isDefault = startsHereSaid(account, siblings);
  // As it usually is, the line is its plan: its bots are its faces, and where new bots start is
  // its Default.
  const plan = providerPlan(account);
  const shown = usual ? plan : line;
  const said = usual
    ? [plan, botsWord(on.length), isDefault ? RUNS_ON_WORDS.startsHere : null]
        .filter(Boolean)
        .join(" · ")
    : line;
  const faces = on.flatMap((id) => bots.find((bot) => bot.id === id) ?? []).slice(0, FACES);
  const more = on.length - faces.length;
  return (
    <li>
      <button
        type="button"
        className="b-choice providers-row"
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
        // Its whole line, its bots and where new bots start said in words.
        aria-label={openLabel([name, said, signedInDot(signIn) ? RUNS_ON_WORDS.signedIn : null])}
        onClick={onOpen}
      >
        <AgentTile agent={account.provider} />
        <span className="b-choice-text">
          <span className="b-choice-title">
            <span className="b-choice-name">{name}</span>
            {isDefault && <span className="providers-tag">{PROVIDERS_WORDS.default}</span>}
          </span>
          {shown && (
            <span className="b-choice-sub">
              {warn ? <span data-tone="warn">{shown}</span> : shown}
            </span>
          )}
        </span>
        {signedInDot(signIn) && <StateDot tone="ok" word={RUNS_ON_WORDS.signedIn} />}
        <span className="providers-faces" aria-hidden="true">
          {on.length === 0 ? (
            <span className="providers-none">{PROVIDERS_WORDS.none}</span>
          ) : (
            <>
              {faces.map((bot) => (
                <span className="providers-face" key={bot.id}>
                  <Avatar bot={bot} />
                </span>
              ))}
              {more > 0 && (
                <span className="providers-face providers-more">{PROVIDERS_WORDS.more(more)}</span>
              )}
            </>
          )}
        </span>
        <ChevronIcon />
      </button>
      {unchecked && <LookAgain account={account} row={() => self.current} />}
      {beside}
    </li>
  );
}

/**
 * Each bot with its job and what it runs on. Pressing one opens the sheet its own settings open,
 * which moves it from its next task; one that works on another computer says so, and is changed
 * there, from its own settings.
 */
function BotRows({
  bots,
  accounts,
  connection,
  announce,
}: {
  bots: readonly Bot[];
  accounts: AccountsState;
  connection: ConnectionState;
  announce: (text: string) => void;
}) {
  const { workMachines = [] } = useClawtrateState();
  // The bot whose sheet is open, by id: drawn from the bots as they are now, and closed once it
  // is gone or can no longer be moved from here.
  const [moving, setMoving] = useState<string | null>(null);
  const shown = moving === null ? undefined : bots.find((bot) => bot.id === moving);
  const binding =
    shown === undefined ? undefined : accounts.bindings.find((each) => each.botId === shown.id);
  const open = shown !== undefined && binding !== undefined && shown.worksOn === undefined;
  if (moving !== null && !open) setMoving(null);
  return (
    <SettingsGroup heading={PROVIDERS_WORDS.bots}>
      <SettingsCard testId="providers-bots">
        {bots.map((bot) => (
          <BotRow
            key={bot.id}
            bot={bot}
            accounts={accounts}
            connection={connection}
            away={
              bot.worksOn === undefined
                ? undefined
                : workMachines.find((each) => each.id === bot.worksOn)?.name
            }
            onOpen={() => setMoving(bot.id)}
          />
        ))}
      </SettingsCard>
      {open && (
        <RunsOnSheet
          botId={shown.id}
          botName={shown.name}
          binding={binding}
          accounts={accounts}
          connection={connection}
          admin={connection.canManage}
          announce={announce}
          onClose={() => setMoving(null)}
          chosen={shown.needsSubscription !== true}
        />
      )}
    </SettingsGroup>
  );
}

/** A bot's row: its face, its name, its job's line, and what it runs on or where it works. */
function BotRow({
  bot,
  accounts,
  connection,
  away,
  onOpen,
}: {
  bot: Bot;
  accounts: AccountsState;
  connection: ConnectionState;
  /** The other computer it works on, by name. */
  away: string | undefined;
  onOpen: () => void;
}) {
  const job = useJobLine(bot, connection);
  const binding = accounts.bindings.find((each) => each.botId === bot.id);
  const account =
    binding?.account == null
      ? undefined
      : accounts.accounts.find((each) => each.id === binding.account);
  const value =
    away !== undefined
      ? `${WORKS_ON_WORDS.row} ${away}`
      : bot.needsSubscription
        ? WORKS_ON_WORDS.choose
        : account
          ? providerName(account, accounts.accounts)
          : undefined;
  const face = <Avatar bot={bot} className="providers-bot-face" />;
  const testId = `providers-bot-${bot.id}`;
  // Changed here only where the sheet can: on this computer, with its subscription read.
  if (binding === undefined || bot.worksOn !== undefined)
    return (
      <SettingsRow icon={face} title={bot.name} line={job ?? undefined} testId={testId}>
        {value && <span>{value}</span>}
      </SettingsRow>
    );
  return (
    <SettingsOpenRow
      icon={face}
      title={bot.name}
      line={job ?? undefined}
      value={value && <span>{value}</span>}
      onOpen={onOpen}
      testId={testId}
    />
  );
}

/** A job as its row says it: its first line with words in it; null for none. */
export function jobLine(job: string | null | undefined): string | null {
  return (
    job
      ?.split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? null
  );
}

/**
 * A bot's job as its row says it, read as its own settings read it: as the row is drawn, again on
 * each connection, when the bot changes it from a chat, and when it is saved here; a failed read
 * is asked again a few times. An answer for an older connection is dropped. A full personality
 * shows its first paragraph, as its settings show it.
 */
function useJobLine(bot: Bot, connection: ConnectionState): string | null {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const at = connection.connectedAt;
  const saves = useJobSave(bot.id, offerScope(connection));
  const instructionsRev = bot.instructionsRev ?? 0;
  const [read, setRead] = useState<{ botId: string; at: number | null; job: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!online) return;
    return readBotJob(bridge, bot.id, ({ job }) => setRead({ botId: bot.id, at, job }));
  }, [bridge, bot.id, at, online, instructionsRev, saves]);
  const job = read?.botId === bot.id && read.at === at ? read.job : null;
  const engine = connection.engine === true;
  return useMemo(() => jobShown(job, engine), [job, engine]);
}

/**
 * What a bot's row says of its job: on the engine a full personality's first paragraph, as the
 * bot's settings show it; else the job's first line.
 */
export function jobShown(job: string | null, engine: boolean): string | null {
  if (job === null) return null;
  return engine && isJobDocument(job) ? personalityExcerpt(job) : jobLine(job);
}
