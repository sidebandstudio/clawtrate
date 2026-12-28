import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { haptic } from "./haptics.ts";
import { useElementWidth } from "./layout.ts";
import { stillMotion, type RailFold } from "./rail-fold.ts";
import {
  RAIL_NARROWEST,
  RAIL_PICTURES,
  RAIL_WIDEST,
  railDragStep,
  railLetGo,
  railLetGoFlips,
  railWidthAfterKey,
  railWidthAt,
  railWidthDragged,
  railWidthShown,
  railWidthWords,
} from "./rail-width.ts";
import {
  PANEL_DEFAULT,
  paneWidthNow,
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
 * A move the drag holds (the rail's fold): the pointer puts it where it is, and letting go plays it
 * on. Each step returns the width the shell lays out.
 */
export type HeldMove = {
  /** Work would cover the sidebar at this width, ending the drag. */
  undocks: (width: number) => boolean;
  /** At a press: a move under way is held where it is drawn; that width, or null for none. */
  grab: () => number | null;
  /** A step of the drag to the width asked, with the width laid out now. */
  follow: (asked: number, laid: number) => number;
  /** Let go at the width asked: the width that is kept. */
  settle: (asked: number, laid: number) => number;
  /** The drag ended keeping nothing: a move held ends at once. */
  drop: () => void;
  /** Whether the pointer moved between these widths is felt as a step. */
  felt: (asked: number, before: number) => boolean;
};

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
  held,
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
  /** A move the drag holds instead of laying out each width it asks for. */
  held?: HeldMove;
  /** During a drag, a width crossed into; null when the drag ends without a width to keep. */
  onLive?: (width: number | null) => void;
  /** A width to keep, or null for the default. */
  onChange: (width: number | null) => void;
}) {
  const edgeRef = useRef<HTMLDivElement>(null);
  // `at` and `asked`: the widths the pointer was pressed at and is at; `from` and `now`: the widths
  // laid out then and now.
  const drag = useRef<{
    pointer: number;
    x: number;
    at: number;
    asked: number;
    from: number;
    now: number;
  } | null>(null);
  const frame = useRef(0);
  const heldRef = useRef(held);
  // The width React has now: letting go of a move held can render a width before the drag ends.
  const widthRef = useRef(width);
  const maxRef = useRef(max);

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
    if (event.button !== 0 || drag.current) return;
    // No text selection starts, and the edge keeps the pointer wherever it goes.
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    // A move under way is picked up where it is drawn.
    const at = held?.grab() ?? width;
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      at,
      asked: at,
      from: width,
      now: width,
    };
    shellRef.current?.setAttribute("data-resizing", "true");
  };

  // A trackpad can send several moves before the next paint. Seeking the fold (and
  // especially crossing its ends) belongs in the same frame as the width write.
  const follow = (): boolean => {
    const current = drag.current;
    if (!current) return false;
    const move = heldRef.current;
    const next = move ? move.follow(current.asked, current.now) : widthAt(current.asked);
    if (move?.undocks(next)) return false;
    if (next === current.now) return true;
    const crossed = crosses?.(next, current.now) ?? false;
    current.now = next;
    // Across the line into or out of the rail of pictures: a fold, felt as one.
    if (crossed) {
      if (!move) haptic("align");
      onLive?.(next);
    }
    show(next);
    return true;
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const moved = event.clientX - current.x;
    const asked = current.at + (side === "end" ? moved : -moved);
    if (asked === current.asked) return;
    // A move held is felt where letting go would change what it does.
    if (held?.felt(asked, current.asked)) haptic("align");
    current.asked = asked;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (!follow()) cancel();
    });
  };

  /** The drag ends at the width it reached, or with `keep` false where it began. */
  const stop = (keep: boolean) => {
    const current = drag.current;
    if (!current) return null;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      // A release between frames still lands at the last pointer position.
      if (keep) keep = follow();
    }
    drag.current = null;
    const move = heldRef.current;
    // Letting go during a fold can land on a wider sidebar than the one drawn.
    if (move?.undocks(widthAt(current.asked))) keep = false;
    // A move held is let go where the pointer last was.
    if (move && keep) current.now = move.settle(current.asked, current.now);
    else if (move && !keep) {
      move.drop();
      // Put back across the line it crossed: felt too.
      if (move.felt(current.at, current.asked)) haptic("align");
    }
    shellRef.current?.removeAttribute("data-resizing");
    // A frame of the drag may have written a width React never rendered, and the window may have
    // changed the width shown since the drag began, so the edge says again the width React has
    // now (#1410). A render of a width kept writes over it.
    const edge = edgeRef.current;
    edge?.setAttribute("aria-valuenow", String(widthRef.current));
    edge?.setAttribute("aria-valuetext", words(widthRef.current));
    // The width it was let go at becomes the shell's own; the live override goes either way.
    if (keep && current.now !== current.from) onChange(current.now);
    else {
      // Put back across the line it crossed: the fold undone is felt too.
      if (!move && crosses?.(current.from, current.now)) haptic("align");
      onLive?.(null);
    }
    shellRef.current?.style.removeProperty(variable);
    return current;
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    if (event.type === "pointerup") onPointerMove(event);
    stop(true);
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

  useLayoutEffect(() => {
    heldRef.current = held;
    const resized = maxRef.current !== max || widthRef.current !== width;
    widthRef.current = width;
    maxRef.current = max;
    const current = drag.current;
    if (!current || !held) return;
    if (held.undocks(current.now)) return cancel();
    // The window can change under a still pointer. Keep the width it asked for so a
    // wider window gives it back. A fold below the narrowest width has its own layout.
    if (!resized || current.now < RAIL_NARROWEST || current.asked < RAIL_NARROWEST) return;
    current.now = widthAt(current.asked);
    show(current.now);
  });

  // Taken away mid-drag (the pane closed with the keyboard, or turned into a drawer): nothing is
  // kept, and only the live override goes, so the shell is at whatever width it has now.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      if (!drag.current) return;
      drag.current = null;
      heldRef.current?.drop();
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
  const endDrag = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    endDrag.current = () => stop(true);
  });
  useEffect(() => {
    const away = () => {
      const current = drag.current;
      if (!current) return;
      endDrag.current();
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
 * again during a drag only where the rail of pictures begins or ends. Dragged under the narrowest
 * width with names, the edge holds the fold the key and the fold button play, drawn under the
 * pointer, and letting go plays the rest of it, to the rail or back to that width; out of the rail
 * the unfold, the same way. Under reduced motion the drag goes from one to the other at once,
 * halfway between them, as the key folds at once. Either way the pointer crossing that halfway line,
 * where letting go turns from one to the other, is felt as a step.
 */
export function RailEdge({
  width,
  windowWidth,
  undocks,
  shellRef,
  controls,
  fold,
  onLive,
  onChange,
}: {
  width: number;
  windowWidth: number | null;
  undocks: (width: number) => boolean;
  shellRef: RefObject<HTMLElement | null>;
  controls: string;
  fold: RailFold;
  onLive: (width: number | null) => void;
  onChange: (width: number | null) => void;
}) {
  const widest = railWidthShown(RAIL_WIDEST, windowWidth);
  const edgeAt = (asked: number) => Math.min(widest, railWidthDragged(asked));
  // Match railLetGo: round the edge before deciding which side of the fold it lands on.
  const widthAt = (asked: number) => railWidthAt(edgeAt(asked));
  // The width laid out, written at once (not on the next frame) and rendered at once, so a fold
  // begun or turned round is drawn from where it was in the frame the width changes.
  const lay = (next: number) => {
    shellRef.current?.style.setProperty(EDGE_WIDTHS.rail.live, `${next}px`);
    flushSync(() => onLive(next));
  };
  const begin = (toward: number, held: boolean) => {
    fold.prepare(held, toward === RAIL_PICTURES);
    lay(toward);
  };
  const held: HeldMove = {
    undocks,
    grab: () => (stillMotion() ? null : fold.grab()),
    follow: (asked, laid) => {
      if (stillMotion()) {
        const next = widthAt(asked);
        // Motion turned off mid-hold: the move ends, and the width is the pointer's at once.
        if (fold.underWay()) {
          fold.drop();
          if ((next === RAIL_PICTURES) !== (laid === RAIL_PICTURES)) lay(next);
        }
        return next;
      }
      const edge = edgeAt(asked);
      const move = fold.underWay();
      const step = railDragStep(edge, move, laid);
      if (step.kind === "lay") {
        if (move) {
          fold.drop();
          if ((step.width === RAIL_PICTURES) !== (laid === RAIL_PICTURES)) lay(step.width);
        }
        return step.width;
      }
      if (step.kind === "begin") {
        // Turned round from where it began, or begun from where it is drawn.
        if (move) fold.seek(move.from);
        begin(step.toward, true);
      }
      fold.seek(edge);
      return step.kind === "begin" ? step.toward : laid;
    },
    settle: (asked, laid) => {
      const still = stillMotion();
      const out = railLetGo(edgeAt(asked), fold.underWay(), laid, still);
      if (still) fold.drop();
      if (out.then === "release") fold.release();
      else if (out.then === "turn") begin(out.width, false);
      else if (out.then === "lay") lay(out.width);
      return out.width;
    },
    drop: () => fold.drop(),
    felt: (asked, before) => railLetGoFlips(edgeAt(asked), edgeAt(before)),
  };
  return (
    <DragEdge
      side="end"
      variable={EDGE_WIDTHS.rail.live}
      width={width}
      min={RAIL_PICTURES}
      max={railWidthShown(RAIL_WIDEST, windowWidth)}
      words={railWidthWords}
      widthAt={widthAt}
      afterKey={railWidthAfterKey}
      shellRef={shellRef}
      controls={controls}
      label="Sidebar width"
      className="rail-edge"
      testId="rail-edge"
      crosses={(next, before) => (next === RAIL_PICTURES) !== (before === RAIL_PICTURES)}
      held={held}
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
  mainRef,
  reading,
  kept,
  shellRef,
  controls,
  label = "Work pane width",
  onChange,
}: {
  mainRef: RefObject<HTMLElement | null>;
  reading: boolean;
  kept: { panel: number | null; reading: number | null };
  shellRef: RefObject<HTMLElement | null>;
  controls: string;
  label?: string;
  onChange: (width: number | null) => void;
}) {
  const mainWidth = useElementWidth(mainRef);
  if (mainWidth === null) return null;
  const width = paneWidthNow(reading, kept, mainWidth);
  const widest = panelWidthShown(Number.MAX_SAFE_INTEGER, mainWidth, true);
  return (
    <DragEdge
      side="start"
      variable={EDGE_WIDTHS.panel.live}
      width={width}
      min={PANEL_DEFAULT}
      max={widest}
      words={panelWidthWords}
      widthAt={(asked) => panelWidthShown(asked, mainWidth, true)}
      afterKey={(now, key, shift) => panelWidthAfterKey(now, key, shift, widest)}
      shellRef={shellRef}
      controls={controls}
      label={label}
      className="panel-edge"
      testId="panel-edge"
      onChange={onChange}
    />
  );
}
