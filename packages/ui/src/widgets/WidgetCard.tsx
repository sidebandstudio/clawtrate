import {
  gatewayStamp,
  WIDGET_SIZES,
  type GatewayStamp,
  type ShownWidget,
  type WidgetSummary,
} from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { watchShown } from "../appearance/on-screen.ts";
import { useClawtrateSelector } from "../bridge.tsx";
import { useCardEnv, useMinuteClock } from "../cards/context.tsx";
import { WidgetFace } from "./WidgetFace.tsx";
import "./card.css";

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

export function WidgetCard({ id, readOnly }: { id: string; readOnly: boolean }) {
  const { bot } = useCardEnv();
  const widgets = useClawtrateSelector((state) => state.widgets);
  const found = widgets?.find((each) => each.botId === bot?.id && each.id === id);
  return found && <Preview key={found.id} entry={found} readOnly={readOnly} />;
}

function Preview({ entry, readOnly }: { entry: WidgetSummary; readOnly: boolean }) {
  const { connected, connection, invoke } = useCardEnv();
  const mayRemove = !readOnly && connected && connection.canManage && connection.widgets;
  const [asking, setAsking] = useState<GatewayStamp | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const { name } = entry.widget;
  const first = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useLayoutEffect(() => {
    if (asking || wasAsking.current) first.current?.focus({ preventScroll: true });
    wasAsking.current = !!asking;
  }, [asking]);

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
      <div
        className="app-card-head"
        onKeyDown={(event) => {
          if (!asking || busy || event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setAsking(null);
        }}
      >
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
                ref={first}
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
              ref={first}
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
