// A table seen as a chart (#1370, F-640): bars or a line drawn from the rows the table shows, by
// the person's choice of kind and columns (`chart.ts`). Drawn by the app's own code as an SVG of
// its own elements, every label a text node; series told apart by colour and by a pattern or a
// marker; a value inspected under the pointer or with the arrow keys; and a text alternative, the
// chart's own data as a short table. Nothing is fetched, and nothing is kept once the file closes.

import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Select } from "../bots/parts.tsx";
import {
  CHART_WORDS,
  chartData,
  chartLayout,
  choiceForKind,
  dateWords,
  estimate,
  hasValues,
  inspectKey,
  lineXColumns,
  ROW_NUMBER,
  shownText,
  valueColumns,
  valueWords,
  withX,
  type ChartChoice,
  type ChartData,
  type ColumnKind,
  type Geometry,
  type Measure,
} from "./chart.ts";
import { MAX_CHART_SERIES } from "@clawtrate/core";

/** Markers are drawn on a line with no more points than this; past it the line alone. */
const MARKED_POINTS = 60;

/** Each series' line past that: whole, dashed, dotted, dashed and dotted. */
const DASHES = [undefined, "8 6", "1 6", "10 6 1 6"] as const;

export function TableChart({
  head,
  rows,
  all,
  kinds,
  choice,
  onChoice,
  name,
  onLeave = () => {},
}: {
  head: readonly string[];
  /** The rows the table shows now, filtered and sorted. */
  rows: readonly (readonly string[])[];
  /** Every row, for how its numbers are written. */
  all?: readonly (readonly string[])[];
  kinds: readonly ColumnKind[];
  /** What to draw; null when the table has nothing to chart. */
  choice: ChartChoice | null;
  onChoice: (choice: ChartChoice) => void;
  name: string;
  /** Escape with nothing to clear: back to the table. */
  onLeave?: () => void;
}) {
  const data = useMemo(
    () => (choice ? chartData(head, rows, kinds, choice, all) : null),
    [head, rows, kinds, choice, all],
  );
  // Escape anywhere in the chart, its choices included, is the chart's: back to the table.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    onLeave();
  };
  if (!choice || !data)
    return (
      <p className="reader-why chart-none" tabIndex={-1} onKeyDown={onKeyDown}>
        {CHART_WORDS.nothing}
      </p>
    );
  return (
    <div className="table-chart" data-testid="table-chart" onKeyDown={onKeyDown}>
      <ChartControls head={head} kinds={kinds} choice={choice} onChoice={onChoice} />
      {data.left > 0 && <p className="reader-why">{CHART_WORDS.cut(data)}</p>}
      {hasValues(data) ? (
        <ChartDrawing data={data} name={name} onLeave={onLeave} />
      ) : (
        <p className="reader-why chart-none">{CHART_WORDS.noValues}</p>
      )}
    </div>
  );
}

/** The kind, the column of categories or x values, and the columns of values, each changeable. */
function ChartControls({
  head,
  kinds,
  choice,
  onChoice,
}: {
  head: readonly string[];
  kinds: readonly ColumnKind[];
  choice: ChartChoice;
  onChoice: (choice: ChartChoice) => void;
}) {
  const pickId = useId();
  const columnName = (column: number) =>
    column === ROW_NUMBER
      ? "Row number"
      : shownText(head[column]?.trim() || `Column ${column + 1}`);
  const lineXs = lineXColumns(kinds);
  const xs =
    choice.kind === "line"
      ? lineXs
      : [
          // Never the only column of numbers: bars by it would have nothing to draw.
          ...head
            .map((_, column) => column)
            .filter((c) => kinds[c] !== "empty" && valueColumns(kinds, c).length > 0),
          ROW_NUMBER,
        ];
  const values = valueColumns(kinds, choice.x);
  // A new kind or x keeps the columns of values chosen, or takes the first one left: never none.
  const setKind = (kind: ChartChoice["kind"]) => {
    const next = choiceForKind(kinds, choice, kind);
    if (next) onChoice(next);
  };
  const setX = (x: number) => onChoice({ kind: choice.kind, ...withX(kinds, choice, x) });
  const toggle = (column: number) => {
    const on = choice.values.includes(column);
    if (on && choice.values.length === 1) return;
    onChoice({
      ...choice,
      values: on
        ? choice.values.filter((each) => each !== column)
        : [...choice.values, column].sort((a, b) => a - b),
    });
  };
  return (
    <div className="chart-controls">
      <div className="seg" role="radiogroup" aria-label="Kind of chart">
        {(["bars", "line"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={choice.kind === kind}
            disabled={kind === "line" && lineXs.length === 0}
            onClick={() => setKind(kind)}
          >
            {kind === "bars" ? "Bars" : "Line"}
          </button>
        ))}
      </div>
      <div className="chart-pick">
        <label htmlFor={pickId}>{choice.kind === "line" ? "Along" : "By"}</label>
        {/* Its full name says which axis, and starts with the word shown. */}
        <Select
          label={choice.kind === "line" ? "Along the horizontal axis" : "By category"}
          labelShown={false}
          field={{ id: pickId, className: "chart-column" }}
          value={String(choice.x)}
          choices={xs.map((column) => ({ value: String(column), label: columnName(column) }))}
          onChoose={(column) => setX(Number(column))}
        />
      </div>
      <div className="chart-values" role="group" aria-label="Values drawn">
        {values.map((column) => {
          const on = choice.values.includes(column);
          return (
            <button
              key={column}
              type="button"
              className="chart-value"
              aria-pressed={on}
              disabled={!on && choice.values.length >= MAX_CHART_SERIES}
              aria-label={`${columnName(column)} values`}
              onClick={() => toggle(column)}
            >
              {columnName(column)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The marker of each series on a line, so they differ by more than colour. */
function Marker({ series, x, y, size }: { series: number; x: number; y: number; size: number }) {
  const r = size / 2;
  if (series === 1) return <rect x={x - r} y={y - r} width={size} height={size} />;
  if (series === 2)
    return <polygon points={`${x},${y - r - 1} ${x + r + 1},${y + r} ${x - r - 1},${y + r}`} />;
  if (series === 3)
    return (
      <polygon points={`${x},${y - r - 1} ${x + r + 1},${y} ${x},${y + r + 1} ${x - r - 1},${y}`} />
    );
  return <circle cx={x} cy={y} r={r} />;
}

/** A measure of axis text in the chart's own font, made once; the estimate where the page can't. */
function textMeasure(): Measure {
  if (typeof document === "undefined") return estimate;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return estimate;
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  context.font = `11px ${family}`;
  return (text) => context.measureText(text).width;
}

export function ChartDrawing({
  data,
  name,
  onLeave = () => {},
}: {
  data: ChartData;
  name: string;
  /** Escape with nothing inspected: back to the table. */
  onLeave?: () => void;
}) {
  const id = useId().replace(/:/g, "");
  const boxRef = useRef<HTMLDivElement>(null);
  // What scrolls in the box when the chart is wider: what a value says stands over it, uncut.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [measure, setMeasure] = useState<Measure>(() => estimate);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setMeasure(() => textMeasure());
    const fit = () => setWidth(Math.floor(box.clientWidth));
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  // The row inspected, for the data it was inspected in: a new choice or new rows clear it. `from`
  // is how far a chart wider than its box was scrolled then, so what it says is placed in view.
  const [inspect, setInspect] = useState<{ data: ChartData; at: number | null; from: number }>({
    data,
    at: null,
    from: 0,
  });
  const at = inspect.data === data ? inspect.at : null;
  const setAt = (next: number | null) =>
    setInspect({ data, at: next, from: scrollRef.current?.scrollLeft ?? 0 });
  const geometry = useMemo(
    () => (width > 0 ? chartLayout(data, width, measure) : null),
    [data, width, measure],
  );
  const count = data.rows.length;
  // Too many bars for the width: the chart scrolls sideways, its scale held in place (#1584).
  const wide = geometry !== null && geometry.width > width;

  const nearest = (clientX: number) => {
    const box = boxRef.current;
    if (!box || !geometry || count === 0) return null;
    const inBox = clientX - box.getBoundingClientRect().left;
    // Over the scale the pointer names no value: the bars pass under it.
    if (inBox < geometry.left) return null;
    const x = inBox + (scrollRef.current?.scrollLeft ?? 0);
    let best = 0;
    for (let row = 1; row < count; row += 1)
      if (Math.abs(geometry.xs[row]! - x) < Math.abs(geometry.xs[best]! - x)) best = row;
    return best;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = inspectKey(event.key, at, count);
    // Escape is the chart's own: it clears what is shown, else goes back to the table; it never
    // goes on to close the file.
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (next === "clear") setAt(null);
      else onLeave();
      return;
    }
    if (next === null || next === "clear") return;
    event.preventDefault();
    const scroll = scrollRef.current;
    if (scroll && geometry && wide) {
      const x = geometry.xs[next]! - scroll.scrollLeft;
      if (x < geometry.left + 12 || x > width - 12) scroll.scrollLeft += x - width / 2;
    }
    setAt(next);
  };

  const series = data.series.length;
  const shown = at === null ? null : data.rows[at];
  const inspected = shown && {
    label: shownText(
      data.kind === "line" && data.xIsDate && shown.x !== null ? dateWords(shown.x) : shown.whole,
    ),
    values: data.series.map(
      (each, index) =>
        `${shownText(each)}: ${shown.values[index] === null ? valueWords(null) : shownText(shown.cells[index]!)}`,
    ),
  };
  // Beside the value's place in view, on the side with more room, and never wider than that.
  const tipAt = (row: number, { left, xs }: Geometry) => {
    const x = Math.min(width, Math.max(left, xs[row]! - inspect.from));
    return x > width / 2
      ? { right: width - x + 10, maxWidth: Math.min(220, x - 18) }
      : { left: x + 10, maxWidth: Math.min(220, width - x - 18) };
  };
  const long = data.kind === "line" && count > MARKED_POINTS;
  const title = `${data.series.map(shownText).join(", ")} by ${shownText(data.xName)}`;

  return (
    <div className="chart-area">
      {series > 1 ? (
        <ul className="chart-legend" aria-hidden="true">
          {data.series.map((each, index) => (
            <li key={index}>
              {data.kind === "bars" ? (
                // Its bars' own pattern: a series' class would paint it one colour.
                <svg width="14" height="14" viewBox="0 0 14 14">
                  <rect x="1" y="1" width="12" height="12" rx="2" fill={`url(#${id}-p${index})`} />
                </svg>
              ) : long ? (
                <svg width="32" height="14" viewBox="0 0 32 14" className={`chart-s${index + 1}`}>
                  <path d="M2 7H30" className="chart-line" strokeDasharray={DASHES[index]} />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 14 14" className={`chart-s${index + 1}`}>
                  <Marker series={index} x={7} y={7} size={8} />
                </svg>
              )}
              <span>{shownText(each)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="chart-unit" aria-hidden="true">
          {shownText(data.series[0] ?? "")}
        </p>
      )}
      <div
        className="chart-box"
        ref={boxRef}
        tabIndex={0}
        role="group"
        aria-label={`Chart of ${title}. Arrow keys go through the values.`}
        aria-describedby={`${id}-table`}
        onKeyDown={onKeyDown}
        onPointerMove={(event) => setAt(nearest(event.clientX))}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        data-testid="chart-box"
      >
        {width > 0 && !geometry && (
          <p className="reader-why chart-none" data-testid="chart-cannot">
            {CHART_WORDS.cannotDraw}
          </p>
        )}
        <div
          className="chart-scroll"
          data-wide={wide || undefined}
          ref={scrollRef}
          // The box is what has focus: this is no stop of its own, and a press on it goes there.
          tabIndex={-1}
          onFocus={() => boxRef.current?.focus({ preventScroll: true })}
          onScroll={() => {
            if (at !== null) setAt(at);
          }}
        >
          {geometry && wide && (
            <div className="chart-scale" style={{ width: geometry.width }} aria-hidden="true">
              {/* Down to the last tick's words: the labels under the bars pass beside it, whole. */}
              <svg width={geometry.left} height={geometry.top + geometry.plotHeight + 6}>
                {geometry.yTicks.map((tick, index) => (
                  <text
                    key={index}
                    x={geometry.left - 6}
                    y={tick.y}
                    dy="0.32em"
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {tick.words}
                  </text>
                ))}
              </svg>
            </div>
          )}
          {geometry && (
            <svg
              width={geometry.width}
              height={geometry.height}
              viewBox={`0 0 ${geometry.width} ${geometry.height}`}
              aria-hidden="true"
              className="chart-svg"
            >
              <defs>
                {data.series.map((_, index) => (
                  <pattern
                    key={index}
                    id={`${id}-p${index}`}
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="6" height="6" className={`chart-fill-${index + 1}`} />
                    {index === 1 && <line x1="0" y1="0" x2="0" y2="6" className="chart-hatch" />}
                    {index === 2 && <circle cx="3" cy="3" r="1.2" className="chart-dot" />}
                    {index === 3 && <path d="M0 3H6M3 0V6" className="chart-hatch" />}
                  </pattern>
                ))}
              </defs>
              {geometry.yTicks.map((tick, index) => (
                <g key={index}>
                  <line
                    x1={geometry.left}
                    x2={geometry.left + geometry.plotWidth}
                    y1={tick.y}
                    y2={tick.y}
                    className={tick.zero ? "chart-zero" : "chart-grid"}
                  />
                  <text
                    x={geometry.left - 6}
                    y={tick.y}
                    dy="0.32em"
                    textAnchor="end"
                    className="chart-tick"
                  >
                    {tick.words}
                  </text>
                </g>
              ))}
              {geometry.xTicks.map((tick, index) => (
                <text
                  key={index}
                  x={tick.x}
                  y={geometry.top + geometry.plotHeight + 18}
                  textAnchor="middle"
                  className="chart-tick"
                >
                  {tick.words}
                </text>
              ))}
              {geometry.bars.map((bar) => (
                <rect
                  key={`${bar.row}-${bar.series}`}
                  x={bar.x}
                  y={bar.y}
                  width={bar.width}
                  height={bar.height}
                  rx={Math.min(2, bar.width / 2)}
                  fill={`url(#${id}-p${bar.series})`}
                  className={at === bar.row ? "chart-mark chart-on" : "chart-mark"}
                />
              ))}
              {geometry.lines.map((line) => (
                <g key={line.series} className={`chart-s${line.series + 1}`}>
                  {line.paths.map((d, index) => (
                    <path
                      key={index}
                      d={d}
                      className="chart-line"
                      strokeDasharray={long ? DASHES[line.series] : undefined}
                    />
                  ))}
                  {line.points.map((point) =>
                    !long || point.alone || at === point.row ? (
                      <Marker
                        key={point.row}
                        series={line.series}
                        x={point.x}
                        y={point.y}
                        size={at === point.row ? 11 : 8}
                      />
                    ) : null,
                  )}
                </g>
              ))}
              {at !== null && data.kind === "line" && (
                <line
                  x1={geometry.xs[at]}
                  x2={geometry.xs[at]}
                  y1={geometry.top}
                  y2={geometry.top + geometry.plotHeight}
                  className="chart-rule"
                />
              )}
            </svg>
          )}
        </div>
        {inspected && at !== null && geometry && (
          <div
            className="chart-tip"
            style={{ ...tipAt(at, geometry), top: geometry.top + 4 }}
            data-testid="chart-tip"
          >
            <strong>{inspected.label}</strong>
            {inspected.values.map((each, index) => (
              <span key={index}>{each}</span>
            ))}
          </div>
        )}
      </div>
      <span className="visually-hidden" role="status" aria-live="polite">
        {inspected ? `${inspected.label}: ${inspected.values.join(", ")}` : ""}
      </span>
      <table className="visually-hidden" id={`${id}-table`}>
        <caption>{`${shownText(name)}: ${title}`}</caption>
        <thead>
          <tr>
            <th scope="col">{shownText(data.xName)}</th>
            {data.series.map((each, index) => (
              <th key={index} scope="col">
                {shownText(each)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, index) => (
            <tr key={index}>
              <th scope="row">{shownText(row.whole)}</th>
              {row.values.map((value, s) => (
                <td key={s}>{value === null ? valueWords(null) : shownText(row.cells[s]!)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
