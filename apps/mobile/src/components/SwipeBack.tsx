import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Animated, PanResponder, StyleSheet, View, type ViewStyle } from "react-native";
import { backOffset, endsBack, isBackSwipe, SWIPE_SLOP } from "../presentation/swipe.ts";
import { useTheme } from "../theme/index.ts";
import { VerticalBarScope } from "./VerticalBar.tsx";
import { useReduceMotion } from "./motion.ts";

export type BackReveal = { offset: Animated.Value; width: number; reduce: boolean };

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
  const parallax = reveal && !reveal.reduce;
  const layer = (
    <View
      style={[style ?? StyleSheet.absoluteFill, { overflow: "hidden" }]}
      pointerEvents={shown ? "auto" : "none"}
    >
      <Animated.View
        pointerEvents={shown ? "auto" : "none"}
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
        style={[
          StyleSheet.absoluteFill,
          {
            opacity: shown || reveal ? 1 : 0,
            ...(parallax
              ? {
                  transform: [
                    {
                      translateX: reveal.offset.interpolate({
                        inputRange: [0, reveal.width],
                        outputRange: [-reveal.width * 0.22, 0],
                        extrapolate: "clamp",
                      }),
                    },
                  ],
                }
              : // A natively driven transform keeps its last frame once its key goes, and a back
                // swipe ends at the offset that frame shifts left: put it back in place (#3217).
                { transform: [{ translateX: 0 }] }),
          },
        ]}
      >
        {children}
        {parallax && (
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundColor: "#000",
                opacity: reveal.offset.interpolate({
                  inputRange: [0, reveal.width],
                  outputRange: [0.18, 0],
                  extrapolate: "clamp",
                }),
              },
            ]}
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
  const [offset] = useState(() => new Animated.Value(0));
  const [width, setWidth] = useState(0);
  const enabled = onBack !== undefined;
  const hold = useContext(HoldStackBack);
  useLayoutEffect(() => (enabled && hold ? hold() : undefined), [enabled, hold]);
  const identity = JSON.stringify([page, left, width, enabled]);
  const [reveal, setReveal] = useState<{ identity: string; layer: BackReveal } | null>(null);
  if (reveal && reveal.identity !== identity) setReveal(null);
  const start = useRef<{ x: number; y: number; at: number } | null>(null);
  const drag = useRef<{
    dx: number;
    at: number;
    vx: number;
    reduce: boolean;
    settling: boolean;
  } | null>(null);
  // The responder and an animation callback outlive individual React renders.
  const actions = useRef({ onBack, onPreview, left, width, reduce, identity });
  useLayoutEffect(() => {
    actions.current = { onBack, onPreview, left, width, reduce, identity };
  });
  useLayoutEffect(() => {
    return () => {
      start.current = null;
      const active = drag.current !== null;
      drag.current = null;
      offset.setValue(0);
      if (active) actions.current.onPreview?.(null);
    };
  }, [identity, offset]);

  // PanResponder.create registers callbacks. It does not run them while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [pan] = useState(() => {
    const settle = (complete: boolean) => {
      drag.current = null;
      start.current = null;
      if (complete) actions.current.onBack?.();
      actions.current.onPreview?.(null);
      setReveal(null);
      offset.setValue(0);
    };
    const finish = (complete: boolean) => {
      const active = drag.current;
      if (!active || active.settling) return;
      active.settling = true;
      const done = () => {
        if (drag.current === active) settle(complete);
      };
      if (active.reduce) done();
      else if (complete)
        Animated.timing(offset, {
          toValue: actions.current.width,
          duration: 140,
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished) done();
        });
      else
        Animated.spring(offset, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start(
          ({ finished }) => {
            if (finished) done();
          },
        );
    };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: ({ nativeEvent }) => {
        start.current =
          nativeEvent.touches.length === 1 && drag.current === null
            ? { x: nativeEvent.pageX, y: nativeEvent.pageY, at: nativeEvent.timestamp }
            : null;
        return false;
      },
      onMoveShouldSetPanResponderCapture: ({ nativeEvent }, movement) => {
        const from = start.current;
        const { onBack, left, width } = actions.current;
        if (!from || !onBack || width <= 0 || movement.numberActiveTouches !== 1) return false;
        const dx = nativeEvent.pageX - from.x;
        const dy = nativeEvent.pageY - from.y;
        if (isBackSwipe(from.x - left, dx, dy)) return true;
        // Once the finger starts scrolling up or down, it keeps the scroll.
        if (Math.abs(dy) > SWIPE_SLOP || dx < -SWIPE_SLOP) start.current = null;
        return false;
      },
      onPanResponderGrant: ({ nativeEvent }) => {
        const from = start.current;
        if (!from || drag.current !== null) return;
        const dx = nativeEvent.pageX - from.x;
        const at = nativeEvent.timestamp;
        const { width, reduce, onPreview, identity } = actions.current;
        drag.current = {
          dx,
          at,
          vx: at > from.at ? dx / (at - from.at) : 0,
          reduce,
          settling: false,
        };
        const next = { offset, width, reduce };
        setReveal({ identity, layer: next });
        onPreview?.(next);
        offset.setValue(backOffset(dx, width));
      },
      onPanResponderReject: () => {
        // Grant runs before the current responder decides whether to hand over.
        if (drag.current) settle(false);
      },
      onPanResponderStart: (_event, { numberActiveTouches }) => {
        if (numberActiveTouches > 1) finish(false);
      },
      onPanResponderMove: ({ nativeEvent }, movement) => {
        const from = start.current;
        const active = drag.current;
        if (!active || active.settling) return;
        if (!from || movement.numberActiveTouches !== 1) return finish(false);
        const dx = nativeEvent.pageX - from.x;
        const at = nativeEvent.timestamp;
        if (at > active.at) active.vx = (dx - active.dx) / (at - active.at);
        active.dx = dx;
        active.at = at;
        offset.setValue(backOffset(dx, actions.current.width));
      },
      onPanResponderRelease: ({ nativeEvent }) => {
        const from = start.current;
        const active = drag.current;
        if (!from || !active) return finish(false);
        const vx = nativeEvent.timestamp - active.at < 80 ? active.vx : 0;
        finish(endsBack(nativeEvent.pageX - from.x, vx, actions.current.width));
      },
      onPanResponderTerminate: () => finish(false),
      onPanResponderTerminationRequest: () => false,
    });
  });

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
      <Animated.View
        {...(onBack ? pan.panHandlers : {})}
        onAccessibilityEscape={onBack}
        style={{ flex: 1, backgroundColor: c.bg, transform: [{ translateX: offset }] }}
      >
        {children}
      </Animated.View>
    </View>
  );
}
