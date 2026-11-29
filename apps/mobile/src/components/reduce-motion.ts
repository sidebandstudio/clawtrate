// Whether iOS's Reduce Motion is on, for what moves: a creature, a swiped row, the ring on a
// message opened from Search. Apart from the creatures, so a screen that only needs to know
// draws none of them.

import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Whether iOS's Reduce Motion is on, asked only while `animate`. Still until iOS has answered. */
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
