import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import {
  GestureDetector,
  GestureStateManager,
  State,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { backOffset, endsBack, isBackSwipe, SWIPE_SLOP } from "../presentation/swipe.ts";
import { useTheme } from "../theme/index.ts";
import { VerticalBarScope } from "./VerticalBar.tsx";
import { useReduceMotion } from "./motion.ts";

export type BackReveal = { offset: SharedValue<number>; width: number; reduce: boolean };

export function BackLayer({
  children,
  style,
  shown = false,
  reveal = null,
}: {
  children: ReactNode;
  style?: ViewStyle | undefined;
  shown?: boolean;
  reveal?: BackReveal | null;
}) {
  const parallax = reveal !== null && !reveal.reduce;
  const offset = reveal?.offset;
  const width = reveal?.width ?? 0;
  const under = (output: [number, number]) => {
    "worklet";
    return parallax && offset
      ? interpolate(offset.get(), [0, width], output, Extrapolation.CLAMP)
      : null;
  };
  // Without the parallax the layer still sets its shift, back to 0, so a back swipe never leaves
  // it at the offset its last frame shifted it to (#3217).
  const shift = useAnimatedStyle(() => ({
    transform: [{ translateX: under([-width * 0.22, 0]) ?? 0 }],
  }));
  const shade = useAnimatedStyle(() => ({ opacity: under([0.18, 0]) ?? 0 }));
  const layer = (
    <View
      style={[style ?? StyleSheet.absoluteFill, { overflow: "hidden" }]}
      pointerEvents={shown ? "auto" : "none"}
    >
      <Animated.View
        pointerEvents={shown ? "auto" : "none"}
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
        style={[StyleSheet.absoluteFill, { opacity: shown || reveal ? 1 : 0 }, shift]}
      >
        {children}
        {parallax && (
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }, shade]}
          />
        )}
      </Animated.View>
    </View>
  );
  return <VerticalBarScope active={shown}>{layer}</VerticalBarScope>;
}

/**
 * Holds off the stack screen's own Back swipe while a page inside it takes the swipe, and returns
 * the release. Null outside the stack.
 */
export const HoldStackBack = createContext<(() => () => void) | null>(null);

export type SwipeBackProps = {
  /** Changes when Back would act on a different page in this view. */
  page: string;
  /** The pane's left edge, in the native root view's coordinates. */
  left?: number;
  onPreview?: ((reveal: BackReveal | null) => void) | undefined;
  preview?: ReactNode | (() => ReactNode);
};

export function SwipeBack({
  children,
  page,
  left = 0,
  onBack,
  onPreview,
  preview,
}: SwipeBackProps & { children: ReactNode; onBack: (() => void) | undefined }) {
  const { c } = useTheme();
  const reduce = useReduceMotion(onBack !== undefined);
  const offset = useSharedValue(0);
  const start = useSharedValue<{ x: number; y: number } | null>(null);
  // From the swipe taking the touch until it settles, so a new touch can't start another.
  const busy = useSharedValue(false);
  // A second finger landed: the swipe goes back to rest.
  const dropped = useSharedValue(false);
  const [width, setWidth] = useState(0);
  const enabled = onBack !== undefined;
  const hold = useContext(HoldStackBack);
  useLayoutEffect(() => (enabled && hold ? hold() : undefined), [enabled, hold]);
  const identity = JSON.stringify([page, left, width, enabled]);
  const [reveal, setReveal] = useState<{ identity: string; layer: BackReveal } | null>(null);
  if (reveal && reveal.identity !== identity) setReveal(null);
  const drag = useRef<{ reduce: boolean; settling: boolean } | null>(null);
  // An animation's callback outlives the render that started it.
  const actions = useRef({ onBack, onPreview, width, reduce, identity });
  useLayoutEffect(() => {
    actions.current = { onBack, onPreview, width, reduce, identity };
  });
  useLayoutEffect(() => {
    return () => {
      start.set(null);
      busy.set(false);
      const active = drag.current !== null;
      drag.current = null;
      offset.set(0);
      if (active) actions.current.onPreview?.(null);
    };
  }, [identity, offset, start, busy]);

  const settle = (complete: boolean) => {
    drag.current = null;
    start.set(null);
    busy.set(false);
    if (complete) actions.current.onBack?.();
    actions.current.onPreview?.(null);
    setReveal(null);
    offset.set(0);
  };
  const finish = (complete: boolean) => {
    const active = drag.current;
    if (!active || active.settling) return;
    active.settling = true;
    const done = (finished: boolean | undefined) => {
      if (finished && drag.current === active) settle(complete);
    };
    if (active.reduce) settle(complete);
    else if (complete)
      offset.set(
        withTiming(actions.current.width, { duration: 140 }, (finished) =>
          scheduleOnRN(done, finished),
        ),
      );
    else
      offset.set(
        withSpring(0, { overshootClamping: true }, (finished) => scheduleOnRN(done, finished)),
      );
  };
  const grant = () => {
    const { width, reduce, onPreview, identity } = actions.current;
    drag.current = { reduce, settling: false };
    const layer = { offset, width, reduce };
    setReveal({ identity, layer });
    onPreview?.(layer);
  };
  // Native velocity is in points per second. The swipe rule uses points per millisecond.
  const release = (dx: number, velocity: number, canceled: boolean) =>
    finish(!canceled && endsBack(dx, velocity / 1000, actions.current.width));

  const pan = usePanGesture({
    enabled,
    manualActivation: true,
    onTouchesDown: ({ allTouches, handlerTag, state }) => {
      if (state === State.ACTIVE) {
        if (allTouches.length > 1) {
          dropped.set(true);
          GestureStateManager.deactivate(handlerTag);
        }
        return;
      }
      const finger = allTouches[0]!;
      start.set(
        allTouches.length === 1 && !busy.get()
          ? { x: finger.absoluteX, y: finger.absoluteY }
          : null,
      );
    },
    onTouchesMove: ({ allTouches, handlerTag, state }) => {
      if (state === State.ACTIVE) return;
      const from = start.get();
      if (!from || width <= 0 || allTouches.length !== 1) {
        GestureStateManager.fail(handlerTag);
        return;
      }
      const dx = allTouches[0]!.absoluteX - from.x;
      const dy = allTouches[0]!.absoluteY - from.y;
      if (isBackSwipe(from.x - left, dx, dy)) GestureStateManager.activate(handlerTag);
      // Once the finger starts scrolling up or down, it keeps the scroll.
      else if (Math.abs(dy) > SWIPE_SLOP || dx < -SWIPE_SLOP) GestureStateManager.fail(handlerTag);
    },
    onActivate: ({ absoluteX }) => {
      const from = start.get();
      busy.set(true);
      dropped.set(false);
      if (from) offset.set(backOffset(absoluteX - from.x, width));
      scheduleOnRN(grant);
    },
    onUpdate: ({ absoluteX }) => {
      const from = start.get();
      if (from && !dropped.get()) offset.set(backOffset(absoluteX - from.x, width));
    },
    onDeactivate: ({ absoluteX, velocityX, canceled }) => {
      const from = start.get();
      scheduleOnRN(
        release,
        from ? absoluteX - from.x : 0,
        velocityX,
        canceled || dropped.get() || !from,
      );
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));

  return (
    <View
      style={{ flex: 1, overflow: "hidden" }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      {reveal && preview && (
        <BackLayer reveal={reveal.layer}>
          {typeof preview === "function" ? preview() : preview}
        </BackLayer>
      )}
      <GestureDetector gesture={pan}>
        <Animated.View
          onAccessibilityEscape={onBack}
          style={[{ flex: 1, backgroundColor: c.bg }, slide]}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
