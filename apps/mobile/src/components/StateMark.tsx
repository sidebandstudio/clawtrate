// The 12-point mark for a bot's or a task's state: a ring in the accent while it
// works, warn while it waits for you or is blocked, danger when a run failed,
// faint when it was stopped or cut off, or waits its turn. The row's accessible name says
// the state in words; the mark only shows it.

import type { RunState } from "../../../../packages/ui/src/run-state.ts";
import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "../theme/index.ts";
import { useInFront, useReduceMotion } from "./motion.ts";

export function StateMark({ state, pulse = false }: { state: RunState; pulse?: boolean }) {
  const { c } = useTheme();
  const color =
    state === "working"
      ? c["accent-line"]
      : state === "waiting" || state === "blocked"
        ? c.warn
        : state === "failed" || state === "done-with-failures"
          ? c.danger
          : c["text-faint"];
  const ring = state === "working" || state === "queued";
  const mark = (
    <View
      testID={`state-${state}`}
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        borderWidth: ring ? 2 : 0,
        borderColor: color,
        backgroundColor: ring ? "transparent" : color,
      }}
    />
  );
  return pulse ? <PulsingMark>{mark}</PulsingMark> : mark;
}

function PulsingMark({ children }: { children: ReactNode }) {
  const front = useInFront(true);
  const reduce = useReduceMotion(front);
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (!front || reduce) return;
    const fade = { duration: 750, easing: Easing.inOut(Easing.ease) };
    opacity.set(withRepeat(withSequence(withTiming(0.6, fade), withTiming(1, fade)), -1));
    return () => {
      cancelAnimation(opacity);
      opacity.set(1);
    };
  }, [front, reduce, opacity]);
  const faded = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return <Animated.View style={faded}>{children}</Animated.View>;
}
