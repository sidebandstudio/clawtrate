import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { PANEL_DEFAULT, panelWidthAfterKey, panelWidthShown } from "./panel-width.ts";

/**
 * The Work pane's inner edge (#1370), built as the sidebar's is (`RailEdge`): a separator a
 * person drags, or moves with the arrow keys, Home and End, between the default width and the
 * widest the window allows. A double-click, or Enter, goes back to the default. While it is
 * dragged the width is written to the shell's `--panel-width` at most once a frame, without a
 * render; the shell renders again when the drag ends.
 */
export function PanelEdge({
  width,
  mainWidth,
  docked,
  shellRef,
  controls,
  onChange,
}: {
  /** The width shown now. */
  width: number;
  mainWidth: number | null;
  docked: boolean;
  shellRef: RefObject<HTMLElement | null>;
  /** The id of the pane it sizes. */
  controls: string;
  /** A width to keep, or null for the default. */
  onChange: (width: number | null) => void;
}) {
  const edgeRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; from: number; now: number } | null>(null);
  const frame = useRef(0);
  const widest = panelWidthShown(Number.MAX_SAFE_INTEGER, mainWidth, docked);

  const show = (next: number) => {
    shellRef.current?.style.setProperty("--panel-width", `${next}px`);
    edgeRef.current?.setAttribute("aria-valuenow", String(next));
    edgeRef.current?.setAttribute("aria-valuetext", `${next} pixels`);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, from: width, now: width };
    shellRef.current?.setAttribute("data-resizing", "true");
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    // The edge is the pane's left side: moving it left widens the pane.
    const next = panelWidthShown(current.from - (event.clientX - current.x), mainWidth, docked);
    if (next === current.now) return;
    current.now = next;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (drag.current) show(drag.current.now);
    });
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    shellRef.current?.removeAttribute("data-resizing");
    show(current.now);
    if (current.now !== current.from) onChange(current.now);
  };

  // Taken away mid-drag (the pane closed, or took the whole window): nothing of the drag stays.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      if (!drag.current) return;
      drag.current = null;
      shellRef.current?.removeAttribute("data-resizing");
    },
    [shellRef],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onChange(null);
      return;
    }
    const next = panelWidthAfterKey(width, event.key, event.shiftKey, widest);
    if (next === null) return;
    event.preventDefault();
    if (next !== width) onChange(next);
  };

  return (
    <div
      ref={edgeRef}
      className="panel-edge"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Work pane width"
      aria-controls={controls}
      aria-valuemin={PANEL_DEFAULT}
      aria-valuemax={widest}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      title="Drag to resize. Double-click for the default width."
      data-testid="panel-edge"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onChange(null)}
      onKeyDown={onKeyDown}
    />
  );
}
