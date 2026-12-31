// Whether something on screen may move: iOS's Reduce Motion, and whether the app is in front.
// Each asks iOS only while it is needed, and until iOS has answered holds still.

import { useEffect, useState, useSyncExternalStore } from "react";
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

/**
 * iOS's Reduce Motion for sheets, asked while anything listens and null until iOS has said. A sheet
 * takes its motion as it appears, before an answer asked for then could come, so the app listens
 * from its start (`keepSheetMotion`) and every sheet knows it at once.
 */
const sheetMotion = (() => {
  let reduce: boolean | null = null;
  let stop: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const set = (value: boolean) => {
    reduce = value;
    for (const listener of listeners) listener();
  };
  const start = () => {
    let live = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      changed = true;
      set(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (live && !changed) set(value);
      },
      () => {},
    );
    return () => {
      live = false;
      subscription.remove();
      reduce = null;
    };
  };
  return {
    get: () => reduce,
    subscribe(listener: () => void) {
      listeners.add(listener);
      stop ??= start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
  };
})();

/** Listen for Reduce Motion from the app's start, for its sheets; returns the end of listening. */
export function keepSheetMotion(): () => void {
  return sheetMotion.subscribe(() => {});
}

/** Whether a scroll the app makes may sweep there, read as it starts: not under Reduce Motion. */
export const mayMove = (): boolean => sheetMotion.get() === false;

/** How a sheet comes and goes: under Reduce Motion, or until iOS has said, a short fade; else a slide. */
export function useSheetAnimation(): "fade" | "slide" {
  const reduce = useSyncExternalStore(sheetMotion.subscribe, sheetMotion.get);
  return reduce === false ? "slide" : "fade";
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
