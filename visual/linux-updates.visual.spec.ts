import { test } from "@playwright/test";
import { contextFor, expect, openFixture, picture, showList, SIZES } from "./fixture.ts";

const linuxOffer =
  "scene=main&engine=on&engineupdate=current&platform=linux&updates=offered&tracks=one&place=linux";

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(`Linux updates ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#6985: a new version on Linux opens Settings with the download page instead of Download", async ({
      page,
    }) => {
      await openFixture(page, linuxOffer, "dark");
      await showList(page);
      await page.getByRole("button", { name: /^Update available/ }).click();
      const settings = page.getByTestId("settings");
      await expect(settings.getByTestId("update-line")).toHaveText(/is available\.$/);
      await expect(
        settings.getByText("On Linux, Clawtrate can't install updates itself.", { exact: true }),
      ).toBeVisible();
      await expect(settings.getByRole("link", { name: "Open download page" })).toHaveAttribute(
        "href",
        "https://clawtrate.dev/download/linux/",
      );
      await expect(
        settings.getByRole("button", { name: /^Download$|Restart to Update/ }),
      ).toHaveCount(0);
      await expect(settings.getByRole("switch")).toHaveCount(0);
      await picture(settings, `linux-updates-${size.name}-dark.png`);
    });
  });
}
