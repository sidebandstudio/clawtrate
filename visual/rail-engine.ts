// The engine keeps no sidebar arrangement. Pins, sections and order belong to this device.
import type { Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";

export async function railOnEngine(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const folded = new WeakMap<object, ClawtrateState>();
    const fold = (state: ClawtrateState): ClawtrateState => {
      const known = folded.get(state);
      if (known) return known;
      const next: ClawtrateState = {
        ...state,
        sidebar: { status: "unknown", prefs: null },
      };
      folded.set(state, next);
      return next;
    };
    const getState = clawtrateFixture.getState.bind(clawtrateFixture);
    clawtrateFixture.getState = () => fold(getState());
    // A new snapshot, so what is already drawn is drawn again from the folded state.
    clawtrateFixture.setState((state) => ({ ...state }));
  });
}
