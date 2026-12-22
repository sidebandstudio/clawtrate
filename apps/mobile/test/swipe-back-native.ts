import { act, type ReactTestInstance } from "react-test-renderer";
import { expect } from "vitest";
import { animatedNative } from "./animated-native.ts";
import { gestureStates, State } from "./gesture-native.ts";

export function swipeBackNative() {
  return {
    ...animatedNative(),
    StyleSheet: {
      absoluteFill: { position: "absolute", top: 0, bottom: 0, right: 0, left: 0 },
      hairlineWidth: 1,
    },
  };
}

/** Each page that a back swipe can leave now: the view that slides, inside its detector. */
export function swipeHandlers(root: ReactTestInstance) {
  return root.findAll(
    (node) =>
      typeof node.type === "string" &&
      typeof node.props.onAccessibilityEscape === "function" &&
      (node.parent?.type as unknown) === "GestureDetector",
  );
}

// Clear of the tag row-gestures.ts uses.
let tags = 100;

export async function startSwipe(
  front: ReactTestInstance,
  {
    x = 8,
    dx = 18,
    dy = 0,
    width = 390,
    touches = 1,
  }: {
    x?: number;
    dx?: number;
    dy?: number;
    width?: number;
    touches?: number;
  } = {},
) {
  const handlerTag = ++tags;
  // The detector gets a new gesture on each render, with the page's latest width and callbacks.
  const gesture = () => front.parent!.props.gesture;
  const event = (dx: number, dy: number, count = touches) => ({
    handlerTag,
    state: gestureStates.get(handlerTag) ?? State.UNDETERMINED,
    allTouches: Array.from({ length: count }, () => ({ absoluteX: x + dx, absoluteY: 240 + dy })),
  });
  const end = (dx: number, velocityX: number, canceled: boolean) =>
    act(async () => gesture().onDeactivate({ absoluteX: x + dx, velocityX, canceled }));
  await act(async () =>
    front.parent!.parent!.props.onLayout({ nativeEvent: { layout: { width } } }),
  );
  await act(async () => {
    gesture().onTouchesDown(event(0, 0));
    gesture().onTouchesMove(event(dx, dy));
    if (gestureStates.get(handlerTag) === State.ACTIVE) gesture().onActivate({ absoluteX: x + dx });
  });
  return {
    captured: gestureStates.get(handlerTag) === State.ACTIVE,
    move: async (dx: number) => act(async () => gesture().onUpdate({ absoluteX: x + dx })),
    release: async (dx: number, velocityX = 0) => end(dx, velocityX, false),
    cancel: async () => end(dx, 0, true),
    // The handler deactivates the gesture, and ends it as it would.
    secondFinger: async () => {
      await act(async () => gesture().onTouchesDown(event(dx, 0, 2)));
      expect(gestureStates.get(handlerTag)).toBe(State.END);
      await end(dx, 0, false);
    },
  };
}
