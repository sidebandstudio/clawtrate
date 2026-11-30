import { act, type ReactTestInstance } from "react-test-renderer";
import type { PanResponderCallbacks } from "react-native";

export function swipeBackNative() {
  class Value {
    value: number;
    constructor(value: number) {
      this.value = value;
    }
    setValue(value: number) {
      this.value = value;
    }
    interpolate(config: object) {
      return config;
    }
  }
  const animate = (value: Value, { toValue }: { toValue: number }) => ({
    start(done: (result: { finished: boolean }) => void) {
      value.setValue(toValue);
      done({ finished: true });
    },
  });
  return {
    Animated: { View: "AnimatedView", Value, timing: animate, spring: animate },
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
