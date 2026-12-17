import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { haptic } from "./haptics.ts";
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
 * The shell's variables for the widths its edges size: the width kept, and while a drag is held,
 * the width under the pointer over it. app.css reads each as `var(<live>, var(<kept>))`.
 */
export const EDGE_WIDTHS = {
  rail: { kept: "--rail", live: "--rail-live" },
  panel: { kept: "--panel-width", live: "--panel-width-live" },
} as const;

/**
 * An edge a person drags to size a column of the shell (#792, #1370): a separator dragged, or
 * moved with the arrow keys, Home and End, between its ends. A double-click, or Enter, goes back to
 * the default, Enter ending a drag in progress first; Escape ends a drag and keeps nothing (#1410).
 * While it is dragged the width is written to a variable on the shell at most once a frame,
 * without a render, and the shell is marked as resizing (no text is selected, and an overlay keeps
 * a framed page from taking the pointer); the shell renders again when the drag ends.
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
  /** The shell's variable it writes while dragged, over the width kept. */
  variable: (typeof EDGE_WIDTHS)[keyof typeof EDGE_WIDTHS]["live"];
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
    // Only the live override is written: the width kept is the shell's own, and stays as it was.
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
    // Across the line into or out of the rail of pictures: a fold, felt as one.
    if (crossed) {
      haptic("align");
      onLive?.(next);
    }
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (drag.current) show(drag.current.now);
    });
  };

  /** The drag ends at the width it reached, or with `keep` false where it began. */
  const stop = (keep: boolean) => {
    const current = drag.current;
    if (!current) return null;
    drag.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    shellRef.current?.removeAttribute("data-resizing");
    // A frame of the drag may have written a width React never rendered, and the window may have
    // changed the width shown since the drag began, so the edge says again the width React has
    // now (#1410). A render of a width kept writes over it.
    const edge = edgeRef.current;
    edge?.setAttribute("aria-valuenow", String(width));
    edge?.setAttribute("aria-valuetext", words(width));
    // The width it was let go at becomes the shell's own; the live override goes either way.
    if (keep && current.now !== current.from) onChange(current.now);
    else {
      // Put back across the line it crossed: the fold undone is felt too.
      if (crosses?.(current.from, current.now)) haptic("align");
      onLive?.(null);
    }
    shellRef.current?.style.removeProperty(variable);
    return current;
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) stop(true);
  };

  // Escape or Enter mid-drag (#1410): the drag ends where it began, and the edge lets go of the
  // pointer, which is the conversation's again before the button is let go.
  const cancel = () => {
    const current = stop(false);
    const edge = edgeRef.current;
    if (current && edge?.hasPointerCapture(current.pointer)) {
      edge.releasePointerCapture(current.pointer);
    }
  };

  // Taken away mid-drag (the pane closed with the keyboard, or turned into a drawer): nothing is
  // kept, and only the live override goes, so the shell is at whatever width it has now.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      if (!drag.current) return;
      drag.current = null;
      const shell = shellRef.current;
      shell?.removeAttribute("data-resizing");
      shell?.style.removeProperty(variable);
      onLive?.(null);
    },
    [shellRef, onLive, variable],
  );

  // The window or tab changed mid-drag (#1464): the button can then be let go where the edge never
  // hears of it. The drag ends where it is, as though let go there, and the edge lets go of the
  // pointer, so the next press goes where it is pressed and ⌘B folds again.
  const endDrag = useRef<(pointerId: number) => void>(() => {});
  useLayoutEffect(() => {
    endDrag.current = (pointerId) => {
      // A frame of the drag may have written a width React never rendered, and a drag back where
      // it began renders nothing, so the edge first says again the width React has. A render of
      // the width the drag ends at writes over it.
      const edge = edgeRef.current;
      edge?.setAttribute("aria-valuenow", String(width));
      edge?.setAttribute("aria-valuetext", words(width));
      // `end` reads only the pointer's id.
      end({ pointerId } as PointerEvent<HTMLDivElement>);
    };
  });
  useEffect(() => {
    const away = () => {
      const current = drag.current;
      if (!current) return;
      endDrag.current(current.pointer);
      const edge = edgeRef.current;
      if (edge?.hasPointerCapture(current.pointer)) edge.releasePointerCapture(current.pointer);
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") away();
    };
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      cancel();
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
  windowWidth,
  shellRef,
  controls,
  onLive,
  onChange,
}: {
  width: number;
  windowWidth: number | null;
  shellRef: RefObject<HTMLElement | null>;
  controls: string;
  onLive: (width: number | null) => void;
  onChange: (width: number | null) => void;
}) {
  return (
    <DragEdge
      side="end"
      variable={EDGE_WIDTHS.rail.live}
      width={width}
      min={RAIL_PICTURES}
      max={railWidthShown(RAIL_WIDEST, windowWidth)}
      words={railWidthWords}
      widthAt={(asked) => railWidthShown(railWidthAt(asked), windowWidth)}
      afterKey={railWidthAfterKey}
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
  mainWidth,
  docked,
  shellRef,
  controls,
  onChange,
}: {
  width: number;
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
      variable={EDGE_WIDTHS.panel.live}
      width={width}
      min={PANEL_DEFAULT}
      max={widest}
      words={panelWidthWords}
      widthAt={(asked) => panelWidthShown(asked, mainWidth, docked)}
      afterKey={(now, key, shift) => panelWidthAfterKey(now, key, shift, widest)}
      shellRef={shellRef}
      controls={controls}
      label="Work pane width"
      className="panel-edge"
      testId="panel-edge"
      onChange={onChange}
    />
  );
}
