// Trackpad feedback at the moments a person can feel: a step (`align`) along a scale, through dates
// or among choices, a bot's row taken up (`lift`) and let go in its new place (`return`, also for
// something put back), and a choice confirmed (`confirm`). A view names the moment with `haptic`;
// the host's bridge gives it where it can (a Mac) and decides whether the window may have it now.
// Everywhere else a moment is nothing. Reduced motion leaves it on: it moves nothing on screen.

import type { HapticKind } from "@clawtrate/core";

export type { HapticKind };

let perform: ((kind: HapticKind) => void) | null = null;

/** The host's way to the trackpad, from now on; the returned function takes it back. */
export function hapticsFrom(given: (kind: HapticKind) => void): () => void {
  perform = given;
  return () => {
    if (perform === given) perform = null;
  };
}

/** A moment, for the host to give as feedback where it can. Never throws into the caller. */
export function haptic(kind: HapticKind): void {
  try {
    perform?.(kind);
  } catch {
    // Feedback is never worth a failed action.
  }
}
