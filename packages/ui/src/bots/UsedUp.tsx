// On the engine, where a reply would be when the bot's subscription's usage limit stopped it: which
// subscription is used up and until when, from the record. Two presses, each one write: Move to
// another of the agent's that isn't used up, then, once moved, the not-run card's own Try again.
// With no other of the agent's but another program ready, "Use … instead" opens the Runs on sheet,
// where the person chooses whether to move and retry the unanswered message.
// Past the reset the not-run card shows as it is, with its Try again. Nothing moves or runs by
// itself, but for the message the person asks to go again at the reset (`atReset`), which waits here
// with Cancel. While it says the subscription is used up, View in Providers opens that
// subscription's own page, the one the turn's record names: a way there, never a write.

import {
  parseModelRef,
  type AccountsState,
  type BotBinding,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useNow } from "../usage/parts.tsx";
import { useWeekOutlasts } from "../usage/WeekRetry.tsx";
import type { RunNowParts } from "../routines/RunNow.tsx";
import { requestProvidersPage } from "./providers-page.ts";
import { changedSince, leftOut, movedEffort, reviewedStart } from "./reviewed-start.ts";
import { RunsOnSheet, type MoveRetry } from "./RunsOnSubscription.tsx";
import {
  agentName,
  canStartOn,
  carryOnElsewhere,
  carryOnWith,
  endsTriesLine,
  nextHereLine,
  onOtherProvider,
  RUNS_ON_WORDS as W,
  providerName,
  untilWords,
  type usedUpOf,
} from "./runs-on-words.ts";
import { EFFORT_LABEL, levelWord } from "./words.ts";

/** The longest a timer can wait: past it, it fires at once. */
export const MAX_WAIT_MS = 2 ** 31 - 1;

/** The earliest of `resets` still after `now`; null with none, a limit given no time "for now". */
export function nextReset(
  resets: readonly (number | null | undefined)[],
  now: number,
): number | null {
  const ahead = resets.filter((at): at is number => typeof at === "number" && at > now);
  return ahead.length === 0 ? null : Math.min(...ahead);
}

/** A clock as `wakeAt` reads it: the time, and a wait that can be stopped. */
export type WakeClock = { now(): number; after(ms: number, fn: () => void): () => void };

const timers: WakeClock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Calls `wake` once `at` has come, never before: each wait no longer than a timer can hold, and
 * the time read again whenever one ends, so a far reset or a timer that fires early waits on.
 * Returns the way to stop it.
 */
export function wakeAt(at: number, wake: () => void, clock: WakeClock = timers): () => void {
  let stop = () => {};
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    const wait = at - clock.now();
    if (wait <= 0) return wake();
    stop = clock.after(Math.min(wait, MAX_WAIT_MS), arm);
  };
  arm();
  return () => {
    stopped = true;
    stop();
  };
}

/**
 * Now, every 30 seconds and again the moment the earliest of `resets` still ahead comes, so a
 * used-up card ends at its reset rather than at the next tick. A changed reset waits for the new
 * one; with none, nothing waits. Nothing is written when it wakes.
 */
export function useNowUntil(resets: readonly (number | null | undefined)[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const next = nextReset(resets, now);
  useEffect(() => (next === null ? undefined : wakeAt(next, () => setNow(Date.now()))), [next]);
  return now;
}

/** The not-run card's Try again, as the card holds it: null where it has none. */
export type Retry = {
  /** Try again, or Try now after a promised try that didn't happen. */
  word: string;
  send: () => void;
  busy: boolean;
  error: string | null;
  /** Its refusal at the bot's weekly limit, with what the person can do about it. */
  atLimit?: ReactNode;
  /** That refusal still stands: sent again, it would only be refused again. */
  refusing?: boolean;
  button?: RefObject<HTMLButtonElement | null>;
  /** Nothing is written now: the connection is away, or this chat hasn't caught up on it. */
  held?: boolean;
};

/** The message going again at its plan's reset, as the card holds it: null where it can't. */
export type AtReset = {
  at: number;
  /** Pressed for: it waits. */
  waiting: boolean;
  /** Has it go again then, or no longer. */
  set: (cancel: boolean) => void;
  busy: boolean;
  error: string | null;
  /** Its button or Cancel, whichever is there, for focus to go from one to the other. */
  button: RefObject<HTMLButtonElement | null>;
};

/**
 * That it waits, with Cancel, under whichever card the run has. The status is there, empty, before
 * it waits, so that a screen reader says it once it does.
 */
export function WaitsForReset({
  atReset,
  now,
  computer,
  className,
}: {
  atReset: AtReset;
  now: number;
  /** The one that has to be awake then. */
  computer: string;
  className: string;
}) {
  const { at, waiting } = atReset;
  return (
    <p
      className={waiting ? `${className} reset-wait` : "visually-hidden"}
      data-testid={waiting ? "waits-for-reset" : undefined}
    >
      <span role="status">
        {waiting && W.tryingAtIfAwake(untilWords(at, Math.min(at, now)), computer)}
      </span>
      {waiting && (
        <button
          ref={atReset.button}
          type="button"
          className="button"
          data-size="sm"
          data-testid="cancel-at-reset"
          disabled={atReset.busy}
          onClick={() => atReset.set(true)}
        >
          Cancel
        </button>
      )}
    </p>
  );
}

export function UsedUp({
  runId,
  chat,
  botName,
  used,
  binding,
  model = binding.model,
  accounts,
  connection,
  help,
  retry,
  retryAfterMove,
  atReset = null,
  notTried = null,
  runNow,
  announce = () => {},
}: {
  runId: string;
  /** The chat it is in. */
  chat?: string | undefined;
  botName: string;
  used: NonNullable<ReturnType<typeof usedUpOf>>;
  binding: BotBinding;
  /** The model a message sent now goes on: the chat's own, or its bot's. */
  model?: string | null;
  accounts: AccountsState;
  connection: ConnectionState;
  /** The card's Get help, while the subscription it names is still the bot's. */
  help?: ReactNode;
  retry: Retry | null;
  retryAfterMove?: MoveRetry | undefined;
  atReset?: AtReset | null;
  /** The try promised for the reset that didn't happen, and why; null for none. */
  notTried?: string | null;
  /** On a routine's run: Run now, where a person's message is sent again. */
  runNow?: RunNowParts | undefined;
  announce?: ((text: string) => void) | undefined;
}) {
  const bridge = useBridge();
  const now = useNow();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The subscription pressed that the sheet asks about first: another program's, or one whose list
  // doesn't have the bot's model.
  const [asking, setAsking] = useState<GatewayAccount | null>(null);
  const name = providerName(used.account, accounts.accounts);
  const computer = connection.computer ?? "this computer";
  // Moved off it since: the bot's subscription is another now.
  const movedTo =
    binding.account === used.account.id
      ? undefined
      : accounts.accounts.find((each) => each.id === binding.account);
  // A task can override its bot's model. A default or an unknown alias may still be
  // the same model, as can a different version of it.
  const task = useClawtrateSelector((s) =>
    used.model && chat ? s.tasksByBot[binding.botId]?.find((t) => t.key === chat) : undefined,
  );
  const next = parseModelRef(task?.modelOverride ?? task?.inheritedModel ?? binding.primary);
  const family =
    next?.provider === "claude"
      ? /^(?:claude-)?(opus|sonnet|haiku)(?:-\d+(?:[.-]\d+)*)?(?:\[1m\])?$/i
          .exec(next.model)?.[1]
          ?.toLowerCase()
      : undefined;
  const changed =
    used.model !== undefined &&
    task !== undefined &&
    binding.account === used.account.id &&
    family !== undefined &&
    family !== used.model.toLowerCase() &&
    canStartOn(used.account, now);
  // Paused for the week past that reset, the message would only be stopped again.
  const outlastsId = useId();
  const ownButton = useRef<HTMLButtonElement>(null);
  const outlasts = useWeekOutlasts({
    botId: binding.botId,
    at: movedTo === undefined && !changed && atReset ? atReset.at : null,
    ...{ now, announce },
    fallbackFocus: atReset?.button ?? ownButton,
  });
  // Its writes only on a connection that is connected and may manage, as the engine's other writes.
  const live = connection.status === "connected" && connection.canManage;
  // Try again only where it wouldn't just stop again: moved, off the free models that are used up,
  // or on a model the limit isn't about. Past the reset, the not-run card shows.
  const offFree = used.free === true && onOtherProvider(model);
  const canRetry =
    retry !== null &&
    ((live && (movedTo !== undefined || offFree)) ||
      (changed && connection.status === "connected" && connection.canOperate && !atReset?.waiting));
  const other =
    live && movedTo === undefined && !changed
      ? carryOnWith(used.account, accounts.accounts, now)
      : undefined;
  const bot = useClawtrateSelector((state) => state.bots.find((each) => each.id === binding.botId));
  const elsewhere =
    live && movedTo === undefined && !changed && other === undefined && bot
      ? carryOnElsewhere(bot, used.account, accounts.accounts, now)
      : undefined;
  // The level it moves with is said beside the press, which sends that one.
  const effort = other === undefined ? null : movedEffort(accounts, other, binding);
  const effortId = useId();
  // The selector caches by state. Use the same current destination as the button on each render.
  const transcripts = useClawtrateSelector((state) => state.transcripts);
  const here = other
    ? nextHereLine({ transcripts, connection }, chat, providerName(other, accounts.accounts))
    : null;
  const hereId = useId();
  const tasksByBot = useClawtrateSelector((state) => state.tasksByBot);
  // This chat's own is said above, with Cancel.
  const ends = other ? endsTriesLine(tasksByBot, [binding.botId], chat ?? "") : null;
  const endsId = useId();
  // One write: the Runs on sheet's move, the bot's model kept.
  const move = async () => {
    if (other === undefined || moving) return;
    if (leftOut(accounts, other, binding) === "ask") return setAsking(other);
    setMoving(true);
    setError(null);
    const state = bridge.getState();
    const bot = state.bots.find((each) => each.id === binding.botId);
    const to = { account: other.id, provider: other.provider, model: binding.model ?? "" };
    const reviewed =
      to.model === ""
        ? undefined
        : reviewedStart(
            { connection, accounts },
            {
              ...to,
              effort,
              permissions: bot?.permissions === "ask" ? "ask" : "full",
            },
          );
    try {
      await bridge.invoke({
        type: "changeBotAccount",
        botId: binding.botId,
        ...to,
        effort,
        ...(reviewed && { reviewed }),
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
    } catch (failure) {
      const said = failure instanceof Error ? failure.message : String(failure);
      setError(changedSince(said) ?? said);
    } finally {
      setMoving(false);
    }
  };
  const [until, forNow] = used.free
    ? [W.freeUsedUp, W.freeUsedUpForNow]
    : [W.usedUp, W.usedUpForNow];
  const line =
    movedTo !== undefined
      ? W.nowRunsOn(botName, providerName(movedTo, accounts.accounts))
      : used.model && used.until !== null
        ? `${W.modelLimit(used.model)} ${W.reportedReset(untilWords(used.until, now))}`
        : used.until === null
          ? forNow(name)
          : until(name, untilWords(used.until, now));
  const runs = (movedTo !== undefined || changed) && runNow?.button;
  const resetError =
    canRetry && (movedTo !== undefined || changed) ? null : (atReset?.error ?? null);
  const refused = error ?? (canRetry ? retry.error : null) ?? resetError;
  const again =
    movedTo === undefined && !changed && atReset !== null && !atReset.waiting ? atReset : null;
  const atButton = again && (
    <button
      ref={again.button}
      type="button"
      className="button reset-try"
      data-size="sm"
      {...(!canRetry && outlasts.words === null && { "data-variant": "primary" })}
      data-testid="try-at-reset"
      aria-describedby={outlasts.words === null ? undefined : outlastsId}
      disabled={again.busy}
      onClick={() => again.set(false)}
    >
      {W.tryAtIfAwake(untilWords(again.at, now), computer)}
    </button>
  );
  return (
    <div className="card fr-notice" data-testid="used-up" data-run={runId}>
      <p className="fr-name">{line}</p>
      {refused && (
        <p className="fr-line" role="alert">
          {refused}
        </p>
      )}
      {movedTo === undefined && atReset && (
        <WaitsForReset atReset={atReset} now={now} computer={computer} className="fr-line" />
      )}
      {notTried && (
        <p className="fr-line" data-testid="not-tried-at-reset">
          {notTried}
        </p>
      )}
      {outlasts.words && (
        <p id={outlastsId} className="fr-line" data-testid="week-outlasts">
          {outlasts.words}
        </p>
      )}
      {outlasts.after}
      {other && effort && (
        <p className="fr-line" id={effortId}>
          {`${providerName(other, accounts.accounts)} · `}
          <span data-testid="move-effort">{`${EFFORT_LABEL}: ${levelWord(effort)}`}</span>
        </p>
      )}
      {here && (
        <p className="fr-line" id={hereId}>
          {here}
        </p>
      )}
      {ends && (
        <p className="fr-line" id={endsId} data-testid="move-ends-tries">
          {ends}
        </p>
      )}
      {canRetry && retry.atLimit}
      {runNow?.under}
      {((canRetry && !retry.refusing) || runs || other || movedTo === undefined) && (
        <div className="fr-acts">
          {runs}
          {/* Refused at the bot's weekly limit, the refusal's own buttons are there instead. */}
          {!(canRetry && retry.refusing) && outlasts.button}
          {!canRetry && atButton}
          {canRetry && !retry.refusing ? (
            <button
              ref={retry.button}
              type="button"
              className="button"
              data-size="sm"
              {...(outlasts.words === null && { "data-variant": "primary" })}
              data-testid="used-up-retry"
              disabled={retry.busy || retry.held === true}
              onClick={retry.send}
            >
              {retry.word}
            </button>
          ) : other ? (
            <button
              type="button"
              className="button"
              data-size="sm"
              {...(atReset === null && { "data-variant": "primary" })}
              data-testid="move-to"
              aria-describedby={
                [effort && effortId, here && hereId, ends && endsId].filter(Boolean).join(" ") ||
                undefined
              }
              disabled={moving}
              onClick={() => void move()}
            >
              {W.moveTo(providerName(other, accounts.accounts))}
            </button>
          ) : (
            elsewhere && (
              <button
                type="button"
                className="button"
                data-size="sm"
                {...(atReset === null && { "data-variant": "primary" })}
                data-testid="use-instead"
                onClick={() => setAsking(elsewhere)}
              >
                {W.goOnWith(agentName(elsewhere))}
              </button>
            )
          )}
          {canRetry && atButton}
          {movedTo === undefined && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-testid="view-in-providers"
              data-account={used.account.id}
              onClick={() => requestProvidersPage(used.account.id)}
            >
              {W.viewInProviders}
            </button>
          )}
          {movedTo === undefined && help}
        </div>
      )}
      {asking && (
        <RunsOnSheet
          botId={binding.botId}
          botName={botName}
          binding={binding}
          accounts={accounts}
          connection={connection}
          admin={live}
          announce={() => {}}
          onClose={() => setAsking(null)}
          chat={chat}
          to={asking}
          retryAfterMove={retryAfterMove}
        />
      )}
    </div>
  );
}
