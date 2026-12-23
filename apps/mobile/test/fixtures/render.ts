import type { ReactElement } from "react";
import { act, create, type ReactTestRenderer, type TestRendererOptions } from "react-test-renderer";
import { onTestFinished, vi } from "vitest";
import { sleep } from "./waits.ts";

/** Keep the frame clock in place until every screen has cancelled its pending callbacks. */
export function stubAnimationFrames() {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  onTestFinished(() => void vi.unstubAllGlobals());
}

/** A screen stops observing its client before the client's own cleanup runs. */
export async function mount(tree: ReactElement, options?: TestRendererOptions) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree, options);
  });
  onTestFinished(async () => {
    await act(async () => renderer.unmount());
  });
  return renderer;
}

/** Let React draw each update before looking for its result on screen. */
export async function waitForScreen(check: () => boolean) {
  for (let left = 400; !check(); left -= 1) {
    if (left <= 0) throw new Error("condition not met in time");
    await act(() => sleep(10));
  }
}
