// On the engine, a bot's Runs on row: its agent and subscription, and the tightest limit left on
// it. Pressing it opens a sheet with every subscription and what is left on each; one press moves
// the bot, from the next message on, also in the chats it has.

import {
  DEFAULT_MODEL,
  withModelsOf,
  type AccountsState,
  type ClawtrateState,
  type BotBinding,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { runsComputer } from "../access.ts";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { refusalWords } from "../refusal-words.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { usePlanReadings } from "../usage/limit-clock.ts";
import { cantGoHere } from "./asks-not-yet.ts";
import { needsYes } from "./decides-itself.ts";
import { DecidesItselfConfirm } from "./DecidesItself.tsx";
import { Confirm, Dialog } from "./Dialog.tsx";
import { EnableFreeModels, waitsForFreeModels } from "./FreeModels.tsx";
import { LookAgain } from "./LookAgain.tsx";
import { changedSince, leftOut, movedEffort, reviewedStart, typedModel } from "./reviewed-start.ts";
import { ModelPair, rowFor, useModelList } from "./ModelPair.tsx";
import { moveLine } from "./rule-words.ts";
import { useUsedUpClock } from "./used-up-clock.ts";
import {
  agentName,
  canStartOn,
  endsTriesLine,
  limitLine,
  nextHereLine,
  openLabel,
  providerName,
  providerPlan,
  RUNS_ON_WORDS as W,
  signedOut,
  signedOutLine,
  stillRunning,
  subscriptionGroups,
} from "./runs-on-words.ts";
import {
  canAnswer,
  EFFORT_LABEL,
  effortFor,
  firstModel,
  levelWord,
  modelsOf,
  PICKS_ITS_MODEL,
  stateWord,
} from "./words.ts";

/**
 * The line under a subscription: its program not on the computer, signed out, else its limit;
 * amber when it needs the person.
 */
export function useSubscriptionLine(): (
  account: GatewayAccount,
  bots: number,
  resetClock?: number,
) => { text: string; warn: boolean } | null {
  const { usage, connection } = useClawtrateState();
  const { limits, now } = usePlanReadings(usage?.limits);
  return (account, bots, resetClock = now) => {
    if (account.status === "not-found")
      return {
        text: stateWord(account, now, connection.computer ?? "this computer").word,
        warn: true,
      };
    if (signedOut(account)) return { text: signedOutLine(bots), warn: true };
    const limit = limitLine(account, limits?.providers, Math.max(now, resetClock));
    return limit === null ? null : { text: limit.text, warn: limit.low };
  };
}

/** The bot's Runs on row, in a fact block. */
export function SubscriptionRow({
  botId,
  account,
  bindings,
  siblings,
  onOpen,
}: {
  botId: string;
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
  const { bots, tasksByBot } = useClawtrateState();
  const jobsOn = bots.find((each) => each.id === botId)?.jobsOn;
  const still = account && stillRunning(jobsOn, tasksByBot[botId] ?? [], account, siblings);
  return (
    <div>
      <button
        type="button"
        className="b-open"
        data-bs="subscription"
        aria-label={openLabel([W.row, name, line?.text, still])}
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
          {still && <small className="b-runs-on-line">{still}</small>}
        </span>
        <ChevronIcon />
      </button>
    </div>
  );
}

/**
 * Under a model the other subscription doesn't list: that it is gone, or, with `onKeep`, the way to
 * say that it was typed.
 */
export function NotListed({
  agent,
  disabled,
  onKeep,
}: {
  agent: string;
  disabled: boolean;
  onKeep?: (() => void) | undefined;
}) {
  return (
    <>
      <p className="b-field-error" role="status">
        {onKeep ? W.modelAsk(agent) : W.modelGone(agent)}
      </p>
      {onKeep && (
        <div className="b-actions" style={{ margin: "8px 0 12px" }}>
          <button
            type="button"
            className="button"
            data-size="sm"
            data-testid="keep-model"
            disabled={disabled}
            onClick={onKeep}
          >
            {W.keepModel}
          </button>
        </div>
      )}
    </>
  );
}

/** How hard a bot thinks on a model with no row to choose it in: it goes along as it is. */
export function KeptEffort({ effort }: { effort: string }) {
  return (
    <p className="b-hint" data-testid="move-effort">
      {`${EFFORT_LABEL}: ${levelWord(effort)}`}
    </p>
  );
}

export type MoveRetry = "manual" | ((subscription: string) => void);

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
  chat,
  to,
  retryAfterMove,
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
  /** The bot's chat this opened beside: with something said in it, a move is asked about first. */
  chat?: string | undefined;
  /** The subscription pressed before this opened: it opens on the model the bot starts on there. */
  to?: GatewayAccount;
  /** Only the used-up card can offer to retry its message on the chosen plan. */
  retryAfterMove?: MoveRetry | undefined;
}) {
  const bridge = useBridge();
  const lineOf = useSubscriptionLine();
  // Wakes at a reset: a plan is ready again right then.
  const resetClock = useUsedUpClock(accounts.accounts);
  const state = useClawtrateState();
  const retry = typeof retryAfterMove === "function" ? retryAfterMove : undefined;
  const bot = state.bots.find((each) => each.id === botId);
  // Said before the press that puts it there: the bot doesn't run where it can't ask first.
  const cantAsk = (agent: string) =>
    bot && connection.askFirst && !(chosen && agent === binding.provider)
      ? moveLine(bot, agent, connection.askFirst.on, botName)
      : null;
  // Why the bot can't have the subscription: only bots on some models can use a Google account, and
  // on some agents a bot can't ask before changes here yet.
  const held = (account: GatewayAccount, of = bot) => {
    if (chosen && account.id === binding.account) return undefined;
    const google = account.noGoogle
      ? (of?.google?.agents?.[account.provider] ?? of?.google?.choice)
      : undefined;
    if (google !== undefined || of === undefined || account.provider === binding.provider)
      return google;
    return cantGoHere(accounts, { ...of, name: botName }, account.provider) ?? undefined;
  };
  const [moving, setMoving] = useState<string | null>(null);
  // The subscription pressed that needs a yes first: what it does in this chat (`nextHereLine`) or
  // to messages that wait for a reset (`ends`), or that its agent decides by itself when to ask
  // (`DecidesItselfConfirm`).
  const [asking, setAsking] = useState<GatewayAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  // On a program that runs only on a chosen model, the one it is to start on is shown first, until
  // the person chooses another: on OpenCode it decides who gets the bot's messages and what that
  // costs. So it is wherever a bot can't simply keep the model it has (`shownStart`). Only what is
  // shown is sent.
  const [starting, setStarting] = useState<Starting | null>(() =>
    to ? shownStart(state, to, binding, bot?.google?.choice !== undefined) : null,
  );
  const title = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Opened before that program had listed any: its own pick, once it has.
  if (starting?.unlisted) {
    const on = accounts.accounts.find((each) => each.id === starting.account);
    const now = on && shownStart(state, on, binding, bot?.google?.choice !== undefined);
    if (now && !now.unlisted) setStarting(now);
  }
  const startsOn = accounts.accounts.find((each) => each.id === starting?.account) ?? null;
  const models = useModelList(
    startsOn?.provider ?? "",
    startsOn?.id ?? null,
    connection,
    startsOn !== null,
  );
  /** Opens the choice of a model, or goes back to the subscriptions. */
  const choosing = (next: Starting | null) => {
    flushSync(() => {
      setStarting(next);
      setError(null);
    });
    title.current?.focus();
  };
  // Where the list shown was read: a move goes with its stamp.
  const shownOn = accounts.readOn ?? shownStamp(connection);
  // Nothing is promised of a bot whose move here hasn't ended: it goes to none of these yet.
  const hereLine = (account: GatewayAccount) => {
    if (bot?.arriving) return null;
    const name = providerName(account, accounts.accounts);
    return retry ? W.retryHere(name) : nextHereLine(state, chat, name);
  };
  // What goes back to the bot's with a change to `agent`, said before the press that makes it.
  const goBack = (agent: string) =>
    agent !== binding.provider && bot?.ownModels ? W.chatsGoBack(botName, bot.ownModels) : null;
  /** The model of its own that a program picks for the bot, where the engine knows it. */
  const picks = (account: GatewayAccount) => {
    if (account.provider === binding.provider || !PICKS_ITS_MODEL.has(account.provider))
      return null;
    const offered = withModelsOf(accounts, account.id);
    const only = bot?.google?.choice !== undefined;
    const row = rowFor(
      offered,
      account.provider,
      firstModel(offered, account.provider, false, only),
    );
    return (row?.id === DEFAULT_MODEL ? row.today : row?.name) ?? null;
  };
  // A move ends each try that waits for a reset, in any chat of the bot's.
  const ends = (account: GatewayAccount) =>
    account.id === binding.account ? null : endsTriesLine(state.tasksByBot, [botId]);
  const inLine = (...lines: (string | null)[]) => lines.filter(Boolean).join(" ");
  const moves = retry
    ? W.retryOnMove
    : retryAfterMove === "manual"
      ? W.retrySeparately
      : W.moves(botName, connection.waitsAsSent === true, chat === undefined);
  const unavailable = (account: GatewayAccount) =>
    retry !== undefined &&
    (!account.subscription ||
      !canStartOn(account, resetClock) ||
      !canAnswer(account, connection.computer ?? ""));
  const move = async (account: GatewayAccount, yes = false) => {
    if (moving !== null || (chosen && account.id === binding.account)) return;
    // Held since the question opened: the question goes, and the row says why.
    const current = accounts.accounts.find((each) => each.id === account.id);
    if (!current || held(current) !== undefined || unavailable(current)) {
      setAsking(null);
      return setStarting(null);
    }
    const chose = starting?.account === account.id ? starting : null;
    const start =
      chose === null
        ? shownStart(state, account, binding, bot?.google?.choice !== undefined)
        : null;
    // The model it starts on comes first, also when that changed as the question was open.
    if (start !== null) {
      setAsking(null);
      return choosing(start);
    }
    if (
      !yes &&
      (needsYes(state, bot, account.provider) ||
        hereLine(account) !== null ||
        ends(account) !== null)
    )
      return setAsking(account);
    const allowed = yes && needsYes(state, bot, account.provider);
    setMoving(account.id);
    setError(null);
    // The same agent keeps the bot's model; another starts on that agent's own default.
    const offered = withModelsOf(accounts, account.id);
    const only = bot?.google?.choice !== undefined;
    const same =
      account.provider === binding.provider &&
      !(only && offered.models.some((each) => each.id === binding.model && each.noGoogle));
    const to = {
      account: account.id,
      provider: account.provider,
      model:
        chose?.model ??
        (same ? binding.model : null) ??
        firstModel(offered, account.provider, false, only) ??
        "",
      effort: chose
        ? movedEffort(accounts, account, chose)
        : same
          ? movedEffort(accounts, account, binding)
          : null,
    };
    const permissions = bot?.permissions === "ask" ? "ask" : "full";
    const reviewed = reviewedStart(state, { ...to, permissions, typed: chose?.typed === true });
    try {
      await bridge.invoke({
        type: "changeBotAccount",
        botId,
        ...{ ...to, model: reviewed?.model ?? to.model },
        ...(allowed && { withoutAsking: account.provider }),
        ...(reviewed && { reviewed }),
        stamp: await screenStamp(bridge, shownOn),
      });
      announce(`${botName} now runs on ${providerName(account, accounts.accounts)}`);
      // Closed before the answer, another bot's sheet may be open by now.
      if (mounted.current) onClose();
    } catch (failure) {
      setMoving(null);
      const now = bridge.getState();
      const moved = now.bots.find((each) => each.id === botId);
      // Set to ask first since this was drawn: it asks now.
      if (!allowed && held(account, moved) === undefined && needsYes(now, moved, account.provider))
        return setAsking(account);
      setAsking(null);
      setError(refusalWords(failure instanceof Error ? failure.message : String(failure)));
      return;
    }
    // The message goes on the plan the person confirmed.
    if (account.subscription) retry?.(account.subscription);
  };
  return (
    <Dialog kind="create" labelledBy="b-runs-on-title" onClose={onClose} testId="runs-on">
      <div className="b-sheet" aria-busy={moving !== null}>
        <header className="b-head">
          <h2 id="b-runs-on-title" tabIndex={-1} ref={title}>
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
          {startsOn && starting && (
            <StartingModel
              starting={starting}
              account={startsOn}
              accounts={accounts}
              binding={binding}
              list={models}
              held={bot?.google?.choice}
              choiceOnly={!PICKS_ITS_MODEL.has(startsOn.provider)}
              botName={botName}
              goBack={goBack(startsOn.provider)}
              busy={moving !== null}
              admin={admin}
              onChange={setStarting}
              onBack={() => choosing(null)}
              onMove={() => void move(startsOn)}
              announce={announce}
            />
          )}
          {(startsOn ? [] : subscriptionGroups(accounts.accounts)).map((group) => {
            const stops = cantAsk(group.agent);
            const stopsId = `b-runs-on-stops-${group.agent}`;
            const back = goBack(group.agent);
            const backId = `b-runs-on-back-${group.agent}`;
            return (
              <div key={group.agent} role="radiogroup" aria-labelledby={`b-runs-on-${group.agent}`}>
                <h4 className="b-group" id={`b-runs-on-${group.agent}`}>
                  {agentName(group.accounts[0]!)}
                  {group.agent !== binding.provider &&
                    PICKS_ITS_MODEL.has(group.agent) &&
                    " · Uses its default model"}
                </h4>
                {stops && (
                  <p className="b-hint" id={stopsId}>
                    {stops}
                  </p>
                )}
                {back && (
                  <p className="b-hint" id={backId}>
                    {back}
                  </p>
                )}
                <ul className="b-choices">
                  {group.accounts.map((account) => {
                    const plan = providerPlan(account);
                    const bots = accounts.bindings.filter((each) => each.account === account.id);
                    const line = lineOf(account, bots.length, resetClock);
                    // Its plan, then what is left.
                    const parts = [plan, line?.text ?? null];
                    const shown = parts.filter(Boolean).join(" · ");
                    const logo = engineAgentLogo(account.provider);
                    const current = chosen && account.id === binding.account;
                    const why = held(account);
                    // What it moves with, on the agent it has: the press sends this very level.
                    // Where its model is shown first, so is the level, there.
                    const keeps =
                      !current &&
                      why === undefined &&
                      account.provider === binding.provider &&
                      shownStart(state, account, binding, bot?.google?.choice !== undefined) ===
                        null;
                    const thinks = keeps ? movedEffort(accounts, account, binding) : null;
                    const model = why === undefined ? picks(account) : null;
                    return (
                      <li key={account.id}>
                        <button
                          type="button"
                          className="b-choice"
                          role="radio"
                          aria-checked={current}
                          aria-describedby={
                            [stops && stopsId, back && backId].filter(Boolean).join(" ") ||
                            undefined
                          }
                          aria-disabled={
                            !admin ||
                            why !== undefined ||
                            (!current && unavailable(account)) ||
                            undefined
                          }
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
                              <span
                                className={account.out ? "b-choice-sub b-wrap" : "b-choice-sub"}
                              >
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
                            {model && (
                              <span className="b-choice-sub" data-testid="move-model">
                                {W.itsModel(model)}
                              </span>
                            )}
                            {thinks && (
                              <span className="b-choice-sub" data-testid="move-effort">
                                {`${EFFORT_LABEL}: ${levelWord(thinks)}`}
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
          {error && changedSince(error) && (
            <LookAgain
              onLooked={() => {
                // What was chosen is gone or changed: the person chooses from what is there now.
                setStarting(null);
                setError(null);
              }}
            />
          )}
          {/* One whose move here hasn't ended goes to none of these yet. */}
          {!bot?.arriving && <p className="b-hint">{moves}</p>}
        </div>
      </div>
      {asking && !needsYes(state, bot, asking.provider) && (
        <Confirm
          title={W.changeTitle(providerName(asking, accounts.accounts))}
          text={inLine(hereLine(asking) ?? moves, ends(asking))}
          action={W.change}
          plain
          busy={moving !== null}
          onAction={() => void move(asking, true)}
          onCancel={() => setAsking(null)}
        />
      )}
      {asking && needsYes(state, bot, asking.provider) && (
        <DecidesItselfConfirm
          bot={botName}
          agent={asking.provider}
          subscription={providerName(asking, accounts.accounts)}
          here={inLine(hereLine(asking), ends(asking)) || null}
          busy={moving !== null}
          onChange={() => void move(asking, true)}
          onCancel={() => setAsking(null)}
        />
      )}
    </Dialog>
  );
}

/** The subscription the bot moves to, and the model and effort it is to start on there. */
type Starting = {
  account: string;
  /** Null until the person chooses one: a bot with none gets none by itself. */
  model: string | null;
  effort: string | null;
  typed?: boolean;
  /** What was said of its cost as it was shown: once that changes, the person chooses again. */
  note: string | undefined;
  /** Its program needs a model chosen and has listed none yet. */
  unlisted?: true;
};

/**
 * What a bot would start on, where that is shown before it moves. Another agent's bot moved to one
 * that needs a model chosen: the model it has, where that one lists it too, else that program's
 * pick, by its whole id; none while it has listed none. On the agent it has, as after the computer
 * it worked on was removed, a bot keeps its model, which needs no showing (null), but for three: it has none,
 * and its agent needs one chosen; it isn't listed there; or it is a free one nobody said yes to.
 * Null as well for any other agent.
 */
function shownStart(
  state: ClawtrateState,
  account: GatewayAccount,
  binding: BotBinding,
  held: boolean,
): Starting | null {
  const { connection, accounts } = state;
  const { id, provider } = account;
  const stays = provider === binding.provider;
  if (connection.engine !== true || (PICKS_ITS_MODEL.has(provider) && !stays)) return null;
  const offered = withModelsOf(accounts, id);
  const own = rowFor(offered, provider, binding.model);
  const { effort } = binding;
  const lists = modelsOf(offered, provider).some((each) => each.id !== DEFAULT_MODEL);
  if (stays && (binding.model === null || binding.model === DEFAULT_MODEL))
    return lists && binding.modelChoice !== undefined
      ? { account: id, model: null, effort, note: undefined }
      : null;
  if (stays && !(held && own?.noGoogle)) {
    if (own ? !waitsForFreeModels(state, own) : !lists && binding.modelChoice === undefined)
      return null;
    return { account: id, model: binding.model, effort, note: own?.note };
  }
  const has = binding.model !== DEFAULT_MODEL && !(held && own?.noGoogle) && own?.available;
  const pick = firstModel(offered, provider, false, held);
  const model =
    !stays && has ? binding.model : (rowFor(offered, provider, pick)?.startingModelId ?? pick);
  if (model === null || model === DEFAULT_MODEL)
    return stays
      ? null
      : { account: id, model: null, effort: null, note: undefined, unlisted: true };
  const note = rowFor(offered, provider, model)?.note;
  return { account: id, model, effort: stays ? effort : null, note };
}

/** The model the bot starts on: an Owner says yes to a free one of OpenCode's, or another is chosen. */
function StartingModel({
  starting,
  account,
  accounts,
  binding,
  list,
  held,
  choiceOnly,
  botName,
  goBack,
  busy,
  admin,
  onChange,
  onBack,
  onMove,
  announce,
}: {
  starting: Starting;
  account: GatewayAccount;
  accounts: AccountsState;
  binding: BotBinding;
  list: ReturnType<typeof useModelList>;
  /** Why the bot can't have a model marked `noGoogle`. */
  held: string | undefined;
  /** The agent runs only on a model chosen: its own pick isn't offered. */
  choiceOnly: boolean;
  botName: string;
  /** What the move does to the bot's chats, where it does anything. */
  goBack: string | null;
  busy: boolean;
  admin: boolean;
  onChange: (next: Starting) => void;
  onBack: () => void;
  onMove: () => void;
  announce: (text: string) => void;
}) {
  const state = useClawtrateState();
  const { connection } = state;
  const { provider } = account;
  const { unlisted: _, ...from } = starting;
  const offered = withModelsOf(accounts, account.id);
  const listed = rowFor(offered, provider, starting.model);
  const written = starting.typed && !listed ? typedModel(provider, starting.model) : undefined;
  const row = listed ?? written;
  const waits = waitsForFreeModels(state, row);
  const none = starting.model === null;
  const gone = !none && !starting.typed && accounts.modelsStatus === "ready" && !row?.available;
  const costs = !gone && row !== undefined && row.note !== starting.note;
  const live = admin && connection.status === "connected";
  const go = useRef<HTMLButtonElement>(null);
  const asks = starting.model === binding.model && leftOut(accounts, account, binding) === "ask";
  // Its button goes with the press: Move, which it lets go, takes the focus.
  const keep = () => {
    const note = typedModel(provider, starting.model)?.note;
    flushSync(() => onChange({ ...starting, typed: true, note }));
    go.current?.focus();
  };
  return (
    <div data-testid="runs-on-model">
      <h4 className="b-group">{W.startsOn(agentName(account))}</h4>
      <ModelPair
        accounts={offered}
        choiceOnly={choiceOnly}
        provider={provider}
        list={list}
        model={starting.model}
        effort={effortFor(row, starting.effort)}
        disabled={!live || busy}
        held={held}
        announce={announce}
        onModel={(model, next) =>
          onChange({
            ...from,
            model,
            effort: effortFor(next, starting.effort),
            typed: next === undefined,
            note: (next ?? typedModel(provider, model))?.note,
          })
        }
        onEffort={(effort) => onChange({ ...starting, effort })}
      />
      {starting.unlisted && (
        <p className="b-hint" role="status" data-testid="no-model-yet">
          {W.noModelYet(agentName(account), botName)}
        </p>
      )}
      {gone && (
        <NotListed
          agent={agentName(account)}
          disabled={!live || busy}
          onKeep={asks ? keep : undefined}
        />
      )}
      {!gone && !listed && starting.effort && <KeptEffort effort={starting.effort} />}
      {costs && (
        <p className="b-field-error" role="status">
          {`${agentName(account)} changed what this model costs. Choose a model again.`}
        </p>
      )}
      {written && !costs && (
        <p className="b-hint" data-testid="typed-model-note">
          {written.note}
        </p>
      )}
      {waits && (
        <EnableFreeModels
          connection={connection}
          owner={live && runsComputer(connection)}
          disabled={!live || busy}
        />
      )}
      {goBack && <p className="b-hint">{goBack}</p>}
      <div className="b-actions">
        <button type="button" className="button" disabled={busy} onClick={onBack}>
          Back
        </button>
        <button
          ref={go}
          type="button"
          className="button"
          data-variant="primary"
          data-testid="runs-on-move"
          disabled={!live || busy || none || waits || gone || costs}
          onClick={onMove}
        >
          {W.move}
        </button>
      </div>
    </div>
  );
}
