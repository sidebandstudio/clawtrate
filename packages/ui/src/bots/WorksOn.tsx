// On the engine, a bot's "Where it works": Works on, the machine its agent program runs on, and Runs
// on, a subscription signed in there. Choosing another machine moves nothing: it opens a sheet that
// lists what is signed in there, as that machine said, and only Move moves the bot, from its next
// task. A sign-in there is its own, whatever its name: nothing is chosen by a matching one.

import type { AccountsState, Bot, ConnectionState, WorkMachine } from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { useBridge } from "../bridge.tsx";
import { computerLabel, machineName } from "../format.ts";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Dialog } from "./Dialog.tsx";
import { Select } from "./parts.tsx";
import { requestBotSettings } from "./settings-request.ts";
import {
  openLabel,
  RUNS_ON_WORDS,
  signedOut,
  subscriptionGroups,
  subscriptionName,
} from "./runs-on-words.ts";
import { engineState } from "./words.ts";
import { agentWord, awayLine, seenWords, WORKS_ON_WORDS as W } from "./works-on-words.ts";

/** Where `bot` works, and what it runs on there; `homeRunsOn` is the Runs on row of this engine's computer. */
export function WhereItWorks({
  bot,
  machines,
  accounts,
  connection,
  announce,
  homeRunsOn,
}: {
  bot: Bot;
  machines: readonly WorkMachine[];
  accounts: AccountsState;
  connection: ConnectionState;
  announce: (text: string) => void;
  homeRunsOn: ReactNode;
}) {
  // The machine the sheet moves it to (null: this engine's computer); undefined with no sheet.
  const [moving, setMoving] = useState<string | null | undefined>(undefined);
  const [moved, setMoved] = useState<{ botId: string; machine: string } | null>(null);
  const home = computerLabel(connection.computer);
  const here = machines.find((each) => each.id === bot.worksOn);
  const admin = connection.canManage;
  return (
    <section className="b-section" aria-label={W.group}>
      <h3 className="b-tabgroup">{W.group}</h3>
      <div className="b-pair" data-alone="" style={{ marginBottom: 8 }}>
        <Select
          label={W.row}
          value={bot.worksOn ?? ""}
          choices={[
            { value: "", label: home, note: W.home },
            ...machines.map((each) => ({
              value: each.id,
              label: each.name,
              note: each.connected ? W.connected : W.lastSeen(seenWords(each.lastSeenAt)),
            })),
          ]}
          onChoose={(id) => {
            if (id !== (bot.worksOn ?? "")) setMoving(id === "" ? null : id);
          }}
          disabled={!admin}
          testId="works-on"
        />
      </div>
      {/* What it runs on there; a request for the model menu (`settlement`) waits for this. */}
      <dl className="facts" data-bs="account">
        {here === undefined ? (
          homeRunsOn
        ) : (
          <MachineRunsOn
            agent={accounts.bindings.find((each) => each.botId === bot.id)?.provider ?? ""}
            machine={here}
            onOpen={() => setMoving(here.id)}
          />
        )}
      </dl>
      {moved?.botId === bot.id && (
        <p className="b-hint" data-testid="moved-note">
          {W.movedNote(bot.name, moved.machine)}
        </p>
      )}
      {moving !== undefined && (
        <MoveSheet
          bot={bot}
          to={moving}
          machines={machines}
          accounts={accounts}
          connection={connection}
          onMoved={(machine) => {
            setMoved({ botId: bot.id, machine });
            announce(W.movedNote(bot.name, machine));
          }}
          onClose={() => setMoving(undefined)}
        />
      )}
    </section>
  );
}

/** Runs on, for a bot on another machine: that machine's own sign-in of its agent. */
function MachineRunsOn({
  agent,
  machine,
  onOpen,
}: {
  agent: string;
  machine: WorkMachine;
  onOpen: () => void;
}) {
  const logo = engineAgentLogo(agent);
  const state = machine.agents?.find((each) => each.agent === agent)?.state;
  const line = !machine.connected
    ? awayLine(machine)
    : machine.agents === undefined
      ? W.notReported(machine.name)
      : state === "ready"
        ? W.signedInOn(machine.name)
        : W.notSignedIn(agentWord(agent), machine.name);
  return (
    <div>
      <button
        type="button"
        className="b-open"
        data-bs="subscription"
        aria-label={openLabel([RUNS_ON_WORDS.row, agentWord(agent), line])}
        onClick={onOpen}
      >
        <span className="b-open-body b-runs-on">
          <span className="b-row-main">
            <span>{RUNS_ON_WORDS.row}</span>
          </span>
          <span className="b-open-value">
            {logo && <AgentLogo logo={logo} className="b-value-logo" />}
            <span>{agentWord(agent)}</span>
          </span>
          <small className="b-runs-on-line">{line}</small>
        </span>
        <ChevronIcon />
      </button>
    </div>
  );
}

/**
 * What is signed in at `to` (null: this engine's computer), as it was said: one there is chosen
 * already; with several, none is, until the person picks. A machine not connected, or that hasn't
 * said, can't be moved to. Move is the engine's to refuse, in its own words, when what was chosen
 * went away before it came. Each state is plain words; only a refusal is an alert.
 */
function MoveSheet({
  bot,
  to,
  machines,
  accounts,
  connection,
  onMoved,
  onClose,
}: {
  bot: Bot;
  to: string | null;
  machines: readonly WorkMachine[];
  accounts: AccountsState;
  connection: ConnectionState;
  onMoved: (machine: string) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  // In a sentence: "this Mac", or the engine's computer by its name.
  const home = machineName(connection);
  const target = to === null ? undefined : machines.find((each) => each.id === to);
  const name = to === null ? home : (target?.name ?? "");
  const from = machines.find((each) => each.id === bot.worksOn)?.name ?? home;
  // Another of the sign-ins on the machine it works on: its Runs on.
  const same = to === (bot.worksOn ?? null);
  const computer = connection.computer ?? "this computer";
  const choices =
    to === null
      ? subscriptionGroups(accounts.accounts)
          .flatMap((group) => group.accounts)
          .filter((each) => engineState(each, computer) === null && !signedOut(each))
          .map((each) => ({
            account: each.id,
            agent: each.provider,
            name: subscriptionName(each, accounts.accounts),
          }))
      : target?.connected
        ? (target.agents ?? [])
            .filter((each) => each.state === "ready")
            .map(({ agent }) => ({ account: `${agent}:${agent}`, agent, name: agentWord(agent) }))
        : [];
  const current = same
    ? (accounts.bindings.find((each) => each.botId === bot.id)?.account ?? null)
    : null;
  const [picked, setPicked] = useState<string | null>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const away = target !== undefined && !target.connected ? awayLine(target) : null;
  const kept = choices.find((each) => each.account === picked);
  // The one picked went from the list before Move: it says why, and nothing is chosen in its place.
  const gone =
    away === null && picked !== null && picked !== current && kept === undefined
      ? W.notSignedIn(agentWord(picked.split(":")[0]!), name)
      : null;
  const chosen =
    kept?.account ?? (picked === null && choices.length === 1 ? choices[0]!.account : null);
  const notReported = target?.connected === true && target.agents === undefined;
  const states =
    away !== null
      ? [away]
      : notReported
        ? [W.notReported(name)]
        : choices.length > 0
          ? [gone]
          : target?.agents?.length
            ? target.agents.map(({ agent }) => W.notSignedIn(agentWord(agent), name))
            : [W.nothingSignedIn(name)];
  const canMove = chosen !== null && chosen !== current && !busy && connection.canManage;
  const move = async () => {
    if (!canMove) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.invoke({
        type: "moveBot",
        botId: bot.id,
        worksOn: to,
        account: chosen,
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
      onMoved(name);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  const title = same ? RUNS_ON_WORDS.sheetTitle(bot.name) : W.moveTitle(bot.name, name);
  return (
    <Dialog kind="create" labelledBy="b-move-title" onClose={onClose} testId="move-bot">
      <div className="b-sheet" aria-busy={busy}>
        <header className="b-head">
          <h2 id="b-move-title" tabIndex={-1}>
            {title}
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
          <p className="b-lead" style={{ textAlign: "left" }}>
            {same ? W.runsOnLead(bot.name) : W.moveLead(bot.name, name, from)}
          </p>
          {choices.length > 0 && (
            <ul className="b-choices" role="radiogroup" aria-label={RUNS_ON_WORDS.row}>
              {choices.map((each) => {
                const logo = engineAgentLogo(each.agent);
                return (
                  <li key={each.account}>
                    <button
                      type="button"
                      className="b-choice"
                      role="radio"
                      aria-checked={each.account === chosen}
                      data-account={each.account}
                      onClick={() => setPicked(each.account)}
                    >
                      {logo && <AgentLogo logo={logo} className="b-agent-logo" />}
                      <span className="b-choice-text">
                        <span className="b-choice-title">
                          <span className="b-choice-name">{each.name}</span>
                        </span>
                        <span className="b-choice-sub">{W.signedInOn(name)}</span>
                      </span>
                      <CheckIcon className="b-tick" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {states.map(
            (line) =>
              line !== null && (
                <p key={line} className="b-hint">
                  {line}
                </p>
              ),
          )}
          {away === null && error !== null && (
            <p className="b-field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="b-foot">
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={!canMove}
            onClick={() => void move()}
            data-testid="move-bot-confirm"
          >
            {same ? RUNS_ON_WORDS.confirm : W.moveTo(name)}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}

/** A bot back from a machine with no subscription chosen here: its chats say so, with Choose…. */
export function NeedsSubscriptionLine({
  bot,
  connection,
}: {
  bot: Bot;
  connection: ConnectionState;
}) {
  if (bot.needsSubscription !== true) return null;
  return (
    <div className="c-composer-notes">
      <section
        className="c-composer-note name-line"
        data-standing=""
        data-tone="neutral"
        aria-label={W.needsSubscription(bot.name, machineName(connection))}
        data-testid="needs-subscription-line"
      >
        <p className="name-line-words">{W.needsSubscription(bot.name, machineName(connection))}</p>
        {connection.canManage && (
          <div className="name-line-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => requestBotSettings(bot.id, "runs-on")}
            >
              {W.choose}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
