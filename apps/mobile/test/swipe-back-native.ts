import { act, type ReactTestInstance } from "react-test-renderer";
import type { PanResponderCallbacks } from "react-native";
import { animatedNative } from "./animated-native.ts";

/** Each animation started, with the value it moves and whether it is driven natively. */
export const started: { value: object; native: boolean }[] = [];

export function swipeBackNative() {
  const motion = animatedNative();
  const animate = (
    value: InstanceType<typeof motion.Animated.Value>,
    { toValue, useNativeDriver }: { toValue: number; useNativeDriver: boolean },
  ) => ({
    start(done?: (result: { finished: boolean }) => void) {
      started.push({ value, native: useNativeDriver });
      value.setValue(toValue);
      done?.({ finished: true });
    },
    stop: () => {},
  });
  return {
    ...motion,
    Animated: { ...motion.Animated, timing: animate, spring: animate },
    Easing: { ...motion.Easing, out: (easing: unknown) => easing, cubic: (value: number) => value },
    PanResponder: {
      create: (callbacks: PanResponderCallbacks) => ({ panHandlers: callbacks }),
    },
    StyleSheet: {
      absoluteFill: { position: "absolute", top: 0, bottom: 0, right: 0, left: 0 },
      hairlineWidth: 1,
    },
  };
}

export function swipeHandlers(root: ReactTestInstance) {
  return root.findAll(
    (node) =>
      typeof node.type === "string" &&
      typeof node.props.onMoveShouldSetPanResponderCapture === "function",
  );
}

export async function startSwipe(
  front: ReactTestInstance,
  {
    x = 8,
    dx = 18,
    dy = 0,
    width = 390,
    at = 120,
    touches = 1,
  }: {
    x?: number;
    dx?: number;
    dy?: number;
    width?: number;
    at?: number;
    touches?: number;
  } = {},
) {
  const move = { numberActiveTouches: touches };
  const event = (dx: number, dy: number, at: number) => ({
    nativeEvent: {
      pageX: x + dx,
      pageY: 240 + dy,
      timestamp: at,
      touches: Array.from({ length: touches }, () => ({})),
    },
  });
  let captured = false;
  await act(async () => front.parent!.props.onLayout({ nativeEvent: { layout: { width } } }));
  await act(async () => {
    captured = front.props.onStartShouldSetPanResponderCapture(event(0, 0, 0));
    if (captured) throw new Error("a touch at rest was captured");
    captured = front.props.onMoveShouldSetPanResponderCapture(event(dx, dy, at), move);
    if (captured) front.props.onPanResponderGrant(event(dx, dy, at), move);
  });
  return {
    captured,
    move: async (dx: number, at: number) =>
      act(async () => front.props.onPanResponderMove(event(dx, 0, at), move)),
    release: async (dx: number, at = 400) =>
      act(async () => front.props.onPanResponderRelease(event(dx, 0, at), move)),
    terminate: async () => act(async () => front.props.onPanResponderTerminate()),
  };
}
