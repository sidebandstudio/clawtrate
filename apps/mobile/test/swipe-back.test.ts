import { createElement, Fragment, useState } from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackLayer, SwipeBack, type BackReveal } from "../src/components/SwipeBack.tsx";
import { backOffset, endsBack, isBackSwipe } from "../src/presentation/swipe.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";

const native = vi.hoisted(() => ({ reduce: true }));
// An animation ends on its value at once, and tells the page it finished, as the UI thread would.
const motion = vi.hoisted(() => {
  const run = (to: number, _config?: object, done?: (finished: boolean) => void) => {
    void Promise.resolve().then(() => done?.(true));
    return to;
  };
  return { spring: vi.fn(run), timing: vi.fn(run) };
});

vi.mock("react-native-reanimated", async (load) => ({
  ...(await load<object>()),
  withSpring: motion.spring,
  withTiming: motion.timing,
}));

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  useColorScheme: () => "light",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => native.reduce,
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const trees: ReactTestRenderer[] = [];

function host(node: ReactTestInstance, type: string) {
  return node.findAll((each) => (each.type as unknown) === type);
}

async function draw(element: ReturnType<typeof createElement>) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element);
  });
  trees.push(renderer);
  return renderer;
}

async function press(instance: ReactTestInstance, name = "onPress") {
  await act(async () => instance.props[name]());
}

async function goBack(front: ReactTestInstance, x = 8) {
  const swipe = await startSwipe(front, { x });
  expect(swipe.captured).toBe(true);
  await swipe.move(225);
  await swipe.release(225);
}

const shift = (node: ReactTestInstance) => node.props.style.at(-1).transform[0].translateX;

afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
  native.reduce = true;
  motion.spring.mockClear();
  motion.timing.mockClear();
});

describe("F-618: the left-edge back gesture", () => {
  it("recognizes a single rightward, sideways drag in the first 24 points only", () => {
    expect(isBackSwipe(24, 13, 0)).toBe(true);
    expect(isBackSwipe(25, 50, 0)).toBe(false);
    expect(isBackSwipe(-1, 50, 0)).toBe(false);
    expect(isBackSwipe(8, 12, 0)).toBe(false);
    expect(isBackSwipe(8, -70, 0)).toBe(false);
    expect(isBackSwipe(8, 50, -26)).toBe(false);
    expect(isBackSwipe(8, 50, 26)).toBe(false);
  });

  it("tracks and clamps the position, committing past half or on a rightward flick", () => {
    expect(backOffset(80, 390)).toBe(80);
    expect(backOffset(-5, 390)).toBe(0);
    expect(backOffset(420, 390)).toBe(390);
    expect(endsBack(195, 0, 390)).toBe(false);
    expect(endsBack(196, 0, 390)).toBe(true);
    expect(endsBack(50, 0.7, 390)).toBe(true);
    expect(endsBack(50, -0.7, 390)).toBe(false);
    expect(endsBack(2, 2, 390)).toBe(false);
  });

  it.each([false, true])(
    "tracks the finger with Reduce Motion %s, and calls Back once",
    async (reduce) => {
      native.reduce = reduce;
      const back = vi.fn();
      const tap = vi.fn();
      const tree = await draw(
        createElement(SwipeBack, {
          page: "front",
          onBack: back,
          preview: createElement("Previous"),
          children: createElement("Edge", { onPress: tap }),
        }),
      );
      const front = swipeHandlers(tree.root)[0]!;
      const edge = host(tree.root, "Edge")[0]!;
      expect((await startSwipe(front, { dx: 0 })).captured).toBe(false);
      await press(edge);
      expect(tap).toHaveBeenCalledOnce();
      expect((await startSwipe(front, { x: 26 })).captured).toBe(false);
      expect((await startSwipe(front, { touches: 2 })).captured).toBe(false);
      expect((await startSwipe(front, { dx: 4, dy: 22 })).captured).toBe(false);
      const held = await startSwipe(front, { dx: 45 });
      expect(held.captured).toBe(true);
      const previous = host(tree.root, "Previous")[0]!;
      expect(previous.parent!.props.accessibilityElementsHidden).toBe(true);
      expect(previous.parent!.props.pointerEvents).toBe("none");
      // Without the parallax the layer still sets its shift, back to 0 (#3217).
      expect(previous.parent!.props.style.at(-1).transform[0].translateX === 0).toBe(reduce);
      expect(shift(front)).toBe(45);
      await held.cancel();
      expect(back).not.toHaveBeenCalled();
      expect(host(tree.root, "Previous")).toHaveLength(0);
      const short = await startSwipe(front, { dx: 25 });
      await short.release(25);
      expect(back).not.toHaveBeenCalled();
      expect(shift(front)).toBe(0);
      await goBack(front);
      expect(back).toHaveBeenCalledOnce();
      await press(front, "onAccessibilityEscape");
      expect(back).toHaveBeenCalledTimes(2);
      expect(motion.spring).toHaveBeenCalledTimes(reduce ? 0 : 2);
      expect(motion.timing).toHaveBeenCalledTimes(reduce ? 0 : 1);
    },
  );

  it.each(["the system cancels it", "a second finger lands"])(
    "resets the drag when %s",
    async (interruption) => {
      const onBack = vi.fn();
      const onPreview = vi.fn();
      const { root } = await draw(
        createElement(SwipeBack, {
          page: "front",
          onBack,
          onPreview,
          preview: createElement("Previous"),
          children: createElement("Current"),
        }),
      );
      const front = swipeHandlers(root)[0]!;
      const swipe = await startSwipe(front, { dx: 45 });
      expect(swipe.captured).toBe(true);
      expect(shift(front)).toBe(45);
      expect(host(root, "Previous")).toHaveLength(1);
      if (interruption === "the system cancels it") await swipe.cancel();
      else await swipe.secondFinger();
      expect(shift(front)).toBe(0);
      expect(host(root, "Previous")).toHaveLength(0);
      expect(onPreview).toHaveBeenLastCalledWith(null);
      expect(onBack).not.toHaveBeenCalled();
    },
  );
});

it.each([false, true])(
  "#3275: a back layer's slide returns to zero after a swipe, with Reduce Motion %s",
  async (reduce) => {
    native.reduce = reduce;
    const onBack = vi.fn();
    function Pages() {
      const [reveal, setReveal] = useState<BackReveal | null>(null);
      return createElement(
        Fragment,
        null,
        createElement(BackLayer, { reveal, children: createElement("Overview") }),
        createElement(SwipeBack, {
          page: "detail",
          onBack,
          onPreview: setReveal,
          children: createElement("Detail"),
        }),
      );
    }
    const { root } = await draw(createElement(Pages));
    const front = swipeHandlers(root)[0]!;
    const layer = () => host(root, "Overview")[0]!.parent!;
    const short = await startSwipe(front, { dx: 45 });
    expect(shift(layer()) === 0).toBe(reduce);
    await short.release(45);
    expect(shift(layer())).toBe(0);
    await goBack(front);
    expect(onBack).toHaveBeenCalledOnce();
    expect(shift(layer())).toBe(0);
    expect(shift(front)).toBe(0);
  },
);
