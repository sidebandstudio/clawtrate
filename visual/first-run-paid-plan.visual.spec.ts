import { test } from "@playwright/test";
import { agentRow, calls, firstRun, picture, row } from "./first-run-helpers.ts";
import { contextFor, expect, SIZES } from "./fixture.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A missing paid plan in Setup at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#7464: Setup offers another check without marking Claude Code ready before a paid plan", async ({
      page,
    }) => {
      await firstRun(page, [row("claude", "needs-plan"), row("codex", "not-signed-in")]);
      const claude = agentRow(page, "claude");
      await expect(claude).toContainText("Needs a paid plan");
      await expect(claude).toContainText(
        "No paid Claude plan? Codex works with any ChatGPT plan, even the free one.",
      );
      await expect(claude).not.toContainText("Ready");
      await expect(claude.locator(".fr-dot")).toHaveCount(0);
      await picture(page, "paid-plan-needed", size.name);
      await claude.getByRole("button", { name: "Check again" }).click();
      expect(await calls(page)).toEqual([{ type: "refreshAccounts", fresh: true }]);
    });
  });
}
