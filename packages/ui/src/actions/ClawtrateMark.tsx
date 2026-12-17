// Clawtrate's mark on its own tool rows: the claw and its baton, drawn in SVG so the baton can
// move apart from the claw. While the call runs the baton conducts above a small ripple (the live
// line, `StatusLine.tsx`); once it ends, or under reduced motion, the mark is still.

/** The claw, its two leaves and the baton, on the mark's own grid. */
function Claw() {
  return (
    <svg className="claw" viewBox="17 12 90 101" fill="currentColor" aria-hidden="true">
      <path d="M32 76C33 55 53 35 77.8 48.5 80.4 50.1 81 54.6 76.5 55.5 66.5 57 60.2 61.5 57.2 67.8 48.5 65.7 39 68 32 76Z" />
      <path d="M26 99.7C24 89 35 64.8 55.2 70.1 51.4 76.9 49.5 81.4 62.9 80.8 73.5 80.5 79 75 81.8 63.5 82.7 60.2 86.2 61.7 87.5 66.2 94 88 68.5 108.3 38 108 30 108 27 105.6 26 99.7Z" />
      <path
        className="baton"
        d="M63.2 77.8 91.7 25a4.8 4.8 0 1 1 4.2 2.1L71.6 75.4Q67 78 63.2 77.8Z"
      />
    </svg>
  );
}

/**
 * The mark, named "Clawtrate" unless `hidden`, for a line whose own name already says it. `live`:
 * the call is running, so the baton moves above a ripple and a soft light breathes behind it.
 */
export function ClawtrateMark({
  live = false,
  hidden = false,
}: {
  live?: boolean;
  hidden?: boolean;
}) {
  return (
    <span
      className="clawtrate-mark"
      {...(hidden ? { "aria-hidden": true } : { role: "img", "aria-label": "Clawtrate" })}
      {...(live ? { "data-live": "" } : {})}
    >
      <Claw />
      {live && (
        <svg className="tide" viewBox="0 0 24 5" aria-hidden="true">
          <path
            d="M-24 2.5Q-21 0-18 2.5T-12 2.5T-6 2.5T0 2.5T6 2.5T12 2.5T18 2.5T24 2.5T30 2.5T36 2.5T42 2.5T48 2.5"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={1.65}
          />
        </svg>
      )}
    </span>
  );
}
