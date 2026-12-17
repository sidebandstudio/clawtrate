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
// Reanimated and worklets share one stand-in (vitest.config.ts), so this mock covers both, and a
// separate worklets mock would replace Reanimated's exports too.
vi.mock("react-native-reanimated", async (load) => ({
  ...(await load<object>()),
  default: { View: "Animated.View" },
  useSharedValue: (value: unknown) =>
    useRef({
      value,
      get() {
        return this.value;
      },
      set(next: unknown) {
        this.value = next;
      },
    }).current,
  useAnimatedRef: () => useRef(() => {}).current,
  useScrollOffset: scrollOffset,
  clamp: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)),
  withSpring: (to: number) => to,
  withTiming: splash,
}));

export async function swipeRow(renderer: ReactTestRenderer, testID: string) {
  const { gesture } = renderer.root.find(
    (node) =>
      (node.type as unknown) === "GestureDetector" &&
      node.findAll((inner) => inner.props.testID === testID).length > 0,
  ).props;
  const touch = (absoluteX: number) => ({
    handlerTag: 1,
    allTouches: [{ absoluteX, absoluteY: 100 }],
  });
  activate.mockClear();
  gesture.onTouchesDown(touch(300));
  gesture.onTouchesMove(touch(180));
  expect(activate).toHaveBeenCalledWith(1);
  await act(async () => {
    gesture.onActivate();
    gesture.onUpdate({ absoluteX: 180 });
    gesture.onDeactivate({ absoluteX: 180, velocityX: 0, canceled: false });
  });
}
