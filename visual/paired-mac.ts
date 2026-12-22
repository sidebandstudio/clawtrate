import type { Page } from "@playwright/test";
import type { Fixture } from "./link-chips-helpers.ts";

/** A manager on another Mac. The older engine gives no Mac capability. */
export async function pairedMac(
  page: Page,
  access: "manager" | "older" | "read" = "manager",
  name = "Studio Mac",
) {
  await page.evaluate(
    ({ access, name }) => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: name,
          gatewayName: name,
          macComputer: access !== "older",
          scopes: access === "read" ? ["read"] : ["read", "operate", "manage"],
        },
      }));
    },
    { access, name },
  );
}
