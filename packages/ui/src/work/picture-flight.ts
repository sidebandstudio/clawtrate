// The small picture of a Mac growing into the full view, and going back to its row. Transform and
// opacity only. It turns round from wherever it is, so a press never waits for it to end.

const DURATION_MS = 280;
const EASING = "cubic-bezier(0.45, 0, 0.2, 1)";

/** A picture on its way: `turn` sends it back the way it came. */
export type Flight = { turn(): void };

type Box = { x: number; y: number; width: number };

/** Reduced motion, from the system or from the app's own setting. */
export const still = (): boolean =>
  document.documentElement.dataset.motion === "reduce" ||
  (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/** Where a picture of this shape is drawn in `element`, which contains it: its centre and width. */
function drawnIn(element: Element, shape: number): Box | null {
  const { left, top, width, height } = element.getBoundingClientRect();
  if (!width || !height) return null;
  return { x: left + width / 2, y: top + height / 2, width: Math.min(width, height * shape) };
}

/**
 * Moves the full view's picture between the row's small one and its own place. `from` says which
 * end it starts at, and `landed` is told each time it arrives. Null where nothing moves: with
 * reduced motion, or with no picture at one of the ends.
 */
export function fly(
  dialog: HTMLElement,
  row: Element,
  from: "row" | "view",
  landed: (at: "row" | "view") => void,
): Flight | null {
  const small = row.querySelector<HTMLImageElement>(".mac-thumbnail img");
  const picture = dialog.querySelector<HTMLElement>(".mac-picture");
  if (!small?.isConnected || !picture?.animate || still()) return null;
  const shape = small.naturalHeight ? small.naturalWidth / small.naturalHeight : 1.6;
  const start = drawnIn(small, shape);
  const end = drawnIn(picture, shape);
  if (!start || !end) return null;
  const options = { duration: DURATION_MS, easing: EASING, fill: "both" } as const;
  const move = picture.animate(
    [
      {
        transform: `translate(${start.x - end.x}px, ${start.y - end.y}px) scale(${start.width / end.width})`,
      },
      { transform: "none" },
    ],
    options,
  );
  const fades = [...dialog.querySelectorAll(".mac-view-back, .mac-view-bar")].map((each) =>
    each.animate([{ opacity: 0 }, { opacity: 1 }], options),
  );
  const all = [move, ...fades];
  let to: "row" | "view" = "view";
  const turn = () => {
    to = to === "view" ? "row" : "view";
    for (const each of all) each.reverse();
  };
  if (from === "view") {
    for (const each of all) each.currentTime = DURATION_MS;
    turn();
  }
  move.onfinish = () => {
    landed(to);
    // The picture is where its own styles put it, or the view has closed: nothing is held.
    for (const each of all) each.cancel();
  };
  return { turn };
}
