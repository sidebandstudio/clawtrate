// The note under a run stopped on the engine (#2619): what the Stop did to each run the run's
// messages to other bots started, as the engine's record keeps it. Two stopped with it, one
// cancelled before it started and one that had already ended, dark at desktop and phone width.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, paintedFinal, SIZES } from "./fixture.ts";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`stop note on the engine ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("names each run's outcome under the note", async ({ page }) => {
      await openFixture(page, `scene=run-stopped-handoffs&${OTTO_DISK}&panel=closed`, "dark");
      const lines = page.getByTestId("stop-note").getByTestId("stopped-with");
      await expect(lines.getByRole("listitem")).toHaveText([
        "Stopped with it: Marlow's run for this message and Pip's run for this message.",
        "Cancelled Quartermaster of the Family Calendar and Errands's run for this message before it started.",
        "Juniper's run for this message had already ended.",
      ]);
      const outcomes = lines.getByTestId("stop-handoff");
      await expect(outcomes).toHaveCount(4);
      for (const [n, [bot, outcome]] of [
        ["marlow", "stopped"],
        ["pip", "stopped"],
        ["quartermaster", "cancelled"],
        ["clawtrate-main-bot", "finished"],
      ].entries()) {
        await expect(outcomes.nth(n)).toHaveAttribute("data-bot-id", bot!);
        await expect(outcomes.nth(n)).toHaveAttribute("data-outcome", outcome!);
      }
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-dark-${size.name}.png`);
    });
  });
}
