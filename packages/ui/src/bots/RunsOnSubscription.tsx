// On the engine, a bot's Runs on row: its agent and subscription, and the tightest limit left on
// it. Pressing it opens a sheet with every subscription and what is left on each; one press moves
// the bot, from its next message.

import {
  withModelsOf,
  type AccountsState,
  type BotBinding,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { useState } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useNow } from "../usage/parts.tsx";
import { needsYes } from "./decides-itself.ts";
import { DecidesItselfConfirm } from "./DecidesItself.tsx";
import { Dialog } from "./Dialog.tsx";
import { moveLine } from "./rule-words.ts";
import {
  agentName,
  limitLine,
  openLabel,
  providerName,
  providerPlan,
  RUNS_ON_WORDS as W,
  signedOut,
  signedOutLine,
  subscriptionGroups,
} from "./runs-on-words.ts";
import { firstModel, stateWord } from "./words.ts";

/**
 * The line under a subscription: its program not on the computer, signed out, else its limit;
 * amber when it needs the person.
 */
export function useSubscriptionLine(): (
  account: GatewayAccount,
  bots: number,
) => { text: string; warn: boolean } | null {
  const { usage, connection } = useClawtrateState();
  const limits = usage?.limits.providers;
  const now = useNow();
  return (account, bots) => {
    if (account.status === "not-found")
      return {
        text: stateWord(account, now, connection.computer ?? "this computer").word,
        warn: true,
      };
    if (signedOut(account)) return { text: signedOutLine(bots), warn: true };
    const limit = limitLine(account, limits, now);
    return limit === null ? null : { text: limit.text, warn: limit.low };
  };
}

/** The bot's Runs on row, in a fact block. */
export function SubscriptionRow({
  account,
  bindings,
  siblings,
  onOpen,
}: {
  account: GatewayAccount | null;
  bindings: readonly BotBinding[];
  /** Every subscription, so the agent's own is never named like a named one. */
  siblings: readonly GatewayAccount[];
  onOpen: () => void;
}) {
  const lineOf = useSubscriptionLine();
  const line =
    account && lineOf(account, bindings.filter((each) => each.account === account.id).length);
  const logo = account ? engineAgentLogo(account.provider) : null;
  const name = account ? providerName(account, siblings) : null;
  return (
    <div>
      <button
        type="button"
        className="b-open"
        data-bs="subscription"
        aria-label={openLabel([W.row, name, line?.text])}
        onClick={onOpen}
      >
        {/* "Runs on", then what it runs on (beside it, or under it when narrow), then the limit. */}
        <span className="b-open-body b-runs-on">
          <span className="b-row-main">
            <span>{W.row}</span>
          </span>
          {name && (
            <span className="b-open-value">
              {logo && <AgentLogo logo={logo} className="b-value-logo" />}
              <span>{name}</span>
            </span>
          )}
          {line && (
            <small className="b-runs-on-line" data-tone={line.warn ? "warn" : undefined}>
              {line.text}
            </small>
          )}
        </span>
        <ChevronIcon />
      </button>
    </div>
  );
}

/** Every subscription with what is left on it; pressing one moves the bot onto it. */
export function RunsOnSheet({
  botId,
  botName,
  binding,
  accounts,
  connection,
  admin,
  announce,
  onClose,
  chosen = true,
}: {
  botId: string;
  botName: string;
  binding: BotBinding;
  accounts: AccountsState;
  connection: ConnectionState;
  admin: boolean;
  announce: (text: string) => void;
  onClose: () => void;
  /**
   * False for a bot back from a machine with none chosen here: what it was left on is no choice,
   * so nothing shows chosen, and pressing that one chooses it too.
   */
  chosen?: boolean;
}) {
  const bridge = useBridge();
  const lineOf = useSubscriptionLine();
  const state = useClawtrateState();
  const bot = state.bots.find((each) => each.id === botId);
  // Said before the press that puts it there: the bot doesn't run where it can't ask first.
  const cantAsk = (agent: string) =>
    bot && connection.askFirst && !(chosen && agent === binding.provider)
      ? moveLine(bot, agent, connection.askFirst.on, botName)
      : null;
  // Why the bot can't have the subscription: only bots on some models can use a Google account.
  const held = (account: GatewayAccount, of = bot) =>
    account.noGoogle && !(chosen && account.id === binding.account)
      ? (of?.google?.agents?.[account.provider] ?? of?.google?.choice)
      : undefined;
  const [moving, setMoving] = useState<string | null>(null);
  // The subscription pressed that needs a yes first (`DecidesItselfConfirm`).
  const [asking, setAsking] = useState<GatewayAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Where the list shown was read: a move goes with its stamp.
  const shownOn = accounts.readOn ?? shownStamp(connection);
  const move = async (account: GatewayAccount, yes = false) => {
    if (moving !== null || (chosen && account.id === binding.account)) return;
    // Held since the question opened: the question goes, and the row says why.
    if (held(account) !== undefined) return setAsking(null);
    if (!yes && needsYes(state, bot, account.provider)) return setAsking(account);
    setMoving(account.id);
    setError(null);
    // The same agent keeps the bot's model; another starts on that agent's own default.
    const offered = withModelsOf(accounts, account.id);
    const only = bot?.google?.choice !== undefined;
    const same =
      account.provider === binding.provider &&
      !(only && offered.models.some((each) => each.id === binding.model && each.noGoogle));
    try {
      await bridge.invoke({
        type: "changeBotAccount",
        botId,
        account: account.id,
        provider: account.provider,
        model:
          (same ? binding.model : null) ?? firstModel(offered, account.provider, false, only) ?? "",
        effort: same ? binding.effort : null,
        ...(yes && { withoutAsking: account.provider }),
        stamp: await screenStamp(bridge, shownOn),
      });
      announce(`${botName} now runs on ${providerName(account, accounts.accounts)}`);
      onClose();
    } catch (failure) {
      setMoving(null);
      const now = bridge.getState();
      const moved = now.bots.find((each) => each.id === botId);
      // Set to ask first since this was drawn: it asks now.
      if (!yes && held(account, moved) === undefined && needsYes(now, moved, account.provider))
        return setAsking(account);
      setAsking(null);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <Dialog kind="create" labelledBy="b-runs-on-title" onClose={onClose} testId="runs-on">
      <div className="b-sheet" aria-busy={moving !== null}>
        <header className="b-head">
          <h2 id="b-runs-on-title" tabIndex={-1}>
            {W.sheetTitle(botName)}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          {subscriptionGroups(accounts.accounts).map((group) => {
            const program = agentName(group.accounts[0]!);
            const changes = group.agent !== binding.provider;
            const changeId = `b-runs-on-change-${group.agent}`;
            const stops = cantAsk(group.agent);
            const stopsId = `b-runs-on-stops-${group.agent}`;
            return (
              <div
                key={group.agent}
                role="radiogroup"
                aria-labelledby={`b-runs-on-${group.agent}`}
                aria-describedby={changes && !bot?.arriving ? changeId : undefined}
              >
                <h4 className="b-group" id={`b-runs-on-${group.agent}`}>
                  {program}
                  {changes && " · Uses its default model"}
                </h4>
                {changes && !bot?.arriving && (
                  <p className="b-hint" id={changeId}>
                    {W.programChange(program, botName, bot?.tasksWithModel)}
                  </p>
                )}
                {stops && (
                  <p className="b-hint" id={stopsId}>
                    {stops}
                  </p>
                )}
                <ul className="b-choices">
                  {group.accounts.map((account) => {
                    const plan = providerPlan(account);
                    const bots = accounts.bindings.filter((each) => each.account === account.id);
                    const line = lineOf(account, bots.length);
                    // Its plan, then what is left.
                    const parts = [plan, line?.text ?? null];
                    const shown = parts.filter(Boolean).join(" · ");
                    const logo = engineAgentLogo(account.provider);
                    const current = chosen && account.id === binding.account;
                    const why = held(account);
                    return (
                      <li key={account.id}>
                        <button
                          type="button"
                          className="b-choice"
                          role="radio"
                          aria-checked={current}
                          aria-describedby={stops ? stopsId : undefined}
                          aria-disabled={!admin || why !== undefined || undefined}
                          data-held={why === undefined ? undefined : ""}
                          data-account={account.id}
                          data-b-focus={current ? "" : undefined}
                          onClick={() => {
                            if (admin) void move(account);
                          }}
                        >
                          {logo && <AgentLogo logo={logo} className="b-agent-logo" />}
                          <span className="b-choice-text">
                            <span className="b-choice-title">
                              <span className="b-choice-name">
                                {providerName(account, accounts.accounts)}
                              </span>
                            </span>
                            {shown && (
                              <span className="b-choice-sub">
                                {line?.warn ? (
                                  <>
                                    {plan ? `${plan} · ` : ""}
                                    <span data-tone="warn">{line.text}</span>
                                  </>
                                ) : (
                                  shown
                                )}
                              </span>
                            )}
                            {why && <span className="b-choice-sub b-wrap">{why}</span>}
                          </span>
                          <CheckIcon className="b-tick" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {error && (
            <p className="b-field-error" role="alert">
              {error}
            </p>
          )}
          {/* One whose move here hasn't ended goes to none of these yet. */}
          {!bot?.arriving && <p className="b-hint">{W.moves(botName)}</p>}
        </div>
      </div>
      {asking && (
        <DecidesItselfConfirm
          bot={botName}
          agent={asking.provider}
          subscription={providerName(asking, accounts.accounts)}
          busy={moving !== null}
          onChange={() => void move(asking, true)}
          onCancel={() => setAsking(null)}
        />
      )}
    </Dialog>
  );
}
