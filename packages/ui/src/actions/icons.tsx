// The icon of each kind of action, drawn for this app on the 16 px grid of
// `icons.tsx` (the design's own marks, docs/design/prototype/js/icons.js).

import type { ActionIcon } from "@clawtrate/core";
import { KIND_ICON_PATHS as PATHS } from "./icon-paths.ts";

/** The kind's 16 px icon; hidden from assistive technology. */
export function KindIcon({ icon }: { icon: ActionIcon }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="icon"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[icon]} />
    </svg>
  );
}
