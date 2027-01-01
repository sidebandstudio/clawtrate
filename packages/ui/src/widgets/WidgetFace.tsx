import {
  type ShownBlock,
  type ShownWidget,
  type WidgetSize,
  type WidgetTime,
  CLOCK_HOURS,
  WIDGET_COLORS,
  widgetPart,
} from "@clawtrate/core";
import type { CSSProperties, ReactNode } from "react";
import { WIDGET_ICON_PATHS } from "./icons.ts";
import "./widget.css";

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const daysAway = (at: number, now: number) => Math.round((midnight(at) - midnight(now)) / DAY_MS);

/** A line too long for its place is drawn smaller, down to half, as the iPhone does. */
function shrink(line: HTMLElement | null): void {
  if (!line) return;
  line.style.fontSize = "";
  const part = line.clientWidth / line.scrollWidth;
  if (part < 1)
    line.style.fontSize = `${parseFloat(getComputedStyle(line).fontSize) * Math.max(0.5, part)}px`;
}

/** The words iOS gives the same time (`time` in apps/mobile/config/widgets/WidgetBlocks.swift). */
export function widgetTime(at: number, show: WidgetTime, now: number): string {
  if (Number.isNaN(new Date(at).getTime())) return "–";
  const days = daysAway(at, now);
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", options).format(at).replaceAll("\u202f", " ");
  switch (show) {
    case "left":
    case "ago": {
      const minutes = Math.trunc((at - now) / 60_000);
      const relative = new Intl.RelativeTimeFormat("en-US");
      if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
      if (Math.abs(minutes) < 24 * 60) return relative.format(Math.trunc(minutes / 60), "hour");
      return relative.format(Math.trunc(minutes / (24 * 60)), "day");
    }
    case "timer": {
      const seconds = Math.abs(Math.trunc((at - now) / 1000));
      const two = (value: number) => String(value).padStart(2, "0");
      const hours = Math.floor(seconds / 3600);
      const rest = `${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
      return hours > 0 ? `${hours}:${rest}` : rest.replace(/^0/, "");
    }
    case "days":
      return String(Math.max(0, days));
    case "clock":
      return format({ hour: "numeric", minute: "2-digit", ...CLOCK_HOURS });
    case "weekday":
      return format({ weekday: "short" });
    case "day":
      if (days === 0) return "Today";
      if (days === 1) return "Tomorrow";
      return format({ weekday: "short", month: "short", day: "numeric" });
  }
}

/** Whether it takes a share of a row, as `fills` says in WidgetBlocks.swift. */
function fills(block: ShownBlock): boolean {
  switch (block.type) {
    case "column":
    case "grid":
    case "chart":
      return true;
    case "row":
      return block.items.some(fills);
    case "meter":
      return block.shape === "bar";
    default:
      return false;
  }
}

const reaches = (block: ShownBlock): boolean =>
  block.type === "column" && block.items.some((item) => item.type === "space" || reaches(item));

const tall = (block: ShownBlock) => block.type === "column" && block.items.length > 1;

/** Whether it takes all the height it can get. */
const isList = (block: ShownBlock) => block.type === "column" && block.list === true;
const grows = (block: ShownBlock): boolean =>
  block.type === "chart" ||
  block.type === "space" ||
  (block.type === "meter" && block.shape === "ring") ||
  // A card fits its list: grown past it, the card would have an empty end.
  (block.type === "column" &&
    (isList(block) || block.items.some((item) => grows(item) && !(block.card && isList(item))))) ||
  (block.type === "row" && block.items.some((item) => item.type !== "space" && grows(item)));

function Chart({ block }: { block: Extract<ShownBlock, { type: "chart" }> }) {
  // Older saved charts can overflow when subtracting opposite extremes.
  const extent = Math.max(...block.points.map(({ value }) => Math.abs(value)));
  const scale = extent > Number.MAX_SAFE_INTEGER ? extent : 1;
  const values = block.points.map(({ value }) => value / scale);
  const high = Math.max(...values, 0.001);
  if (block.kind === "dots") {
    const rows = values.length > 14 ? 7 : 1;
    return (
      <div className="widget-dots" style={{ gridTemplateRows: `repeat(${rows}, 1fr)` }}>
        {values.map((value, index) => (
          <i
            key={index}
            data-none={value <= 0 || undefined}
            style={{ opacity: value > 0 ? 0.3 + (0.7 * value) / high : 1 }}
          />
        ))}
      </div>
    );
  }
  if (block.kind === "bars")
    return (
      <div className="widget-bars">
        {values.map((value, index) => (
          <i key={index} style={{ height: `${(Math.max(0, value) / high) * 100}%` }} />
        ))}
      </div>
    );
  const low = Math.min(...values);
  const room = Math.max((high - low) * 0.15, 0.001);
  const x = (index: number) => (index / Math.max(1, values.length - 1)) * 100;
  const y = (value: number) => (1 - (value - low + room) / (high - low + 2 * room)) * 100;
  const line = values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  return (
    <div className="widget-line">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points={`0,100 ${line} 100,100`} />
        <polyline points={line} />
      </svg>
      {values.length > 0 && <i style={{ top: `${y(values.at(-1)!)}%` }} />}
    </div>
  );
}

function Block({ block, now }: { block: ShownBlock; now: number }): ReactNode {
  switch (block.type) {
    case "column":
    case "row":
      return (
        <div
          className={`widget-${block.type}`}
          data-gap={block.gap}
          data-align={block.type === "row" && block.items.some(reaches) ? "start" : block.align}
          data-card={block.card}
          data-list={block.list}
          data-leads={block.type === "column" ? block.leads : undefined}
          data-fills={fills(block) || undefined}
          data-grows={grows(block) || undefined}
          style={
            block.type === "column" && block.list
              ? { maxHeight: block.items.reduce((sum, item) => sum + (tall(item) ? 65 : 37), 0) }
              : undefined
          }
        >
          {block.items.map((item, index) =>
            block.type === "column" && block.leads && item.type === "row" ? (
              <div key={index} className="widget-led">
                <Block block={item.items[0]!} now={now} />
                <Block block={{ ...item, items: item.items.slice(1) }} now={now} />
              </div>
            ) : (
              <Block key={index} block={item} now={now} />
            ),
          )}
        </div>
      );
    case "grid":
      return (
        <div
          className="widget-grid"
          data-gap={block.gap}
          data-fills
          style={{ gridTemplateColumns: `repeat(${block.columns}, 1fr)` }}
        >
          {block.items.map((item, index) => (
            <Block key={index} block={item} now={now} />
          ))}
        </div>
      );
    case "space":
      return <span className="widget-space" />;
    case "line":
      return <hr className="widget-rule" />;
    case "text":
      return (
        <span
          ref={block.lines === 1 ? shrink : undefined}
          className="widget-text"
          data-style={block.style}
          data-tone={block.tone}
          data-line={block.lines === 1 || undefined}
          style={{ WebkitLineClamp: block.lines }}
        >
          {block.text}
        </span>
      );
    case "time":
      return (
        <time
          ref={shrink}
          className="widget-text"
          data-line
          data-style={block.style}
          data-tone={block.tone}
          data-show={block.show}
          dateTime={new Date(block.at).toJSON() ?? undefined}
        >
          {widgetTime(block.at, block.show, now)}
        </time>
      );
    case "icon":
      return (
        <span className="widget-icon" data-tone={block.tone} data-large={block.large}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={WIDGET_ICON_PATHS[block.icon]} />
          </svg>
        </span>
      );
    case "button":
      return (
        <span className="widget-button" title={`Writes “${block.say}” in the chat`}>
          {block.icon && (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={WIDGET_ICON_PATHS[block.icon]} />
            </svg>
          )}
          <span>{block.text}</span>
        </span>
      );
    case "meter": {
      const part = widgetPart(block, now);
      const percent = `${Math.round(part * 100)}%`;
      if (block.shape === "ring")
        return (
          <span
            className="widget-ring"
            data-tone={block.tone}
            role="img"
            aria-label={block.text ? `${block.text}, ${percent}` : percent}
          >
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="46" />
              <circle cx="50" cy="50" r="46" pathLength={1} strokeDasharray={`${part} 1`} />
            </svg>
            <span ref={shrink}>{block.text}</span>
          </span>
        );
      const steps = block.steps ?? 1;
      return (
        <span
          className="widget-meter"
          data-fills
          data-tone={block.tone}
          role="img"
          aria-label={percent}
        >
          {Array.from({ length: steps }, (_, step) => (
            <i key={step}>
              <b style={{ width: `${Math.min(1, Math.max(0, part * steps - step)) * 100}%` }} />
            </i>
          ))}
        </span>
      );
    }
    case "chart": {
      const last = block.points.at(-1);
      return (
        <div
          className="widget-chart"
          data-fills
          data-tone={block.tone}
          role="img"
          aria-label={last ? `${last.label} ${last.value.toLocaleString("en-US")}`.trim() : ""}
        >
          <Chart block={block} />
          {block.ends && block.points.length > 1 && (
            <span className="widget-ends">
              <span>{block.points[0]!.label}</span>
              <span>{last!.label}</span>
            </span>
          )}
        </div>
      );
    }
  }
}

/** One size of a widget as the iPhone draws it, in the iPhone's own points. */
export function WidgetFace({
  widget,
  size,
  now,
}: {
  widget: ShownWidget;
  size: WidgetSize;
  now: number;
}) {
  const moment = widget.moments.findLast(({ at }) => at <= now) ?? widget.moments[0];
  const block = moment?.sizes[size];
  if (!block) return null;
  return (
    <div
      className="widget"
      data-size={size}
      data-fill={widget.fill}
      style={
        {
          "--widget-light": WIDGET_COLORS[widget.tint].light,
          "--widget-dark": WIDGET_COLORS[widget.tint].dark,
        } as CSSProperties
      }
      role="group"
      aria-label={`${widget.name}, ${size}`}
    >
      <Block block={block} now={now} />
      {widget.staleAt !== undefined && now >= widget.staleAt && (
        <span className="widget-text" data-style="note" data-tone="quiet">
          From {widgetTime(widget.asOf, "ago", now)}
        </span>
      )}
    </div>
  );
}
