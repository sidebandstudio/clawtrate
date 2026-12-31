// On the engine, a bot's "Where it works": Works on, the machine its agent program runs on, and Runs
// on, a subscription signed in there. Choosing another machine moves nothing: it opens a sheet that
// lists what is signed in there, as that machine said, and only Move moves the bot, from its next
// task. A sign-in there is its own, whatever its name: nothing is chosen by a matching one.

import {
  modelsThere,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type WorkMachine,
} from "@clawtrate/core";
import { useState, type ReactNode, type RefObject } from "react";
import { runsComputer } from "../access.ts";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { computerLabel, machineName } from "../format.ts";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { needsYes, notHeldTo } from "./decides-itself.ts";
import { Dialog } from "./Dialog.tsx";
import { Select } from "./parts.tsx";
import { requestBotSettings } from "./settings-request.ts";
import {
  endsTriesLine,
  nextHereLine,
  openLabel,
  providerName,
  RUNS_ON_WORDS,
} from "./runs-on-words.ts";
import {
  agentWord,
  machineNote,
  machineRunsOnLine,
  moveSheet,
  useWhatStays,
  type MoveChoice,
  WORKS_ON_WORDS as W,
} from "./works-on-words.ts";

/**
 * Where `bot` works, and what it runs on there; `homeRunsOn` is the Runs on row of this engine's
 * computer. `next` takes the keyboard from the sheet when a bot that came back takes this group with
 * it: where the engine runs no bots on another computer, only a bot set to work on one has it.
 */
export function WhereItWorks({
  bot,
  machines,
  accounts,
  connection,
  announce,
  homeRunsOn,
  chat,
  next,
}: {
  bot: Bot;
  machines: readonly WorkMachine[];
  accounts: AccountsState;
  connection: ConnectionState;
  announce: (text: string) => void;
  homeRunsOn: ReactNode;
  /** The bot's chat this is beside. */
  chat?: string | undefined;
  next: RefObject<HTMLElement | null>;
}) {
  // The machine the sheet moves it to (null: this engine's computer); undefined with no sheet.
  const [moving, setMoving] = useState<string | null | undefined>(undefined);
  const [moved, setMoved] = useState<{ botId: string; machine: string } | null>(null);
  const home = computerLabel(connection.computer);
  const here = machines.find((each) => each.id === bot.worksOn);
  const admin = connection.canManage;
  // A person kept from the engine's computer moves no bot: where it works is said, not offered.
  const runs = runsComputer(connection);
  if (!runs && moving !== undefined) setMoving(undefined);
  return (
    <section className="b-section" aria-label={W.group}>
      <h3 className="b-tabgroup">{W.group}</h3>
      {runs ? (
        <div className="b-pair" data-alone="" style={{ marginBottom: 8 }}>
          <Select
            label={W.row}
            value={bot.worksOn ?? ""}
            choices={[
              { value: "", label: home, note: W.home },
              ...machines.map((each) => ({
                value: each.id,
                label: each.name,
                note: machineNote(each),
              })),
            ]}
            onChoose={(id) => {
              if (id !== (bot.worksOn ?? "")) setMoving(id === "" ? null : id);
            }}
            disabled={!admin}
            testId="works-on"
          />
        </div>
      ) : (
        <dl className="facts" style={{ marginBottom: 8 }} data-testid="works-on">
          <div>
            <dt>{W.row}</dt>
            <dd>{here?.name ?? home}</dd>
          </div>
        </dl>
      )}
      {/* What it runs on there; a request for the model menu (`settlement`) waits for this. */}
      <dl className="facts" data-bs="account">
        {here === undefined ? (
          homeRunsOn
        ) : (
          <MachineRunsOn
            agent={accounts.bindings.find((each) => each.botId === bot.id)?.provider ?? ""}
            machine={here}
            onOpen={runs ? () => setMoving(here.id) : null}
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
          chat={chat}
          next={next}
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
  /** Opens the sheet; null where this person can't move it. */
  onOpen: (() => void) | null;
}) {
  const logo = engineAgentLogo(agent);
  const line = machineRunsOnLine(agent, machine);
  if (onOpen === null)
    return (
      <div className="b-open-body b-runs-on">
        <dt className="b-row-main">
          <span>{RUNS_ON_WORDS.row}</span>
        </dt>
        <dd className="b-open-value">
          {logo && <AgentLogo logo={logo} className="b-value-logo" />}
          <span>{agentWord(agent)}</span>
        </dd>
        <dd className="b-runs-on-line">{line}</dd>
      </div>
    );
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

/** `moveSheet`'s sheet: Move is the engine's to refuse, in its own words; only that is an alert. */
function MoveSheet({
  bot,
  to,
  machines,
  accounts,
  connection,
  chat,
  next,
  onMoved,
  onClose,
}: {
  bot: Bot;
  to: string | null;
  machines: readonly WorkMachine[];
  accounts: AccountsState;
  connection: ConnectionState;
  chat: string | undefined;
  next: RefObject<HTMLElement | null>;
  onMoved: (machine: string) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { name, choices, chosen, states, away, title, lead, confirm, ...sheet } = moveSheet({
    bot,
    to,
    machines,
    accounts,
    connection,
    picked,
    stays: useWhatStays(bridge.invoke, bot, to),
    nameOf: providerName,
  });
  // Why the bot can't have it: only bots on some models can use a Google account.
  const whyNot = ({ account, agent }: MoveChoice) => {
    if (account === sheet.current) return undefined;
    // An agent none of whose models it can have, also where that computer hasn't said its models.
    const whole = bot.google?.agents?.[agent];
    if (whole !== undefined) return whole;
    const none =
      to === null
        ? accounts.accounts.find((each) => each.id === account)?.noGoogle
        : modelsThere(machines, to, agent)?.every((each) => each.noGoogle);
    return none ? bot.google?.choice : undefined;
  };
  const taken = choices.some((each) => each.account === chosen && whyNot(each) === undefined);
  const canMove = sheet.canMove && taken && !busy;
  const state = useClawtrateState();
  const choice = choices.find((each) => each.account === chosen);
  const agent = choice?.agent;
  const here = choice && canMove && !bot.arriving ? nextHereLine(state, chat, choice.name) : null;
  // The same, of the bot's chats that a change of program puts back to its own model.
  const onNow = accounts.bindings.find((each) => each.botId === bot.id)?.provider;
  const chats =
    canMove && agent !== undefined && agent !== onNow && bot.ownModels
      ? RUNS_ON_WORDS.chatsGoBack(bot.name, bot.ownModels)
      : null;
  // At its time a try runs only where its message first did.
  const ends = choice && canMove ? endsTriesLine(state.tasksByBot, [bot.id]) : null;
  // Said above the button: pressing it is the yes.
  const held = agent !== undefined && canMove && needsYes(state, bot, agent) ? agent : null;
  const move = async () => {
    if (!canMove || chosen === null) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.invoke({
        type: "moveBot",
        botId: bot.id,
        worksOn: to,
        account: chosen,
        ...(held !== null && { withoutAsking: held }),
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
      onMoved(name);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  return (
    <Dialog
      kind="create"
      labelledBy="b-move-title"
      onClose={onClose}
      testId="move-bot"
      fallbackFocus={next}
    >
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
            {lead}
          </p>
          {choices.length > 0 && (
            <ul className="b-choices" role="radiogroup" aria-label={RUNS_ON_WORDS.row}>
              {choices.map((each) => {
                const logo = engineAgentLogo(each.agent);
                const why = whyNot(each);
                return (
                  <li key={each.account}>
                    <button
                      type="button"
                      className="b-choice"
                      role="radio"
                      aria-checked={each.account === chosen && why === undefined}
                      aria-disabled={why !== undefined || undefined}
                      data-held={why === undefined ? undefined : ""}
                      data-account={each.account}
                      onClick={() => {
                        if (why === undefined) setPicked(each.account);
                      }}
                    >
                      {logo && <AgentLogo logo={logo} className="b-agent-logo" />}
                      <span className="b-choice-text">
                        <span className="b-choice-title">
                          <span className="b-choice-name">{each.name}</span>
                        </span>
                        <span className="b-choice-sub">{W.signedInOn(name)}</span>
                        {why && <span className="b-choice-sub b-wrap">{why}</span>}
                      </span>
                      <CheckIcon className="b-tick" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {states.map((line) => (
            <p key={line} className="b-hint">
              {line}
            </p>
          ))}
          {here !== null && (
            <p className="b-hint" role="status" id="b-move-here">
              {here}
            </p>
          )}
          {chats !== null && (
            <p className="b-hint" role="status" id="b-move-chats">
              {chats}
            </p>
          )}
          {ends !== null && (
            <p className="b-hint" role="status" id="b-move-ends">
              {ends}
            </p>
          )}
          {held !== null && (
            <p className="b-hint" role="status" id="b-move-held">
              {notHeldTo(bot.name, held)}
            </p>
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
            aria-describedby={
              [
                here && "b-move-here",
                chats && "b-move-chats",
                ends && "b-move-ends",
                held && "b-move-held",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onClick={() => void move()}
            data-testid="move-bot-confirm"
          >
            {confirm}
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
