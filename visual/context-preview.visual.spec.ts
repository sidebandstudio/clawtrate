import { test } from "@playwright/test";
// Preview context, from a bot's memory on the engine. The fixture's context is made up.
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3561: Preview context shows each part a bot gets, in order, with its size and what was cut", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`,
          theme,
        );
        await onEngine(page);
        await page.getByRole("button", { name: "Memory", exact: true }).click();
        await page.getByRole("button", { name: "Preview context" }).click();
        const preview = page.getByTestId("context-page");
        await expect(preview.getByRole("heading", { name: "Preview context" })).toBeFocused();
        const parts = preview.locator(".ctx-head b");
        await expect(parts).toHaveText([
          "Personality",
          "Clawtrate's words",
          "Your profile",
          "What Otto knows about you",
          "What Otto remembers",
          "Size limit",
          "Clawtrate's words",
          "Where it is",
          "Clawtrate's note",
        ]);
        await expect(preview.getByText("Cut to fit the size limit.")).toHaveCount(1);
        await expect(preview.getByText("AGENTS.md", { exact: true })).toBeVisible();
        await expect(preview.getByText("release-notes", { exact: true })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`context-preview-${size.name}-${theme}.png`);

        await preview.getByRole("button", { name: "Back to memory" }).click();
        await expect(page.getByTestId("memory-page")).toBeVisible();
      });

      test("#3650: Preview context of a conversation with no name yet sets the name's placeholder apart and says its next message names it", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin&context=unnamed`,
          theme,
        );
        await onEngine(page);
        await page.getByRole("button", { name: "Memory", exact: true }).click();
        await page.getByRole("button", { name: "Preview context" }).click();
        const preview = page.getByTestId("context-page");
        await expect(
          preview.getByText("Otto's main conversation is named after its next message."),
        ).toBeVisible();
        await expect(preview.locator(".ctx-placeholder")).toHaveText([
          "[task name]",
          "[task name]",
        ]);
        await settle(page);
        await expect(page).toHaveScreenshot(`context-preview-unnamed-${size.name}-${theme}.png`);
      });
    });
  }
}
