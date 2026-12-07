// Whether something on screen may move: iOS's Reduce Motion, and whether the app is in front.
// Each asks iOS only while it is needed, and until iOS has answered holds still.

import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";

/**
 * Whether iOS's Reduce Motion is on. A creature starts still until iOS has answered, and again
 * each time it is asked anew: what iOS said before may have changed while nobody listened.
 */
export function useReduceMotion(animate: boolean): boolean {
  // What iOS last said while asked; null until it says, and again once no longer asked.
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    if (!animate) return;
    let live = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      changed = true;
      setReduce(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (live && !changed) setReduce(value);
      },
      () => {},
    );
    return () => {
      live = false;
      subscription.remove();
      setReduce(null);
    };
  }, [animate]);
  return reduce ?? true;
}

/** How a sheet comes and goes: under Reduce Motion, or until iOS has said, a short fade; else a slide. */
export function sheetAnimation(reduce: boolean): "fade" | "slide" {
  return reduce ? "fade" : "slide";
}

/** Whether the app is in front. Asked only while `active`; until then, not. */
export function useInFront(active: boolean): boolean {
  // What iOS last said while asked; null until it says, and again once no longer asked.
  const [reported, setReported] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const subscription = AppState.addEventListener("change", setReported);
    // A change between drawing and listening isn't told again, but the state holds it.
    void Promise.resolve().then(() => {
      if (live) setReported(AppState.currentState ?? null);
    });
    return () => {
      live = false;
      subscription.remove();
      setReported(null);
    };
  }, [active]);
  return active && (reported ?? AppState.currentState) === "active";
}
