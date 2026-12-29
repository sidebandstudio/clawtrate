// The first sentence of the engine's first-run page while an agent is set up, and what Skip for now
// leaves on home while a sign-in waits: the fixture's connection is made the engine owner's, and
// its agents' rows are given in the order a setup brings them.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, SIZES, THEMES } from "./fixture.ts";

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

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`Skip for now while a sign-in waits, at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#6650: home keeps the sign-in that waits, with Resume and Cancel, and starts no other (${size.name})`, async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      // Each start and stop is kept: the start is never answered, the stop is.
      await page.evaluate(() => {
        const host = window as unknown as {
          clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
          asked: string[];
        };
        const invoke = host.clawtrateFixture.invoke.bind(host.clawtrateFixture);
        host.asked = [];
        host.clawtrateFixture.invoke = (command) => {
          if (command.type !== "signInAgent" && command.type !== "stopAgentSignIn")
            return invoke(command);
          host.asked.push(command.type);
          return command.type === "signInAgent" ? new Promise(() => {}) : Promise.resolve();
        };
      });
      const asked = () => page.evaluate(() => (window as unknown as { asked: string[] }).asked);
      const none = { lastSignInId: null };
      const codex = row("codex", "not-signed-in", none);
      await agents(page, [row("claude", "not-signed-in", none), codex]);
      const shown = page.getByTestId("first-run");
      const claude = shown.locator('[data-agent="claude"].fr-agent');
      await claude.getByRole("button", { name: "Sign in" }).click();
      await agents(page, [row("claude", "not-signed-in", { ...none, signingIn: true }), codex]);
      await shown.getByRole("button", { name: "Skip for now" }).click();
      await expect(shown).toHaveCount(0);
      const home = page.getByRole("group", { name: "Claude Code", exact: true });
      await expect(home.getByRole("status")).toHaveText("Waiting for Claude Code");
      await picture(page, `first-run-skipped-waiting-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Resume" }).click();
      await expect(claude).toContainText("Waiting for Claude Code");
      expect(await asked()).toEqual(["signInAgent"]);
      await shown.getByRole("button", { name: "Skip for now" }).click();
      await home.getByRole("button", { name: "Cancel" }).click();
      await agents(page, [row("claude", "not-signed-in", none), codex]);
      await expect(home.getByRole("status")).toHaveText("You cancelled Claude Code's sign-in.");
      await expect(home.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Get started" })).toBeVisible();
      await picture(page, `first-run-skipped-cancelled-dark-${size.name}.png`);
      expect(await asked()).toEqual(["signInAgent", "stopAgentSignIn"]);
    });
  });

for (const size of [
  { name: "900", width: 900, height: 560 },
  ...SIZES.filter(({ phone }) => phone),
])
  for (const theme of THEMES)
    test.describe(`First setup at ${size.name} in ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#6452: the first agent replaces the introduction and the setup button stays in view (${theme}, ${size.name})`, async ({
        page,
      }) => {
        await openFixture(page, "scene=first-bot&access=admin&accounts=none", theme);
        await agents(page, [row("claude", "ready"), row("codex", "ready")]);
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => {
            const { gatewayId, target, connectedAt } = state.connection;
            return {
              ...state,
              accounts: {
                ...state.accounts,
                status: "ready",
                modelsStatus: "ready",
                readOn: { gatewayId, target, connectedAt },
                accounts: ["claude", "codex"].map((provider) => ({
                  id: `${provider}:${provider}`,
                  provider,
                  label: null,
                  type: null,
                  status: "ok",
                  expiresAt: null,
                  kind: "subscription" as const,
                  made: null,
                  keptBy: null,
                  logoutSupported: false,
                  plan: provider === "claude" ? "max" : "plus",
                })),
                models: ["claude", "codex"].map((provider) => ({
                  provider,
                  id: "default",
                  name: null,
                  available: true,
                  levels: [],
                  defaultLevel: null,
                })),
              },
            };
          });
        });
        const shown = page.getByTestId("first-run");
        const line = shown.locator(".fr-hero > p");
        await expect(line).toHaveText(
          "Your first bot runs on Claude Code, with Claude Max. Clawtrate keeps its chats on this Mac.",
        );
        await expect(line).toBeInViewport({ ratio: 1 });
        await expect(shown.getByRole("button", { name: "Set up your first bot" })).toBeInViewport({
          ratio: 1,
        });
        await picture(shown, `engine-first-run-answer-${theme}-${size.name}.png`);
        if (size.name === "900")
          expect(
            await line.evaluate((node) =>
              Math.round(
                node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight),
              ),
            ),
          ).toBeLessThanOrEqual(2);
      });
    });
