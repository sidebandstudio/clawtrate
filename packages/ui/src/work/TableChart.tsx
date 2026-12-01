// A table seen as a chart (#1370, F-640): bars or a line drawn from the rows the table shows, by
// the person's choice of kind and columns (`chart.ts`). Drawn by the app's own code as an SVG of
// its own elements, every label a text node; series told apart by colour and by a pattern or a
// marker; a value inspected under the pointer or with the arrow keys; and a text alternative, the
// chart's own data as a short table. Nothing is fetched, and nothing is kept once the file closes.

import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  CHART_WORDS,
  chartData,
  dateTicks,
  dateWords,
  hasValues,
  inspectKey,
  lineXColumns,
  numberTicks,
  tickWords,
  valueColumns,
  valueWords,
  type ChartChoice,
  type ChartData,
  type ColumnKind,
} from "./chart.ts";
import { MAX_CHART_SERIES } from "@clawtrate/core";

/** The chart's height for a width: wide enough to read, never taller than the pane wants. */
const heightFor = (width: number) => Math.round(Math.min(340, Math.max(220, width * 0.5)));
/** The pixels a character of an axis label takes, about, at 11 px. */
const CHAR = 6.4;
/** Markers are drawn on a line with no more points than this; past it the line alone. */
const MARKED_POINTS = 60;

export function TableChart({
  head,
  rows,
  kinds,
  choice,
  onChoice,
  name,
}: {
  head: readonly string[];
  /** The rows the table shows now, filtered and sorted. */
  rows: readonly (readonly string[])[];
  kinds: readonly ColumnKind[];
  /** What to draw; null when the table has nothing to chart. */
  choice: ChartChoice | null;
  onChoice: (choice: ChartChoice) => void;
  name: string;
}) {
  const data = useMemo(
    () => (choice ? chartData(head, rows, kinds, choice) : null),
    [head, rows, kinds, choice],
  );
  if (!choice || !data) return <p className="reader-why chart-none">{CHART_WORDS.nothing}</p>;
  return (
    <div className="table-chart" data-testid="table-chart">
      <ChartControls head={head} kinds={kinds} choice={choice} onChoice={onChoice} />
      {data.left > 0 && (
        <p className="reader-why">{CHART_WORDS.cut(data.rows.length, data.left)}</p>
      )}
      {hasValues(data) ? (
        <ChartDrawing data={data} name={name} />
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
  const columnName = (column: number) => head[column]?.trim() || `Column ${column + 1}`;
  const lineXs = lineXColumns(kinds);
  const xs =
    choice.kind === "line"
      ? lineXs
      : head.map((_, column) => column).filter((c) => kinds[c] !== "empty");
  const values = valueColumns(kinds, choice.x);
  const setKind = (kind: ChartChoice["kind"]) => {
    const x = kind === "line" && !lineXs.includes(choice.x) ? lineXs[0]! : choice.x;
    onChoice({ kind, x, values: choice.values.filter((column) => column !== x) });
  };
  const setX = (x: number) => {
    const kept = choice.values.filter((column) => column !== x);
    const first = valueColumns(kinds, x)[0];
    onChoice({ ...choice, x, values: kept.length > 0 ? kept : first === undefined ? [] : [first] });
  };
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
      <label className="chart-pick">
        <span>{choice.kind === "line" ? "Along" : "By"}</span>
        <select value={choice.x} onChange={(event) => setX(Number(event.target.value))}>
          {xs.map((column) => (
            <option key={column} value={column}>
              {columnName(column)}
            </option>
          ))}
        </select>
      </label>
      <div className="chart-values" role="group" aria-label="Values">
        {values.map((column) => {
          const on = choice.values.includes(column);
          return (
            <button
              key={column}
              type="button"
              className="chart-value"
              aria-pressed={on}
              disabled={!on && choice.values.length >= MAX_CHART_SERIES}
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

export function ChartDrawing({ data, name }: { data: ChartData; name: string }) {
  const id = useId().replace(/:/g, "");
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => setWidth(Math.floor(box.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  // The row inspected, for the data it was inspected in: a new choice or new rows clear it.
  const [inspect, setInspect] = useState<{ data: ChartData; at: number | null }>({
    data,
    at: null,
  });
  const at = inspect.data === data ? inspect.at : null;
  const setAt = (next: number | null) => setInspect({ data, at: next });

  const height = heightFor(width);
  const all = data.rows.flatMap((row) =>
    row.values.filter((value): value is number => value !== null),
  );
  const y = numberTicks(Math.min(...all), Math.max(...all), 5, data.kind === "bars");
  const yWords = y.ticks.map((tick) => tickWords(tick, y.step));
  const left = Math.ceil(Math.max(...yWords.map((each) => each.length)) * CHAR) + 12;
  const top = 10;
  const bottom = 30;
  const right = 12;
  const plotWidth = Math.max(10, width - left - right);
  const plotHeight = Math.max(10, height - top - bottom);
  const yAt = (value: number) => top + plotHeight * (1 - (value - y.min) / (y.max - y.min || 1));

  // The x of each row: a band's middle for bars, its value for a line.
  const count = data.rows.length;
  const band = plotWidth / Math.max(1, count);
  let xAt: (row: number) => number = (row) => left + band * (row + 0.5);
  let xTicks: Array<{ x: number; words: string }>;
  if (data.kind === "line") {
    const xs = data.rows.map((row) => row.x!);
    if (data.xIsDate) {
      const ticks = dateTicks(Math.min(...xs), Math.max(...xs));
      const span = ticks.max - ticks.min || 1;
      xAt = (row) => left + (plotWidth * (data.rows[row]!.x! - ticks.min)) / span;
      xTicks = ticks.ticks.map((tick) => ({
        x: left + (plotWidth * (tick.at - ticks.min)) / span,
        words: tick.words,
      }));
    } else {
      const ticks = numberTicks(Math.min(...xs), Math.max(...xs), 5);
      const span = ticks.max - ticks.min || 1;
      xAt = (row) => left + (plotWidth * (data.rows[row]!.x! - ticks.min)) / span;
      xTicks = ticks.ticks.map((tick) => ({
        x: left + (plotWidth * (tick - ticks.min)) / span,
        words: tickWords(tick, ticks.step),
      }));
    }
  } else {
    // A label under every bar it fits under, else under every few: never one over another.
    const widest = Math.max(4, ...data.rows.map((row) => Math.min(row.label.length, 14)));
    const every = Math.max(1, Math.ceil((widest * CHAR + 8) / band));
    const room = Math.max(2, Math.floor((band * every - 6) / CHAR));
    xTicks = data.rows.flatMap((row, index) =>
      index % every === 0
        ? [
            {
              x: xAt(index),
              words: row.label.length > room ? `${row.label.slice(0, room - 1)}…` : row.label,
            },
          ]
        : [],
    );
  }

  const nearest = (clientX: number) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box || count === 0) return null;
    const x = clientX - box.left;
    let best = 0;
    for (let row = 1; row < count; row += 1)
      if (Math.abs(xAt(row) - x) < Math.abs(xAt(best) - x)) best = row;
    return best;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = inspectKey(event.key, at, count);
    if (next === null) return;
    // Escape that clears what is shown is the chart's own: it doesn't go on to close the file.
    event.preventDefault();
    event.stopPropagation();
    setAt(next === "clear" ? null : next);
  };

  const series = data.series.length;
  const zero = yAt(Math.max(y.min, Math.min(y.max, 0)));
  const shown = at === null ? null : data.rows[at];
  const inspected = shown && {
    label:
      data.kind === "line" && data.xIsDate && shown.x !== null ? dateWords(shown.x) : shown.whole,
    values: data.series.map((each, index) => `${each}: ${valueWords(shown.values[index] ?? null)}`),
  };
  const title = `${data.series.join(", ")} by ${data.xName}`;

  return (
    <div className="chart-area">
      {series > 1 ? (
        <ul className="chart-legend" aria-hidden="true">
          {data.series.map((each, index) => (
            <li key={index}>
              <svg width="14" height="14" viewBox="0 0 14 14" className={`chart-s${index + 1}`}>
                {data.kind === "bars" ? (
                  <rect x="1" y="1" width="12" height="12" rx="2" fill={`url(#${id}-p${index})`} />
                ) : (
                  <Marker series={index} x={7} y={7} size={8} />
                )}
              </svg>
              {each}
            </li>
          ))}
        </ul>
      ) : (
        <p className="chart-unit" aria-hidden="true">
          {data.series[0]}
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
        {width > 0 && (
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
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
            {y.ticks.map((tick, index) => (
              <g key={index}>
                <line
                  x1={left}
                  x2={left + plotWidth}
                  y1={yAt(tick)}
                  y2={yAt(tick)}
                  className={tick === 0 ? "chart-zero" : "chart-grid"}
                />
                <text
                  x={left - 6}
                  y={yAt(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  className="chart-tick"
                >
                  {yWords[index]}
                </text>
              </g>
            ))}
            {xTicks.map((tick, index) => (
              <text
                key={index}
                x={tick.x}
                y={top + plotHeight + 18}
                textAnchor="middle"
                className="chart-tick"
              >
                {tick.words}
              </text>
            ))}
            {data.kind === "bars"
              ? data.rows.map((row, index) => {
                  const group = band * 0.8;
                  const each = Math.max(1, group / series - (series > 1 ? 2 : 0));
                  return row.values.map((value, s) => {
                    if (value === null) return null;
                    const x = left + band * index + (band - group) / 2 + s * (group / series);
                    const to = yAt(value);
                    return (
                      <rect
                        key={`${index}-${s}`}
                        x={x}
                        y={Math.min(to, zero)}
                        width={each}
                        height={Math.max(1, Math.abs(zero - to))}
                        rx={Math.min(2, each / 2)}
                        fill={`url(#${id}-p${s})`}
                        className={at === index ? "chart-mark chart-on" : "chart-mark"}
                      />
                    );
                  });
                })
              : data.series.map((_, s) => {
                  // A gap in the values breaks the line: a missing value is never drawn as zero.
                  const runs: string[] = [];
                  let run = "";
                  data.rows.forEach((row, index) => {
                    const value = row.values[s];
                    if (value === null || value === undefined) {
                      if (run) runs.push(run);
                      run = "";
                      return;
                    }
                    run += `${run ? "L" : "M"}${xAt(index).toFixed(1)} ${yAt(value).toFixed(1)}`;
                  });
                  if (run) runs.push(run);
                  return (
                    <g key={s} className={`chart-s${s + 1}`}>
                      {runs.map((d, index) => (
                        <path key={index} d={d} className="chart-line" />
                      ))}
                      {(count <= MARKED_POINTS ? data.rows : []).map((row, index) =>
                        row.values[s] === null ? null : (
                          <Marker
                            key={index}
                            series={s}
                            x={xAt(index)}
                            y={yAt(row.values[s]!)}
                            size={at === index ? 11 : 8}
                          />
                        ),
                      )}
                    </g>
                  );
                })}
            {at !== null && data.kind === "line" && (
              <line
                x1={xAt(at)}
                x2={xAt(at)}
                y1={top}
                y2={top + plotHeight}
                className="chart-rule"
              />
            )}
          </svg>
        )}
        {inspected && at !== null && (
          <div
            className="chart-tip"
            style={{
              left: Math.min(Math.max(8, xAt(at) + 10), Math.max(8, width - 180)),
              top: top + 4,
            }}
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
        <caption>{`${name}: ${title}`}</caption>
        <thead>
          <tr>
            <th scope="col">{data.xName}</th>
            {data.series.map((each, index) => (
              <th key={index} scope="col">
                {each}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, index) => (
            <tr key={index}>
              <th scope="row">{row.whole}</th>
              {row.values.map((value, s) => (
                <td key={s}>{valueWords(value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
