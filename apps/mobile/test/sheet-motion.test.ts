// How every sheet on iPhone comes and goes (`sheetAnimation` in components/motion.ts): with iOS's
// Reduce Motion on, a fade; with it off, a slide; and a fade until iOS has said which.

import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { sheetAnimation, useReduceMotion } from "../src/components/motion.ts";
import { deferred } from "../../../packages/core/test/fake-gateway.ts";

const native = vi.hoisted(() => ({ answer: Promise.resolve(false) }));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: () => native.answer,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));

function Sheet() {
  return createElement("Modal", { animationType: sheetAnimation(useReduceMotion(true)) });
}

async function shown(reduce: boolean) {
  const answer = deferred<boolean>();
  native.answer = answer.promise;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(Sheet));
  });
  const animation = () => renderer.root.findByType("Modal" as never).props.animationType;
  const before = animation();
  await act(async () => answer.resolve(reduce));
  return { before, after: animation() };
}

describe("a sheet on iPhone", () => {
  it("fades with Reduce Motion on", async () => {
    expect(sheetAnimation(true)).toBe("fade");
    expect(await shown(true)).toEqual({ before: "fade", after: "fade" });
  });

  it("slides with Reduce Motion off, once iOS has said so", async () => {
    expect(sheetAnimation(false)).toBe("slide");
    expect(await shown(false)).toEqual({ before: "fade", after: "slide" });
  });
});
