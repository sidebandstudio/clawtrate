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
