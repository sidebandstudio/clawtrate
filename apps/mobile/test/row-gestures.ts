import { useRef } from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { expect, vi } from "vitest";

export const splash = vi.fn((to: number) => to);
export const scrollOffset = vi.fn((_ref: unknown) => ({ value: 0 }));
const activate = vi.fn();

vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: "GestureDetector",
  usePanGesture: (config: object) => config,
  GestureStateManager: { activate },
  State: { ACTIVE: 4 },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "Animated.View" },
  useSharedValue: (value: unknown) =>
    useRef({
      value,
      set(next: unknown) {
        this.value = next;
      },
      modify(change: (current: unknown) => unknown) {
        this.value = change(this.value);
      },
    }).current,
  useAnimatedStyle: (style: () => object) => style(),
  useAnimatedRef: () => useRef(() => {}).current,
  useScrollOffset: scrollOffset,
  clamp: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)),
  withSpring: (to: number) => to,
  withTiming: splash,
  Easing: { inOut: (ease: unknown) => ease, ease: () => {} },
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

export function rowGesture(renderer: ReactTestRenderer, testID: string) {
  return renderer.root.find(
    (node) =>
      (node.type as unknown) === "GestureDetector" &&
      node.findAll((inner) => inner.props.testID === testID).length > 0,
  ).props.gesture;
}

export async function swipeRow(
  renderer: ReactTestRenderer,
  testID: string,
  dx = -120,
  canceled = false,
) {
  const gesture = rowGesture(renderer, testID);
  const touch = (absoluteX: number) => ({
    handlerTag: 1,
    allTouches: [{ absoluteX, absoluteY: 100 }],
  });
  activate.mockClear();
  gesture.onTouchesDown(touch(300));
  const absoluteX = 300 + dx;
  gesture.onTouchesMove(touch(absoluteX));
  expect(activate).toHaveBeenCalledWith(1);
  await act(async () => {
    gesture.onActivate();
    gesture.onUpdate({ absoluteX });
    gesture.onDeactivate({ absoluteX, velocityX: 0, canceled });
  });
}
