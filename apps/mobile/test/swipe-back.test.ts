import { Animated } from "react-native";
import { createElement } from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SwipeBack } from "../src/components/SwipeBack.tsx";
import { backOffset, endsBack, isBackSwipe } from "../src/presentation/swipe.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";

const native = vi.hoisted(() => ({ reduce: true }));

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
  await swipe.move(225, 300);
  await swipe.release(225);
}

afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
  native.reduce = true;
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
      const spring = vi.spyOn(Animated, "spring");
      const timing = vi.spyOn(Animated, "timing");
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
      expect((await startSwipe(front, { dx: 45 })).captured).toBe(true);
      const previous = host(tree.root, "Previous")[0]!;
      expect(previous.parent!.props.accessibilityElementsHidden).toBe(true);
      expect(previous.parent!.props.pointerEvents).toBe("none");
      // Without the parallax the layer still sets its shift, back to 0 (#3217).
      expect(previous.parent!.props.style.at(-1).transform[0].translateX === 0).toBe(reduce);
      expect(front.props.style.transform[0].translateX.value).toBe(45);
      await act(async () => front.props.onPanResponderTerminate());
      expect(back).not.toHaveBeenCalled();
      expect(host(tree.root, "Previous")).toHaveLength(0);
      const short = await startSwipe(front, { dx: 25 });
      await short.release(25);
      expect(back).not.toHaveBeenCalled();
      expect(front.props.style.transform[0].translateX.value).toBe(0);
      await goBack(front);
      expect(back).toHaveBeenCalledOnce();
      await press(front, "onAccessibilityEscape");
      expect(back).toHaveBeenCalledTimes(2);
      expect(spring).toHaveBeenCalledTimes(reduce ? 0 : 2);
      expect(timing).toHaveBeenCalledTimes(reduce ? 0 : 1);
      spring.mockRestore();
      timing.mockRestore();
    },
  );

  it.each(["the transfer is rejected", "a second finger lands"])(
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
      expect(front.props.style.transform[0].translateX.value).toBe(45);
      expect(host(root, "Previous")).toHaveLength(1);
      await act(async () => {
        if (interruption === "the transfer is rejected") front.props.onPanResponderReject?.();
        else front.props.onPanResponderStart?.({}, { numberActiveTouches: 2 });
      });
      expect(front.props.style.transform[0].translateX.value).toBe(0);
      expect(host(root, "Previous")).toHaveLength(0);
      expect(onPreview).toHaveBeenLastCalledWith(null);
      if (interruption === "a second finger lands") await swipe.release(250);
      expect(onBack).not.toHaveBeenCalled();
    },
  );
});
