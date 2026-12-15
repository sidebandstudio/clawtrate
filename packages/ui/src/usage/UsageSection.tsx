// Settings, Usage (docs/design/controls.md, sections 16 and 17): the limits
// providers report, as the gateway reports them and with their time; every
// budget; usage by bot and by source, for a period.

import {
  budgetPercent,
  currentCount,
  listedBots,
  type Bot,
  type Budget,
  type ConnectionState,
  type HostInfo,
  type LimitWindow,
  type BudgetRoutine,
  MAX_BOTS,
  type UsagePeriod,
  type UsageReport,
} from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo, type AgentLogoKey } from "../agent-logos.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { ChevronIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { BudgetForm, type BudgetTarget } from "./Budget.tsx";
import { Bars, PeriodChoice, useNow, useUsageReport } from "./parts.tsx";
import {
  asOf,
  NO_LIMITS,
  noLimitsLine,
  botBars,
  figureAge,
  botsLeftOut,
  budgetLine,
  full,
  kindWord,
  LIMITS_ERROR,
  limitsErrorOn,
  LIMITS_LOADING,
  limitsNone,
  limitWords,
  PARTIAL_COUNT,
  refreshFailed,
  sourceBars,
  sourcesNote,
  stillCounted,
  tokensFigure,
  costValue,
  PERIODS,
  USAGE_COUNTING,
  USAGE_LOADING,
  usageError,
  USAGE_WAITING,
  zoneWords,
  deviceTimeZone,
} from "./words.ts";
import { machineName } from "../format.ts";
import "./usage.css";

/**
 * One provider limit in the Provider limits card: which provider and window, its share large, its
 * bar, and when it resets. The gateway's time is the label's.
 */
function Limit({
  provider,
  window,
  updatedAt,
  agent,
}: {
  provider: string;
  window: LimitWindow;
  updatedAt: number | null;
  agent: AgentLogoKey | null;
}) {
  const words = limitWords(provider, window, updatedAt);
  return (
    <div className="c-limit" data-tone={words.tone} data-testid="limit">
      <span className="c-limit-which settings-card-title">
        <Named agent={agent}>{words.heading}</Named>
      </span>
      <span className="c-limit-share">
        <span className="c-limit-big">{words.percent}</span> used
      </span>
      {words.resetLine && <small className="c-limit-reset">{words.resetLine}</small>}
      <div
        className="c-meter-bar"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(window.usedPercent, 100)}
        aria-label={words.spoken}
      >
        <span style={{ width: `${words.width}%` }} />
      </div>
    </div>
  );
}

/** A subscription's name, on the engine beside its agent's logo. */
function Named({ agent, children }: { agent: AgentLogoKey | null; children: string }) {
  return agent ? (
    <span className="c-limit-named">
      <AgentLogo logo={agent} className="b-value-logo" />
      {children}
    </span>
  ) : (
    children
  );
}

/** A group's heading, with when its figures are from said once beside it, and its "i". */
function GroupHeading({
  name,
  when,
  info,
}: {
  name: string;
  when?: string | null;
  info?: { id: string; text: ReactNode } | null;
}) {
  return (
    <>
      <h4 className="b-group c-group">
        <span>
          {name}
          {info && <InfoTip id={info.id} about={name} />}
        </span>
        {when && <span className="c-group-when">{when}</span>}
      </h4>
      {info && <InfoCard id={info.id}>{info.text}</InfoCard>}
    </>
  );
}

/** The limits providers report: one card, a row each window, and the gateway's time once. */
function Limits() {
  const state = useClawtrateState();
  const limits = state.usage?.limits;
  // The engine reads each limit from its own subscription: the gateway's caveat isn't its.
  const note = state.connection.engine
    ? null
    : {
        id: "limits-note",
        text: "The gateway doesn't say which of your accounts a limit is about, and a limit says nothing about what a run will do.",
      };
  const name = state.connection.engine ? "Limits" : "Provider limits";
  // On the engine each subscription's row carries its agent's logo; a gateway's rows draw none.
  const agentOf = (provider: string) =>
    state.connection.engine ? engineAgentLogo(provider) : null;
  if (!limits || limits.status === "unknown" || limits.status === "error")
    return (
      <>
        <GroupHeading name={name} info={note} />
        <p
          className="b-hint"
          role="status"
          style={{ marginTop: 0 }}
          data-testid={limits?.status === "error" ? "limits-error" : undefined}
        >
          {limits?.status !== "error"
            ? LIMITS_LOADING
            : state.connection.engine
              ? limitsErrorOn(machineName(state.connection))
              : LIMITS_ERROR}
        </p>
      </>
    );
  // An agent that never reports its limits has a row of its own that says so, with no bar.
  const never = state.connection.engine
    ? limits.providers.filter((each) => NO_LIMITS.includes(each.provider))
    : [];
  const others = limits.providers.filter((each) => !never.includes(each));
  const reporting = others.filter((each) => each.windows.length > 0);
  // With nothing reported, one line says so; a provider that failed to say keeps its row.
  const silent = others.filter(
    (each) => each.windows.length === 0 && (reporting.length > 0 || each.error),
  );
  return (
    <>
      <GroupHeading
        name={name}
        when={limits.updatedAt === null || reporting.length === 0 ? null : asOf(limits.updatedAt)}
        info={note}
      />
      <div data-testid="limits">
        {
          <div className="facts settings-card c-limits">
            {/* Nothing reported: one card row, the state and when it was read (rule 12). */}
            {/* Unless the only rows are agents that never report. */}
            {reporting.length === 0 && (others.length > 0 || never.length === 0) && (
              <div
                className="c-limit"
                role="status"
                aria-label={limitsNone(limits.updatedAt)}
                data-testid="limits-none"
              >
                <span className="c-limit-which settings-card-title c-limit-none">
                  No limits reported
                </span>
                {limits.updatedAt !== null && (
                  <span className="c-limit-figures">{asOf(limits.updatedAt)}</span>
                )}
              </div>
            )}
            {reporting.flatMap((provider) =>
              provider.windows.map((window) => (
                <Limit
                  key={`${provider.provider}:${window.label}`}
                  provider={provider.displayName}
                  window={window}
                  updatedAt={limits.updatedAt}
                  agent={agentOf(provider.provider)}
                />
              )),
            )}
            {silent.map((each) => (
              <div className="c-limit" key={each.provider} data-testid="limit-silent">
                <span className="c-limit-which settings-card-title">
                  <Named agent={agentOf(each.provider)}>{each.displayName}</Named>
                </span>
                <span className="c-limit-figures" title={each.error ?? undefined}>
                  {each.error ? `No limits reported: ${each.error}` : "No limits reported"}
                </span>
              </div>
            ))}
            {never.map((each) => (
              <div className="c-limit c-limit-line" key={each.provider} data-testid="limit-never">
                <span className="c-limit-which settings-card-title">
                  <Named agent={agentOf(each.provider)}>{each.displayName}</Named>
                </span>
                <span className="c-limit-note">{noLimitsLine(each.provider)}</span>
              </div>
            ))}
          </div>
        }
      </div>
    </>
  );
}

/** Every budget, each with its count, and the form to add or change one. */
function Budgets({
  bots,
  canSet,
  announce,
}: {
  bots: readonly Bot[];
  canSet: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const usage = state.usage;
  const now = useNow();
  const [adding, setAdding] = useState(false);
  // The saved budget whose form is open, opened from its own row.
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState<string>("");
  const [routines, setRoutines] = useState<BudgetRoutine[] | null>(null);
  // A failed read of the routines is said, and asked again with Try again: never an empty list.
  const [routinesError, setRoutinesError] = useState<string | null>(null);
  useEffect(() => {
    if (!adding || routines || routinesError) return;
    let live = true;
    bridge
      .invoke({ type: "listRoutines" })
      .then((list) => live && setRoutines(list))
      .catch(
        (failure: unknown) =>
          live && setRoutinesError(failure instanceof Error ? failure.message : String(failure)),
      );
    return () => {
      live = false;
    };
  }, [adding, routines, routinesError, bridge]);
  const name = (botId: string) => bots.find((bot) => bot.id === botId)?.name ?? botId;
  if (usage?.budgetsStatus === "unavailable")
    return (
      <p className="b-hint" role="status" style={{ marginTop: 0 }}>
        This gateway keeps no preferences for this connection, so a budget can't be kept.
      </p>
    );
  const budgets = usage?.budgets ?? [];
  const targets: Array<[string, string, BudgetTarget]> = [
    // The bots the rail lists (F-562).
    ...listedBots(state).map((bot): [string, string, BudgetTarget] => [
      `bot:${bot.id}`,
      bot.name,
      { botId: bot.id, routineId: null, routineName: null },
    ]),
    ...(routines ?? []).map((routine): [string, string, BudgetTarget] => [
      `routine:${routine.id}`,
      `Routine ${routine.name} (${name(routine.botId)})`,
      { botId: routine.botId, routineId: routine.id, routineName: routine.name },
    ]),
  ];
  const chosen = targets.find(([id]) => id === target) ?? null;
  const who = (budget: Budget) =>
    budget.routineId
      ? `Routine ${budget.routineName ?? budget.routineId} (${name(budget.botId)})`
      : name(budget.botId);
  const edited = budgets.find((each) => each.id === editing) ?? null;
  const closeEditor = (id: string) => {
    setEditing(null);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-budget="${id}"] button.b-open`)?.focus(),
    );
  };
  return (
    <>
      <div className="facts settings-card" data-testid="budgets">
        {budgets.length === 0 && (
          <div data-testid="budgets-none">
            <span>No budgets</span>
          </div>
        )}
        {budgets.map((budget) => {
          const count = currentCount(usage, budget, now);
          const percent = budgetPercent(budget, count?.used ?? null);
          const reached =
            percent !== null && percent >= 100
              ? " · reached"
              : percent !== null && percent >= 80
                ? ` · ${percent}%`
                : "";
          // The row's value: the count, and the budget's time zone when it isn't this device's.
          const zone =
            budget.timeZone === deviceTimeZone() ? "" : ` · ${zoneWords(budget.timeZone)}`;
          const value = `${budgetLine(budget, count)}${zone}${reached}`;
          // Said to a screen reader in the same words, with its kind.
          const line = `${who(budget)} · ${kindWord(budget.period)} · ${value}`;
          const main = (
            <>
              <span className="b-row-main">
                <span>{who(budget)}</span>
                {count?.partial && <small title={PARTIAL_COUNT}>Partial count</small>}
              </span>
              <span className="b-open-value">
                <span>{value}</span>
              </span>
            </>
          );
          // A saved budget's row opens its own form; read-only, it is a value only.
          return canSet ? (
            <div key={budget.id} data-budget={budget.id}>
              <button
                type="button"
                className="b-open"
                aria-label={`${line}. Shown only. Change.`}
                onClick={() => {
                  setAdding(false);
                  setEditing(budget.id);
                }}
              >
                {main}
                <ChevronIcon />
              </button>
            </div>
          ) : (
            <div className="b-row" key={budget.id} data-budget={budget.id}>
              {main}
            </div>
          );
        })}
        {canSet && !adding && !edited && (
          <div className="settings-card-row">
            <span className="settings-card-text">
              <span className="settings-card-title">Add a budget</span>
              <small>A warning for one bot or one routine. Nothing is stopped.</small>
            </span>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-testid="budget-add"
              aria-label="Add a budget"
              onClick={() => {
                setEditing(null);
                setAdding(true);
              }}
            >
              Add
            </button>
          </div>
        )}
      </div>
      {canSet && edited && (
        <div data-testid="budget-edit-form">
          <BudgetForm
            key={edited.id}
            target={{
              botId: edited.botId,
              routineId: edited.routineId,
              routineName: edited.routineName,
            }}
            existing={edited}
            canSave={!edited.routineId || !currentCount(usage, edited, now)?.error}
            name={
              edited.routineId ? `routine ${edited.routineName ?? edited.routineId}` : who(edited)
            }
            announce={announce}
            onDone={() => closeEditor(edited.id)}
          />
        </div>
      )}
      {canSet && adding && (
        <div
          className="c-form"
          data-testid="budget-add-form"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setAdding(false);
            setTarget("");
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>('[data-testid="budget-add"]')?.focus(),
            );
          }}
        >
          <label>
            For
            <select
              className="input"
              value={target}
              data-testid="budget-target"
              onChange={(event) => setTarget(event.target.value)}
            >
              <option value="">Choose a bot or a routine</option>
              {targets.map(([id, words]) => (
                <option key={id} value={id}>
                  {words}
                </option>
              ))}
            </select>
          </label>
          {routines === null && !routinesError && (
            <p className="b-hint" style={{ margin: 0 }}>
              Reading the routines…
            </p>
          )}
          {routinesError && (
            <p className="b-hint" style={{ margin: 0 }} data-testid="routines-error">
              Couldn't read the routines: {routinesError}{" "}
              <button type="button" className="link-button" onClick={() => setRoutinesError(null)}>
                Try again
              </button>
            </p>
          )}
          {chosen ? (
            <BudgetForm
              key={chosen[0]}
              target={chosen[2]}
              existing={budgets.find((each) => each.id === chosen[0]) ?? null}
              name={chosen[2].routineId ? `routine ${chosen[2].routineName}` : chosen[1]}
              announce={announce}
              onDone={() => {
                setAdding(false);
                setTarget("");
              }}
            />
          ) : (
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                onClick={() => setAdding(false)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Usage by bot and by source, for a period. `shown`: whether the pane is in view. */
function ByBot({ bots, shown }: { bots: readonly Bot[]; shown: boolean }) {
  const left = botsLeftOut(useClawtrateState().cut);
  const [period, setPeriod] = useState<UsagePeriod>("week");
  const report = useUsageReport(null, period, true, shown);
  const r = report.report;
  // When the figures are from, said once by the period's label.
  const when = r ? figureAge(r.figure) : null;
  const periodName = PERIODS.find(([id]) => id === period)![1];
  return (
    <>
      {/* Whose total the tiles hold, and for which period. */}
      <GroupHeading name={`Every bot · ${periodName}`} when={when} />
      <PeriodChoice value={period} onChange={setPeriod} />
      {report.status === "loading" && report.waiting && (
        <p className="b-hint" role="status" data-testid="usage-waiting">
          {USAGE_WAITING}
        </p>
      )}
      {!r && report.status === "loading" && (
        <div aria-busy="true" aria-label={USAGE_LOADING}>
          <div className="skeleton" style={{ height: 80, width: "100%", marginTop: 8 }} />
        </div>
      )}
      {!r && report.status === "error" && (
        <p className="b-hint" role="status" data-testid="usage-error">
          {usageError(report.error)}{" "}
          <button type="button" className="link-button" onClick={report.retry}>
            Try again
          </button>
        </p>
      )}
      {r && (
        <div aria-busy={report.status === "loading"} data-testid="usage-all">
          {report.status === "error" && (
            <p className="b-field-error" role="alert" data-testid="usage-refresh-error">
              {refreshFailed(report.error, r)}{" "}
              <button type="button" className="link-button" onClick={report.retry}>
                Try again
              </button>
            </p>
          )}
          {stillCounted(r) && (
            <p
              className="b-hint"
              role="status"
              style={{ marginTop: 0 }}
              data-testid="usage-counting"
            >
              {USAGE_COUNTING}
            </p>
          )}
          {/* Every bot's total for the period, as two tiles. */}
          <dl className="c-tiles" data-testid="usage-all-total">
            <div className="facts settings-card c-tile">
              <dt>Tokens</dt>
              <dd data-testid="usage-all-tokens">{tokensFigure(r.figure)}</dd>
            </div>
            <div className="facts settings-card c-tile">
              <dt>Cost</dt>
              <dd data-testid="usage-all-cost">{costValue(r.figure.cost, r.figure.counting)}</dd>
            </div>
          </dl>
        </div>
      )}
      {/* Drawn while the report loads and when it fails too: its "i" says who isn't listed. */}
      <GroupHeading
        name="By bot"
        info={
          left > 0
            ? {
                id: "usage-bots-note",
                text: `${full(left)} more ${left === 1 ? "bot isn't" : "bots aren't"} shown by name: Clawtrate lists at most ${full(MAX_BOTS)} bots.`,
              }
            : null
        }
      />
      {r && (
        <div aria-busy={report.status === "loading"}>
          <ByBotBars bots={bots} r={r} when={when} />
        </div>
      )}
    </>
  );
}

/** By bot's bars, and By source's card of bars under its label. */
function ByBotBars({
  bots,
  r,
  when,
}: {
  bots: readonly Bot[];
  r: UsageReport;
  when: string | null;
}) {
  return (
    <>
      <Bars
        when={when}
        testId="usage-bots"
        rows={botBars(r, (id) => bots.find((bot) => bot.id === id)?.name ?? id)}
      />
      <GroupHeading
        name="By source"
        info={
          r.sources
            ? {
                id: "usage-sources-note",
                text: `Messages from other bots counts only runs a send's result names. The rest is not attributed, never charged to one message.${sourcesNote(r.sources, stillCounted(r))}`,
              }
            : null
        }
      />
      {r.sources ? (
        <Bars testId="usage-sources" rows={sourceBars(r.sources)} />
      ) : (
        <p className="b-hint" role="status" style={{ marginTop: 0 }}>
          Unavailable{r.detailError ? `: ${r.detailError}` : "."}
        </p>
      )}
    </>
  );
}

/**
 * The Usage section of Settings, in the frame the other sections use. `shown`
 * is false while the settings list covers it, on a narrow layout: it then asks
 * the gateway for nothing.
 */
export function useUsageSection({
  bots,
  connection,
  info,
  announce,
  toNav,
  shown,
}: {
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  toNav: ReactNode;
  shown: boolean;
}): { title: string; back: ReactNode; body: ReactNode; foot: ReactNode } {
  const body = (
    <div className="c-usage settings-cards" data-testid="usage-section">
      <Limits />
      {/* The engine counts no usage and keeps no budgets: its subscriptions' limits alone. */}
      {!connection.engine && (
        <>
          <ByBot bots={bots} shown={shown} />
          <h4 className="b-group">
            Budgets
            <InfoTip id="budgets-note" about="Budgets" />
          </h4>
          <InfoCard id="budgets-note">
            A budget is a warning, shown only: nothing on the gateway stops a bot at it. Each counts
            in your time unless it was set in another time zone.
          </InfoCard>
          <Budgets bots={bots} canSet={!info.readOnly} announce={announce} />
        </>
      )}
    </div>
  );
  return { title: "Usage", back: toNav, body, foot: null };
}
