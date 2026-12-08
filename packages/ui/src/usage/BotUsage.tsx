// A bot's usage in its Settings tab (docs/design/controls.md, sections 1, 16
// and 17): the Usage group's row, and the page it opens, with the bot's budget
// first, then its figures for a period, by source, by task, and the open
// task's context. Every figure is the gateway's, with its source and its age.

import type { Bot, Task, UsagePeriod } from "@clawtrate/core";
import { useEffect, useState, type ComponentProps } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { BotSettings } from "../bots/BotSettings.tsx";
import { useBotSettingsRequest } from "../bots/settings-request.ts";
import { BackIcon, ChevronIcon, WarnIcon } from "../icons.tsx";
import { BudgetPart } from "./Budget.tsx";
import { settleUsageRequest, useUsageRequest } from "./navigation.ts";
import { Bars, PeriodChoice, useNow, useUsageReport } from "./parts.tsx";
import {
  botUsageError,
  botUsageLoading,
  budgetOf,
  CONTEXT_HINT,
  contextValue,
  costHint,
  costValue,
  full,
  moreTasks,
  refreshFailed,
  sourceBars,
  USAGE_WAITING,
  sourcesNote,
  USAGE_COUNTING,
  TOKEN_PARTS,
  TASKS_CAPPED,
  usageRowLine,
} from "./words.ts";
import "./usage.css";

/** The Usage group's row: its budget first, then this week's figure (section 16). */
function UsageRow({ bot, onOpen, visible }: { bot: Bot; onOpen: () => void; visible: boolean }) {
  const state = useClawtrateState();
  const now = useNow();
  const own = budgetOf(state.usage, bot.id, now);
  const report = useUsageReport(bot.id, "week", false, visible, own?.count?.asOf ?? null);
  // One grey line (the product desk's design): the budget, else the week's use; the cost, the time
  // and a read that failed again are on the Usage page.
  const value =
    usageRowLine(own, report.report?.figure ?? null) ??
    (report.status === "error"
      ? "Couldn't load"
      : report.status === "loading" && report.waiting
        ? "Waiting…"
        : "Loading…");
  return (
    <>
      {/* One row that carries the card's name: no label above it (rule 14). */}
      <dl className="facts b-solo">
        <div>
          <button
            type="button"
            className="b-open"
            data-bs="usage"
            data-testid="usage-row"
            aria-label={`Usage: ${value}. Open.`}
            onClick={onOpen}
          >
            <span className="c-stack">
              <span>Usage</span>
              <span className="c-stack-value">{value}</span>
            </span>
            <ChevronIcon />
          </button>
        </div>
      </dl>
    </>
  );
}

/** A bot's Usage page. */
export function BotUsagePage({
  bot,
  task,
  canSet,
  announce,
  openForm,
  onBack,
  visible,
}: {
  bot: Bot;
  task: Task | null;
  canSet: boolean;
  /** Whether the page is shown: a hidden one asks the host for nothing again. */
  visible: boolean;
  announce: (text: string) => void;
  /** The request that opens the page with its budget form, or 0: each new one opens the form. */
  openForm: number;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const now = useNow();
  const [period, setPeriod] = useState<UsagePeriod>("week");
  const [form, setForm] = useState(openForm > 0);
  const [forForm, setForForm] = useState(openForm);
  if (forForm !== openForm) {
    setForForm(openForm);
    if (openForm > 0) setForm(true);
  }
  const own = budgetOf(state.usage, bot.id, now);
  const report = useUsageReport(bot.id, period, true, visible, own?.count?.asOf ?? null);
  // Count the budget again as the page is shown, so its meter and the figures read the same
  // records; a page kept out of view asks for nothing.
  useEffect(() => {
    if (!visible) return;
    void bridge.send({ type: "refreshUsage" }).catch(() => {});
  }, [bridge, bot.id, visible]);
  const name = bot.name;
  const head = (
    <div className="b-subhead">
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Back to settings"
        onClick={onBack}
      >
        <BackIcon />
      </button>
      <h3 tabIndex={-1} data-bs-focus="">
        Usage
      </h3>
    </div>
  );
  const budget = (
    <>
      <h4 className="b-group">Budget</h4>
      {/* The budget's state and its action sit in one card (rule 12). */}
      <div className="c-budget-card">
        <BudgetPart
          name={name}
          target={{ botId: bot.id, routineId: null, routineName: null }}
          budget={own?.budget ?? null}
          count={own?.count ?? null}
          usage={state.usage}
          canSet={canSet}
          announce={announce}
          form={form}
          onForm={setForm}
        />
      </div>
    </>
  );
  // The period choice stays while a period is read, and after its read failed.
  const choice = (
    <>
      <h4 className="b-group">Usage</h4>
      <PeriodChoice value={period} onChange={setPeriod} />
    </>
  );
  if (report.status === "loading" && !report.report)
    return (
      <div className="c-usage" data-testid="usage-page">
        {head}
        {budget}
        {choice}
        {report.waiting && (
          <p className="b-hint" role="status" data-testid="usage-waiting">
            {USAGE_WAITING}
          </p>
        )}
        <div aria-busy="true" aria-label={botUsageLoading(name)} data-testid="usage-loading">
          <div className="skeleton" style={{ height: 30, width: "60%", marginTop: 18 }} />
          <div className="skeleton" style={{ height: 160, width: "100%" }} />
          <div className="skeleton" style={{ height: 90, width: "100%" }} />
        </div>
      </div>
    );
  if (report.status === "error" && !report.report)
    return (
      <div className="c-usage" data-testid="usage-page">
        {head}
        {budget}
        {choice}
        <div className="work-empty" data-testid="usage-error">
          <span className="empty-mark">
            <WarnIcon />
          </span>
          <h4>{botUsageError(name)}</h4>
          <p>{report.error}</p>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="button" data-size="sm" onClick={report.retry}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  const r = report.report!;
  const figure = r.figure;
  const counting = figure.counting || r.detailCounting;
  const costNote = costHint(figure.cost, figure.asOf, figure.counting);
  const sources = r.sources;
  const context = task && task.botId === bot.id ? task : null;
  return (
    <div className="c-usage" data-testid="usage-page" aria-busy={report.status === "loading"}>
      {head}
      {budget}
      {choice}
      {report.status === "loading" && report.waiting && (
        <p className="b-hint" role="status" data-testid="usage-waiting">
          {USAGE_WAITING}
        </p>
      )}
      {report.status === "error" && (
        <p className="b-field-error" role="alert" data-testid="usage-refresh-error">
          {refreshFailed(report.error, r)}{" "}
          <button type="button" className="link-button" onClick={report.retry}>
            Try again
          </button>
        </p>
      )}
      {counting && (
        <p className="b-hint" data-testid="usage-counting">
          {USAGE_COUNTING}
        </p>
      )}
      <dl className="facts" data-testid="usage-tokens">
        {TOKEN_PARTS.map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{full(figure.tokens[key])} tokens</dd>
          </div>
        ))}
        <div>
          <dt>Total</dt>
          <dd data-testid="usage-total">
            {full(figure.tokens.total)} tokens{figure.counting ? " so far" : ""}
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd data-testid="usage-cost">{costValue(figure.cost, figure.counting)}</dd>
        </div>
      </dl>
      {costNote && (
        <p className="b-hint" data-testid="usage-cost-hint">
          {costNote}
        </p>
      )}
      <h4 className="b-group">By source</h4>
      {sources ? (
        <>
          <Bars rows={sourceBars(sources)} testId="usage-sources" />
          <p className="b-hint">
            Messages from people: runs a person's message started. Routines: runs whose task is a
            routine's. Messages from other bots: runs a send's result names. The rest is not
            attributed, never charged to one message.
            {sourcesNote(sources, counting)}
          </p>
        </>
      ) : (
        <p className="b-hint" style={{ marginTop: 0 }}>
          Unavailable{r.detailError ? `: ${r.detailError}` : "."}
        </p>
      )}
      <h4 className="b-group">By task</h4>
      {r.tasks && r.tasks.length > 0 ? (
        <dl className="facts" data-testid="usage-tasks">
          {r.tasks.map((each) => (
            <div key={each.key}>
              <dt>{each.label ?? each.key}</dt>
              <dd className="b-wrap-value">
                {each.computing ? "Still being counted" : `${full(each.total)} tokens`}
              </dd>
            </div>
          ))}
          {r.tasksOmitted > 0 && (
            <div>
              <dt>{moreTasks(r.tasksOmitted, r.tasksCapped)}</dt>
              <dd>Not listed</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="b-hint" style={{ marginTop: 0 }}>
          {!r.tasks
            ? "Unavailable."
            : r.tasksCapped
              ? `None of the tasks listed used tokens ${period === "today" ? "today" : period === "week" ? "this week" : "in the last 30 days"}.`
              : `No task of ${name}'s used tokens ${period === "today" ? "today" : period === "week" ? "this week" : "in the last 30 days"}.`}
        </p>
      )}
      {r.tasks && r.tasksCapped && (
        <p className="b-hint" data-testid="usage-tasks-capped">
          {TASKS_CAPPED}
        </p>
      )}
      <h4 className="b-group">Context</h4>
      <dl className="facts" data-testid="usage-context">
        <div>
          <dt>{context ? `'${context.title}'` : "The open task"}</dt>
          <dd className="b-wrap-value">
            {context?.context
              ? contextValue(context.context)
              : context
                ? "Unavailable"
                : `No task of ${name}'s is open`}
          </dd>
        </div>
      </dl>
      <p className="b-hint">{CONTEXT_HINT}</p>
    </div>
  );
}

type BotSettingsProps = ComponentProps<typeof BotSettings>;

/**
 * The bot's Settings tab with its Usage group and page: the tab's own pages
 * stay `BotSettings`'s, and the Usage page replaces the tab's content while
 * it is open (bots.md section 8).
 */
export function BotSettingsWithUsage(props: BotSettingsProps & { task: Task | null }) {
  const { task, ...settings } = props;
  const [page, setPage] = useState<{ botId: string; form: boolean; seq: number } | null>(null);
  // A request from outside the pane ("Raise budget" above the composer), shown once.
  const request = useUsageRequest();
  const [shown, setShown] = useState(0);
  if (request && request.seq !== shown && request.botId === props.bot.id) {
    setShown(request.seq);
    setPage({ botId: request.botId, form: request.form, seq: request.seq });
  }
  useEffect(() => {
    if (request && request.seq === shown) settleUsageRequest(request);
  }, [request, shown]);
  // A request for part of this bot's Settings from outside the pane ("Set what it's for", "Change
  // model", "Change account", "Connect an account"): the Usage page closes, so the tab shows that
  // part (#1647).
  const settingsRequest = useBotSettingsRequest();
  const [cleared, setCleared] = useState(0);
  if (
    settingsRequest &&
    settingsRequest.seq !== cleared &&
    settingsRequest.botId === props.bot.id
  ) {
    setCleared(settingsRequest.seq);
    setPage(null);
  }
  const open = page !== null && page.botId === props.bot.id;
  // Back focuses the Usage row or, when Usage opened over another of the tab's pages (Account,
  // say), that page's heading. Other bots' tabs stay mounted out of view, so only a shown one counts.
  const back = () => {
    setPage(null);
    const shown = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].find(
        (each) => each.getClientRects().length > 0,
      );
    requestAnimationFrame(() =>
      (
        shown('[data-testid="usage-row"]') ?? shown('[data-testid="bot-settings"] [data-bs-focus]')
      )?.focus(),
    );
  };
  // Opening the page puts focus on its title, or on the budget form's field when it opens with it.
  const withForm = open && page.form;
  useEffect(() => {
    if (open && !withForm)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[data-testid="usage-page"] [data-bs-focus]')?.focus(),
      );
  }, [open, withForm]);
  return (
    <BotSettings
      {...settings}
      usagePage={
        open ? (
          <BotUsagePage
            bot={props.bot}
            task={task}
            canSet={!props.info.readOnly}
            announce={props.announce}
            openForm={page.form ? page.seq : 0}
            onBack={back}
            visible={props.visible}
          />
        ) : null
      }
      extraGroups={
        // The engine counts no usage and keeps no budgets.
        props.connection.engine ? null : (
          <UsageRow
            bot={props.bot}
            visible={props.visible}
            onOpen={() => setPage({ botId: props.bot.id, form: false, seq: 0 })}
          />
        )
      }
    />
  );
}
