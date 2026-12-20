import { test, type Page } from "@playwright/test";
import { openInstructions } from "./bots-helpers.ts";
import { FILES, filesPanel, listed, row } from "./files-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const workspace = (page: Page) =>
  filesPanel(page).getByRole("button", { name: "Otto's workspace, all files, by folder" });

for (const [platform, modifier, command, backKey, backHint] of [
  ["Win32", "Control", "Ctrl+", "Alt+ArrowLeft", "Alt+Left"],
  ["MacIntel", "Meta", "⌘", "Meta+BracketLeft", "⌘["],
] as const) {
  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
    });

    async function backToFiles(page: Page) {
      const name = "Back to this task's files";
      const back = filesPanel(page).getByRole("button", { name });
      await expect(back).toHaveAttribute("title", `${name} (${backHint})`);
      await back.press(backKey);
    }

    test("#312: Work and Save show the keys that open the pane and save instructions", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=admin`);
      const show = page.getByRole("button", { name: "Show work panel" });
      await expect(show).toHaveAttribute("title", `Show work panel (${command}\\)`);
      await show.press(`${modifier}+Backslash`);
      await expect(page.getByRole("button", { name: "Hide work panel" })).toHaveAttribute(
        "title",
        `Hide work panel (${command}\\)`,
      );

      await openInstructions(page);
      const sheet = page.getByTestId("instructions-AGENTS.md");
      const field = sheet.getByRole("textbox", { name: "Edit AGENTS.md" });
      await field.fill("Keep answers short.");
      const save = sheet.getByRole("button", { name: "Save", exact: true });
      await expect(save).toHaveAttribute("title", `Save changes (${command}S)`);
      await field.press(`${modifier}+s`);
      await expect(sheet.getByRole("status")).toHaveText("Saved");
      await expect(save).toBeDisabled();
    });

    test("#312: the Back key shown for a task file and a folder returns to each row", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`);
      await listed(page);
      const file = row(page, "disk-2026-11-16.md");
      await file.press("Enter");
      await backToFiles(page);
      await expect(file).toBeFocused();

      await workspace(page).press("Enter");
      await backToFiles(page);
      await expect(workspace(page)).toBeFocused();
    });

    test("#312: the Back key shown on a file opened from chat returns to the Library", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
      await page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("disk-report.md", { exact: true }) })
        .locator(".bot-file-open")
        .press("Enter");
      const reader = page.getByTestId("artifact-reader");
      await expect(reader).toHaveAttribute("data-state", "content");
      await backToFiles(page);
      await expect(reader).toHaveCount(0);
      await expect(workspace(page)).toBeVisible();
    });
  });
}
