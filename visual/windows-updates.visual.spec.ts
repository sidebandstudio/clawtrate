import { test } from "@playwright/test";
import { contextFor, expect, openFixture, picture, settle, showList, SIZES } from "./fixture.ts";

const windowsOffer =
  "scene=main&engine=on&engineupdate=current&host=windows&platform=win32&updates=offered&tracks=one&";

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(`Windows updates ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#5946: an update for everyone on this PC opens Settings with the Windows installer link", async ({
      page,
    }) => {
      await openFixture(page, windowsOffer + "place=all-users", "dark");
      await showList(page);
      await page.getByRole("button", { name: /^Update available/ }).click();
      const settings = page.getByTestId("settings");
      await expect(settings.getByRole("link", { name: "Open download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/windows/",
      );
      await expect(
        settings.getByRole("button", { name: /Download|Restart to Update/ }),
      ).toHaveCount(0);
      await expect(settings.getByRole("switch")).toHaveCount(0);
      await picture(settings, `windows-updates-${size.name}-dark.png`);
    });

    test("#5946: a Windows check that fails after Download in the panel opens Updates for a retry", async ({
      page,
    }) => {
      await openFixture(page, windowsOffer + "download=registration-failed", "dark");
      await showList(page);
      await page.getByRole("button", { name: /^Update available/ }).click();
      await page
        .locator('[data-testid="update-panel"]:popover-open')
        .getByRole("button", { name: "Download", exact: true })
        .click();
      await expect(
        page.getByTestId("settings").getByRole("button", { name: "Try again" }),
      ).toBeVisible();
    });

    test("#5946: a failed Windows installation check offers a retry that can finish the download", async ({
      page,
    }) => {
      await openFixture(page, windowsOffer + "place=registration-failed", "dark");
      await showList(page);
      await page.getByRole("button", { name: /^Update available/ }).click();
      const settings = page.getByTestId("settings");
      await expect(
        settings.getByText(
          "Clawtrate couldn't check how it's installed on this PC, so it can't download the update yet.",
          { exact: true },
        ),
      ).toBeVisible();
      const retry = settings.getByRole("button", { name: "Try again", exact: true });
      await expect(retry).toBeVisible();
      await expect(
        settings.getByText("Install the update yourself", { exact: true }),
      ).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/windows/",
      );
      await picture(settings, `windows-updates-retry-${size.name}-dark.png`);
      await retry.click();
      await expect(settings.getByRole("button", { name: "Restart to Update" })).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toHaveCount(0);
    });

    test("#8654: a start after an update that didn't go in says so beside the offer", async ({
      page,
    }) => {
      await openFixture(page, windowsOffer + "after=old-version-running", "dark");
      await showList(page);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      const status = page.getByRole("group", { name: "Update status" });
      await expect(status).toContainText("Clawtrate 0.1.0 is running, not 0.2.0.");
      await expect(status.getByRole("button", { name: "Download", exact: true })).toBeVisible();
      await settle(page);
      await picture(page.getByTestId("settings"), `windows-updates-again-${size.name}-dark.png`);
    });

    test("#8654: a hand-over that failed also offers the installer to run by hand", async ({
      page,
    }) => {
      await openFixture(
        page,
        windowsOffer.replace("offered", "installer-failed") + "signed=1",
        "dark",
      );
      await showList(page);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      const settings = page.getByTestId("settings");
      await expect(
        settings.getByText("Install the update yourself", { exact: true }),
      ).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/windows/",
      );
      await expect(settings.getByRole("button", { name: "Check for updates" })).toBeVisible();
      await settle(page);
      await picture(settings, `windows-updates-failed-${size.name}-dark.png`);
    });

    test("#8696: the reason and the installer to run by hand stay beside the next offer", async ({
      page,
    }) => {
      await openFixture(page, windowsOffer + "failed=0.2.0", "dark");
      await showList(page);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      const settings = page.getByTestId("settings");
      await settle(page);
      await picture(settings, `windows-updates-stays-${size.name}-dark.png`);
      await expect(settings.getByRole("group", { name: "Update status" })).toContainText(
        "Clawtrate 0.2.0 wasn't installed. Couldn't hand the update to the installer.",
      );
      await expect(settings.getByRole("button", { name: "Download", exact: true })).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toBeVisible();
    });

    test("#8696: after a stop for too little room the way to install by hand says so", async ({
      page,
    }) => {
      const ready = windowsOffer.replace("offered", "ready");
      await openFixture(page, ready + "failed=0.2.0&noroom=0.2.0", "dark");
      await showList(page);
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByRole("button", { name: "Updates", exact: true }).click();
      const settings = page.getByTestId("settings");
      await settle(page);
      await picture(settings, `windows-updates-no-room-${size.name}-dark.png`);
      await expect(settings.getByText("The update didn't fit on the disk.")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Restart to Update" })).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toBeVisible();
    });
  });
}
