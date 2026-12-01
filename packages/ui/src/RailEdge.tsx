import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  RAIL_PICTURES,
  RAIL_WIDEST,
  railWidthAfterKey,
  railWidthAt,
  railWidthShown,
  railWidthWords,
} from "./rail-width.ts";
import {
  PANEL_DEFAULT,
  panelWidthAfterKey,
  panelWidthShown,
  panelWidthWords,
} from "./panel-width.ts";

/**
 * An edge a person drags to size a column of the shell (#792, #1370): a separator dragged, or
 * moved with the arrow keys, Home and End, between its ends. A double-click, or Enter, goes back to
 * the default. While it is dragged the width is written to a variable on the shell at most once a
 * frame, without a render, and the shell is marked as resizing (no text is selected, and an
 * overlay keeps a framed page from taking the pointer); the shell renders again when the drag ends.
 */
export function DragEdge({
  side,
  variable,
  width,
  min,
  max,
  words,
  widthAt,
  afterKey,
  kept,
  shellRef,
  controls,
  label,
  className,
  testId,
  crosses,
  onLive,
  onChange,
}: {
  /** Which side of its column the edge is on: dragging away from the column widens it. */
  side: "end" | "start";
  /** The shell's variable it writes while dragged. */
  variable: string;
  /** The width shown now. */
  width: number;
  min: number;
  max: number;
  /** What a screen reader hears for a width. */
  words: (width: number) => string;
  /** The width the drag reaches for a width asked for. */
  widthAt: (asked: number) => number;
  /** The width a key moves to, or null for a key the edge doesn't take. */
  afterKey: (width: number, key: string, shift: boolean) => number | null;
  /** Whether the width is this device's, set on the shell, rather than the stylesheet's default. */
  kept: boolean;
  shellRef: RefObject<HTMLElement | null>;
  /** The id of the column it sizes. */
  controls: string;
  label: string;
  className: string;
  testId: string;
  /** Whether a step of the drag crosses a width the shell must render for (the rail of pictures). */
  crosses?: (next: number, before: number) => boolean;
  /** During a drag, a width crossed into; null when the drag ends without a width to keep. */
  onLive?: (width: number | null) => void;
  /** A width to keep, or null for the default. */
  onChange: (width: number | null) => void;
}) {
  const edgeRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; from: number; now: number } | null>(null);
  const frame = useRef(0);

  const show = (next: number) => {
    const shell = shellRef.current;
    const edge = edgeRef.current;
    if (!shell || !edge) return;
    shell.style.setProperty(variable, `${next}px`);
    edge.setAttribute("aria-valuenow", String(next));
    edge.setAttribute("aria-valuetext", words(next));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // No text selection starts, and the edge keeps the pointer wherever it goes.
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, from: width, now: width };
    shellRef.current?.setAttribute("data-resizing", "true");
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const moved = event.clientX - current.x;
    const next = widthAt(current.from + (side === "end" ? moved : -moved));
    if (next === current.now) return;
    const crossed = crosses?.(next, current.now) ?? false;
    current.now = next;
    if (crossed) onLive?.(next);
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
    // Where it was let go, even if the last frame hadn't been drawn.
    show(current.now);
    if (current.now !== current.from) return onChange(current.now);
    // Back where it began: nothing is kept, and the default stays the stylesheet's.
    onLive?.(null);
    if (!kept) shellRef.current?.style.removeProperty(variable);
  };

  // Taken away mid-drag (the pane closed with the keyboard): nothing is kept, and the shell has
  // the width it had before the drag again, the kept one or the stylesheet's.
  const before = useRef({ width, kept });
  useLayoutEffect(() => {
    before.current = { width, kept };
  });
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      const current = drag.current;
      if (!current) return;
      drag.current = null;
      const shell = shellRef.current;
      shell?.removeAttribute("data-resizing");
      if (before.current.kept) shell?.style.setProperty(variable, `${current.from}px`);
      else shell?.style.removeProperty(variable);
      onLive?.(null);
    },
    [shellRef, onLive, variable],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onChange(null);
      return;
    }
    const next = afterKey(width, event.key, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    const shown = widthAt(next);
    if (shown !== width) onChange(shown);
  };

  return (
    <div
      ref={edgeRef}
      className={className}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={words(width)}
      title="Drag to resize. Double-click for the default width."
      data-testid={testId}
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

/**
 * The sidebar's edge (#792): between the rail of pictures and the widest width. The shell renders
 * again during a drag only where the rail of pictures begins or ends.
 */
export function RailEdge({
  width,
  kept,
  windowWidth,
  shellRef,
  controls,
  onLive,
  onChange,
}: {
  width: number;
  kept: boolean;
  windowWidth: number | null;
  shellRef: RefObject<HTMLElement | null>;
  controls: string;
  onLive: (width: number | null) => void;
  onChange: (width: number | null) => void;
}) {
  return (
    <DragEdge
      side="end"
      variable="--rail"
      width={width}
      min={RAIL_PICTURES}
      max={railWidthShown(RAIL_WIDEST, windowWidth)}
      words={railWidthWords}
      widthAt={(asked) => railWidthShown(railWidthAt(asked), windowWidth)}
      afterKey={railWidthAfterKey}
      kept={kept}
      shellRef={shellRef}
      controls={controls}
      label="Sidebar width"
      className="rail-edge"
      testId="rail-edge"
      crosses={(next, before) => (next === RAIL_PICTURES) !== (before === RAIL_PICTURES)}
      onLive={onLive}
      onChange={onChange}
    />
  );
}

/**
 * The Work pane's edge (#1370), on its conversation side: from its default up to where the
 * conversation keeps its own minimum.
 */
export function PanelEdge({
  width,
  kept,
  mainWidth,
  docked,
  shellRef,
  controls,
  onChange,
}: {
  width: number;
  kept: boolean;
  mainWidth: number | null;
  docked: boolean;
  shellRef: RefObject<HTMLElement | null>;
  controls: string;
  onChange: (width: number | null) => void;
}) {
  const widest = panelWidthShown(Number.MAX_SAFE_INTEGER, mainWidth, docked);
  return (
    <DragEdge
      side="start"
      variable="--panel-width"
      width={width}
      min={PANEL_DEFAULT}
      max={widest}
      words={panelWidthWords}
      widthAt={(asked) => panelWidthShown(asked, mainWidth, docked)}
      afterKey={(now, key, shift) => panelWidthAfterKey(now, key, shift, widest)}
      kept={kept}
      shellRef={shellRef}
      controls={controls}
      label="Work pane width"
      className="panel-edge"
      testId="panel-edge"
      onChange={onChange}
    />
  );
}
