// A Claude Code and a Codex launcher on a Windows PC that Clawtrate doesn't start (#5684), against
// approved baselines, dark, at 1440 and at phone width: setup, Providers and the card of a run that
// found no program. The agents' rows are as the engine's client folds them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent } from "../packages/core/src/index.ts";
import { signedOutRun } from "./engine-subscriptions.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { agentRow, agents, answers, calls, firstRun, row } from "./first-run-helpers.ts";

const PC = "this PC";
const LINES = {
  claude: "irm https://claude.ai/install.ps1 | iex",
  codex: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
};

/** The agent on that PC: its launcher found and not started, or, not `refused`, nothing there. */
const there = (agent: "claude" | "codex", refused = true): EngineAgent =>
  row(agent, "not-found", {
    canInstall: false,
    canSignIn: false,
    installCommand: LINES[agent],
    ...(refused && { launcherRefused: true }),
  });

/** Settings, Providers on that PC, with both agents' own subscriptions as the engine has them. */
async function openProviders(page: Page, rows: EngineAgent[], accounts: boolean) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
  await agents(page, rows, PC);
  await page.evaluate(
    ({ rows, accounts }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          ...{ status: "ready", error: null },
          accounts: (accounts ? rows : []).map(({ agent, launcherRefused }) => ({
            ...{ id: `${agent}:${agent}`, provider: agent, label: "Default", type: null },
            ...{ status: "not-found", expiresAt: null, kind: "subscription" as const },
            ...{ made: null, keptBy: null, logoutSupported: false, subscription: agent },
            ...(launcherRefused && { launcherRefused }),
          })),
        },
      }));
    },
    { rows, accounts },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Providers/ })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText("Providers");
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A launcher Clawtrate can't start, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5684: setup says a copy was found that can't be started, with Get, Check again and the maker's command", async ({
      page,
    }) => {
      await firstRun(page, [there("claude"), there("codex")], PC);
      for (const [agent, name, maker] of [
        ["claude", "Claude Code", "Anthropic"],
        ["codex", "Codex", "OpenAI"],
      ] as const) {
        const shown = agentRow(page, agent);
        await expect(shown.locator(".fr-line").first()).toHaveText(
          `Clawtrate found ${name} on this PC but can't start this copy. Install ${name} from ${maker}, then press Check again.`,
        );
        await expect(shown.getByRole("button")).toHaveText([`Get ${name}`, "Check again"]);
        await expect(shown.locator("code")).toHaveText(LINES[agent]);
      }
      await picture(page, `cannot-start-setup-dark-${size.name}.png`);
      await agentRow(page, "codex").getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
      // The launcher gone, the words are the ones for no program at all.
      await agents(page, [there("claude", false), there("codex", false)], PC);
      for (const agent of ["claude", "codex"])
        await expect(agentRow(page, agent).locator(".fr-line").first()).toHaveText(
          "Clawtrate can't install it on this PC.",
        );
    });

    test("#5684: Providers says it on the agent's own row, whose Set up opens setup there", async ({
      page,
    }) => {
      const rows = [there("claude", false), there("codex")];
      const settings = await openProviders(page, rows, true);
      const line = (name: string) =>
        settings
          .getByTestId("providers")
          .getByRole("listitem")
          .filter({ hasText: name })
          .locator(".sp-line");
      await expect(line("Codex")).toHaveText(
        "Works with any ChatGPT plan, even the free one. Clawtrate can't start the copy on this PC.",
      );
      await expect(line("Claude Code")).toHaveText("Needs a paid Claude plan. Not on this PC.");
      await picture(page, `cannot-start-providers-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Set up Codex" }).click();
      await expect(agentRow(page, "codex")).toContainText("can't start this copy");
    });

    test("#5684: Providers with no subscription says it too", async ({ page }) => {
      const settings = await openProviders(page, [there("claude", false), there("codex")], false);
      await expect(settings.getByTestId("no-subscriptions").locator(".sp-line")).toHaveText([
        "Needs a paid Claude plan. Not on this PC.",
        "Works with any ChatGPT plan, even the free one. Clawtrate can't start the copy on this PC.",
      ]);
    });

    test("#5684: the card of a run that found no program says it, and Set up opens setup there", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await answers(page, { refreshAccounts: undefined });
      await signedOutRun(page, [there("claude")], "not-found");
      await agents(page, [there("claude")], PC);
      const card = page.getByTestId("agent-missing");
      await expect(card.locator(".fr-line").first()).toHaveText(
        "Clawtrate can't start Claude Code on this PC.",
      );
      await expect(card.getByRole("button")).toHaveText(["Set up", "Get help"]);
      await picture(page, `cannot-start-card-dark-${size.name}.png`);
      await agents(page, [there("claude", false)], PC);
      await expect(card.locator(".fr-line").first()).toHaveText("Claude Code isn't on this PC.");
      // A program found since the run says nothing of a launcher.
      await agents(page, [{ ...there("claude"), state: "not-signed-in" }], PC);
      await expect(card.locator(".fr-line").first()).toHaveText("Claude Code isn't on this PC.");
    });
  });
}
