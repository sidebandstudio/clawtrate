// Settings › Usage on the engine: what the bots used over a range, as their programs reported it,
// by subscription or by bot; each plan's limits and when they reset; and the bots, each opening its
// own trend. Only what the engine recorded: an hour or a day before it began counting, and work that
// reported nothing, are unknown, a gap in a line and a dash in the table. An engine without the read
// shows the plans' limits alone.
import {
  DELETED_BOTS,
  UNKNOWN_ACCOUNT,
  USAGE_RANGES,
  gatewayStamp,
  limitName,
  type Bot,
  type BotWeek,
  type GatewayAccount,
  type LimitWindow,
  type Task,
  type UsageGrouping,
  type UsageHistory,
  type UsageRange,
  type UsageView,
  type WorkCounts,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { AgentLogo } from "../AgentLogo.tsx";
import { engineAgentLogo } from "../agent-logos.ts";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { focusNextFrame } from "../chat-focus.ts";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { canChangeBots } from "../bots/line-words.ts";
import {
  isAgentsOwn,
  LOW_LEFT,
  providerName,
  providerPlan,
  REMOVED,
  removedName,
  subscriptionGroups,
} from "../bots/runs-on-words.ts";
import { fullDate, machineName } from "../format.ts";
import { isNotAvailable } from "../NotAvailable.tsx";
import { railTaskTitle } from "../rail-task-title.ts";
import { ChevronIcon, ClockIcon, InfoIcon, RowsIcon } from "../icons.tsx";
import { InfoSheet } from "./InfoSheet.tsx";
import {
  BackTo,
  AgentTile,
  PageAction,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";
import { Choice, useLimitsRead, useNow, useWindowShown } from "../usage/parts.tsx";
import { planCards, type UseGrouping } from "../usage/plan-use.ts";
import { PRICE_SOURCES } from "../usage/prices.ts";
import { BotLimits } from "../usage/BotLimits.tsx";
import { useBotWeeks, useWeekLimit, WeekLimitButton } from "../usage/WeekLimit.tsx";
import { WEEK_LIMIT_WORDS } from "../usage/week-limit-words.ts";
import {
  deviceTimeZone,
  LIMITS_LOADING,
  limitsErrorOn,
  limitsNone,
  noLimitsLine,
  noReadingYet,
  plansOf,
  planState,
  quietAgents,
  readWhen,
  ROUTINES_SHARE,
} from "../usage/words.ts";
import {
  bucketName,
  costOnlyLine,
  countedFromLine,
  drawnLines,
  FIGURE_NAMES,
  fullCount,
  limitColumns,
  linePath,
  MISSING_WORDS,
  OTHERS,
  scaleTop,
  ownTone,
  tonesOf,
  untilReset,
  usageReport,
  valueText,
  windowTitle,
  type ChartLine,
  type Drawn,
  type Missing,
  type UsageFigureKind,
} from "./usage-chart.ts";
import "../usage/week-limit.css";
import "./usage-page.css";

const RANGE_NAMES: ReadonlyArray<readonly [UsageRange, string]> = USAGE_RANGES.map(
  (range) => [range, range] as const,
);
const GROUPINGS: ReadonlyArray<readonly [UsageGrouping, string]> = [
  ["account", "Providers"],
  ["bot", "Bots"],
];
const FIGURES: readonly UsageFigureKind[] = ["total", "cost", "cached"];
/** The section, as a page inside it says the way back. */
const USAGE = "Usage";
/** A reading older than this says so where it is shown, not only behind the "i". */
const OLD_READING_MS = 15 * 60_000;
/** The engine's refusal of what its runs used, to who may not see it (its `USAGE_REFUSED`). */
export const USAGE_REFUSED = "Only a Manager or the owner can see this.";
/**
 * What a read of it that wasn't answered comes to: null from an engine that doesn't keep it, a
 * refusal by the engine's own sentence, which arrives inside the message over the desktop's IPC,
 * else a failure, which can be tried again.
 */
export function unread(error: unknown): null | "refused" | "failed" {
  if (isNotAvailable(error)) return null;
  return error instanceof Error && error.message.includes(USAGE_REFUSED) ? "refused" : "failed";
}
/** Read again when a run ends, at most this often. */
const READ_AGAIN_MS = 60_000;

type Names = {
  account: (key: string, removed?: { agent: string; name?: string | undefined }) => string;
  bot: (key: string) => string;
};

/**
 * The read of what runs used: once each time the page is opened, the range or the connection
 * changes or Try again is pressed, and again after a run ends while it is shown. An answer is only
 * ever shown for the range and the connection it was asked on.
 */
function useHistory(range: UsageRange, active: boolean, shown: boolean) {
  const bridge = useBridge();
  const { connection, tasksByBot } = useClawtrateState();
  const online = connection.status === "connected";
  const key = JSON.stringify([
    connection.gatewayId,
    connection.target,
    connection.connectedAt,
    range,
  ]);
  const [again, setAgain] = useState(0);
  const wanted = `${key} ${again}`;
  const asked = useRef<string | null>(null);
  const [answer, setAnswer] = useState<{
    key: string;
    at: number;
    history: UsageHistory | ReturnType<typeof unread>;
  } | null>(null);
  // Another section shown: its answer goes, so coming back reads it anew.
  if (!active && answer !== null) setAnswer(null);
  useEffect(() => {
    if (!active) asked.current = null;
    if (!active || !shown || !online || asked.current === wanted) return;
    asked.current = wanted;
    const answered = (history: UsageHistory | ReturnType<typeof unread>) => {
      if (asked.current !== wanted) return;
      setAnswer((was) =>
        // A later read of the same range that fails leaves the figures read before it.
        history === "failed" && was?.key === key && typeof was.history !== "string"
          ? was
          : { key, at: Date.now(), history },
      );
    };
    bridge
      .invoke({
        type: "readUsageHistory",
        stamp: gatewayStamp(connection),
        range,
        timeZone: deviceTimeZone(),
      })
      .then(answered, (error: unknown) => answered(unread(error)));
    // The connection is read through `wanted`: one read for each connection, range and Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, wanted, active, shown, online]);

  const held = online && answer?.key === key ? answer : null;
  const history = held && typeof held.history !== "string" ? held.history : null;
  // A run that ended has used more: read again, at most once a minute while the page is in view.
  const running = Object.values(tasksByBot)
    .flat()
    .filter((task) => task?.status === "running")
    .map((task) => task.key)
    .sort()
    .join("\n");
  const before = useRef(running);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const now = running.split("\n");
    if (before.current && before.current.split("\n").some((task) => !now.includes(task)))
      setEnded(true);
    before.current = running;
  }, [running]);
  const at = history ? held!.at : null;
  const readAgain = useCallback(() => {
    setEnded(false);
    setAgain((n) => n + 1);
  }, []);

  return {
    history,
    at,
    /** The reading a run has ended since, while the page is shown: read again (`ReadAgain`). */
    outdated: ended && shown ? at : null,
    readAgain,
    /** An engine that doesn't keep it. */
    unavailable: held !== null && held.history === null,
    failed: held?.history === "failed",
    /** Not this person's to see: a run that ends doesn't ask again. */
    refused: held?.history === "refused",
    loading: online && held === null,
    online,
    retry: () => {
      setAnswer(null);
      setAgain((n) => n + 1);
    },
  };
}
type Read = ReturnType<typeof useHistory>;

/** Reads again a minute after the reading `at`, once the window is in view. */
function ReadAgain({ at, onRead }: { at: number; onRead: () => void }) {
  const inView = useWindowShown();
  useEffect(() => {
    if (!inView) return;
    const timer = setTimeout(onRead, Math.max(0, at + READ_AGAIN_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [inView, at, onRead]);
  return null;
}

/**
 * What a subscription is called: its agent's program, and the name a person gave it; a removed one
 * by its last name, marked, as a new one can have the same; one not recorded.
 */
function accountNamer(accounts: readonly GatewayAccount[]): Names["account"] {
  return (key, removed) => {
    const account = accounts.find((each) => each.id === key);
    if (account) return providerName(account, accounts);
    if (key === UNKNOWN_ACCOUNT) return "Provider not recorded";
    if (!removed?.agent) return "A removed provider";
    const { agent, name } = removed;
    // An agent's own can't be removed: it isn't listed while its program isn't there.
    const own = key === agent || key === `${agent}:${agent}`;
    return `${removedName(agent, name)}${own ? "" : REMOVED}`;
  };
}

const botNamer = (bots: readonly Bot[]) => (key: string) =>
  key === DELETED_BOTS
    ? "Deleted bots"
    : (bots.find((bot) => bot.id === key)?.name ?? "A removed bot");

/** One of the lines' colours, and its dash where colour alone isn't enough (usage-page.css). */
const toneStyle = (tone: number) =>
  ({ "--tone": `var(--u-tone-${tone})`, "--dash": `var(--u-dash-${tone})` }) as CSSProperties;

/** A line's mark in the legend: a dot of its colour; its dash too where dashes are drawn. */
function Swatch({ tone }: { tone: number }) {
  return (
    <span className="u-swatch" aria-hidden="true" style={toneStyle(tone)}>
      <i />
      <svg viewBox="0 0 22 8">
        <path d="M1 4H21" />
      </svg>
    </span>
  );
}

/** A bot's face, or a plain disc for bots that are gone. */
function Face({ bot, className }: { bot: Bot | undefined; className: string }) {
  return bot ? (
    <Avatar bot={bot} className={className} />
  ) : (
    <span className={`${className} u-bot-gone`} aria-hidden="true" />
  );
}

/** A value, or in its place why there is none. */
const saidValue = (kind: UsageFigureKind, value: number | null, missing: Missing | null) =>
  value === null && missing ? MISSING_WORDS[missing].toLowerCase() : valueText(kind, value, true);

/** The line chart: a line each, the scale, the days or hours; pointer and arrow keys give values. */
function Chart({
  lines,
  view,
  kind,
  zone,
}: {
  lines: readonly Drawn[];
  view: UsageView;
  kind: UsageFigureKind;
  zone: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const count = view.known.length;
  const last = count - 1;
  const peak = Math.max(0, ...lines.flatMap((line) => line.values.map((v) => v ?? 0)));
  const top = scaleTop(peak);
  const ticks = [4, 3, 2, 1, 0].map((n) => (top * n) / 4);
  const xs = Array.from({ length: Math.min(7, count) }, (_, i) =>
    Math.round((i * last) / Math.max(1, Math.min(6, last))),
  );
  const shownAt = at ?? last;
  const when = (i: number) => bucketName(view.starts[i]!, view.every, zone, true);
  // A gap in the whole range has the same reason on every line.
  const gap = (i: number) => MISSING_WORDS[lines[0]?.missing[i] ?? "uncounted"];
  const spoken = (i: number) =>
    [
      when(i),
      ...(view.known[i]
        ? lines.map((line) => `${line.name} ${saidValue(kind, line.values[i]!, line.missing[i]!)}`)
        : [gap(i).toLowerCase()]),
    ].join(", ");
  const pick = (clientX: number, box: DOMRect) =>
    setAt(Math.min(last, Math.max(0, Math.round((last * (clientX - box.left)) / box.width))));
  return (
    <div className="u-timeline" data-testid="usage-chart" key={`${view.range}:${kind}`}>
      <div className="u-axis">
        {ticks.map((tick, i) => (
          <div className="u-ruler" key={i} style={{ top: `${i * 25}%` }} aria-hidden="true">
            <span>{tick === 0 ? "0" : valueText(kind, tick)}</span>
          </div>
        ))}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            {lines.map((line) => (
              <linearGradient
                key={line.key}
                id={`u-tint-${line.tone}`}
                x2="0"
                y2="1"
                style={toneStyle(line.tone)}
              >
                <stop stopColor="var(--tone)" stopOpacity={lines.length > 2 ? 0.085 : 0.21} />
                <stop offset="1" stopColor="var(--tone)" stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          {[...lines].reverse().map((line) => {
            const { line: d, area } = linePath(line.values, top);
            return (
              <g key={line.key} style={toneStyle(line.tone)} data-line={line.key}>
                {area && <path className="u-area" d={area} fill={`url(#u-tint-${line.tone})`} />}
                <path className="u-stroke" d={d} />
              </g>
            );
          })}
        </svg>
        {lines.map((line) => {
          const value = line.values[shownAt];
          return value === null || value === undefined ? null : (
            <i
              key={line.key}
              className="u-point"
              aria-hidden="true"
              style={{
                ...toneStyle(line.tone),
                left: `${(shownAt * 100) / Math.max(1, last)}%`,
                top: `${100 - (value * 100) / top}%`,
              }}
            />
          );
        })}
        {at !== null && (
          <div
            className="u-needle"
            aria-hidden="true"
            style={{ left: `${(at * 100) / Math.max(1, last)}%` }}
          />
        )}
        <div className="u-xticks" aria-hidden="true">
          {xs.map((i) => (
            <span key={i} style={{ left: `${(i * 100) / Math.max(1, last)}%` }}>
              {bucketName(view.starts[i]!, view.every, zone)}
            </span>
          ))}
        </div>
        <input
          className="u-track"
          type="range"
          min={0}
          max={last}
          step={1}
          value={shownAt}
          aria-label={`Inspect ${view.every === "hour" ? "hourly" : "daily"} ${kind === "cost" ? FIGURE_NAMES.cost : FIGURE_NAMES[kind].toLowerCase()}. Use the arrow keys.`}
          aria-valuetext={spoken(shownAt)}
          onChange={(event) => setAt(Number(event.target.value))}
          onPointerMove={(event) =>
            pick(event.clientX, event.currentTarget.getBoundingClientRect())
          }
          onPointerDown={(event) =>
            pick(event.clientX, event.currentTarget.getBoundingClientRect())
          }
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse" && document.activeElement !== event.currentTarget)
              setAt(null);
          }}
          onBlur={() => setAt(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && at !== null) {
              event.preventDefault();
              event.stopPropagation();
              setAt(null);
            }
          }}
        />
      </div>
      {at !== null && (
        <div
          className="u-tip"
          data-testid="usage-tip"
          aria-hidden="true"
          data-side={at > last / 2 ? "start" : "end"}
          style={{ "--at": at / Math.max(1, last) } as CSSProperties}
        >
          <strong>{when(at)}</strong>
          {view.known[at] ? (
            lines.map((line) => (
              <div key={line.key}>
                <Swatch tone={line.tone} />
                <span>{line.name}</span>
                <b>
                  {line.values[at] === null && line.missing[at]
                    ? MISSING_WORDS[line.missing[at]]
                    : valueText(kind, line.values[at]!, true)}
                </b>
              </div>
            ))
          ) : (
            <div>{gap(at)}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** Every bucket's values as a real table, newest first; an unknown one is a dash. */
function Table({
  lines,
  view,
  kind,
  zone,
}: {
  lines: readonly Drawn[];
  view: UsageView;
  kind: UsageFigureKind;
  zone: string;
}) {
  const rows = view.known.map((_, i) => i).reverse();
  return (
    <div
      className="u-table"
      tabIndex={0}
      role="region"
      aria-label="Usage data table"
      data-testid="usage-table"
    >
      <table>
        <caption>
          {view.every === "hour" ? "Hourly" : "Daily"} usage in local time · {FIGURE_NAMES[kind]}
        </caption>
        <thead>
          <tr>
            <th scope="col">{view.every === "hour" ? "Hour" : "Date"}</th>
            {lines.map((line) => (
              <th scope="col" key={line.key}>
                {line.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i}>
              <th scope="row">{bucketName(view.starts[i]!, view.every, zone, true)}</th>
              {lines.map((line) => {
                const missing = line.missing[i];
                return (
                  <td key={line.key}>
                    {missing ? (
                      <>
                        <span aria-hidden="true" title={MISSING_WORDS[missing]}>
                          –
                        </span>
                        <span className="visually-hidden">{MISSING_WORDS[missing]}</span>
                      </>
                    ) : (
                      valueText(kind, line.values[i]!, true)
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A small line of a bot's own use, for its row. */
function Spark({ values, tone }: { values: readonly (number | null)[]; tone: number }) {
  const top = Math.max(...values.map((v) => v ?? 0)) || 1;
  return (
    <svg
      className="u-spark"
      viewBox="0 0 102 22"
      preserveAspectRatio="none"
      aria-hidden="true"
      style={toneStyle(tone)}
    >
      <path d={linePath(values, top, 102, 22).line} />
    </svg>
  );
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** A cut is a boundary in the requested range, even when no rows fit. */
function cutLine({ starts, cut, range }: UsageHistory) {
  if (cut === undefined) return null;
  const unit = range === "24h" ? "hour" : "day";
  const count = starts.indexOf(cut);
  if (count === starts.length - 1) return `Even the latest ${unit} has too much data to show.`;
  return count === 1
    ? `The first ${unit} is missing from this range.`
    : `The first ${count} ${unit}s are missing from this range.`;
}

/** Behind the "i": what the figures count, the tokens in full, the price and what is missing. */
function Measured({
  tokens,
  known,
  cost,
  note,
  history,
  at,
  now,
  onClose,
}: {
  tokens: UsageView;
  /** Whether any run said its tokens, or there was no run: if not, each is a dash. */
  known: boolean;
  /** The API equivalent in figures, or a dash where nothing has a price. */
  cost: string;
  /** What the figure says under it: how much has a price, or why there is no value. */
  note: string | undefined;
  history: UsageHistory;
  at: number;
  now: number;
  onClose: () => void;
}) {
  const { totals } = tokens;
  const counted = history.countedFrom;
  const notes = [
    totals.unreported > 0
      ? `${fullCount(totals.unreported)} ${plural(totals.unreported, "run", "runs")} didn't report what ${plural(totals.unreported, "it", "they")} used, so ${plural(totals.unreported, "it isn't", "they aren't")} in any figure.`
      : null,
    totals.costOnly ? costOnlyLine(totals.costOnly) : null,
    totals.partly > 0
      ? `${fullCount(totals.partly)} ${plural(totals.partly, "run", "runs")} reported only part of what ${plural(totals.partly, "it", "they")} used.`
      : null,
    cutLine(history),
    counted !== null && counted > history.starts[0]! ? countedFromLine(counted) : null,
    `Read ${readWhen(at, now)}.`,
  ].filter((each) => each !== null);
  const parts = [
    ["New input", totals.input],
    ["Cached input", totals.cached],
    ["Output", totals.output],
    ["Total tokens", totals.total],
  ] as const;
  return (
    <InfoSheet title={MEASURED} testId="usage-measured" onClose={onClose}>
      <div className="u-measured">
        <p>
          The chart follows your filters. It includes work recorded by Clawtrate on the selected
          accounts, including routines and bot handoffs.
        </p>
        <SettingsGroup heading="Token breakdown">
          <SettingsCard testId="usage-breakdown">
            {parts.map(([name, n]) => (
              <SettingsRow key={name} title={name}>
                {known ? fullCount(n) : "–"}
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsGroup>
        <SettingsGroup heading={FIGURE_NAMES.cost}>
          <SettingsCard>
            <SettingsRow
              title="Estimated value"
              line={
                <>
                  About what these tokens would cost at API prices.
                  {note && (
                    <>
                      <br />
                      {note}
                    </>
                  )}
                </>
              }
            >
              {cost}
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
        <p>
          For Claude it is what Claude Code itself reports, or worked out from{" "}
          <a href={PRICE_SOURCES.claude.url} target="_blank" rel="noreferrer">
            Anthropic's published prices
          </a>{" "}
          where it reported none. For Codex it is worked out from{" "}
          <a href={PRICE_SOURCES.codex.url} target="_blank" rel="noreferrer">
            OpenAI's published prices
          </a>
          . Both were read on {PRICES_READ}. A run counts at its main model's price.
        </p>
        <p>
          You aren't being charged this amount. Subscription limits use each provider's own rules.
          Neither those limits nor your actual bill can be inferred from token counts.
        </p>
        <p data-testid="usage-notes">{notes.join(" ")}</p>
      </div>
    </InfoSheet>
  );
}
/** The sheet's title, and the "i" that opens it. */
const MEASURED = "How usage is calculated";
const PRICES_READ = new Date(`${PRICE_SOURCES.claude.read}T12:00:00`).toLocaleDateString("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** Under the API equivalent: that nobody owes it, and how much of the use it covers, unless all. */
export const costNote = (covered: number) =>
  covered < 1
    ? `Not a bill · Prices cover ${Math.min(99, Math.max(covered > 0 ? 1 : 0, Math.floor(covered * 100)))}% of tokens`
    : "Not a bill";

/**
 * The large figures, each choosing what the chart shows; the lines; the chart; its range and View
 * data. What the figures count, and what is missing from them, is behind the "i".
 */
export function Report({
  report,
  history,
  at,
  figure,
  setFigure,
  grouping,
  setGrouping,
  chosen,
  onAll,
  lines,
  onLegend,
  zone,
}: {
  report: ReturnType<typeof usageReport>;
  history: UsageHistory;
  at: number;
  figure: UsageFigureKind;
  setFigure: (next: UsageFigureKind) => void;
  grouping: UsageGrouping;
  /** Null on a bot's own page. */
  setGrouping: ((next: UsageGrouping) => void) | null;
  /** Only some accounts are shown. */
  chosen: boolean;
  onAll: () => void;
  lines: readonly Drawn[];
  onLegend: ((key: string) => void) | null;
  zone: string;
}) {
  const [table, setTable] = useState(false);
  const [measured, setMeasured] = useState(false);
  const tableId = useId();
  const now = useNow();
  const { view, tokens, cost, none } = report;
  const empty = tokens.totals.runs === 0;
  const value: Record<UsageFigureKind, number | null> = {
    total: tokens.totals.total,
    cost: cost?.usd ?? (empty ? 0 : null),
    cached: tokens.totals.cached,
  };
  const note = (kind: UsageFigureKind) =>
    none[kind]
      ? MISSING_WORDS[none[kind]]
      : kind === "cost" && cost
        ? costNote(cost.covered)
        : undefined;
  const bucket = (start: number) => bucketName(start, view.every, zone, view.every === "hour");
  const counted = history.countedFrom;
  const foot = [
    view.every === "hour" ? "Hourly" : "Daily",
    `${bucket(view.starts[0]!)} – ${bucket(view.starts.at(-1)! - 1)}`,
    // The whole sentence is behind the "i".
    counted !== null && counted > view.starts[0]!
      ? `Counted from ${bucketName(counted, "day", zone)}`
      : null,
    now - at > OLD_READING_MS ? `Read ${readWhen(at, now)}` : null,
  ].filter((each) => each !== null);
  const cut = cutLine(history);
  const nothing = empty
    ? cut
      ? (["Usage unavailable", cut] as const)
      : history.ran === false
        ? (["Nothing used yet", "What your bots use shows here after their first reply."] as const)
        : (["No recorded usage", "Try a different account or date range."] as const)
    : none[figure] === "unreported"
      ? ([
          "Not reported",
          tokens.totals.costOnly
            ? "The work in this range didn't report its tokens."
            : "The work in this range didn't report what it used.",
        ] as const)
      : none[figure] === "unpriced"
        ? (["No published price", "The models used in this range have none."] as const)
        : null;
  return (
    <div className="u-report" data-testid="usage-report">
      <div className="u-figures" role="group" aria-label="Choose a metric to chart">
        {FIGURES.map((kind) => (
          <button
            key={kind}
            type="button"
            className="u-figure"
            aria-pressed={figure === kind}
            data-testid={`usage-figure-${kind}`}
            onClick={() => setFigure(kind)}
          >
            <span>{FIGURE_NAMES[kind]}</span>
            <b>{valueText(kind, none[kind] ? null : value[kind])}</b>
            {note(kind) && <small>{note(kind)}</small>}
          </button>
        ))}
        <span className="u-info">
          <button
            type="button"
            className="info-tip-button"
            aria-label={MEASURED}
            title={MEASURED}
            onClick={() => setMeasured(true)}
          >
            <InfoIcon />
          </button>
        </span>
      </div>
      {cut && !empty && (
        <p className="u-hint" role="status">
          Partial totals. {cut}
        </p>
      )}
      {measured && (
        <Measured
          tokens={tokens}
          known={none.total === null}
          cost={valueText("cost", none.cost ? null : value.cost, true)}
          note={note("cost")}
          history={history}
          at={at}
          now={now}
          onClose={() => setMeasured(false)}
        />
      )}
      <div className="u-controls">
        <div className="u-legend">
          {lines.map((line) => (
            <button
              key={line.key}
              type="button"
              className="u-key"
              disabled={onLegend === null || line.key === OTHERS}
              aria-label={
                onLegend === null || line.key === OTHERS
                  ? undefined
                  : grouping === "account"
                    ? `Filter to ${line.name}`
                    : `View usage for ${line.name}`
              }
              onClick={() => onLegend?.(line.key)}
            >
              <Swatch tone={line.tone} />
              <bdi>{line.name}</bdi>
            </button>
          ))}
          {chosen && setGrouping && (
            <button type="button" className="u-quiet" data-testid="usage-all" onClick={onAll}>
              Show all providers
            </button>
          )}
        </div>
        {setGrouping && (
          <Choice
            label="Compare usage by"
            name="usage-lines"
            value={grouping}
            options={GROUPINGS}
            onChange={setGrouping}
          />
        )}
      </div>
      {nothing ? (
        <div className="u-empty" role="status" data-testid="usage-empty">
          <b>{nothing[0]}</b>
          <span>{nothing[1]}</span>
        </div>
      ) : (
        <Chart lines={lines} view={view} kind={figure} zone={zone} />
      )}
      <div className="u-foot">
        <span data-testid="usage-foot">{foot.join(" · ")}</span>
        {!nothing && (
          <button
            type="button"
            className="u-quiet"
            aria-expanded={table}
            aria-controls={tableId}
            data-testid="usage-view-data"
            onClick={() => setTable((open) => !open)}
          >
            <RowsIcon />
            {table ? "Hide data" : "View data"}
          </button>
        )}
      </div>
      {table && !nothing && (
        <div id={tableId}>
          <Table lines={lines} view={view} kind={figure} zone={zone} />
        </div>
      )}
    </div>
  );
}

/** The report's shape while it is read: never an earlier range's figures. */
function Reading({ figure }: { figure: UsageFigureKind }) {
  return (
    <>
      <div className="u-report" data-testid="usage-reading">
        <p className="visually-hidden" role="status">
          Reading what your bots used…
        </p>
        <div className="u-figures" aria-hidden="true">
          {FIGURES.map((kind) => (
            <div className="u-figure" key={kind} data-pressed={figure === kind || undefined}>
              <span>{FIGURE_NAMES[kind]}</span>
              <b>
                <i className="u-wait" />
              </b>
            </div>
          ))}
        </div>
        <div className="u-controls" aria-hidden="true" />
        <div className="u-timeline" aria-hidden="true">
          <i className="u-wait" />
        </div>
        <div className="u-foot" aria-hidden="true" />
      </div>
    </>
  );
}

type Account = { key: string; agent: string; name?: string | undefined };

/** Which subscriptions the page counts: all, or those chosen. */
function AccountsChoice({
  all,
  chosen,
  onChange,
  name,
}: {
  all: readonly Account[];
  /** Null for all. */
  chosen: readonly string[] | null;
  onChange: (next: string[] | null) => void;
  name: Names["account"];
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const isChosen = (key: string) => chosen === null || chosen.includes(key);
  const [first] = chosen ?? [];
  const caption =
    chosen === null
      ? "All providers"
      : chosen.length === 1
        ? name(
            first!,
            all.find((each) => each.key === first),
          )
        : `${chosen.length} accounts`;
  const toggle = (key: string) => {
    const next = all.map((each) => each.key).filter((each) => isChosen(each) !== (each === key));
    // Every one there is, and only then, is "All providers".
    onChange(next.length === all.length ? null : next);
  };
  return (
    <div
      className="u-accounts"
      ref={box}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          box.current?.querySelector<HTMLElement>("button")?.focus();
        }
      }}
      onBlur={(event) => {
        // Focus that went to something else on the page; not to another window.
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
    >
      <button
        type="button"
        className="u-scope"
        aria-expanded={open}
        aria-controls={listId}
        data-testid="usage-accounts"
        disabled={chosen === null && all.length < 2}
        onClick={() => setOpen((now) => !now)}
      >
        {/* A long name is cut before its mark, never the mark. */}
        {caption.endsWith(REMOVED) ? (
          <>
            <span>{caption.slice(0, -REMOVED.length)}</span>
            <span className="u-scope-mark">{REMOVED}</span>
          </>
        ) : (
          <span>{caption}</span>
        )}
        <ChevronIcon />
      </button>
      {open && (
        <fieldset className="u-scope-list" id={listId} aria-labelledby={`${listId}-name`}>
          <div className="u-scope-head">
            <span id={`${listId}-name`}>Compare providers</span>
            <button type="button" className="u-quiet" onClick={() => onChange(null)}>
              Select all
            </button>
          </div>
          {all.map((each) => {
            const logo = engineAgentLogo(each.agent);
            return (
              <label key={each.key}>
                <input
                  type="checkbox"
                  checked={isChosen(each.key)}
                  // One is always shown.
                  disabled={isChosen(each.key) && (chosen ?? all).length === 1}
                  onChange={() => toggle(each.key)}
                />
                {logo && <AgentLogo logo={logo} className="u-scope-logo" />}
                <bdi>{name(each.key, each)}</bdi>
              </label>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}

/** What is left of one window, its bar and when it resets; or that it waits for a new reading. */
function Quota({
  name,
  title,
  window,
  now,
  tone,
  labelled = false,
}: {
  name: string;
  title: string;
  window: LimitWindow;
  now: number;
  tone: number;
  /** Its title is over it: it has no column of its own. */
  labelled?: boolean;
}) {
  const label = labelled && <small className="u-quota-label">{title}</small>;
  if (window.resetAt !== null && window.resetAt <= now)
    return (
      <span className="u-quota" data-testid="limit-waiting">
        {label}
        <small>
          {!labelled && <span className="visually-hidden">{`${title}: `}</span>}Awaiting new reading
        </small>
      </span>
    );
  const left = Math.min(100, Math.max(0, 100 - Math.round(window.usedPercent)));
  const reset = window.resetAt === null ? null : `in ${untilReset(window.resetAt, now)}`;
  return (
    <span className="u-quota" data-tone={left <= LOW_LEFT ? "low" : undefined}>
      {label}
      <span>
        <b>{left}%</b>
        {reset && <small title={`Resets ${fullDate(window.resetAt)}`}>{reset}</small>}
      </span>
      <span
        className="u-bar"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-label={`${name}, ${title}: ${left}% left${reset ? `, resets ${reset}` : ""}`}
        style={toneStyle(tone)}
      >
        <i style={{ width: `${left}%` }} />
      </span>
    </span>
  );
}

/** The program's sign-in belongs to its default account. Older engines may omit the others' checks. */
function planStatus(account: GatewayAccount) {
  if (isAgentsOwn(account)) return account.status;
  if (account.ownSignIn === "not-signed-in" && account.ownSignedOutBecause !== "unreachable")
    return "missing";
  if (
    account.ownSignIn === "not-found" ||
    (account.ownSignIn === undefined && account.status === "not-found")
  )
    return "not-found";
  return null;
}

/** Each plan's limits on the engine: what is left in each window, and when it resets. */
export function PlanLimits({
  tone,
  onOpenAccount,
}: {
  tone: (account: string) => number;
  onOpenAccount: (account: string) => void;
}) {
  const state = useClawtrateState();
  const now = useNow();
  const [how, setHow] = useState(false);
  const limits = state.usage?.limits;
  const accounts = state.accounts.accounts;
  const resets = (
    <button
      type="button"
      className="u-quiet"
      aria-expanded={how}
      aria-controls="usage-resets"
      onClick={() => setHow((open) => !open)}
    >
      <ClockIcon />
      How resets work
    </button>
  );
  const explained = how && (
    <div className="u-resets" id="usage-resets" data-testid="usage-resets">
      <p>
        Each subscription has its own clock. The percentages show how much is left in that window.
        Changing the chart's date range doesn't change a reset.
      </p>
      <p>
        <b>5 hours:</b> The provider's short usage window. <b>Weekly:</b> The provider's longer
        window. It can reset on any day.
      </p>
      <p>
        If a provider doesn't report a limit, Clawtrate won't guess it. These are the provider's
        readings for the whole account. They can include use outside Clawtrate. {ROUTINES_SHARE}
      </p>
    </div>
  );
  if (!limits || limits.status === "unknown" || limits.status === "error")
    return (
      <SettingsGroup heading="Plan limits" action={resets}>
        {explained}
        <p
          className="b-hint"
          role="status"
          data-testid={limits?.status === "error" ? "limits-error" : undefined}
        >
          {limits?.status === "error"
            ? limitsErrorOn(machineName(state.connection))
            : LIMITS_LOADING}
        </p>
      </SettingsGroup>
    );
  // With a team, only the plans whose limits this person is told; with none, no group at all.
  const hidden = limits.providers.flatMap((each) => (each.notTold ? [each.account] : []));
  const told = plansOf(accounts, limits).filter(({ account }) => !hidden.includes(account.id));
  if (told.length === 0 && hidden.length > 0) return null;
  const plans = told.map(({ account, windows: read, none, endedAt }) => {
    const name = providerName(account, accounts);
    const windows = read.map((each) =>
      each.readAt === undefined && limits.updatedAt !== null
        ? { ...each, readAt: limits.updatedAt }
        : each,
    );
    // A window whose reset has passed says so in its own place, and the others stay.
    const live = windows.filter((each) => each.resetAt === null || each.resetAt > now);
    return {
      account,
      name,
      windows: windows.map((window) => ({
        window,
        title: windowTitle(limitName(window.label).title),
      })),
      readAt: Math.min(...live.map((each) => each.readAt ?? now)),
      plan: planState({
        name,
        provider: account.provider,
        status: planStatus(account),
        windows: live.length > 0 ? live : windows,
        none,
        noReading: noReadingYet(account.provider),
        endedAt,
        online: state.connection.status === "connected",
        machine: machineName(state.connection),
        now,
      }),
    };
  });
  const columns = limitColumns(
    plans.flatMap(({ plan, windows }) =>
      plan.kind === "shown" ? windows.map(({ title }) => title) : [],
    ),
  );
  const never = quietAgents(limits.providers, state.engineAgents ?? []);
  const grid = { "--u-columns": String(Math.max(1, columns.length)) } as CSSProperties;
  return (
    <SettingsGroup heading="Plan limits" action={resets}>
      {explained}
      <div className="u-plans" data-testid="limits" style={grid}>
        {columns.length > 0 && (
          <div className="u-plan u-plan-titles" aria-hidden="true">
            <span>Remaining now</span>
            {columns.map((title) => (
              <span key={title}>{title}</span>
            ))}
          </div>
        )}
        {plans.map(({ account, name, plan, windows, readAt }) => {
          // Its plan, as its agent reports it ("ChatGPT Pro"), and when an older reading was read.
          const second = [
            providerPlan(account),
            plan.kind === "shown" && now - readAt > OLD_READING_MS ? plan.read : null,
          ]
            .filter(Boolean)
            .join(" · ");
          const inColumn = columns.map((column) => windows.find((each) => each.title === column));
          const extra = windows.filter((each) => !inColumn.includes(each));
          return (
            // The whole row is a target for the pointer; its button is the one for everyone, and
            // its press comes up to the row.
            <div
              className="u-plan"
              key={account.id}
              data-testid={plan.kind === "shown" ? "limit" : "limit-silent"}
              data-state={plan.kind === "shown" ? undefined : plan.kind}
              data-account={account.id}
              onClick={() => onOpenAccount(account.id)}
            >
              <span className="u-plan-name">
                <AgentTile agent={account.provider} />
                <span>
                  <b>
                    <bdi>{name}</bdi>
                  </b>
                  {second && <small>{second}</small>}
                </span>
              </span>
              {plan.kind !== "shown" ? (
                <span className="u-plan-line">{plan.line}</span>
              ) : (
                inColumn.map((each, i) =>
                  each ? (
                    <Quota
                      key={columns[i]}
                      name={name}
                      title={each.title}
                      window={each.window}
                      now={now}
                      tone={tone(account.id)}
                    />
                  ) : (
                    <span key={columns[i]} className="u-plan-none">
                      –
                    </span>
                  ),
                )
              )}
              <button
                type="button"
                className="u-plan-open"
                aria-label={`Open ${name}`}
                data-plan={account.id}
              >
                <ChevronIcon />
              </button>
              {plan.kind === "shown" && extra.length > 0 && (
                <span className="u-plan-extra">
                  {extra.map(({ window, title }, i) => (
                    <Quota
                      key={`${title} ${i}`}
                      name={name}
                      title={title}
                      window={window}
                      now={now}
                      tone={tone(account.id)}
                      labelled
                    />
                  ))}
                </span>
              )}
            </div>
          );
        })}
        {plans.length === 0 && never.length === 0 && (
          <div className="u-plan" role="status" data-testid="limits-none">
            <span className="u-plan-line">{limitsNone(limits.updatedAt)}</span>
          </div>
        )}
        {never.length > 0 && (
          <div className="u-plan" role="status" data-testid="limit-never">
            <span className="u-plan-line">{noLimitsLine(never)}</span>
          </div>
        )}
      </div>
    </SettingsGroup>
  );
}

/** The accounts a bot's runs in the range were on, of those shown. */
function accountsOf(history: UsageHistory, bot: string, accounts: readonly string[] | null) {
  const kept = new Map<string, Account>();
  for (const row of history.rows) {
    const key = row.account ?? UNKNOWN_ACCOUNT;
    if ((row.botId ?? DELETED_BOTS) !== bot) continue;
    if (accounts !== null && !accounts.includes(key)) continue;
    kept.set(key, { key, agent: row.agent, name: row.accountName });
  }
  return [...kept.values()];
}

/**
 * Each bot with use, its own small line and total, opening its own trend; and, on an engine that
 * can hold one, its weekly limit. There a bot that used nothing in the range is listed too, after
 * the others, so a limit can be set before its first run.
 */
function ByBot({
  lines,
  idle,
  weeks,
  onLimit,
  history,
  known,
  figure,
  accounts,
  bots,
  names,
  tone,
  onOpen,
}: {
  lines: readonly ChartLine[];
  /** Those with no use, and the account each is on. */
  idle: readonly { bot: Bot; account: string | null }[];
  weeks: ReadonlyMap<string, BotWeek>;
  onLimit: (botId: string) => void;
  history: UsageHistory;
  /** Whether all the time shown was counted: if not, what a bot from before that used isn't known. */
  known: boolean;
  figure: UsageFigureKind;
  accounts: readonly string[] | null;
  bots: readonly Bot[];
  names: Names;
  tone: (bot: string) => number;
  onOpen: (key: string) => void;
}) {
  const { connection } = useClawtrateState();
  if (lines.length === 0 && idle.length === 0) return null;
  const limits = [...lines.map((line) => line.key), ...idle.map(({ bot }) => bot.id)].some(
    (key) => bots.find((each) => each.id === key)?.weekLimit !== undefined,
  );
  const limitOf = (bot: Bot | undefined) =>
    bot?.weekLimit !== undefined && (
      <WeekLimitButton bot={bot} week={weeks.get(bot.id) ?? null} row onOpen={onLimit} />
    );
  const may = canChangeBots(connection);
  // Since when all was counted: a bot made later has used nothing, which is known.
  const since = Math.max(history.countedFrom ?? 0, history.cut ?? 0);
  return (
    <SettingsGroup
      heading="By bot"
      action={<span className="u-head-note">{FIGURE_NAMES[figure]}</span>}
      foot={limits && !may ? WEEK_LIMIT_WORDS.managers : undefined}
    >
      <div className="u-bots" data-testid="usage-bots" data-limits={(limits && may) || undefined}>
        {lines.map((line) => {
          const name = names.bot(line.key);
          const on = accountsOf(history, line.key, accounts);
          const where =
            on.length === 1 ? names.account(on[0]!.key, on[0]) : `${on.length} accounts`;
          const total =
            line.none === "unreported" ? MISSING_WORDS.unreported : valueText(figure, line.total);
          const bot = bots.find((each) => each.id === line.key);
          return (
            <div key={line.key} className="u-bot-row">
              <button
                type="button"
                className="u-bot"
                data-bot={line.key}
                data-testid="usage-bot"
                aria-label={`${name}, ${where}, ${line.none ? MISSING_WORDS[line.none] : total}. Open its usage.`}
                onClick={() => onOpen(line.key)}
              >
                <Face bot={bot} className="u-bot-face" />
                <span className="u-bot-name">
                  <b>
                    <bdi>{name}</bdi>
                  </b>
                  <small>
                    <bdi>{where}</bdi>
                  </small>
                </span>
                <Spark values={line.values} tone={tone(line.key)} />
                <b
                  className="u-bot-total"
                  data-none={line.none ?? undefined}
                  title={line.none === "unpriced" ? MISSING_WORDS.unpriced : undefined}
                >
                  {total}
                </b>
                <ChevronIcon />
              </button>
              {limitOf(bot)}
            </div>
          );
        })}
        {idle.map(({ bot, account }) => {
          const where = account === null ? bot.theme : names.account(account);
          const counted = known || (bot.createdAt ?? 0) >= since;
          const none = valueText(figure, counted ? 0 : null);
          const missing =
            history.cut !== undefined && (bot.createdAt ?? 0) < history.cut
              ? "omitted"
              : "uncounted";
          return (
            <div key={bot.id} className="u-bot-row">
              <button
                type="button"
                className="u-bot"
                data-bot={bot.id}
                data-testid="usage-bot"
                aria-label={`${[bot.name, where, counted ? none : MISSING_WORDS[missing]].filter(Boolean).join(", ")}. Open its usage.`}
                onClick={() => onOpen(bot.id)}
              >
                <Face bot={bot} className="u-bot-face" />
                <span className="u-bot-name">
                  <b>
                    <bdi>{bot.name}</bdi>
                  </b>
                  {where && (
                    <small>
                      <bdi>{where}</bdi>
                    </small>
                  )}
                </span>
                <b
                  className="u-bot-total"
                  data-none={counted ? undefined : missing}
                  title={counted ? undefined : MISSING_WORDS[missing]}
                >
                  {none}
                </b>
                <ChevronIcon />
              </button>
              {limitOf(bot)}
            </div>
          );
        })}
      </div>
    </SettingsGroup>
  );
}

const USE_GROUPINGS: ReadonlyArray<readonly [Exclude<UseGrouping, "bot">, string]> = [
  ["task", "Tasks"],
  ["routine", "Routines"],
  ["source", "Sources"],
];

/** On a bot's own page: what its use went to, by task, by routine or by what started it. */
function WhatUsed({
  bot,
  since,
  at,
  accounts,
  on,
  names,
}: {
  bot: Bot;
  since: number;
  /** When the page's figures were read: these are read with them. */
  at: number;
  accounts: readonly string[] | null;
  /** The accounts its runs were on. */
  on: readonly Account[];
  names: Names;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [by, setBy] = useState<Exclude<UseGrouping, "bot">>("task");
  const key = JSON.stringify([since, at]);
  const [answer, setAnswer] = useState<{ key: string; counts: WorkCounts | null } | null>(null);
  useEffect(() => {
    let live = true;
    bridge.invoke({ type: "readWorkCounts", stamp: gatewayStamp(state.connection), since }).then(
      (counts) => live && setAnswer({ key, counts }),
      () => live && setAnswer({ key, counts: null }),
    );
    return () => {
      live = false;
    };
    // Read with the page's figures: once for each of their readings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, key]);
  const held = answer?.key === key ? answer : null;
  const known = state.accounts.accounts;
  // By its key, so that naming each of the bot's tasks doesn't go through all of them again.
  const tasks = new Map<string, Task>();
  for (const task of Object.values(state.tasksByBot).flat())
    if (task && !tasks.has(task.key)) tasks.set(task.key, task);
  const cards =
    held?.counts &&
    planCards(
      {
        ...held.counts,
        rows: held.counts.rows.filter(
          (row) =>
            row.botId === bot.id &&
            (accounts === null || accounts.includes(row.use?.account ?? UNKNOWN_ACCOUNT)),
        ),
      },
      by,
      {
        bot: () => bot.name,
        routine: (id) => state.routines.routines.find((each) => each.id === id)?.name ?? null,
        task: (id) => {
          const task = tasks.get(id);
          return task ? railTaskTitle(task) : null;
        },
        machine: (id) => state.workMachines?.find((each) => each.id === id)?.name ?? null,
      },
      known,
    );
  // An engine that doesn't keep what a run used has nothing to share out.
  if (held && !cards) return null;
  return (
    <SettingsGroup
      heading="What it went to"
      action={
        <Choice
          label="Group its work by"
          name="usage-work"
          value={by}
          options={USE_GROUPINGS}
          onChange={setBy}
        />
      }
      foot={
        cards && cards.length > 0
          ? `Shares of what ${bot.name} used, not of your plan's limit.`
          : undefined
      }
    >
      {!cards ? (
        <p className="b-hint" role="status">
          Reading its work…
        </p>
      ) : cards.length === 0 ? (
        <p className="b-hint" role="status">
          No finished work in this range.
        </p>
      ) : (
        cards.map((card) => {
          const [worksOn, id] = JSON.parse(card.key) as [string | null, string | null];
          const account = worksOn === null ? on.find((each) => each.key === id) : undefined;
          return (
            <SettingsCard key={card.key} testId="usage-work">
              {cards.length > 1 && (
                <SettingsRow
                  agent={card.agent ?? account?.agent}
                  title={account ? names.account(account.key, account) : card.name}
                />
              )}
              {card.rows.map((row) => (
                <SettingsRow
                  key={row.key}
                  testId="usage-work-row"
                  title={<bdi>{row.name}</bdi>}
                  line={row.line}
                >
                  {row.share}
                </SettingsRow>
              ))}
            </SettingsCard>
          );
        })
      )}
    </SettingsGroup>
  );
}

/**
 * Settings › Usage on the engine: the page, and each bot's own, as the frame shows them. Its
 * choices, and what it read, live as long as the section is the one chosen.
 */
export function useUsagePage({
  title,
  bots,
  active,
  shown,
  away,
  asked,
  toNav,
  announce,
  onOpenAccount,
}: {
  title: ReactNode;
  bots: readonly Bot[];
  /** Usage is the section chosen. */
  active: boolean;
  /** Settings' section is in view: on a narrow window its list can cover it. */
  shown: boolean;
  /** A subscription's page, opened from here, is shown: its way back is to what was left. */
  away: boolean;
  /** Providers opened it: for that subscription alone, or null for all; once for each press. */
  asked: { account: string | null } | null;
  toNav: ReactNode;
  announce: (text: string) => void;
  /** Opens a subscription's page in Providers. */
  onOpenAccount: (account: string) => void;
}): SectionView {
  const state = useClawtrateState();
  const [range, setRange] = useState<UsageRange>("30d");
  const [figure, setFigure] = useState<UsageFigureKind>("total");
  const [grouping, setGrouping] = useState<UsageGrouping>("account");
  const [accounts, setAccounts] = useState<string[] | null>(null);
  // The removed ones named so far: only the runs of a range say what one was called (#6921).
  const [named, setNamed] = useState<ReadonlyMap<string, Account>>(new Map());
  const [bot, setBot] = useState<string | null>(null);
  if (!active && !away && bot !== null) setBot(null);
  const [answered, setAnswered] = useState<typeof asked>(null);
  if (asked !== answered) {
    setAnswered(asked);
    if (asked !== null) {
      setAccounts(asked.account === null ? null : [asked.account]);
      setBot(null);
    }
  }
  const read = useHistory(range, active, shown);
  useLimitsRead(active && shown);
  // Where the use isn't theirs to see, neither is a bot's week.
  const weeks = useBotWeeks(bots, active && shown && !read.refused);
  const weekLimit = useWeekLimit(announce);
  const { history } = read;
  const zone = deviceTimeZone();
  const known = subscriptionGroups(state.accounts.accounts).flatMap((group) => group.accounts);
  const names: Names = {
    account: accountNamer(state.accounts.accounts),
    bot: botNamer(bots),
  };

  const show = (next: string | null) => {
    const from = bot;
    setBot(next);
    focusNextFrame(
      () =>
        (next === null && from !== null
          ? document.querySelector<HTMLElement>(`.u-bot[data-bot="${CSS.escape(from)}"]`)
          : null) ?? document.querySelector<HTMLElement>("#b-section-title"),
    );
  };

  const input = { figure, grouping, accounts };
  const report = history && usageReport(history, bot === null ? input : { ...input, bot });
  // Every subscription there is, and every one with use in the range or chosen: a removed one too.
  const all = new Map<string, Account>(
    known.map((each) => [each.id, { key: each.id, agent: each.provider }]),
  );
  const removed = (report?.tokens.accounts ?? []).filter((each) => !all.has(each.key));
  for (const each of removed) all.set(each.key, each);
  const fresh = removed.filter(({ key, name }) => {
    const was = named.get(key);
    return !was || (name !== undefined && name !== was.name);
  });
  if (fresh.length > 0)
    setNamed(new Map([...named, ...fresh.map((each) => [each.key, each] as const)]));
  for (const key of accounts ?? [])
    if (!all.has(key)) all.set(key, named.get(key) ?? { key, agent: "" });
  // The only one there is, is all of them: nothing more to show.
  const some = all.size > 1 ? accounts : null;
  const byAccount = grouping === "account" || bot !== null;
  // Codex and Claude Code keep their colours whichever is listed first.
  const agents = ["codex", "claude"];
  const place = ({ agent }: Account) => (agents.includes(agent) ? agents.indexOf(agent) : 2);
  const accountTone = tonesOf(
    [...all.values()].sort((a, b) => place(a) - place(b)).map((each) => each.key),
    byAccount ? (report?.lines.map((line) => line.key) ?? []) : [],
  );
  const botTone = tonesOf(
    report?.tokens.bots.map((line) => line.key) ?? [],
    byAccount ? [] : (report?.lines.map((line) => line.key) ?? []),
    (key) => ownTone(bots.find((each) => each.id === key)),
  );
  const lines = report
    ? drawnLines(
        report.lines,
        (line) => (byAccount ? names.account(line.key, line) : names.bot(line.key)),
        byAccount ? accountTone : botTone,
      )
    : [];

  const choices = !read.unavailable && !read.refused;
  const top = (
    <PageAction>
      <div className="u-top">
        {choices && (bot === null || some !== null) && (
          <AccountsChoice
            all={[...all.values()]}
            chosen={some}
            onChange={setAccounts}
            name={names.account}
          />
        )}
        {choices && (
          <Choice
            label="Usage range"
            name="usage-range"
            value={range}
            options={RANGE_NAMES}
            onChange={setRange}
          />
        )}
      </div>
    </PageAction>
  );
  const page = (children: ReactNode) => (
    <SettingsPage wide>
      {top}
      <div className="u-page" data-testid="settings-usage" aria-busy={read.loading || undefined}>
        {read.outdated !== null && <ReadAgain at={read.outdated} onRead={read.readAgain} />}
        <Status read={read} machine={machineName(state.connection)} />
        {read.loading && <Reading figure={figure} />}
        {report && history && (
          <Report
            report={report}
            history={history}
            at={read.at!}
            figure={figure}
            setFigure={setFigure}
            grouping={bot === null ? grouping : "account"}
            setGrouping={bot === null ? setGrouping : null}
            chosen={some !== null}
            onAll={() => {
              // The button goes with its press: the keyboard moves on to what says the choice, or
              // to the page's title where that is off, with one subscription left to choose.
              flushSync(() => setAccounts(null));
              const says = document.querySelector<HTMLElement>(".u-scope:enabled");
              (says ?? document.querySelector<HTMLElement>("#b-section-title"))?.focus();
            }}
            lines={lines}
            onLegend={
              bot !== null
                ? null
                : grouping === "bot"
                  ? show
                  : (key) =>
                      setAccounts(
                        all.size === 1 || (accounts?.length === 1 && accounts[0] === key)
                          ? null
                          : [key],
                      )
            }
            zone={zone}
          />
        )}
        {children}
        {report && (
          <p className="u-hint" data-testid="usage-hint">
            Only activity recorded by Clawtrate is included. The API equivalent isn't a bill.
          </p>
        )}
        {weekLimit.notice}
        {weekLimit.dialog}
      </div>
    </SettingsPage>
  );

  if (bot !== null) {
    const own = bots.find((each) => each.id === bot);
    const on = history ? accountsOf(history, bot, accounts) : [];
    return {
      title: <bdi>{names.bot(bot)}</bdi>,
      mark: <Face bot={own} className="u-title-face" />,
      back: <BackTo name={USAGE} onClick={() => show(null)} />,
      body: page(
        <>
          {read.online && own?.weekLimit !== undefined && (
            <BotLimits
              bot={own}
              week={weeks.get(own.id) ?? null}
              onOpen={weekLimit.open}
              onRemove={weekLimit.remove}
            />
          )}
          {history && own && on.length > 0 && (
            <WhatUsed
              bot={own}
              since={history.starts[0]!}
              at={read.at!}
              accounts={accounts}
              on={on}
              names={names}
            />
          )}
          {on.length > 0 && (
            <SettingsGroup heading={plural(on.length, "Subscription", "Subscriptions")}>
              <SettingsCard testId="usage-bot-accounts">
                {on.map((each) => {
                  const account = known.find(({ id }) => id === each.key);
                  const row = {
                    agent: each.agent,
                    title: <bdi>{names.account(each.key, each)}</bdi>,
                  };
                  return account ? (
                    <SettingsOpenRow
                      key={each.key}
                      {...row}
                      line={providerPlan(account) ?? undefined}
                      page={`usage-${account.id}`}
                      onOpen={() => onOpenAccount(account.id)}
                    />
                  ) : (
                    <SettingsRow key={each.key} {...row} />
                  );
                })}
              </SettingsCard>
            </SettingsGroup>
          )}
        </>,
      ),
      foot: null,
    };
  }

  // Listed for its limit, though it used nothing here: every bot of the subscriptions chosen.
  const idle = bots
    .filter(
      (each) => each.weekLimit !== undefined && !report?.bots.some((line) => line.key === each.id),
    )
    .map((each) => ({
      bot: each,
      account:
        state.accounts.bindings.find((binding) => binding.botId === each.id)?.account ?? null,
    }))
    .filter(({ account }) => accounts === null || (account && accounts.includes(account)));
  const byBot = report && history && (
    <ByBot
      lines={report.bots}
      idle={idle}
      weeks={weeks}
      onLimit={weekLimit.open}
      history={history}
      known={report.view.known.every(Boolean)}
      figure={figure}
      accounts={accounts}
      bots={bots}
      names={names}
      tone={botTone}
      onOpen={show}
    />
  );
  return {
    title,
    back: toNav,
    body: page(
      <>
        {grouping === "bot" && byBot}
        {!read.refused && <PlanLimits tone={accountTone} onOpenAccount={onOpenAccount} />}
        {grouping === "account" && byBot}
      </>,
    ),
    foot: null,
  };
}

/** Why there are no figures: out of reach, not theirs to see, or a failed read, with Try again. */
export function Status({
  read,
  machine,
}: {
  read: Pick<Read, "online" | "failed" | "refused" | "retry">;
  machine: string;
}) {
  if (read.online && !read.failed && !read.refused) return null;
  return (
    <p className="b-hint" role="status" data-testid="usage-status">
      {read.online && read.refused ? (
        USAGE_REFUSED
      ) : read.online ? (
        <>
          Couldn't read what your bots used from {machine}.{" "}
          <button type="button" className="link-button" onClick={read.retry}>
            Try again
          </button>
        </>
      ) : (
        `Can't reach ${machine}, so what your bots used can't be read now.`
      )}
    </p>
  );
}
