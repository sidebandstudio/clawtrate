import {
  gatewayStamp,
  isTerminal,
  WIDGET_SIZES,
  type GatewayStamp,
  type Run,
  type ShownWidget,
  type WidgetSummary,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { watchShown } from "../appearance/on-screen.ts";
import { useClawtrateSelector } from "../bridge.tsx";
import { useCardEnv, useMinuteClock } from "../cards/context.tsx";
import { WidgetFace } from "./WidgetFace.tsx";
import "./card.css";

export function widgetsByRun(runs: Run[]): Map<string, string[]> {
  const placed = new Set<string>();
  const byRun = new Map<string, string[]>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!;
    if (!isTerminal(run.state)) continue;
    for (const { engineTool, engineTitle, status } of run.steps) {
      if (engineTool !== "make_widget" && engineTool !== "update_widget") continue;
      if (status !== "done" || !engineTitle || placed.has(engineTitle)) continue;
      placed.add(engineTitle);
      byRun.set(run.id, [...(byRun.get(run.id) ?? []), engineTitle]);
    }
  }
  return byRun;
}

const labels = {
  small: "Small",
  medium: "Medium",
  large: "Large",
  circular: "Lock Screen",
  rectangular: "Lock Screen",
  inline: "Lock Screen",
};

function Sizes({ widget }: { widget: ShownWidget }) {
  const minute = useMinuteClock();
  const [second, setSecond] = useState(0);
  const row = useRef<HTMLDivElement>(null);
  const now = Math.max(minute, second);
  const moment = widget.moments.findLast(({ at }) => at <= now) ?? widget.moments[0]!;
  useEffect(() => {
    const element = row.current!;
    if (!element.querySelector('[data-show="timer"]')) return;
    let timer: ReturnType<typeof setInterval>;
    const tick = () => setSecond(Date.now());
    const stop = watchShown(element, (shown) => {
      clearInterval(timer);
      if (shown) {
        tick();
        timer = setInterval(tick, 1000);
      }
    });
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [moment]);
  return (
    <div className="widget-sizes" ref={row}>
      {WIDGET_SIZES.map(
        (size) =>
          moment.sizes[size] && (
            <figure key={size}>
              <figcaption className="app-card-note">{labels[size]}</figcaption>
              <WidgetFace widget={widget} size={size} now={now} />
            </figure>
          ),
      )}
    </div>
  );
}

export function WidgetCard({ name, readOnly }: { name: string; readOnly: boolean }) {
  const { bot } = useCardEnv();
  const widgets = useClawtrateSelector((state) => state.widgets);
  // shortcut: two widgets of one bot with the same name show the newer until steps carry ids.
  let found: WidgetSummary | undefined;
  for (const each of widgets ?? []) {
    if (each.botId !== bot?.id || each.widget.name !== name) continue;
    if (!found || each.madeAt >= found.madeAt) found = each;
  }
  return found && <Preview key={found.id} entry={found} readOnly={readOnly} />;
}

function Preview({ entry, readOnly }: { entry: WidgetSummary; readOnly: boolean }) {
  const { connected, connection, invoke } = useCardEnv();
  const mayRemove = !readOnly && connected && connection.canManage && connection.widgets;
  const [asking, setAsking] = useState<GatewayStamp | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const { name } = entry.widget;
  async function remove(stamp: GatewayStamp) {
    setBusy(true);
    try {
      await invoke({ type: "removeWidget", widgetId: entry.id, stamp });
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
      setAsking(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="app-card widget-card" aria-label={`Widget: ${name}`}>
      <div className="app-card-head">
        <div className="widget-heading">
          <div className="app-card-name">{asking && mayRemove ? `Remove ${name}?` : name}</div>
          <div className="app-card-note" role={refused ? "alert" : undefined}>
            {refused ??
              (asking && mayRemove
                ? "It will no longer be available on your iPhone."
                : `On your iPhone, add a Clawtrate widget and pick ${name}`)}
          </div>
        </div>
        {mayRemove &&
          (asking ? (
            <>
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                onClick={() => setAsking(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button"
                data-size="sm"
                data-variant="danger"
                disabled={busy}
                onClick={() => remove(asking)}
              >
                Remove
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                setRefused(null);
                setAsking(gatewayStamp(connection));
              }}
            >
              Remove
            </button>
          ))}
      </div>
      <Sizes widget={entry.widget} />
    </section>
  );
}
