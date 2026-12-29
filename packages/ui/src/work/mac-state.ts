import type { MacView } from "@clawtrate/core";

/** The Computer tab's word for the Mac. */
export function stateOf(view: MacView | null) {
  if (!view) return "Connecting";
  if (view.status === "locked") return "Locked";
  if (view.status === "display") return "No display";
  if (view.control) return "Paused";
  if (view.status === "recording") return "Needs Screen Recording";
  if (view.status === "failed") return "Unavailable";
  return view.working ? "Working" : "Idle";
}
