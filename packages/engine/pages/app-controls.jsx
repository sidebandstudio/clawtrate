/** @jsxRuntime classic */
import React from "react";

export function today(days = 0) {
  const now = new Date();
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return new Date(day).toISOString().slice(0, 10);
}

export function dayText(day) {
  return new Date(day + "T12:00").toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: day.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric",
  });
}

export function Stepper({ label, value, onChange, step = 1, min = 0 }) {
  const move = (delta) => {
    const next = Number(value) + delta;
    const rounded = Number(next.toFixed(12));
    const noise =
      rounded !== Number(value) &&
      !Number.isInteger(delta) &&
      Math.abs(next - rounded) <= Math.abs(next) * Number.EPSILON;
    onChange(Math.max(min, noise ? rounded : next));
  };
  return (
    <div className="step">
      <button type="button" aria-label={"Decrease " + label} onClick={() => move(-step)}>
        −
      </button>
      <label>
        {label}
        <input
          type="number"
          inputMode="decimal"
          step="any"
          min={min}
          value={value}
          onChange={(event) =>
            onChange(event.target.value === "" ? "" : Number(event.target.value))
          }
        />
      </label>
      <button type="button" aria-label={"Increase " + label} onClick={() => move(step)}>
        +
      </button>
    </div>
  );
}

export function Pills({ label, options, value, onChange }) {
  if (!options.length) return null;
  return (
    <div className="pills" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

export function Trend({ points, unit = "" }) {
  const last = points.at(-1);
  const figure = (
    <div className="figure">
      {last ? last[1] : "—"}
      {last && unit && <small> {unit}</small>}
    </div>
  );
  if (points.length < 2) return figure;
  const values = points.map(([, value]) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const scale = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const start = low / scale;
  const range = high / scale - start;
  const dots = values.map((value, i) => ({
    x: `${3 + (94 * i) / (points.length - 1)}%`,
    y: range === 0 ? 50 : 92 - (84 * (value / scale - start)) / range,
  }));
  const text = ([label, value]) => `${label}, ${value} ${unit}`.trim();
  return (
    <figure className="trend">
      {figure}
      <svg role="img" aria-label={points.map(text).join("; ")}>
        {dots.slice(1).map(({ x, y }, i) => (
          <line
            key={i}
            x1={dots[i].x}
            y1={dots[i].y}
            x2={x}
            y2={y}
            stroke="currentColor"
            strokeWidth="2"
          />
        ))}
        {dots.map(({ x, y }, i) => (
          <circle key={i} cx={x} cy={y} r="4" fill="currentColor" />
        ))}
      </svg>
      <figcaption className="quiet">
        <span>{text(points[0])}</span>
        <span>{text(last)}</span>
      </figcaption>
    </figure>
  );
}
