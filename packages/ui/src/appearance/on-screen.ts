// Whether something moving behind the chat is seen (#3353): the window is visible, the thing is in
// view, and nothing covers the chat it sits in. An IntersectionObserver alone can't say the last:
// it measures against the window's edges, not against what is drawn over the chat. So the chat is
// also covered while Settings stands in its pane (`.main-pane[data-settings]`) or a pane covers the
// whole window (`.shell[data-covers-window]`), and the shell's own marks are watched for that. What
// moves inside Settings, such as Appearance's sample, is in Settings' pane and never covered by it.

/** Under Settings: in the main pane while Settings stands in it, outside Settings' own pane. */
const UNDER_SETTINGS = ".main-pane[data-settings] > :not(.settings-pane)";

/** Whether the chat `element` is drawn in is covered by Settings or a pane over the whole window. */
export function covered(element: Pick<Element, "closest">): boolean {
  if (element.closest(UNDER_SETTINGS)) return true;
  return (
    element.closest(".conversation") !== null &&
    element.closest(".shell[data-covers-window]") !== null
  );
}

/** The shell's marks that change what covers the chat. */
const COVER_MARKS = ["data-settings", "data-covers-window"];

/**
 * Calls `onChange` with whether `element` is seen, now and whenever that may have changed: as it
 * comes into or leaves view, as the window is hidden or shown, and as Settings or a whole-window
 * pane opens or closes over its chat. Returns what stops watching.
 */
export function watchShown(element: HTMLElement, onChange: (shown: boolean) => void): () => void {
  let inside = false;
  const update = () => onChange(inside && !document.hidden && !covered(element));
  // A batch can hold several changes for the element; the last is where it is now.
  const view = new IntersectionObserver((entries) => {
    inside = !!entries.at(-1)?.isIntersecting;
    update();
  });
  view.observe(element);
  const marks = new MutationObserver(update);
  marks.observe(element.closest(".shell") ?? document.documentElement, {
    attributes: true,
    subtree: true,
    attributeFilter: COVER_MARKS,
  });
  document.addEventListener("visibilitychange", update);
  return () => {
    view.disconnect();
    marks.disconnect();
    document.removeEventListener("visibilitychange", update);
  };
}

/** The page marks that change how wide a scene's column is, and so the room beside it. */
const ROOM_MARKS = ["data-scene-frame", "data-scene-alive"];

/**
 * Whether a scene `frame`'s light and weather have room beside the column: their mask
 * (`--scene-clear`, from each side's outer edge) leaves some of them at full strength, past the
 * edge's fade (`--scene-feather`). With none they would move unseen, so they hold.
 */
export function roomBeside(frame: Element): boolean {
  const motion = frame.querySelector(".scene-motion");
  if (!motion) return false;
  const style = getComputedStyle(motion);
  const clear = parseFloat(style.getPropertyValue("--scene-clear"));
  const feather = parseFloat(style.getPropertyValue("--scene-feather"));
  return clear > (Number.isFinite(feather) ? feather : 0);
}

/**
 * Calls `onChange` with `roomBeside(frame)`, now and whenever it changes: as the frame (the chat,
 * or Adjust's sample) changes size, a layout changes the column's width, or the window's own width
 * crosses a media query that moves the edge with nothing resized (Adjust's sample narrows its
 * margins below 510 px). Returns what stops watching.
 */
export function watchRoom(frame: HTMLElement, onChange: (room: boolean) => void): () => void {
  let told: boolean | undefined;
  const update = () => {
    const room = roomBeside(frame);
    if (room === told) return;
    told = room;
    onChange(room);
  };
  const size = new ResizeObserver(update);
  size.observe(frame);
  const marks = new MutationObserver(update);
  marks.observe(document.documentElement, { attributes: true, attributeFilter: ROOM_MARKS });
  window.addEventListener("resize", update);
  update();
  return () => {
    size.disconnect();
    marks.disconnect();
    window.removeEventListener("resize", update);
  };
}
