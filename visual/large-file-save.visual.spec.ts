// A file too large to show, in the Work pane of an app that saves it by its ids (#6565), on a wide
// window and a phone: loading until the host found it, then its details with Save. The words are
// checked here, so the pictures need no text record.
import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  release,
  settle,
  settleRow,
  SIZES,
} from "./fixture.ts";

const NAME = "trail-photos.zip";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("#6565: a file too large to show offers Save once it is found, and Save hands over its ids", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=artifact-pane&${OTTO_DISK}&panel=closed&handed=desktop`,
        "dark",
      );
      const row = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText(NAME, { exact: true }) })
        .locator(".bot-file-open");
      const reader = page.getByTestId("artifact-reader");
      const save = reader.getByRole("button", { name: `Save ${NAME}`, exact: true });
      await settleRow(row);
      await hold(page);
      await row.click();
      await expect(reader).toHaveAttribute("data-state", "loading");
      await expect(save).toHaveCount(0);
      await release(page);
      await expect(reader).toHaveAttribute("data-state", "too-large");
      await expect(reader.locator(".reader-why")).toHaveText(
        `${NAME} is 6 MB, too big to show here. Save it to open it in another app.`,
      );
      await expect(save).toBeVisible();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`large-file-save-dark-${size.name}.png`);

      await save.click();
      const saved = () =>
        page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { savedFiles: { name: string; fileId?: string }[] };
          };
          return clawtrateFixture.savedFiles;
        });
      await expect.poll(async () => (await saved()).map(({ name }) => name)).toEqual([NAME]);
      // Named by its id: the page never held its bytes.
      expect((await saved())[0]!.fileId).toBeTruthy();
      await expect(reader.locator(".files-alert")).toHaveText(`Saved ${NAME}Show in Finder`);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`large-file-saved-dark-${size.name}.png`);
    });
  });
