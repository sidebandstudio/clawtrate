// A bot's weekly limit in tokens (#4659): what it used this week as the engine counts it, the
// dialog that sets, changes or removes its limit, the notice after with its Undo, and the button
// and rows Usage shows. Only what the engine says: a week not read yet has no numbers.
import {
  gatewayStamp,
  type Bot,
  type BotWeek,
  type UsageHistory,
  type WeekLimit,
  type WeekLimitAsked,
} from "@clawtrate/core";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { canChangeBots } from "../bots/line-words.ts";
import { providerName, providerPlan } from "../bots/runs-on-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";
import { CalendarIcon, CloseIcon, PauseIcon, SlidersIcon } from "../icons.tsx";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { SettingsCard, SettingsGroup, SettingsRow } from "../settings/parts.tsx";
import { fullCount, shortCount } from "../settings/usage-chart.ts";
import { CloseSettings } from "../settings-close.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useNow } from "./parts.tsx";
import {
  lastWeek,
  lastWeekWords,
  limitEnds,
  limitNow,
  limitReadout,
  limitRow,
  limitSaved,
  notReported,
  pausedNow,
  TOKENS_REFUSED,
  tokensTyped,
  WEEK_LIMIT_WORDS as W,
  weekRow,
} from "./week-limit-words.ts";
import { deviceTimeZone } from "./words.ts";
import "./week-limit.css";

/**
 * Each bot's week, on an engine that can hold a limit: read as it is first shown, and again when its
 * limit changes, a run of it starts or ends, its week turns or the app connects again.
 */
export function useBotWeeks(bots: readonly Bot[], shown: boolean): ReadonlyMap<string, BotWeek> {
  const bridge = useBridge();
  const { connection, tasksByBot } = useClawtrateState();
  const now = useNow();
  const online = connection.status === "connected";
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
        return [bot.id, JSON.stringify([at, bot.weekLimit, going, turned])];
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
        () => undefined,
      );
    }
    // The connection is read through `wanted`, which has its hello.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, wanted, shown, online]);
  return weeks ?? NO_WEEKS;
}
const NO_WEEKS: ReadonlyMap<string, BotWeek> = new Map();

/** A limit as a person would set it again; null for none. */
const askedOf = (limit: WeekLimit | null): WeekLimitAsked | null =>
  limit && { tokens: limit.tokens, pause: limit.pause, once: limit.until !== undefined };

const same = (a: WeekLimitAsked | null, b: WeekLimitAsked | null) =>
  a === b ||
  (a !== null && b !== null && a.tokens === b.tokens && a.pause === b.pause && a.once === b.once);

/** The change just made: what it was, what it is, for the notice and its Undo. */
type Changed = { bot: Bot; was: WeekLimitAsked | null; to: WeekLimitAsked | null; words: string };

/**
 * The dialog that limits a bot, and the notice after a change with its Undo. `open` shows the
 * dialog for a bot; `remove` takes off, at once and with no Undo, a limit its agent's program can't
 * be held to, which can't be set again there.
 */
export function useWeekLimit(announce: (text: string) => void): {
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
  const write = async (id: string, limit: WeekLimitAsked | null) =>
    void (await bridge.invoke({
      type: "setBotWeekLimit",
      botId: id,
      limit,
      stamp: await screenStamp(bridge, shownStamp(state.connection)),
    }));
  const undo = ({ bot, was, to }: Changed) =>
    void notices.run("put the limit back", async () => {
      // Someone changed it since: that change stays.
      const now = bridge.getState().bots.find((each) => each.id === bot.id)?.weekLimit;
      const is = askedOf(now ?? null);
      if (now === undefined || !(same(is, to) || same(is, was))) throw new Error(W.changed);
      await write(bot.id, was);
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
}: {
  bot: Bot;
  write: (limit: WeekLimitAsked | null) => Promise<void>;
  onClose: () => void;
  onChanged: (changed: Changed) => void;
}) {
  const { accounts } = useClawtrateState();
  const id = useId();
  const now = useNow();
  const week = useBotWeeks([bot], true).get(bot.id) ?? null;
  const last = lastWeek(useDays(), bot.id, week);
  const was = limitNow(bot, week, now);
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
      onChanged({ bot, was: askedOf(was), to, words: limitSaved(bot.name, limit, week) });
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
                    <strong>{read.says.tokens}</strong>.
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
function useAgentName(botId: string): string {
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

/** On a bot's own page of Usage: its limit and its week. */
export function BotLimits({
  bot,
  week,
  onOpen,
  onRemove,
}: {
  bot: Bot;
  week: BotWeek | null;
  onOpen: (botId: string) => void;
  onRemove: (bot: Bot) => void;
}) {
  const { connection } = useClawtrateState();
  const agent = useAgentName(bot.id);
  const now = useNow();
  const closeSettings = useContext(CloseSettings);
  const may = canChangeBots(connection);
  const limit = limitNow(bot, week, now);
  const held = week?.reports !== false;
  const row = limitRow(bot.name, limit, week);
  const daily = () => {
    closeSettings?.();
    requestBotSettings(bot.id, "run-limit");
  };
  return (
    <SettingsGroup
      heading={
        <>
          Limits for <bdi>{bot.name}</bdi>
        </>
      }
      foot={may ? undefined : W.managers}
    >
      <SettingsCard testId="week-limit-rows">
        <SettingsRow
          icon={held && row.paused ? <PauseIcon /> : <SlidersIcon />}
          title={row.title}
          line={
            held ? (
              limit === null && !may ? undefined : (
                row.line
              )
            ) : (
              <>
                {notReported(agent)} Use the{" "}
                <button type="button" className="link-button" onClick={daily}>
                  {W.dailyLimit}
                </button>{" "}
                instead.
              </>
            )
          }
        >
          {!held && limit !== null && may ? (
            <button type="button" className="button" data-size="sm" onClick={() => onRemove(bot)}>
              {W.remove}
            </button>
          ) : (
            <WeekLimitButton bot={bot} week={week} onOpen={onOpen} />
          )}
        </SettingsRow>
        {held && week && (
          <SettingsRow icon={<CalendarIcon />} title={W.week} line={weekRow(week).line}>
            {weekRow(week).value}
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsGroup>
  );
}
