import type { Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";

/** The engine has an update. Only the named command gets the compatibility refusal. */
export async function olderEngine(page: Page, type: string, reason: string, owner = true) {
  await page.evaluate(
    ({ type, reason, owner }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: {
          setState(next: (state: ClawtrateState) => ClawtrateState): void;
          invoke(command: { type: string }): Promise<unknown>;
        };
      };
      fixture.setState((state) => {
        // The engine inside the app updates with the app. This one has an update of its own.
        const { bundledEngine: _inApp, ...connection } = state.connection;
        return {
          ...state,
          connection: {
            ...connection,
            computer: "this Mac",
            serverVersion: "9.0.0",
            ...(!owner && { cantRunComputer: true as const }),
          },
          engineUpdate: { phase: "available", current: "9.0.0", newest: "9.1.0" },
        };
      });
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === type) throw new Error(reason);
        return invoke(command);
      };
    },
    { type, reason, owner },
  );
}
