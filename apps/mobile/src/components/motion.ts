// Whether something on screen may move: iOS's Reduce Motion, and whether the app is in front.
// Each asks iOS only while it is needed, and until iOS has answered holds still.

import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";

/** Whether iOS's Reduce Motion is on. A creature starts still until iOS has answered. */
export function useReduceMotion(animate: boolean): boolean {
  const [reduce, setReduce] = useState(true);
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
    };
  }, [animate]);
  return reduce;
}

/** Whether the app is in front. Asked only while `active`; until then, not. */
export function useInFront(active: boolean): boolean {
  // What iOS last said while asked; null until it says, and again once no longer asked.
  const [reported, setReported] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const subscription = AppState.addEventListener("change", setReported);
    return () => {
      subscription.remove();
      setReported(null);
    };
  }, [active]);
  return active && (reported ?? AppState.currentState) === "active";
}
