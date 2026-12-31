// A Claude Code and a Codex launcher on a Windows PC that Clawtrate doesn't start (#5684), against
// approved baselines, dark, at 1440 and at phone width: setup, Providers and the card of a run that
// found no program; and a Claude Code that starts and ends with an error (#8989), in setup and
// Providers. The agents' rows are as the engine's client folds them.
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
import { agentRow, agents, answers, calls, firstRun, release, row } from "./first-run-helpers.ts";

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

/** Claude Code on that PC, there and not starting; `same`: Check again found that very copy. */
const broken = (same = false): EngineAgent =>
  row("claude", "unchecked", {
    canInstall: false,
    canSignIn: false,
    installCommand: LINES.claude,
    doesntStart: true,
    ...(same && { sameCopy: true }),
  });

/** The next look at `agent` there runs: its row says so alone, and its account keeps what it had. */
const looking = (page: Page, rows: EngineAgent[], agent: "claude" | "codex") =>
  agents(
    page,
    rows.map((each) =>
      each.agent === agent ? row(agent, "looking", { canInstall: false }) : each,
    ),
    PC,
  );

/** Settings, Providers on that PC, with each row's own subscription as the engine's client has it. */
async function openProviders(page: Page, rows: EngineAgent[]) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
  await agents(page, rows, PC);
  await page.evaluate((rows) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        ...{ status: "ready", error: null },
        accounts: rows.map(({ agent, state: found, launcherRefused, doesntStart }) => ({
          ...{ id: `${agent}:${agent}`, provider: agent, label: "Default", type: null },
          status: found === "ready" ? "ok" : found === "unchecked" ? found : "not-found",
          expiresAt: null,
          kind: "subscription" as const,
          ...{ made: null, keptBy: null, logoutSupported: false, subscription: agent },
          ...(launcherRefused && { launcherRefused }),
          ...(doesntStart && { doesntStart }),
        })),
      },
    }));
  }, rows);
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

    test("#5684: setup says a copy was found that can't be started, above the command that installs one and Check again", async ({
      page,
    }) => {
      await firstRun(page, [there("claude"), there("codex")], PC);
      for (const [agent, name] of [
        ["claude", "Claude Code"],
        ["codex", "Codex"],
      ] as const) {
        const shown = agentRow(page, agent);
        await expect(shown.locator(".fr-line").first()).toHaveText(
          `Clawtrate found ${name} on this PC but can't start this copy.`,
        );
        await expect(shown.getByRole("button")).toHaveText(["Copy", "Check again"]);
        await expect(shown.locator("code")).toBeVisible();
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
      const rows = [row("claude", "ready"), there("codex")];
      const settings = await openProviders(page, rows);
      const codex = settings.locator(".sp-row").filter({ hasText: "ChatGPT plan" });
      const line =
        "Works with any ChatGPT plan, even the free one. Clawtrate can't start the copy on this PC.";
      await expect(codex).toContainText(line);
      await looking(page, rows, "codex");
      await expect(codex).toContainText(line);
      await agents(page, rows, PC);
      await picture(page, `cannot-start-providers-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Set up Codex" }).click();
      await expect(agentRow(page, "codex")).toContainText("can't start this copy");
    });

    test("#5684: Providers with no subscription says it too", async ({ page }) => {
      const rows = [there("claude", false), there("codex")];
      const settings = await openProviders(page, rows);
      const lines = settings.getByTestId("no-subscriptions").locator(".sp-line");
      const says = [
        "Needs a paid Claude plan. Not on this PC.",
        "Works with any ChatGPT plan, even the free one. Clawtrate can't start the copy on this PC.",
      ];
      await expect(lines).toHaveText(says);
      await looking(page, rows, "codex");
      await expect(lines).toHaveText(says);
    });

    test("#8989: setup says that Claude Code doesn't start, above the command that installs it again, and Check again that finds the same copy says so", async ({
      page,
    }) => {
      await firstRun(page, [broken(), row("codex", "ready")], PC);
      const shown = agentRow(page, "claude");
      await expect(shown.locator(".fr-line")).toHaveText([
        "Claude Code is installed, but it doesn't start.",
        "Run this in PowerShell to install it again, then press Check again.",
      ]);
      await expect(shown.locator("code")).toHaveText(LINES.claude);
      await expect(shown.getByRole("button")).toHaveText(["Copy", "Check again", "Get help"]);
      await picture(page, `does-not-start-setup-dark-${size.name}.png`);
      // As the engine answers it: the row says that a look runs before it says what it found.
      await answers(page, { refreshAccounts: "hold" });
      await shown.getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
      await looking(page, [broken(), row("codex", "ready")], "claude");
      await release(page, "refreshAccounts", undefined);
      await agents(page, [broken(true), row("codex", "ready")], PC);
      await expect(shown.getByRole("status")).toHaveText(
        "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.",
      );
    });

    test("#8989: Providers says that Claude Code doesn't start, and Set up opens its command there", async ({
      page,
    }) => {
      const settings = await openProviders(page, [broken(), row("codex", "ready")]);
      const line = settings.getByText("Claude Code is installed, but it doesn't start.");
      await expect(line).toBeVisible();
      // Whole, on a phone too: its end is what it says.
      expect(
        await line.evaluate((at) => at.parentElement!.scrollWidth <= at.parentElement!.clientWidth),
      ).toBe(true);
      await picture(page, `does-not-start-providers-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Set up Claude Code" }).click();
      await expect(agentRow(page, "claude").locator("code")).toHaveText(LINES.claude);
    });

    for (const [says, found, buttons, name] of [
      [
        "Claude Code is installed, but it doesn't start.",
        broken(),
        ["Copy", "Check again", "Get help"],
        "does-not-start",
      ],
      [
        "Couldn't check Claude Code.",
        { ...broken(), doesntStart: undefined },
        ["Check again", "Get help"],
        "not-checked",
      ],
    ] as const)
      test(`#8989: Sign in under a failed run says "${says}", with what a person can do`, async ({
        page,
      }) => {
        await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
        await expect(page.getByTestId("turn-error")).toBeVisible();
        await answers(page, { refreshAccounts: undefined });
        await signedOutRun(page, [row("claude", "not-signed-in")], "not-signed-in");
        await page.getByTestId("agent-missing").getByRole("button", { name: "Sign in" }).click();
        await agents(page, [found as EngineAgent], PC);
        const shown = page.getByTestId("run-sign-in").locator(".fr-card");
        await expect(shown.getByRole("status")).toHaveText(says);
        await expect(shown.getByRole("button")).toHaveText([...buttons]);
        await picture(page, `${name}-run-dark-${size.name}.png`);
      });

    test("#8989: Sign in under a failed run says the old copy is still found only after a check that was answered", async ({
      page,
    }) => {
      const still =
        "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.";
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await answers(page, { refreshAccounts: undefined });
      await signedOutRun(page, [row("claude", "not-signed-in")], "not-signed-in");
      await page.getByTestId("agent-missing").getByRole("button", { name: "Sign in" }).click();
      await agents(page, [broken(true)], PC);
      const shown = page.getByTestId("run-sign-in").locator(".fr-card");
      const again = shown.getByRole("button", { name: "Check again" });
      await answers(page, { refreshAccounts: "refuse" });
      await again.click();
      await expect.poll(() => calls(page)).toHaveLength(1);
      await expect(again).toBeVisible();
      await expect(shown).not.toContainText(still);
      await answers(page, { refreshAccounts: undefined });
      await again.click();
      await expect(shown).toContainText(still);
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
      await looking(page, [there("claude")], "claude");
      await expect(card.locator(".fr-line").first()).toHaveText(
        "Clawtrate can't start Claude Code on this PC.",
      );
      await signedOutRun(page, [there("claude", false)], "not-found");
      await agents(page, [there("claude", false)], PC);
      await expect(card.locator(".fr-line").first()).toHaveText("Claude Code isn't on this PC.");
      // A program found since the run says nothing of a launcher.
      const found = row("claude", "not-signed-in", { canInstall: false });
      await signedOutRun(page, [found], "not-found");
      await agents(page, [found], PC);
      await expect(card.locator(".fr-line").first()).toHaveText("Claude Code isn't on this PC.");
    });
  });
}
