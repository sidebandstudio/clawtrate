// A bot's weekly limit in tokens (#4659): what it used this week as the engine counts it, the
// dialog that sets, changes or removes its limit, the notice after with its Undo, and the button
// Usage shows. Only what the engine says: a week not read yet has no numbers. The chat opens the
// dialog too, so nothing here may bring in a style sheet: it would load before the app's own.
import {
  gatewayStamp,
  type Bot,
  type BotWeek,
  type UsageHistory,
  type WeekLimit,
  type WeekLimitAsked,
} from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { canChangeBots } from "../bots/line-words.ts";
import { providerName, providerPlan } from "../bots/runs-on-words.ts";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";
import { CloseIcon } from "../icons.tsx";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { fullCount, shortCount } from "../settings/usage-chart.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useNow } from "./parts.tsx";
import {
  lastWeek,
  lastWeekWords,
  limitEnds,
  limitNow,
  limitReadout,
  limitSaved,
  notReported,
  pausedNow,
  TOKENS_REFUSED,
  tokensTyped,
  WEEK_LIMIT_WORDS as W,
} from "./week-limit-words.ts";
import { deviceTimeZone } from "./words.ts";

/**
 * Each bot's week, on an engine that can hold a limit: read as it is first shown, and again when its
 * limit changes, a run of it starts or ends, its week turns or the app connects again. One that
 * failed is asked again at the next tick.
 */
export function useBotWeeks(bots: readonly Bot[], shown: boolean): ReadonlyMap<string, BotWeek> {
  const bridge = useBridge();
  const { connection, tasksByBot } = useClawtrateState();
  const now = useNow();
  // A Member cannot read weekly usage, including a previous manager's cached result.
  const member = connection.cantRunComputer === true && !connection.canManage;
  const online = !member && connection.status === "connected";
  const at = JSON.stringify([connection.gatewayId, connection.target, connection.connectedAt]);
  const [held, setHeld] = useState<{ at: string; weeks: ReadonlyMap<string, BotWeek> }>({
    at,
    weeks: new Map(),
  });
  const weeks = held.at === at ? held.weeks : null;
  const wanted = JSON.stringify(
    bots
      .filter((bot) => bot.weekLimit !== undefined)
      .map((bot) => {
        const going = (tasksByBot[bot.id] ?? [])
          .filter((task) => task.status === "running")
          .map((task) => task.key);
        const week = weeks?.get(bot.id);
        // Each tick until the engine's own week has turned: its clock may be behind this one.
        const turned = week !== undefined && now >= week.resetsAt ? now : null;
        return [bot.id, JSON.stringify([at, bot.weekLimit, bot.usedAt, going, turned])];
      }),
  );
  const asked = useRef(new Map<string, string>());
  useEffect(() => {
    if (!shown || !online) return asked.current.clear();
    for (const [botId, key] of JSON.parse(wanted) as [string, string][]) {
      if (asked.current.get(botId) === key) continue;
      asked.current.set(botId, key);
      bridge.invoke({ type: "readBotWeek", botId, stamp: gatewayStamp(connection) }).then(
        (week) => {
          if (asked.current.get(botId) !== key) return;
          setHeld((was) => ({
            at,
            weeks: new Map(was.at === at ? was.weeks : []).set(botId, week),
          }));
        },
        // Not known: what was read before stays, and no number shows without one.
        () => {
          if (asked.current.get(botId) === key) asked.current.delete(botId);
        },
      );
    }
    // The connection is read through `wanted`, which has its hello.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, wanted, shown, online, now]);
  return member ? NO_WEEKS : (weeks ?? NO_WEEKS);
}
const NO_WEEKS: ReadonlyMap<string, BotWeek> = new Map();

/** A limit as a person would set it again; null for none. */
const askedOf = (limit: WeekLimit | null): WeekLimitAsked | null =>
  limit && { tokens: limit.tokens, pause: limit.pause, once: limit.until !== undefined };

const same = (a: WeekLimitAsked | null, b: WeekLimitAsked | null) =>
  a === b ||
  (a !== null && b !== null && a.tokens === b.tokens && a.pause === b.pause && a.once === b.once);

/** The same limit as the engine keeps it: one week's is another once set again in the next. */
const sameKept = (a: WeekLimit | null, b: WeekLimit | null) =>
  same(askedOf(a), askedOf(b)) && a?.until === b?.until;

/**
 * The change just made: what it was, what it is, for the notice and its Undo. `until`: when what it was
 * would have ended, for one week only.
 */
type Changed = {
  bot: Bot;
  was: WeekLimitAsked | null;
  until: number | undefined;
  to: WeekLimitAsked | null;
  words: string;
};

/**
 * The dialog that limits a bot, and the notice after a change with its Undo. `open` shows the
 * dialog for a bot; `remove` takes off, at once and with no Undo, a limit its agent's program can't
 * be held to, which can't be set again there.
 */
export function useWeekLimit(
  announce: (text: string) => void,
  /** Where the keyboard goes when what opened the dialog is gone as it closes. */
  fallbackFocus?: RefObject<HTMLElement | null>,
): {
  open: (botId: string) => void;
  remove: (bot: Bot) => void;
  dialog: ReactNode;
  notice: ReactNode;
} {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [botId, setBotId] = useState<string | null>(null);
  const notices = useActionRunner(announce);
  const bot = state.bots.find((each) => each.id === botId && each.weekLimit !== undefined);
  const stamped = () => screenStamp(bridge, shownStamp(state.connection));
  const write = async (id: string, limit: WeekLimitAsked | null, until?: number) =>
    void (await bridge.invoke({
      type: "setBotWeekLimit",
      botId: id,
      limit,
      ...(until !== undefined && { until }),
      stamp: await stamped(),
    }));
  /**
   * Whether the week that ended at `until` is over, by the engine's own week as `limitNow` has it. The
   * engine decides again as it writes; one from before `until` would limit the new week.
   */
  const isOver = async (botId: string, until: number) => {
    const week = await bridge
      .invoke({ type: "readBotWeek", botId, stamp: await stamped() })
      .catch(() => null);
    return until <= (week?.from ?? Date.now());
  };
  const undo = ({ bot, was, until, to }: Changed) =>
    void notices.run("put the limit back", async () => {
      // Someone changed it since: that change stays.
      const now = bridge.getState().bots.find((each) => each.id === bot.id)?.weekLimit;
      const is = askedOf(now ?? null);
      if (now === undefined || !(same(is, to) || same(is, was))) throw new Error(W.changed);
      if (until !== undefined && (await isOver(bot.id, until))) throw new Error(W.weekOver);
      await write(bot.id, was, until);
      announce(was === null ? `${bot.name}'s limit removed` : `${bot.name}'s limit put back`);
    });
  const told = (changed: Changed) => {
    setBotId(null);
    notices.show({
      text: changed.words,
      tone: "info",
      action: { label: "Undo", undo: true, onSelect: () => undo(changed) },
    });
  };
  return {
    open: setBotId,
    remove: (gone) =>
      void notices.run("remove the limit", async () => {
        await write(gone.id, null);
        notices.show({ text: limitSaved(gone.name, null, null), tone: "info" });
      }),
    dialog: bot && (
      <WeekLimitDialog
        key={bot.id}
        bot={bot}
        write={(limit) => write(bot.id, limit)}
        onClose={() => setBotId(null)}
        onChanged={told}
        fallbackFocus={fallbackFocus}
      />
    ),
    notice: notices.notice && (
      <RailNoticeLine notice={notices.notice} dismiss={notices.dismiss} onHold={notices.hold} />
    ),
  };
}

/** The bot's own use by the day over the last month, for what it used last week; null without it. */
function useDays(): UsageHistory | null {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [days, setDays] = useState<UsageHistory | null>(null);
  useEffect(() => {
    let live = true;
    bridge
      .invoke({
        type: "readUsageHistory",
        stamp: gatewayStamp(connection),
        range: "30d",
        timeZone: deviceTimeZone(),
      })
      .then(
        (history) => live && setDays(history),
        () => undefined,
      );
    return () => {
      live = false;
    };
    // Read once, as the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge]);
  return days;
}

/** Sets, changes or removes one bot's weekly limit. Pausing new work, every week, is the default. */
function WeekLimitDialog({
  bot,
  write,
  onClose,
  onChanged,
  fallbackFocus,
}: {
  bot: Bot;
  write: (limit: WeekLimitAsked | null) => Promise<void>;
  onClose: () => void;
  onChanged: (changed: Changed) => void;
  fallbackFocus: RefObject<HTMLElement | null> | undefined;
}) {
  const { accounts } = useClawtrateState();
  const id = useId();
  const now = useNow();
  const week = useBotWeeks([bot], true).get(bot.id) ?? null;
  const last = lastWeek(useDays(), bot.id, week);
  const was = limitNow(bot, week, now);
  /** The limit the person last saw here: as the dialog opened, or as they were told it changed. */
  const seen = useRef(bot.weekLimit ?? null);
  const [typed, setTyped] = useState(was === null ? "" : fullCount(was.tokens));
  const [pause, setPause] = useState(was?.pause ?? true);
  const [once, setOnce] = useState(was?.until !== undefined);
  const [error, setError] = useState<{ at: "tokens" | "save"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const tokens = tokensTyped(typed);
  const asked = tokens === null ? null : { tokens, pause, once };
  const already = pausedNow(was, week) && same(asked, askedOf(was));
  const read = limitReadout(bot.name, tokens, pause, week, already);
  const account = accounts.accounts.find(
    (each) => each.id === accounts.bindings.find((binding) => binding.botId === bot.id)?.account,
  );

  const change = async (to: WeekLimitAsked | null) => {
    if (busy) return;
    if (same(to, askedOf(was))) return onClose();
    const kept = bot.weekLimit ?? null;
    if (!sameKept(kept, seen.current)) {
      // Someone else changed it: said once, and the next press goes through.
      seen.current = kept;
      return setError({ at: "save", text: W.changed });
    }
    setBusy(true);
    setError(null);
    try {
      await write(to);
      const limit = to && {
        tokens: to.tokens,
        pause: to.pause,
        held: true,
        ...(to.once && { until: week?.resetsAt ?? 0 }),
      };
      const words = limitSaved(bot.name, limit, week);
      onChanged({ bot, was: askedOf(was), until: was?.until, to, words });
    } catch (failure) {
      setBusy(false);
      setError({ at: "save", text: failure instanceof Error ? failure.message : String(failure) });
    }
  };
  const save = () => {
    if (asked !== null) return void change(asked);
    setError({ at: "tokens", text: TOKENS_REFUSED });
    field.current?.focus();
  };
  const problem = (at: "tokens" | "save") =>
    error?.at === at && (
      <p className="b-field-error" role="alert" id={`${id}-${at}-error`}>
        {error.text}
      </p>
    );
  const part = tokens === null || week === null ? 0 : Math.min(100, (week.used * 100) / tokens);
  return (
    <Dialog
      kind="copy"
      labelledBy={`${id}-title`}
      onClose={() => !busy && onClose()}
      testId="week-limit"
      fallbackFocus={fallbackFocus}
    >
      <form
        className="b-sheet wl-sheet"
        aria-busy={busy}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <header className="b-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {W.title(bot.name)}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          <div className="wl-bot">
            <Avatar bot={bot} />
            <span>
              <b>
                <bdi>{bot.name}</bdi>
              </b>
              {account && (
                <small>
                  {[providerName(account, accounts.accounts), providerPlan(account)]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              )}
            </span>
          </div>
          <div className="wl-box">
            <div aria-live="polite" data-testid="week-limit-says">
              <p className="wl-says">
                {read.says.before}
                {read.says.tokens && (
                  <>
                    <strong>{read.says.tokens}</strong> {W.across}.
                  </>
                )}
              </p>
              <div className="wl-bar" aria-hidden="true">
                <i style={{ width: `${part}%` }} />
              </div>
              <div className="wl-used">
                <span>{read.used}</span>
                <span>{tokens !== null && shortCount(tokens)}</span>
              </div>
              {read.state && (
                <p className="wl-state" data-now={read.now || undefined}>
                  {read.state}
                </p>
              )}
            </div>
            <div className="wl-number">
              <label htmlFor={`${id}-tokens`}>{W.field}</label>
              <input
                ref={field}
                id={`${id}-tokens`}
                className="input"
                data-b-focus=""
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={typed}
                readOnly={busy}
                aria-invalid={error?.at === "tokens" || undefined}
                aria-describedby={
                  [error?.at === "tokens" && `${id}-tokens-error`, last && `${id}-last`]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onChange={(event) => {
                  setTyped(event.target.value);
                  setError(null);
                }}
                onBlur={() => tokens !== null && setTyped(fullCount(tokens))}
              />
            </div>
            {last && (
              <p className="wl-last" id={`${id}-last`}>
                {lastWeekWords(last)}
              </p>
            )}
            {problem("tokens")}
          </div>
          <div className="wl-row">
            <span>{W.atLimit}</span>
            <Select
              label={W.atLimit}
              disabled={busy}
              labelShown={false}
              value={pause ? "pause" : "warn"}
              choices={[
                { value: "pause", label: W.pause },
                { value: "warn", label: W.warn },
              ]}
              onChoose={(value) => setPause(value === "pause")}
            />
          </div>
          <div className="wl-row">
            <span>{W.duration}</span>
            <Select
              label={W.duration}
              disabled={busy}
              labelShown={false}
              value={once ? "once" : "every"}
              choices={[
                { value: "every", label: W.every },
                { value: "once", label: W.once },
              ]}
              onChoose={(value) => setOnce(value === "once")}
            />
          </div>
          <p className="wl-ends" data-testid="week-limit-ends">
            {limitEnds(once, was, week)}
          </p>
        </div>
        <footer className="b-foot">
          {problem("save")}
          <div className="wl-actions">
            {was !== null && (
              <button
                type="button"
                className="button"
                data-variant="danger"
                disabled={busy}
                onClick={() => void change(null)}
              >
                {W.remove}
              </button>
            )}
            <button type="button" className="button" disabled={busy} onClick={onClose}>
              {W.cancel}
            </button>
            <button type="submit" className="button" data-variant="primary" disabled={busy}>
              {was === null ? W.set : W.save}
            </button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}

/** What the bot's agent program is called. */
export function useAgentName(botId: string): string {
  const { bindings } = useClawtrateState().accounts;
  const agent = bindings.find((each) => each.botId === botId)?.provider ?? "";
  return ENGINE_AGENT_NAMES[agent] ?? "Its agent";
}

/**
 * Set limit, Edit limit or Paused, for who may change the bot's settings. Off, with the reason,
 * where its agent's program doesn't say what a run used. Anyone else sees only that it is paused.
 */
export function WeekLimitButton({
  bot,
  week,
  row = false,
  onOpen,
}: {
  bot: Bot;
  week: BotWeek | null;
  /** In the list of bots, where it also says that new work is paused. */
  row?: boolean;
  onOpen: (botId: string) => void;
}) {
  const { connection } = useClawtrateState();
  const agent = useAgentName(bot.id);
  const now = useNow();
  const limit = limitNow(bot, week, now);
  const paused = pausedNow(limit, week);
  if (!canChangeBots(connection))
    return row && paused ? <span className="u-bot-state">{W.paused}</span> : null;
  const off = week?.reports === false;
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-testid="week-limit-open"
      data-bot={bot.id}
      disabled={off}
      title={off ? notReported(agent) : undefined}
      aria-label={`${limit === null ? W.set : W.edit} for ${bot.name}${paused ? ", new work paused" : ""}`}
      aria-description={off ? notReported(agent) : undefined}
      onClick={() => onOpen(bot.id)}
    >
      {row && paused ? W.paused : limit === null ? W.set : W.edit}
    </button>
  );
}
