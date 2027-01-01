// A row that a sideways swipe slides aside to show its actions (F-244, F-399), on the native
// gesture handler, with the row moving on the UI thread. Its actions sit at its trailing edge,
// shown by a swipe left, or at its leading edge, shown by a swipe right (`edge`); with `full`, a
// swipe most of the way across does the first action as it lets go (#3602). The row takes the touch only once it goes
// mostly sideways (`isSwipe`), so a tap, a hold and Home's scrolling stay the row's and the list's;
// once taken, it keeps it. One row is open at a time, which Home decides (`open`). With Reduce
// Motion on, the row doesn't follow the finger and nothing slides: the actions are there at once
// when the swipe ends far enough. The actions are drawn only while they can be seen; VoiceOver has
// the same choices as the row's actions (components/BotActions.tsx).

import * as Haptics from "expo-haptics";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  State,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  endsOpen,
  fullSwipe,
  isSwipe,
  pastHalf,
  SWIPE_ACTION_WIDTH,
  SWIPE_SLOP,
  swipeOffset,
} from "../presentation/swipe.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import { useReduceMotion } from "./motion.ts";
import { Txt } from "./ui.tsx";

const impact = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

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
  edge = "trailing",
  full = false,
  children,
}: {
  actions: SwipeAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  edge?: "leading" | "trailing";
  full?: boolean;
  children: ReactNode;
}) {
  const { c } = useTheme();
  const reduce = useReduceMotion(true);
  const { fontScale } = useWindowDimensions();
  // Reopen needs 3.5 em. Paired actions (Unpin and Hide) fit in 3 em each.
  const em = actions.length > 1 ? 3 : 4;
  const actionWidth = stacked(fontScale)
    ? Math.max(SWIPE_ACTION_WIDTH, Math.ceil(em * S["text-sm"] * fontScale))
    : SWIPE_ACTION_WIDTH;
  const width = actions.length * actionWidth;
  // The swipe rules are a trailing edge's: a leading edge's swipe is the same one mirrored.
  const flip = edge === "leading" ? -1 : 1;
  const rest = open ? -width * flip : 0;
  const x = useSharedValue(rest);
  const start = useSharedValue({ x: 0, y: 0 });
  // Whether this swipe of a closed row has passed the point where letting go opens it.
  const passed = useSharedValue(false);
  // Whether it has gone far enough for a full swipe, and how wide the row is to say so.
  const across = useSharedValue(false);
  const rowWidth = useSharedValue(0);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    x.set(reduce ? rest : withSpring(rest, { overshootClamping: true }));
  }, [reduce, rest, x]);
  const release = (
    dx: number,
    velocity: number,
    canceled: boolean,
    felt: boolean,
    acrossRow: boolean,
  ) => {
    setDragging(false);
    if (!canceled && acrossRow) {
      if (!reduce) x.set(withSpring(0, { overshootClamping: true }));
      if (open) onOpenChange(false);
      return actions[0]?.onPress();
    }
    // Native velocity is in points per second. The swipe rule uses points per millisecond.
    const opened = canceled ? open : endsOpen(dx * flip, (velocity / 1000) * flip, open, width);
    if (opened !== open) {
      onOpenChange(opened);
      // A flick opens the row without passing the point, so its impact comes as it lets go.
      if (opened && !felt) impact();
    } else if (!reduce) x.set(withSpring(rest, { overshootClamping: true }));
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
      const dx = finger.absoluteX - start.value.x;
      const dy = finger.absoluteY - start.value.y;
      if (isSwipe(dx, dy)) GestureStateManager.activate(handlerTag);
      else if (Math.abs(dy) > SWIPE_SLOP) GestureStateManager.fail(handlerTag);
    },
    onActivate: () => {
      passed.set(false);
      across.set(false);
      scheduleOnRN(setDragging, true);
    },
    onUpdate: ({ absoluteX }) => {
      const dx = (absoluteX - start.value.x) * flip;
      if (!reduce) x.set(swipeOffset(dx, open, width, full ? rowWidth.value : width) * flip);
      const past = !open && pastHalf(dx, open, width);
      if (past !== passed.value) {
        passed.set(past);
        if (past) scheduleOnRN(impact);
      }
      const far = full && fullSwipe(dx, open, width, rowWidth.value);
      if (far !== across.value) {
        across.set(far);
        scheduleOnRN(impact);
      }
    },
    onDeactivate: ({ absoluteX, velocityX, canceled }) => {
      scheduleOnRN(
        release,
        absoluteX - start.value.x,
        velocityX,
        canceled,
        passed.value,
        across.value,
      );
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <View
      style={{ overflow: "hidden", borderRadius: S["radius-lg"] }}
      onLayout={(event) => rowWidth.set(event.nativeEvent.layout.width)}
    >
      {(open || dragging) && (
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            [edge === "leading" ? "left" : "right"]: 0,
            // A full swipe's colour fills the space the row leaves; its button stays its own width.
            ...(full && {
              [edge === "leading" ? "right" : "left"]: 0,
              backgroundColor: actions[0]?.tone === "accent" ? c.accent : c["bg-inverse"],
            }),
            flexDirection: "row",
          }}
        >
          {actions.map((action) => (
            <Pressable
              key={action.testID}
              testID={action.testID}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={() => action.onPress()}
              style={{
                width: actionWidth,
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
