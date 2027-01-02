// The page of a routine whose last run found its bot's agent program missing: why, and Set up, which
// opens setup at that program. The fixture's routines are made up.
import { test, type Page } from "@playwright/test";
import type { GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, settle, SIZES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

/** Codex isn't on this Mac, where Otto runs on it, and the last run of each routine failed for that. */
const withoutCodex = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: { type: string }): Promise<object> };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = async (command) => {
      const answer = await invoke(command);
      if (command.type !== "readRoutineRuns") return answer;
      const { runs } = answer as { runs: { status: string }[] };
      const missing = { failure: "not-found", elsewhere: false, error: "spawn codex ENOENT" };
      return {
        ...answer,
        runs: runs.map((run) => (run.status === "error" ? { ...run, ...missing } : run)),
      };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      engineAgents: [
        {
          ...{ agent: "codex" as const, state: "not-found" as const, canInstall: true },
          ...{ canSignIn: true, installCommand: null, installing: false, installUnfinished: false },
          ...{ signingIn: false, lastSignIn: null, canAskFirst: true },
        },
      ],
      accounts: {
        ...state.accounts,
        accounts: [
          {
            ...{ id: "codex:codex", provider: "codex", label: "Default", type: null },
            ...{ status: "not-found", expiresAt: null, kind: "subscription", made: null },
            ...{ keptBy: null, logoutSupported: false, subscription: "codex" },
          } as GatewayAccount,
        ],
        bindings: state.accounts.bindings.map((each) =>
          each.botId === "otto" ? { ...each, provider: "codex", account: "codex:codex" } : each,
        ),
      },
    }));
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`A routine whose agent program is missing at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));

    test("#9592: its page says so and has Set up, which opens setup at that program", async ({
      page,
    }) => {
      await page.goto(`/?scene=main&theme=dark&access=admin&routines=on`);
      await page.locator(".app").waitFor();
      await onEngine(page);
      await withoutCodex(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view
        .getByTestId("routine-row")
        .getByRole("button", { name: /^Nightly backup check, Otto/u })
        .click();
      await page.getByRole("button", { name: "Runs and details", exact: true }).click();
      const state = view.getByTestId("routine-state");
      await expect(state).toContainText(
        "The last run failed. The agent program isn't on this Mac.",
      );
      const setUp = state.getByRole("button", { name: "Set up", exact: true });
      await expect(setUp).toBeInViewport({ ratio: 1 });
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(view).toHaveScreenshot(`routine-set-up-dark-${size.name}.png`);
      await setUp.click();
      await expect(page.getByTestId("first-run")).toContainText("Codex");
    });
  });
