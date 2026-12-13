// A row that a sideways swipe slides aside to show its actions (F-244, F-399), with React Native's
// own responder and animation: no gesture library. The row takes the touch only once it goes
// mostly sideways (`isSwipe`), so a tap, a hold and Home's scrolling stay the row's and the list's;
// once taken, it keeps it. One row is open at a time, which Home decides (`open`). With Reduce
// Motion on, the row doesn't follow the finger and nothing slides: the actions are there at once
// when the swipe ends far enough. The actions are drawn only while they can be seen; VoiceOver has
// the same choices as the row's actions (components/BotActions.tsx).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Pressable, View, type GestureResponderEvent } from "react-native";
import { endsOpen, isSwipe, SWIPE_ACTION_WIDTH, swipeOffset } from "../presentation/swipe.ts";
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
  const [x] = useState(() => new Animated.Value(0));
  const [dragging, setDragging] = useState(false);
  // Where the touch started, and the finger's last place and speed (points per millisecond).
  const from = useRef({ x: 0, y: 0 });
  const last = useRef({ dx: 0, at: 0, vx: 0 });
  const moved = ({ nativeEvent }: GestureResponderEvent) => ({
    dx: nativeEvent.pageX - from.current.x,
    dy: nativeEvent.pageY - from.current.y,
  });
  const rest = (opened: boolean) => {
    const to = opened ? -width : 0;
    if (reduce) x.setValue(to);
    else Animated.spring(x, { toValue: to, useNativeDriver: true, bounciness: 0 }).start();
  };
  useEffect(() => rest(open), [open, reduce, width]); // eslint-disable-line react-hooks/exhaustive-deps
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
      <Animated.View
        // Heard first, taken by nothing: where the touch starts.
        onStartShouldSetResponderCapture={({ nativeEvent }) => {
          from.current = { x: nativeEvent.pageX, y: nativeEvent.pageY };
          return false;
        }}
        onMoveShouldSetResponder={(event) => {
          const { dx, dy } = moved(event);
          return isSwipe(dx, dy);
        }}
        onResponderGrant={(event) => {
          last.current = { dx: moved(event).dx, at: event.nativeEvent.timestamp, vx: 0 };
          setDragging(true);
        }}
        // Once sideways, the list doesn't take the touch back.
        onResponderTerminationRequest={() => false}
        onResponderMove={(event) => {
          const { dx } = moved(event);
          const at = event.nativeEvent.timestamp;
          const was = last.current;
          last.current = { dx, at, vx: at > was.at ? (dx - was.dx) / (at - was.at) : was.vx };
          if (!reduce) x.setValue(swipeOffset(dx, open, width));
        }}
        onResponderRelease={(event) => {
          const opened = endsOpen(moved(event).dx, last.current.vx, open, width);
          setDragging(false);
          // A change of `open` moves the row once Home has it; else it goes back where it was.
          if (opened !== open) onOpenChange(opened);
          else rest(opened);
        }}
        onResponderTerminate={() => {
          setDragging(false);
          rest(open);
        }}
        style={{ transform: [{ translateX: x }], backgroundColor: c.bg }}
      >
        {children}
      </Animated.View>
    </View>
  );
}
