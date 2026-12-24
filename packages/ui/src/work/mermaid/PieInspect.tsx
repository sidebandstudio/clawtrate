// A pie chart's slices read by keyboard (F-639), as a table's chart reads its values: with the
// picture focused, the arrow keys go through the slices, Home and End to the first and last, and
// Escape lets go. The slice being read is outlined on the picture, with its legend line, and said:
// its number, label, value and share. The same data is there as a short table for a screen
// reader. Everything here is drawn from numbers and words the worker handed over, checked first:
// the picture itself is not touched.

import { MAX_MERMAID_LABEL_CHARS, MAX_MERMAID_SLICES } from "@clawtrate/core";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { inspectKey } from "../chart.ts";
import type { PieData } from "./pie.ts";
import { MERMAID_WORDS } from "./words.ts";

const isBox = (value: unknown, width: number, height: number) => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, w, h } = value as Record<string, unknown>;
  return (
    [x, y, w, h].every((each) => typeof each === "number" && Number.isFinite(each)) &&
    (x as number) >= 0 &&
    (y as number) >= 0 &&
    (x as number) + (w as number) <= width + 0.5 &&
    (y as number) + (h as number) <= height + 0.5
  );
};
const isText = (value: unknown, most: number) =>
  typeof value === "string" && [...value].length <= most;

/**
 * A pie's data as the worker handed it, when it is what a pie's is: within the picture, no more
 * slices than a pie has, every word a bounded string and every number finite. Else nothing.
 */
export function checkedPie(value: unknown, width: number, height: number): PieData | null {
  if (typeof value !== "object" || value === null) return null;
  const pie = value as Record<string, unknown>;
  const finite = (each: unknown) => typeof each === "number" && Number.isFinite(each);
  if (!finite(pie.cx) || !finite(pie.cy) || !finite(pie.r)) return null;
  if (pie.title !== null && !isText(pie.title, 10_000)) return null;
  if (!Array.isArray(pie.slices) || pie.slices.length < 1 || pie.slices.length > MAX_MERMAID_SLICES)
    return null;
  // A label's characters, each one that turns the direction written as its code (`⟨U+202E⟩`).
  const most = MAX_MERMAID_LABEL_CHARS * 10;
  for (const slice of pie.slices as unknown[]) {
    if (typeof slice !== "object" || slice === null) return null;
    const { label, value: amount, share, start, end, entry } = slice as Record<string, unknown>;
    if (!isText(label, most) || !isText(amount, 32) || !isText(share, 8)) return null;
    if (!finite(start) || !finite(end) || (start as number) < 0 || (end as number) > 7) return null;
    if (!isBox(entry, width, height)) return null;
  }
  return pie as unknown as PieData;
}

/** A slice's outline on the picture, as a path in its own numbers. */
function outline(pie: PieData, at: number): string {
  const { cx, cy, r } = pie;
  const { start, end } = pie.slices[at]!;
  const point = (angle: number) => `${cx + r * Math.sin(angle)} ${cy - r * Math.cos(angle)}`;
  if (end - start >= 2 * Math.PI - 1e-6)
    return `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0 Z`;
  const large = end - start > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${point(start)} A ${r} ${r} 0 ${large} 1 ${point(end)} Z`;
}

/**
 * What a pie's picture needs to be read by keyboard: what its button takes, the outline drawn
 * over the picture, and the words said and the table beside it. Nothing for any other picture.
 */
export function usePieInspect(
  pie: PieData | null,
  width: number,
  height: number,
): {
  button: {
    onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
    onBlur?: () => void;
    "aria-describedby"?: string;
  };
  mark: ReactNode;
  values: ReactNode;
} {
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  if (!pie) return { button: {}, mark: null, values: null };
  const count = pie.slices.length;
  const shown = at !== null && at < count ? at : null;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = inspectKey(event.key, shown, count);
    // Escape lets go of the slice being read; with none, it goes on as it would.
    if (event.key === "Escape") {
      if (next !== "clear") return;
      event.preventDefault();
      event.stopPropagation();
      setAt(null);
      return;
    }
    if (next === null || next === "clear") return;
    event.preventDefault();
    setAt(next);
  };
  const slice = shown === null ? null : pie.slices[shown]!;
  return {
    button: {
      onKeyDown,
      onBlur: () => setAt(null),
      "aria-describedby": `${id}-keys ${id}-table`,
    },
    mark: slice && (
      <svg
        className="md-pie-mark"
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        data-testid="pie-mark"
      >
        {slice.end > slice.start && <path d={outline(pie, shown!)} />}
        <rect
          x={slice.entry.x - 4}
          y={slice.entry.y - 2}
          width={slice.entry.w + 8}
          height={slice.entry.h + 4}
          rx={4}
        />
      </svg>
    ),
    values: (
      <>
        <span className="visually-hidden" id={`${id}-keys`}>
          {MERMAID_WORDS.pieKeys}
        </span>
        <span className="visually-hidden" role="status" aria-live="polite">
          {slice
            ? MERMAID_WORDS.pieSlice(shown!, count, slice.label, slice.value, slice.share)
            : ""}
        </span>
        <table className="visually-hidden" id={`${id}-table`}>
          {pie.title !== null && <caption>{pie.title}</caption>}
          <thead>
            <tr>
              <th scope="col">{MERMAID_WORDS.pieTable.label}</th>
              <th scope="col">{MERMAID_WORDS.pieTable.value}</th>
              <th scope="col">{MERMAID_WORDS.pieTable.share}</th>
            </tr>
          </thead>
          <tbody>
            {pie.slices.map((each, index) => (
              <tr key={index}>
                <th scope="row">{each.label}</th>
                <td>{each.value}</td>
                <td>{each.share}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    ),
  };
}
