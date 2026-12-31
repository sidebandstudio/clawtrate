// On the engine, where a reply would be when a first message couldn't go for want of a paid plan:
// what the program said, and the program that can go on instead. The first press opens the bot's
// Runs on with that one chosen, or its setup; the bot moves only there. The card's own Try again sends
// the message, once: before a move on the plan it ran on, which may be paid for all the same, and
// after one on the new plan. Nothing moves, runs or costs by itself.
import type { AccountsState, BotBinding, ConnectionState, GatewayAccount } from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import type { RunNowParts } from "../routines/RunNow.tsx";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import { NO_PLAN_WORDS as N, type WayOn } from "./no-plan.ts";
import { requestProvidersPage } from "./providers-page.ts";
import { RunsOnSheet } from "./RunsOnSubscription.tsx";
import { agentName, providerName, RUNS_ON_WORDS as W } from "./runs-on-words.ts";
import { type Retry, SendsAll } from "./UsedUp.tsx";
import { ENGINE_AGENT_NAMES } from "./words.ts";

export function NoPlan({
  runId,
  chat,
  botName,
  from,
  binding,
  accounts,
  connection,
  way,
  retry,
  retryUpdate,
  runNow,
  sendsAll,
  help,
}: {
  runId: string;
  chat: string | undefined;
  botName: string;
  /** The subscription the run ran on. */
  from: GatewayAccount;
  binding: BotBinding;
  accounts: AccountsState;
  connection: ConnectionState;
  /** Null once the bot runs on another. */
  way: WayOn | null;
  retry: Retry | null;
  retryUpdate: ReactNode;
  runNow?: RunNowParts | undefined;
  /** What is said by its Try again (`SendsAll`). */
  sendsAll?: string | undefined;
  help: ReactNode;
}) {
  const [asking, setAsking] = useState<GatewayAccount | null>(null);
  const movedTo =
    binding.account === from.id
      ? undefined
      : accounts.accounts.find((each) => each.id === binding.account);
  const again = !retryUpdate ? retry : null;
  const tryAgain = again && !again.refusing && (
    <button
      ref={again.button}
      type="button"
      className="button"
      data-size="sm"
      data-variant={movedTo && !runNow?.button ? "primary" : undefined}
      disabled={again.busy || again.held === true}
      onClick={again.send}
    >
      {again.word}
    </button>
  );
  const press = () => {
    if (way?.kind === "move") setAsking(way.to);
    else if (way) requestAgentsPage(way.agent);
  };
  return (
    <div className="card fr-notice" data-testid="no-plan" data-run={runId}>
      <p className="fr-name">
        {movedTo
          ? W.nowRunsOn(botName, providerName(movedTo, accounts.accounts))
          : FIRST_RUN_WORDS.cantAnswer(botName)}
      </p>
      {!movedTo && <p className="fr-line">{N.line}</p>}
      {again?.error && (
        <p className="fr-line" role="alert">
          {again.error}
        </p>
      )}
      {retryUpdate && <p className="fr-line">{retryUpdate}</p>}
      {tryAgain && <SendsAll words={sendsAll} className="fr-line" />}
      {again?.atLimit}
      {runNow?.button && <div className="fr-acts">{runNow.button}</div>}
      {runNow?.under}
      {movedTo && tryAgain && <div className="fr-acts">{tryAgain}</div>}
      {!movedTo && way && (
        <div className="fr-acts">
          <button
            type="button"
            className="button"
            data-size="sm"
            data-variant="primary"
            data-testid="way-on"
            onClick={press}
          >
            {W.goOnWith(way.kind === "move" ? agentName(way.to) : ENGINE_AGENT_NAMES.codex!)}
          </button>
          {tryAgain}
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => requestProvidersPage(from.id)}
          >
            {W.viewInProviders}
          </button>
          {help}
        </div>
      )}
      {asking && !movedTo && (
        <RunsOnSheet
          botId={binding.botId}
          botName={botName}
          binding={binding}
          accounts={accounts}
          connection={connection}
          admin={connection.status === "connected" && connection.canManage}
          announce={() => {}}
          onClose={() => setAsking(null)}
          chat={chat}
          to={asking}
        />
      )}
    </div>
  );
}
