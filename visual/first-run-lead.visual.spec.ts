// The first sentence of the engine's first-run page while an agent is set up: the fixture's
// connection is made the engine owner's, and its agents' rows are given in the order a setup
// brings them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, SIZES } from "./fixture.ts";

const row = (
  agent: EngineAgent["agent"],
  state: EngineAgent["state"],
  more: Partial<EngineAgent> = {},
): EngineAgent => ({
  agent,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});

const agents = (page: Page, rows: EngineAgent[]) =>
  page.evaluate((rows) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this Mac",
        scopes: ["read", "operate", "manage", "owner"],
      },
      engineAgents: rows,
    }));
  }, rows);

test.describe("The first run's first sentence", () => {
  test.use(contextFor(SIZES[0]!));

  test("#5255: the welcome keeps its first sentence from Set up until Claude Code is ready", async ({
    page,
  }) => {
    const plans = "Your bots run on your own Claude or ChatGPT plan. Set up the one you have.";
    await openFixture(page, "scene=first-bot&access=admin&accounts=none");
    const shown = page.getByTestId("first-run");
    const claude = shown.locator('[data-agent="claude"].fr-agent');
    for (const given of [
      row("claude", "not-found"),
      row("claude", "not-found", { installing: true }),
      row("claude", "not-signed-in"),
      row("claude", "not-signed-in", { signingIn: true }),
      row("claude", "not-signed-in", { lastSignIn: "not-finished" }),
      row("claude", "looking"),
    ]) {
      await agents(page, [given, row("codex", "not-found")]);
      await expect(claude).toHaveAttribute("data-state", given.state);
      await expect(shown.getByText(plans)).toBeVisible();
    }
    await agents(page, [row("claude", "ready"), row("codex", "not-found")]);
    await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeEnabled();
    await expect(shown.getByText(plans)).toHaveCount(0);
    // Check again on the other row: every row is looked at anew, and the sentence holds still.
    await agents(page, [row("claude", "looking"), row("codex", "looking")]);
    await expect(claude).toHaveAttribute("data-state", "looking");
    await expect(shown.getByText(plans)).toHaveCount(0);
  });
});
