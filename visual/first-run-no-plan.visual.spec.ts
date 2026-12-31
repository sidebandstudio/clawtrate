import { test } from "@playwright/test";
import { signedOutRun } from "./engine-subscriptions.ts";
import { agentRow, answers, calls, picture, row } from "./first-run-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Claude Code without a paid plan at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#7464: a first message that needs a paid Claude plan offers Codex, and its press only opens the setup", async ({
      page,
    }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await answers(page, { signInAgent: "hold", refreshAccounts: undefined });
      const rows = [row("claude", "needs-plan"), row("codex", "not-signed-in")];
      await signedOutRun(page, rows, "not-signed-in", true);
      const card = page.getByTestId("no-plan");
      await expect(card).toContainText("Otto can't answer yet");
      await expect(card).toContainText(
        "Claude Code didn't name a paid Claude plan for this account. It needs one to answer.",
      );
      await expect(card.getByRole("button")).toHaveText([
        "Use Codex instead",
        "Try again",
        "View in Providers",
        "Get help",
      ]);
      await picture(page, "no-paid-plan", size.name);
      await card.getByRole("button", { name: "Use Codex instead" }).click();
      await expect(agentRow(page, "codex")).toBeVisible();
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Needs a paid plan");
      await expect(claude).not.toContainText("Ready");
      await expect(claude.locator(".fr-dot")).toHaveCount(0);
      await picture(page, "needs-plan", size.name);
      expect(await calls(page)).toEqual([]);
      await claude.getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
    });
  });
}
