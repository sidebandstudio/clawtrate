// How every sheet on iPhone comes and goes (`useSheetAnimation` in components/motion.ts): with
// iOS's Reduce Motion on, a fade; with it off, a slide; a fade until iOS has said which; and, once
// the app listens from its start (`keepSheetMotion`), a sheet that appears later knows at once.

import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { keepSheetMotion, useSheetAnimation } from "../src/components/motion.ts";
import { deferred } from "./fixtures/waits.ts";

const native = vi.hoisted(() => ({ answer: Promise.resolve(false) }));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: () => native.answer,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));

async function draw() {
  let first: string | undefined;
  function Sheet() {
    const animationType = useSheetAnimation();
    first ??= animationType;
    return createElement("Modal", { animationType });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(Sheet));
  });
  return {
    first,
    animation: () => renderer.root.findByType("Modal" as never).props.animationType,
    close: () => act(() => renderer.unmount()),
  };
}

async function shown(reduce: boolean) {
  const answer = deferred<boolean>();
  native.answer = answer.promise;
  const sheet = await draw();
  const before = sheet.animation();
  await act(async () => answer.resolve(reduce));
  const after = sheet.animation();
  await sheet.close();
  return { before, after };
}

describe("a sheet on iPhone", () => {
  it("fades with Reduce Motion on", async () => {
    expect(await shown(true)).toEqual({ before: "fade", after: "fade" });
  });

  it("#3778: with Reduce Motion off, a fade becomes a slide without an untracked React update", async () => {
    const errors = vi.spyOn(console, "error");
    try {
      expect(await shown(false)).toEqual({ before: "fade", after: "slide" });
      expect(errors.mock.calls.flat().filter((line) => /\bact\(/.test(String(line)))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("knows as it appears once the app listens from its start", async () => {
    for (const [reduce, animation] of [
      [false, "slide"],
      [true, "fade"],
    ] as const) {
      native.answer = Promise.resolve(reduce);
      const stop = keepSheetMotion();
      await native.answer;
      const sheet = await draw();
      expect(sheet.first).toBe(animation);
      await sheet.close();
      stop();
    }
  });
});
