import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  State,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  clamp,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { endsOpen, SWIPE_ACTION_WIDTH, SWIPE_SLOP } from "../presentation/swipe.ts";
import { S, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { Txt } from "./ui.tsx";

export type SwipeAction = {
  testID: string;
  label: string;
  /** The accent's fill, or the neutral inverse. */
  tone: "accent" | "neutral";
  onPress: () => void;
};

export function SwipeRow({
  actions,
  open,
  onOpenChange,
  children,
}: {
  actions: SwipeAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { c } = useTheme();
  const reduce = useReduceMotion(true);
  const width = actions.length * SWIPE_ACTION_WIDTH;
  const rest = open ? -width : 0;
  const x = useSharedValue(rest);
  const start = useSharedValue({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    x.set(reduce ? rest : withSpring(rest, { overshootClamping: true }));
  }, [reduce, rest, x]);
  const release = (dx: number, velocity: number, canceled: boolean) => {
    setDragging(false);
    // Native velocity is in points per second. The swipe rule uses points per millisecond.
    const opened = canceled ? open : endsOpen(dx, velocity / 1000, open, width);
    if (opened !== open) onOpenChange(opened);
    else if (!reduce) x.set(withSpring(rest, { overshootClamping: true }));
  };
  const pan = usePanGesture({
    manualActivation: true,
    maxPointers: 1,
    onTouchesDown: ({ allTouches }) => {
      const finger = allTouches[0]!;
      start.set({ x: finger.absoluteX, y: finger.absoluteY });
    },
    onTouchesMove: ({ allTouches, handlerTag, state }) => {
      if (state === State.ACTIVE) return;
      const finger = allTouches[0]!;
      const dx = Math.abs(finger.absoluteX - start.value.x);
      const dy = Math.abs(finger.absoluteY - start.value.y);
      if (dx > SWIPE_SLOP && dx > 2 * dy) GestureStateManager.activate(handlerTag);
      else if (dy > SWIPE_SLOP) GestureStateManager.fail(handlerTag);
    },
    onActivate: () => scheduleOnRN(setDragging, true),
    onUpdate: ({ absoluteX }) => {
      if (!reduce) x.set(clamp(rest + absoluteX - start.value.x, -width, 0));
    },
    onDeactivate: ({ absoluteX, velocityX, canceled }) => {
      scheduleOnRN(release, absoluteX - start.value.x, velocityX, canceled);
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <View style={{ overflow: "hidden", borderRadius: S["radius-lg"] }}>
      {(open || dragging) && (
        <View style={{ position: "absolute", top: 0, bottom: 0, right: 0, flexDirection: "row" }}>
          {actions.map((action) => (
            <Pressable
              key={action.testID}
              testID={action.testID}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={() => action.onPress()}
              style={{
                width: SWIPE_ACTION_WIDTH,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: action.tone === "accent" ? c.accent : c["bg-inverse"],
              }}
            >
              <Txt
                weight="medium"
                size={S["text-sm"]}
                color={action.tone === "accent" ? "accent-on" : "text-inverse"}
                numberOfLines={1}
              >
                {action.label}
              </Txt>
            </Pressable>
          ))}
        </View>
      )}
      <GestureDetector gesture={pan}>
        <Animated.View style={[{ backgroundColor: c.bg }, slide]}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}
