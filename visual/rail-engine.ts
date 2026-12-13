// The fixture made the engine's, for the rail: its one flag, the engine inside this app on this
// Mac with its owner (packages/engine-client/src/fold/connection.ts), and no arrangement of the
// bots kept for the user, since the engine keeps none: its state starts from the core's, whose
// `sidebar` is unknown, so pins, sections and the order are this device's own.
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
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          scopes: [...new Set([...state.connection.scopes, "owner"])],
        },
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
