// A picture that zooms and pans in its frame (F-117), for the large view and the Work pane's
// picture body: the wheel or a pinch zooms around the pointer, a double click switches between
// fit and actual size, a drag pans a picture larger than its frame, and the keys the view passes
// on (`zoomKey`) do the same from the keyboard. What zooms is a picture by its address, or an
// element of a given size drawn at that size (a deck's slide, as live text). A small group shows the zoom with Fit and Actual
// size, in the tab order. Steps from a key or a button ease over 120 ms, nothing at all under reduced motion; the
// wheel, a pinch and a drag follow the hand. The arithmetic is in zoom.ts.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  atFit,
  clampView,
  fitted,
  toggleActual,
  wheelPixels,
  tallStart,
  wheelScale,
  zoomAt,
  zoomedFrame,
  zoomFrame,
  zoomKey,
  zoomLimits,
  type Point,
  type Size,
  type View,
} from "./zoom.ts";
import { ExpandIcon } from "./icons.tsx";
import "./styles/zoom.css";

type Gesture =
  | { kind: "drag"; from: Point; start: View; moved: boolean }
  | { kind: "pinch"; distance: number; middle: Point; start: View };

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middleOf = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function useZoom({
  url,
  content,
  fillTall = false,
  alt,
  acrossWidth,
  imageRef,
  onLoad,
  onError,
  onBackground,
  onImageMenu,
  onOpen,
  initial = null,
  onView,
}: {
  /** A picture's address, drawn as an `<img>` at its own size. */
  url: string;
  /**
   * Instead of a picture, an element drawn at `size` CSS pixels and zoomed as a picture of that
   * size is: its text stays text.
   */
  content?: { node: ReactNode; size: Size } | undefined;
  /**
   * Open a wide element filling a tall frame's height rather than at fit, when that is much
   * larger (`tallStart`): a slide on a phone opens where its text reads.
   */
  fillTall?: boolean;
  alt: string;
  /** Fitted across the frame's width, the frame as tall as the picture: the Work pane's body. */
  acrossWidth: boolean;
  imageRef?: Ref<HTMLImageElement>;
  onLoad?: () => void;
  onError?: (() => void) | undefined;
  /** A click on the frame beside the picture, not after a drag. */
  onBackground?: () => void;
  onImageMenu?: ((event: MouseEvent) => void) | undefined;
  /**
   * Open the picture larger, from a button in the group: the Work pane's, where a click zooms.
   * It is given the button, for focus to come back to.
   */
  onOpen?: ((from: HTMLElement) => void) | undefined;
  /** The view it opens at, clamped as any other (null is fit): the one it was read at last. */
  initial?: View | null;
  /** Told each view the person chooses (null is fit), to open at it again. */
  onView?: ((chosen: View | null) => void) | undefined;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [loaded, setPicture] = useState<Size | null>(null);
  // An element's size is given; a picture's is known once it has loaded.
  const picture = content ? content.size : loaded;
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  // Null is fit, kept through a resize; any other view is clamped to the frame as it is now.
  const [chosen, setChosen] = useState<View | null>(initial);
  const told = useRef(onView);
  useLayoutEffect(() => {
    told.current = onView;
  });
  useEffect(() => told.current?.(chosen), [chosen]);
  const [eased, setEased] = useState(false);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => setRoom({ width: frame.clientWidth, height: frame.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  // In the Work pane, the height its scroller shows under the zoom group: a picture zoomed past
  // fit takes it, so there is room to read it, not only its short box at fit.
  const [tallest, setTallest] = useState(0);
  useLayoutEffect(() => {
    const scroller = acrossWidth ? frameRef.current?.closest<HTMLElement>(".work-sections") : null;
    if (!scroller) return;
    const measure = () => {
      const style = getComputedStyle(scroller);
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      setTallest(Math.max(0, scroller.clientHeight - padding - CONTROLS_ROOM));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [acrossWidth]);

  const ready = picture !== null && room.width > 0 && (acrossWidth || room.height > 0);
  const fitFrame = ready ? zoomFrame(picture, room, acrossWidth) : null;
  const limits = ready && fitFrame ? zoomLimits(picture, fitFrame, acrossWidth) : null;
  const frame =
    acrossWidth && chosen && picture && fitFrame && limits
      ? zoomedFrame(
          fitFrame,
          picture,
          Math.min(limits.max, Math.max(limits.fit, chosen.scale)),
          tallest,
        )
      : fitFrame;
  // Until the person zooms or pans, a wide element in a tall frame is shown filling its height
  // (`fillTall`), anything else fitted.
  const [moved, setMoved] = useState(false);
  const start =
    picture && frame && limits
      ? ((fillTall && !moved ? tallStart(picture, frame, limits) : null) ??
        fitted(picture, frame, limits))
      : null;
  const view =
    picture && frame && limits
      ? chosen
        ? clampView(chosen, picture, frame, limits)
        : start
      : null;

  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const begin = (view: View | null) => {
    const [a, b] = [...pointers.current.values()];
    if (!view || !a) gesture.current = null;
    else if (b)
      gesture.current = {
        kind: "pinch",
        distance: distance(a, b),
        middle: middleOf(a, b),
        start: view,
      };
    else gesture.current = { kind: "drag", from: a, start: view, moved: false };
  };
  // Zoomed by the wheel, a key or a button while it is held (#1512): the hand goes on from there.
  const rebase = (view: View) => {
    const held = gesture.current;
    if (!held) return;
    begin(view);
    if (gesture.current?.kind === "drag")
      gesture.current.moved = held.kind === "drag" && held.moved;
  };
  const show = (next: View, ease: boolean, byHand = false) => {
    setEased(ease);
    setMoved(true);
    setChosen(limits && atFit(next, limits) ? null : next);
    if (!byHand) rebase(next);
  };
  // The wheel's listener and the gestures read the view as it is drawn now.
  const latest = useRef({ picture, frame, limits, view, show });
  useLayoutEffect(() => {
    latest.current = { picture, frame, limits, view, show };
  });

  const pointIn = (clientX: number, clientY: number): Point => {
    const rect = frameRef.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  // Not React's wheel handler, which is passive: zooming keeps the page from scrolling too. In the
  // pane a plain wheel scrolls it at fit and pans the picture once zoomed in, until an edge stops
  // it; the wheel with Control or Command, a touchpad's pinch included, zooms.
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const { picture, frame, limits, view, show } = latest.current;
      if (!picture || !frame || !limits || !view) return;
      const pinch = event.ctrlKey || event.metaKey;
      if (acrossWidth && !pinch) {
        if (atFit(view, limits)) return;
        const next = clampView(
          {
            ...view,
            x: view.x - wheelPixels(event.deltaX, event.deltaMode),
            y: view.y - wheelPixels(event.deltaY, event.deltaMode),
          },
          picture,
          frame,
          limits,
        );
        if (next.x === view.x && next.y === view.y) return;
        event.preventDefault();
        show(next, false);
        return;
      }
      event.preventDefault();
      const scale = wheelScale(view.scale, event.deltaY, event.deltaMode, pinch);
      show(
        zoomAt(view, scale, pointIn(event.clientX, event.clientY), picture, frame, limits),
        false,
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [acrossWidth]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // An element's text is text: a mouse drag that starts on it selects it, and never pans.
    if (content && event.pointerType === "mouse" && (event.target as Element).closest?.(TEXT))
      return;
    pointers.current.set(event.pointerId, pointIn(event.clientX, event.clientY));
    // A pinch ends in no click: this press is a new one.
    dragged.current = false;
    begin(latest.current.view);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    // Let go outside the frame before it was held: nothing told this frame (#1512).
    if (event.pointerType === "mouse" && (event.buttons & 1) === 0) return onPointerEnd(event);
    pointers.current.set(event.pointerId, pointIn(event.clientX, event.clientY));
    const { picture, frame, limits } = latest.current;
    const now = gesture.current;
    if (!now || !picture || !frame || !limits) return;
    const [a, b] = [...pointers.current.values()];
    // Held only once the hand moves, so a plain click still lands on what it was over.
    const hold = () => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    if (now.kind === "pinch" && a && b) {
      hold();
      const middle = middleOf(a, b);
      const scale = now.start.scale * (distance(a, b) / (now.distance || 1));
      // The point under the fingers' middle at the start follows the middle as it moves.
      const moved = {
        ...now.start,
        x: now.start.x + middle.x - now.middle.x,
        y: now.start.y + middle.y - now.middle.y,
      };
      show(zoomAt(moved, scale, middle, picture, frame, limits), false, true);
    } else if (now.kind === "drag" && a) {
      if (!now.moved && distance(a, now.from) < 4) return;
      now.moved = true;
      if (!larger(picture, frame, now.start)) return;
      hold();
      setDragging(true);
      show(
        { ...now.start, x: now.start.x + a.x - now.from.x, y: now.start.y + a.y - now.from.y },
        false,
        true,
      );
    }
  };
  // The click a drag ends in is not a click on the background.
  const dragged = useRef(false);
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const now = gesture.current;
    dragged.current = now?.kind === "pinch" || (now?.kind === "drag" && now.moved);
    setDragging(false);
    // A pinch that loses one finger goes on as a drag from where that finger is.
    begin(latest.current.view);
    if (gesture.current?.kind === "drag") gesture.current.moved = true;
  };

  const onKey = (key: string): { handled: boolean; step?: 1 | -1 } => {
    if (!picture || !frame || !limits || !view) return { handled: false };
    const result = zoomKey(key, view, picture, frame, limits);
    if (!result) return { handled: false };
    if ("step" in result) return { handled: false, step: result.step };
    show(result.view, true);
    return { handled: true };
  };

  const pannable = picture && frame && view ? larger(picture, frame, view) : false;
  // Where what zooms is drawn: at its own size, moved and scaled from its top left corner.
  const placed =
    picture && view
      ? {
          width: picture.width,
          height: picture.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }
      : { visibility: "hidden" as const };
  const element = (
    <div
      className="picture-zoom-frame"
      ref={frameRef}
      data-zoomed={(limits && view && !atFit(view, limits)) || undefined}
      data-pannable={pannable || undefined}
      data-dragging={dragging || undefined}
      style={acrossWidth && frame ? { height: frame.height } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={(event) => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        if (event.target === event.currentTarget) onBackground?.();
      }}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget || !picture || !frame || !limits || !view) return;
        show(
          toggleActual(view, pointIn(event.clientX, event.clientY), picture, frame, limits),
          true,
        );
      }}
    >
      {content ? (
        <div
          className="picture-zoom-image picture-zoom-content"
          data-eased={eased || undefined}
          style={placed}
        >
          {content.node}
        </div>
      ) : (
        <img
          className="picture-zoom-image"
          ref={imageRef}
          src={url}
          alt={alt}
          draggable={false}
          data-eased={eased || undefined}
          style={placed}
          onLoad={(event) => {
            const image = event.currentTarget;
            setPicture({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 });
            onLoad?.();
          }}
          onError={onError}
          onContextMenu={onImageMenu}
        />
      )}
    </div>
  );

  const fit = () => picture && frame && limits && show(fitted(picture, frame, limits), true);
  const actual = () =>
    picture &&
    frame &&
    limits &&
    view &&
    show(
      zoomAt(view, 1, { x: frame.width / 2, y: frame.height / 2 }, picture, frame, limits),
      true,
    );
  // For a pointer and touch; the keyboard has `+`, `-` and `0`.
  const controls = view && limits && (
    <div className="picture-zoom-controls" role="group" aria-label="Zoom">
      <output className="picture-zoom-level">{`${Math.round(view.scale * 100)}%`}</output>
      <button type="button" aria-pressed={atFit(view, limits)} onClick={fit}>
        Fit
      </button>
      <button type="button" aria-pressed={Math.abs(view.scale - 1) < 0.001} onClick={actual}>
        Actual size
      </button>
      {onOpen && (
        <button
          type="button"
          className="picture-zoom-open"
          aria-label="Open larger"
          title="Open larger"
          aria-haspopup="dialog"
          onClick={(event) => onOpen(event.currentTarget)}
        >
          <ExpandIcon />
        </button>
      )}
    </div>
  );

  return { picture: element, controls, onKey, frameRef };
}

/** What holds text in an element that zooms: a drag from it selects instead of panning. */
const TEXT = ".picture-zoom-content :is(p, li, td, th, h1, h2, h3, h4, h5, h6)";

/** The zoom group's row under the pane's picture, and the gap above it. */
const CONTROLS_ROOM = 36 + 8;

/** Whether the picture is drawn larger than its frame on either axis, so a drag can move it. */
function larger(picture: Size, frame: Size, view: View) {
  return (
    picture.width * view.scale > frame.width + 0.5 ||
    picture.height * view.scale > frame.height + 0.5
  );
}
