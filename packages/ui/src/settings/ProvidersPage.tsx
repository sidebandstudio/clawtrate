// Settings › Providers on the engine, its list. Subscriptions: each with its agent's logo, its name,
// its plan or what it needs (in words, amber), Default where its agent's new bots start, and the
// faces of the bots on it; its page is behind its chevron. Last there, Claude Code or Codex where
// its program isn't on the computer, with Set up. Bots: each with its label and the subscription it
// runs on, which its row changes in the sheet the bot's own settings open. Last, a way to Usage.

import type { AccountsState, Bot, ConnectionState, GatewayAccount } from "@clawtrate/core";
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { featureUpdate } from "../feature-update.tsx";
import { runsComputer } from "../access.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { ChevronIcon, TrendIcon } from "../icons.tsx";
import { LookAgain } from "../bots/AccountChoices.tsx";
import { GetHelpButton } from "../help-context.tsx";
import { StateDot } from "../bots/parts.tsx";
import { RunsOnSheet } from "../bots/RunsOnSubscription.tsx";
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
  stillRunning,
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

/** A computer-wide choice, even when the person left setup without creating a bot. */
export function FreeModelChoice({ announce }: { announce: (text: string) => void }) {
  const { connection, freeModelChoice } = useClawtrateState();
  const bridge = useBridge();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!freeModelChoice || !connection.engine || !connection.canManage || !runsComputer(connection))
    return null;
  const computer = connection.computer ?? "this computer";
  const reset = async () => {
    setSaving(true);
    setFailed(false);
    try {
      const stamp = await screenStamp(bridge, shownStamp(connection));
      await bridge.send({ type: "resetFreeModels", stamp });
      announce(`Clawtrate will ask before another bot uses OpenCode's free models on ${computer}.`);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const update = freeModelChoice === "legacy" ? featureUpdate("provider", computer) : null;
  return (
    <SettingsGroup
      foot={failed && <span role="alert">Couldn't change this choice. Try again.</span>}
    >
      <SettingsCard>
        <SettingsRow
          agent="opencode"
          title="OpenCode's free models"
          line={
            update?.line ??
            `New bots on ${computer} can use these models. Existing bots keep their settings.`
          }
          testId="free-models-choice"
          beside={
            update?.button ?? (
              <button
                type="button"
                className="button"
                disabled={saving || connection.status !== "connected"}
                onClick={() => void reset()}
              >
                Ask again for new bots
              </button>
            )
          }
        />
      </SettingsCard>
    </SettingsGroup>
  );
}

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
  missing,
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
  /** The row of each agent that isn't on the computer, with its Set up; false where none may. */
  missing: readonly ReactElement[] | false;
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
          {missing && missing.map((row) => <li key={row.key}>{row}</li>)}
        </ul>
      </SettingsGroup>
      <FreeModelChoice key={connection.target} announce={announce} />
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
        data-signed-in={signedInDot(signIn) || undefined}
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
            <span className={unchecked ? "b-choice-sub b-wrap" : "b-choice-sub"}>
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
      {unchecked && (
        <>
          <LookAgain account={account} row={() => self.current} />
          {/* One that doesn't start has it on the page its Set up, `beside`, opens. */}
          {!(account.doesntStart && beside) && <GetHelpButton size={null} quiet={false} />}
        </>
      )}
      {beside}
    </li>
  );
}

/**
 * Each bot with its label and what it runs on. Pressing one opens the sheet its own settings open,
 * which moves it from the next message on; one that works on another computer says so, and is changed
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

/** A bot's row: its face, its name, its label, and what it runs on or where it works. */
function BotRow({
  bot,
  accounts,
  away,
  onOpen,
}: {
  bot: Bot;
  accounts: AccountsState;
  /** The other computer it works on, by name. */
  away: string | undefined;
  onOpen: () => void;
}) {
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
  // While a job of it still runs where it moved from, its line says so in place of its label.
  const { tasksByBot } = useClawtrateState();
  const still =
    account && bot.worksOn === undefined
      ? stillRunning(bot.jobsOn, tasksByBot[bot.id] ?? [], account, accounts.accounts)
      : null;
  const face = <Avatar bot={bot} className="providers-bot-face" />;
  const testId = `providers-bot-${bot.id}`;
  // Changed here only where the sheet can: on this computer, with its subscription read.
  if (binding === undefined || bot.worksOn !== undefined)
    return (
      <SettingsRow icon={face} title={bot.name} line={bot.theme} testId={testId}>
        {value && <span>{value}</span>}
      </SettingsRow>
    );
  return (
    <SettingsOpenRow
      icon={face}
      title={bot.name}
      line={still ?? bot.theme}
      value={value && <span>{value}</span>}
      onOpen={onOpen}
      testId={testId}
    />
  );
}
